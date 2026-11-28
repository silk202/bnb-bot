/**
 * Pure Telegram channel alert layer — the exact messages and payloads that
 * the Convex backend delivers to the channel. Everything here is
 * deterministic formatting over real data (executions, live market
 * snapshots, persisted fleet metrics, the real UTC session clock); the only
 * non-deterministic part — the actual HTTPS POST to the Telegram Bot API —
 * lives in src/convex/notifications.ts and is never called from tests.
 *
 * Channel policy (documented and enforced at the call sites in the backend):
 * the Telegram channel carries ONLY
 *   1. flash-loan trades + earnings (operator and subscriber accounts), and
 *   2. the explicit session dashboards (market session update, core network,
 *      AI market score, current operating metrics).
 * Everything else stays in-app (the bell) and/or goes to the terminal
 * operator's email — never to Telegram.
 */

import { nativeAmountOf, nativeGasOf } from "./native-amount";

// ---------------------------------------------------------------------------
// Channel policy
// ---------------------------------------------------------------------------

export type TelegramChannelKind = "trade_earnings" | "session_dashboard";

export interface TelegramChannelRule {
  kind: TelegramChannelKind;
  label: string;
  description: string;
}

/** The complete documented list of what the channel is allowed to carry. */
export const TELEGRAM_CHANNEL_POLICY: TelegramChannelRule[] = [
  {
    kind: "trade_earnings",
    label: "Flash-loan trades + earnings",
    description:
      "Successful flash-loan executions and their earnings — operator and subscriber accounts alike.",
  },
  {
    kind: "session_dashboard",
    label: "Session dashboards",
    description:
      "Explicit market-session updates: session state, core network (mainnet/testnet), AI market score, current operating metrics.",
  },
];

/** Is this alert kind permitted on the Telegram channel per the policy? */
export function isChannelAllowed(kind: string): boolean {
  return TELEGRAM_CHANNEL_POLICY.some((rule) => rule.kind === kind);
}

// ---------------------------------------------------------------------------
// Bot API payload — the exact JSON posted to api.telegram.org
// ---------------------------------------------------------------------------

/** Build the exact JSON body the Bot API receives for a channel message. */
export function buildTelegramPayload(
  chatId: string,
  title: string,
  body: string,
): {
  chat_id: string;
  text: string;
  disable_web_page_preview: true;
} {
  return {
    chat_id: chatId,
    text: `⚡ FlashBolt — ${title}\n${body}`,
    disable_web_page_preview: true,
  };
}

// ---------------------------------------------------------------------------
// Flash-loan trade + earnings alert (kind: trade_earnings)
// ---------------------------------------------------------------------------

export interface TradeAlertInput {
  /** "operator" | "subscriber" — which account executed the trade. */
  role: string;
  amountNative: number;
  symbol: string;
  label: string;
  lender: string | null | undefined;
  profitPct: number;
  network: string;
  /** Actual payout when paid out, otherwise the execution amount. */
  earnings: number;
  txHash: string | null | undefined;
  /**
   * True when this alert describes a simulated/paper fill that never reached
   * a chain. Defaults to `!isLiveTxHash(txHash)`: a row without a real
   * transaction (including a `sim-` pseudo-hash) can never be rendered as an
   * executed trade. The terminal additionally gates the public channel on the
   * same rule, so the watermark is the second line of defence.
   */
  sim?: boolean;
  /**
   * REAL measured signing latency in ms (performance.now() around the actual
   * account.signTransaction call in the production executor). Optional: the
   * injected-wallet path cannot measure the extension's signing, and omitting
   * the field renders nothing — never an estimate, never a mock.
   */
  signingLatencyMs?: number;
}

export interface TradeAlert {
  title: string;
  body: string;
}

/**
 * Format the measured signing latency for an alert line: sub-ms values in
 * microseconds ("≈740µs"), ms values with one decimal ("2.4ms"). Receives a
 * real measurement or undefined — renders nothing when absent.
 */
export function fmtSignLatency(signingLatencyMs: number | undefined): string {
  if (signingLatencyMs === undefined || !Number.isFinite(signingLatencyMs) || signingLatencyMs < 0) {
    return "";
  }
  return signingLatencyMs < 1
    ? `sign ≈${Math.round(signingLatencyMs * 1000)}µs`
    : `sign ${signingLatencyMs.toFixed(1)}ms`;
}

/**
 * THE single live/paper rule for an execution row, shared by the PnL fold
 * (`foldPnlRow`), the retention sweep, the histories and now the board and the
 * channel gate: a `sim-` pseudo-hash is a paper trail marker (never
 * broadcast), so only a real hash is LIVE. `Boolean(txHash)` is NOT enough —
 * Scanner writes `sim-<latency>ms-<n>rpc`, which would otherwise count as a
 * live trade and reach the channel as `Trade executed`.
 */
export function isLiveTxHash(txHash: string | null | undefined): boolean {
  return typeof txHash === "string" && txHash.length > 0 && !txHash.startsWith("sim-");
}

/**
 * Format the ONLY trade alert the channel carries: a successful flash-loan
 * execution + its earnings. Mirrors the exact format the backend has always
 * delivered; the only addition is the measured signing latency when the
 * caller provides one.
 */
export function buildTradeAlert(input: TradeAlertInput): TradeAlert {
  const sim = input.sim ?? !isLiveTxHash(input.txHash);
  // A `sim-<latency>ms-<n>rpc` trail marker is not a transaction and must not
  // be rendered as one (`tx sim-740ms-3rpc` read like an on-chain hash).
  const liveHash =
    typeof input.txHash === "string" && isLiveTxHash(input.txHash)
      ? input.txHash
      : null;
  const txPart = liveHash ? ` · tx ${liveHash.slice(0, 10)}…` : "";
  // Only render a lender when a borrow really happened. A spot Jupiter swap
  // (and a paper snipe) borrows nothing, and "lender —" read like one.
  const lenderPart = input.lender ? ` · lender ${input.lender}` : "";
  const simPart = sim ? " · simulated (no on-chain tx)" : "";
  const latencyPart = fmtSignLatency(input.signingLatencyMs);
  const latencySuffix = latencyPart ? ` · ${latencyPart}` : "";
  return {
    title: `${sim ? "SIM trade — paper fill" : "Trade executed"} · ${input.role} · +${input.amountNative.toFixed(4)} ${input.symbol}${latencySuffix}`,
    body: `${input.label}${lenderPart} · +${input.profitPct.toFixed(2)}% · ${input.network} · earnings +${input.earnings.toFixed(4)} ${input.symbol}${txPart}${simPart}${latencySuffix}`,
  };
}

// ---------------------------------------------------------------------------
// Session dashboard signal (kind: session_dashboard)
// ---------------------------------------------------------------------------

export interface SessionDef {
  key: string;
  label: string;
  flag: string;
  /** UTC minutes-of-day the session opens. */
  openMin: number;
  /** UTC minutes-of-day the session closes (may be < openMin — crosses midnight). */
  closeMin: number;
  /** Liquidity ranking used to pick the primary open session (highest wins). */
  tier: number;
  windowLabel: string;
}

export const SESSION_DEFS: SessionDef[] = [
  {
    key: "sydney",
    label: "Sydney",
    flag: "🇦🇺",
    openMin: 21 * 60,
    closeMin: 6 * 60,
    tier: 1,
    windowLabel: "21:00–06:00 UTC",
  },
  {
    key: "tokyo",
    label: "Tokyo",
    flag: "🇯🇵",
    openMin: 0,
    closeMin: 9 * 60,
    tier: 2,
    windowLabel: "00:00–09:00 UTC",
  },
  {
    key: "london",
    label: "London",
    flag: "🇬🇧",
    openMin: 7 * 60,
    closeMin: 16 * 60,
    tier: 4,
    windowLabel: "07:00–16:00 UTC",
  },
  {
    key: "new_york",
    label: "New York",
    flag: "🇺🇸",
    openMin: 12 * 60,
    closeMin: 21 * 60,
    tier: 3,
    windowLabel: "12:00–21:00 UTC",
  },
];

export interface SessionSnapshot {
  now: number;
  sessions: {
    key: string;
    label: string;
    flag: string;
    windowLabel: string;
    tier: number;
    isOpen: boolean;
    nextOpenAt: number;
    nextCloseAt: number;
  }[];
  openKeys: string[];
  primary: { key: string; label: string; flag: string; windowLabel: string } | null;
  regime: string;
  nextChangeAt: number;
  nextChangeKind: "open" | "close";
  nextChangeLabel: string;
  nextChangeFlag: string;
}

export interface AiScore {
  score: number;
  rating: string;
  dispersion: number;
  routeCount: number;
  avgEdge: number;
  totalLiq: number;
  totalVol: number;
  gasGwei: number | null;
  components: {
    dispersionScore: number;
    depthScore: number;
    volumeScore: number;
    routeScore: number;
    edgeScore: number;
    gasPenalty: number;
  };
}

export interface FleetMetrics {
  activeTerminals: number;
  runningBots: number;
  executionsToday: number;
  successesToday: number;
  winRate: number;
  pnlToday: number;
  /**
   * Today's LIVE on-chain executions — success and reverted rows alike, since
   * both broadcast. Not a win count: `liveWinsToday` is that figure.
   */
  onChainToday: number;
  lifetimePnl: number;
  payoutsTotal: number;
  openOpportunities: number;
  scansToday: number;
  liveCount: number;
  /** Terminals armed in paper mode — `liveCount` is the live half. */
  paperCount?: number;
  /**
   * Today's live/paper split. Optional so a snapshot materialized by an older
   * build still renders; when absent the board prints no split rather than a
   * guessed one (collectMetrics recomputes instead of serving that gap).
   */
  liveExecutionsToday?: number;
  paperExecutionsToday?: number;
  livePnlToday?: number;
  paperPnlToday?: number;
  /** Today's realized wins per mode — paper wins are model outcomes. */
  liveWinsToday?: number;
  paperWinsToday?: number;
  /**
   * Guard refusals today (`blocked` + `below_floor`): attempts that never
   * signed, broadcast or earned. They are not executions and never a loss.
   */
  blockedToday?: number;
  /**
   * Today's realized PnL per ledger chain, in that chain's own native unit
   * (bsc → BNB, solana → SOL). The buckets are never summed: a SOL amount
   * added to a BNB amount is not a PnL figure in any currency. These are GROSS
   * amounts — the receipt gas is in `gasByChainToday` and already deducted in
   * `netPnlByChainToday`.
   */
  pnlByChainToday?: Record<string, { live: number; paper: number }>;
  /**
   * REAL gas paid today per chain, read from the on-chain receipts of live
   * rows (`gasUsedNative`). A reverted live tx still paid it; paper rows pay
   * none and are never counted here.
   */
  gasByChainToday?: Record<string, number>;
  /**
   * Today's LIVE PnL per chain AFTER the real gas: live gross minus
   * `gasByChainToday`. This is the headline figure — a gross number that
   * ignores the gas the fleet paid is not what it kept, and paper credits are
   * model outcomes, not money, so they never enter it.
   */
  netPnlByChainToday?: Record<string, number>;
  /**
   * All-time live PnL per chain, net of the real gas burned, in each chain's
   * own native unit — derived from `pnlStats.byChainDetail` (`gross - gas`),
   * the only per-chain map stored. `terminalStates.lifetimePnl` is only a
   * cross-chain mirror of that total (one scalar, mixed units): never the
   * source, and never printed as a currency.
   */
  lifetimePnlByChain?: Record<string, number>;
  networks: { mainnet: number; testnet: number };
  chains: string[];
}

/** "HH:MM–HH:MM UTC" window label for a session definition. */
export function fmtWindowLabel(openMin: number, closeMin: number): string {
  const hh = (m: number) =>
    `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return `${hh(openMin)}–${hh(closeMin)} UTC`;
}

/**
 * Apply operator window overrides (UTC minutes-of-day) onto the standard
 * session definitions. Unlisted sessions keep their defaults; window labels
 * are recomputed from the real numbers.
 */
export function mergeSessionOverrides(
  defs: SessionDef[],
  overrides: Record<string, { openMin: number; closeMin: number }>,
): SessionDef[] {
  return defs.map((def) => {
    const o = overrides[def.key];
    if (!o) return def;
    return {
      ...def,
      openMin: o.openMin,
      closeMin: o.closeMin,
      windowLabel: fmtWindowLabel(o.openMin, o.closeMin),
    };
  });
}

/** Session state at an absolute UTC instant — pure clock math, real time. */
export function sessionStateAt(now: number): SessionSnapshot {
  return sessionStateAtWith(now, SESSION_DEFS);
}

/** Session state against explicit definitions (defaults or operator overrides). */
export function sessionStateAtWith(
  now: number,
  defs: SessionDef[],
): SessionSnapshot {
  const d = new Date(now);
  const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const nowMin = (now - dayStart) / 60000;

  const sessions = defs.map((s) => {
    const isOpen =
      s.openMin < s.closeMin
        ? nowMin >= s.openMin && nowMin < s.closeMin
        : nowMin >= s.openMin || nowMin < s.closeMin;
    let nextOpenAt = dayStart + s.openMin * 60000;
    if (nextOpenAt <= now) nextOpenAt += 86400000;
    let nextCloseAt = dayStart + s.closeMin * 60000;
    if (nextCloseAt <= now) nextCloseAt += 86400000;
    return {
      key: s.key,
      label: s.label,
      flag: s.flag,
      windowLabel: s.windowLabel,
      tier: s.tier,
      isOpen,
      nextOpenAt,
      nextCloseAt,
    };
  });

  const open = sessions.filter((s) => s.isOpen);
  const openKeys = open.map((s) => s.key);
  const primary = open.length
    ? open.reduce((a, b) => (b.tier > a.tier ? b : a))
    : null;

  let nextChangeAt = Infinity;
  let nextChangeKind: "open" | "close" = "open";
  let nextChangeSession: SessionSnapshot["sessions"][number] | null = null;
  for (const s of sessions) {
    const at = s.isOpen ? s.nextCloseAt : s.nextOpenAt;
    if (at < nextChangeAt) {
      nextChangeAt = at;
      nextChangeKind = s.isOpen ? "close" : "open";
      nextChangeSession = s;
    }
  }

  let regime = "All sessions closed — lowest-liquidity window";
  if (openKeys.includes("london") && openKeys.includes("new_york")) {
    regime = "London + New York overlap — highest-volume window";
  } else if (openKeys.includes("tokyo") && openKeys.includes("london")) {
    regime = "Tokyo + London overlap";
  } else if (openKeys.includes("sydney") && openKeys.includes("tokyo")) {
    regime = "Sydney + Tokyo overlap";
  } else if (primary) {
    regime = `${primary.label} solo session`;
  }

  return {
    now,
    sessions,
    openKeys,
    primary: primary
      ? {
          key: primary.key,
          label: primary.label,
          flag: primary.flag,
          windowLabel: primary.windowLabel,
        }
      : null,
    regime,
    nextChangeAt: Number.isFinite(nextChangeAt) ? nextChangeAt : now + 3600000,
    nextChangeKind,
    nextChangeLabel: nextChangeSession?.label ?? "—",
    nextChangeFlag: nextChangeSession?.flag ?? "🌙",
  };
}

/** Native unit for a ledger chain key — PnL never leaves its own chain. */
export function nativeUnitForChain(chain: string): string {
  switch (chain.toLowerCase()) {
    case "bsc":
    case "bnb":
      return "BNB";
    case "ethereum":
    case "arbitrum":
      return "ETH";
    case "polygon":
      return "POL";
    case "solana":
    case "sol":
      return "SOL";
    default:
      return "";
  }
}

/** One ledger row, as much of it as the day-metrics fold reads. */
export interface DayMetricsRow {
  status: string;
  ts?: number;
  txHash?: string | null;
  chain?: string | null;
  /** Amount in the row's own chain unit (see native-amount.ts). */
  amountNative?: number;
  /** LEGACY archive name for `amountNative` — fallback only. */
  amountBnb?: number;
  /** REAL gas paid, as read from the receipt of a live row. */
  gasUsedNative?: number | null;
  /** LEGACY archive name for `gasUsedNative` — fallback only. */
  gasUsedBnb?: number | null;
}

export interface DayMetricsSplit {
  executionsToday: number;
  successesToday: number;
  blockedToday: number;
  liveExecutionsToday: number;
  paperExecutionsToday: number;
  liveWinsToday: number;
  paperWinsToday: number;
  /** Gross realized PnL of live wins (native units, all chains mixed). */
  livePnlToday: number;
  /** Gross realized PnL of paper wins — model outcomes, never earnings. */
  paperPnlToday: number;
  /** Real gas paid on live rows today (native units, all chains mixed). */
  liveGasToday: number;
  pnlByChainToday: Record<string, { live: number; paper: number }>;
  gasByChainToday: Record<string, number>;
  /** LIVE gross minus real gas per chain — paper credits never enter it. */
  netPnlByChainToday: Record<string, number>;
}

function roundPnl(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/**
 * Fold today's execution rows into the board's counters.
 *
 * Three rules, each repairing a way the board used to overstate performance:
 *  - `blocked` / `below_floor` rows are guard refusals: nothing was signed,
 *    so they are counted as blocked runs and excluded from executions and
 *    wins (they were previously folded into the "paper" side).
 *  - live = `isLiveTxHash`; wins are split live/paper so paper model outcomes
 *    are never presented as executed wins.
 *  - PnL is bucketed per chain because a `solana` amount is SOL and a `bsc`
 *    amount is BNB — the two are never added into one total.
 *  - Gas is real money: every LIVE row's receipt gas is deducted, including a
 *    reverted row (it paid gas and earned nothing). Paper rows never pay gas,
 *    and a guard refusal never signed, so neither contributes.
 */
export function foldDayMetrics(
  rows: DayMetricsRow[],
  dayStart = 0,
): DayMetricsSplit {
  const out: DayMetricsSplit = {
    executionsToday: 0,
    successesToday: 0,
    blockedToday: 0,
    liveExecutionsToday: 0,
    paperExecutionsToday: 0,
    liveWinsToday: 0,
    paperWinsToday: 0,
    livePnlToday: 0,
    paperPnlToday: 0,
    liveGasToday: 0,
    pnlByChainToday: {},
    gasByChainToday: {},
    netPnlByChainToday: {},
  };
  for (const row of rows) {
    if (row.ts !== undefined && row.ts < dayStart) continue;
    if (row.status === "blocked" || row.status === "below_floor") {
      out.blockedToday += 1;
      continue;
    }
    const live = isLiveTxHash(row.txHash);
    out.executionsToday += 1;
    if (live) out.liveExecutionsToday += 1;
    else out.paperExecutionsToday += 1;
    const chain = row.chain ?? "unknown";
    // Gas is paid by any row that reached a chain — success or revert. It is
    // only real (receipt) gas on a live row; a paper row's simulated gas is
    // not money and is never counted.
    const gas = live ? Math.max(0, nativeGasOf(row) ?? 0) : 0;
    if (gas > 0) {
      out.liveGasToday += gas;
      out.gasByChainToday[chain] = (out.gasByChainToday[chain] ?? 0) + gas;
      out.netPnlByChainToday[chain] = (out.netPnlByChainToday[chain] ?? 0) - gas;
      // A day of reverted txs has gas and no gross PnL — the chain still needs
      // a bucket, or the board would hide the gas behind an empty gross list.
      out.pnlByChainToday[chain] ??= { live: 0, paper: 0 };
    }
    if (row.status !== "success") continue;
    out.successesToday += 1;
    const bucket = (out.pnlByChainToday[chain] ??= { live: 0, paper: 0 });
    const amount = nativeAmountOf(row);
    if (live) {
      out.liveWinsToday += 1;
      out.livePnlToday += amount;
      bucket.live += amount;
      // Net is live money only: a paper win is a model outcome, not earnings.
      out.netPnlByChainToday[chain] =
        (out.netPnlByChainToday[chain] ?? 0) + amount;
    } else {
      out.paperWinsToday += 1;
      out.paperPnlToday += amount;
      bucket.paper += amount;
    }
  }
  out.livePnlToday = roundPnl(out.livePnlToday);
  out.paperPnlToday = roundPnl(out.paperPnlToday);
  out.liveGasToday = roundPnl(out.liveGasToday);
  for (const bucket of Object.values(out.pnlByChainToday)) {
    bucket.live = roundPnl(bucket.live);
    bucket.paper = roundPnl(bucket.paper);
  }
  for (const chain of Object.keys(out.gasByChainToday)) {
    out.gasByChainToday[chain] = roundPnl(out.gasByChainToday[chain]);
  }
  for (const chain of Object.keys(out.netPnlByChainToday)) {
    out.netPnlByChainToday[chain] = roundPnl(out.netPnlByChainToday[chain]);
  }
  return out;
}

/** Four decimals, the board's existing PnL precision. */
function fmtPnl(n: number): string {
  return Math.abs(n).toFixed(4);
}

/** Net PnL can be negative (gas on a losing day), so it carries its sign. */
function fmtSignedPnl(n: number): string {
  return `${n < 0 ? "−" : "+"}${fmtPnl(n)}`;
}

/**
 * A win rate that names its own denominator: "67% (2/3)". A mode with no
 * executions today has NO rate — it prints a dash instead of 0% or 100%.
 * Fleet-wide wins mix live fills with paper model outcomes, so the split is
 * the only figure that can be read as performance.
 */
export function fmtWinRate(
  wins: number | undefined,
  executions: number | undefined,
): string {
  if (wins === undefined || executions === undefined) return "—";
  if (executions <= 0) return "— (0/0)";
  return `${Math.round((wins / executions) * 100)}% (${wins}/${executions})`;
}

/**
 * Lifetime PnL labelled with the unit each figure is really in. The per-chain
 * map wins: `bsc` is BNB, `solana` is SOL, and the chains are joined rather
 * than summed. A bucket with no single unit (`evm`) keeps its amount and says
 * so; a bare cross-chain scalar is labelled mixed instead of borrowing one
 * chain's ticker.
 */
export function fmtLifetimeByChain(
  byChain: Record<string, number> | null | undefined,
  fallbackScalar: number,
): string {
  if (!byChain) {
    return `${fmtSignedPnl(fallbackScalar)} (all chains, mixed units)`;
  }
  const entries = Object.entries(byChain).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return "—";
  return entries
    .map(([chain, net]) => {
      const unit = nativeUnitForChain(chain);
      const label = chain === "evm" ? "evm (aggregate)" : chain;
      return `${label} ${fmtSignedPnl(net)}${unit ? ` ${unit}` : " (no single unit)"}`;
    })
    .join(" · ");
}

function fmtUsd(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

function fmtDuration(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

/** The full session dashboard message delivered to the channel. */
export function buildSignalMessage(
  session: SessionSnapshot,
  score: AiScore,
  metrics: FleetMetrics,
  kind: "session_open" | "session_update",
): { title: string; body: string } {
  const primary = session.primary;
  const primaryLine = primary
    ? `${primary.flag} ${primary.label} OPEN (${primary.windowLabel})`
    : "🌙 All market sessions closed (06:00–07:00 UTC gap)";

  const title =
    kind === "session_open" && primary
      ? `Session open — ${primary.label}`
      : "Market Session Update";

  const chainLabel =
    metrics.chains.length === 0
      ? "no chains scanned yet"
      : `${metrics.chains.length} chain${metrics.chains.length > 1 ? "s" : ""} scanned (${metrics.chains.join(", ")})`;

  // Mode + live/paper split, printed only from real counters: paper fills are
  // recorded as successes, so without this line a simulated fleet reads as
  // live performance (wins == executions, PnL = paper credit).
  const liveExec = metrics.liveExecutionsToday;
  const paperExec = metrics.paperExecutionsToday;
  const liveWins = metrics.liveWinsToday;
  const paperWins = metrics.paperWinsToday;
  const execSplit =
    liveExec === undefined || paperExec === undefined
      ? ""
      : ` (live ${liveExec} · paper ${paperExec})`;
  const winsSplit =
    liveWins === undefined || paperWins === undefined
      ? ""
      : ` (live ${liveWins} · paper ${paperWins})`;
  const blockedLine =
    metrics.blockedToday === undefined
      ? null
      : `  • Guard-blocked today: ${metrics.blockedToday} (never signed — excluded from executions and wins)`;
  // The fleet line above is wins over executions across BOTH modes; this line
  // is the same counter split, because a paper win is a model outcome and a
  // 100 % fleet rate on a paper-only day says nothing about live capital.
  const winRateSplit =
    liveWins === undefined ||
    paperWins === undefined ||
    liveExec === undefined ||
    paperExec === undefined
      ? null
      : `  • Win rate, split: live ${fmtWinRate(liveWins, liveExec)} · paper ${fmtWinRate(paperWins, paperExec)}`;

  // PnL is chain-scoped: each chain total is rendered in its own native unit
  // and never added to another chain's. The headline is NET of the gas the
  // receipts recorded — a gross figure that ignores gas is not what the fleet
  // kept. A snapshot from before chain scoping carries no per-chain buckets, so
  // it prints no currency at all rather than the old mixed sum labelled "BNB".
  const byChain = metrics.pnlByChainToday ?? {};
  const gasByChain = metrics.gasByChainToday ?? {};
  const netByChain = metrics.netPnlByChainToday ?? {};
  // Every chain any bucket mentions is rendered, so a gas-only chain (all its
  // live rows reverted) cannot vanish from the board.
  const chainKeys = [
    ...new Set([
      ...Object.keys(byChain),
      ...Object.keys(gasByChain),
      ...Object.keys(netByChain),
    ]),
  ].sort();
  const grossOf = (chain: string) => {
    const v = byChain[chain];
    return v ? v.live + v.paper : 0;
  };
  // Net comes from the fold when the snapshot has it; a snapshot with gross but
  // no net buckets (older build) derives it from the gas map, and one without a
  // gas map prints the gross figure rather than a guessed net.
  const netOf = (chain: string) => {
    if (netByChain[chain] !== undefined) return netByChain[chain];
    if (metrics.gasByChainToday === undefined) return grossOf(chain);
    return grossOf(chain) - (gasByChain[chain] ?? 0);
  };
  const hasGas = metrics.gasByChainToday !== undefined;
  const detailOf = (chain: string) => {
    const v = byChain[chain] ?? { live: 0, paper: 0 };
    const gasPart = hasGas ? ` · gas −${fmtPnl(gasByChain[chain] ?? 0)}` : "";
    return `gross +${fmtPnl(v.live + v.paper)}${gasPart} · live +${fmtPnl(v.live)} · paper +${fmtPnl(v.paper)}`;
  };
  const pnlLines: string[] = [];
  if (chainKeys.length === 0) {
    // No bucket means no live fill, no paper fill and no gas today — there is
    // no PnL to print, and the mixed-unit `pnlToday` scalar must not be dressed
    // up as one.
    pnlLines.push(
      `  • Fleet PnL today: no fills recorded · opportunities: ${metrics.openOpportunities}`,
    );
  } else if (chainKeys.length === 1) {
    const chain = chainKeys[0];
    const unit = nativeUnitForChain(chain);
    pnlLines.push(
      `  • Fleet PnL today: ${fmtSignedPnl(netOf(chain))}${unit ? ` ${unit}` : ""} net of gas (${chain} · ${detailOf(chain)}) · opportunities: ${metrics.openOpportunities}`,
    );
  } else {
    pnlLines.push(
      `  • Fleet PnL today, per chain, net of gas (never summed):`,
    );
    for (const chain of chainKeys) {
      const unit = nativeUnitForChain(chain);
      pnlLines.push(
        `    – ${chain}: ${fmtSignedPnl(netOf(chain))}${unit ? ` ${unit}` : ""} net (${detailOf(chain)})`,
      );
    }
    pnlLines.push(`  • Opportunities: ${metrics.openOpportunities}`);
  }
  // Lifetime PnL is chain-scoped too, and it is the live-only total net of the
  // gas its receipts recorded — never one figure summed over different chains.
  const lifetimeByChain = metrics.lifetimePnlByChain ?? {};
  if (Object.keys(lifetimeByChain).length > 0) {
    pnlLines.push(
      `  • Lifetime PnL, live only, net of gas (never summed): ${fmtLifetimeByChain(lifetimeByChain, metrics.lifetimePnl)}`,
    );
  }
  const terminalSplit =
    metrics.paperCount === undefined
      ? ""
      : ` (live ${metrics.liveCount} · paper ${metrics.paperCount})`;

  const body = [
    primaryLine,
    `Regime: ${session.regime}`,
    ``,
    `📊 AI Market Score: ${score.score}/100 — ${score.rating}`,
    `  • Cross-DEX dispersion: ${score.dispersion.toFixed(2)}% · live routes: ${score.routeCount}`,
    `  • Avg edge (top 8): +${score.avgEdge.toFixed(2)}% · liq: ${fmtUsd(score.totalLiq)} · vol 24h: ${fmtUsd(score.totalVol)}`,
    `  • Core gas: ${score.gasGwei == null ? "—" : `${score.gasGwei.toFixed(1)} gwei`}`,
    ``,
    `🕸 Core network: BSC mainnet · ${chainLabel}`,
    `  • Terminals: ${metrics.activeTerminals} active${terminalSplit} · ${metrics.runningBots} bots running`,
    `  • Executions today: ${metrics.executionsToday}${execSplit} · wins ${metrics.successesToday} (${metrics.winRate}%)${winsSplit}`,
    ...(winRateSplit ? [winRateSplit] : []),
    ...(blockedLine ? [blockedLine] : []),
    ...pnlLines,
    `  • Network split: ${metrics.networks.mainnet} mainnet / ${metrics.networks.testnet} testnet`,
    ``,
    `⏭ Next change: ${session.nextChangeFlag} ${session.nextChangeLabel} ${session.nextChangeKind === "open" ? "opens" : "closes"} in ${fmtDuration(session.nextChangeAt - session.now)}`,
  ].join("\n");

  return { title, body };
}
