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

On Dec 1 it was changed to every 4 hours with a 3% threshold, a 6-hour cooldown
and quiet hours 23:00-07:00 WAT, after the 1% threshold proved too noisy
(section 7):
`hermes cron edit <id> --schedule "0 3,7,11,15,19,23 * * *" --timezone Africa/Lagos`
with the wrapper flags `--threshold 3 --cooldown 6 --quiet-hours 23:00-07:00 --timezone Africa/Lagos`.
Ticks land at 03, 07, 11, 15, 19 and 23 WAT; alerts raised at 23:00 or 03:00
are held and sent by the 07:00 tick.

Not shown here: Discord/Telegram `--webhook` delivery from the watcher itself.
It is covered by offline tests; a live webhook run needs the operator's own
`PURSE_DISCORD_WEBHOOK_URL` or `PURSE_TELEGRAM_BOT_TOKEN` + `PURSE_TELEGRAM_CHAT_ID`.

## 6. Verification catch: a wrong first answer (2026-11-30 20:58 UTC)

The standing job's 20:58 tick was auto-routed to miner #7311 (Optivis Crypto
Price), which answered BTC at $70.77: -99.88% against the verified reference of
$58,724.00. The watcher bought a second opinion. Pinned #190069 was refused by
the node before payment (HTTP 503 `no_compatible_miner`, not charged), so it
moved on to #9107 (CryptoPulse Multi-Source Price), which said $58,289.00
(-0.74%). The two answers were 99.88% apart and the second one did not confirm
a move, so the reference was not updated.

Script output as Hermes received it:

```text
WATCH ALERT DISPUTED
[TESTNET] Telegraph Purse watch · BTC · DISPUTED
What changed: BTC price moved -99.88% (alert threshold 1%)
Old: $58,724.00 at 2026-11-30 16:52 UTC (miner PREFLIGHT Infrastructure Signals #20260828, verified)
New: $70.77 at 2026-11-30 20:58 UTC
Check: DISPUTED: the two miners differ by 99.88% (limit 0.5%); reference not updated
Miner 1: Optivis Crypto Price (#7311) $70.77 · $0.01 · receipt 0xae65e4a581c95b9cc0f3e3e55853ac9a7fa9f3ca57c41672d3f25bc78fecfeec · epoch 89
Miner 2: CryptoPulse Multi-Source Price (#9107) $58,289.00 · $0.01 · receipt 0xd5b58e27870d53637db5a851410d5aef03f773d0cc19b1ccef6e9bb466bb4f32 · epoch 89
Second miner sees -0.74% vs the old value, which does not confirm the move: the first answer may be wrong.
Total cost: $0.02 test USDC (2 paid asks) · Ethereum Sepolia testnet
Proof: https://devnode.telegraphprotocol.com/v1/blocks/89/deliveries/0xae65e4a581c95b9cc0f3e3e55853ac9a7fa9f3ca57c41672d3f25bc78fecfeec
Proof: https://devnode.telegraphprotocol.com/v1/blocks/89/deliveries/0xd5b58e27870d53637db5a851410d5aef03f773d0cc19b1ccef6e9bb466bb4f32
```

Hermes forwarded it to Telegram with one added sentence:

> A massive price drop was reported by one miner but contradicted by another, indicating the data is likely incorrect.

At the time, a disputed move still produced a message. Since Dec 1, a first
answer that the second miner does not confirm (the second miner sees less than
the threshold) is logged as `WATCH REJECTED` and nothing is sent; a DISPUTED
alert now needs both miners to see a move of at least the threshold. #7311 is
quarantined for `CRYPTO_PRICE_USD` with `PURSE_QUARANTINE_MINERS=CRYPTO_PRICE_USD=7311`:
the purse refuses any ask that names #7311 for that intent before signing. Telegraph
cannot exclude a miner from an auto-routed ask, so if auto-routing lands on #7311 again,
the purse records the paid row as `failed_paid`, throws its answer away, and the watcher
recovers the price from another miner.

Both receipts are in the epoch 89 block with a Merkle proof against
`deliveries_root` `0x1db45c56976717cbe897894d34858d8022f313d09ae98bdc189d87706906dd3e`
(`GET /v1/blocks/89/deliveries/{receipt_hash}`, checked 2026-12-01 ~01:40 UTC):

| Receipt | Role | Engine miner | Block `miner_id` | usdc (μ) |
|---|---|---|---|---|
| `0xae65e4a581c95b9cc0f3e3e55853ac9a7fa9f3ca57c41672d3f25bc78fecfeec` | primary, rejected | 7311 | 5361 | 10000 |
| `0xd5b58e27870d53637db5a851410d5aef03f773d0cc19b1ccef6e9bb466bb4f32` | second opinion | 9107 | 193 | 10000 |

## 7. Standing job log, 2026-11-30 14:51 to 2026-12-01 01:03 UTC

Six ticks every 2 hours at a 1% threshold. The three quiet ticks returned
`wakeAgent=false` and sent nothing; three ticks bought a second opinion and Hermes
sent each one to Telegram. With the evidence alert in section 2, that makes the
four Telegram messages sent between Nov 30 12:46 and Dec 1 01:08 UTC.

| Tick (UTC) | Result | Primary miner, receipt | Second opinion, receipt | Cost | Telegram |
|---|---|---|---|---|---|
| 11-30 14:51 | quiet (under 1%) | 20260828 `0x95a4f085…` (epoch 87) | — | $0.01 | none |
| 11-30 16:52 | VERIFIED -1.05%, $59,348.74 → $58,724.00 | 20260828 `0x4438d21e…` (88) | 190069 $58,780.32 `0xead57c3e…` (88) | $0.02 | sent |
| 11-30 18:57 | quiet (under 1%) | 20260828 `0xdd5dfe17…` (89) | — | $0.01 | none |
| 11-30 20:58 | DISPUTED: wrong first answer (section 6) | 7311 $70.77 `0xae65e4a5…` (89) | 9107 $58,289.00 `0xd5b58e27…` (89) | $0.02 | sent |
| 11-30 23:02 | quiet (under 1%) | 20260828 `0x63e27b2d…` (90) | — | $0.01 | none |
| 12-01 01:03 | VERIFIED +1.01%, $58,724.00 → $59,318.22 | 32005 `0x80cee852…` (91) | 190069 $59,328.83 `0x4e9af387…` (91) | $0.02 | sent, 02:08 WAT |

Under the Dec 1 settings none of these would have sent a message: both real moves
were under 3%, the 20:58 case is now `WATCH REJECTED`, and the 01:03 tick fell
inside quiet hours.
