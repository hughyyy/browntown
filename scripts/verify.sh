#!/usr/bin/env bash
# Full gate: types, tests, build, then boot the built server and hit the health
# endpoint. Run from the repo root.`npm test` covers every suite under test/.
set -uo pipefail
cd "$(dirname "$0")/.."
fail=0
run() { echo "== $* =="; if "$@"; then echo "   ok"; else echo "   FAILED"; fail=1; fi; }

run npm run typecheck
run npm test
run npm run build

port=${PORT:-3311}
db=$(mktemp -u /tmp/bt-verify-XXXXXX.db)
media=$(mktemp -d /tmp/bt-verify-media-XXXXXX)
PORT=$port DATABASE_PATH=$db MEDIA_DIR=$media \
  SESSION_SECRET=$(head -c32 /dev/urandom | od -An -tx1 | tr -d ' \n') \
  LOG_LEVEL=warn node dist/server/index.js &
pid=$!
for _ in $(seq 1 40); do
  curl -fsS "localhost:$port/healthz" >/dev/null 2>&1 && break
  sleep 0.25
done
echo "== smoke =="
curl -fsS "localhost:$port/healthz" || fail=1
echo
curl -fsS -o /dev/null -w 'spa %{http_code}\n' "localhost:$port/" || fail=1
kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
rm -f "$db" "$db"-wal "$db"-shm; rm -rf "$media"

[ "$fail" -eq 0 ] && echo "VERIFY: PASS" || { echo "VERIFY: FAIL"; exit 1; }
