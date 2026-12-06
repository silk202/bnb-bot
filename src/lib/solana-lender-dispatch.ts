/**
 * SOL FlashBolt — lender builder dispatcher.
 *
 * The dynamic lender rotation (`solana-flash-lenders.ts`) can pick Jupiter
 * Lend, MarginFi or Solend by name. Until this module existed those names
 * resolved to nothing: the builders in `solana-jupiter-lend.ts`,
 * `solana-marginfi.ts` and `solana-solend.ts` were never called from
 * anywhere, so "has builder" was a lie.
 *
 * This dispatcher is the single wiring point: given a lender name and the
 * already-fetched accounts + amounts, it calls the matching builder's
 * `compose*` function and returns the resulting bracket. It never fabricates
 * accounts or fees — callers must fetch them first (see the `fetch*`
 * functions) and pass them in. An unknown or unsupported lender returns
 * `{ ok: false }` instead of guessing.
 *
 * The three protocols have genuinely different bracket shapes (Jupiter Lend /
 * Solend are borrow→custom→repay; MarginFi is start→custom→end), so the
 * returned bracket is a discriminated union — callers branch on `kind`.
 */

import {
  composeFlashLoanBracket,
  type FlashLoanAccounts,
  type FlashLoanBracket,
} from "./solana-jupiter-lend";
import type { TransactionInstruction } from "@solana/web3.js";
import {
  composeMarginfiFlashLoanBracket,
  type MarginfiFlashLoanAccounts,
  type MarginfiFlashLoanBracket,
} from "./solana-marginfi";
import {
  composeSolendFlashLoanBracket,
  type SolendFlashLoanAccounts,
  type SolendFlashLoanBracket,
} from "./solana-solend";

export type LenderBracketKind = "jupiter-lend" | "marginfi" | "solend";

export type AnyFlashLoanBracket =
  | { kind: "jupiter-lend"; bracket: FlashLoanBracket }
  | { kind: "marginfi"; bracket: MarginfiFlashLoanBracket }
  | { kind: "solend"; bracket: SolendFlashLoanBracket };

export interface LenderDispatchParams {
  lender: string;
  /** Jupiter Lend accounts (required for Jupiter Lend). */
  jupiterAccounts?: FlashLoanAccounts;
  /** MarginFi accounts (required for MarginFi). */
  marginfiAccounts?: MarginfiFlashLoanAccounts;
  /** Solend accounts (required for Solend). */
  solendAccounts?: SolendFlashLoanAccounts;
  borrowAmount: bigint;
  repayAmount: bigint;
  feeAmount: bigint;
  customInstructions: TransactionInstruction[];
}

export type LenderDispatchResult =
  | { ok: true; kind: LenderBracketKind; bracket: AnyFlashLoanBracket["bracket"] }
  | { ok: false; reason: string; message: string };

/**
 * Build a flash-loan bracket for the given lender. Returns the bracket plus
 * its `kind` so callers can handle the differing instruction shapes honestly.
 */
export function buildBracketForLender(
  params: LenderDispatchParams,
): LenderDispatchResult {
  const custom = params.customInstructions;
  switch (params.lender) {
    case "Jupiter Lend": {
      if (!params.jupiterAccounts) {
        return { ok: false, reason: "missing-accounts", message: "Jupiter Lend accounts not fetched." };
      }
      const bracket = composeFlashLoanBracket({
        accounts: params.jupiterAccounts,
        borrowAmount: params.borrowAmount,
        repayAmount: params.repayAmount,
        feeAmount: params.feeAmount,
        customInstructions: custom,
      });
      return { ok: true, kind: "jupiter-lend", bracket };
    }
    case "MarginFi": {
      if (!params.marginfiAccounts) {
        return { ok: false, reason: "missing-accounts", message: "MarginFi accounts not fetched." };
      }
      const bracket = composeMarginfiFlashLoanBracket({
        accounts: params.marginfiAccounts,
        customInstructions: custom,
      });
      return { ok: true, kind: "marginfi", bracket };
    }
    case "Solend": {
      if (!params.solendAccounts) {
        return { ok: false, reason: "missing-accounts", message: "Solend accounts not fetched." };
      }
      const bracket = composeSolendFlashLoanBracket({
        accounts: params.solendAccounts,
        borrowAmount: params.borrowAmount,
        repayAmount: params.repayAmount,
        feeAmount: params.feeAmount,
        customInstructions: custom,
      });
      return { ok: true, kind: "solend", bracket };
    }
    default:
      return {
        ok: false,
        reason: "unsupported-lender",
        message: `No bracket builder is wired for lender "${params.lender}".`,
      };
  }
}

/** True when a bracket builder is wired for the lender name. */
export function lenderHasBuilder(name: string): boolean {
  return name === "Jupiter Lend" || name === "MarginFi" || name === "Solend";
}
