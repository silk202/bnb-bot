import { describe, expect, test } from "bun:test";
import {
  buildSignalMessage,
  buildTelegramPayload,
  buildTradeAlert,
  foldDayMetrics,
  fmtLifetimeByChain,
  fmtWinRate,
  isChannelAllowed,
  isLiveTxHash,
  nativeUnitForChain,
  mergeSessionOverrides,
  SESSION_DEFS,
  sessionStateAt,
  sessionStateAtWith,
  TELEGRAM_CHANNEL_POLICY,
  type AiScore,
  type DayMetricsRow,
  type FleetMetrics,
  type SessionDef,
} from "../telegram";
import {
  chainLifetime,
  enginesMessage,
  mainMenu,
  parseBotCommand,
  type EngineStamp,
} from "../telegramBot";

const NOON_UTC = new Date("2026-08-09T12:00:00Z").getTime();
const TEN_PM_UTC = new Date("2026-08-09T22:00:00Z").getTime();

const SCORE: AiScore = {
  score: 78,
  rating: "Hot",
  dispersion: 2.75,
  routeCount: 9,
  avgEdge: 0.85,
  totalLiq: 2_500_000,
  totalVol: 9_000_000,
  gasGwei: 3.2,
  components: {
    dispersionScore: 88,
    depthScore: 40,
    volumeScore: 60,
    routeScore: 54,
    edgeScore: 51,
    gasPenalty: 6,
  },
};

const METRICS: FleetMetrics = {
  activeTerminals: 3,
  runningBots: 2,
  executionsToday: 14,
  successesToday: 11,
  winRate: 79,
  pnlToday: 0.0421,
  onChainToday: 4,
  lifetimePnl: 1.2345,
  payoutsTotal: 0.5,
  openOpportunities: 6,
  scansToday: 88,
  liveCount: 1,
  paperCount: 2,
  liveExecutionsToday: 4,
  paperExecutionsToday: 10,
  livePnlToday: 0.04,
  paperPnlToday: 0.0021,
  liveWinsToday: 3,
  paperWinsToday: 8,
  blockedToday: 6,
  pnlByChainToday: { bsc: { live: 0.04, paper: 0.0021 } },
  gasByChainToday: { bsc: 0.008 },
  netPnlByChainToday: { bsc: 0.032 },
  lifetimePnlByChain: { bsc: 1.2 },
  networks: { mainnet: 2, testnet: 1 },
  chains: ["bsc", "ethereum", "arbitrum", "polygon"],
};

describe("telegram channel policy — what the channel is allowed to carry", () => {
  test("policy lists exactly trade/earnings and session dashboards", () => {
    expect(TELEGRAM_CHANNEL_POLICY.map((rule) => rule.kind)).toEqual([
      "trade_earnings",
      "session_dashboard",
    ]);
  });

  test("only policy kinds are allowed on the channel", () => {
    expect(isChannelAllowed("trade_earnings")).toBe(true);
    expect(isChannelAllowed("session_dashboard")).toBe(true);
    // Everything else stays in-app and/or goes to the operator's email.
    expect(isChannelAllowed("market_news")).toBe(false);
    expect(isChannelAllowed("honey_pot")).toBe(false);
    expect(isChannelAllowed("execution")).toBe(false);
    expect(isChannelAllowed("session_update")).toBe(false);
    expect(isChannelAllowed("support")).toBe(false);
  });
});

describe("buildTelegramPayload — exact Bot API body", () => {
  test("carries the chat id, FlashBolt prefix and preview disabled", () => {
    const payload = buildTelegramPayload(
      "-1001234567890",
      "Trade executed · operator · +0.1250 BNB",
      "route · lender Aave · +1.23% · mainnet · earnings +0.1250 BNB",
    );
    expect(payload.chat_id).toBe("-1001234567890");
    expect(payload.disable_web_page_preview).toBe(true);
    expect(payload.text).toBe(
      "⚡ FlashBolt — Trade executed · operator · +0.1250 BNB\nroute · lender Aave · +1.23% · mainnet · earnings +0.1250 BNB",
    );
  });
});

describe("buildTradeAlert — flash-loan trade + earnings message", () => {
  const base = {
    role: "operator",
    amountNative: 0.125,
    symbol: "BNB",
    label: "USDT→BUSD→BNB route",
    lender: "Aave",
    profitPct: 1.23456,
    network: "mainnet",
    earnings: 0.125,
    txHash: null as string | null,
  };

  test("formats the operator trade alert with a truncated tx hash", () => {
    const alert = buildTradeAlert({
      ...base,
      txHash: "0xabcdef1234567890abcdef",
    });
    expect(alert.title).toBe("Trade executed · operator · +0.1250 BNB");
    expect(alert.body).toBe(
      "USDT→BUSD→BNB route · lender Aave · +1.23% · mainnet · earnings +0.1250 BNB · tx 0xabcdef12…",
    );
  });

  test("formats the earnings value it is given (payout vs amount decided at the call site)", () => {
    // The backend picks earnings = payout > 0 ? payout : amountNative before
    // calling this builder; the builder formats exactly that number.
    const alert = buildTradeAlert({ ...base, earnings: 0 });
    expect(alert.body).toContain("earnings +0.0000 BNB");
  });

  test("a paper fill (no tx) is watermarked, never titled as an executed trade", () => {
    const alert = buildTradeAlert({ ...base, lender: null, txHash: null });
    expect(alert.title).toBe("SIM trade — paper fill · operator · +0.1250 BNB");
    expect(alert.body).toBe(
      "USDT→BUSD→BNB route · +1.23% · mainnet · earnings +0.1250 BNB · simulated (no on-chain tx)",
    );
    // No lender segment at all: nothing was borrowed, so nothing is claimed.
    expect(alert.body).not.toContain("lender");
    expect(alert.body).not.toContain("tx ");
  });

  test("no lender is rendered when a spot swap borrowed nothing", () => {
    const alert = buildTradeAlert({
      ...base,
      label: "SNIPE SOLANGELES (8wxkvA…pump)",
      lender: undefined,
      txHash: "5j7s8k9qabcdefghijkl",
    });
    expect(alert.title).toBe("Trade executed · operator · +0.1250 BNB");
    expect(alert.body).toBe(
      "SNIPE SOLANGELES (8wxkvA…pump) · +1.23% · mainnet · earnings +0.1250 BNB · tx 5j7s8k9qab…",
    );
  });

  test("sub-millisecond signing latency renders in microseconds — real measurement only", () => {
    const alert = buildTradeAlert({ ...base, signingLatencyMs: 0.741 });
    expect(alert.title).toContain("· sign ≈741µs");
    expect(alert.body).toContain("· sign ≈741µs");
  });

  test("absent or unmeasurable signing latency renders nothing — never an estimate", () => {
    const omitted = buildTradeAlert({ ...base });
    expect(omitted.title).not.toContain("sign");
    const injectedWalletPath = buildTradeAlert({ ...base, signingLatencyMs: undefined });
    expect(injectedWalletPath.title).not.toContain("sign");
    const nan = buildTradeAlert({ ...base, signingLatencyMs: NaN });
    expect(nan.title).not.toContain("sign");
    expect(nan.body).not.toContain("sign");
  });

  test("subscriber trades use the subscriber role label", () => {
    const alert = buildTradeAlert({
      ...base,
      role: "subscriber",
      txHash: "0xabcdef1234567890abcdef",
    });
    expect(alert.title).toBe("Trade executed · subscriber · +0.1250 BNB");
  });

  test("a `sim-` pseudo-hash is paper — watermarked, never a live trade", () => {
    const alert = buildTradeAlert({ ...base, lender: null, txHash: "sim-740ms-3rpc" });
    expect(alert.title).toBe("SIM trade — paper fill · operator · +0.1250 BNB");
    expect(alert.body).toContain("simulated (no on-chain tx)");
    expect(alert.body).not.toContain("tx sim-740");
  });

  test("an explicit sim flag watermarks even when a hash is present", () => {
    const alert = buildTradeAlert({ ...base, sim: true });
    expect(alert.title).toContain("SIM trade — paper fill");
    expect(alert.body).toContain("simulated (no on-chain tx)");
  });
});

describe("isLiveTxHash — THE live/paper rule shared by the ledger and the board", () => {
  test("only a real transaction hash is live", () => {
    expect(isLiveTxHash("0xabcdef1234567890abcdef")).toBe(true);
    expect(isLiveTxHash("5j7s8k9qabcdefghijkl")).toBe(true);
  });

  test("a `sim-` pseudo-hash is a paper marker, not an on-chain trade", () => {
    expect(isLiveTxHash("sim-740ms-3rpc")).toBe(false);
  });

  test("absent or empty hashes are paper", () => {
    expect(isLiveTxHash(undefined)).toBe(false);
    expect(isLiveTxHash(null)).toBe(false);
    expect(isLiveTxHash("")).toBe(false);
  });
});

describe("market session clock — real UTC windows", () => {
  test("noon UTC: London + New York overlap, London primary, London closes in 4h", () => {
    const s = sessionStateAt(NOON_UTC);
    expect(s.openKeys).toEqual(["london", "new_york"]);
    expect(s.primary?.key).toBe("london");
    expect(s.primary?.windowLabel).toBe("07:00–16:00 UTC");
    expect(s.regime).toBe("London + New York overlap — highest-volume window");
    expect(s.nextChangeKind).toBe("close");
    expect(s.nextChangeLabel).toBe("London");
    expect(s.nextChangeFlag).toBe("🇬🇧");
    expect(s.nextChangeAt - s.now).toBe(4 * 3600000);
  });

  test("2am UTC: Sydney + Tokyo overlap, Tokyo primary (higher liquidity tier)", () => {
    const s = sessionStateAt(new Date("2026-08-09T02:00:00Z").getTime());
    expect(s.openKeys).toEqual(["sydney", "tokyo"]);
    expect(s.primary?.key).toBe("tokyo");
    expect(s.regime).toBe("Sydney + Tokyo overlap");
    expect(s.nextChangeKind).toBe("close");
    expect(s.nextChangeLabel).toBe("Sydney");
    expect(s.nextChangeAt - s.now).toBe(4 * 3600000);
  });

  test("10pm UTC: only Sydney is open; Tokyo reopening at midnight is the next change", () => {
    const s = sessionStateAt(TEN_PM_UTC);
    expect(s.openKeys).toEqual(["sydney"]);
    expect(s.primary?.key).toBe("sydney");
    expect(s.regime).toBe("Sydney solo session");
    expect(s.nextChangeKind).toBe("open");
    expect(s.nextChangeLabel).toBe("Tokyo");
    expect(s.nextChangeFlag).toBe("🇯🇵");
    expect(s.nextChangeAt - s.now).toBe(2 * 3600000);
  });

  test("all sessions closed reports the closed regime and next open", () => {
    const onlySolo: SessionDef[] = [
      {
        key: "solo",
        label: "Solo",
        flag: "🏝",
        openMin: 12 * 60,
        closeMin: 13 * 60,
        tier: 1,
        windowLabel: "12:00–13:00 UTC",
      },
    ];
    const s = sessionStateAtWith(new Date("2026-08-09T15:00:00Z").getTime(), onlySolo);
    expect(s.openKeys).toEqual([]);
    expect(s.primary).toBeNull();
    expect(s.regime).toBe("All sessions closed — lowest-liquidity window");
    expect(s.nextChangeKind).toBe("open");
    expect(s.nextChangeLabel).toBe("Solo");
    expect(s.nextChangeAt - s.now).toBe(21 * 3600000);
  });

  test("operator window overrides change the clock and are recomputed labels", () => {
    const merged = mergeSessionOverrides(SESSION_DEFS, {
      london: { openMin: 8 * 60, closeMin: 17 * 60 },
    });
    const london = merged.find((d) => d.key === "london")!;
    expect(london.openMin).toBe(480);
    expect(london.closeMin).toBe(1020);
    expect(london.windowLabel).toBe("08:00–17:00 UTC");
    const sydney = merged.find((d) => d.key === "sydney")!;
    expect(sydney.windowLabel).toBe("21:00–06:00 UTC"); // untouched
    const s = sessionStateAtWith(NOON_UTC, merged);
    expect(s.primary?.windowLabel).toBe("08:00–17:00 UTC");
  });
});

describe("buildSignalMessage — the session dashboard delivered to the channel", () => {
  test("session_open names the new primary session", () => {
    const session = sessionStateAt(NOON_UTC);
    const msg = buildSignalMessage(session, SCORE, METRICS, "session_open");
    expect(msg.title).toBe("Session open — London");
  });

  test("session_update uses the periodic title", () => {
    const session = sessionStateAt(NOON_UTC);
    const msg = buildSignalMessage(session, SCORE, METRICS, "session_update");
    expect(msg.title).toBe("Market Session Update");
  });

  test("body carries the full real dashboard — session, score, network, metrics, countdown", () => {
    const session = sessionStateAt(NOON_UTC);
    const msg = buildSignalMessage(session, SCORE, METRICS, "session_update");
    expect(msg.body).toBe(
      [
        "🇬🇧 London OPEN (07:00–16:00 UTC)",
        "Regime: London + New York overlap — highest-volume window",
        "",
        "📊 AI Market Score: 78/100 — Hot",
        "  • Cross-DEX dispersion: 2.75% · live routes: 9",
        "  • Avg edge (top 8): +0.85% · liq: $2.50M · vol 24h: $9.00M",
        "  • Core gas: 3.2 gwei",
        "",
        "🕸 Core network: BSC mainnet · 4 chains scanned (bsc, ethereum, arbitrum, polygon)",
        "  • Terminals: 3 active (live 1 · paper 2) · 2 bots running",
        "  • Executions today: 14 (live 4 · paper 10) · wins 11 (79%) (live 3 · paper 8)",
        "  • Win rate, split: live 75% (3/4) · paper 80% (8/10)",
        "  • Guard-blocked today: 6 (never signed — excluded from executions and wins)",
        "  • Fleet PnL today: +0.0320 BNB net of gas (bsc · gross +0.0421 · gas −0.0080 · live +0.0400 · paper +0.0021) · opportunities: 6",
        "  • Lifetime PnL, live only, net of gas (never summed): bsc +1.2000 BNB",
        "  • Network split: 2 mainnet / 1 testnet",
        "",
        "⏭ Next change: 🇬🇧 London closes in 4h",
      ].join("\n"),
    );
  });

  test("a snapshot without the live/paper split renders no made-up split", () => {
    const session = sessionStateAt(NOON_UTC);
    const legacy: FleetMetrics = {
      ...METRICS,
      paperCount: undefined,
      liveExecutionsToday: undefined,
      paperExecutionsToday: undefined,
      livePnlToday: undefined,
      paperPnlToday: undefined,
      liveWinsToday: undefined,
      paperWinsToday: undefined,
      blockedToday: undefined,
      pnlByChainToday: undefined,
      gasByChainToday: undefined,
      netPnlByChainToday: undefined,
      lifetimePnlByChain: undefined,
    };
    const msg = buildSignalMessage(session, SCORE, legacy, "session_update");
    expect(msg.body).toContain("• Terminals: 3 active · 2 bots running");
    expect(msg.body).toContain("• Executions today: 14 · wins 11 (79%)");
    // No per-chain buckets means no fill and no gas today: there is no PnL to
    // print, and the mixed sum is neither given a currency nor dressed up as a
    // number.
    expect(msg.body).toContain(
      "• Fleet PnL today: no fills recorded · opportunities: 6",
    );
    expect(msg.body).not.toContain("BNB");
    expect(msg.body).not.toContain("paper");
  });

  test("the win rate is split live/paper, and a mode with no fills has no rate", () => {
    const session = sessionStateAt(NOON_UTC);
    const paperOnly: FleetMetrics = {
      ...METRICS,
      executionsToday: 2,
      successesToday: 2,
      winRate: 100,
      liveExecutionsToday: 0,
      liveWinsToday: 0,
      paperExecutionsToday: 2,
      paperWinsToday: 2,
    };
    const msg = buildSignalMessage(session, SCORE, paperOnly, "session_update");
    // The fleet line still reads 100 %, but the split names what it was made of.
    expect(msg.body).toContain("wins 2 (100%) (live 0 · paper 2)");
    expect(msg.body).toContain(
      "Win rate, split: live — (0/0) · paper 100% (2/2)",
    );
    // A rate never invents a denominator, and never rounds a real one away.
    expect(fmtWinRate(undefined, 5)).toBe("—");
    expect(fmtWinRate(3, 0)).toBe("— (0/0)");
    expect(fmtWinRate(2, 3)).toBe("67% (2/3)");
  });

  test("per-chain PnL is never summed into one currency", () => {
    const session = sessionStateAt(NOON_UTC);
    const multi: FleetMetrics = {
      ...METRICS,
      pnlByChainToday: {
        bsc: { live: 0.04, paper: 0.0021 },
        solana: { live: 0, paper: 0.0575 },
      },
      gasByChainToday: { bsc: 0.008 },
      netPnlByChainToday: { bsc: 0.032, solana: 0 },
    };
    const msg = buildSignalMessage(session, SCORE, multi, "session_update");
    expect(msg.body).toContain("per chain, net of gas (never summed)");
    expect(msg.body).toContain(
      "– bsc: +0.0320 BNB net (gross +0.0421 · gas −0.0080 · live +0.0400 · paper +0.0021)",
    );
    expect(msg.body).toContain(
      "– solana: +0.0000 SOL net (gross +0.0575 · gas −0.0000 · live +0.0000 · paper +0.0575)",
    );
    expect(msg.body).not.toContain("0.0996");
  });

  test("the headline is net of gas, and a losing live day is negative", () => {
    const session = sessionStateAt(NOON_UTC);
    const losing: FleetMetrics = {
      ...METRICS,
      pnlByChainToday: { bsc: { live: 0, paper: 0 } },
      gasByChainToday: { bsc: 0.002 },
      netPnlByChainToday: { bsc: -0.002 },
      lifetimePnlByChain: { bsc: 0 },
    };
    const msg = buildSignalMessage(session, SCORE, losing, "session_update");
    expect(msg.body).toContain("• Fleet PnL today: −0.0020 BNB net of gas (bsc · gross +0.0000");
    expect(msg.body).not.toContain("+−");
  });

  test("lifetime PnL is one figure per chain in its own unit, never summed", () => {
    const session = sessionStateAt(NOON_UTC);
    const msg = buildSignalMessage(
      session,
      SCORE,
      { ...METRICS, lifetimePnlByChain: { bsc: 1.2, solana: -0.4 } },
      "session_update",
    );
    expect(msg.body).toContain(
      "Lifetime PnL, live only, net of gas (never summed): bsc +1.2000 BNB · solana −0.4000 SOL",
    );
    expect(msg.body).not.toContain("0.8000");
  });

  test("lifetime figures carry a unit, and an aggregate says it has none", () => {
    expect(fmtLifetimeByChain({ bsc: 1.2, solana: -0.4 }, 0)).toBe(
      "bsc +1.2000 BNB · solana −0.4000 SOL",
    );
    // The EVM aggregate is never given one chain's ticker.
    expect(fmtLifetimeByChain({ evm: 2.5 }, 2.5)).toBe(
      "evm (aggregate) +2.5000 (no single unit)",
    );
    // A bare cross-chain scalar is labelled mixed, not "BNB".
    expect(fmtLifetimeByChain(undefined, 3)).toBe(
      "+3.0000 (all chains, mixed units)",
    );
    expect(fmtLifetimeByChain({}, 0)).toBe("—");
  });

  test("a chain with no live fill prints a dash, never a manufactured zero", () => {
    // The map exists, but this chain has no live row in it.
    expect(
      chainLifetime({ lifetimePnl: 3, lifetimePnlByChain: { solana: -0.4 } }, "bsc"),
    ).toBe("—");
    // A chain whose live rows net to exactly zero still has a real figure.
    expect(chainLifetime({ lifetimePnl: 0, lifetimePnlByChain: { bsc: 0 } }, "bsc")).toBe(
      "+0 BNB",
    );
    expect(
      chainLifetime({ lifetimePnl: 0, lifetimePnlByChain: { solana: -0.4 } }, "solana"),
    ).toBe("−0.4 SOL");
    // No map at all: the scalar, labelled as the cross-chain sum it is.
    expect(chainLifetime({ lifetimePnl: 3 }, "bsc")).toBe(
      "+3 (all chains, mixed units)",
    );
  });

  test("a solana-only day is never labelled BNB", () => {
    const session = sessionStateAt(NOON_UTC);
    const solOnly: FleetMetrics = {
      ...METRICS,
      pnlToday: 0.0575,
      pnlByChainToday: { solana: { live: 0, paper: 0.0575 } },
      gasByChainToday: {},
      netPnlByChainToday: { solana: 0 },
      lifetimePnlByChain: {},
    };
    const msg = buildSignalMessage(session, SCORE, solOnly, "session_update");
    // A paper-only day nets zero: model credits are shown, never headlined.
    expect(msg.body).toContain("+0.0000 SOL net of gas (solana · gross +0.0575 · gas −0.0000");
    expect(msg.body).toContain("paper +0.0575");
    expect(msg.body).not.toContain("BNB");
  });

  test("unknown gas renders a dash, no chains renders an honest placeholder", () => {
    const session = sessionStateAt(NOON_UTC);
    const msg = buildSignalMessage(
      session,
      { ...SCORE, gasGwei: null },
      { ...METRICS, chains: [] },
      "session_update",
    );
    expect(msg.body).toContain("• Core gas: —");
    expect(msg.body).toContain("🕸 Core network: BSC mainnet · no chains scanned yet");
  });

  test("all-closed sessions use the closed primary line", () => {
    const onlySolo: SessionDef[] = [
      {
        key: "solo",
        label: "Solo",
        flag: "🏝",
        openMin: 12 * 60,
        closeMin: 13 * 60,
        tier: 1,
        windowLabel: "12:00–13:00 UTC",
      },
    ];
    const session = sessionStateAtWith(
      new Date("2026-08-09T15:00:00Z").getTime(),
      onlySolo,
    );
    const msg = buildSignalMessage(session, SCORE, METRICS, "session_update");
    expect(msg.title).toBe("Market Session Update");
    expect(msg.body).toContain("🌙 All market sessions closed (06:00–07:00 UTC gap)");
  });
})

describe("foldDayMetrics — the day counters the board is built from", () => {
  const ROWS: DayMetricsRow[] = [
    { status: "success", txHash: "0xabc", chain: "bsc", amountNative: 0.04 },
    { status: "success", txHash: "sim-12ms-2rpc", chain: "solana", amountNative: 0.0575 },
    { status: "failed", txHash: "0xdef", chain: "bsc", amountNative: 0 },
    { status: "blocked", chain: "bsc", amountNative: 0 },
    { status: "below_floor", chain: "solana", amountNative: 0 },
  ];

  test("Blocked and below-floor attempts are blocked runs, not executions", () => {
    const day = foldDayMetrics(ROWS);
    expect(day.executionsToday).toBe(3);
    expect(day.blockedToday).toBe(2);
    expect(day.successesToday).toBe(2);
  });

  test("A blocked run is neither a win nor paper PnL", () => {
    const day = foldDayMetrics(ROWS.filter((r) => r.status !== "success" && r.status !== "failed"));
    expect(day.executionsToday).toBe(0);
    expect(day.successesToday).toBe(0);
    expect(day.liveWinsToday + day.paperWinsToday).toBe(0);
    expect(day.pnlByChainToday).toEqual({});
  });

  test("Wins split live/paper and PnL stays on its own chain", () => {
    const day = foldDayMetrics(ROWS);
    expect(day.liveWinsToday).toBe(1);
    expect(day.paperWinsToday).toBe(1);
    expect(day.liveExecutionsToday).toBe(2);
    expect(day.paperExecutionsToday).toBe(1);
    expect(day.pnlByChainToday).toEqual({
      bsc: { live: 0.04, paper: 0 },
      solana: { live: 0, paper: 0.0575 },
    });
  });

  test("A failed row is a loss, not a win, and earns nothing", () => {
    const day = foldDayMetrics([
      { status: "failed", txHash: "0xdef", chain: "bsc", amountNative: 1 },
    ]);
    expect(day.executionsToday).toBe(1);
    expect(day.successesToday).toBe(0);
    expect(day.pnlByChainToday).toEqual({});
  });

  test("Real gas is deducted from net PnL on live rows only", () => {
    const day = foldDayMetrics([
      { status: "success", txHash: "0xabc", chain: "bsc", amountNative: 0.05, gasUsedNative: 0.004 },
      { status: "failed", txHash: "0xdef", chain: "bsc", amountNative: 0, gasUsedNative: 0.002 },
      { status: "success", txHash: "sim-9ms-1rpc", chain: "solana", amountNative: 0.01, gasUsedNative: 9 },
    ]);
    expect(day.liveGasToday).toBe(0.006);
    // bsc: 0.05 gross − (0.004 + 0.002) gas; the paper row's 9 is not money.
    expect(day.gasByChainToday).toEqual({ bsc: 0.006 });
    // Net is live only — the paper 0.01 SOL is not earnings and has no bucket.
    expect(day.netPnlByChainToday).toEqual({ bsc: 0.044 });
  });

  test("A gas-only chain keeps its bucket so the loss is visible", () => {
    const day = foldDayMetrics([
      { status: "failed", txHash: "0xdef", chain: "solana", amountNative: 0, gasUsedNative: 0.002 },
    ]);
    expect(day.pnlByChainToday).toEqual({ solana: { live: 0, paper: 0 } });
    expect(day.netPnlByChainToday).toEqual({ solana: -0.002 });
  });

  test("An archive row written under the legacy BNB field names counts the same", () => {
    // Rows recorded before the Round 62 rename still carry `amountBnb` /
    // `gasUsedBnb` in the database. The board must fold them, not read 0.
    const day = foldDayMetrics([
      { status: "success", txHash: "0xold", chain: "bsc", amountBnb: 0.02, gasUsedBnb: 0.003 },
    ]);
    expect(day.livePnlToday).toBeCloseTo(0.02);
    expect(day.liveGasToday).toBeCloseTo(0.003);
    expect(day.netPnlByChainToday).toEqual({ bsc: 0.017 });
  });

  test("Native units are explicit and unknown chains carry none", () => {
    expect(nativeUnitForChain("bsc")).toBe("BNB");
    expect(nativeUnitForChain("solana")).toBe("SOL");
    expect(nativeUnitForChain("polygon")).toBe("POL");
    expect(nativeUnitForChain("mystery")).toBe("");
  });
});

describe("TAEngine console — 24/7 engine board", () => {
  const NOW = new Date("2026-09-29T12:00:00Z").getTime();
  const stamp = (at: number | null, source: "client" | "server" | null): EngineStamp => ({ at, source });

  test("enginesMessage renders ON engines with honest freshness + driver", () => {
    const m = enginesMessage(
      { bnb: true, sol: true },
      {
        bnbScan: stamp(NOW - 30_000, "server"),
        solScan: stamp(NOW - 90_000, "client"),
        bnbSniper: stamp(null, null),
        solSniper: stamp(NOW - 3_600_000, "server"),
      },
      NOW,
    );
    expect(m.text).toContain("BNB scanner: 🟢 ON · last pass 30s ago (engine)");
    expect(m.text).toContain("SOL scanner: 🟢 ON · last pass 2m ago (app)");
    expect(m.text).toContain("BNB sniper: 🟢 ON · starting…");
    expect(m.text).toContain("SOL sniper: 🟢 ON · last pass 1h ago (engine)");
  });

  test("enginesMessage shows OFF engines without pretending they run", () => {
    const m = enginesMessage(
      { bnb: false, sol: false },
      {
        bnbScan: stamp(null, null),
        solScan: stamp(null, null),
        bnbSniper: stamp(null, null),
        solSniper: stamp(null, null),
      },
      NOW,
    );
    expect(m.text).toContain("BNB scanner: 🔴 OFF · starting…");
    expect(m.text).toContain("SOL sniper: 🔴 OFF · starting…");
    // Both stop AND start affordances exist (per-chain switches).
    const flat = m.keyboard.flat().map((b) => b.text);
    expect(flat).toContain("▶️ Start BNB");
    expect(flat).toContain("▶️ Start SOL");
  });

  test("parseBotCommand maps /engines", () => {
    expect(parseBotCommand("/engines")).toEqual({ kind: "engines" });
    expect(parseBotCommand("/engines@TAEngine_bot")).toEqual({ kind: "engines" });
  });

  test("main menu wires per-chain START/STOP and the Engines board", () => {
    const m = mainMenu();
    const flat = m.keyboard.flat().map((b) => b.text);
    expect(flat).toContain("🚀 START BNB");
    expect(flat).toContain("⏹ STOP BNB");
    expect(flat).toContain("☀️ START SOL");
    expect(flat).toContain("⏹ STOP SOL");
    expect(flat).toContain("⚙️ Engines");
    const eng = m.keyboard.flat().find((b) => b.callback_data === "cmd:/engines");
    expect(eng).toBeDefined();
    const solStart = m.keyboard.flat().find((b) => b.callback_data === "cmd:/sol_on");
    expect(solStart).toBeDefined();
  });
});
