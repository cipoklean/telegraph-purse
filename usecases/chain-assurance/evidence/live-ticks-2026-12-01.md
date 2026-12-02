# First live fleet ticks — 2026-12-01 (testnet)

Both packs ran their first real ticks this evening. Every buy went through the purse
(caps enforced — see the DNS row below), every row has a receipt in
`~/.telegraph-purse/h2-ledger.jsonl`. All of today's rows are in epoch 96 (window 18:08–21:08 UTC, 598 deliveries).
**Verified after close:** all four VERIFIED-alert receipts — both vendor canary rows
(`0xff942337b8f4…`, `0x67572af48d0b…`) and both slashed-validator rows (`0x3b82042fec56…`,
`0x8f1b065869b7…`) — have Merkle proofs in the epoch 96 block (`GET /v1/blocks/96/deliveries/{receipt_hash}`,
checked 2026-12-01 ~21:45 UTC).

## Vendor assurance tick — 20:11 UTC, $0.05 in 5 paid asks

**Alert, VERIFIED: the canary cert check.** `expired.badssl.com` must always read
invalid; it did, and the second miner agreed:

| role | miner | answer | receipt |
|---|---|---|---|
| primary | 7312077 CertCheck | `certificate_valid: false` | `0xff942337b8f4a84648…` |
| verifier | 7332 NetWire SSL Verification | `certificate_valid: false` | `0x67572af48d0b4f5b49…` |

Quiet controls: stripe.com, cloudflare.com and github.com certificates all valid
(receipts `0x66a2aae01899…`, `0xb322fc5f267f…`, `0x65bd23aa8dfc…`).

**The purse's rolling cap fired in production**: the tick's sixth buy (DNS check) was
blocked — `$0.0000 left of $0.1 per 10 min` — because probe rounds had filled the window
minutes earlier. The block happened before payment, cost nothing, and is recorded in the
ledger as `blocked`. This is the budget enforcement working as designed, not a failure.

## Chain assurance tick — 20:21 UTC, 9 asks (6 paid + 3 paid failures)

**Alert, VERIFIED: slashed validator 1731581 reads zero.** Ground truth (public beacon
API): slashed in epoch 469939, now `withdrawal_done`, effective balance 0.

| role | miner | answer | receipt |
|---|---|---|---|
| primary | 1900999023 PublicNode | `effective_balance: 0` | `0x3b82042fec56…` |
| verifier | 1900999022 ChainSafe Lodestar | `effective_balance: 0` | `0x8f1b065869b7…` |

Two fully independent beacon-chain readers agree, the alert is marked VERIFIED, and the
reading matches ground truth. This is the core institutional assurance case: a custodian
watching a validator fleet is told — with reproducible, receipted evidence — when a
validator stops being effective.

**Validator 100000 (exited) triggered but stayed UNVERIFIED**: PublicNode again read 0
correctly, but the verifying Lodestar call hit its upstream rate limit (HTTP 429 — the
two checks query the same miner seconds apart) after taking $0.01. Documented as a
workload finding; the pack now orders a different first verifier for this check.

**First sweep measurement — the provider market measured, not assumed:**

| miner | result for the first-ever Ethereum transaction (known answer: block 46147) |
|---|---|
| 7307 ChainWire | `block_number: 46147` — correct, consensus |
| 9010 | took $0.01, HTTP 500 — no answer |
| 9001 | took $0.01, HTTP 500 — no answer |

One of three measured providers could answer a basic historical lookup. Per-miner
failure statistics accumulate in the state file every tick and feed `--report`.

## What today's evidence cost

| item | spend |
|---|---|
| miner selection probes (30 asks) | $0.26 |
| vendor tick | $0.05 |
| chain tick (incl. 3 paid failures) | $0.09 |
| **total** | **$0.40 test USDC** |

The 3 paid failures ($0.03) are themselves a measured result: 7.5% of today's spend
bought nothing, and exactly which miners caused it is now on record.

## Cron-fired chain tick — 21:30 WAT (20:30 UTC), the caps in production

The first cron-fired chain tick landed 8 minutes after the manual evidence tick,
so the rolling $0.10/10-minute window still held that tick's $0.09. Result, all
recorded in the ledger: the first buy (validator 1, Lodestar — correct 32 ETH,
rotation advanced as designed) succeeded; the remaining six buys were **blocked
before payment** (`$0.0000 left of $0.1 per 10 min`), cost nothing, and the
script gate correctly returned `wakeAgent=false` — Hermes never woke the model
and nothing was sent. This is the budget enforcement doing exactly its job under
real unattended operation.
