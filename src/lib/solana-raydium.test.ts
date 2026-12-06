import { describe, expect, test } from "bun:test";
import {
  RAYDIUM_AMM_V4_PROGRAM_ID,
  RAYDIUM_CPMM_PROGRAM_ID,
  fetchRaydiumPools,
  quoteRaydiumPool,
  buildRaydiumSwapInstruction,
} from "./solana-raydium";

describe("Raydium adapter", () => {
  test("program ids are Raydium programs", () => {
    expect(RAYDIUM_AMM_V4_PROGRAM_ID).toBe("675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8");
    expect(RAYDIUM_CPMM_PROGRAM_ID).toBe("CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C");
  });

  test("buildRaydiumSwapInstruction reports missing-params without params", async () => {
    const r = await buildRaydiumSwapInstruction();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("missing-params");
  });

  test("buildRaydiumSwapInstruction reports missing-params", async () => {
    const r = await buildRaydiumSwapInstruction({} as never);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("missing-params");
  });

  test("buildRaydiumSwapInstruction reports invalid-amount", async () => {
    const r = await buildRaydiumSwapInstruction({
      rpcUrl: "https://rpc",
      poolAddress: "pool",
      inputAmount: 0n,
      inputMint: "mint",
      outputMint: "out",
      signer: "signer",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("invalid-amount");
  });

  test("quoteRaydiumPool returns null for missing price", () => {
    expect(quoteRaydiumPool({ address: "x", tokenA: { mint: "a" }, tokenB: { mint: "b" } })).toBeNull();
  });

  test("quoteRaydiumPool returns quote for valid price", () => {
    const q = quoteRaydiumPool({ address: "x", tokenA: { mint: "a" }, tokenB: { mint: "b" }, price: 2 });
    expect(q).not.toBeNull();
    expect(q!.priceA).toBe(2);
    expect(q!.priceB).toBe(0.5);
  });

  test("fetchRaydiumPools returns an array", async () => {
    const pools = await fetchRaydiumPools();
    expect(Array.isArray(pools)).toBe(true);
  });
});