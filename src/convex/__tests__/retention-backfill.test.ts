/**
 * Retention backfill — the sweep is driven for real, against an in-memory
 * Convex-shaped database. Nothing is stubbed on the math side: the sweep's
 * own handler runs, and so does the real `foldAllPnlRows` /
 * `backfillUserPnlByChain` / `writePnlStats` path it calls. Only the storage
 * layer is replaced, because there is no deployment this test may touch.
 */

import { describe, expect, test } from "bun:test";
import { applyDailyRetention } from "../retention";

const DAY = 86_400_000;
const NOW = Date.now();

type Row = Record<string, unknown> & { _id: string };
type Cond = { op: "eq" | "lt" | "lte" | "gt" | "gte"; field: string; value: unknown };

function range(conds: Cond[] = []) {
  const add = (op: Cond["op"]) => (field: string, value: unknown) =>
    range([...conds, { op, field, value }]);
  return {
    conds,
    eq: add("eq"),
    lt: add("lt"),
    lte: add("lte"),
    gt: add("gt"),
    gte: add("gte"),
  };
}

type Range = ReturnType<typeof range>;

function matches(row: Row, c: Cond): boolean {
  const v = row[c.field];
  if (v === undefined || v === null) return false;
  switch (c.op) {
    case "eq":
      return v === c.value;
    case "lt":
      return Number(v) < Number(c.value);
    case "lte":
      return Number(v) <= Number(c.value);
    case "gt":
      return Number(v) > Number(c.value);
    case "gte":
      return Number(v) >= Number(c.value);
  }
}

class FakeQuery {
  private conds: Cond[] = [];
  private dir: "asc" | "desc" = "asc";
  private db: FakeDb;
  private table: string;

  constructor(db: FakeDb, table: string) {
    this.db = db;
    this.table = table;
  }

  withIndex(_name: string, build?: (q: Range) => Range): this {
    if (build) this.conds = build(range()).conds;
    return this;
  }

  order(dir: "asc" | "desc"): this {
    this.dir = dir;
    return this;
  }

  private rows(): Row[] {
    const hit = this.db.rows(this.table).filter((r) => this.conds.every((c) => matches(r, c)));
    return this.dir === "desc" ? hit.reverse() : hit;
  }

  async take(n: number): Promise<Row[]> {
    return this.rows().slice(0, n);
  }

  async collect(): Promise<Row[]> {
    return this.rows();
  }

  async first(): Promise<Row | null> {
    return this.rows()[0] ?? null;
  }
}

class FakeDb {
  private tables = new Map<string, Row[]>();
  private seq = 0;

  constructor(seed: Record<string, Array<Record<string, unknown>>>) {
    for (const [table, rows] of Object.entries(seed)) {
      this.tables.set(
        table,
        rows.map((r) => ({ ...r, _id: String(r._id ?? `${table}:${++this.seq}`) }) as Row),
      );
    }
  }

  rows(table: string): Row[] {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return this.tables.get(table)!;
  }

  query(table: string): FakeQuery {
    return new FakeQuery(this, table);
  }

  async get(id: string): Promise<Row | null> {
    for (const rows of this.tables.values()) {
      const hit = rows.find((r) => r._id === id);
      if (hit) return hit;
    }
    return null;
  }

  async patch(id: string, patch: Record<string, unknown>): Promise<void> {
    const doc = await this.get(id);
    if (!doc) throw new Error(`patch: no document ${id}`);
    // Convex deletes an optional field patched to `undefined`; `Object.assign`
    // would leave the key behind — exactly the state a strip must not produce.
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete doc[key];
      else doc[key] = value;
    }
  }

  async insert(table: string, doc: Record<string, unknown>): Promise<string> {
    const id = `${table}:${++this.seq}`;
    this.rows(table).push({ ...doc, _id: id } as Row);
    return id;
  }

  async delete(id: string): Promise<void> {
    for (const rows of this.tables.values()) {
      const i = rows.findIndex((r) => r._id === id);
      if (i >= 0) {
        rows.splice(i, 1);
        return;
      }
    }
  }
}

type SweepResult = {
  executionsPaper: number;
  pnlByChainBackfilled: number;
  pnlByChainLegacyStripped: number;
  scanned: { pnlStats: number };
};

function makeCtx(seed: Record<string, Array<Record<string, unknown>>>) {
  const db = new FakeDb(seed);
  return {
    db,
    storage: { delete: async () => undefined },
  };
}

/** The registered mutation's real body — what a cron tick executes. */
async function runSweep(ctx: ReturnType<typeof makeCtx>): Promise<SweepResult> {
  const handler = (
    applyDailyRetention as unknown as {
      _handler: (c: unknown, a: unknown) => Promise<SweepResult>;
    }
  )._handler;
  return await handler(ctx, {});
}

/** A legacy stats doc: the pre-map totals exactly as the old writer left them. */
function legacyStats(userId: string) {
  return {
    userId,
    liveCount: 2,
    wins: 1,
    grossProfit: 1.4,
    gasBurned: 0.031,
    solLiveCount: 1,
    solWins: 1,
    solGrossProfit: 0.4,
    solGasBurned: 0.001,
    simCount: 1,
    simWins: 1,
    simNet: 5,
    updatedAt: NOW - 31 * DAY,
  };
}

const LIVE_ROWS = [
  // BNB: one win and one reverted tx — the revert still burns 0.02 BNB.
  { userId: "users:1", ts: NOW - 2 * DAY, chain: "bsc", status: "success", amountNative: 1, gasUsedNative: 0.01, txHash: "0xaaa" },
  { userId: "users:1", ts: NOW - 2 * DAY, chain: "bsc", status: "failed", amountNative: 0.5, gasUsedNative: 0.02, txHash: "0xbbb" },
  // SOL: +0.4 SOL gross, 0.001 SOL gas.
  { userId: "users:1", ts: NOW - 3 * DAY, chain: "solana", status: "success", amountNative: 0.4, gasUsedNative: 0.001, txHash: "5solsig" },
];

describe("retention — per-chain lifetime backfill", () => {
  test("fills the per-chain map for a legacy doc, preserves pruned paper totals, and mirrors the scalar", async () => {
    const ctx = makeCtx({
      terminalStates: [{ userId: "users:1", lifetimePnl: 999, botRunning: true }],
      pnlStats: [legacyStats("users:1")],
      executions: [
        ...LIVE_ROWS,
        // Old paper row: the sweep prunes it (30-day window) and must keep the
        // already-folded SIM totals untouched.
        { userId: "users:1", ts: NOW - 40 * DAY, chain: "solana", status: "success", amountNative: 5, txHash: "sim-1" },
      ],
    });

    const result = await runSweep(ctx);

    expect(result.executionsPaper).toBe(1);
    expect(result.pnlByChainBackfilled).toBe(1);

    const stats = ctx.db.rows("pnlStats")[0];
    // Live gross / gas / count / wins per chain — the only per-chain map; net
    // (0.97 / 0.399) is derived from it, never stored beside it.
    expect(stats.byChainDetail).toEqual({
      bsc: { gross: 1, gas: 0.03, live: 2, wins: 1 },
      solana: { gross: 0.4, gas: 0.001, live: 1, wins: 1 },
    });
    // The fold is a map fill, not a rebuild: pruned paper stays counted.
    expect(stats.simNet).toBe(5);
    expect(stats.liveCount).toBe(2);
    expect(stats.grossProfit).toBe(1.4);

    // The scalar now mirrors the folded map instead of the old paper credit.
    const state = ctx.db.rows("terminalStates")[0];
    expect(Number((state.lifetimePnl as number).toFixed(6))).toBe(1.369);

    // LIVE rows are never deleted — only the paper row left.
    const hashes = ctx.db.rows("executions").map((r) => r.txHash);
    expect(hashes).toEqual(["0xaaa", "0xbbb", "5solsig"]);
  });

  test("a doc that already has the map costs no fold, and its dead net map is stripped once", async () => {
    const filled = {
      ...legacyStats("users:1"),
      byChainDetail: { bsc: { gross: 1, gas: 0.03, live: 2, wins: 1 } },
      byChain: { bsc: 0.97 },
    };
    const ctx = makeCtx({
      terminalStates: [{ userId: "users:1", lifetimePnl: 0.97 }],
      pnlStats: [filled],
      executions: LIVE_ROWS,
    });

    const result = await runSweep(ctx);

    expect(result.pnlByChainBackfilled).toBe(0);
    expect(result.pnlByChainLegacyStripped).toBe(1);
    expect(result.scanned.pnlStats).toBe(1);
    const stats = ctx.db.rows("pnlStats")[0];
    expect(stats.byChainDetail).toEqual({
      bsc: { gross: 1, gas: 0.03, live: 2, wins: 1 },
    });
    // The legacy net map is gone from the DOCUMENT, not merely ignored.
    expect(stats.byChain).toBeUndefined();
    // A strip is not a recompute: the totals did not change, so the doc keeps
    // the stamp of the write that produced them.
    expect(stats.updatedAt).toBe(filled.updatedAt);

    // Idempotent — a stripped doc is never rewritten again.
    const again = await runSweep(ctx);
    expect(again.pnlByChainLegacyStripped).toBe(0);
    expect(again.pnlByChainBackfilled).toBe(0);
  });

  test("archive rows still carrying the legacy BNB field names fold identically", async () => {
    // The persisted rows written before the Round 62 rename carry `amountBnb`
    // / `gasUsedBnb`. They are read through one fallback, so the fold must
    // produce exactly the same map as the current names do.
    const ctx = makeCtx({
      terminalStates: [{ userId: "users:1", lifetimePnl: 0 }],
      pnlStats: [legacyStats("users:1")],
      executions: [
        { userId: "users:1", ts: NOW - 2 * DAY, chain: "bsc", status: "success", amountBnb: 1, gasUsedBnb: 0.01, txHash: "0xaaa" },
        { userId: "users:1", ts: NOW - 2 * DAY, chain: "bsc", status: "failed", amountBnb: 0.5, gasUsedBnb: 0.02, txHash: "0xbbb" },
        { userId: "users:1", ts: NOW - 3 * DAY, chain: "solana", status: "success", amountBnb: 0.4, gasUsedBnb: 0.001, txHash: "5solsig" },
      ],
    });

    const result = await runSweep(ctx);

    expect(result.pnlByChainBackfilled).toBe(1);
    const stats = ctx.db.rows("pnlStats")[0];
    expect(stats.byChainDetail).toEqual({
      bsc: { gross: 1, gas: 0.03, live: 2, wins: 1 },
      solana: { gross: 0.4, gas: 0.001, live: 1, wins: 1 },
    });
  });

  test("a doc that only carries the legacy net map is still backfilled", async () => {
    const ctx = makeCtx({
      terminalStates: [{ userId: "users:1", lifetimePnl: 0.97 }],
      pnlStats: [{ ...legacyStats("users:1"), byChain: { bsc: 0.97 } }],
      executions: LIVE_ROWS,
    });

    const result = await runSweep(ctx);

    expect(result.pnlByChainBackfilled).toBe(1);
    const stats = ctx.db.rows("pnlStats")[0];
    expect(stats.byChainDetail).toEqual({
      bsc: { gross: 1, gas: 0.03, live: 2, wins: 1 },
      solana: { gross: 0.4, gas: 0.001, live: 1, wins: 1 },
    });
    // The same pass strips it: `byChain` is dead data, and the validator entry
    // that still declares it can only be deleted once no document carries it.
    expect(stats.byChain).toBeUndefined();
    expect(result.pnlByChainLegacyStripped).toBe(1);
  });

  test("the cap is honoured and a backlog drains over consecutive sweeps", async () => {
    const users = Array.from({ length: 5 }, (_, i) => `users:${i + 1}`);
    const ctx = makeCtx({
      terminalStates: users.map((userId) => ({ userId, lifetimePnl: 0 })),
      pnlStats: users.map((userId) => legacyStats(userId)),
      executions: users.flatMap((userId) =>
        LIVE_ROWS.map((r) => ({ ...r, userId })),
      ),
    });

    const first = await runSweep(ctx);
    expect(first.pnlByChainBackfilled).toBe(3);
    const filledAfterFirst = ctx.db
      .rows("pnlStats")
      .filter((r) => r.byChainDetail !== undefined).length;
    expect(filledAfterFirst).toBe(3);

    const second = await runSweep(ctx);
    expect(second.pnlByChainBackfilled).toBe(2);

    const third = await runSweep(ctx);
    expect(third.pnlByChainBackfilled).toBe(0);
    // Idempotent: every doc ends on the same exact map.
    for (const row of ctx.db.rows("pnlStats")) {
      expect(row.byChainDetail).toEqual({
        bsc: { gross: 1, gas: 0.03, live: 2, wins: 1 },
        solana: { gross: 0.4, gas: 0.001, live: 1, wins: 1 },
      });
    }
  });

  test("a user with no stats doc is left alone — the sweep never invents one", async () => {
    // The sweep fills a map that is MISSING on an existing doc. A user with no
    // doc at all is already exact: `pnlSummary` folds their rows in the query
    // until the first write materializes the doc.
    const ctx = makeCtx({
      terminalStates: [{ userId: "users:1", lifetimePnl: 0 }],
      pnlStats: [],
      executions: LIVE_ROWS,
    });

    const result = await runSweep(ctx);

    expect(result.pnlByChainBackfilled).toBe(0);
    expect(ctx.db.rows("pnlStats")).toHaveLength(0);
    expect(ctx.db.rows("terminalStates")[0].lifetimePnl).toBe(0);
  });
});
