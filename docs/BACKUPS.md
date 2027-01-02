# Backups & restore drill

DB loss = every shop gone. Two layers: managed PITR where the host
offers it, plus our own nightly `pg_dump` kept off-host.

## Nightly dump (any host)

```bash
DATABASE_URL=postgres://... bash scripts/backup-db.sh /var/backups/shweshop
```

Cron example (02:30 daily, keep 14 days, upload off-host):

```cron
30 2 * * * cd /app && DATABASE_URL=postgres://... BACKUP_RETENTION_DAYS=14 BACKUP_UPLOAD_CMD="rclone copy --config /etc/rclone.conf" bash scripts/backup-db.sh /var/backups/shweshop >> /var/log/shweshop-backup.log 2>&1
```

`BACKUP_UPLOAD_CMD` is called with the dump file as its last argument;
use rclone / aws s3 cp / scp to storage that is NOT the app host.
Also back up the secrets that make the dump usable: `SESSION_SECRET`
and especially `CHANNEL_SECRET_KEY` (channel tokens are encrypted
with it). Store them in a password manager, never in the repo.

## PITR by host (prefer this where available)

- **Neon**: enable history retention / branch restore (point-in-time
  restore to a branch, verify, then promote). Retention window depends
  on plan — check it covers at least 7 days.
- **Railway Postgres**: enable scheduled backups in the plugin/volume
  settings; verify a restore into a new service once.
- **Supabase (if ever used again)**: daily backups on paid plans;
  PITR is an add-on. Do not rely on the free tier having backups.
- **Self-hosted VPS**: nightly dump above + WAL archiving
  (`archive_mode=on`, `archive_command` to object storage) for PITR,
  or accept up to 24h data loss and say so honestly.

## Restore drill (monthly, ~15 minutes)

1. Create a scratch database: `createdb shweshop_drill`
2. `DATABASE_URL=postgres://.../shweshop_drill CONFIRM_RESTORE=yes bash scripts/restore-db.sh backups/shweshop-<latest>.dump`
3. `DATABASE_URL=.../shweshop_drill npm run db:migrate -- --status`
4. Spot-check counts: users, shops, orders, billing_requests.
5. Drop the scratch DB. Note the date/result; a backup never restored
   is a hope, not a backup.

Real incident: restore to a NEW database, run migrations, verify,
then point `DATABASE_URL` at it. Never restore over the only copy.
