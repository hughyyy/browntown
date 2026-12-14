#!/usr/bin/env bash
# Push the working tree to the host and deploy it (`D-17`). Run from anywhere.
#
#   bash deploy/push.sh              # deploy HEAD
#   HOST=other bash deploy/push.sh
#
# `deploy/.env` is EXCLUDED on purpose: it is host-local secrets, not repo content.
# Without that exclusion `rsync --delete` removes it and the next container start has
# no SESSION_SECRET (learned the hard way on 2026-12-14). First deployment creates it
# by hand: see docs/03-hosting.md §4.
set -euo pipefail
HOST=${HOST:-sichbilden-dev}
APP_DIR=${APP_DIR:-/opt/browntown}

cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [[ -n "$(git status --porcelain)" ]]; then
  echo "push: working tree is dirty; commit first" >&2
  exit 1
fi

rsync -az --delete \
  --exclude node_modules --exclude dist \
  --exclude 'workers/stt/.venv' --exclude 'workers/stt/.models' \
  --exclude 'prompts/reports/screens' \
  --exclude 'deploy/.env' --exclude 'data' \
  ./ "$HOST:$APP_DIR/"

ssh -o BatchMode=yes "$HOST" "cd $APP_DIR && bash deploy/deploy.sh"
