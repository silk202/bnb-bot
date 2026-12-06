import { describe, expect, test } from "bun:test";
import {
  JUPITER_LEND_FLASHLOAN_PROGRAM_ID,
  deriveBorrowPositionPda,
  JUPITER_LEND_WSOL_BORROW_POSITION_PDA,
  FLASHLOAN_BORROW_DISCRIMINATOR,
  FLASHLOAN_PAYBACK_DISCRIMINATOR,
  buildFlashloanBorrowInstruction,
  buildFlashloanPaybackInstruction,
  composeFlashLoanBracket,
  deriveFlashloanAdminPda,
  fetchFlashLoanAccounts,
  JUPITER_LEND_LIQUIDITY_PROGRAM_ID,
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

describe("fetchFlashLoanAccounts", () => {
  const mint = new PublicKey(WSOL_MINT);
  const signer = new PublicKey("11111111111111111111111111111112");
  const liq = new PublicKey(JUPITER_LEND_LIQUIDITY_PROGRAM_ID);
  const adminPda = deriveFlashloanAdminPda();

  function makeAdminData(liquidityProgram: string = JUPITER_LEND_LIQUIDITY_PROGRAM_ID): Buffer {
    const buf = Buffer.alloc(93);
    // 8-byte discriminator
    const disc = Buffer.from([162, 161, 45, 28, 131, 91, 202, 88]);
    disc.copy(buf, 0);
    // authority (32) zeros
    new PublicKey(liquidityProgram).toBuffer().copy(buf, 40);
    buf[72] = 1; // status
    buf.writeUInt16LE(0, 73); // fee
    return buf;
  }

  test("returns ok:false program-absent when flashloan program missing", async () => {
    const conn = {
      getAccountInfo: async () => null,
    };
    const r = await fetchFlashLoanAccounts(conn as any, mint, signer);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("program-absent");
  });

  test("returns ok:false program-absent when program exists but not executable", async () => {
    const conn = {
      getAccountInfo: async () => ({ data: Buffer.alloc(1), executable: false }),
    };
    const r = await fetchFlashLoanAccounts(conn as any, mint, signer);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("program-absent");
  });

  test("returns ok:false admin-absent when admin PDA missing", async () => {
    const conn = {
      getAccountInfo: async (pk: PublicKey) => {
        if (pk.toBase58() === new (require("@solana/web3.js").PublicKey)(JUPITER_LEND_FLASHLOAN_PROGRAM_ID).toBase58()) {
          return { data: Buffer.alloc(0), executable: true } as any;
        }
        return null;
      },
    };
    const r = await fetchFlashLoanAccounts(conn as any, mint, signer);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("admin-absent");
  });

  test("returns ok:false liquidity-program-mismatch when admin names wrong program", async () => {
    const conn = {
      getAccountInfo: async (pk: PublicKey) => {
        if (pk.toBase58() === new (require("@solana/web3.js").PublicKey)(JUPITER_LEND_FLASHLOAN_PROGRAM_ID).toBase58()) {
          return { data: Buffer.alloc(1), executable: true } as any;
        }
        if (pk.toBase58() === adminPda.toBase58()) {
          return { data: makeAdminData("11111111111111111111111111111111") } as any;
        }
        return null;
      },
    };
    const r = await fetchFlashLoanAccounts(conn as any, mint, signer);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("liquidity-program-mismatch");
  });

  test("returns ok:true with derived accounts when all exist", async () => {
    const adminData = makeAdminData();
    const conn = {
      getAccountInfo: async (pk: PublicKey) => {
        // program + admin + all derived accounts exist
        return { data: adminData, executable: true } as any;
      },
    };
    const r = await fetchFlashLoanAccounts(conn as any, mint, signer);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.feeBps).toBe(0);
      expect(r.accounts.liquidityProgram.toBase58()).toBe(JUPITER_LEND_LIQUIDITY_PROGRAM_ID);
      expect(r.accounts.flashloanAdmin.toBase58()).toBe(adminPda.toBase58());
      // derived pdas should be deterministic
      expect(r.accounts.mint.toBase58()).toBe(WSOL_MINT);
    }
  });

  test("returns ok:false derived-account-absent when a derived account missing", async () => {
    const adminData = makeAdminData();
    let calls = 0;
    const conn = {
      getAccountInfo: async (pk: PublicKey) => {
        if (pk.toBase58() === new (require("@solana/web3.js").PublicKey)(JUPITER_LEND_FLASHLOAN_PROGRAM_ID).toBase58()) {
          return { data: Buffer.alloc(1), executable: true } as any;
        }
        // admin returns data
        if (pk.toBase58() === adminPda.toBase58()) {
          return { data: adminData, executable: true } as any;
        }
        // derived accounts: return null for all (simulate missing)
        return null;
      },
    };
    const r = await fetchFlashLoanAccounts(conn as any, mint, signer);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("derived-account-absent");
  });

  test("returns ok:false admin-malformed when admin data too short", async () => {
    const conn = {
      getAccountInfo: async (pk: PublicKey) => {
        if (pk.toBase58() === new (require("@solana/web3.js").PublicKey)(JUPITER_LEND_FLASHLOAN_PROGRAM_ID).toBase58()) {
          return { data: Buffer.alloc(1), executable: true } as any;
        }
        if (pk.toBase58() === adminPda.toBase58()) {
          return { data: Buffer.alloc(10), executable: true } as any;
        }
        return null;
      },
    };
    const r = await fetchFlashLoanAccounts(conn as any, mint, signer);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("admin-malformed");
  });

  test("returns ok:true and decodes feeBps from admin account", async () => {
    const adminData = makeAdminData();
    // write a non-zero fee word
    adminData.writeUInt16LE(25, 73);
    const conn = {
      getAccountInfo: async (pk: PublicKey) => {
        return { data: pk.toBase58() === adminPda.toBase58() ? adminData : adminData, executable: true } as any;
      },
    };
    const r = await fetchFlashLoanAccounts(conn as any, mint, signer);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.feeBps).toBe(25);
  });
});

describe("borrow position PDA", () => {
  test("derives the verified mainnet borrow position for WSOL + flashloan admin", () => {
    const pda = deriveBorrowPositionPda(new PublicKey(WSOL_MINT));
    expect(pda.toBase58()).toBe(JUPITER_LEND_WSOL_BORROW_POSITION_PDA);
  });

  test("deriveBorrowPositionPda is deterministic", () => {
    const a = deriveBorrowPositionPda(new PublicKey(WSOL_MINT));
    const b = deriveBorrowPositionPda(new PublicKey(WSOL_MINT));
    expect(a.toBase58()).toBe(b.toBase58());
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
