# Deploy / ops (topics 27, 32, 33, 34)

## Release checklist

1. Merge PR #13 (topics 1-18) first, then this stacked PR (19-34).
2. Back up Postgres (`npm run db:backup`, see `docs/BACKUPS.md`).
3. Set/verify env (checklist below).
4. `npm ci && npm run typecheck && npm run lint && npm run test:unit`
5. `npm run db:migrate` (applies `011_enhancements_19_34.sql`; idempotent),
   then `npm run db:migrate -- --status`.
6. `npm run build`, deploy, then check `GET /api/health` returns
   `{"ok":true,"db":"ok"}` and log in as owner + staff and walk
   onboarding -> catalog -> manual test order -> slip -> rider list.
7. Generate PWA PNG icons once and commit them:
   `npm run icons` writes `public/icons/icon-192.png` and
   `icon-512.png`. (SVG icons ship in the repo; binary PNGs cannot be
   pushed through Muse's GitHub API, and the Dockerfile also generates
   them at build time.)

## Env checklist

Required in production: `DATABASE_URL`, `SESSION_SECRET` (>=32 chars),
`APP_URL` (public https URL, used for webhook URLs + email links),
`ADMIN_EMAILS`, `CHANNEL_SECRET_KEY`, AI provider key for the chosen
`AI_PROVIDER`, `FB_VERIFY_TOKEN` / `FACEBOOK_APP_SECRET` if Messenger is
used, `TIKTOK_VERIFY_TOKEN` / `TIKTOK_WEBHOOK_SECRET` if TikTok is used,
SMTP (`SMTP_HOST/PORT/USER/PASS/FROM`) for verify/reset/invite email.

Optional: `SENTRY_DSN` (error capture; without it errors are structured
JSON logs only), `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` /
`VAPID_SUBJECT` (Web Push; without them push is disabled and the UI
says so), `PG_SSL=require`, `TRUST_PROXY_HEADERS` (only behind a proxy
you control), `AI_DAILY_CAP_DEFAULT`, `SLIP_VISION_MONTHLY_CAP`.

Generate VAPID keys with any standard tool, e.g.
`npx web-push generate-vapid-keys`. The private key is server-only and
is never returned by an API; rotating it invalidates existing push
subscriptions (browsers re-subscribe).

## Docker

```bash
docker build -t shweshop .
docker run --env-file .env.local -p 3000:3000 shweshop
```

Migrations are a separate release step, never auto-run on container
start. The image health-checks `/api/health`.

## Observability

- `GET /api/health`: shallow public health (ok + DB reachability +
  latency + request id). No versions/counts/config leak.
- Every response carries `x-request-id`; API errors include it. Ask a
  seller for that id and grep server logs for it.
- Logs are one-line JSON (`ts`, `level`, `event`, `service`, fields).
- With `SENTRY_DSN` set, server errors are also sent to Sentry
  (best-effort, 3s timeout, never blocks a request).

## Tests

- `npm run test:unit`: node:test unit tests (pricing/allowance/billing
  validation, slip balance, order transitions, pagination, CSV,
  onboarding, analytics helpers). No new dependency; `tsx` runs TS.
- `npm test`: unit tests + the existing verify/adversarial scripts.
- Postgres integration (throwaway DB only):
  `DATABASE_URL=... npm run db:migrate && DATABASE_URL=... npm run test:integration`.
  It verifies migration 011 objects and rolls back its writes. Without
  `DATABASE_URL` it exits 2 rather than pretending to pass.
- CI: add `- run: npm run test:integration` after the migrate steps in
  `.github/workflows/ci.yml` (see `docs/CI_SETUP.md`; workflow files are
  added by Bo because the GitHub integration cannot write them).
- Orphan probe scripts under `tests/` and `scripts/` that are not wired
  into `npm test` are historical adversarial probes; they are kept for
  reference and are not a gate. Wire one in only after it passes clean.

## Dependabot

`.github/dependabot.yml` (weekly npm, grouped minor/patch) is included
in this PR. If the GitHub integration refused that path, Bo adds the
file manually with exactly this content:

```yaml
version: 2
updates:
  - package-ecosystem: "npm"
    directory: "/"
    schedule:
      interval: "weekly"
      day: "monday"
    open-pull-requests-limit: 5
    groups:
      minor-and-patch:
        update-types: ["minor", "patch"]
```

## Rollback

1. App: redeploy the previous image/commit. The 19-34 code is additive
   (new columns/tables, wider status check), so the previous app version
   runs against the migrated database; new statuses
   (delivered/returned) simply will not be offered by old UI.
2. Database: do not drop 011 columns/tables in a panic. If a restore is
   truly needed, restore the pre-release backup (`docs/BACKUPS.md`) and
   accept losing writes since the backup. There is no down-migration.
3. Push/VAPID or Sentry misconfiguration: unset the env vars; both
   features disable cleanly without affecting selling flows.
4. Invite email problems: unset SMTP; invite links are still shown to
   the owner to share manually.

## Product image upload

Not wired: catalog images are https URLs hosted elsewhere. There is no
fake upload endpoint. Adding real upload needs object storage
(S3/R2/etc.) credentials and a signed-upload flow — a separate task.
Slip images remain data-only by design and are never stored.
