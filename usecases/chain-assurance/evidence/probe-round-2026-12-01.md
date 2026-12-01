# Miner selection probe — 2026-12-01 (testnet, 30 paid asks, $0.26)

Before building the assurance watches we probed candidate miners for every workload and
checked their answers against independent ground truth. Every ask went through the purse
(caps apply), every row has a receipt in the purse ledger (`h2-ledger.jsonl`), all settled
in epoch 96 on Ethereum Sepolia. Probe spending was paced to stay inside the rolling
$0.10/10-minute budget cap.

This file is itself a piece of assurance evidence: it measures what the current miner
market actually delivers per workload.

## What works well (miners pinned in the packs)

| workload | miner | evidence |
|---|---|---|
| TLS certificate validity | 7312077 CertCheck, 7332 NetWire | both correctly return `certificate_valid:false` for `expired.badssl.com` and `true` for `github.com` |
| validator effective balance | 1900999023 PublicNode | validator 1 → 32000000000 gwei (exactly correct); slashed validator 1731581 → 0 (exactly correct, see below) |
| validator effective balance | 7377 VerifyWire, 190168 Valbeacon | validator 1 → 32000000000 (correct). But see discrepancies below |
| gas price | 914014 Nightshift | `gas_price_gwei` present with a live timestamp |
| historical tx lookup | 7307 ChainWire | first Ethereum transaction ever → block 46147 — the correct known answer |
| DNS records | 142001 DNS Google A | `has_record:true` for stripe.com |
| CVE lookup | 36001 NVD CVE Lookup | CVE-2023-20198 → CVSS 10.0, correct references |
| storm alerts | 78306 SkyWire | structured risk score, gusts, precipitation with a live window |

## Documented market-quality findings

### 1. Validator 1731581 — two miners, opposite answers, ground truth decides

Ground truth from the public beacon API (`ethereum-beacon-api.publicnode.com`,
`eth/v1/beacon/states/head/validators/1731581`): status `withdrawal_done`,
`slashed: true`, effective balance **0**. This validator really exists, was really
slashed, and has withdrawn.

| miner | answer for validator 1731581 | verdict |
|---|---|---|
| 1900999023 PublicNode | `effective_balance: 0` | **correct** |
| 190168 Valbeacon | `effective_balance: 32000000000` | **wrong** — reports a slashed, fully withdrawn validator as a perfect 32 ETH validator |
| 7377 VerifyWire | error `"validator_index must be an integer from 0 to 1000000000"` | **wrong** — refuses a valid in-range index that other miners serve; same error for 1731563 |

Validator 100000 (ground truth: `withdrawal_done`, slashed: **false** — a normal exited
validator): PublicNode correctly returns `effective_balance: 0`. VerifyWire took $0.01
and failed with HTTP 422 ("request is predicted to fail").

### 2. SLA compliance miners return hollow answers

4 of 5 SLA miners answer with the right shape but no content:

| miner | answer for stripe.com 30d |
|---|---|
| 103007 (statuspage) | `service:null, uptime_pct:null, sla_target_pct:null, compliant:true` |
| 7606 ShipWire | echoes the service, `uptime_pct:null, compliant:null` |
| 103004 Cloudflare statuspage | all nulls |
| 774921 VeriReceipt | all nulls |
| 23112026 DownProof | real numbers (`uptime_pct:0, sla_target_pct:99.9, compliant:false`) but only an instant single-point check — and it reports stripe.com at 0% uptime, almost certainly a false positive (measurement method unclear) |

Consequence for the product: SLA-credit verdicts cannot yet be continuous-watch items.
The vendor-assurance pack watches certificates and DNS (proven supply); SLA evidence is
bought per-incident inside triage instead, and this market gap is documented as a finding.

### 3. No tested miner serves balance-at-block (ONCHAIN_METRIC_VERIFY)

Six miners tested for vitalik.eth balance at block 21000000, zero working:

- 91002 (1rpc), 93102 (PublicNode), 93101 (dRPC), 93103 (Flashbots): HTTP 503
  `no_compatible_miner` — the node cannot even build a request for them when pinned
  (free, no spend).
- 7375 VerifyWire-Ocm, 190149 Ocm-Drpc: answer with `balance_gwei:null` — hollow.

The chain pack therefore sweeps historical transaction lookup (proven workload) instead
of balance-at-block. This is a measurable supply gap: 46 miners are registered for the
intent, but the six reachable ones tested cannot deliver the core measurement.

### 4. Paid failures (money taken, no answer)

| miner | what happened |
|---|---|
| 46001 Blockscout ETH | $0.01 paid, then HTTP 500 — upstream rejects the node's own filter parameter (`Invalid value /filter`) |
| 4383 PatchSignal | $0.01 paid, then HTTP 500 — upstream host unreachable |
| 7377 VerifyWire (val 100000) | $0.01 paid, HTTP 422 "request is predicted to fail" |

These are exactly what a purse/assurance product exists to catch: each is recorded in
the ledger as `failed_paid` with cost, feeds the per-miner quality stats, and counts in
the spend report's "wasted spend" line.

## Cost of this probe round

30 asks, $0.26 test USDC total (23 answered, 3 paid failures, 4 free pre-flight
rejections). All receipts in the purse ledger, epoch 96, verifiable against the epoch's
settlement transaction on Ethereum Sepolia.
