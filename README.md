# Telegraph Purse

**Give your agent a wallet it can't overspend.**

A capped USDC purse that lets a personal agent (Hermes, or any MCP client) buy
live facts from the [Telegraph](https://telegraphprotocol.com) network instead
of guessing. Built for **Telegraph Hackathon Season II — Apps & Agents,
Mission 09: Personal Agent**.

- **Demo videos:** [purse core](https://youtu.be/Z6UsmRKs4eY) · [commercial use cases](https://youtu.be/LJH0vzta7Xs) — terminal recordings with voice-over
- **On-chain proof:** [Evidence table](#evidence-season-ii-testnet) — every row links its Sepolia settlement
- **Bug report filed with Telegraph:** [reports/telegraph-settlement-report.md](reports/telegraph-settlement-report.md)
- **Agent policy:** [skills/telegraph-purse/SKILL.md](skills/telegraph-purse/SKILL.md)
- **Price watch run by Hermes cron (Nov 30):** [reports/watch-evidence-2026-11-30.md](reports/watch-evidence-2026-11-30.md) — two-miner VERIFIED alert delivered by Hermes to Telegram
- **Testnet only:** every purchase uses Telegraph test USDC on Ethereum Sepolia; no real funds.

---

## The Problem & Insight

Telegraph sells live answers (prices, weather, search) for about $0.01 each, paid
per call over x402. That is exactly what a personal agent needs: a fact it
cannot know from training data. But handing an agent a raw wallet means it can
overspend, buy things it already knows, and leave no trail.

The purse sits between the agent and the payment, and adds the three things a
person needs before letting an agent spend:

1. **Caps** — a per-call and a daily limit, checked *after* Telegraph's price
   challenge and *before* anything is signed. A second hard per-payment cap sits
   inside the x402 client; on the escrow rail the purse signs only the exact
   Telegraph template, and the pre-sign guard reads its single Amount line.
2. **Policy** — a Hermes skill that only buys live facts (prices, weather now,
   fresh search) and requires a one-line `why` for every purchase.
3. **Receipts** — every purchase, block and failure lands in a local ledger with
   intent, miner, cost, latency, signal hash, Telegraph receipt hash and
   settlement reference.

---

## Partner objectives

| Objective | How this repo meets it |
|---|---|
| 19 Native Telegraph Integration | MCP server + Hermes skill + `npm run setup` + OpenClaw config; every live fact is bought through Telegraph, never fetched directly |
| 20 Independent Agent Task Verification | The opt-in watcher buys a second opinion from a different miner on every significant move (VERIFIED/DISPUTED/UNVERIFIED), rejects a first answer the second miner does not confirm with no alert, recovers incomplete answers from another miner, and `PURSE_QUARANTINE_MINERS` stops trusting a miner that answered wrongly (asks naming it are refused; auto-routed answers from it are discarded) |
| 21 Continuous Autonomous Intelligence | Hermes cron can run the watcher on a schedule inside the purse caps; quiet hours hold alerts and cooldown suppresses repeats, so Hermes only wakes and messages the user when a notice matters, and `--report` shows spend over time |
| 39/40 Retail & pharmacy network intelligence | [usecases/vendor-assurance](usecases/vendor-assurance/README.md): Statseeker-shaped retail and pharmacy estates, incident triage ranked by business impact, 40/40 measurement on labeled incidents |
| 44 Service assurance & contract intelligence | Same use case: SLA-credit verdicts per incident with corroborated external evidence; continuous vendor certificate/DNS watch with receipts |
| 45/47 Staking performance & validator incident intelligence | [usecases/chain-assurance](usecases/chain-assurance/README.md): validator effective-balance watch — a slashed validator caught and corroborated by two independent beacon readers on the first tick |
| 49 Blockchain infrastructure assurance | Same use case: RPC/provider sweep measures correctness against known answers with per-miner quality stats; the probe round documents hollow and failing providers with receipts |

---

## Commercial use cases (Season II partner objectives)

Two commercial use cases run on the same purse and the same verification
machinery, each with its own Hermes cron job, pack config, evidence folder and
README. Everything is testnet; the purse caps apply to every buy they make.

**[Vendor assurance](usecases/vendor-assurance/README.md)** — retail and pharmacy
network oversight (objectives 44, 39, 40). Incident triage ranked by business
impact with SLA-credit verdicts, plus a continuous watch over vendor
certificates and DNS. First live tick: the canary cert check was VERIFIED by two
independent miners; the purse's rolling cap blocked one buy for free, in
production, exactly as designed. Both miners' receipts sit in epoch 96 with
Merkle proofs verified against the block's deliveries root.

**[Chain assurance](usecases/chain-assurance/README.md)** — institutional
blockchain infrastructure watch (objectives 49, 45, 47). Validator
effective-balance watch plus an RPC/provider sweep scored against known answers.
First live tick: slashed validator 1731581 caught at effective balance 0 and
VERIFIED by two independent beacon-chain readers (PublicNode + ChainSafe
Lodestar), matching public ground truth; the same tick measured three tx-lookup
providers and caught two taking payment without answering.

Their cron jobs (`telegraph-vendor-watch` 05:30/17:30 WAT, `telegraph-chain-watch`
09:30/21:30 WAT) are staggered so they never share a rolling-cap window with the
price watch.

---

## Security hardening (Dec 1 audit)

An independent manual audit of the payment path (offline PoCs, no real payments) drove
these fixes. They are covered by `test/purse.test.ts` and `test/security-audit.test.ts`:

- **Caps count the signed price, never the node's claimed cost.** The node's figure is
  kept as `reported_cost_usd` and any disagreement is flagged on the ledger row.
- **A pending reservation row is written before any signed request leaves.** It counts
  toward the daily and rolling caps until its final row lands, so a process killed
  mid-ask stays counted instead of freeing its budget.
- **The cross-process lock uses the ledger's canonical path and an owner token.** A
  dead holder on the same host is detected by pid; otherwise the lock is broken only
  after its age passes the stale limit. Break and release compare the owner token, so
  one process cannot remove another process's fresh lock.
- **The request and the response-body read are each bounded by `PURSE_TIMEOUT_MS`.**
  A hung body becomes `failed_paid` when a payment was signed.
- **The escrow rail signs only the exact Telegraph template.** Pay To, network,
  amount and resource are cross-checked against the 402 accepts entry. The default
  `PURSE_ESCROW_PAYTO` is the devnode escrow Diamond; explicitly empty disables the
  payTo check.
- **Receipt ids are validated, while names and error bodies are stripped of control
  and format characters.** Watcher and fleet output clean them again, and the
  watcher's stored reference is cleaned when state written before the fix is loaded.
- **Fleet miner scoreboards use prototype-safe objects**, so miner ids such as
  `__proto__` cannot alter shared object prototypes.
- **A corrupt ledger fails closed.** If writing the final ledger row fails after a
  payment was signed, the error is reported as a paid failure and the pending
  reservation continues to count.
- **`.env` is chmod 600 before a key is written**, and an existing key file is
  repaired to the same mode.

Residual limits, honestly: a same-user shell can read the key or delete the ledger,
and deleting the ledger resets the caps. The bundled skill's "run a watch tick" uses
the terminal tool, which is a convenience outside that boundary; drop it and the
terminal toolset for the strong form. A refused escrow signature followed by an x402
fallback is recorded as `refused_escrow_usd` but not counted, which relies on the node
not billing refused escrow signatures. Dead-holder lock detection works per host;
across hosts or containers it falls back to the lock's age.

---

## Spending Rules

The purse fails closed. A judge or user can check each rule in `src/purse.ts`
and `test/purse.test.ts`:

- **Nothing is signed over the cap.** The price comes from the node's 402
  challenge; the cap check runs before the signature.
- **A signed failure is still a spend.** If a payment was signed and no answer
  came back, the row is `failed_paid` and it counts against the caps. Found the
  hard way: the node settled 8 failed weather asks on Nov 1.
- **Allow-list means allow-list.** With `PURSE_ALLOWED_INTENTS` set, a plain
  `query` ask is refused, because the node only reveals the routed intent after
  payment.
- **A rolling cap stops loops.** At most $0.10 in any 10 minutes by default
  (`PURSE_WINDOW_CAP_USD`, `PURSE_WINDOW_MINUTES`), on top of the daily cap. The
  model can't steer it with a task id, and it has no midnight reset, so a retry
  loop is cut off within minutes and can't double up across 00:00 UTC.
- **One ask at a time.** Asks are serialized, so two parallel calls cannot both
  pass the daily cap.
- **A miner that keeps failing is quarantined.** After 2 `failed_paid` from the
  same miner (or the same auto-routed intent) within 60 minutes, the purse skips
  it before even asking for a price, so the daily cap is the last line of
  defence, not the first. Suggested by a reader of the dev.to tutorial.
- **Pinned miners still pay through Telegraph.** `PURSE_PIN_MINERS` routes to a
  known-good miner via `/engine/v1/ask/{miner}`; the app never calls a miner directly.
- **Plain-query asks skip the pin and the quarantine.** A free-form `query` is
  routed by the node, which reveals the intent and miner only after payment —
  so pins and quarantine can only act on canonical `intent` asks (or asks that
  name a miner). Auto-routed failures still record the serving miner, which
  feeds its miner-level quarantine for later asks.
- **Burner wallets only, no schedules installed.** Setup generates a fresh
  wallet; this repo adds no cron job. The price watch is opt-in through
  `hermes cron`, created only by the operator.

---

## Verified on Testnet

| What | Result |
|---|---|
| First Season II paid buy | 2026-11-01 18:13 UTC, BTC $77,848.80, 0.01 USDC, [tx 0xb3d0bd7c…](https://sepolia.etherscan.io/tx/0xb3d0bd7cfa2006bd504a228be96bb31bf59df53066714fed3fa50fcb535917a5) |
| On-chain settlements from the agent wallet | **36 × 0.01 USDC** to Telegraph's payment contract through Nov 14 |
| Intents bought by the agent | `CRYPTO_PRICE_USD`, `WEATHER_CHECK_TEMPERATURE`, `WEB_SEARCH_GENERAL`, `DNS_RECORD_LOOKUP_GENERAL`, `FX_NOW_EUR`, `CONTENT_EXTRACTION_GENERAL`, `CHAT_COMPLETION_GENERAL` |
| Price watch (Nov 30) | Hermes cron ran the watcher: baseline, then a +0.06% move VERIFIED by two miners (#32005, #190069) within 0.02%, alert delivered by Hermes to Telegram; 3 asks, $0.03, all in epoch 86 — [rows](#price-watch-nov-30) |
| Bad answer rejected (Nov 30) | Hermes cron tick: miner #7311 said BTC $70.77 (-99.88%); the second opinion from #9107 said $58,289.00 (-0.74%), so the move was not confirmed. #7311 is now quarantined for CRYPTO_PRICE_USD; 2 paid asks, $0.02, epoch 89 — [rows](#price-watch-nov-30) |
| Escrow rail (default since Nov 18) | Live asks settled in epochs 12, 36 and 37, ~400–1,200 ms, no facilitator — [rows](#escrow-rail-nov-1822) |
| Failure handling | 8 failed-but-settled asks found, recorded as `failed_paid`, credited back to escrow (0.08 USDC) and [reported](reports/telegraph-settlement-report.md). 3 more web searches (miner 302, Nov 18 19:48 UTC) are recorded as `failed_paid` in the ledger but show no Sepolia transfer, so the purse's lifetime total may over-count them by 0.03 USDC |
| Agent | Hermes v0.22 (v0.23.3 for the price watch) on an Oracle Cloud ARM VM, purse as an MCP server |
| Tests | 145 offline tests + typecheck in GitHub Actions; no wallet or network needed |

---

## What it looks like
```text
> what is the BTC price in USD right now?

Hermes: Using telegraph-purse to buy the live BTC price fact.
  Purse · purse_ask

Hermes: BTC is $74,114 USD right now.
Cost $0.01 · miner Cp Coingecko (#190070) · receipt 0x1e6ea5f7e11607d3…8a089f
```
(Hermes session on Nov 9, 2026. The settlement for this exact purchase is the third row under Evidence at 2026-11-09 11:00:53.)

## Tools (MCP, stdio)
| Tool | Paid | What it does |
|---|---|---|
| `purse_ask` | ~$0.01 | Buy one answer: canonical `intent` + `params`, or a plain `query` |
| `purse_quote` | free | Price of an answer from the 402 challenge, without paying |
| `purse_budget` | free | Spend today vs caps, per-intent cost and latency |
| `purse_receipts` | free | Recent purchases with hashes |
| `purse_balance` | free | Wallet test-USDC balance |
| `purse_intents` | free | Intents with live miners, or one intent's params |
| `purse_verify` | free | Look up a purchase's signal on the node |

---

## Architecture

```text
Hermes agent (or any MCP client)
  │  skills/telegraph-purse/SKILL.md   policy: live facts only, a `why` for every buy
  ▼
src/index.ts      MCP server (stdio): purse_ask, purse_quote, purse_budget, ...
  ▼
src/purse.ts      quote → cap check → sign → ask → record     (serialized, fails closed)
  ├─► src/escrow.ts   escrow rail: EIP-191 signature, settled per epoch   (default)
  ├─► @x402/fetch     x402 rail: per-call on-chain settlement             (fallback)
  └─► src/ledger.ts   JSONL receipts → caps read today's spend from here
  ▼
Telegraph node  devnode.telegraphprotocol.com  →  miner  →  answer + receipt hash
  ▼
Ethereum Sepolia  test USDC settlement (tx hash, or epoch + Merkle proof)
```

### Repository Map

| Path | Purpose |
|---|---|
| `src/index.ts` | MCP server: registers the 7 tools |
| `src/purse.ts` | Core: quote, cap checks, payment, ask, verify, balance |
| `src/escrow.ts` | Escrow payment rail (sign per call, settle per epoch) |
| `src/ledger.ts` | Receipt ledger and today's-spend totals |
| `src/config.ts` | `.env` settings and defaults |
| `src/setup.ts` | `npm run setup`: build, burner wallet, test USDC, Hermes skill |
| `src/probe.ts` | `npm run probe`: free smoke test, no spend |
| `skills/telegraph-purse/SKILL.md` | Hermes skill: when to buy, when not to, how to report |
| `scripts/morning_brief.js` | Optional CLI: three live facts in one run |
| `scripts/watcher.js` | Opt-in price watch: one tick, cross-miner verification, offline spend report |
| `scripts/hermes/telegraph-watch.sh` | Hermes cron wrapper for one watch tick; copied by the operator, never installed |
| `scripts/hermes/watch-prompt.txt` | Hermes cron prompt: report alerts exactly, stay silent on quiet ticks |
| `scripts/fleet-watch.js` | Config-driven multi-check watch engine: rotations, corroboration, quiet hours, cooldown, per-miner quality stats, offline reports |
| `scripts/hermes/telegraph-vendor-watch.sh`, `telegraph-chain-watch.sh` | Hermes cron wrappers for the two assurance packs |
| `usecases/vendor-assurance/` | Objectives 39/40/44: estates, incidents, triage engine, evidence |
| `usecases/chain-assurance/` | Objectives 45/47/49: validator watch, RPC sweep, evidence |
| `usecases/demo/terminal-demo.sh` | Supplemental terminal demo: both packs' dry-runs, the Dec 1 live-tick evidence, triage measurement, miner quality report, cron list |
| `test/watcher.test.ts` | Offline watcher tests: parsing, state machine, verification, notifications and report |
| `reports/telegraph-settlement-report.md` | Settled-on-failure and chain-mismatch report for Telegraph |
| `reports/watch-evidence-2026-11-30.md` | Price watch run by Hermes cron: tick output, delivered alert, block proofs, spend report |
| `test/` | Offline tests for caps, ledger, rails, the brief and the watcher |

---

## Quick Start

Requires Node 20+.

### 1. Verify without a wallet (1 minute)

```bash
git clone https://github.com/cipoklean/telegraph-purse.git && cd telegraph-purse
npm ci
npm test        # offline: caps, ledger, rails, brief, watcher
npm run probe   # free: live intents and price quotes from the node, no spend
```

### 2. Make a paid buy with Hermes

```bash
npm run setup   # builds, makes a burner wallet in .env, mints 5 test USDC if it has Sepolia ETH,
                # installs the Hermes skill and prints the MCP entry to paste
```

No Sepolia ETH yet? Send the printed address a little from any Sepolia faucet
and run `npm run setup` again. Then make the one-time escrow deposit —
`npm run deposit -- 2` — without which the first paid ask fails (the node's
x402 fallback offers no longer include Ethereum Sepolia). Paste the printed
`purse:` entry under
`mcp_servers:` in `~/.hermes/config.yaml`, then:

```bash
hermes mcp test purse   # expect 7 tools
```

Ask Hermes *"what's the temperature in Lagos right now?"* and check the new
`paid` row in `~/.telegraph-purse/ledger.jsonl`.

### 3. Morning Brief (optional)

Buys a crypto price, a temperature and one web search in a single run (~$0.03),
with a receipt line per leg.

```bash
npm run build
node scripts/morning_brief.js --dry-run   # show the plan; no wallet, no spend
node scripts/morning_brief.js             # buy the three facts
node scripts/morning_brief.js --help      # --symbol, --location, --query
```

A failed leg prints `FAILED` with the reason, never a made-up answer. Exit code
`0` all answered, `1` a leg failed, `2` bad arguments. Nothing is scheduled by
this repo; if you put it on a timer, set the caps first, since a scheduled run
buys with nobody watching.

### Use it from OpenClaw

OpenClaw can run the same stdio MCP server. This path is provided for
compatibility but was not tested on our VM, because OpenClaw is not installed
there. Use OpenClaw's documented `mcp.servers` block in
`~/.openclaw/openclaw.json`; dotenv honours `DOTENV_CONFIG_PATH`, so no working
directory is needed:

```json5
{
  mcp: {
    servers: {
      purse: {
        command: "node",
        args: ["/absolute/path/to/telegraph-purse/dist/index.js"],
        env: { DOTENV_CONFIG_PATH: "/absolute/path/to/telegraph-purse/.env" },
      },
    },
  },
}
```

Then run `openclaw gateway restart` and `openclaw mcp list`; expect `purse` with
7 tools.

## Price Watch (Hermes cron, opt-in, testnet)

The watcher watches one crypto symbol without turning the agent into a trading
bot. One invocation is one tick:

- buys the live price once through the purse, auto-routed;
- compares it with the saved reference and stays quiet below the threshold;
- on a significant move, buys a second opinion from a different miner and marks
  it VERIFIED, DISPUTED or UNVERIFIED;
- rejects the first answer quietly when the second miner does not confirm the
  move (`WATCH REJECTED`, reference unchanged, no alert);
- recovers one missing or failed first answer from another miner, then stops;
- quiet hours still buy and log every tick, but hold the alert and send it on
  the first tick after they end;
- cooldown sends no second alert within N hours unless the price has moved
  another threshold percent from the last alert.

A quiet tick costs about $0.01, an alert about $0.02, and the hard maximum is 3
asks ($0.03) per tick. Those are purse asks, so they are inside
`PURSE_DAILY_CAP_USD` and `PURSE_WINDOW_CAP_USD` and write the same ledger. For
the caps to see this spend, `PURSE_LEDGER` in `.env` must match the ledger in
your Hermes `purse:` entry.

```bash
npm run build
node scripts/watcher.js --dry-run                 # plan only; no dist import, wallet or request
node scripts/watcher.js --symbol BTC --threshold 3 --cooldown 6 --quiet-hours 23:00-07:00 --timezone Africa/Lagos
node scripts/watcher.js --report --days 7          # free, offline ledger report
node scripts/watcher.js --webhook discord,telegram # notifications need the env vars below
```

Webhook secrets are read only from `.env`/the environment, never from command
line arguments: `PURSE_DISCORD_WEBHOOK_URL`, `PURSE_TELEGRAM_BOT_TOKEN` and
`PURSE_TELEGRAM_CHAT_ID`.

`PURSE_QUARANTINE_MINERS` can name miners that answered wrongly, as
`INTENT=minerId` pairs. Telegraph cannot exclude a miner from an auto-routed
ask, so those asks are refused before signing only when the miner is named; an
auto-routed answer from one is still paid, then discarded as `failed_paid`.

Hermes setup:

```bash
npm run build
cp scripts/hermes/telegraph-watch.sh ~/.hermes/scripts/ && chmod +x ~/.hermes/scripts/telegraph-watch.sh
hermes cron create "0 3,7,11,15,19,23 * * *" "$(cat scripts/hermes/watch-prompt.txt)" \
  --name telegraph-watch --script telegraph-watch.sh --deliver telegram --timezone Africa/Lagos
hermes cron list
```

That schedule is every 4 hours at 03, 07, 11, 15, 19 and 23 WAT, so the
07:00 tick delivers anything held overnight. Pause or remove it with
`hermes cron pause telegraph-watch` or `hermes cron remove telegraph-watch`.
Watch state lives at
`~/.telegraph-purse/watch-state.json` by default. A quiet tick ends with
`{"wakeAgent": false}`, so Hermes skips the LLM and sends nothing. This repo
schedules nothing; the job exists only if you create it.

---

## Settings (`.env`)
| Variable | Default | Meaning |
|---|---|---|
| `TELEGRAPH_EVM_PRIVATE_KEY` | set by `npm run setup` | Burner wallet that pays. Never use a wallet with real funds. |
| `PURSE_MAX_PER_CALL_USD` | `0.05` | Highest price one answer may cost |
| `PURSE_DAILY_CAP_USD` | `0.50` | Most the purse spends per UTC day |
| `PURSE_WINDOW_CAP_USD` | `0.10` | Most the purse spends in any rolling window; `0` turns it off |
| `PURSE_WINDOW_MINUTES` | `10` | Length of that rolling window |
| `PURSE_ALLOWED_INTENTS` | empty (all) | Optional comma list, e.g. `CRYPTO_PRICE_USD,WEATHER_CHECK_TEMPERATURE`. When set, only those intents may be bought, and a plain `query` ask is refused: the node reveals the intent it routes to only after payment, so it cannot be checked against the list first |
| `PURSE_TIMEOUT_MS` | `60000` | Give up on an answer after this long |
| `PURSE_QUARANTINE_FAILS` | `2` | Paid failures from one miner (or auto-routed intent) that trigger a quarantine; `0` turns it off |
| `PURSE_QUARANTINE_MINUTES` | `60` | How far back failures count, and how long a quarantine lasts |
| `PURSE_QUARANTINE_MINERS` | empty | `intent=minerId` pairs for miners that answered wrongly; named asks are refused before signing, auto-routed answers are paid but discarded |
| `PURSE_PIN_MINERS` | `WEATHER_CHECK_TEMPERATURE=20260821` | `intent=minerId` pairs sent to one miner via `/engine/v1/ask/{miner}`, still paid through Telegraph. Empty = auto-route |
| `PURSE_LEDGER` | `~/.telegraph-purse/ledger.jsonl` | Where receipts are written |
| `PURSE_SCHEME` | `escrow` | Payment rail: `escrow` (sign per call, settle per epoch; no facilitator; x402 fallback), `x402` (per-call on-chain), `escrow-only` (never fall back) |
| `PURSE_ESCROW_PAYTO` | devnode escrow Diamond | Comma-separated payTo allow-list for escrow templates; explicitly empty disables the check (not recommended) |
| `TELEGRAPH_NODE_URL` | `https://devnode.telegraphprotocol.com` | Telegraph node |

Hermes can add its own per-session limit on top, in the same `purse:` entry. With
`purse_ask: 1` it counts calls (50 per session), not dollars, so it's an outer
layer, not a replacement for the purse's USD caps:
```yaml
    tool_costs:
      purse_ask: 1
    spend_limit: 50
    cost_unit: cents
```

## Receipts
One JSON line per attempt. `status` is `paid`, `blocked` (a cap or the allow-list stopped it before signing), `failed` (no payment signed) or `failed_paid` (payment signed, no answer). Spend from `paid` and `failed_paid` both count toward the caps. A real row:
```json
{"ts":"2026-11-01T18:13:44Z","status":"paid","intent":"CRYPTO_PRICE_USD","params":{"symbol":"BTC"},
 "why":"User wants the current BTC price in USD, which changes continuously and is beyond training data.",
 "miner_id":"190069","miner_name":"Cp Coinbase","cost_usd":0.01,"duration_ms":263,
 "signal_hash":"0x1884a9daa4f96341e0c6ed8028c3d16f9127a733bf03c990317a5c70000b4e01",
 "receipt_hash":"0xef018ec2c0a04b7932ca32d3bf6e56785fab6c66540ebd68b33b0b344e2fbe8e",
 "tx_hash":"0xb3d0bd7cfa2006bd504a228be96bb31bf59df53066714fed3fa50fcb535917a5","epoch_id":1969}
```
`duration_ms` is the node's reported answer time; the agent-side round trip, including payment, is longer.

On the default `escrow` rail a `paid` row carries `rail: "escrow"`, `settlement: "epoch"` and an `epoch_id`, but no `tx_hash`: nothing touches the chain per call. The purchase is provable after the epoch closes at `GET /v1/blocks/{epoch_id}/deliveries/{receipt_hash}` on the node, which returns the delivery row, a Merkle proof and the block's `deliveries_root`. Escrow needs one up-front deposit (`approve` + `LedgerFacet.depositUSDC(amount)` on the Diamond the node's 402 names as `payTo`); spend is readable at `GET /v1/ledger/account/{wallet}`.

## Evidence (Season II, testnet)
Autonomous purchases by a Hermes agent through Telegraph, paid in test USDC on Ethereum Sepolia from wallet `0x51b0228bd9B8BF78CEDB11Cb485BA9F80cCf4655`.

Every row below is matched to its on-chain settlement: the wallet was funded with 5.00 test USDC on Oct 29 by an inbound transfer from a second test wallet (`0x050DE5D76AF708a7Be3FB421247f16b4CE527a28`), not by minting on this wallet. As of Nov 14 the wallet has sent **36 × 0.01 USDC transfers** to `0x3624EB012B5E998BB57B6bE6C9Cfc9c4bc5eb99b` on Sepolia: the 11 from Nov 1, the 24 from Nov 9 (weather proof, demo beats, the two Morning Brief runs, and search-miner probe tests), and one on Nov 11 that has no ledger row. Through Nov 9 the settled ledger rows (paid + failed_paid) matched the transfer count one-to-one. The wallet holds 0.64 USDC plus 0.08 credited to escrow on the payment contract — the eight `failed_paid` asks below. Later activity — the Dec 1 probe round
(30 paid asks, $0.26, all receipted) and the first corroborated live ticks of
both assurance packs — is documented row by row in
[usecases/vendor-assurance/evidence/](usecases/vendor-assurance/evidence/) and
[usecases/chain-assurance/evidence/](usecases/chain-assurance/evidence/).

| Time (UTC) | Intent | Answer | Cost | Settlement |
|---|---|---|---|---|
| 2026-11-01 18:13:44 | `CRYPTO_PRICE_USD` BTC | $77,848.80 | 0.01 USDC | [0xb3d0bd7c…17a5](https://sepolia.etherscan.io/tx/0xb3d0bd7cfa2006bd504a228be96bb31bf59df53066714fed3fa50fcb535917a5) (block 12042724) |
| 2026-11-01 18:22:47 | `CRYPTO_PRICE_USD` BTC | $77,810 | 0.01 USDC | [0x05af43d7…ebee](https://sepolia.etherscan.io/tx/0x05af43d7be0cd3fd9f6e60dde1eaa7a03afdefc88ba7744854b527290a34ebee) (block 12042769) |
| 2026-11-01 18:42:11 | `CRYPTO_PRICE_USD` BTC | n/a | 0.01 USDC | [0x1b7dcc85…dbc5a](https://sepolia.etherscan.io/tx/0x1b7dcc85d42d7617dd6a0ff0573520b2e67b5898a6bb9a3c4258f187391dbc5a) (block 12042866) |
| 2026-11-01 18:14:42 | `WEATHER_CHECK_TEMPERATURE` Lagos | HTTP 500 (tunnel 1033) | 0.01 USDC `failed_paid` | [0xd0031531…bff1](https://sepolia.etherscan.io/tx/0xd0031531978550abc63c11be7f0f7fdd7aafe33897a2f323b900fe294313bff1) (block 12042728) |
| 2026-11-01 18:15:08 | `WEATHER_CHECK_TEMPERATURE` Lagos | HTTP 500 (tunnel 1033) | 0.01 USDC `failed_paid` | [0x2d960ee6…433d](https://sepolia.etherscan.io/tx/0x2d960ee6d554e160992af2d3e7b71b21f45415f80ac81ff899159257e126433d) (block 12042730) |
| 2026-11-01 18:24:12 | `WEATHER_CHECK_TEMPERATURE` Lagos | HTTP 500 (tunnel 1033) | 0.01 USDC `failed_paid` | [0xa90f409d…0d0ba](https://sepolia.etherscan.io/tx/0xa90f409dff94395de44731547bf4428b3402165926239dd40a34887bec10d0ba) (block 12042776) |
| 2026-11-01 18:24:43 | `WEATHER_CHECK_TEMPERATURE` Lagos | HTTP 500 (tunnel 1033) | 0.01 USDC `failed_paid` | [0x99f7693b…be052](https://sepolia.etherscan.io/tx/0x99f7693bb91f182608c6d773b3208a605ba153a2c35e4df62deb36d01c8be052) (block 12042778) |
| 2026-11-01 18:42:35 | `WEATHER_CHECK_TEMPERATURE` Lagos | HTTP 500 (circuit open) | 0.01 USDC `failed_paid` | [0x2cd33b6d…96703](https://sepolia.etherscan.io/tx/0x2cd33b6dc9f855df77bd1f43f3bfa060a097e6cab26c2bdae4996cbf66d96703) (block 12042868) |
| 2026-11-01 18:43:10 | `WEATHER_CHECK_TEMPERATURE` Lagos | HTTP 500 (tunnel 1033) | 0.01 USDC `failed_paid` | [0x1e707ba7…37f3](https://sepolia.etherscan.io/tx/0x1e707ba7cf56e4430da11cbc858d1efd63877e04c9bde4abdf032afbf08737f3) (block 12042871) |
| 2026-11-01 22:03:18 | `WEATHER_CHECK_TEMPERATURE` Lagos | HTTP 500 (tunnel 1033) | 0.01 USDC `failed_paid` | [0xc453c8c7…dbe25](https://sepolia.etherscan.io/tx/0xc453c8c76c6ccc8c7275855b79212e6e09303251dd20ec7a8d521936239dbe25) (block 12043867) |
| 2026-11-01 22:03:45 | `WEATHER_CHECK_TEMPERATURE` Lagos | HTTP 500 (tunnel 1033) | 0.01 USDC `failed_paid` | [0xdad34aea…f2ff1](https://sepolia.etherscan.io/tx/0xdad34aea6e9677ec7e1aec2f7f1baf00f8f90efd50f32d08696347208e6f2ff1) (block 12043869) |
| 2026-11-09 10:55:31 | `WEATHER_CHECK_TEMPERATURE` Lagos | 31.4 °C (miner 20260821) | 0.01 USDC | [0x2c15cde4…656fa](https://sepolia.etherscan.io/tx/0x2c15cde47bebcdb2740cfa35c2aef496766bc280159495932860f4ce659656fa) |
| 2026-11-09 11:00:53 | `CRYPTO_PRICE_USD` BTC | $74,114 (miner 190070) | 0.01 USDC | [0x0d4a0ce8…7624](https://sepolia.etherscan.io/tx/0x0d4a0ce8df837722dee3833f5adc14fca2aba1366cd7d25495cb4a441eae7624) |
| 2026-11-09 11:01:05 | `WEATHER_CHECK_TEMPERATURE` Lagos | 31.8 °C (miner 20260821) | 0.01 USDC | [0x88a273bd…903dbd](https://sepolia.etherscan.io/tx/0x88a273bd228f8974408bb284b9fc80e627115eae885a20d09fd9fa8bdb903dbd) |
| 2026-11-09 11:01:19 | `WEB_SEARCH_GENERAL` "AI news today" | paid; miner 303 returned no readable answer | 0.01 USDC | [0x66935deb…ec8e](https://sepolia.etherscan.io/tx/0x66935deba494a5ffe2588da3381480e697cfc307748a1f75a473e03624d0ec8e) |
| 2026-11-16 11:59:58 | `DNS_RECORD_LOOKUP_GENERAL` | coverage test: example.com A (miner 1900999043), receipt 0xe9f20d55… | 0.01 USDC | [0x4b9fe61f…bac6](https://sepolia.etherscan.io/tx/0x4b9fe61f8ff5c33eb2a2f1292b35673862135cf8beaf005b129bd3968a23bac6) |
| 2026-11-17 00:26:59 | `CRYPTO_PRICE_USD` | coverage test: BTC | 0.01 USDC | [0x527a5ca3…368b](https://sepolia.etherscan.io/tx/0x527a5ca343c6e87808d644346e0c68bbb37ce9b1376fb5a2d4db01d65be5368b) |
| 2026-11-17 00:27:18 | `FX_NOW_EUR` | coverage test: EUR/USD (miner 20260828), receipt 0x53b60554… | 0.01 USDC | [0xc1ad7aa2…7d3f](https://sepolia.etherscan.io/tx/0xc1ad7aa28cbdd2b1f98069954625f44a21a55390680ac38671b7269d49537d3f) |
| 2026-11-17 00:27:28 | `CONTENT_EXTRACTION_GENERAL` | coverage test: title of example.com (miner 122008), receipt 0x3334158b… | 0.01 USDC | [0xba867b09…1b7e](https://sepolia.etherscan.io/tx/0xba867b0979c77043fd600ecae36bc89d96a2ea2360d3be6b5cbb1dee39081b7e) |
| 2026-11-17 00:27:57 | `CHAT_COMPLETION_GENERAL` | coverage test: two-sentence answer, receipt 0x99d9ae5d… | 0.01 USDC | [0x7f63e6c8…5a31](https://sepolia.etherscan.io/tx/0x7f63e6c8d8bc6bc9cdd4a6b09ec71a75109b2bfb425319ad7a51b6b84f775a31) |

The first 11 rows are the Nov 1 session (3 BTC buys paid, 8 weather asks that settled despite HTTP 500/530, recorded as `failed_paid`). Row 12 is the task-1 weather proof. Rows 13-15 are the final Morning Brief run (task 3): three live facts bought in one run under the daily budget, each with its receipt. Rows 16-20 are coverage tests (Nov 16-17) that confirmed four more intents work end to end. The ledger keeps receipt hashes, not tx hashes, so these settlements are matched by order and time: each transfer landed 6-15 s after its ledger row.

### Escrow rail (Nov 18–22)

The same buys over the default escrow rail: an EIP-191 signature per call,
settled in the epoch's ledger root — there is no per-call tx by design. Proof
lands after the epoch closes at `GET /v1/blocks/{epoch}/deliveries/{receipt_hash}`.

| Time (UTC) | Intent | Miner | Cost | Epoch | Receipt |
|---|---|---|---|---|---|
| 2026-11-18 20:16:06 | `CRYPTO_PRICE_USD` BTC — first escrow buy | 190069 | 0.01 USDC | 12 | 0x0e922894… |
| 2026-11-18 20:18:07 | `WEB_SEARCH_GENERAL` — pinned ChainSight #302 | 302 | 0.01 USDC | 12 | 0xd9bb5272… |
| 2026-11-22 07:31:52 | `CRYPTO_PRICE_USD` BTC | 9107 | 0.01 USDC | 36 | 0x4d029a39… |
| 2026-11-22 10:17:23 | `WEATHER_CHECK_TEMPERATURE` Lagos — **autonomous Hermes buy** | 20260828 | 0.01 USDC | 37 | 0xdd999d71… |
| 2026-11-22 10:23:48 | `CRYPTO_PRICE_USD` BTC — Hermes-driven | 9002 | 0.01 USDC | 37 | 0x01f2f6be… |
| 2026-11-22 10:24:34 | `WEATHER_CHECK_TEMPERATURE` Accra — Hermes-driven | 20260828 | 0.01 USDC | 37 | 0xd2765f43… |

### Price watch (Nov 30)

Run by Hermes cron through `scripts/hermes/telegraph-watch.sh`. The second tick
used `--threshold 0.001` so a real small move would trigger the two-miner check;
Hermes sent the resulting alert to Telegram. All three receipts are in the epoch
86 block with a Merkle proof. Full output, the delivered message and the spend
report: [reports/watch-evidence-2026-11-30.md](reports/watch-evidence-2026-11-30.md).

| Time (UTC) | Tick | Miner | Answer | Cost | Epoch | Receipt |
|---|---|---|---|---|---|---|
| 2026-11-30 12:41:28 | Baseline (wrapper run with a stripped env) | 32005 Bitstamp | BTC $59,313.88 | 0.01 USDC | 86 | 0x77bab0b0… |
| 2026-11-30 12:43:26 | Hermes cron tick, primary: +0.06% move | 32005 Bitstamp | BTC $59,348.74 | 0.01 USDC | 86 | 0x10a5e1c1… |
| 2026-11-30 12:43:37 | Hermes cron tick, second opinion: VERIFIED (0.02% apart) | 190069 Cp Coinbase | BTC $59,335.50 | 0.01 USDC | 86 | 0x34face7b… |

The 20:58 tick is the verification catch for objective 20: an auto-routed miner
answered BTC at $70.77, the second opinion did not confirm the move, and the
reference stayed at $58,724.00. At the time the watcher still sent this as a
DISPUTED alert; since Dec 1 the same case is logged as `WATCH REJECTED` with no
message, and `PURSE_QUARANTINE_MINERS=CRYPTO_PRICE_USD=7311` refuses asks that
name #7311 and discards its auto-routed answers. Both receipts are in the epoch 89 block with a Merkle proof.

| Time (UTC) | Tick | Miner | Answer | Cost | Epoch | Receipt |
|---|---|---|---|---|---|---|
| 2026-11-30 20:58:20 | Hermes cron tick, primary (auto-routed): -99.88% vs $58,724.00 | 7311 Optivis | BTC $70.77 | 0.01 USDC | 89 | 0xae65e4a5… |
| 2026-11-30 20:58:25 | Second opinion, pinned 190069: `no_compatible_miner` (HTTP 503), not charged | 190069 Cp Coinbase | — | 0 | — | — |
| 2026-11-30 20:58:28 | Second opinion: -0.74%, does not confirm; first answer rejected | 9107 CryptoPulse | BTC $58,289.00 | 0.01 USDC | 89 | 0xd5b58e27… |

---

## Network

The live devnode charges in Telegraph test USDC
`0xcc194e1a843B658526D0D5C431f670028582Ae17` on **Ethereum Sepolia**
(`eip155:11155111`), not Base Sepolia as parts of the docs say (verified Nov 1,
re-verified Nov 9). `npm run setup` mints from that contract; the Anjoman faucet
also gives it out.

## Known Issue: settled on failure

On Nov 1 the auto-routed weather miner's tunnel was down (Cloudflare 1033). The
node answered HTTP 500 but still settled 0.01 USDC for each of 8 asks. Per the
[x402 docs](https://anjoman.ai/docs/using/x402-inference) a failed paid request
is credited to escrow: the wallet's `effectiveBalance` on the payment contract
held exactly 0.08 USDC on Nov 14, withdrawable. The purse still counts these as
spend (`failed_paid`), and weather is now pinned to miner 20260821 (Amanat,
Open-Meteo). Full write-up: [reports/telegraph-settlement-report.md](reports/telegraph-settlement-report.md).

---

## Who pays and recurring revenue

Testnet only: there is no real revenue yet. The payer is the person running the
agent — retail holders and traders, small-fund analysts, and ops teams who want
a position watched without staring at charts. Every tick is a paid Telegraph
request, so demand recurs by design: a 4-hourly BTC watch is 6 quiet ticks,
about $0.06/day, and an alert tick costs about $0.02. At today's $0.01 answer
price that is roughly $2/month, all flowing to miners through Telegraph and
capped by the purse. A hosted operator could add a flat subscription or a per-verified-alert
margin on top; that is a proposal, not current revenue.

---

## Who it's for and what it costs

For anyone running a personal agent that should look things up live but must
never spend without limits or leave no trail. Each fact costs about $0.01 in
test USDC; the default daily cap is $0.50, so a heavy day of lookups stays under
fifty cents. Testnet only today: MCP server, Hermes skill, caps and receipts
work end to end on a Hermes v0.22 agent.

## License

[MIT](LICENSE)
