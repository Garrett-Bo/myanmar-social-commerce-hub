#!/usr/bin/env bash
# Nightly Postgres backup (custom format, compressed).
# Usage: DATABASE_URL=postgres://... bash scripts/backup-db.sh [backup-dir]
# Env: BACKUP_RETENTION_DAYS (default 14), BACKUP_UPLOAD_CMD (optional,
# called as: $BACKUP_UPLOAD_CMD <file> — e.g. an rclone/aws/scp wrapper).
# Keep backups OFF the app host; a backup on the same disk is not a backup.
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR="${1:-${BACKUP_DIR:-./backups}}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="$BACKUP_DIR/shweshop-$STAMP.dump"
pg_dump --format=custom --no-owner --no-privileges --file="$FILE" "$DATABASE_URL"
# Fail loudly on a truncated/empty dump instead of keeping a false backup.
pg_restore --list "$FILE" > /dev/null
echo "Backup written: $FILE ($(du -h "$FILE" | cut -f1))"
if [ -n "${BACKUP_UPLOAD_CMD:-}" ]; then
  # shellcheck disable=SC2086
  $BACKUP_UPLOAD_CMD "$FILE"
  echo "Backup uploaded via BACKUP_UPLOAD_CMD."
fi
find "$BACKUP_DIR" -name 'shweshop-*.dump' -mtime "+$RETENTION_DAYS" -delete
echo "Pruned backups older than $RETENTION_DAYS days in $BACKUP_DIR."
