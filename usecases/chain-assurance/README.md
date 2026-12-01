# Chain assurance — institutional blockchain infrastructure watch

> Institutional applications depend on blockchain infrastructure they cannot see inside.
> This use case continuously measures the infrastructure — validator balances, gas,
> historical data correctness — through independent Telegraph miners, cross-checks every
> important finding with a second provider, and keeps receipts for every measurement.

Covers Telegraph objectives **#49** (infrastructure assurance, primary), **#45** and
**#47** (staking performance and validator incident intelligence, partially — see
honest limits below). Testnet only: all payments are Ethereum Sepolia test USDC.

## What it does

A config-driven watch (`config/pack.json`) runs on a schedule through Hermes cron:

| check | what it measures | miners (pinned, probe-tested) |
|---|---|---|
| validator 1 effective balance | control — a known-active validator should always read 32 ETH | PublicNode, VerifyWire, Valbeacon |
| validator 1731581 effective balance | a validator slashed in epoch 469939 — must read 0 | same |
| validator 100000 effective balance | an exited validator (withdrawal done) — must read 0 | same |
| Ethereum gas price | threshold alert at ±25% | Nightshift, rotation |
| sweep: first Ethereum transaction | measures the tx-lookup provider market against the known answer (block 46147), 3 miners per tick in rotation | ChainWire + rotation |

Every trigger is verified by a second independent miner before anything is sent
(VERIFIED / DISPUTED / UNVERIFIED), quiet hours hold overnight alerts, a 6-hour
cooldown stops repeats, and the purse's spending caps apply to every buy.

## Who pays and why it recurs

Node operators, custodians and staking providers (P2P.org's customers) need independent
evidence about the infrastructure they use or run: is a validator still effective, is
the data pipeline correct, which providers are accurate. The sweep produces a ranked,
receipt-backed provider-quality report — measurable results across multiple RPC
providers and workloads — that only has value because it is continuous.

## Honest limits

- The `VALIDATOR_PERFORMANCE_VERIFY` intent exposes effective balance only, so missed
  attestations cannot be watched directly; the watch detects their financial
  consequence (balance penalties) and the terminal cases (slashing, exit).
- No tested miner can serve balance-at-block through `ONCHAIN_METRIC_VERIFY`
  (6 tested, 0 working) — documented with receipts in the probe evidence. The sweep
  therefore measures historical transaction lookup, the workload with proven supply.

## How to run it

```bash
node scripts/fleet-watch.js --config usecases/chain-assurance/config/pack.json --dry-run   # plan, no spend
node scripts/fleet-watch.js --config usecases/chain-assurance/config/pack.json             # one tick, real test USDC
node scripts/fleet-watch.js --config usecases/chain-assurance/config/pack.json --report    # offline quality + spend report
```

## Proof

- `evidence/probe-round-2026-12-01.md` — 30 probe asks with receipts: which miners answer
  correctly against independent ground truth (including two miners disagreeing about a
  slashed validator, decided by the public beacon API), paid failures, hollow answers.
- `evidence/live-ticks-2026-12-01.md` — the first live corroborated alerts.
- Per-miner quality statistics accumulate in the state file and appear in `--report`.
