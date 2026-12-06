import { describe, expect, test } from "bun:test";
import {
  SOLEND_PROGRAM_ID,
  SOLEND_FLASH_BORROW_TAG,
  SOLEND_FLASH_REPAY_TAG,
  buildSolendFlashBorrowInstruction,
  buildSolendFlashRepayInstruction,
  composeSolendFlashLoanBracket,
  fetchSolendFlashLoanAccounts,
  deriveLendingMarketAuthority,
} from "./solana-solend";
import { PublicKey } from "@solana/web3.js";

const LENDING_MARKET = new PublicKey("11111111111111111111111111111112");
const RESERVE = new PublicKey("11111111111111111111111111111113");
const AUTHORITY = new PublicKey("11111111111111111111111111111114");
const USER_TOKEN = new PublicKey("11111111111111111111111111111115");
const RESERVE_SUPPLY = new PublicKey("11111111111111111111111111111116");
const FEE_RECV = new PublicKey("11111111111111111111111111111117");
const HOST_FEE = new PublicKey("11111111111111111111111111111118");
const MINT = new PublicKey("So11111111111111111111111111111111111111112");

function makeAccounts() {
  return {
    authority: AUTHORITY,
    reserve: RESERVE,
    lendingMarket: LENDING_MARKET,
    lendingMarketAuthority: deriveLendingMarketAuthority(LENDING_MARKET),
    reserveLiquiditySupply: RESERVE_SUPPLY,
    userTokenAccount: USER_TOKEN,
    feeReceiver: FEE_RECV,
    hostFeeReceiver: HOST_FEE,
    instructionSysvar: new PublicKey("Sysvar1nstructions1111111111111111111111111"),
    tokenProgram: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
    mint: MINT,
  };
}

describe("Solend flashloan builder", () => {
  test("program id matches", () => {
    expect(SOLEND_PROGRAM_ID).toBe("So1endDq2YkqhipRh3WViPa8hdiSpxWy6z3Z6tMCpAo");
  });

  test("borrow tag is 19", () => {
    expect(SOLEND_FLASH_BORROW_TAG).toBe(19);
  });

  test("repay tag is 20", () => {
    expect(SOLEND_FLASH_REPAY_TAG).toBe(20);
  });

  test("buildSolendFlashBorrowInstruction encodes tag + amount", () => {
    const accounts = makeAccounts();
    const ix = buildSolendFlashBorrowInstruction(accounts, 1_000_000_000n);
    expect(ix.programId.toBase58()).toBe(SOLEND_PROGRAM_ID);
    expect(ix.keys.length).toBe(7);
    expect(ix.data.length).toBe(9);
    expect(ix.data[0]).toBe(19);
  });

  test("buildSolendFlashRepayInstruction encodes tag + amount + index", () => {
    const accounts = makeAccounts();
    const ix = buildSolendFlashRepayInstruction(accounts, 1_000_000_000n, 0);
    expect(ix.programId.toBase58()).toBe(SOLEND_PROGRAM_ID);
    expect(ix.keys.length).toBe(9);
    expect(ix.data.length).toBe(10);
    expect(ix.data[0]).toBe(20);
    expect(ix.data[9]).toBe(0);
  });

  test("composeSolendFlashLoanBracket assembles borrow + custom + repay", () => {
    const accounts = makeAccounts();
    const custom = [new (require("@solana/web3.js").TransactionInstruction)({
      programId: new PublicKey("11111111111111111111111111111111"),
      keys: [],
      data: Buffer.from([]),
    })];
    const bracket = composeSolendFlashLoanBracket({
      accounts,
      borrowAmount: 1_000_000_000n,
      repayAmount: 1_000_000_000n,
      feeAmount: 0n,
      customInstructions: custom,
    });
    expect(bracket.transaction.instructions.length).toBe(3);
    expect(bracket.borrowInstruction).toBe(bracket.transaction.instructions[0]);
    expect(bracket.repayInstruction).toBe(bracket.transaction.instructions[2]);
  });

  test("deriveLendingMarketAuthority is deterministic", () => {
    const a = deriveLendingMarketAuthority(LENDING_MARKET);
    const b = deriveLendingMarketAuthority(LENDING_MARKET);
    expect(a.toBase58()).toBe(b.toBase58());
  });
});

describe("fetchSolendFlashLoanAccounts", () => {
  test("returns ok:false program-absent when program missing", async () => {
    const conn = { getAccountInfo: async () => null };
    const r = await fetchSolendFlashLoanAccounts({
      connection: conn as any,
      reserve: RESERVE,
      lendingMarket: LENDING_MARKET,
      mint: MINT,
      authority: AUTHORITY,
      userTokenAccount: USER_TOKEN,
      reserveLiquiditySupply: RESERVE_SUPPLY,
      feeReceiver: FEE_RECV,
      hostFeeReceiver: HOST_FEE,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("program-absent");
  });

  test("returns ok:false program-absent when program exists but not executable", async () => {
    const conn = { getAccountInfo: async () => ({ data: Buffer.alloc(1), executable: false }) };
    const r = await fetchSolendFlashLoanAccounts({
      connection: conn as any,
      reserve: RESERVE,
      lendingMarket: LENDING_MARKET,
      mint: MINT,
      authority: AUTHORITY,
      userTokenAccount: USER_TOKEN,
      reserveLiquiditySupply: RESERVE_SUPPLY,
      feeReceiver: FEE_RECV,
      hostFeeReceiver: HOST_FEE,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("program-absent");
  });

  test("returns ok:true when all accounts exist", async () => {
    const conn = { getAccountInfo: async () => ({ data: Buffer.alloc(1), executable: true }) };
    const r = await fetchSolendFlashLoanAccounts({
      connection: conn as any,
      reserve: RESERVE,
      lendingMarket: LENDING_MARKET,
      mint: MINT,
      authority: AUTHORITY,
      userTokenAccount: USER_TOKEN,
      reserveLiquiditySupply: RESERVE_SUPPLY,
      feeReceiver: FEE_RECV,
      hostFeeReceiver: HOST_FEE,
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.feeBps).toBe(30);
  });

  test("returns ok:false account-absent when a key account missing", async () => {
    let calls = 0;
    const conn = {
      getAccountInfo: async (pk: any) => {
        // program exists
        if (pk.toBase58() === SOLEND_PROGRAM_ID) return { data: Buffer.alloc(1), executable: true };
        // reserve missing
        if (pk.toBase58() === RESERVE.toBase58()) return null;
        return { data: Buffer.alloc(1), executable: true };
      },
    };
    const r = await fetchSolendFlashLoanAccounts({
      connection: conn as any,
      reserve: RESERVE,
      lendingMarket: LENDING_MARKET,
      mint: MINT,
      authority: AUTHORITY,
      userTokenAccount: USER_TOKEN,
      reserveLiquiditySupply: RESERVE_SUPPLY,
      feeReceiver: FEE_RECV,
      hostFeeReceiver: HOST_FEE,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("account-absent");
  });
});