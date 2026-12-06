/**
 * SOL FlashBolt — unified lender account fetcher for the flash-arb rail.
 *
 * The lender dispatch (`solana-lender-dispatch.ts`) builds brackets from
 * already-fetched accounts, but nothing actually fetched them, so every
 * live run failed with `missing-accounts`. This module is the single fetch
 * entry point: given a lender name + a live connection + signer + mint, it
 * calls the matching protocol's `fetch*` function and returns the accounts
 * in the shape the dispatcher expects.
 *
 * Protocols that need user-supplied account addresses (MarginFi group/account,
 * Solend reserve/market) report `accounts-not-configured` honestly when
 * those are absent instead of fabricating them. Jupiter Lend derives every
 * account from on-chain seeds and only needs (connection, mint, signer).
 *
 * Nothing here mocks or fabricates. Real I/O only.
 */

import { PublicKey } from "@solana/web3.js";
import type { FlashLoanAccounts } from "./solana-jupiter-lend";
import type { MarginfiFlashLoanAccounts } from "./solana-marginfi";
import type { SolendFlashLoanAccounts } from "./solana-solend";

export interface LenderAccountFetchParams {
  lender: string;
  connection: { getAccountInfo: (pk: PublicKey) => Promise<{ data: Buffer | Uint8Array; executable?: boolean } | null> };
  signer: PublicKey;
  mint: PublicKey;
  /** MarginFi: the marginfi account (user-supplied). */
  marginfiAccount?: PublicKey;
  /** MarginFi: the group (user-supplied). */
  marginfiGroup?: PublicKey;
  /** MarginFi: oracle accounts for the end health check. */
  marginfiOracles?: PublicKey[];
  /** Solend: reserve (user-supplied). */
  solendReserve?: PublicKey;
  /** Solend: lending market (user-supplied). */
  solendLendingMarket?: PublicKey;
  /** Solend: user token account for the borrowed mint. */
  solendUserTokenAccount?: PublicKey;
  /** Solend: reserve liquidity supply. */
  solendReserveLiquiditySupply?: PublicKey;
  /** Solend: fee receiver. */
  solendFeeReceiver?: PublicKey;
  /** Solend: host fee receiver. */
  solendHostFeeReceiver?: PublicKey;
}

export type LenderAccountFetchResult =
  | {
      ok: true;
      jupiterAccounts?: FlashLoanAccounts;
      marginfiAccounts?: MarginfiFlashLoanAccounts;
      solendAccounts?: SolendFlashLoanAccounts;
      feeBps: number;
    }
  | { ok: false; reason: string; message: string };

/**
 * Validate that `value` is a base58-encoded Solana public key (32 bytes).
 * Used by the Strategy UI and the scanner to reject malformed inputs before
 * any RPC call. Returns false for empty/whitespace (callers treat empty as
 * "not configured", which is allowed).
 */
export function isValidBase58Pubkey(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === "") return true; // empty = not configured, allowed
  try {
    // PublicKey constructor validates base58 + length (32 bytes).
    const pk = new PublicKey(trimmed);
    return pk.toBase58() === trimmed;
  } catch {
    return false;
  }
}

export async function fetchLenderAccounts(
  params: LenderAccountFetchParams,
): Promise<LenderAccountFetchResult> {
  switch (params.lender) {
    case "Jupiter Lend": {
      const { fetchFlashLoanAccounts } = await import("./solana-jupiter-lend");
      const r = await fetchFlashLoanAccounts(params.connection, params.mint, params.signer);
      if (!r.ok) return { ok: false, reason: r.reason, message: r.message };
      return { ok: true, jupiterAccounts: r.accounts, feeBps: r.feeBps };
    }
    case "MarginFi": {
      if (!params.marginfiAccount || !params.marginfiGroup) {
        return {
          ok: false,
          reason: "accounts-not-configured",
          message: "MarginFi flash-loan accounts are not configured (marginfiAccount/group missing). Set them in Strategy before arming the solcontract rail.",
        };
      }
      const { fetchMarginfiFlashLoanAccounts } = await import("./solana-marginfi");
      const r = await fetchMarginfiFlashLoanAccounts({
        connection: params.connection,
        marginfiAccount: params.marginfiAccount,
        group: params.marginfiGroup,
        authority: params.signer,
        oracles: params.marginfiOracles,
      });
      if (!r.ok) return { ok: false, reason: r.reason, message: r.message };
      return { ok: true, marginfiAccounts: r.accounts, feeBps: 0 };
    }
    case "Solend": {
      if (
        !params.solendReserve ||
        !params.solendLendingMarket ||
        !params.solendUserTokenAccount ||
        !params.solendReserveLiquiditySupply ||
        !params.solendFeeReceiver
      ) {
        return {
          ok: false,
          reason: "accounts-not-configured",
          message: "Solend flash-loan accounts are not configured (reserve/lendingMarket/userTokenAccount/reserveLiquiditySupply/feeReceiver missing). Set them in Strategy before arming the solcontract rail.",
        };
      }
      const { fetchSolendFlashLoanAccounts } = await import("./solana-solend");
      const r = await fetchSolendFlashLoanAccounts({
        connection: params.connection,
        reserve: params.solendReserve,
        lendingMarket: params.solendLendingMarket,
        mint: params.mint,
        authority: params.signer,
        userTokenAccount: params.solendUserTokenAccount,
        reserveLiquiditySupply: params.solendReserveLiquiditySupply,
        feeReceiver: params.solendFeeReceiver,
        hostFeeReceiver: params.solendHostFeeReceiver ?? params.solendFeeReceiver,
      });
      if (!r.ok) return { ok: false, reason: r.reason, message: r.message };
      return { ok: true, solendAccounts: r.accounts, feeBps: r.feeBps };
    }
    default:
      return {
        ok: false,
        reason: "unsupported-lender",
        message: `No account fetcher is wired for lender "${params.lender}".`,
      };
  }
}

/** True when an account fetcher is wired for the lender name. */
export function lenderHasAccountFetcher(name: string): boolean {
  return name === "Jupiter Lend" || name === "MarginFi" || name === "Solend";
}