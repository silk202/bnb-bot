/**
 * SOL FlashBolt — Raydium venue adapter.
 *
 * Raydium is the second swap venue for the flash-arbitrage rail (after Orca).
 * This module mirrors `solana-orca.ts`: it provides
 *   • the Raydium program ids (AMM v4 + CPMM),
 *   • pool discovery via Raydium's public REST API (no SDK required),
 *   • a read-only price quote for a pool,
 *   • a swap-instruction builder. Real instruction building requires the
 *     Raydium Trade API / SDK; today this returns an honest
 *     `{ ok: false, reason: "not-implemented" }` rather than fabricating
 *     instructions. Nothing here signs or broadcasts.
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

export interface RaydiumSwapParams {
  /** Live Solana RPC URL (http(s)). */
  rpcUrl: string;
  /** Raydium pool address (base58). */
  poolAddress: string;
  /** Input amount in base units. */
  inputAmount: bigint;
  /** Mint of the input token (base58). */
  inputMint: string;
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

/**
 * Build real Raydium swap instructions.
 *
 * Raydium's on-chain swap requires either the SDK or the server-side Trade
 * API. Neither is wired here yet, so this returns an honest
 * `{ ok: false, reason: "not-implemented" }` instead of fabricating
 * instructions. Pool discovery and quoting above are real. Nothing is signed
 * or broadcast.
 */
export async function buildRaydiumSwapInstruction(
  params?: RaydiumSwapParams,
): Promise<RaydiumSwapResult> {
  if (!params) {
    return {
      ok: false,
      reason: "not-implemented",
      message:
        "Raydium swap instruction building requires the Raydium Trade API/SDK. Pool discovery + quoting are available; no swap is fabricated.",
    };
  }
  const { rpcUrl, poolAddress, inputAmount, inputMint, signer } = params;
  if (!rpcUrl || !poolAddress || !inputMint || !signer) {
    return { ok: false, reason: "missing-params", message: "Missing required Raydium swap parameters." };
  }
  if (typeof inputAmount !== "bigint" || inputAmount <= 0n) {
    return { ok: false, reason: "invalid-amount", message: "inputAmount must be a positive bigint." };
  }
  // Honest: not wired to the Trade API yet.
  return {
    ok: false,
    reason: "not-implemented",
    message:
      "Raydium swap instruction building is not wired to the Trade API yet. Pool discovery + quoting are available; no swap is fabricated.",
  };
}