/**
 * SOL FlashBolt — dynamic flash-loan lender rotation for the flash-arbitrage rail.
 *
 * Unlike the static `SOL_FLASH_LENDERS` list used by the Jupiter swap scanner,
 * the flash-arbitrage rail borrows at least 1 SOL from a real-time dynamic
 * lender set: lenders are probed for on-chain availability (program account
 * exists and is executable) on every rotation, sorted by documented fee with
 * the lowest-fee lenders first when the balancer is on, and the cheapest
 * *available* lender wins. Nothing here is mocked — a lender that returns no
 * account is dropped from the rotation instead of being pretended available.
 *
 * This module is independent of the Jupiter swap rail: it never changes the
 * 0.05 SOL Jupiter vault minimum or the Jupiter lender rotation.
 */

export interface FlashLender {
  name: string;
  /** Documented fee in percent (0 = free). */
  feePct: number;
  feeLabel: string;
  /** Program/account address probed for availability. */
  programId: string;
  source: string;
}

/** Minimum flash loan for the flash-arbitrage rail (1 SOL). */
// Re-exported from solana-flash-arb to keep a single source of truth for the
// 1 SOL clip (FLASH_ARB_VAULT_MIN_LAMPORTS).
export { FLASH_ARB_VAULT_MIN_LAMPORTS as FLASH_ARB_MIN_LOAN_LAMPORTS } from "./solana-flash-arb";

/**
 * Whether a flash-loan bracket builder exists for the given lender name.
 * Kept for compatibility with callers; all three dynamic lenders now have
 * builders. Prefer importing the specific builder module directly.
 */
export function hasFlashLoanBuilder(name: string): boolean {
  return (
    name === "Jupiter Lend" || name === "MarginFi" || name === "Solend"
  );
}

/**
 * Dynamic lender set — real Solana flash-loan programs with documented fees.
 * Jupiter Lend (0%, verified mainnet) is the priority lender; MarginFi (0%)
 * and Solend (0.3%) follow. Program ids are the on-chain accounts probed for
 * availability; a null/absent account drops the lender from the rotation.
 */
export const SOL_FLASH_ARB_LENDERS: FlashLender[] = [
  {
    name: "Jupiter Lend",
    feePct: 0,
    feeLabel: "0%",
    programId: "jupgfSgfuAXv4B6R2Uxu85Z1qdzgju79s6MfZekN6XS",
    source: "jupgfSgfuAX… flashloan_admin fee word = 0 — developers.jup.ag/docs/lend/flashloan",
  },
  {
    name: "MarginFi",
    feePct: 0,
    feeLabel: "0%",
    programId: "MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA",
    source: "docs.marginfi.com — flash loans",
  },
  {
    name: "Solend",
    feePct: 0.3,
    feeLabel: "0.3%",
    programId: "So1endDq2YkqhipRh3WViPa8hdiSpxWy6z3Z6tMCpAo",
    source: "docs.solend.fi — flash-loan fee",
  },
];

export interface LenderAvailability {
  lender: FlashLender;
  /** True when the program account exists and is executable on the probed cluster. */
  available: boolean;
  /** Raw error text when the probe failed (network/RPC), never a fabricated value. */
  error?: string;
}

/**
 * Probe a single lender's program account over JSON-RPC. Returns availability
 * based on `getAccountInfo` (executable flag). Never throws — a failed probe
 * is reported as unavailable with the error text.
 */
export async function probeLenderAvailability(
  lender: FlashLender,
  rpcUrl: string,
): Promise<LenderAvailability> {
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getAccountInfo",
        params: [lender.programId, { encoding: "base64" }],
      }),
    });
    if (!res.ok) {
      return { lender, available: false, error: `HTTP ${res.status}` };
    }
    const json = (await res.json()) as {
      result?: { value?: { executable?: boolean } | null };
      error?: { message?: string };
    };
    if (json.error) {
      return { lender, available: false, error: json.error.message ?? "RPC error" };
    }
    const value = json.result?.value;
    if (!value) {
      return { lender, available: false, error: "account not found" };
    }
    return { lender, available: value.executable === true };
  } catch (e) {
    return { lender, available: false, error: e instanceof Error ? e.message : "probe failed" };
  }
}

/**
 * Probe all lenders in parallel and return their availability. Real I/O.
 */
export async function probeAllLenders(rpcUrl: string): Promise<LenderAvailability[]> {
  return Promise.all(SOL_FLASH_ARB_LENDERS.map((l) => probeLenderAvailability(l, rpcUrl)));
}

/**
 * Pick the lender for a given scan run.
 *
 * - When `balancer` is true, lowest-fee lenders are sorted first (Jupiter Lend
 *   0% → MarginFi 0% → Solend 0.3%), then rotated by run index.
 * - When `balancer` is false, the static declaration order is rotated.
 * - `available` (when provided) filters out unavailable lenders; if none are
 *   available, returns null instead of pretending one is.
 */
export function flashArbLenderForRun(
  run: number,
  balancer: boolean,
  availability?: readonly LenderAvailability[],
): FlashLender | null {
  const availMap = availability
    ? new Map(availability.map((a) => [a.lender.name, a.available]))
    : null;
  const base = balancer
    ? [...SOL_FLASH_ARB_LENDERS].sort((a, b) => a.feePct - b.feePct)
    : SOL_FLASH_ARB_LENDERS;
  const candidates = availMap
    ? base.filter((l) => availMap.get(l.name) === true)
    : base;
  if (candidates.length === 0) return null;
  const idx = Math.abs(run) % candidates.length;
  return candidates[idx] ?? null;
}

/** Fee label for a lender name. */
export function flashArbLenderFeeLabel(name: string): string {
  const info = SOL_FLASH_ARB_LENDERS.find((l) => l.name === name);
  return info ? `${info.name} · ${info.feeLabel}` : `${name} · unknown`;
}
