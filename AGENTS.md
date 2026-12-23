# telegraph-purse

## Verification

```sh
npm run build && node --experimental-vm-modules --import tsx/esm --test test/purse.test.ts
```

## Flow and constraints

src/index.ts -> src/purse.ts -> src/ledger.ts. Explicit ranked calls must not have a pin. Never use paid transport in tests; unknown amounts require reconciliation. See docs/ARCHITECTURE.md.
