/**
 * SOL FlashBolt — Orca Whirlpool venue adapter (Phase: venue adapter).
 *
 * Orca is the first swap venue for the flash-arbitrage rail per the provider
 * decision. This module currently provides:
 *   • the Whirlpool program id (mainnet),
 *   • pool discovery via Orca's public pool list,
 *   • a read-only price quote for a pool (token A/B prices).
 *
 * Swap instruction building is NOT implemented here: it requires the
 * `@orca-so/whirlpools` SDK which is not installed in this repository, and
 * fabricating Whirlpool swap instructions by hand would be unsafe. The
 * adapter reports that honestly (`buildOrcaSwapInstruction` returns
 * `{ ok: false, reason: "not-implemented" }`) until the SDK is added and
 * wired. Nothing here signs or broadcasts.
 */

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

export type OrcaSwapResult =
  | { ok: false; reason: "not-implemented"; message: string };

export function buildOrcaSwapInstruction(): OrcaSwapResult {
  return {
    ok: false,
    reason: "not-implemented",
    message:
      "Orca Whirlpool swap instruction building is not wired yet — requires the @orca-so/whirlpools SDK (not installed). Pool discovery + quoting are available; no swap is fabricated.",
  };
}
