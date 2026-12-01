#!/usr/bin/env bash
# Opt-in Telegraph Purse price watch for Hermes cron. Testnet only.
# Copy this file to ~/.hermes/scripts/ and create the cron job yourself; this
# repository installs no schedule. See README.md, "Price Watch".
#
# Hermes runs cron scripts with a sanitized environment and an unpredictable
# working directory. The purse reads .env through dotenv from the process cwd,
# so the script must cd into the checkout before node starts.
set -euo pipefail
cd "${TELEGRAPH_PURSE_DIR:-$HOME/telegraph-purse}"
NODE_BIN="${NODE_BIN:-$(command -v node || echo "$HOME/.local/bin/node")}"
# Quiet hours are in --timezone (Africa/Lagos = WAT); alerts raised then are held and sent on the first tick after they end.
exec "$NODE_BIN" scripts/watcher.js --hermes --symbol BTC --threshold 3 --cooldown 6 \
  --quiet-hours 23:00-07:00 --timezone Africa/Lagos "$@"
