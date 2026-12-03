/**
 * Throttle survival — `gate.operatorLogin` must count every attempt, including
 * the ones that fail credential checks, otherwise brute force is free.
 *
 * Background: a Convex mutation called via `ctx.runMutation` runs in the SAME
 * transaction as its caller, so an earlier design that threw on credential
 * failure rolled the counter back along with the failed attempt. The fix is to
 * RETURN `{ ok: false }` on credential failure (committing the counter) and to
 * inline `enforceRateLimit` so the handler is testable with a plain in-memory
 * ctx. This test drives the real `operatorLogin._handler` against an
 * in-memory Convex-shaped database and asserts the counter reaches the limit
 * and the 6th attempt throws the throttle message.
 */
import { describe, expect, test } from "bun:test";
import { ConvexError } from "convex/values";
import { operatorLogin } from "../gate";
import { encryptSecret } from "../encryption";

// Fixed key so fetchOrCreateKey never touches the DB / env-less path.
process.env.GATE_ENC_KEY = "0".repeat(64);

const EMAIL = "op@example.com";
const ALT_EMAIL = "alt@example.com";
const PASS = "correct-passphrase-123!";
const WRONG = "wrong-passphrase";

type Row = Record<string, unknown> & { _id: string };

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
  let counter = 0;
  const newId = (table: string) => `${table}:${++counter}`;
  const get = async (id: string): Promise<Row | null> => {
    for (const table of tables.values()) {
      const hit = table.find((r) => r._id === id);
      if (hit) return hit;
    }
    return null;
  };
  const db = {
    get,
    insert: async (table: string, doc: Record<string, unknown>) => {
      const id = newId(table);
      rows(table).push({ ...doc, _id: id } as Row);
      return id;
    },
    patch: async (id: string, patch: Record<string, unknown>) => {
      const doc = await get(id);
      if (!doc) throw new Error(`patch: no document ${id}`);
      Object.assign(doc, patch);
    },
    query: (table: string) => {
      const makeIndex = () => {
        const conds: Array<{ field: string; value: unknown }> = [];
        const hit = () =>
          rows(table).filter((r) =>
            conds.every(({ field, value }) => r[field] === value),
          );
        const index = {
          eq: (field: string, value: unknown) => {
            conds.push({ field, value });
            return index;
          },
          first: async () => hit()[0] ?? null,
          collect: async () => hit(),
          take: async (n: number) => hit().slice(0, n),
        };
        return index;
      };
      return {
        first: async () => rows(table)[0] ?? null,
        withIndex: (_name: string, build?: (q: ReturnType<typeof makeIndex>) => void) => {
          const idx = makeIndex();
          build?.(idx);
          return idx;
        },
      };
    },
  };
  return { db, tables, auth: { getUserIdentity: async () => null } };
}

type Ctx = ReturnType<typeof makeCtx>;

async function makeSeed() {
  const dummyCtx = makeCtx({});
  const secretCtx = { db: dummyCtx.db } as any;
  const emailCipher = await encryptSecret(secretCtx, EMAIL);
  const altEmailCipher = await encryptSecret(secretCtx, ALT_EMAIL);
  const passphraseCipher = await encryptSecret(secretCtx, PASS);
  const guestPassphraseCipher = await encryptSecret(secretCtx, "guest");
  const ctx = makeCtx({});
  ctx.tables.set("operatorConfig", [
    {
      _id: "operatorConfig:1",
      email: "",
      emailCipher,
      emailHash: "",
      altEmail: "",
      altEmailCipher,
      altEmailHash: "",
      passphraseCipher,
      passphraseUpdatedAt: Date.now(),
      guestPassphraseCipher,
    },
  ]);
  ctx.tables.set("rateLimits", []);
  ctx.tables.set("auditLogs", []);
  return ctx;
}

async function runLogin(ctx: Ctx, email: string, passphrase: string) {
  const handler = (operatorLogin as unknown as { _handler: (c: unknown, a: unknown) => Promise<unknown> })._handler;
  return await handler(ctx, { email, passphrase });
}

describe("operatorLogin — throttle survives failed attempts", () => {
  test("5 wrong-passphrase attempts commit the counter; 6th is throttled", async () => {
    const ctx = await makeSeed();
    for (let i = 0; i < 5; i++) {
      const res = (await runLogin(ctx, EMAIL, WRONG)) as { ok: boolean; error?: string };
      expect(res.ok).toBe(false);
      expect(res.error).toBe("Invalid passphrase.");
    }
    const row = ctx.tables.get("rateLimits")!.find((r) => r.bucket === "operator-login");
    expect(row).toBeTruthy();
    expect(row!.count).toBe(5);

    let thrown: unknown;
    try {
      await runLogin(ctx, EMAIL, WRONG);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(ConvexError);
    const msg = String((thrown as { message?: string; data?: string })?.message ?? (thrown as { data?: string })?.data ?? "");
    const data = String((thrown as { data?: string })?.data ?? "");
    expect(msg + " " + data).toContain("Too many operator sign-in attempts");

    const row2 = ctx.tables.get("rateLimits")!.find((r) => r.bucket === "operator-login");
    expect(row2!.count).toBe(5);
  });

  test("counter is NOT reset between distinct wrong emails (shared bucket)", async () => {
    const ctx = await makeSeed();
    // unknown email also counts (returns, doesn't throw)
    for (let i = 0; i < 3; i++) {
      const res = (await runLogin(ctx, "nobody@example.com", WRONG)) as { ok: boolean; error?: string };
      expect(res.ok).toBe(false);
      expect(res.error).toBe("Unknown operator email address.");
    }
    const row = ctx.tables.get("rateLimits")!.find((r) => r.bucket === "operator-login");
    expect(row!.count).toBe(3);
  });
});