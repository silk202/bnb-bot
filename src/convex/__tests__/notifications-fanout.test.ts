import { describe, expect, test } from "bun:test";
import { recordMarketNewsAlerts } from "../notifications";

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
        collect: async () => rows(table),
        take: async (n: number) => rows(table).slice(0, n),
      };
    },
  };
  return { db, tables, auth: { getUserIdentity: async () => null } };
}

describe("recordMarketNewsAlerts — reverse-lookup fan-out", () => {
  test("notifies active subscribers with matching users, skips blocked and unmatched", async () => {
    const ctx = makeCtx({});
    ctx.tables.set("subscribers", [
      { _id: "s1", email: "alice@example.com", status: "active", alertPrefs: { marketNews: true } },
      { _id: "s2", email: "bob@example.com", status: "blocked", alertPrefs: { marketNews: true } },
      { _id: "s3", email: "carol@example.com", status: "active", alertPrefs: { marketNews: true } }, // no user
    ]);
    ctx.tables.set("users", [
      { _id: "u1", email: "alice@example.com" },
    ]);
    ctx.tables.set("notifications", []);

    const handler = (recordMarketNewsAlerts as unknown as { _handler: (c: unknown, a: unknown) => Promise<unknown> })._handler;
    const inserted = await handler(ctx, {
      items: [{ source: "src", title: "Headline A", link: "http://x", pubDate: "d", summary: "s" }],
    });
    expect(inserted).toBe(1);
    const notifs = ctx.tables.get("notifications")!;
    expect(notifs.length).toBe(1);
    expect(notifs[0].userId).toBe("u1");
    expect(notifs[0].title).toBe("Headline A");
  });

  test("dedupes repeated titles", async () => {
    const ctx = makeCtx({});
    ctx.tables.set("subscribers", [
      { _id: "s1", email: "alice@example.com", status: "active", alertPrefs: { marketNews: true } },
    ]);
    ctx.tables.set("users", [{ _id: "u1", email: "alice@example.com" }]);
    ctx.tables.set("notifications", []);

    const handler = (recordMarketNewsAlerts as unknown as { _handler: (c: unknown, a: unknown) => Promise<unknown> })._handler;
    const items = [{ source: "src", title: "Headline A", link: "http://x", pubDate: "d", summary: "s" }];
    const first = await handler(ctx, { items });
    const second = await handler(ctx, { items });
    expect(first).toBe(1);
    expect(second).toBe(0);
    expect(ctx.tables.get("notifications")!.length).toBe(1);
  });

  test("respects marketNews pref off", async () => {
    const ctx = makeCtx({});
    ctx.tables.set("subscribers", [
      { _id: "s1", email: "alice@example.com", status: "active", alertPrefs: { marketNews: false } },
    ]);
    ctx.tables.set("users", [{ _id: "u1", email: "alice@example.com" }]);
    ctx.tables.set("notifications", []);

    const handler = (recordMarketNewsAlerts as unknown as { _handler: (c: unknown, a: unknown) => Promise<unknown> })._handler;
    const inserted = await handler(ctx, {
      items: [{ source: "src", title: "Headline B", link: "http://x", pubDate: "d", summary: "s" }],
    });
    expect(inserted).toBe(0);
    expect(ctx.tables.get("notifications")!.length).toBe(0);
  });

  test("empty subscribers returns 0", async () => {
    const ctx = makeCtx({});
    ctx.tables.set("subscribers", []);
    ctx.tables.set("users", []);
    ctx.tables.set("notifications", []);

    const handler = (recordMarketNewsAlerts as unknown as { _handler: (c: unknown, a: unknown) => Promise<unknown> })._handler;
    const inserted = await handler(ctx, {
      items: [{ source: "src", title: "Headline C", link: "http://x", pubDate: "d", summary: "s" }],
    });
    expect(inserted).toBe(0);
  });
});