/**
 * SOL FlashBolt — Solend flash-loan borrow/repay builder.
 *
 * Solend's flash loan is a CPI-capable pair? No — `FlashBorrowReserveLiquidity`
 * and `FlashRepayReserveLiquidity` are top-level instructions (the legacy
 * `FlashLoan` CPI receiver is deprecated). The transaction shape is the same
 * bracket as Jupiter Lend:
 *
 *   [flash_borrow(amount), …custom legs, flash_repay(amount + fee)]
 *
 * Solend uses a single-byte instruction tag (not an 8-byte Anchor
 * discriminator): tag 19 = FlashBorrowReserveLiquidity, tag 20 =
 * FlashRepayReserveLiquidity. Layouts are taken from the Solend SDK
 * (solendprotocol/solana-program-library) and the docs.rs solend_sdk crate.
 *
 * Reality check (honest):
 *   • Mainnet: the Solend program is deployed and executable; flash loans carry
 *     a per-reserve fee (flash_loan_fee_wad) that must be repaid.
 *   • Devnet: the Solend program account is absent, so the bracket cannot be
 *     assembled there. `fetchSolendFlashLoanAccounts` reports that honestly.
 *
 * This module never signs or broadcasts.
 */

import {
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { Buffer } from "buffer";

// ---------------------------------------------------------------------------
// Verified constants
// ---------------------------------------------------------------------------

/** Solend token-lending program. */
export const SOLEND_PROGRAM_ID = "So1endDq2YkqhipRh3WViPa8hdiSpxWy6z3Z6tMCpAo";

/** Instruction tag for `FlashBorrowReserveLiquidity`. */
export const SOLEND_FLASH_BORROW_TAG = 19;

/** Instruction tag for `FlashRepayReserveLiquidity`. */
export const SOLEND_FLASH_REPAY_TAG = 20;

/** SPL Token program. */
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/** Instructions sysvar. */
export const INSTRUCTIONS_SYSVAR_ID = "Sysvar1nstructions1111111111111111111111111";

/** Clock sysvar (optional). */
export const CLOCK_SYSVAR_ID = "SysvarC1ock11111111111111111111111111111111";

/** System program. */
export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SolendFlashLoanAccounts {
  /** User transfer authority (signer). */
  authority: PublicKey;
  /** Reserve account (writable). */
  reserve: PublicKey;
  /** Lending market account. */
  lendingMarket: PublicKey;
  /** Derived lending market authority. */
  lendingMarketAuthority: PublicKey;
  /** Reserve liquidity supply token account (writable). */
  reserveLiquiditySupply: PublicKey;
  /** User's token account for the borrowed mint (writable). */
  userTokenAccount: PublicKey;
  /** Flash loan fee receiver (writable). */
  feeReceiver: PublicKey;
  /** Host fee receiver (writable). */
  hostFeeReceiver: PublicKey;
  /** Instructions sysvar. */
  instructionSysvar: PublicKey;
  /** Token program. */
  tokenProgram: PublicKey;
  /** Mint being borrowed. */
  mint: PublicKey;
}

export interface SolendFlashLoanBracket {
  transaction: Transaction;
  borrowInstruction: TransactionInstruction;
  repayInstruction: TransactionInstruction;
  customInstructions: TransactionInstruction[];
  borrowAmount: bigint;
  repayAmount: bigint;
  feeAmount: bigint;
}

export type SolendFetchResult =
  | { ok: true; accounts: SolendFlashLoanAccounts; feeBps: number }
  | { ok: false; reason: string; message: string };

// ---------------------------------------------------------------------------
// Instruction builders
// ---------------------------------------------------------------------------

function u64ToLeBytes(value: bigint): Buffer {
  const buf = Buffer.alloc(8);
  let v = value;
  for (let i = 0; i < 8; i++) {
    buf[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return buf;
}

/**
 * Build `FlashBorrowReserveLiquidity` (tag 19): data = [19, u64 amount].
 * Accounts per Solend SDK (7 accounts).
 */
export function buildSolendFlashBorrowInstruction(
  accounts: SolendFlashLoanAccounts,
  amount: bigint,
): TransactionInstruction {
  const data = Buffer.concat([
    Buffer.from([SOLEND_FLASH_BORROW_TAG]),
    u64ToLeBytes(amount),
  ]);

  return new TransactionInstruction({
    programId: new PublicKey(SOLEND_PROGRAM_ID),
    keys: [
      { pubkey: accounts.reserveLiquiditySupply, isSigner: false, isWritable: true }, // 0 source (reserve supply)
      { pubkey: accounts.userTokenAccount, isSigner: false, isWritable: true }, // 1 destination (user)
      { pubkey: accounts.reserve, isSigner: false, isWritable: true }, // 2 reserve
      { pubkey: accounts.lendingMarket, isSigner: false, isWritable: false }, // 3 lending market
      { pubkey: accounts.lendingMarketAuthority, isSigner: false, isWritable: false }, // 4 authority
      { pubkey: accounts.instructionSysvar, isSigner: false, isWritable: false }, // 5 sysvar
      { pubkey: accounts.tokenProgram, isSigner: false, isWritable: false }, // 6 token program
    ],
    data,
  });
}

/**
 * Build `FlashRepayReserveLiquidity` (tag 20): data = [20, u64 amount, u8 borrowIndex].
 * Accounts per Solend SDK (9 accounts).
 */
export function buildSolendFlashRepayInstruction(
  accounts: SolendFlashLoanAccounts,
  amount: bigint,
  borrowInstructionIndex: number,
): TransactionInstruction {
  const data = Buffer.concat([
    Buffer.from([SOLEND_FLASH_REPAY_TAG]),
    u64ToLeBytes(amount),
    Buffer.from([borrowInstructionIndex & 0xff]),
  ]);

  return new TransactionInstruction({
    programId: new PublicKey(SOLEND_PROGRAM_ID),
    keys: [
      { pubkey: accounts.userTokenAccount, isSigner: false, isWritable: true }, // 0 source (user)
      { pubkey: accounts.reserveLiquiditySupply, isSigner: false, isWritable: true }, // 1 destination (reserve supply)
      { pubkey: accounts.feeReceiver, isSigner: false, isWritable: true }, // 2 fee receiver
      { pubkey: accounts.hostFeeReceiver, isSigner: false, isWritable: true }, // 3 host fee receiver
      { pubkey: accounts.reserve, isSigner: false, isWritable: true }, // 4 reserve
      { pubkey: accounts.lendingMarket, isSigner: false, isWritable: false }, // 5 lending market
      { pubkey: accounts.authority, isSigner: true, isWritable: false }, // 6 user transfer authority
      { pubkey: accounts.instructionSysvar, isSigner: false, isWritable: false }, // 7 sysvar
      { pubkey: accounts.tokenProgram, isSigner: false, isWritable: false }, // 8 token program
    ],
    data,
  });
}

// ---------------------------------------------------------------------------
// Bracket composition
// ---------------------------------------------------------------------------

export function composeSolendFlashLoanBracket(params: {
  accounts: SolendFlashLoanAccounts;
  borrowAmount: bigint;
  repayAmount: bigint;
  feeAmount: bigint;
  customInstructions: TransactionInstruction[];
  borrowInstructionIndex?: number;
}): SolendFlashLoanBracket {
  const borrowIx = buildSolendFlashBorrowInstruction(params.accounts, params.borrowAmount);
  const repayIx = buildSolendFlashRepayInstruction(
    params.accounts,
    params.repayAmount,
    params.borrowInstructionIndex ?? 0,
  );

  const transaction = new Transaction();
  transaction.add(borrowIx);
  for (const ix of params.customInstructions) transaction.add(ix);
  transaction.add(repayIx);

  return {
    transaction,
    borrowInstruction: borrowIx,
    repayInstruction: repayIx,
    customInstructions: params.customInstructions,
    borrowAmount: params.borrowAmount,
    repayAmount: params.repayAmount,
    feeAmount: params.feeAmount,
  };
}

// ---------------------------------------------------------------------------
// Account fetching (honest)
// ---------------------------------------------------------------------------

export function deriveLendingMarketAuthority(lendingMarket: PublicKey): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [lendingMarket.toBuffer()],
    new PublicKey(SOLEND_PROGRAM_ID),
  );
  return pda;
}

export async function fetchSolendFlashLoanAccounts(params: {
  connection: { getAccountInfo: (pk: PublicKey) => Promise<{ data: Buffer | Uint8Array; executable?: boolean } | null> };
  reserve: PublicKey;
  lendingMarket: PublicKey;
  mint: PublicKey;
  authority: PublicKey;
  userTokenAccount: PublicKey;
  reserveLiquiditySupply: PublicKey;
  feeReceiver: PublicKey;
  hostFeeReceiver: PublicKey;
}): Promise<SolendFetchResult> {
  const programId = new PublicKey(SOLEND_PROGRAM_ID);
  const programInfo = await params.connection.getAccountInfo(programId);
  if (!programInfo || programInfo.executable !== true) {
    return {
      ok: false,
      reason: "program-absent",
      message: `Solend program ${SOLEND_PROGRAM_ID} is not deployed/executable on this cluster.`,
    };
  }

  const lendingMarketAuthority = deriveLendingMarketAuthority(params.lendingMarket);

  // Probe key accounts.
  const toProbe: { name: string; pk: PublicKey }[] = [
    { name: "reserve", pk: params.reserve },
    { name: "lendingMarket", pk: params.lendingMarket },
    { name: "reserveLiquiditySupply", pk: params.reserveLiquiditySupply },
    { name: "userTokenAccount", pk: params.userTokenAccount },
    { name: "feeReceiver", pk: params.feeReceiver },
  ];
  for (const d of toProbe) {
    const info = await params.connection.getAccountInfo(d.pk);
    if (!info) {
      return {
        ok: false,
        reason: "account-absent",
        message: `Solend ${d.name} account ${d.pk.toBase58()} is absent on this cluster.`,
      };
    }
  }

  return {
    ok: true,
    accounts: {
      authority: params.authority,
      reserve: params.reserve,
      lendingMarket: params.lendingMarket,
      lendingMarketAuthority,
      reserveLiquiditySupply: params.reserveLiquiditySupply,
      userTokenAccount: params.userTokenAccount,
      feeReceiver: params.feeReceiver,
      hostFeeReceiver: params.hostFeeReceiver,
      instructionSysvar: new PublicKey(INSTRUCTIONS_SYSVAR_ID),
      tokenProgram: new PublicKey(TOKEN_PROGRAM_ID),
      mint: params.mint,
    },
    // Solend's flash-loan fee is per-reserve (flash_loan_fee_wad). It is not
    // decoded here (reserve layout is large and not yet wired); use the
    // documented default of 0.3% (30 bps) rather than fabricating 0. Callers
    // that need the exact fee must decode the reserve config.
    feeBps: 30,
  };
}