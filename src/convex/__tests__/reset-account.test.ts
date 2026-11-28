/**
 * Paper reset vs the ledger — `terminal.resetAccount` driven for real against
 * an in-memory Convex-shaped database. Only storage and the session identity
 * are replaced: the mutation's own handler runs, and so do the real `getState`,
 * `readPnlStats` and `sumChainTotals` it calls.
 */

import { describe, expect, test } from "bun:test";
import { DEFAULT_TERMINAL_STATE, resetAccount } from "../terminal";

type Row = Record<string, unknown> & { _id: string };

type Index = {
  eq: (field: string, value: unknown) => Index;
  first: () => Promise<Row | null>;
  collect: () => Promise<Row[]>;
  take: (n: number) => Promise<Row[]>;
};

function makeCtx(seed: Record<string, Array<Record<string, unknown>>>) {
  const tables = new Map<string, Row[]>(
    Object.entries(seed).map(([table, rows]) => [
      table,
      rows.map((r) => ({ ...r }) as Row),
    ]),
  );
  const rows = (table: string): Row[] => {
    if (!tables.has(table)) tables.set(table, []);
    return tables.get(table)!;
  };
  const get = async (id: string): Promise<Row | null> => {
    for (const table of tables.values()) {
      const hit = table.find((r) => r._id === id);
      if (hit) return hit;
    }
    return null;
  };
  const db = {
    get,
    patch: async (id: string, patch: Record<string, unknown>) => {
      const doc = await get(id);
      if (!doc) throw new Error(`patch: no document ${id}`);
      Object.assign(doc, patch);
    },
    query: (table: string) => ({
      withIndex: (_name: string, build?: (q: Index) => Index) => {
        const conds: Array<{ field: string; value: unknown }> = [];
        const hit = () =>
          rows(table).filter((r) =>
            conds.every(({ field, value }) => r[field] === value),
          );
        const index: Index = {
          eq: (field, value) => {
            conds.push({ field, value });
            return index;
          },
          first: async () => hit()[0] ?? null,
          collect: async () => hit(),
          take: async (n: number) => hit().slice(0, n),
        };
        build?.(index);
        return index;
      },
    }),
  };
  return {
    db,
    auth: { getUserIdentity: async () => ({ subject: "users:1|session-1" }) },
    storage: { delete: async () => undefined },
    tables,
  };
}

type Ctx = ReturnType<typeof makeCtx>;

async function runReset(ctx: Ctx): Promise<boolean | null> {
  const handler = (
    resetAccount as unknown as {
      _handler: (c: unknown, a: unknown) => Promise<boolean | null>;
    }
  )._handler;
  return await handler(ctx, {});
}

function seed(opts: { stats?: Record<string, unknown> } = {}) {
  return makeCtx({
    users: [{ _id: "users:1" }],
    terminalStates: [
      {
        _id: "terminalStates:1",
        userId: "users:1",
        balance: 42.5,
        lifetimePnl: 999,
        executionsToday: 7,
        successesToday: 5,
        successRate: 71,
        openOpportunities: 4,
        payoutsTotal: 3.5,
        payoutsCount: 2,
        botRunning: true,
        scanDate: "2026-11-28",
      },
    ],
    ...(opts.stats ? { pnlStats: [opts.stats] } : {}),
  });
}

describe("resetAccount — paper reset vs the ledger", () => {
  test("restores the stake and re-mirrors the scalar from the per-chain map", async () => {
    const ctx = seed({
      stats: {
        _id: "pnlStats:1",
        userId: "users:1",
        liveCount: 2,
        byChainDetail: { bsc: { gross: 1, gas: 0.03, live: 2, wins: 1 } },
        updatedAt: 111,
      },
    });

    expect(await runReset(ctx)).toBe(true);

    const state = ctx.tables.get("terminalStates")![0];
    expect(state.balance).toBe(DEFAULT_TERMINAL_STATE.balance);
    // 999 was a stale scalar: the reset mirrors the materialized map
    // (gross 1 − gas 0.03) instead of inventing a zero the Cumulative card
    // would contradict.
    expect(state.lifetimePnl).toBe(0.97);
    // Ledger-derived figures are not this mutation's to clear: today's counters
    // still describe today's real rows, and the payout counters still sum the
    // payout rows in the trail.
    expect(state.executionsToday).toBe(7);
    expect(state.successesToday).toBe(5);
    expect(state.payoutsTotal).toBe(3.5);
    expect(state.payoutsCount).toBe(2);
    // The stats doc itself is untouched.
    expect(ctx.tables.get("pnlStats")![0].updatedAt).toBe(111);
  });

  test("leaves the scalar alone when no per-chain map exists yet", async () => {
    const ctx = seed();

    expect(await runReset(ctx)).toBe(true);

    const state = ctx.tables.get("terminalStates")![0];
    expect(state.balance).toBe(DEFAULT_TERMINAL_STATE.balance);
    // Nothing materialized to mirror — the scalar stays as it is rather than
    // being replaced by an invented zero.
    expect(state.lifetimePnl).toBe(999);
  });
});
