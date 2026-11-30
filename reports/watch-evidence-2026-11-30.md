# Price Watch evidence, 2026-11-30 (testnet)

Network: Telegraph devnode, paid in Telegraph test USDC on Ethereum Sepolia
(escrow rail). Wallet `0x51b0228bd9B8BF78CEDB11Cb485BA9F80cCf4655`. No real funds.

## 1. Baseline tick (Hermes cron wrapper, sanitized environment)

`~/.hermes/scripts/telegraph-watch.sh` run with `env -i HOME=$HOME PATH=/usr/bin:/bin`
from `/tmp`, to check that the wrapper finds the repo, `.env` and `node` with the
stripped environment Hermes gives cron scripts.

```text
WATCH BASELINE BTC $59,313.88 (miner Bitstamp Spot Price #32005) · cost $0.01 · receipt 0x77bab0b0758a5148a116b213773b64822b1086f279f80f11edccbdc7311d04c6 · testnet
{"wakeAgent":false}
```

## 2. Low-threshold tick run by Hermes cron, alert sent by Hermes

A one-shot Hermes cron job (`once in 1m`, removed after it ran) ran the same
wrapper with `--threshold 0.001`, so a real small move would trigger the
second-miner check. Prompt: `scripts/hermes/watch-prompt.txt`. Delivery: Telegram.

Script output Hermes injected into the agent's prompt:

```text
WATCH ALERT VERIFIED
[TESTNET] Telegraph Purse watch · BTC · VERIFIED
What changed: BTC price moved +0.06% (alert threshold 0.001%)
Old: $59,313.88 at 2026-11-30 12:41 UTC (miner Bitstamp Spot Price #32005, baseline, unverified)
New: $59,348.74 at 2026-11-30 12:43 UTC
Check: VERIFIED: two Telegraph miners agree within 0.02% (limit 0.5%)
Miner 1: Bitstamp Spot Price (#32005) $59,348.74 · $0.01 · receipt 0x10a5e1c1c6642e43c29438078f21bcd71cb71baa710d9f36821ccf627015348e · epoch 86
Miner 2: Cp Coinbase (#190069) $59,335.50 · $0.01 · receipt 0x34face7b4e96a9a038ec52733b0742559b11ace620e1e43e660762eaf781da7c · epoch 86
Total cost: $0.02 test USDC (2 paid asks) · Ethereum Sepolia testnet
Proof: https://devnode.telegraphprotocol.com/v1/blocks/86/deliveries/0x10a5e1c1c6642e43c29438078f21bcd71cb71baa710d9f36821ccf627015348e
Proof: https://devnode.telegraphprotocol.com/v1/blocks/86/deliveries/0x34face7b4e96a9a038ec52733b0742559b11ace620e1e43e660762eaf781da7c
{"wakeAgent":true}
```

Hermes agent response, delivered to Telegram (gateway log:
`Job 'f58791ea0687': delivered to telegram:<chat> via live adapter ... message_id=19795`
at 12:46:57 UTC):

```text
WATCH ALERT VERIFIED
[TESTNET] Telegraph Purse watch · BTC · VERIFIED
What changed: BTC price moved +0.06% (alert threshold 0.001%)
Old: $59,313.88 at 2026-11-30 12:41 UTC (miner Bitstamp Spot Price #32005, baseline, unverified)
New: $59,348.74 at 2026-11-30 12:43 UTC
Check: VERIFIED: two Telegraph miners agree within 0.02% (limit 0.5%)
Miner 1: Bitstamp Spot Price (#32005) $59,348.74 · $0.01 · receipt 0x10a5e1c1c6642e43c29438078f21bcd71cb71baa710d9f36821ccf627015348e · epoch 86
Miner 2: Cp Coinbase (#190069) $59,335.50 · $0.01 · receipt 0x34face7b4e96a9a038ec52733b0742559b11ace620e1e43e660762eaf781da7c · epoch 86
Total cost: $0.02 test USDC (2 paid asks) · Ethereum Sepolia testnet
Proof: https://devnode.telegraphprotocol.com/v1/blocks/86/deliveries/0x10a5e1c1c6642e43c29438078f21bcd71cb71baa710d9f36821ccf627015348e
Proof: https://devnode.telegraphprotocol.com/v1/blocks/86/deliveries/0x34face7b4e96a9a038ec52733b0742559b11ace620e1e43e660762eaf781da7c

The price of BTC has increased slightly and the value is verified by multiple sources.
```

## 3. Settlement proof

All three receipts are in the epoch 86 block, each with a Merkle proof against
`deliveries_root` `0x824ee8cc805a8234f5e9faa2a0c4c72498743ffbbb5faec219c90dc74deb4620`
(`GET /v1/blocks/86/deliveries/{receipt_hash}`, checked 2026-11-30 ~12:52 UTC):

| Receipt | Role | Engine miner | Block `miner_id` | usdc (μ) |
|---|---|---|---|---|
| `0x77bab0b0…11d04c6` | baseline | 32005 | 2867 | 10000 |
| `0x10a5e1c1…015348e` | primary | 32005 | 2867 | 10000 |
| `0x34face7b…f781da7c` | verifier | 190069 | 4664 | 10000 |

The block names miners by a different id than the engine reply (32005 → 2867,
190069 → 4664); the two miners are distinct under both.

## 4. Spend report (`node scripts/watcher.js --report --days 7`)

```text
# Telegraph Purse spend report [TESTNET: Ethereum Sepolia test USDC]
Ledger: /home/ubuntu/.telegraph-purse/h2-ledger.jsonl
Window: 2026-11-24 through 2026-11-30 UTC (7 days)

| Day | Paid | Failed-paid | Blocked | Spend $ | Watcher $ |
|---|---:|---:|---:|---:|---:|
| 2026-11-24 | 0 | 0 | 0 | 0.00 | 0.00 |
| 2026-11-25 | 0 | 0 | 0 | 0.00 | 0.00 |
| 2026-11-26 | 0 | 0 | 0 | 0.00 | 0.00 |
| 2026-11-27 | 0 | 0 | 0 | 0.00 | 0.00 |
| 2026-11-28 | 0 | 0 | 0 | 0.00 | 0.00 |
| 2026-11-29 | 0 | 0 | 0 | 0.00 | 0.00 |
| 2026-11-30 | 3 | 0 | 0 | 0.03 | 0.03 |
| Totals | 3 | 0 | 0 | 0.03 | 0.03 |

By intent (paid):
- CRYPTO_PRICE_USD: 3 calls, $0.03, avg 633 ms
Watcher: 3 paid asks, $0.03; 1 verify, 0 recovery
Caps: daily $0.50, spent today $0.03; rolling $0.10 per 10 min, spent in window $0.03
```

## 5. Standing job

After the evidence run, the opt-in job was created on this VM:
`hermes cron create "every 2h" "$(cat scripts/hermes/watch-prompt.txt)" --name telegraph-watch --script telegraph-watch.sh --deliver telegram`
(BTC, 1% threshold). Quiet ticks end with `{"wakeAgent": false}`, so Hermes runs
no LLM and sends nothing.

Not shown here: Discord/Telegram `--webhook` delivery from the watcher itself.
It is covered by offline tests; a live webhook run needs the operator's own
`PURSE_DISCORD_WEBHOOK_URL` or `PURSE_TELEGRAM_BOT_TOKEN` + `PURSE_TELEGRAM_CHAT_ID`.
