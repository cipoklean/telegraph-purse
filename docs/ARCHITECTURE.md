# Request path

```
MCP/CLI -> src/index.ts -> src/purse.ts ask()
  -> policy checks (why, allow-list, quarantine, routing contract)
  -> x402/escrow payment wrapper -> Telegraph node /engine/v1/ask
  -> receipt: signed price ?? strict valid receipt amount ?? reconciliation_required
  -> src/ledger.ts append-only rows (pending -> final, caps accounting)
```

Failure modes and where tests live:

- explicit telegraph_ranked + any pin -> PolicyError before transport; routing tests in test/purse.test.ts
- unknown/malformed amount (missing, negative, fractional, unsafe integer, non-numeric) -> reconciliation_required row + failure, never a false $0; malformed-price tests
- genuine zero amount is recorded as $0.00; zero-price test
- signed payment without an answer -> failed_paid, counted against caps; settlement-failure tests
- receipt keeps requested_miner, routing, actual miner_id, distinct signal_hash/receipt_hash; receipt tests
- tests never touch the paid network transport — setPaidTransport with scripted offline endpoints
