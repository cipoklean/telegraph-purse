# Chain Assurance — Live Tick Evidence (2026-12-07)

Closed-loop live execution of `usecases/chain-assurance/config/pack.json` paying `plumbline-chain` (Reg `#6355`, Track 01 active miner) alongside independent miners via Telegraph escrow (epoch 137).

## Tick Summary (`2026-12-07T09:18:10Z`)
- `validator 1 effective balance`: `32000000000` gwei (`32 ETH`)
- `validator 206 (consolidated 0x02, 314 ETH) effective balance`: `314000000000` gwei (`314 ETH`)
- `validator 1731581 (slashed in epoch 469939) effective balance`: `0` gwei (`0 ETH`)
- `validator 100000 (exited, withdrawal done) effective balance`: `0` gwei (`0 ETH`)
- `Ethereum gas price`: `0.30452473` gwei
- Total tick spend: `$0.09` USDC across 9 asks

## Paid Receipts (Epoch 137)

| UTC | Intent | Params | Miner | Cost | Latency | Receipt Hash | Signal Hash |
|---|---|---|---|---:|---:|---|---|
| 2026-12-07T09:18:10 | `VALIDATOR_PERFORMANCE_VERIFY_GENERAL` | `{"validator_index": 1}` | `6057` (PublicNode Ethereum finalize) | $0.01 | 139ms | `0xf268e805e3a831569eb4a8f261ecef79209e2c8d50bf3e4710686b514a7dbd1a` | `0x5829aeed8e08e601fa6512aaf84c56669068e97eedd22b45d6bd755445d160e3` |
| 2026-12-07T09:18:12 | `VALIDATOR_PERFORMANCE_VERIFY_GENERAL` | `{"validator_index": 206}` | `6355` (Plumbline Chain — verified o) | $0.01 | 313ms | `0x48c08bfd5b7a5cc5789de17b4ab28138c34e6deb3cfa87620482e845151673eb` | `0xf48be1404cb20a2d949c8a6a86c2929fb412a681ad9a8d4062a0ebf5b05bb074` |
| 2026-12-07T09:18:13 | `VALIDATOR_PERFORMANCE_VERIFY_GENERAL` | `{"validator_index": 1731581}` | `6057` (PublicNode Ethereum finalize) | $0.01 | 126ms | `0x2c87175cc60c6fa16048a0d4ab8fd5b086bb28eceeb61c45a75878b18f7288ba` | `0x73286a613e80c5777eb692c8898a25025deafb878084bbe6f4ff863d8b64feeb` |
| 2026-12-07T09:18:14 | `VALIDATOR_PERFORMANCE_VERIFY_GENERAL` | `{"validator_index": 100000}` | `6270` (Nightshift Beacon Validator ) | $0.01 | 342ms | `0xa9e192a1776ab6f19028febdafb3109244a622688c7c5c753f7289da2194f5dd` | `0x78294dda00cdcc44f54d4709ee0fd68338bb6a2ae40a5af644c5fc270a1973d3` |
| 2026-12-07T09:18:17 | `GAS_PRICE_GENERAL` | `{"chain": "ethereum"}` | `6250` (Nightshift Gas Price (chain ) | $0.01 | 344ms | `0x6009b298ae3f350ad53adc3fa2f070ac6d6c57b068478203dda7545196e9b72b` | `0xc9c3aa3c28fb80889f71cac089886a2f5776581ce83b49e3f7c507c04a377603` |
