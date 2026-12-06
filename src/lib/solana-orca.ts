/**
 * SOL FlashBolt — Orca Whirlpool venue adapter.
 *
 * Orca is the first swap venue for the flash-arbitrage rail per the provider
 * decision. This module provides:
 *   • the Whirlpool program id (mainnet),
 *   • pool discovery via Orca's public pool list,
 *   • a read-only price quote for a pool,
 *   • real swap instruction building via the official `@orca-so/whirlpools`
 *     SDK (dynamically imported so the rest of the project stays on
 *     @solana/web3.js v1). The SDK fetches pool state from the chain and
 *     produces the exact account set + data; nothing is fabricated.
 *
 * Swap instruction building requires a live RPC and a pool address; it is
 * async and returns `{ ok: false }` with an honest reason when any input is
 * missing or the SDK/RPC fails. Nothing here signs or broadcasts.
 */

import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { Buffer } from "buffer";

export const ORCA_WHIRLPOOL_PROGRAM_ID =
  "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";

export interface OrcaPool {
  address: string;
  tokenA: { mint: string; symbol?: string; decimals?: number };
  tokenB: { mint: string; symbol?: string; decimals?: number };
  price?: number;
  liquidity?: number;
  feeRate?: number;
}

export interface OrcaQuote {
  pool: string;
  priceA: number;
  priceB: number;
}

export async function fetchOrcaPools(): Promise<OrcaPool[]> {
  try {
    const res = await fetch("https://api.orca.so/v1/whirlpool/list", {
      headers: { accept: "application/json" },
    });
    if (!res.ok) return [];
    const json = (await res.json()) as { whirlpools?: unknown[] } | unknown[];
    const list = Array.isArray(json)
      ? json
      : Array.isArray((json as { whirlpools?: unknown[] }).whirlpools)
        ? (json as { whirlpools: unknown[] }).whirlpools
        : [];
    return list
      .map((p) => {
        const o = p as Record<string, unknown>;
        return {
          address: String(o.address ?? o.id ?? ""),
          tokenA: (o.tokenA as OrcaPool["tokenA"]) ?? { mint: String(o.tokenMintA ?? "") },
          tokenB: (o.tokenB as OrcaPool["tokenB"]) ?? { mint: String(o.tokenMintB ?? "") },
          price: typeof o.price === "number" ? o.price : undefined,
          liquidity: typeof o.liquidity === "number" ? o.liquidity : undefined,
          feeRate: typeof o.feeRate === "number" ? o.feeRate : undefined,
        } as OrcaPool;
      })
      .filter((p) => p.address.length > 0);
  } catch {
    return [];
  }
}

export function quoteOrcaPool(pool: OrcaPool): OrcaQuote | null {
  if (typeof pool.price !== "number" || !Number.isFinite(pool.price) || pool.price <= 0) {
    return null;
  }
  return { pool: pool.address, priceA: pool.price, priceB: 1 / pool.price };
}

export interface OrcaSwapParams {
  /** Live Solana RPC URL (http(s)). */
  rpcUrl: string;
  /** Whirlpool address (base58). */
  poolAddress: string;
  /** Input amount in base units. */
  inputAmount: bigint;
  /** Mint of the input token (base58). */
  inputMint: string;
  /** Token authority / signer public key (base58). */
  signer: string;
  /** Slippage tolerance in bps (default 100 = 1%). */
  slippageToleranceBps?: number;
}

export type OrcaSwapInstruction = TransactionInstruction;

export type OrcaSwapResult =
  | {
      ok: true;
      instructions: OrcaSwapInstruction[];
      quote: unknown;
      tradeEnableTimestamp: bigint;
    }
  | { ok: false; reason: string; message: string };

/**
 * Build real Orca Whirlpool swap instructions via the official SDK.
 *
 * Returns `{ ok: false, reason: "not-implemented" }` only when called with no
 * arguments (preserved for backward compatibility). With params, it fetches
 * pool state over RPC and returns the exact instruction set the SDK produces.
 * Nothing is signed or broadcast.
 */
export async function buildOrcaSwapInstruction(
  params?: OrcaSwapParams,
): Promise<OrcaSwapResult> {
  if (!params) {
    return {
      ok: false,
      reason: "not-implemented",
      message:
        "Orca Whirlpool swap instruction building requires rpcUrl/poolAddress/inputAmount/inputMint/signer. Pool discovery + quoting are available; no swap is fabricated.",
    };
  }

  const { rpcUrl, poolAddress, inputAmount, inputMint, signer } = params;
  if (!rpcUrl || !poolAddress || !inputMint || !signer) {
    return { ok: false, reason: "missing-params", message: "Missing required Orca swap parameters." };
  }
  if (typeof inputAmount !== "bigint" || inputAmount <= 0n) {
    return { ok: false, reason: "invalid-amount", message: "inputAmount must be a positive bigint." };
  }

  try {
    // Dynamic imports keep the rest of the project on @solana/web3.js v1.
    // Types come from the packages' own declarations — no `any`.
    const kit = await import("@solana/kit");
    const orca = await import("@orca-so/whirlpools");
    const signers = await import("@solana/signers");

    const rpc = kit.createSolanaRpc(rpcUrl);
    const noopSigner = signers.createNoopSigner(kit.address(signer));
    const poolAddr = kit.address(poolAddress);
    const mintAddr = kit.address(inputMint);

    const result = await orca.swapInstructions(
      rpc,
      { inputAmount, mint: mintAddr },
      poolAddr,
      {
        slippageToleranceBps: params.slippageToleranceBps ?? 100,
        signer: noopSigner,
      },
    );

    const instructions: TransactionInstruction[] = (result.instructions ?? []).map((ix) => {
      const keys = (ix.accounts ?? []).map((a) => {
        const role = typeof a.role === "number" ? a.role : 0;
        // AccountRole: 0 readonly, 1 writable, 2 readonly signer, 3 writable signer
        const isSigner = role === 2 || role === 3;
        const isWritable = role === 1 || role === 3;
        return {
          pubkey: new PublicKey(String(a.address)),
          isSigner,
          isWritable,
        };
      });
      const data = ix.data ? Buffer.from(ix.data) : Buffer.alloc(0);
      return new TransactionInstruction({
        programId: new PublicKey(String(ix.programAddress)),
        keys,
        data,
      });
    });

    return {
      ok: true,
      instructions,
      quote: result.quote,
      tradeEnableTimestamp: result.tradeEnableTimestamp ?? 0n,
    };
  } catch (e) {
    return {
      ok: false,
      reason: "orca-swap-failed",
      message: e instanceof Error ? e.message : "Orca swap instruction build failed.",
    };
  }
}
