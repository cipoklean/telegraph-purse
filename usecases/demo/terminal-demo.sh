#!/usr/bin/env bash
# Supplemental demo: vendor-assurance & chain-assurance use cases. No spend —
# everything shown is dry-run, recorded evidence, or offline reports.
cd ~/telegraph-purse
speed() { while IFS= read -r l; do printf '%s\n' "$l"; sleep "${1:-0.7}"; done; }

clear
cat <<'TXT' | speed 1.4
Telegraph Purse — Season II supplemental demo
Two commercial use cases on one purse: vendor assurance and chain assurance.
Everything you will see is testnet evidence with receipts, or offline reports.
TXT
sleep 1

printf '\n$ node scripts/fleet-watch.js --config usecases/vendor-assurance/config/pack.json --dry-run\n'; sleep 0.8
node scripts/fleet-watch.js --config usecases/vendor-assurance/config/pack.json --dry-run 2>&1 | head -12
sleep 2.5

printf '\n$ node scripts/fleet-watch.js --config usecases/chain-assurance/config/pack.json --dry-run\n'; sleep 0.8
node scripts/fleet-watch.js --config usecases/chain-assurance/config/pack.json --dry-run 2>&1 | head -13
sleep 2.5

clear
cat <<'TXT' | speed 1.2
First live tick, vendor assurance (2026-12-01 20:11 UTC):
the canary — expired.badssl.com must always read invalid — triggered and the
second independent miner confirmed. VERIFIED, receipts in epoch 96.
TXT
sed -n '/## Vendor assurance tick/,/rolling cap fired/p' usecases/vendor-assurance/evidence/live-ticks-2026-12-01.md | head -16
sleep 3

clear
cat <<'TXT' | speed 1.2
First live tick, chain assurance (2026-12-01 20:21 UTC):
slashed validator 1731581 reads effective balance 0 — VERIFIED by two
independent beacon-chain readers, matching public ground truth.
TXT
sed -n '/## Chain assurance tick/,/workload finding/p' usecases/chain-assurance/evidence/live-ticks-2026-12-01.md | head -17
sleep 3

clear
cat <<'TXT' | speed 1.2
The same tick measured the tx-lookup provider market against a known answer:
TXT
sed -n '/First sweep measurement/,/state file every tick/p' usecases/chain-assurance/evidence/live-ticks-2026-12-01.md | head -11
sleep 3

clear
printf '$ node usecases/vendor-assurance/triage.js --measure\n'; sleep 0.8
node usecases/vendor-assurance/triage.js --measure 2>&1 | tail -15
sleep 2.5

clear
printf '$ node scripts/fleet-watch.js --config usecases/chain-assurance/config/pack.json --report --days 1\n'; sleep 0.8
node scripts/fleet-watch.js --config usecases/chain-assurance/config/pack.json --report --days 1 2>&1 | head -30
sleep 3

clear
cat <<'TXT' | speed 1.2
Continuous operation: three staggered Hermes cron jobs, all inside the purse caps.
TXT
printf '$ hermes cron list\n'; sleep 0.6
hermes cron list 2>&1 | grep -E 'Name:|Schedule:|Next run:' | grep -A2 -B1 'telegraph' | grep -E 'Name|Schedule|Next' | head -12
cat <<'TXT' | speed 1.2

The probe round behind every pinning decision — 30 paid asks, $0.26, documented:
usecases/chain-assurance/evidence/probe-round-2026-12-01.md
Testnet only. Every receipt verifiable in epoch settlements on Ethereum Sepolia.
TXT
sleep 2
