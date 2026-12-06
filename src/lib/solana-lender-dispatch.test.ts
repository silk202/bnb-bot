import { describe, expect, test } from "bun:test";
import { buildBracketForLender, lenderHasBuilder } from "./solana-lender-dispatch";
import { PublicKey } from "@solana/web3.js";

describe("lender dispatch", () => {
  test("lenderHasBuilder true for all three", () => {
    expect(lenderHasBuilder("Jupiter Lend")).toBe(true);
    expect(lenderHasBuilder("MarginFi")).toBe(true);
    expect(lenderHasBuilder("Solend")).toBe(true);
    expect(lenderHasBuilder("Nope")).toBe(false);
  });

  test("unknown lender returns ok:false", () => {
    const r = buildBracketForLender({
      lender: "Nope",
      borrowAmount: 1n,
      repayAmount: 1n,
      feeAmount: 0n,
      customInstructions: [],
    });
    expect(r.ok).toBe(false);
  });

  test("Jupiter Lend without accounts returns ok:false", () => {
    const r = buildBracketForLender({
      lender: "Jupiter Lend",
      borrowAmount: 1n,
      repayAmount: 1n,
      feeAmount: 0n,
      customInstructions: [],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("missing-accounts");
  });
});
