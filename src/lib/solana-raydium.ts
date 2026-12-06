/**
 * SOL FlashBolt — Raydium venue adapter.
 *
 * Raydium is the second swap venue for the flash-arbitrage rail (after Orca).
 * This module mirrors `solana-orca.ts`: it provides
 *   • the Raydium program ids (AMM v4 + CPMM),
 *   • pool discovery via Raydium's public REST API (no SDK required),
 *   • a read-only price quote for a pool,
 *   • a swap-instruction builder backed by the Raydium Trade API
 *     (compute/swap-base-in + transaction/swap-base-in), deserialized as a
 *     LEGACY transaction so its instructions can be composed into a larger
 *     transaction. Nothing here signs or broadcasts.
 *
 * Pool discovery and quoting perform real network I/O and return empty/null
 * honestly on failure. Nothing is mocked.
 */

import { PublicKey, TransactionInstruction } from "@solana/web3.js";

export const RAYDIUM_AMM_V4_PROGRAM_ID =
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8";

export const RAYDIUM_CPMM_PROGRAM_ID =
  "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";

export interface RaydiumPool {
  address: string;
  tokenA: { mint: string; symbol?: string; decimals?: number };
  tokenB: { mint: string; symbol?: string; decimals?: number };
  price?: number;
  liquidity?: number;
  feeRate?: number;
}

export interface RaydiumQuote {
  pool: string;
  priceA: number;
  priceB: number;
}

export async function fetchRaydiumPools(): Promise<RaydiumPool[]> {
  try {
    const res = await fetch(
      "https://api-v3.raydium.io/pools/info/list?poolType=all&poolSortField=liquidity&sortType=desc&pageSize=100&page=1",
      { headers: { accept: "application/json" } },
    );
    if (!res.ok) return [];
    const json = (await res.json()) as { success?: boolean; data?: { data?: unknown[] } | unknown[] } | unknown[];
    const list = Array.isArray(json)
      ? json
      : Array.isArray((json as { data?: { data?: unknown[] } }).data?.data)
        ? ((json as { data: { data: unknown[] } }).data.data)
        : Array.isArray((json as { data?: unknown[] }).data)
          ? ((json as { data: unknown[] }).data)
          : [];
    return list
      .map((p) => {
        const o = p as Record<string, unknown>;
        const mintA = String(o.mintA ?? o.baseMint ?? o.tokenMintA ?? "");
        const mintB = String(o.mintB ?? o.quoteMint ?? o.tokenMintB ?? "");
        const addr = String(o.id ?? o.address ?? o.poolId ?? "");
        const price =
          typeof o.price === "number"
            ? o.price
            : typeof o.currentPrice === "number"
              ? (o.currentPrice as number)
              : undefined;
        const liq =
          typeof o.tvl === "number"
            ? (o.tvl as number)
            : typeof o.liquidity === "number"
              ? (o.liquidity as number)
              : undefined;
        const fee =
          typeof o.feeRate === "number"
            ? (o.feeRate as number)
            : typeof o.fee === "number"
              ? (o.fee as number)
              : undefined;
        return {
          address: addr,
          tokenA: { mint: mintA },
          tokenB: { mint: mintB },
          price,
          liquidity: liq,
          feeRate: fee,
        } as RaydiumPool;
      })
      .filter((p) => p.address.length > 0);
  } catch {
    return [];
  }
}

export function quoteRaydiumPool(pool: RaydiumPool): RaydiumQuote | null {
  if (typeof pool.price !== "number" || !Number.isFinite(pool.price) || pool.price <= 0) {
    return null;
  }
  return { pool: pool.address, priceA: pool.price, priceB: 1 / pool.price };
}

export const RAYDIUM_WSOL_MINT =
  "So11111111111111111111111111111111111111112";

export interface RaydiumSwapParams {
  /** Live Solana RPC URL (http(s)) — optional; Trade API needs no RPC. */
  rpcUrl?: string;
  /** Raydium pool address (base58) — optional hint; Trade API routes on its own. */
  poolAddress?: string;
  /** Input amount in base units. */
  inputAmount: bigint;
  /** Mint of the input token (base58). */
  inputMint: string;
  /** Mint of the output token (base58). */
  outputMint: string;
  /** Token authority / signer public key (base58). */
  signer: string;
  /** Slippage tolerance in bps (default 50 = 0.5%). */
  slippageToleranceBps?: number;
}

export type RaydiumSwapInstruction = TransactionInstruction;

export type RaydiumSwapResult =
  | {
      ok: true;
      instructions: RaydiumSwapInstruction[];
      quote: unknown;
    }
  | { ok: false; reason: string; message: string };

const RAYDIUM_TRADE_HOST = "https://transaction-v1.raydium.io";

/**
 * Build real Raydium swap instructions via the Raydium Trade API.
 *
 * Flow (per Raydium docs):
 *   1. GET  /compute/swap-base-in  — quote + route plan (input amount known)
 *   2. POST /transaction/swap-base-in — serialized (LEGACY) swap transaction
 *
 * The returned transaction is a full, signed-ready Solana transaction. We
 * deserialize it as a LEGACY `Transaction` (no address-lookup tables) and
 * extract its instruction list, so callers can compose the swap into a larger
 * transaction (e.g. a flash-arb bracket). Nothing is signed or broadcast;
 * the `signer` is only used as the transaction's fee payer/account owner.
 *
 * Returns `{ ok: false }` with an honest reason on any missing input, HTTP
 * failure, or deserialization error. No instructions are fabricated.
 */
export async function buildRaydiumSwapInstruction(
  params?: RaydiumSwapParams,
): Promise<RaydiumSwapResult> {
  if (!params) {
    return {
      ok: false,
      reason: "missing-params",
      message: "Missing required Raydium swap parameters.",
    };
  }
  const {
    inputAmount,
    inputMint,
    outputMint,
    signer,
    slippageToleranceBps,
  } = params;
  if (!inputMint || !outputMint || !signer) {
    return { ok: false, reason: "missing-params", message: "Missing required Raydium swap parameters." };
  }
  if (typeof inputAmount !== "bigint" || inputAmount <= 0n) {
    return { ok: false, reason: "invalid-amount", message: "inputAmount must be a positive bigint." };
  }
  const slippage = Math.max(0, Math.min(10_000, Math.floor(slippageToleranceBps ?? 50)));
  const wrapSol = inputMint === RAYDIUM_WSOL_MINT;
  const unwrapSol = outputMint === RAYDIUM_WSOL_MINT;

  try {
    // 1) Quote.
    const computeUrl =
      `${RAYDIUM_TRADE_HOST}/compute/swap-base-in` +
      `?inputMint=${encodeURIComponent(inputMint)}` +
      `&outputMint=${encodeURIComponent(outputMint)}` +
      `&amount=${inputAmount.toString()}` +
      `&slippageBps=${slippage}` +
      `&txVersion=LEGACY`;
    const computeRes = await fetch(computeUrl, { headers: { accept: "application/json" } });
    const computeText = await computeRes.text().catch(() => "");
    if (!computeRes.ok) {
      return {
        ok: false,
        reason: "raydium-compute-failed",
        message: `Raydium compute HTTP ${computeRes.status}${computeText ? ` — ${computeText.slice(0, 140)}` : ""}`,
      };
    }
    let computeJson: { success?: boolean; msg?: string; data?: unknown };
    try {
      computeJson = JSON.parse(computeText) as { success?: boolean; msg?: string; data?: unknown };
    } catch {
      return { ok: false, reason: "raydium-compute-failed", message: "Raydium compute returned non-JSON." };
    }
    if (computeJson?.success !== true || !computeJson.data) {
      return {
        ok: false,
        reason: "raydium-compute-failed",
        message: computeJson?.msg ?? "Raydium compute returned no route.",
      };
    }

    // 2) Build the serialized transaction.
    const buildRes = await fetch(`${RAYDIUM_TRADE_HOST}/transaction/swap-base-in`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        computeUnitPriceMicroLamports: "0",
        swapResponse: computeJson,
        txVersion: "LEGACY",
        wallet: signer,
        wrapSol,
        unwrapSol,
      }),
    });
    const buildText = await buildRes.text().catch(() => "");
    if (!buildRes.ok) {
      return {
        ok: false,
        reason: "raydium-build-failed",
        message: `Raydium build HTTP ${buildRes.status}${buildText ? ` — ${buildText.slice(0, 140)}` : ""}`,
      };
    }
    let buildJson: { success?: boolean; msg?: string; data?: unknown };
    try {
      buildJson = JSON.parse(buildText) as { success?: boolean; msg?: string; data?: unknown };
    } catch {
      return { ok: false, reason: "raydium-build-failed", message: "Raydium build returned non-JSON." };
    }
    if (buildJson?.success !== true) {
      return {
        ok: false,
        reason: "raydium-build-failed",
        message: buildJson?.msg ?? "Raydium build returned no transaction.",
      };
    }

    // The build response carries `data: [{ transaction: base64 }, ...]`
    // (or, on some mirrors, a single `{ transaction }` object).
    const list = Array.isArray(buildJson.data)
      ? (buildJson.data as Array<{ transaction?: string }>)
      : buildJson.data && typeof buildJson.data === "object" && "transaction" in (buildJson.data as object)
        ? [buildJson.data as { transaction?: string }]
        : [];
    const first = list.find((t) => typeof t?.transaction === "string");
    if (!first?.transaction) {
      return {
        ok: false,
        reason: "raydium-build-failed",
        message: "Raydium build returned no serialized transaction.",
      };
    }

    // 3) Deserialize as LEGACY and extract instructions (no ALT resolution).
    const { Transaction } = await import("@solana/web3.js");
    const { Buffer } = await import("buffer");
    const tx = Transaction.from(Buffer.from(first.transaction, "base64"));
    const instructions = tx.instructions ?? [];
    if (instructions.length === 0) {
      return {
        ok: false,
        reason: "raydium-empty",
        message: "Raydium build produced a transaction with no instructions.",
      };
    }

    return {
      ok: true,
      instructions,
      quote: computeJson.data,
    };
  } catch (e) {
    return {
      ok: false,
      reason: "raydium-error",
      message: e instanceof Error ? e.message : "Raydium swap build failed.",
    };
  }
}