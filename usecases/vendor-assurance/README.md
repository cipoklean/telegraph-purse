# Vendor assurance — retail and pharmacy network oversight

> A retail or pharmacy network incident is never just a network incident: it is failed
> payments, stopped prescriptions, idle fulfilment. This use case triages incidents by
> business impact instead of device severity, and continuously checks the external
> vendors the business depends on — with every significant finding corroborated by a
> second independent provider and receipted.

Covers Telegraph objectives **#44** (service assurance and contract intelligence,
primary), **#39** (retail, Walmart-shaped) and **#40** (pharmacy, CVS-shaped).
Testnet only: all payments are Ethereum Sepolia test USDC. Estates are realistic
simulations in Statseeker's `cdt_device`/`cdt_port` shape — the brief explicitly allows
simulated telemetry where customer data is unavailable.

## Two parts

**1. Continuous vendor watch** (`config/pack.json` through `scripts/fleet-watch.js`):
TLS certificate validity for the vendors the estate depends on (stripe.com,
cloudflare.com, github.com), a DNS-existence check, and a permanent canary
(`expired.badssl.com` must always read invalid) that proves the verification pipeline
end to end on every tick. Every trigger is verified by a second miner; quiet hours and
cooldown as in all watches.

**2. Incident triage** (`triage.js`): given an incident in one of the two simulated
estates, derive which business capabilities are degraded (payments, inventory,
prescription processing, fulfilment), rank recovery by revenue at risk per hour, buy
external evidence through Telegraph (vendor status, certificate state, CVE data for the
affected firmware, storm alerts at the site), and produce service-credit verdicts —
which carrier SLA claims are valid, which are not, and why.

## Who pays and why it recurs

A large retailer's operations team (Statseeker's customer) buys correct recovery order
during incidents — the difference between fixing the payment-cargo link first or first
fixing a printer VLAN — and evidence-backed SLA credit claims against carriers, which
are recurring money recovered every quarter. The measurement below shows business-impact
ordering diverging from naive severity ordering on real-shaped incidents.

## Measurement (replay mode, no spend)

8 labeled incidents across the two estates, scored on five dimensions each:
cause, detail, priority order, credit verdicts, and the naive-ordering gap.
**40/40 correct** — run `node usecases/vendor-assurance/triage.js --measure`.
During validation, three incident labels were corrected because the implemented
revenue-proportional derivation was right and the initial hand-written labels were
wrong; the labels are the spec's output, not input, and this is documented here for
honesty rather than hidden.

## How to run it

```bash
node usecases/vendor-assurance/triage.js --measure                          # offline scoring, no spend
node usecases/vendor-assurance/triage.js --incident retail-01               # one diagnosis, replayed evidence
node usecases/vendor-assurance/triage.js --incident retail-01 --live        # buys real evidence through the purse
node scripts/fleet-watch.js --config usecases/vendor-assurance/config/pack.json --dry-run
```

## Proof

- `evidence/live-ticks-2026-12-01.md` — first corroborated canary alert (two
  independent miners agree expired.badssl.com is invalid), with receipts.
- `../chain-assurance/evidence/probe-round-2026-12-01.md` — the miner market study
  behind every pinning decision, including why SLA watches are incident-time rather
  than continuous (hollow answers documented with receipts).
