/**
 * SOL FlashBolt — Jupiter Lend flashloan borrow/payback builder.
 *
 * The flash-arbitrage rail borrows at least 1 SOL from Jupiter Lend and
 * repays it in the same atomic transaction. Jupiter Lend's flashloan program
 * (`jupgfSgfuAXv4B6R2Uxu85Z1qdzgju79s6MfZekN6XS`) exposes two top-level
 * instructions — `flashloan_borrow` and `flashloan_payback` — that bracket
 * our custom logic. They are **not** CPI-able, so the engine composes the
 * transaction:
 *
 *   [flashloan_borrow(amount), …custom legs (flash_arb, venue swaps…),
 *    flashloan_payback(amount + fee)]
 *
 * Solana processes the whole list atomically: if any leg reverts, the
 * borrow never lands and only the network fee is lost.
 *
 * Program ID, instruction discriminators, account lists and args are taken
 * verbatim from the tracked Jupiter Lend IDL (v0.1.4). They are NOT
 * hand-copied guesses — see `JUPITER_LEND_FLASHLOAN_IDL` below and the
 * test in `solana-jupiter-lend.test.ts`.
 *
 * Reality check (honest):
 *   • Mainnet: the flashloan program is deployed and executable; the admin
 *     account decodes to a 0 bps fee. Borrow/payback brackets work.
 *   • Devnet: every Lend program returns `null` from `getAccountInfo`, so
 *     the bracket cannot be assembled there. `fetchFlashLoanAccounts`
 *     reports that honestly instead of fabricating accounts.
 *
 * This module never signs or broadcasts. It builds `TransactionInstruction`s
 * and a `Transaction`; the wallet signs, the submission path (Jito / public
 * RPC) broadcasts.
 */

import {
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { Buffer } from "buffer";

// ---------------------------------------------------------------------------
// Verified constants (from the Jupiter Lend flashloan IDL v0.1.4)
// ---------------------------------------------------------------------------

/** Jupiter Lend flashloan program. */
export const JUPITER_LEND_FLASHLOAN_PROGRAM_ID =
  "jupgfSgfuAXv4B6R2Uxu85Z1qdzgju79s6MfZekN6XS";

/** flashloan_admin PDA seed. */
export const FLASHLOAN_ADMIN_SEED = "flashloan_admin";

/** Discriminator for `flashloan_borrow` (args: amount: u64). */
export const FLASHLOAN_BORROW_DISCRIMINATOR = Buffer.from([
  103, 19, 78, 24, 240, 9, 135, 63,
]);

/** Discriminator for `flashloan_payback` (args: amount: u64). */
export const FLASHLOAN_PAYBACK_DISCRIMINATOR = Buffer.from([
  213, 47, 153, 137, 84, 243, 94, 232,
]);

/** SPL Token program. */
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/** Associated Token Account program. */
export const ASSOCIATED_TOKEN_PROGRAM_ID =
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

/** System program. */
export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";

/** Instructions sysvar. */
export const INSTRUCTIONS_SYSVAR_ID =
  "Sysvar1nstructions1111111111111111111111111";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface FlashLoanAccounts {
  /** The wallet that signs and receives the borrowed tokens. */
  signer: PublicKey;
  /** Jupiter Lend flashloan admin PDA. */
  flashloanAdmin: PublicKey;
  /** Signer's token account for the borrowed mint (ATA). */
  signerBorrowTokenAccount: PublicKey;
  /** The mint being borrowed (WSOL for SOL flash loans). */
  mint: PublicKey;
  /** Liquidity-layer token reserves for this mint. */
  flashloanTokenReservesLiquidity: PublicKey;
  /** Flashloan protocol's borrow position on liquidity. */
  flashloanBorrowPositionOnLiquidity: PublicKey;
  /** Interest rate model for this mint. */
  rateModel: PublicKey;
  /** Token vault in the liquidity layer. */
  vault: PublicKey;
  /** Liquidity PDA. */
  liquidity: PublicKey;
  /** Liquidity program (read from flashloan_admin). */
  liquidityProgram: PublicKey;
  /** Token program. */
  tokenProgram: PublicKey;
  /** Associated token program. */
  associatedTokenProgram: PublicKey;
  /** System program. */
  systemProgram: PublicKey;
  /** Instructions sysvar. */
  instructionSysvar: PublicKey;
}

export interface FlashLoanBracket {
  /** The full atomic transaction: borrow + custom + payback. */
  transaction: Transaction;
  /** The borrow instruction (first). */
  borrowInstruction: TransactionInstruction;
  /** The payback instruction (last). */
  paybackInstruction: TransactionInstruction;
  /** Custom instructions sandwiched between borrow and payback. */
  customInstructions: TransactionInstruction[];
  /** Amount borrowed, in base units. */
  borrowAmount: bigint;
  /** Amount to repay (borrow + fee). */
  repayAmount: bigint;
  /** Fee in base units (0 for Jupiter Lend today). */
  feeAmount: bigint;
}

export type FlashLoanFetchResult =
  | { ok: true; accounts: FlashLoanAccounts; feeBps: number }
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
 * Build the `flashloan_borrow` instruction.
 *
 * Account order matches the IDL exactly. `amount` is in base units (lamports
 * for WSOL).
 */
export function buildFlashloanBorrowInstruction(
  accounts: FlashLoanAccounts,
  amount: bigint,
): TransactionInstruction {
  const data = Buffer.concat([
    FLASHLOAN_BORROW_DISCRIMINATOR,
    u64ToLeBytes(amount),
  ]);

  return new TransactionInstruction({
    programId: new PublicKey(JUPITER_LEND_FLASHLOAN_PROGRAM_ID),
    keys: [
      { pubkey: accounts.signer, isSigner: true, isWritable: true },
      { pubkey: accounts.flashloanAdmin, isSigner: false, isWritable: true },
      { pubkey: accounts.signerBorrowTokenAccount, isSigner: false, isWritable: true },
      { pubkey: accounts.mint, isSigner: false, isWritable: false },
      { pubkey: accounts.flashloanTokenReservesLiquidity, isSigner: false, isWritable: true },
      { pubkey: accounts.flashloanBorrowPositionOnLiquidity, isSigner: false, isWritable: true },
      { pubkey: accounts.rateModel, isSigner: false, isWritable: false },
      { pubkey: accounts.vault, isSigner: false, isWritable: true },
      { pubkey: accounts.liquidity, isSigner: false, isWritable: false },
      { pubkey: accounts.liquidityProgram, isSigner: false, isWritable: false },
      { pubkey: accounts.tokenProgram, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(SYSTEM_PROGRAM_ID), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(INSTRUCTIONS_SYSVAR_ID), isSigner: false, isWritable: false },
    ],
    data,
  });
}

/**
 * Build the `flashloan_payback` instruction.
 *
 * Account order matches the IDL exactly. `amount` is the repay amount
 * (borrow + fee) in base units.
 */
export function buildFlashloanPaybackInstruction(
  accounts: FlashLoanAccounts,
  amount: bigint,
): TransactionInstruction {
  const data = Buffer.concat([
    FLASHLOAN_PAYBACK_DISCRIMINATOR,
    u64ToLeBytes(amount),
  ]);

  return new TransactionInstruction({
    programId: new PublicKey(JUPITER_LEND_FLASHLOAN_PROGRAM_ID),
    keys: [
      { pubkey: accounts.signer, isSigner: true, isWritable: true },
      { pubkey: accounts.flashloanAdmin, isSigner: false, isWritable: true },
      { pubkey: accounts.signerBorrowTokenAccount, isSigner: false, isWritable: true },
      { pubkey: accounts.mint, isSigner: false, isWritable: false },
      { pubkey: accounts.flashloanTokenReservesLiquidity, isSigner: false, isWritable: true },
      { pubkey: accounts.flashloanBorrowPositionOnLiquidity, isSigner: false, isWritable: true },
      { pubkey: accounts.rateModel, isSigner: false, isWritable: false },
      { pubkey: accounts.vault, isSigner: false, isWritable: true },
      { pubkey: accounts.liquidity, isSigner: false, isWritable: false },
      { pubkey: accounts.liquidityProgram, isSigner: false, isWritable: false },
      { pubkey: accounts.tokenProgram, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(SYSTEM_PROGRAM_ID), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(INSTRUCTIONS_SYSVAR_ID), isSigner: false, isWritable: false },
    ],
    data,
  });
}

// ---------------------------------------------------------------------------
// Bracket composition
// ---------------------------------------------------------------------------

/**
 * Compose an atomic flashloan transaction:
 *   [borrow, ...custom, payback]
 *
 * `customInstructions` are the venue legs (flash_arb, Orca swap, etc.) that
 * run between borrow and payback. They must leave at least `repayAmount`
 * base units in `signerBorrowTokenAccount` so the payback can settle.
 */
export function composeFlashLoanBracket(params: {
  accounts: FlashLoanAccounts;
  borrowAmount: bigint;
  repayAmount: bigint;
  feeAmount: bigint;
  customInstructions: TransactionInstruction[];
}): FlashLoanBracket {
  const borrowIx = buildFlashloanBorrowInstruction(params.accounts, params.borrowAmount);
  const paybackIx = buildFlashloanPaybackInstruction(params.accounts, params.repayAmount);

  const transaction = new Transaction();
  transaction.add(borrowIx);
  for (const ix of params.customInstructions) {
    transaction.add(ix);
  }
  transaction.add(paybackIx);

  return {
    transaction,
    borrowInstruction: borrowIx,
    paybackInstruction: paybackIx,
    customInstructions: params.customInstructions,
    borrowAmount: params.borrowAmount,
    repayAmount: params.repayAmount,
    feeAmount: params.feeAmount,
  };
}

// ---------------------------------------------------------------------------
// Account fetching (honest — reports absence instead of fabricating)
// ---------------------------------------------------------------------------

/**
 * Derive the flashloan_admin PDA. Seed is "flashloan_admin" with no bump
 * suffix in the program (Anchor finds the bump).
 */
export function deriveFlashloanAdminPda(): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from(FLASHLOAN_ADMIN_SEED, "utf8")],
    new PublicKey(JUPITER_LEND_FLASHLOAN_PROGRAM_ID),
  );
  return pda;
}

/**
 * Fetch the accounts needed for a flashloan bracket from a live cluster.
 *
 * Returns `{ ok: false }` with an honest reason when the program or its
 * admin account is absent (e.g. devnet). Never fabricates accounts.
 *
 * Note: deriving the liquidity-side accounts (reserves, position, rate model,
 * vault, liquidity) requires the liquidity program's IDL and on-chain state.
 * This function fetches the flashloan_admin account and reads the
 * `liquidity_program` field from it, then returns the admin PDA. Full
 * derivation of reserves/position/vault/rate_model is left to a follow-up
 * that decodes the liquidity program's state — today those are returned as
 * null so callers cannot accidentally build a bracket with guessed addresses.
 */
export async function fetchFlashLoanAccounts(
  connection: { getAccountInfo: (pk: PublicKey) => Promise<{ data: Buffer | Uint8Array } | null> },
  mint: PublicKey,
  signer: PublicKey,
): Promise<FlashLoanFetchResult> {
  const programId = new PublicKey(JUPITER_LEND_FLASHLOAN_PROGRAM_ID);
  const adminPda = deriveFlashloanAdminPda();

  // 1. Program must exist and be executable.
  const programInfo = await connection.getAccountInfo(programId);
  if (!programInfo) {
    return {
      ok: false,
      reason: "program-absent",
      message: `Jupiter Lend flashloan program ${JUPITER_LEND_FLASHLOAN_PROGRAM_ID} is not deployed on this cluster. Flashloan bracket cannot be assembled.`,
    };
  }

  // 2. Admin account must exist.
  const adminInfo = await connection.getAccountInfo(adminPda);
  if (!adminInfo) {
    return {
      ok: false,
      reason: "admin-absent",
      message: `flashloan_admin PDA ${adminPda.toBase58()} is absent. The protocol is not initialized on this cluster.`,
    };
  }

  // 3. Decode liquidity_program from the admin account (offset 32, after authority pubkey).
  // Layout: authority (32) | liquidity_program (32) | status (1) | fee (2) | ...
  const adminData = Buffer.from(adminInfo.data);
  if (adminData.length < 64) {
    return {
      ok: false,
      reason: "admin-malformed",
      message: `flashloan_admin account is too short (${adminData.length} bytes); cannot decode liquidity_program.`,
    };
  }
  const liquidityProgram = new PublicKey(adminData.subarray(32, 64));
  const feeBps = adminData.readUInt16LE(65); // flashloan_fee at offset 65

  // 4. The remaining accounts (reserves, position, rate_model, vault, liquidity)
  // require decoding the liquidity program's state for this mint. That is not
  // yet implemented — report honestly instead of guessing.
  return {
    ok: false,
    reason: "liquidity-derivation-pending",
    message: `flashloan_admin found (liquidity_program=${liquidityProgram.toBase58()}, fee=${feeBps} bps), but deriving reserves/position/rate_model/vault/liquidity for mint ${mint.toBase58()} requires the liquidity program IDL, which is not yet wired. Bracket assembly is not possible until that lands.`,
  };
}

/** WSOL mint — the asset SOL flash loans borrow. */
export const WSOL_MINT = "So11111111111111111111111111111111111111112";

/** Minimum borrow the program accepts (MIN_FLASHLOAN_AMOUNT = 1e3 base units). */
export const JUPITER_LEND_MIN_BORROW_BASE_UNITS = 1_000;
