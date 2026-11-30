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
exec "$NODE_BIN" scripts/watcher.js --hermes --symbol BTC --threshold 1 "$@"
