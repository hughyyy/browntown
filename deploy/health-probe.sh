#!/usr/bin/env bash
# External health probe for BrownTown (`D-19`). Run from cron on this workstation.
#
#   */5 * * * * BROWNTOWN_URL=https://browntown.timetobrown.men ALERT_WEBHOOK=https://ntfy.sh/… \
#     /path/to/deploy/health-probe.sh >> ~/.local/state/browntown-probe.log 2>&1
#
# Alerts only after two consecutive failures, and once more when the service
# recovers, so a single restart does not page anyone. State lives in
# ~/.local/state/browntown-probe.failures.
set -uo pipefail

URL=${BROWNTOWN_URL:-https://browntown.timetobrown.men}
WEBHOOK=${ALERT_WEBHOOK:-}
STATE=${STATE_FILE:-$HOME/.local/state/browntown-probe.failures}
mkdir -p "$(dirname "$STATE")"

failures=$(cat "$STATE" 2>/dev/null || echo 0)
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$URL/healthz" || echo 000)

if [ "$code" = "200" ]; then
  if [ "$failures" -ge 2 ] && [ -n "$WEBHOOK" ]; then
    curl -fsS -m 10 -d "BrownTown is back (healthz 200)" "$WEBHOOK" >/dev/null || true
  fi
  echo 0 > "$STATE"
  exit 0
fi

failures=$((failures + 1))
echo "$failures" > "$STATE"
echo "$(date -u +%FT%TZ) healthz=$code failures=$failures"
if [ "$failures" -eq 2 ] && [ -n "$WEBHOOK" ]; then
  curl -fsS -m 10 -d "BrownTown healthz=$code twice in a row" "$WEBHOOK" >/dev/null || true
fi
exit 1
