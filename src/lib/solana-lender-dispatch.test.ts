import { describe, expect, test } from "bun:test";
import { buildBracketForLender, lenderHasBuilder } from "./solana-lender-dispatch";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { FlashLoanAccounts } from "./solana-jupiter-lend";
import type { MarginfiFlashLoanAccounts } from "./solana-marginfi";
import type { SolendFlashLoanAccounts } from "./solana-solend";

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

// End-to-end bracket composition: build a full flash-arb bracket for each
// lender with a real custom swap instruction in the middle, and verify the
// bracket is assembled with the right shape and instruction ordering.
describe("end-to-end brackets", () => {
  const pk = (s: string) => new PublicKey(s);
  const signer = pk("11111111111111111111111111111112");
  const mint = pk("So11111111111111111111111111111111111111112");
  const customIx = new TransactionInstruction({
    programId: pk("11111111111111111111111111111111"),
    keys: [],
    data: Buffer.from([1, 2, 3]),
  });

  test("Jupiter Lend: borrow + custom + payback", () => {
    const accounts: FlashLoanAccounts = {
      signer,
      flashloanAdmin: pk("11111111111111111111111111111113"),
      signerBorrowTokenAccount: pk("11111111111111111111111111111114"),
      mint,
      flashloanTokenReservesLiquidity: pk("11111111111111111111111111111115"),
      flashloanBorrowPositionOnLiquidity: pk("11111111111111111111111111111116"),
      rateModel: pk("11111111111111111111111111111117"),
      vault: pk("11111111111111111111111111111118"),
      liquidity: pk("11111111111111111111111111111119"),
      liquidityProgram: pk("11111111111111111111111111111112"),
      tokenProgram: pk("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
      associatedTokenProgram: pk("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
      systemProgram: pk("11111111111111111111111111111111"),
      instructionSysvar: pk("Sysvar1nstructions1111111111111111111111111"),
    };
    const r = buildBracketForLender({
      lender: "Jupiter Lend",
      jupiterAccounts: accounts,
      borrowAmount: 1_000_000_000n,
      repayAmount: 1_000_000_000n,
      feeAmount: 0n,
      customInstructions: [customIx],
    });
    expect(r.ok).toBe(true);
    if (r.ok && r.kind === "jupiter-lend") {
      const tx = r.bracket.transaction;
      expect(tx.instructions.length).toBe(3); // borrow + custom + payback
      expect(tx.instructions[1]).toBe(customIx);
    }
  });

  test("MarginFi: start + custom + end", () => {
    const accounts: MarginfiFlashLoanAccounts = {
      marginfiAccount: pk("11111111111111111111111111111112"),
      group: pk("11111111111111111111111111111113"),
      authority: signer,
      instructionSysvar: pk("Sysvar1nstructions1111111111111111111111111"),
      oracles: [],
    };
    const r = buildBracketForLender({
      lender: "MarginFi",
      marginfiAccounts: accounts,
      borrowAmount: 1_000_000_000n,
      repayAmount: 1_000_000_000n,
      feeAmount: 0n,
      customInstructions: [customIx],
    });
    expect(r.ok).toBe(true);
    if (r.ok && r.kind === "marginfi") {
      const tx = r.bracket.transaction;
      expect(tx.instructions.length).toBe(3); // start + custom + end
      expect(tx.instructions[1]).toBe(customIx);
    }
  });

  test("Solend: borrow + custom + repay", () => {
    const accounts: SolendFlashLoanAccounts = {
      authority: signer,
      reserve: pk("11111111111111111111111111111112"),
      lendingMarket: pk("11111111111111111111111111111113"),
      lendingMarketAuthority: pk("11111111111111111111111111111114"),
      reserveLiquiditySupply: pk("11111111111111111111111111111115"),
      userTokenAccount: pk("11111111111111111111111111111116"),
      feeReceiver: pk("11111111111111111111111111111117"),
      hostFeeReceiver: pk("11111111111111111111111111111118"),
      instructionSysvar: pk("Sysvar1nstructions1111111111111111111111111"),
      tokenProgram: pk("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
      mint,
    };
    const r = buildBracketForLender({
      lender: "Solend",
      solendAccounts: accounts,
      borrowAmount: 1_000_000_000n,
      repayAmount: 1_000_000_000n,
      feeAmount: 3_000_000n,
      customInstructions: [customIx],
    });
    expect(r.ok).toBe(true);
    if (r.ok && r.kind === "solend") {
      const tx = r.bracket.transaction;
      expect(tx.instructions.length).toBe(3); // borrow + custom + repay
      expect(tx.instructions[1]).toBe(customIx);
    }
  });

  test("dispatch reports missing accounts for each lender when absent", () => {
    for (const lender of ["Jupiter Lend", "MarginFi", "Solend"]) {
      const r = buildBracketForLender({
        lender,
        borrowAmount: 1n,
        repayAmount: 1n,
        feeAmount: 0n,
        customInstructions: [],
      });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe("missing-accounts");
    }
  });
});
