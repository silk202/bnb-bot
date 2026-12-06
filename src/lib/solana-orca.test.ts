import { describe, expect, test } from "bun:test";
import {
  ORCA_WHIRLPOOL_PROGRAM_ID,
  fetchOrcaPools,
  quoteOrcaPool,
  buildOrcaSwapInstruction,
} from "./solana-orca";

describe("Orca Whirlpool adapter", () => {
  test("program id is the Whirlpool program", () => {
    expect(ORCA_WHIRLPOOL_PROGRAM_ID).toBe("whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc");
  });

  test("buildOrcaSwapInstruction reports not-implemented without params", async () => {
    const r = await buildOrcaSwapInstruction();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("not-implemented");
  });

  test("quoteOrcaPool returns null for missing price", () => {
    expect(quoteOrcaPool({ address: "x", tokenA: { mint: "a" }, tokenB: { mint: "b" } })).toBeNull();
  });

  test("quoteOrcaPool returns quote for valid price", () => {
    const q = quoteOrcaPool({ address: "x", tokenA: { mint: "a" }, tokenB: { mint: "b" }, price: 2 });
    expect(q).not.toBeNull();
    expect(q!.priceA).toBe(2);
    expect(q!.priceB).toBe(0.5);
  });
});
