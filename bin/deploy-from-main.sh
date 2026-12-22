#!/bin/sh
# Deploy BrownTown from GitHub `main` on the host (D-17), modelled on the
# timetobrown host-pull deploy. Runs from browntown-deploy.timer as root because
# it builds and restarts the compose stack.
#
# The repository is private: a read-only GitHub deploy key lives at
# /root/.ssh/browntown_deploy. GitHub holds no key that can write this host.
#
# Only `main` is deployed. Ignored host state (deploy/.env, data/) is never
# touched: the script resets tracked files only and never runs `git clean`.
set -eu

REPO=/opt/browntown
BRANCH=main
KEY=/root/.ssh/browntown_deploy
LOCK=/run/browntown-deploy.lock

exec 9>"$LOCK"
flock -n 9 || { echo "another deploy is running"; exit 0; }

cd "$REPO"
export GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new"
export GIT_TERMINAL_PROMPT=0
# The checkout is owned by the deploy user while this unit runs as root; a system
# unit has no HOME, so pass the safe.directory setting explicitly.
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0="$REPO"

echo "== browntown deploy $(date -u +%Y-%m-%dT%H:%M:%SZ)"
git fetch --quiet origin "$BRANCH"
NEW=$(git rev-parse FETCH_HEAD)
OLD=$(git rev-parse HEAD)
if [ "$NEW" = "$OLD" ]; then
  echo "no change: $NEW"
  exit 0
fi
if [ -n "$(git status --porcelain)" ]; then
  echo "FAIL: tracked files were modified on the host; refusing to reset" >&2
  exit 1
fi

echo "main: $OLD -> $NEW"
git reset --hard --quiet "$NEW"
git log -1 --oneline
bash deploy/deploy.sh
