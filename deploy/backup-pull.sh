#!/usr/bin/env bash
# Pull a BrownTown backup from the host to this workstation (`D-16`).
#
#   HOST=sichbilden-dev DEST=/mnt/vmshare/backups/browntown bash deploy/backup-pull.sh
#
# Runs here, not on the host: no inbound access to the server is needed. The
# database snapshot is taken with SQLite's online `VACUUM INTO` inside the app
# container, so a running writer cannot produce a torn copy. Media is an
# incremental rsync. Snapshots are age-encrypted when `age` is installed
# (public key in ~/.config/browntown/age.pub); otherwise they stay local and
# the script says so. Rotation: 14 daily, 8 weekly (Sunday promoted), and the
# host keeps two days of staging copies.
set -euo pipefail

HOST=${HOST:-sichbilden-dev}
APP_DIR=${APP_DIR:-/opt/browntown}
DEST=${DEST:-/mnt/vmshare/backups/browntown}
AGE_PUB=${AGE_PUB:-$HOME/.config/browntown/age.pub}
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
REMOTE_DB="data/backups/db-$STAMP.db"

mkdir -p "$DEST"/{daily,weekly,media}
echo "backup $STAMP from $HOST:$APP_DIR -> $DEST"

# 1. Consistent snapshot, written next to the data on the host.
ssh -o BatchMode=yes "$HOST" "cd $APP_DIR && docker compose -f deploy/compose.yaml exec -T app \
  node dist/server/snapshot.js $REMOTE_DB" >/dev/null || {
  echo "snapshot failed; nothing pulled" >&2
  exit 1
}

# 2. Pull the snapshot, then the media tree incrementally.
rsync -az --info=stats1 "$HOST:$APP_DIR/$REMOTE_DB" "$DEST/daily/"
rsync -az "$HOST:$APP_DIR/data/media/" "$DEST/media/"

# 3. Encrypt at rest when a key exists; the plaintext copy never leaves daily/.
DB="$DEST/daily/db-$STAMP.db"
if command -v age >/dev/null && [ -f "$AGE_PUB" ]; then
  age --recipients-file "$AGE_PUB" --output "$DB.age" "$DB"
  rm "$DB"
  echo "encrypted -> $DB.age"
else
  echo "WARNING: age or $AGE_PUB missing; $DB is plaintext on this workstation" >&2
fi

# 4. Sunday snapshot also lands in weekly/.
if [ "$(date -u +%u)" = "7" ]; then
  for f in "$DEST/daily/"*"$STAMP"*; do cp -p "$f" "$DEST/weekly/"; done
fi

# 5. Rotation.
keep() { local dir=$1 n=$2; ls -1t "$dir" 2>/dev/null | tail -n "+$((n + 1))" | while read -r f; do rm -rf "$dir/$f"; done; }
keep "$DEST/daily" 14
keep "$DEST/weekly" 8
ssh -o BatchMode=yes "$HOST" "find $APP_DIR/data/backups -name 'db-*.db' -mtime +2 -delete"

echo "done: $(du -sh "$DEST" | cut -f1) at $DEST"
