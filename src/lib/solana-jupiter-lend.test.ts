import { describe, expect, test } from "bun:test";
import {
  JUPITER_LEND_FLASHLOAN_PROGRAM_ID,
  FLASHLOAN_BORROW_DISCRIMINATOR,
  FLASHLOAN_PAYBACK_DISCRIMINATOR,
  buildFlashloanBorrowInstruction,
  buildFlashloanPaybackInstruction,
  composeFlashLoanBracket,
  deriveFlashloanAdminPda,
  WSOL_MINT,
  JUPITER_LEND_MIN_BORROW_BASE_UNITS,
} from "./solana-jupiter-lend";
import { PublicKey } from "@solana/web3.js";

describe("Jupiter Lend flashloan builder", () => {
  test("program id matches the verified deployment", () => {
    expect(JUPITER_LEND_FLASHLOAN_PROGRAM_ID).toBe(
      "jupgfSgfuAXv4B6R2Uxu85Z1qdzgju79s6MfZekN6XS",
    );
  });

  test("borrow discriminator matches IDL", () => {
    expect(Array.from(FLASHLOAN_BORROW_DISCRIMINATOR)).toEqual([
      103, 19, 78, 24, 240, 9, 135, 63,
    ]);
  });

  test("payback discriminator matches IDL", () => {
    expect(Array.from(FLASHLOAN_PAYBACK_DISCRIMINATOR)).toEqual([
      213, 47, 153, 137, 84, 243, 94, 232,
    ]);
  });

  test("deriveFlashloanAdminPda is deterministic", () => {
    const a = deriveFlashloanAdminPda();
    const b = deriveFlashloanAdminPda();
    expect(a.toBase58()).toBe(b.toBase58());
    expect(a.toBase58()).toBeTruthy();
  });

  test("buildFlashloanBorrowInstruction encodes discriminator + amount", () => {
    const accounts = makeAccounts();
    const ix = buildFlashloanBorrowInstruction(accounts, 1_000_000_000n);
    expect(ix.programId.toBase58()).toBe(JUPITER_LEND_FLASHLOAN_PROGRAM_ID);
    expect(ix.keys.length).toBe(14);
    // discriminator (8) + u64 amount (8)
    expect(ix.data.length).toBe(16);
    expect(Array.from(ix.data.subarray(0, 8))).toEqual([
      103, 19, 78, 24, 240, 9, 135, 63,
    ]);
  });

  test("buildFlashloanPaybackInstruction encodes discriminator + amount", () => {
    const accounts = makeAccounts();
    const ix = buildFlashloanPaybackInstruction(accounts, 1_000_000_000n);
    expect(ix.programId.toBase58()).toBe(JUPITER_LEND_FLASHLOAN_PROGRAM_ID);
    expect(ix.keys.length).toBe(14);
    expect(ix.data.length).toBe(16);
    expect(Array.from(ix.data.subarray(0, 8))).toEqual([
      213, 47, 153, 137, 84, 243, 94, 232,
    ]);
  });

  test("composeFlashLoanBracket assembles borrow + custom + payback", () => {
    const accounts = makeAccounts();
    const custom = [new (require("@solana/web3.js").TransactionInstruction)({
      programId: new PublicKey("11111111111111111111111111111111"),
      keys: [],
      data: Buffer.from([]),
    })];
    const bracket = composeFlashLoanBracket({
      accounts,
      borrowAmount: 1_000_000_000n,
      repayAmount: 1_000_000_000n,
      feeAmount: 0n,
      customInstructions: custom,
    });
    expect(bracket.transaction.instructions.length).toBe(3);
    expect(bracket.borrowInstruction).toBe(bracket.transaction.instructions[0]);
    expect(bracket.paybackInstruction).toBe(bracket.transaction.instructions[2]);
    expect(bracket.customInstructions.length).toBe(1);
    expect(bracket.feeAmount).toBe(0n);
  });

  test("min borrow is 1000 base units", () => {
    expect(JUPITER_LEND_MIN_BORROW_BASE_UNITS).toBe(1_000);
  });
});

function makeAccounts() {
  const pk = (s: string) => new PublicKey(s);
  return {
    signer: pk("11111111111111111111111111111112"),
    flashloanAdmin: pk("ALXWtv2P4GqH1B7Lq731joag52yRBRqmHV4naiXPTYWL"),
    signerBorrowTokenAccount: pk("11111111111111111111111111111113"),
    mint: pk(WSOL_MINT),
    flashloanTokenReservesLiquidity: pk("11111111111111111111111111111114"),
    flashloanBorrowPositionOnLiquidity: pk("11111111111111111111111111111115"),
    rateModel: pk("11111111111111111111111111111116"),
    vault: pk("11111111111111111111111111111117"),
    liquidity: pk("11111111111111111111111111111118"),
    liquidityProgram: pk("jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC"),
    tokenProgram: pk("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
    associatedTokenProgram: pk("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
    systemProgram: pk("11111111111111111111111111111111"),
    instructionSysvar: pk("Sysvar1nstructions1111111111111111111111111"),
  };
}
