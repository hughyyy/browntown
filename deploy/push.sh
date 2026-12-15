#!/usr/bin/env bash
# Push the working tree to the host and deploy it (`D-17`).
#
#   bash deploy/push.sh              # deploy HEAD, never deletes host files
#   PRUNE=1 bash deploy/push.sh      # additionally remove host files that are gone here
#
# Safety rules, learned the hard way:
# - `deploy/.env` and `data/` are host-local and are never synced or deleted.
# - There is NO `--delete` by default. A routine deploy must not be able to remove
#   host state; pruning is explicit, previewed, and excludes the same paths.
set -euo pipefail
HOST=${HOST:-sichbilden-dev}
APP_DIR=${APP_DIR:-/opt/browntown}
PRUNE=${PRUNE:-0}

cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [[ -n "$(git status --porcelain)" ]]; then
  echo "push: working tree is dirty; commit first" >&2
  exit 1
fi

EXCLUDES=(
  --exclude node_modules --exclude dist
  --exclude 'workers/stt/.venv' --exclude 'workers/stt/.models'
  --exclude 'prompts/reports/screens'
  --exclude 'deploy/.env' --exclude 'data'
)

if [[ "$PRUNE" == "1" ]]; then
  echo "push: files that WOULD be deleted on $HOST (preview):"
  rsync -az --delete --dry-run --itemize-changes "${EXCLUDES[@]}" ./ "$HOST:$APP_DIR/" \
    | awk '$0 ~ /^\*deleting/ { print "  " $2 }'
  echo "push: pruning extras"
  rsync -az --delete "${EXCLUDES[@]}" ./ "$HOST:$APP_DIR/"
else
  rsync -az "${EXCLUDES[@]}" ./ "$HOST:$APP_DIR/"
fi

ssh -o BatchMode=yes "$HOST" "cd $APP_DIR && bash deploy/deploy.sh"
