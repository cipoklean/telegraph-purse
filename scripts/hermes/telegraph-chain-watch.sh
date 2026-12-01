#!/usr/bin/env bash
# Opt-in Telegraph Purse chain-assurance watch for Hermes cron. Testnet only.
# Copy this file to ~/.hermes/scripts/ and create the cron job yourself; this
# repository installs no schedule. See usecases/chain-assurance/README.md.
set -euo pipefail
cd "${TELEGRAPH_PURSE_DIR:-$HOME/telegraph-purse}"
NODE_BIN="${NODE_BIN:-$(command -v node || echo "$HOME/.local/bin/node")}"
exec "$NODE_BIN" scripts/fleet-watch.js --hermes --config usecases/chain-assurance/config/pack.json "$@"
