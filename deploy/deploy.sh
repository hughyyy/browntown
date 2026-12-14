#!/usr/bin/env bash
# Deploy BrownTown on the host: clean tree → sha-tagged image → compose up.
# Run from anywhere; paths are resolved from this script's directory.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [[ -n "$(git status --porcelain)" ]]; then
  echo "deploy: working tree is dirty; commit or stash first" >&2
  exit 1
fi

GIT_SHA="$(git rev-parse --short HEAD)"
export GIT_SHA
IMAGE="browntown-app:${GIT_SHA}"

echo "deploy: building ${IMAGE}"
docker compose -f deploy/compose.yaml build

echo "deploy: starting ${IMAGE}"
docker compose -f deploy/compose.yaml up -d

docker compose -f deploy/compose.yaml ps
