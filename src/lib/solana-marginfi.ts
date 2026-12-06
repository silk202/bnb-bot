/**
 * SOL FlashBolt — MarginFi v2 flash-loan builder.
 *
 * MarginFi v2 flash loans are bracketed by two top-level instructions:
 *   lending_account_start_flashloan(end_index) … lending_account_end_flashloan()
 * with arbitrary instructions (borrows, swaps, deposits) in between. The start
 * instruction records the index of the matching end instruction via the
 * instructions sysvar; the end runs the risk engine's health check. No fee.
 *
 * Discriminators are the standard Anchor `global:<name>` sha256 prefixes,
 * verified against the Carbon marginfi-v2 decoder (end = 697cc96a9902089c)
 * and the marginfi-v2 program source.
 *
 * Reality check (honest):
 *   • Mainnet: the marginfi v2 program is deployed and executable.
 *   • Devnet: the program account is absent.
 *
 * This module never signs or broadcasts. The end instruction requires oracle
 * accounts as remaining accounts (one per active bank); callers supply them.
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

/** MarginFi v2 program. */
export const MARGINFI_V2_PROGRAM_ID = "MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA";

/** Discriminator for `lending_account_start_flashloan` (args: end_index: u64). */
export const MARGINFI_START_FLASHLOAN_DISCRIMINATOR = Buffer.from([
  0x0e, 0x83, 0x21, 0xdc, 0x51, 0xba, 0xb4, 0x6b,
]);

/** Discriminator for `lending_account_end_flashloan` (no args). */
export const MARGINFI_END_FLASHLOAN_DISCRIMINATOR = Buffer.from([
  0x69, 0x7c, 0xc9, 0x6a, 0x99, 0x02, 0x08, 0x9c,
]);

/** Instructions sysvar. */
export const INSTRUCTIONS_SYSVAR_ID = "Sysvar1nstructions1111111111111111111111111";

/** SPL Token program. */
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface MarginfiFlashLoanAccounts {
  /** MarginFi account (writable). */
  marginfiAccount: PublicKey;
  /** MarginFi group (readonly). */
  group: PublicKey;
  /** Account authority (signer). */
  authority: PublicKey;
  /** Instructions sysvar. */
  instructionSysvar: PublicKey;
  /** Oracle accounts required by the end health check (remaining). */
  oracles: PublicKey[];
}

export interface MarginfiFlashLoanBracket {
  transaction: Transaction;
  startInstruction: TransactionInstruction;
  endInstruction: TransactionInstruction;
  customInstructions: TransactionInstruction[];
}

export type MarginfiFetchResult =
  | { ok: true; accounts: { marginfiAccount: PublicKey; group: PublicKey; authority: PublicKey; instructionSysvar: PublicKey; oracles: PublicKey[] } }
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
 * Build `lending_account_start_flashloan(end_index)`. Accounts: marginfi_account,
 * authority, ixs_sysvar.
 */
export function buildMarginfiStartFlashloanInstruction(
  accounts: MarginfiFlashLoanAccounts,
  endIndex: number,
): TransactionInstruction {
  const data = Buffer.concat([
    MARGINFI_START_FLASHLOAN_DISCRIMINATOR,
    u64ToLeBytes(BigInt(endIndex)),
  ]);

  return new TransactionInstruction({
    programId: new PublicKey(MARGINFI_V2_PROGRAM_ID),
    keys: [
      { pubkey: accounts.marginfiAccount, isSigner: false, isWritable: true },
      { pubkey: accounts.authority, isSigner: true, isWritable: false },
      { pubkey: accounts.instructionSysvar, isSigner: false, isWritable: false },
    ],
    data,
  });
}

/**
 * Build `lending_account_end_flashloan()`. Accounts: marginfi_account, group,
 * authority, plus oracle accounts as remaining.
 */
export function buildMarginfiEndFlashloanInstruction(
  accounts: MarginfiFlashLoanAccounts,
): TransactionInstruction {
  const keys = [
    { pubkey: accounts.marginfiAccount, isSigner: false, isWritable: true },
    { pubkey: accounts.group, isSigner: false, isWritable: false },
    { pubkey: accounts.authority, isSigner: true, isWritable: false },
  ];
  for (const o of accounts.oracles) {
    keys.push({ pubkey: o, isSigner: false, isWritable: false });
  }

  return new TransactionInstruction({
    programId: new PublicKey(MARGINFI_V2_PROGRAM_ID),
    keys,
    data: Buffer.from(MARGINFI_END_FLASHLOAN_DISCRIMINATOR),
  });
}

// ---------------------------------------------------------------------------
// Bracket composition
// ---------------------------------------------------------------------------

export function composeMarginfiFlashLoanBracket(params: {
  accounts: MarginfiFlashLoanAccounts;
  customInstructions: TransactionInstruction[];
}): MarginfiFlashLoanBracket {
  // endIndex = number of instructions in the whole transaction.
  // We add: start (1) + custom (n) + end (1) => endIndex of end = n + 1 (0-based index of end).
  const total = 1 + params.customInstructions.length + 1;
  const endIndex = total - 1; // index of the end instruction

  const startIx = buildMarginfiStartFlashloanInstruction(params.accounts, endIndex);
  const endIx = buildMarginfiEndFlashloanInstruction(params.accounts);

  const transaction = new Transaction();
  transaction.add(startIx);
  for (const ix of params.customInstructions) transaction.add(ix);
  transaction.add(endIx);

  return {
    transaction,
    startInstruction: startIx,
    endInstruction: endIx,
    customInstructions: params.customInstructions,
  };
}

// ---------------------------------------------------------------------------
// Account fetching (honest)
// ---------------------------------------------------------------------------

export async function fetchMarginfiFlashLoanAccounts(params: {
  connection: { getAccountInfo: (pk: PublicKey) => Promise<{ data: Buffer | Uint8Array; executable?: boolean } | null> };
  marginfiAccount: PublicKey;
  group: PublicKey;
  authority: PublicKey;
  oracles?: PublicKey[];
}): Promise<MarginfiFetchResult> {
  const programId = new PublicKey(MARGINFI_V2_PROGRAM_ID);
  const programInfo = await params.connection.getAccountInfo(programId);
  if (!programInfo || programInfo.executable !== true) {
    return {
      ok: false,
      reason: "program-absent",
      message: `MarginFi v2 program ${MARGINFI_V2_PROGRAM_ID} is not deployed/executable on this cluster.`,
    };
  }

  const ma = await params.connection.getAccountInfo(params.marginfiAccount);
  if (!ma) {
    return {
      ok: false,
      reason: "marginfi-account-absent",
      message: `MarginFi account ${params.marginfiAccount.toBase58()} is absent on this cluster.`,
    };
  }

  const grp = await params.connection.getAccountInfo(params.group);
  if (!grp) {
    return {
      ok: false,
      reason: "group-absent",
      message: `MarginFi group ${params.group.toBase58()} is absent on this cluster.`,
    };
  }

  const INSTRUCTIONS_SYSVAR_ID = "Sysvar1nstructions1111111111111111111111111";
  return {
    ok: true,
    accounts: {
      marginfiAccount: params.marginfiAccount,
      group: params.group,
      authority: params.authority,
      instructionSysvar: new PublicKey(INSTRUCTIONS_SYSVAR_ID),
      oracles: params.oracles ?? [],
    },
  };
}