import { describe, expect, test } from "bun:test";
import {
  MARGINFI_V2_PROGRAM_ID,
  MARGINFI_START_FLASHLOAN_DISCRIMINATOR,
  MARGINFI_END_FLASHLOAN_DISCRIMINATOR,
  buildMarginfiStartFlashloanInstruction,
  buildMarginfiEndFlashloanInstruction,
  composeMarginfiFlashLoanBracket,
  fetchMarginfiFlashLoanAccounts,
} from "./solana-marginfi";
import { PublicKey } from "@solana/web3.js";

const MARGINFI_ACCOUNT = new PublicKey("11111111111111111111111111111112");
const GROUP = new PublicKey("11111111111111111111111111111113");
const AUTHORITY = new PublicKey("11111111111111111111111111111114");
const ORACLE = new PublicKey("11111111111111111111111111111115");

function makeAccounts(oracles: PublicKey[] = []) {
  return {
    marginfiAccount: MARGINFI_ACCOUNT,
    group: GROUP,
    authority: AUTHORITY,
    instructionSysvar: new PublicKey("Sysvar1nstructions1111111111111111111111111"),
    oracles,
  };
}

describe("MarginFi v2 flashloan builder", () => {
  test("program id matches", () => {
    expect(MARGINFI_V2_PROGRAM_ID).toBe("MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA");
  });

  test("start discriminator matches", () => {
    expect(Array.from(MARGINFI_START_FLASHLOAN_DISCRIMINATOR)).toEqual([
      0x0e, 0x83, 0x21, 0xdc, 0x51, 0xba, 0xb4, 0x6b,
    ]);
  });

  test("end discriminator matches", () => {
    expect(Array.from(MARGINFI_END_FLASHLOAN_DISCRIMINATOR)).toEqual([
      0x69, 0x7c, 0xc9, 0x6a, 0x99, 0x02, 0x08, 0x9c,
    ]);
  });

  test("buildMarginfiStartFlashloanInstruction encodes discriminator + endIndex", () => {
    const accounts = makeAccounts();
    const ix = buildMarginfiStartFlashloanInstruction(accounts, 2);
    expect(ix.programId.toBase58()).toBe(MARGINFI_V2_PROGRAM_ID);
    expect(ix.keys.length).toBe(3);
    expect(ix.data.length).toBe(16);
    // endIndex = 2
    expect(ix.data.readBigUInt64LE(8)).toBe(2n);
  });

  test("buildMarginfiEndFlashloanInstruction includes oracles as remaining", () => {
    const accounts = makeAccounts([ORACLE]);
    const ix = buildMarginfiEndFlashloanInstruction(accounts);
    expect(ix.programId.toBase58()).toBe(MARGINFI_V2_PROGRAM_ID);
    expect(ix.keys.length).toBe(4);
    expect(ix.data.length).toBe(8);
  });

  test("composeMarginfiFlashLoanBracket assembles start + custom + end", () => {
    const accounts = makeAccounts();
    const custom = [new (require("@solana/web3.js").TransactionInstruction)({
      programId: new PublicKey("11111111111111111111111111111111"),
      keys: [],
      data: Buffer.from([]),
    })];
    const bracket = composeMarginfiFlashLoanBracket({
      accounts,
      customInstructions: custom,
    });
    expect(bracket.transaction.instructions.length).toBe(3);
    expect(bracket.startInstruction).toBe(bracket.transaction.instructions[0]);
    expect(bracket.endInstruction).toBe(bracket.transaction.instructions[2]);
    expect(bracket.customInstructions.length).toBe(1);
  });

  test("start endIndex equals index of end instruction", () => {
    const accounts = makeAccounts();
    const custom = [new (require("@solana/web3.js").TransactionInstruction)({
      programId: new PublicKey("11111111111111111111111111111111"),
      keys: [],
      data: Buffer.from([]),
    })];
    const bracket = composeMarginfiFlashLoanBracket({ accounts, customInstructions: custom });
    const startIx = bracket.startInstruction;
    // endIndex should be 2 (start=0, custom=1, end=2)
    expect(startIx.data.readBigUInt64LE(8)).toBe(2n);
  });
});

describe("fetchMarginfiFlashLoanAccounts", () => {
  test("returns ok:false program-absent when program missing", async () => {
    const conn = { getAccountInfo: async () => null };
    const r = await fetchMarginfiFlashLoanAccounts({
      connection: conn as any,
      marginfiAccount: MARGINFI_ACCOUNT,
      group: GROUP,
      authority: AUTHORITY,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("program-absent");
  });

  test("returns ok:false program-absent when program exists but not executable", async () => {
    const conn = { getAccountInfo: async () => ({ data: Buffer.alloc(1), executable: false }) };
    const r = await fetchMarginfiFlashLoanAccounts({
      connection: conn as any,
      marginfiAccount: MARGINFI_ACCOUNT,
      group: GROUP,
      authority: AUTHORITY,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("program-absent");
  });

  test("returns ok:true when accounts exist", async () => {
    const conn = { getAccountInfo: async () => ({ data: Buffer.alloc(1), executable: true }) };
    const r = await fetchMarginfiFlashLoanAccounts({
      connection: conn as any,
      marginfiAccount: MARGINFI_ACCOUNT,
      group: GROUP,
      authority: AUTHORITY,
    });
    expect(r.ok).toBe(true);
  });

  test("returns ok:false marginfi-account-absent when account missing", async () => {
    const conn = {
      getAccountInfo: async (pk: any) => {
        if (pk.toBase58() === MARGINFI_V2_PROGRAM_ID) return { data: Buffer.alloc(1), executable: true };
        if (pk.toBase58() === MARGINFI_ACCOUNT.toBase58()) return null;
        return { data: Buffer.alloc(1), executable: true };
      },
    };
    const r = await fetchMarginfiFlashLoanAccounts({
      connection: conn as any,
      marginfiAccount: MARGINFI_ACCOUNT,
      group: GROUP,
      authority: AUTHORITY,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("marginfi-account-absent");
  });

  test("returns ok:false group-absent when group missing", async () => {
    const conn = {
      getAccountInfo: async (pk: any) => {
        if (pk.toBase58() === MARGINFI_V2_PROGRAM_ID) return { data: Buffer.alloc(1), executable: true };
        if (pk.toBase58() === GROUP.toBase58()) return null;
        return { data: Buffer.alloc(1), executable: true };
      },
    };
    const r = await fetchMarginfiFlashLoanAccounts({
      connection: conn as any,
      marginfiAccount: MARGINFI_ACCOUNT,
      group: GROUP,
      authority: AUTHORITY,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("group-absent");
  });

  test("success returns instructionSysvar", async () => {
    const conn = { getAccountInfo: async () => ({ data: Buffer.alloc(1), executable: true }) };
    const r = await fetchMarginfiFlashLoanAccounts({
      connection: conn as any,
      marginfiAccount: MARGINFI_ACCOUNT,
      group: GROUP,
      authority: AUTHORITY,
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.accounts.instructionSysvar.toBase58()).toBe("Sysvar1nstructions1111111111111111111111111");
  });
});