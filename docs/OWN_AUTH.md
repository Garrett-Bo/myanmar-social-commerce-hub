# Own auth + own Postgres (refactor slice 1: core)

Replaces Supabase Auth/RLS/PostgREST with email+password auth and direct
Postgres access. **Slice 1 is core only**: the new modules, auth API routes,
schema and seed exist, but existing data-layer call sites still import
`@supabase/*` and will be converted in slices 2-3. Until then the app will
not build with the Supabase packages removed — that is expected mid-refactor.

## Environment

```bash
# Required for real mode. Unset = demo mode (mock data, auth API returns 503,
# middleware is a no-op).
DATABASE_URL=postgres://user:password@host:5432/shweshop
# PG_SSL=require            # force TLS for managed Postgres without sslmode in the URL
# PG_POOL_MAX=10

# Required in production: random string, at least 32 chars.
# e.g. openssl rand -hex 32
SESSION_SECRET=

# Public base URL for email links
APP_URL=http://localhost:3000

# Admins (comma-separated). Seed admin only counts if listed here.
ADMIN_EMAILS=admin@shweshop.local
NEXT_PUBLIC_ADMIN_EMAILS=admin@shweshop.local

# SMTP for password-reset / invite email. Unset: dev logs the link
# server-side only; production sends nothing and never exposes the link.
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
SMTP_FROM=
# SMTP_SECURE=true          # implicit TLS (port 465)
```

Old `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` /
`SUPABASE_SERVICE_ROLE_KEY` are no longer used by the core; `.env.example`
still lists them until slice 3 cleans up the remaining call sites.

## Setup

```bash
npm install          # also refreshes the lockfile for pg/nodemailer
npm run db:migrate   # applies db/schema.sql (idempotent, fresh DB)
npm run db:seed      # demo accounts + shop (idempotent)
```

Seed accounts — **change these passwords before any real deployment**
(seed refuses to run in production unless `ALLOW_DEMO_SEED=true`):

| Email | Password | Notes |
| --- | --- | --- |
| `admin@shweshop.local` | `Admin123!` | admin only when in `ADMIN_EMAILS` |
| `owner@demo.shop` | `Demo123!` | owner of Demo Shop (3 products, 2 orders, 1 conversation) |

`db/schema.sql` is the canonical full schema (shapes from migrations
001-008 minus `auth.users`/RLS). `supabase/migrations/009_own_auth.sql` is
the same content for sequence continuity. Do **not** apply either on top of
a live Supabase database — use a fresh Postgres.

## How auth works

- Passwords: scrypt (`node:crypto`), format `scrypt$N$r$p$salt$hash`,
  verified with `timingSafeEqual` (`src/lib/auth/password.ts`).
- Sessions: random token in a signed (`SESSION_SECRET` HMAC), httpOnly,
  `sameSite=lax` cookie (secure in production), 30-day expiry; DB stores
  only `sha256(token)` in `sessions` (`src/lib/auth/session.ts`).
- Reset/invite tokens: signed, purpose-bound, expiring, single-use;
  only the hash is stored in `auth_tokens` (`src/lib/auth/tokens.ts`).
- Authorization: `requireUser` / `requireShopMember(shopId)` /
  `requireAdmin` (`src/lib/auth/require.ts`). **There is no RLS anymore** —
  every data route must check membership itself. Admins do not implicitly
  pass `requireShopMember`.
- Middleware only checks cookie shape at the edge (demo mode: no-op);
  `/login`, `/register`, `/forgot-password`, `/reset-password`, `/pricing`,
  `/invite`, `/api/auth/*` are public. Full checks happen server-side.
- API: `POST /api/auth/register|login|logout|forgot-password|reset-password`,
  `GET /api/auth/me` (user + member shops; demo mode returns
  `{ user: null, shops: [], demo: true }`). Generic errors, basic in-memory
  rate limiting (per-process — move to Postgres/Redis for multi-instance).

## Notes for slices 2-3

- `shop_invitations` keeps its own `token_hash` (008 shape); new invite
  flows may instead use `auth_tokens` purpose `invite` — pick one and
  delete the other path.
- Invitation roles are `owner|admin|member` (008) while `shop_members`
  roles are `owner|staff` (002) — reconcile when converting invite accept.
- `messages.platform` was widened to telegram/viber (008 widened
  conversations/channel_connections but missed messages).
- Orders keep line items in `orders.items` JSONB; there is no `order_items`
  table. `confirm_order(p_order_id, p_shop_id, p_user_id)` checks membership
  inside and writes `order_status_audit.changed_by = p_user_id`.
