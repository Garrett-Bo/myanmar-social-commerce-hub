#!/usr/bin/env bash
# Restore a backup made by scripts/backup-db.sh.
# Usage: DATABASE_URL=postgres://... CONFIRM_RESTORE=yes \
#          bash scripts/restore-db.sh backups/shweshop-<stamp>.dump
# WARNING: --clean drops existing objects in the target database.
# Restore into a scratch database first for drills (docs/BACKUPS.md).
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"
FILE="${1:?Usage: restore-db.sh <backup.dump>}"
if [ "${CONFIRM_RESTORE:-}" != "yes" ]; then
  echo "Refusing: set CONFIRM_RESTORE=yes to restore $FILE (drops existing objects)." >&2
  exit 1
fi
pg_restore --list "$FILE" > /dev/null
pg_restore --clean --if-exists --no-owner --no-privileges \
  --dbname="$DATABASE_URL" "$FILE"
echo "Restored $FILE. Now run: npm run db:migrate -- --status"
