# FlashBolt Telegram bot — command reference

The bot (`@…` — the username is stamped by `getMe`; see `/status`) runs the
24/7 console independently of the app being open. This page records what every
menu command displays and what each inline button returns.

Implementation split, so a change lands in the right place:

- `src/lib/telegramBot.ts` — pure builders and parsers: every message text,
  inline keyboard, `BOT_COMMAND_SPECS` (the menu data the parity test reads),
  `parseBotCommand`, `resolveCallbackData`, `HANDLED_COMMAND_KINDS`.
- `src/convex/telegramBot.ts` — the webhook, the `setMyCommands` push and its
  version gate, pairing, purge, and the exhaustive dispatch switch.

## Access and pairing

A chat must be linked before it sees operator data. While unlinked (or blocked)
only these answer:

- `/start` — with auto-pair ON (default) it links the chat and boots the
  console; with it OFF it shows the pairing card.
- `/start <CODE>` — deep-link pairing with the code from the app's Account
  menu → Telegram Bot.
- a bare 6–8 character alphanumeric pairing code;
- `/pair` (the "Pair this chat" button);
- `/help`.

Anything else in an unlinked chat replies with the unlinked card
("🔒 Not paired yet"), never with terminal data.

`/unpair` unlinks the chat and returns the pairing card. Chat identity comes
only from the verified Telegram update, never from message text.

## Command menu

Telegram's native slash menu is pushed with `setMyCommands` from
`BOT_COMMAND_SPECS` (40 entries). `BOT_COMMAND_VERSION` is bumped whenever that
list changes; the every-10-minute self-heal compares the stored version and
re-pushes, so a new command appears without waiting for the weekly refresh.

The menu includes both scan commands:

- `/bnb_scan` — run a live BNB feed scan now
- `/sol_scan` — refresh the SOL feed with one live pass

The `start_payload` kind (deep-link `/start <CODE>`), bare pairing codes and
`/pair` are not menu entries; they are handled but not advertised.

Manual feed work is rate-limited by **four independent slots per chat** — one
window per chain *per board*: a scan slot (`/bnb_scan`, `/sol_scan`) and a routes
slot (`/routes@bnb`, `/routes@sol`), each 30 seconds (`SCAN_COOLDOWN_MS` /
`ROUTE_COOLDOWN_MS`).
Scanning and reading routes are different questions, and the BNB feed and the SOL
engine are different engines, so a scan tap can never grey out the routes board,
a BNB refresh can never close the SOL window, and vice versa.

Plain `/routes` is the **light board**: it reads nothing and spends no slot. It
shows each chain's real last read, its open-opportunity count and its own
remaining budget, and names the refresh that reads it. `/routes@bnb` reads the
BNB feed and lists its live and generated route rows; `/routes@sol` runs one SOL
engine pass and reports its live/generated counts (which is what the SOL engine
returns — rows are never invented for it). Each focused refresh spends only that
chain's slot. Every slot is claimed atomically before any feed work, so a double
tap (or a Telegram retry) cannot fire two passes; a tap inside the window answers
with the real remaining seconds instead of reading. A pass that never ran — feed
unreachable, or `scanPass` yielded to the app, a stopped scanner or an in-flight
lease — releases the slot, so the chat is not charged for work it did not get,
and the section says why. A chain this tap did not read keeps its real last read
and never claims an empty feed. `/engines` and `/status` show the readiness of
both boards per chain ("manual scan ready · routes in 18s") so a cooling-down
button is explained before it is tapped.

## Commands — what they display

### Navigation and state

| Command | Reply |
| --- | --- |
| `/start` | Linked: engages the BNB engine server-side and shows the boot card (mode + chain, START/STOP/menu/help buttons). Unlinked: pairing card or auto-pair. |
| `/menu` | Main menu board with inline buttons for every control (start/stop per chain, dashboard, status, engines, settings, deploy, balances, amounts, withdraw, panic, BNB/SOL boards, Trade, routes, executions, PnL, prices, orders, earn, alerts, sound, help). |
| `/dashboard` | Session window, AI score/rating, route count, average edge, liquidity, volume, gas, fleet metrics. An unreachable feed answers with an explicit warning — numbers are never fabricated. |
| `/status` | BNB/SOL engine state, mode, network/chain, contract address, wallet count, scans today + last scan source, this chat's scan budget per chain and its routes budget per chain (separate slots), opportunities, executions/wins/success rate, lifetime PnL, webhook health, bot username, linked chats, digest/sound/auto-pair prefs. |
| `/engines`, `/engine` | The 24/7 board for all four engines (BNB scan, BNB sniper, SOL scan, SOL sniper) with per-engine freshness stamps, each scanner's manual-scan cooldown and routes cooldown ("manual scan ready · routes in 18s"), and start/stop controls. |
| `/help` | The full command board. Every slash command it names is parsed by `parseBotCommand`; a parity test fails if it advertises something unknown, and the docs-drift gate fails if the board and `TELEGRAM.md` disagree with `BOT_COMMAND_SPECS`. |

### BNB FlashBolt

| Command | Reply |
| --- | --- |
| `/bnb` | BNB dashboard from terminal state: engine, mode, contract, balances, PnL, scan/execution counters, with start/stop, paper/live and "Scan now" buttons. |
| `/bnb_on` | Engages the BNB engine; confirms "BNB scanner ENGAGED" with the main menu. |
| `/bnb_off` | Stops BNB only; the SOL engine keeps its own switch. |
| `/bnb_paper` | Sets the global mode to paper; reports that executions are simulated. |
| `/bnb_live` | Sets the global mode to live; reports that real execution arms only with a deployed contract and a connected wallet. |
| `/bnb_scan` | Runs one live feed scan immediately (subject to its own 30s scan slot), stamps the BNB scan bookkeeping (freshness + opportunity count, the same bump the app's Scan performs) and replies with the routes board — BNB from this read, SOL marked as not read by this tap (`/routes@sol` runs its pass). An unreachable feed returns the explicit warning instead of an empty board and releases the slot. |
| `/routes` | **Light board** — reads nothing: BNB and SOL each show their real last read, open-opportunity count and remaining routes budget, plus which refresh reads them. `/routes@bnb` reads the BNB feed and lists its live and generated rows; `/routes@sol` runs one SOL engine pass and reports its live/generated counts. A focused refresh spends only that chain's 30s routes slot (independent of `/bnb_scan` and of the other chain); a refusal names the real remaining seconds. A section that was not read never claims an empty feed. |
| `/execs` | The recent executions trail. Filters: `/execs@live`, `/execs@sim`; the keyboard cycles all → live → sim. A row counts as LIVE when it carries a `txHash`. |
| `/pnl` | On-chain PnL summary for BNB and SOL plus simulated totals. Same filters as `/execs`. |

### SOL FlashBolt

| Command | Reply |
| --- | --- |
| `/sol` | SOL dashboard: engine, network, mode, buy/sell/target/trailing settings, wallets, PnL, with start/stop and "Scan now" buttons. |
| `/sol_on` | Engages the SOL scan + sniper loops server-side. |
| `/sol_off` | Stops the SOL engines only; BNB keeps running. |
| `/sol_scan` | Runs exactly one real pass through the SOL engine body (never a second, divergent scan path) and reports the pass's live/generated route counts. Same 30s per-chat cooldown as `/bnb_scan`; when the pass does not run the slot is released and the reply names the reason: scanner stopped, app currently driving the scan, no SOL state, a pass already in flight, or the lease just renewed. |

### FlashBolt Trade

| Command | Reply |
| --- | --- |
| `/trade` | Trade overview: balances, active earn plans and accrual, open orders, with navigation buttons. |
| `/balance` | Asset balances (crypto + cash) with live prices. |
| `/withdraw` | Cash balances and recent withdrawals. |
| `/prices` | Live market prices. |
| `/markets` | Top market pairs. |
| `/txs` | Recent transactions. |
| `/orders` | Open limit orders (up to 10). |
| `/earn` | Earn plans with accrual. |
| `/claim` | Claims claimable flexible-earn plans in a bounded batch of 8, all settled in parallel, then sends **one** reply: per-asset totals, each failed plan named with the amount still sitting on it, and how many plans remain for the next tap. "Nothing to claim" and "nothing was changed" are explicit. |

### Control, parameters, safety

| Command | Reply |
| --- | --- |
| `/settings` | Strategy and engine parameters from live state: cadence, profit floor, loan cap, hops, slippage, gas priority, auto-payout, MEV guard, private submit, lender rotation, daily target, DEX whitelist, loan assets, SOL buy/sell/target/trailing/liquidity/RPC/wallet counts. |
| `/amount` | Position sizing: loan cap, profit floor, daily target, executions today, SOL buy/sell/target/trailing. |
| `/deploy` | Deployment and live-readiness status per chain: mode, network, contract, router, signer/relay deployments, connected and imported wallet counts. |
| `/stop` | Stops BOTH engines (BNB and SOL), keeping the current mode. |
| `/panic` | Emergency stop: both engines off and mode forced to paper. |

### Alerts, digests and housekeeping

| Command | Reply |
| --- | --- |
| `/alerts` | The alerts board: fanout, digest, sound, chat mute, chat auto-purge (10 min) and channel purge (15 min), plus the last sweep's honest tally and any abandoned rows. Toggle buttons re-render this same board. |
| `/digest` | Toggles the scheduled dashboard digest and re-renders the alerts board. |
| `/sound` | Toggles notification sound and re-renders the alerts board. |
| `/silence` | Mutes/unmutes this chat and re-renders the alerts board. |
| `/purge` | Deletes the bot's tracked messages in this chat now (channel posts are out of scope) and reports the result. |
| `/unpair` | Unlinks the chat and shows the pairing card. |

## Inline buttons

Every button carries `callback_data` that `resolveCallbackData` maps to a
command the dispatcher answers:

- `cmd:/<command>` — the same reply as typing the command;
- `menu:main` — the main menu;
- `help:main` — the help board;
- `pair:start` — the pairing prompt;
- `set:<toggle>` — writes the pref and re-renders `/alerts`
  (`alerts_on|off`, `digest_on|off`, `sound_on|off`, `mute|unmute`,
  `purge_on|off`, `channel_on|off`).

An unknown payload resolves to the help board, so a click always produces a
reply. The webhook acknowledges the callback spinner before any live-feed work
runs.

## Message lifetime

Chat posts are tracked and deleted once older than 10 minutes; channel posts
after 15 minutes (one session-board cycle). Both are controlled by `/alerts`
toggles (`purge_*` for chats, `channel_*` for the channel). The sweep is a
10-minute cron; a transient delete refusal keeps the row for a retry, and
row-level abandonment is surfaced on the board instead of being hidden.

## Channel post integrity

The channel is a record, so every post states what really happened:

- **Trades are on-chain only.** A trade alert is scheduled only when the
  execution row carries a transaction hash. A paper/simulated fill stays in the
  ledger and in the operator's private chats (watermarked
  `SIM trade — paper fill · simulated (no on-chain tx)`); it never reaches the
  channel as an executed trade.
- **No invented lender.** The `lender …` segment renders only when a borrow
  actually happened. Spot Jupiter swaps and paper snipes borrow nothing, so the
  segment is absent — never a placeholder and never an aggregator named as a
  lender.
- **Mode is visible.** The session board prints the live/paper split beside the
  terminal, execution, win and PnL lines (`live 1 · paper 2`, `live 4 · paper
  10`, `live 8 · paper 3`, `live +0.0400 · paper +0.0021`), computed from the
  real execution rows (live = a row with a real on-chain hash; a `sim-`
  pseudo-hash is a paper marker, the same rule the ledger fold uses). Paper
  fills are recorded as successes, so without the split a simulated fleet reads
  as 100 % wins on live capital.
- **Guard refusals are not executions.** `blocked` and `below_floor` rows never
  signed or broadcast, so they are counted on their own `Guard-blocked today`
  line and excluded from executions, wins and the win rate. Before this they
  landed on the paper side of the split and inflated it.
- **A win rate names its mode.** The fleet line counts live and paper wins
  together, so the board prints the split beside it (`Win rate, split: live 75%
  (3/4) · paper 80% (8/10)`); a mode with no executions reads `— (0/0)` instead
  of 0 % or 100 %. The in-app Signals card shows the combined rate and both
  halves.
- **PnL is per chain.** Each chain's realized PnL is summed in its own native
  unit (BNB on `bsc`, SOL on `solana`, POL on `polygon`, ETH on `ethereum` /
  `arbitrum`) and printed as its own figure; the totals are never added into
  one currency. A chain the board cannot name keeps its amount but carries no unit,
  and a snapshot without per-chain buckets prints no currency at all instead of
  the old mixed sum labelled `BNB`. The persisted field names say the same thing:
  an execution row stores `amountNative` / `gasUsedNative` (its amount and gas in
  its own chain's unit), never a chain-specific name. Rows written before that
  rename still carry the old `amountBnb` / `gasUsedBnb` names as a frozen
  archive, and every reader resolves both through `lib/native-amount.ts`.
- **Net, not gross.** The headline today figure is each chain's LIVE gross minus
  the gas its receipts recorded (`gasUsedNative` — the row's gas in that chain's
  own unit), so a reverted tx counts as the
  gas it burned and a paper fill — whose simulated gas is not money — adds
  nothing. The board prints the gross and gas beside the net (`+0.0320 BNB net of
  gas (bsc · gross +0.0421 · gas −0.0080 · live +0.0400 · paper +0.0021)`), and
  a chain whose only live rows reverted keeps its bucket so the loss is visible.
  Paper credits are shown, never headlined.
- **Lifetime PnL is per chain too.** It comes from the materialized per-user
  `pnlStats` doc: live rows only, net of the real gas burned, bucketed per
  ledger chain in that chain's own unit. Live rows are kept forever (retention
  prunes paper only), so that map covers the whole history and separates
  `bsc`/`ethereum`/`arbitrum`/`polygon` from `solana` — an EVM total no longer
  has to be guessed into a chain. A doc written before the map existed is
  filled by the `daily-retention` sweep (creation order, a few users per run,
  idempotent — one point read per user once it is done) and by the SOL ledger
  purge (which already has every row in memory) — never by an execution write
  and never by a page mount: the hot path does not pay for a full-history scan,
  and the scalar is left as it is rather than incremented twice. Until then the
  doc's Solana / EVM split is printed as `evm (aggregate)`.

  The stored map is ITEMIZED (`byChainDetail`: gross, gas, live count, wins) —
  the only per-chain map there is — so a terminal card can print one chain's
  whole arithmetic instead of an all-chain gross/gas/win-rate under one ticker,
  and net is derived from it (`gross − gas`) rather than kept beside it. A doc
  is done when it carries that map; until then the card prints `—` and the
  sweep fills it within ten minutes. The 24 h window is split per chain from
  the same bounded read, so a chain's last-day line is that chain's own figure.

  The state's `terminalStates.lifetimePnl` is a mirror of the same live,
  net-of-gas total; it is one scalar across chains, so it is never printed as a
  currency. Wherever a lifetime figure is printed it carries the unit it is
  really in: `bsc +1.2000 BNB`, `solana −0.4000 SOL`, and a bucket with no
  single unit reads `evm (aggregate) +2.5000 (no single unit)`; a bare
  cross-chain scalar reads `+3.0000 (all chains, mixed units)`. The bot's
  per-chain cards (`/bnb`, `/sol`) show their own chain's figure, and a chain
  with no live execution prints `—` — never a manufactured `+0.0000`.

## Verification

- `bun test src/convex/__tests__/retention-backfill.test.ts` — the retention
  sweep's own body, over an in-memory Convex-shaped db: both per-chain maps are
  filled from live rows while pruned paper totals stay counted, a doc that has
  the net map but not the itemized one is still backfilled, a filled doc costs
  no fold, the three-fold cap drains a backlog over consecutive sweeps, the
  state scalar is re-mirrored from the map, and live rows are never deleted.
- `bun test src/lib/__tests__/telegram-menu.test.ts` — every emitted callback
  resolves to a handled kind, every `/help` command parses, unknown payloads
  still answer, and the `setMyCommands` menu cannot drift from the dispatcher:
  every entry is a valid, parseable Telegram command, no name repeats, and every
  handled kind except the documented unlisted ones is advertised.
- `bun test src/lib/__tests__/telegram-scan-cooldown.test.ts` — the 30s window,
  the exact boundary, a backwards clock failing closed, the released slot, the
  reply naming the real remaining seconds, the `/routes` own-budget refusal, the
  four independent slots, and the readiness shown on the `/engines` board.
- `bun test src/lib/__tests__/telegram-webhook-health.test.ts` — the webhook
  repair verdict: a missing or moved URL needs registering, and a correct URL
  that Telegram is answering with a delivery error (the 401 that silence a bot
  registered without `secret_token`) is NOT healthy.
- `bun test src/lib/__tests__/telegram-routes-split.test.ts` — the per-chain
  routes board: each section's own freshness and budget, BNB rows vs SOL counts,
  the refused section beside a refreshed one, the "not read by this tap" note,
  every button resolving to a handled command, and `/routes@bnb` / `/routes@sol`
  parsing.
- `bun test src/lib/__tests__/telegram-claim-batch.test.ts` — the bounded batch
  reply: per-asset totals, named partial failures, "nothing was changed", the
  remaining count on a truncated pass, and the 8-plan limit.
- `bun run check:telegram-docs` — the docs-drift gate (also a CI step): the menu
  count claim equals `BOT_COMMAND_SPECS.length`, every menu command is
  documented here, every backticked slash command on this page is answered by
  the parser, and `/help` lists every menu command except the one stated
  exemption.
- `bun run typecheck` — the dispatch switch is exhaustive over `BotCommand`, so a
  new kind without a case fails the build.

These prove the contract and the builders. Live delivery and rendering are
checked separately, against the real Bot API:

```bash
TELEGRAM_BOT_TOKEN=… TELEGRAM_CHAT_ID=… bun run smoke:telegram
```

`scripts/telegram-smoke.ts` reads the bot's real identity (`getMe`), its real
webhook (`getWebhookInfo`), the LIVE command menu (`getMyCommands`, compared
entry-for-entry with `BOT_COMMAND_SPECS` — names, descriptions and order, so a
stale push cannot pass), and the target chat (`getChat`), checks that every
button on the start/help/menu boards resolves to a handled command, then posts
one real probe with the real main-menu keyboard and verifies Telegram's
`message_id`. `--dry-run` runs every read-only check and sends nothing;
`--clean` deletes the probe afterwards. The token and chat id are read from the
environment and never printed. Exit codes: `0` pass, `1` a check failed, `2`
missing configuration.
