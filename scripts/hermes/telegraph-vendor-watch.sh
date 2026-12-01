#!/usr/bin/env bash
# Opt-in Telegraph Purse vendor-assurance watch for Hermes cron. Testnet only.
# Copy this file to ~/.hermes/scripts/ and create the cron job yourself; this
# repository installs no schedule. See usecases/vendor-assurance/README.md.
set -euo pipefail
cd "${TELEGRAPH_PURSE_DIR:-$HOME/telegraph-purse}"
NODE_BIN="${NODE_BIN:-$(command -v node || echo "$HOME/.local/bin/node")}"
# Quiet hours and cooldown come from the pack config; alerts raised in quiet
# hours are held and sent on the first tick after they end.
exec "$NODE_BIN" scripts/fleet-watch.js --hermes --config usecases/vendor-assurance/config/pack.json "$@"
