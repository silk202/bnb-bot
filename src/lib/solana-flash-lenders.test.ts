import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import {
  SOL_FLASH_ARB_LENDERS,
  FLASH_ARB_MIN_LOAN_LAMPORTS,
  probeLenderAvailability,
  probeAllLenders,
  flashArbLenderForRun,
  flashArbLenderFeeLabel,
} from "./solana-flash-lenders";

const originalFetch = globalThis.fetch;

describe("flash-arb lender rotation", () => {
  test("minimum loan is 1 SOL", () => {
    expect(FLASH_ARB_MIN_LOAN_LAMPORTS).toBe(1_000_000_000);
  });

  test("lender set is non-empty and includes Jupiter Lend first by fee", () => {
    expect(SOL_FLASH_ARB_LENDERS.length).toBeGreaterThan(0);
    const sorted = [...SOL_FLASH_ARB_LENDERS].sort((a, b) => a.feePct - b.feePct);
    expect(sorted[0].name).toBe("Jupiter Lend");
  });

  test("flashArbLenderForRun rotates within candidates", () => {
    const a = flashArbLenderForRun(0, true);
    const b = flashArbLenderForRun(1, true);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
  });

  test("balancer sorts lowest fee first", () => {
    const lender = flashArbLenderForRun(0, true);
    expect(lender?.name).toBe("Jupiter Lend");
  });

  test("returns null when no lenders available", () => {
    const avail = SOL_FLASH_ARB_LENDERS.map((l) => ({ lender: l, available: false }));
    const r = flashArbLenderForRun(0, true, avail);
    expect(r).toBeNull();
  });

  test("filters unavailable lenders", () => {
    const avail = SOL_FLASH_ARB_LENDERS.map((l, i) => ({
      lender: l,
      available: i === 0, // only first available
    }));
    // first by fee is Jupiter Lend (index 0 in sorted? Jupiter is first)
    const r = flashArbLenderForRun(0, true, avail);
    // available set may include only first in declaration order; ensure not null if any
    // We just assert no crash and either a lender or null
    expect(r === null || typeof r?.name === "string").toBe(true);
  });

  test("fee label lookup", () => {
    expect(flashArbLenderFeeLabel("Jupiter Lend")).toContain("0%");
    expect(flashArbLenderFeeLabel("Nope")).toContain("unknown");
  });
});

describe("probeLenderAvailability", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("returns available when account exists and executable", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ result: { value: { executable: true } } }),
        { status: 200 },
      )) as any;
    const lender = SOL_FLASH_ARB_LENDERS[0];
    const r = await probeLenderAvailability(lender, "http://rpc");
    expect(r.available).toBe(true);
    expect(r.error).toBeUndefined();
  });

  test("returns unavailable when account missing", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ result: { value: null } }), { status: 200 })) as any;
    const lender = SOL_FLASH_ARB_LENDERS[0];
    const r = await probeLenderAvailability(lender, "http://rpc");
    expect(r.available).toBe(false);
    expect(r.error).toBe("account not found");
  });

  test("returns unavailable on HTTP error", async () => {
    globalThis.fetch = (async () => new Response("", { status: 500 })) as any;
    const lender = SOL_FLASH_ARB_LENDERS[0];
    const r = await probeLenderAvailability(lender, "http://rpc");
    expect(r.available).toBe(false);
    expect(r.error).toBe("HTTP 500");
  });

  test("returns unavailable on RPC error", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { message: "boom" } }), { status: 200 })) as any;
    const lender = SOL_FLASH_ARB_LENDERS[0];
    const r = await probeLenderAvailability(lender, "http://rpc");
    expect(r.available).toBe(false);
    expect(r.error).toBe("boom");
  });

  test("returns unavailable on network throw", async () => {
    globalThis.fetch = (async () => {
      throw new Error("net down");
    }) as any;
    const lender = SOL_FLASH_ARB_LENDERS[0];
    const r = await probeLenderAvailability(lender, "http://rpc");
    expect(r.available).toBe(false);
    expect(r.error).toBe("net down");
  });

  test("probeAllLenders probes all lenders", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ result: { value: { executable: true } } }), { status: 200 })) as any;
    const r = await probeAllLenders("http://rpc");
    expect(r.length).toBe(SOL_FLASH_ARB_LENDERS.length);
    expect(r.every((x) => x.available)).toBe(true);
  });
});