# Telegraph Watch

**Watch the on-chain and regulatory facts you care about — every answer bought
live from Telegraph, paid from your own wallet, corroborated by a second miner.**

> You pick what to watch — a wallet, a protocol's TVL, gas, a token's supply, a
> company's SEC filings, a validator — and this runs one bounded, capped tick
> that buys each fact through Telegraph and alerts you only when something
> moves. It runs on the [Telegraph Purse](../../README.md) engine, so every buy
> is inside your per-call, daily and rolling caps, and every alert-worthy change
> is confirmed by an independent second miner before you are woken.

- **Watches:** gas · wallet balance · protocol TVL · token total supply · new SEC filings · validator effective balance
- **Pack config:** [`config/pack.json`](config/pack.json) — edit it to watch your own addresses, tickers, protocols and thresholds
- **Testnet only:** every buy uses Telegraph test USDC on Ethereum Sepolia; no real funds

---

## Why this exists

Telegraph is a market of miners that sell verified facts per call. Most of that
market is supply: many miners, little genuine demand. This is a small,
genuinely useful consumer that puts real demand on the network — run by you,
paid from your wallet, for facts you actually want to be told about.

It ships pre-pointed at the `plumbline-chain` (`6355`) and `plumbline-edgar`
(`6392`) miners for the first opinion, with independent miners for the second
opinion. That default is disclosed, not hidden: you can repoint any check to any
miner by editing the `miners` list in `config/pack.json`. The point is that
**the wallet paying is yours**, so the consumption is really yours.

---

## How it works

```text
you edit config/pack.json           what to watch, thresholds, which miners
  │
  ▼
node scripts/fleet-watch.js --config usecases/telegraph-watch/config/pack.json
  │   one bounded tick, inside the purse caps
  ▼
Telegraph Purse  →  first miner (pinned)      buy the fact (~$0.01 test USDC)
  │                └ on an alert-worthy move: second miner corroborates
  ▼
VERIFIED / DISPUTED / quiet   →  notify (Discord/Telegram) only when it matters
  ▼
~/.telegraph-purse/ledger.jsonl   every buy, block and failure, with receipts
```

---

## What each watch maps to

| Watch id | Intent | Edit this to… |
|---|---|---|
| `gas-ethereum` | `GAS_PRICE_GENERAL` | a different chain, or the alert threshold |
| `wallet-watch` | `WALLET_BALANCE_CHECK_GENERAL` | **your** address/ENS and chain |
| `tvl-protocol` | `TVL_LOOKUP_GENERAL` | the protocol/chain you hold |
| `supply-token` | `TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL` | a token to watch for mints/burns |
| `filings-company` | `REGULATORY_FILING_MONITOR_GENERAL` | **your** ticker/company and period |
| `validator-balance` | `VALIDATOR_PERFORMANCE_VERIFY_GENERAL` | **your** validator index |

---

## Run it in 5 minutes

Requires Node 20+. This is the same path every adopter takes, so your wallet is
genuinely your own.

```bash
# 1. get the engine
git clone https://github.com/cipoklean/telegraph-purse.git && cd telegraph-purse
npm ci && npm run build

# 2. make your own wallet and fund it (one-time)
npm run setup
#   - writes a fresh burner wallet to .env (never shared)
#   - mints 5 test USDC automatically IF the wallet has a little Sepolia ETH
#   - if it has none: send the printed address a little Sepolia ETH from any
#     faucet, then run `npm run setup` again to mint

# 3. deposit into the escrow ledger (one-time)
npm run deposit -- 2
#   - asks FAIL without this: the default escrow rail pays miners from the
#     node's ledger, and the x402 fallback cannot save you because the node's
#     x402 offers are Base Sepolia and Solana only, not Ethereum Sepolia
#   - this approves and deposits 2 test USDC into the ledger diamond and
#     prints the ledger account balance when it is visible

# 4. see the plan — no wallet, no spend
node scripts/fleet-watch.js --config usecases/telegraph-watch/config/pack.json --dry-run

# 5. edit what you watch
#    open usecases/telegraph-watch/config/pack.json and set your address,
#    ticker, protocol, validator index and thresholds

# 6. run one real tick (buys through Telegraph, inside the caps)
node scripts/fleet-watch.js --config usecases/telegraph-watch/config/pack.json

# 7. free offline report of what you spent and how miners did
node scripts/fleet-watch.js --config usecases/telegraph-watch/config/pack.json --report --days 7
```

### Notifications (optional)

Set these in `.env`, then add `--webhook discord,telegram`:

```
PURSE_DISCORD_WEBHOOK_URL=...
PURSE_TELEGRAM_BOT_TOKEN=...
PURSE_TELEGRAM_CHAT_ID=...
```

### Schedule it (optional, opt-in)

Nothing is scheduled for you. To run it on a timer, point your own cron at the
command in step 6 — set the caps in `.env` first, since a scheduled run buys
with nobody watching. `--hermes` prints a final `{"wakeAgent":true|false}` line
for agent cron.

---

## Spend and safety

- **Caps first.** Per-call, daily (`PURSE_DAILY_CAP_USD`) and a rolling
  10-minute window cap bound every tick. A tick buys at most `maxBuysPerTick`
  asks (12 here, ~$0.12 test USDC worst case).
- **A signed failure still counts.** If a payment was signed and no answer came
  back, it is recorded and counted against the caps — the purse never pretends.
- **Second opinion before an alert.** An alert-worthy move is confirmed by an
  independent miner; an unconfirmed move is held, not sent.
- **Testnet only.** Test USDC on Ethereum Sepolia. No real money moves.

See the [Purse README](../../README.md) and `test/` for the full spending rules.
