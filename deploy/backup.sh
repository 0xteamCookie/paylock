#!/usr/bin/env bash
# Nightly backup: consistent copies of every SQLite file plus the data dir, kept for 7 days.
set -euo pipefail

LIB=/var/lib/paylock
DEST=${PAYLOCK_BACKUP_DIR:-/var/backups/paylock}
KEEP_DAYS=${PAYLOCK_BACKUP_KEEP_DAYS:-7}
DATA=${PAYLOCK_DATA_DIR:-$LIB/data}
stamp=$(date +%Y%m%d-%H%M%S)
out="$DEST/$stamp"

mkdir -p "$out/data" "$out/sqlite"
cp -a "$DATA/." "$out/data/"

while IFS= read -r -d '' f; do
  rel=${f#"$LIB"/}
  mkdir -p "$out/sqlite/$(dirname "$rel")"
  sqlite3 "$f" ".timeout 5000" ".backup '$out/sqlite/$rel'"
done < <(find "$LIB" \( -name '*.sqlite' -o -name '*.db' \) -type f -print0)

find "$DEST" -mindepth 1 -maxdepth 1 -type d -name '20*' -mtime +$((KEEP_DAYS - 1)) -exec rm -rf {} +
echo "backup written to $out"
