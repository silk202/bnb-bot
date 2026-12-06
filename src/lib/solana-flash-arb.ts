/**
 * SOL FlashBolt — flash_arb execution adapter (Phase 1).
 *
 * Composes the existing Jupiter two-leg route (`priceSolRoundTrip`) with the
 * FlashboltSolana program rail. Today the on-chain instruction refuses every
 * call (`FlashArbNotEnabled`), so this module is the honest TS-side gate:
 * it runs every check that can be evaluated off-chain (rail, cluster pin,
 * vault minimum clip, profit floor, signing authorization) and only reports
 * a refusal or a "ready to encode" verdict. It never signs, never broadcasts
 * and never moves funds.
 *
 * The vault minimum clip is 1 SOL (1_000_000_000 lamports) — distinct from
 * the Jupiter rail's 0.05 SOL floor, because a flash arbitrage borrows at
 * least 1 SOL from a real-time dynamic lender. A clip below that is not an
 * arbitrage. Nothing here lowers that floor.
 *
 * BNB / SOL Jupiter / trade bots are untouched by this module.
 */

import {
  clusterPinVerdict,
  profitFloorVerdict,
  solProfitFloorLamports,
  type SolProfitFloor,
} from "./solana-policy";
import {
  SOL_PROGRAM_ID_PIN,
  SOL_RAIL_UNVERIFIED_MESSAGE,
  solSigningVerdict,
  type SolRailInput,
  type SolRailSettings,
  type SolSigningEngine,
} from "./sol-rail-gate";
import { LAMPORTS_PER_SOL } from "./solana-jito";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { Buffer } from "buffer";
import { FLASHBOLT_PROGRAM_ID } from "./solana-execution-plan";
import { buildBracketForLender } from "./solana-lender-dispatch";

/**
 * Vault minimum clip for a flash-arb route, in lamports (1 SOL).
 *
 * Deliberately separate from the Jupiter rail's 0.05 SOL floor: a flash
 * arbitrage borrows at least 1 SOL from a real-time dynamic lender, so a
 * clip below that is not an arbitrage. The Jupiter swap rail keeps its own
 * 0.05 SOL vault minimum and must never be gated by this value.
 */
export const FLASH_ARB_VAULT_MIN_LAMPORTS = 1_000_000_000;

/** Lamports per SOL (re-exported for callers that format SOL). */
export const LAMPORTS_PER_SOL_FLASH_ARB = LAMPORTS_PER_SOL;

export interface FlashArbGateInput {
  /** Persisted rail settings for the SOL terminal. */
  railSettings: SolRailSettings | null | undefined;
  /** Which engine is asking to sign. */
  engine: SolSigningEngine;
  /** Cluster the operator pinned (mainnet/devnet/testnet). */
  cluster: SolRailInput["cluster"];
  /** Loan size in lamports the route would deploy. */
  loanLamports: number;
  /** Quoted net of the two-leg route, in lamports. */
  quotedNetLamports: number;
  /** Operator profit floor percent. */
  minProfitPct?: number;
  /** Explicit absolute floor in lamports, if set. */
  explicitFloorLamports?: number;
  /** Cluster pin: expected vs observed genesis hash. */
  expectedGenesis?: string | null;
  observedGenesis?: string | null;
}

export type FlashArbGateVerdict =
  | { ok: true; loanLamports: number; floorLamports: number; message: string }
  | { ok: false; reason: string; message: string };

/**
 * Pure off-chain gate for a flash-arb route. Runs, in order:
 *   1. rail settings must be present (no "assume armed" fallback),
 *   2. signing verdict (rail match + program ID + authorization + audit),
 *   3. cluster pin (genesis hash must match),
 *   4. vault minimum clip (loan >= 1 SOL),
 *   5. profit floor (quoted net >= floor).
 *
 * Returns `{ ok: true }` only when every check passes; otherwise a refusal
 * with an operator-readable message. Never signs or broadcasts.
 */
export function flashArbGate(input: FlashArbGateInput): FlashArbGateVerdict {
  const rail = input.railSettings;
  if (!rail) {
    return {
      ok: false,
      reason: "rail-unverified",
      message: `flash_arb blocked — ${SOL_RAIL_UNVERIFIED_MESSAGE}. Nothing was signed or spent.`,
    };
  }

  const signing = solSigningVerdict({ ...rail, engine: input.engine });
  if (!signing.ok) {
    return { ok: false, reason: "signing-blocked", message: signing.message };
  }

  // Cluster pin: refusing on an unverified cluster is the whole point.
  const pin = clusterPinVerdict(input.expectedGenesis, input.observedGenesis);
  if (!pin.ok) {
    return { ok: false, reason: "cluster-mismatch", message: pin.message };
  }

  // Vault minimum clip — 1 SOL floor, no exceptions.
  const loan = Number.isFinite(input.loanLamports)
    ? Math.max(0, Math.floor(input.loanLamports))
    : 0;
  if (loan < FLASH_ARB_VAULT_MIN_LAMPORTS) {
    const shortfall = FLASH_ARB_VAULT_MIN_LAMPORTS - loan;
    return {
      ok: false,
      reason: "below-vault-min",
      message: `flash_arb blocked — loan ${fmtSol(loan)} SOL is below the ${fmtSol(FLASH_ARB_VAULT_MIN_LAMPORTS)} SOL vault minimum clip (short by ${fmtSol(shortfall)} SOL). Nothing was signed or spent.`,
    };
  }

  const floor: SolProfitFloor = solProfitFloorLamports(
    loan,
    input.minProfitPct,
    input.explicitFloorLamports,
  );
  const verdict = profitFloorVerdict(input.quotedNetLamports, floor);
  if (!verdict.ok) {
    return { ok: false, reason: "profit-floor", message: verdict.message };
  }

  return {
    ok: true,
    loanLamports: loan,
    floorLamports: floor.floorLamports,
    message: `flash_arb gate passed — ${fmtSol(loan)} SOL clip clears the ${fmtSol(FLASH_ARB_VAULT_MIN_LAMPORTS)} SOL vault minimum and the profit floor. On-chain execution remains disabled until the audit lands (FlashArbNotEnabled).`,
  };
}

function fmtSol(lamports: number): string {
  return (lamports / LAMPORTS_PER_SOL_FLASH_ARB).toFixed(5);
}

/**
 * Honest status of the on-chain side: the program is not yet executable.
 * Exposed so callers can report it without importing the IDL.
 */
export const FLASH_ARB_ON_CHAIN_STATUS = "disabled" as const;

// ---------------------------------------------------------------------------
// flash_arb instruction builder + dispatcher wiring
// ---------------------------------------------------------------------------

/**
 * Build the `flash_arb` instruction (no args). Accounts: config, executor.
 * The on-chain program refuses it with `FlashArbNotEnabled` until audit;
 * this builder only encodes it honestly — it never signs or broadcasts.
 */
export function buildFlashArbInstruction(
  config: PublicKey,
  executor: PublicKey,
): TransactionInstruction {
  const discriminator = Buffer.from([72, 150, 114, 218, 69, 25, 122, 9]);
  return new TransactionInstruction({
    programId: new PublicKey(FLASHBOLT_PROGRAM_ID),
    keys: [
      { pubkey: config, isSigner: false, isWritable: true },
      { pubkey: executor, isSigner: true, isWritable: false },
    ],
    data: discriminator,
  });
}

export { buildBracketForLender };
export { buildBracketForLender as wireLenderBuilder } from "./solana-lender-dispatch";

// ---------------------------------------------------------------------------
// Live path wiring — compose a full flash-arb bracket end to end
// ---------------------------------------------------------------------------

import type { FlashLoanAccounts } from "./solana-jupiter-lend";
import type { MarginfiFlashLoanAccounts } from "./solana-marginfi";
import type { SolendFlashLoanAccounts } from "./solana-solend";

export interface FlashArbLiveBracketParams {
  /** Off-chain gate input (rail/cluster/vault-min/profit). */
  gate: FlashArbGateInput;
  /** Lender name selected by the rotation. */
  lender: string;
  /** Jupiter Lend accounts (required for Jupiter Lend). */
  jupiterAccounts?: FlashLoanAccounts;
  /** MarginFi accounts (required for MarginFi). */
  marginfiAccounts?: MarginfiFlashLoanAccounts;
  /** Solend accounts (required for Solend). */
  solendAccounts?: SolendFlashLoanAccounts;
  /** Borrow amount in base units. */
  borrowAmount: bigint;
  /** Repay amount (borrow + fee) in base units. */
  repayAmount: bigint;
  /** Fee in base units. */
  feeAmount: bigint;
  /** Config PDA for the flash_arb instruction. */
  config: PublicKey;
  /** Executor (signer) for the flash_arb instruction. */
  executor: PublicKey;
  /** Venue/custom instructions sandwiched between borrow and payback
   *  (e.g. Orca swap instructions from buildOrcaSwapInstruction). */
  customInstructions?: TransactionInstruction[];
}

export type FlashArbLiveBracketResult =
  | {
      ok: true;
      gate: Extract<FlashArbGateVerdict, { ok: true }>;
      flashArbInstruction: TransactionInstruction;
      bracket: import("./solana-jupiter-lend").FlashLoanBracket | import("./solana-marginfi").MarginfiFlashLoanBracket | import("./solana-solend").SolendFlashLoanBracket;
      kind: "jupiter-lend" | "marginfi" | "solend";
      /** On-chain flash_arb still refuses (FlashArbNotEnabled) until audit. */
      onChainStatus: "disabled";
    }
  | { ok: false; reason: string; message: string };

/**
 * Wire the off-chain gate + flash_arb instruction + lender dispatcher into a
 * single live-path entry point. Runs `flashArbGate` first; on pass, encodes
 * the `flash_arb` instruction and composes the lender bracket (borrow →
 * [flash_arb, ...venue swaps] → payback). Returns the unsigned bracket;
 * never signs or broadcasts. On-chain execution remains disabled
 * (FlashArbNotEnabled) until audit.
 */
export async function buildFlashArbLiveBracket(
  params: FlashArbLiveBracketParams,
): Promise<FlashArbLiveBracketResult> {
  const gateResult = flashArbGate(params.gate);
  if (!gateResult.ok) {
    return { ok: false, reason: gateResult.reason, message: gateResult.message };
  }

  const flashArbIx = buildFlashArbInstruction(params.config, params.executor);
  const custom = [flashArbIx, ...(params.customInstructions ?? [])];

  const dispatch = buildBracketForLender({
    lender: params.lender,
    jupiterAccounts: params.jupiterAccounts,
    marginfiAccounts: params.marginfiAccounts,
    solendAccounts: params.solendAccounts,
    borrowAmount: params.borrowAmount,
    repayAmount: params.repayAmount,
    feeAmount: params.feeAmount,
    customInstructions: custom,
  });
  if (!dispatch.ok) {
    return { ok: false, reason: dispatch.reason, message: dispatch.message };
  }

  const kind = dispatch.kind;
  return {
    ok: true,
    gate: gateResult,
    flashArbInstruction: flashArbIx,
    bracket: dispatch.bracket,
    kind,
    onChainStatus: "disabled",
  };
}

/** Pinned program id the flash_arb instruction targets (from sol-rail-gate). */
export { SOL_PROGRAM_ID_PIN as FLASH_ARB_PROGRAM_ID_PIN } from "./sol-rail-gate";