# Own auth + Postgres setup — ShweShop

ShweShop runs its own email+password auth on any Postgres database.
No Supabase project, no magic links. Unset `DATABASE_URL` = demo mode
(mock shops, clearly labelled; sign-in disabled).

## 1. Get a Postgres database

**Local (Docker):**

```bash
docker run --name shweshop-pg -e POSTGRES_PASSWORD=shweshop \
  -e POSTGRES_DB=shweshop -p 5432:5432 -d postgres:16
# DATABASE_URL=postgres://postgres:shweshop@localhost:5432/shweshop
```

**Neon (hosted, free tier):** create a project at neon.tech, copy the
connection string it shows (it includes `sslmode=require`). Use a fresh
database — do not point this at an old Supabase database.

## 2. Environment (`.env.local`, never commit real values)

```bash
cp .env.example .env.local
```

Set at least:

```bash
DATABASE_URL=postgres://postgres:shweshop@localhost:5432/shweshop
SESSION_SECRET=<random string, at least 32 chars — openssl rand -hex 32>
ADMIN_EMAILS=admin@shweshop.local
NEXT_PUBLIC_ADMIN_EMAILS=admin@shweshop.local
APP_URL=http://localhost:3000

# SMTP for password-reset email. Unset: in dev the reset link is logged
# server-side only; in production nothing is sent and the link is never
# exposed in a response — so set these before real users rely on reset.
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
SMTP_FROM=
# SMTP_SECURE=true   # implicit TLS (port 465)
# PG_SSL=require     # force TLS if your DATABASE_URL has no sslmode
```

Old `NEXT_PUBLIC_SUPABASE_*` / `SUPABASE_SERVICE_ROLE_KEY` variables are
no longer read; delete them from your env.

## 3. Install, migrate, seed, run

```bash
npm install
npm run db:migrate   # applies db/schema.sql — idempotent, safe to re-run
npm run db:seed      # test accounts + demo shop — idempotent
npm run dev          # http://localhost:3000
```

Seed test credentials — **change these passwords before any real
deployment** (seed refuses to run in production unless
`ALLOW_DEMO_SEED=true`):

| Email | Password | Notes |
| --- | --- | --- |
| `admin@shweshop.local` | `Admin123!` | admin only when listed in `ADMIN_EMAILS` |
| `owner@demo.shop` | `Demo123!` | owner of Demo Shop (products, orders, conversation) |

## 4. Manual checklist

- [ ] **Login:** sign in as `owner@demo.shop` / `Demo123!` → inbox shows
      Demo Shop; wrong password shows one generic error.
- [ ] **Register:** `/register` with a new email → lands on onboarding →
      create a shop → inbox shows only that shop (trial subscription).
- [ ] **Reset:** `/forgot-password` → reset link arrives by SMTP (or is
      logged server-side in dev) → `/reset-password` sets a new password →
      old sessions are signed out, new password works.
- [ ] **Invite:** owner invites a staff email in Settings → open the
      `/invite/<token>` link signed in as that exact email (register first
      if needed) → accept → shop appears for the staff account.
- [ ] **Shop data:** add a product in Catalog, open Orders, save a
      delivery fee in Settings, check Analytics and Billing load.
- [ ] **Admin:** sign in as `admin@shweshop.local` (in `ADMIN_EMAILS`) →
      `/admin` lists shops; a non-admin account cannot open it.
- [ ] **Isolation:** a second account that is not a member of Demo Shop
      cannot see its products/orders (API returns 403), even if it guesses
      the shop id. There is no database RLS — membership is checked in
      app code on every route (`requireShopMember`).
- [ ] **Demo mode:** remove `DATABASE_URL`, restart → labelled demo shops,
      sign-in disabled, no real data shown.

## Notes

- Passwords are scrypt-hashed; sessions are signed httpOnly cookies with
  only the token hash stored in Postgres. See `docs/OWN_AUTH.md`.
- `db/schema.sql` is the canonical schema. `db/migrations/009_*.sql`
  widens `billing_requests.method` on databases created before that
  change; fresh installs already include it (migrate is idempotent).
- Rate limiting is in-memory per process; move it to Postgres/Redis
  before running multiple instances.
