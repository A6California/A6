#!/usr/bin/env bash
# Idempotent local runtime for agents: init vault if needed, serve :7340, wait for /health.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${A6_HOST:-127.0.0.1}"
PORT="${A6_PORT:-7340}"
VAULT="${A6_VAULT:-$HOME/Documents/A6}"
LOG="${A6_SERVE_LOG:-/tmp/a6-serve.log}"
HEALTH="http://${HOST}:${PORT}/health"

cd "$ROOT"

if curl -sf "$HEALTH" >/dev/null; then
  echo "A6 already up at $HEALTH"
  exit 0
fi

node bin/a6.js init "$VAULT"

nohup env A6_HOST="$HOST" A6_PORT="$PORT" A6_VAULT="$VAULT" A6_NO_BROWSER=1 \
  node bin/a6.js serve --vault "$VAULT" >"$LOG" 2>&1 &
echo $! > /tmp/a6-serve.pid

for _ in $(seq 1 40); do
  if curl -sf "$HEALTH" >/dev/null; then
    echo "A6 listening at $HEALTH"
    echo "Vault $VAULT"
    exit 0
  fi
  sleep 0.25
done

echo "A6 failed to become ready. Last log:" >&2
tail -n 40 "$LOG" >&2
exit 1
