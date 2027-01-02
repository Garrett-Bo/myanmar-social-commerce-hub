# Security, billing & auth hardening (rescan topics 1-18)

Pricing unchanged: base 30,000 MMK/month or 300,000/year including
TikTok OR Viber + owner seat + 500 AI replies/month; Messenger/
Telegram/extra connection +10,000/month, staff seat +5,000/month,
AI top-up 10,000 per 500 replies. Slip screenshots are never stored —
extracted slip data only.

## What changed

- **Channel ownership**: one `(platform, page_id)` per shop globally.
  Facebook/Telegram/Viber tokens are verified against the claimed
  page/bot/account before saving; TikTok ID is required + globally
  unique but unverified until partner OAuth exists. Webhook routing
  fails closed on duplicate matches.
- **Email verification**: register sends a signed 24h link
  (`/verify-email`). Unverified accounts cannot be admin, accept
  invitations, create shops, or do owner money/channel actions.
  Password reset also verifies (link proves inbox control). Existing
  users must verify once; seed users are verified.
- **Trial/subscription expiry**: missing/expired/paused/cancelled
  grants nothing (no free 500, no connections/seats, no sending).
  Valid trial and overdue-in-grace keep working. First owned shop
  gets the trial; later shops start paused. `MAX_SHOPS_PER_USER`
  (default 3) caps owned shops.
- **Period-bound add-ons**: extra connection/seat lasts to the
  trial/period end (annual: one month at the monthly price; annual
  renewal charges extras for the year). Approval recalculates the
  exact amount with current extras and never mints a plan from an
  add-on alone.
- **Owner-only**: shop/payment settings, channel connect/toggle/test/
  disconnect, billing submit/history, delivery fees, slip
  confirm/reject, order confirm/cancel, product delete. Staff keep
  inbox, manual replies, catalog and order operations.
- **Secrets**: channel tokens/webhook secrets AES-256-GCM encrypted
  (`CHANNEL_SECRET_KEY`, fallback `SESSION_SECRET` — rotating either
  without re-encrypting breaks stored tokens). Run
  `npm run db:encrypt-secrets` once for legacy plaintext rows.
  Facebook tokens go in the Authorization header, never the URL.
  `PG_SSL=require` verifies certificates (`PG_SSL_CA` for private
  CAs; `PG_SSL_REJECT_UNAUTHORIZED=false` is an insecure opt-out).
- **AI caps fail closed**: metering errors block AI (rules still
  reply), reservations stop concurrent overshoot, slip-vision is
  counted/capped (`SLIP_VISION_MONTHLY_CAP`), provider timeout
  (`AI_PROVIDER_TIMEOUT_MS`), NaN-safe caps, chronological top-up
  consumption. `CHAT_API_KEY` must set `CHAT_API_KEY_SHOP_ID` in
  production and uses that shop's allowance; unbound = disabled.
- **Demo fails closed in production**: no `DATABASE_URL` in
  production = 503, no demo admin/mock shops.
- **Rate/body limits**: per-IP/email/shop/user buckets; forwarded IP
  headers trusted only with `TRUST_PROXY_HEADERS=true` behind a
  proxy you control. JSON bodies are size-capped per route.
- **Billing txn IDs**: pending claims expire in 7 days; duplicates
  block only within the same shop, an approved txn can never be
  approved again for another shop.
- **Migrations**: `npm run db:migrate` tracks versions in
  `schema_migrations` (baseline 000 + `db/migrations/NNN_*.sql`).
  `--status` shows pending. Never edit an applied migration.
- **CI/backups**: manual workflow YAML in `docs/CI_SETUP.md`
  (integration cannot create workflow files); backup/restore/PITR
  in `docs/BACKUPS.md`.

## Required env / manual steps after merge

1. `npm install` (lockfile), commit lockfile if changed.
2. Set `CHANNEL_SECRET_KEY`, `FB_VERIFY_TOKEN` (same value in Meta
   app), SMTP_* + `APP_URL` for verification email,
   `TRUST_PROXY_HEADERS` only if behind a trusted proxy.
3. `npm run db:migrate` (applies 009 + 010), then
   `npm run db:encrypt-secrets` for legacy channel tokens.
4. Existing users verify email (resend at `/verify-email`).
5. Add CI workflow from `docs/CI_SETUP.md`; schedule backups per
   `docs/BACKUPS.md` and do a restore drill.
