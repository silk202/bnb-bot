/**
 * Native-unit accessors for an `executions` row.
 *
 * THE PROBLEM THIS ENCODES — an execution amount is denominated in the
 * CHAIN'S OWN unit (BNB on bsc, SOL on solana, ETH on ethereum/arbitrum, POL
 * on polygon), but the field that holds it was originally named `amountBnb`.
 * The name lied on every Solana row, and readers that trusted it produced
 * cross-unit totals (Rounds 58–61 of reports/follow-ups.md). Round 62 renamed
 * the field to `amountNative` / `gasUsedNative`; the persisted rows written
 * before that still carry the old names.
 *
 * THE RULE — exactly one place knows the old names. Every reader goes through
 * these two functions, so a legacy row and a current row are read identically
 * and no board ever has to remember which generation it is looking at.
 *
 * The archive rows are deliberately NOT rewritten. They are permanent ledger
 * rows (16k+) and the fallback costs one `??`; a mass rewrite would buy a
 * reader nothing it does not already get. Both names stay declared in
 * `schema.ts` until somebody decides to spend that migration.
 *
 * Round 63 extended the same rule to the payout: an execution's auto-payout is
 * also paid in the chain's own unit, so its field is `payoutNative` and the
 * pre-Round-63 rows carry `payoutBnb`.
 */

/** The two amount names on an execution row — current, then legacy. */
export interface NativeAmountRow {
  /** Current name (Round 62+). */
  amountNative?: number;
  /** LEGACY archive name (pre-Round 62 rows only). */
  amountBnb?: number;
  /** Current name (Round 62+). */
  gasUsedNative?: number | null;
  /** LEGACY archive name (pre-Round 62 rows only). */
  gasUsedBnb?: number | null;
  /** Auto-payout in the chain's own native unit (Round 63+). */
  payoutNative?: number;
  /** LEGACY archive name of `payoutNative` (pre-Round 63 rows only). */
  payoutBnb?: number;
}

/** A row's amount in its own chain's native unit. Missing = 0. */
export function nativeAmountOf(row: NativeAmountRow): number {
  return row.amountNative ?? row.amountBnb ?? 0;
}

/**
 * A row's receipt gas in its own chain's native unit, or `undefined` when the
 * row recorded none — callers keep their own `?? 0`, because "no gas
 * recorded" and "zero gas paid" are different facts on a board.
 */
export function nativeGasOf(row: NativeAmountRow): number | undefined {
  return row.gasUsedNative ?? row.gasUsedBnb ?? undefined;
}

/**
 * A row's auto-payout in its own chain's native unit, or `undefined` when the
 * row recorded none — a board that shows "—" for "no payout" must not show
 * "0.0000" instead.
 */
export function payoutNativeOf(row: NativeAmountRow): number | undefined {
  return row.payoutNative ?? row.payoutBnb ?? undefined;
}
