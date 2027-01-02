# ShweShop AI — Myanmar Social Commerce Hub

A prototype becoming a real product for Myanmar online sellers: one inbox for
Facebook Messenger and TikTok messages, a Burmese-first AI sales agent
(Google Gemini), township delivery rates, KPay/WavePay order workflow, and
Telegram order alerts.

> **Status: own email+password auth + own Postgres (no Supabase).**
> Plan: [docs/P1_PLAN.md](docs/P1_PLAN.md) ·
> Setup: [docs/OWN_AUTH_SETUP.md](docs/OWN_AUTH_SETUP.md) ·
> CI: [docs/CI_SETUP.md](docs/CI_SETUP.md)

## Build status

| Phase | What | Status |
|---|---|---|
| 0 | Safety: webhook signatures, protected `/api/chat`, scrubbed env | Done |
| 1 | Own email+password auth, cookie sessions, session middleware | Done (code) |
| 2 | Real tenancy: shop membership checked in app code, onboarding | Done (code) |
| 3 | Products/orders via Postgres API routes, atomic order confirm | Done (code) |
| 4 | Real webhooks, conversations/messages, idempotency, inbox | Done (code) |
| 5 | CI quality gate, pinned deps, LICENSE | This PR; workflow file added manually by Bo |
| — | Manual setup: Postgres (local Docker or Neon), `npm run db:migrate`, `npm run db:seed`, set env vars | See docs/OWN_AUTH_SETUP.md |

## Demo mode vs real mode

- **Demo mode** (`DATABASE_URL` unset): mock shops/products/orders,
  shop-switcher, simulator inbox. Safe to explore, no real data.
- **Real mode** (`DATABASE_URL` set): email+password login, only your
  shops, products/orders/conversations from Postgres (membership checked
  in app code on every route), webhooks create real conversations.
  Follow docs/OWN_AUTH_SETUP.md.

## What is real vs mock today

| Area | Today |
|---|---|
| Inbox, catalog, orders, settings UI | Real UI; data source depends on mode above |
| Burmese AI agent, Zawgyi→Unicode | Real code, needs `GEMINI_API_KEY` |
| Facebook/TikTok webhooks | Signature-verified, idempotent; not yet verified against live Meta/TikTok apps |
| Database | Own Postgres schema (`db/schema.sql`) + data layer; JSON/localStorage only in demo mode |
| Auth / multi-tenancy | Email+password + shop membership in real mode |
| Google Sheets | CSV import/export; Sheets API sync code exists but is env-gated off until Google credentials are configured (docs/SHEETS_AND_CHANNEL_OAUTH.md) |
| Payments | Manual KPay/WavePay slip workflow, no gateway |

## Quick start

```bash
git clone https://github.com/Garrett-Bo/myanmar-social-commerce-hub.git
cd myanmar-social-commerce-hub
npm install
cp .env.example .env.local   # fill in your own values, never commit them
npm run dev
```

Open http://localhost:3000. Without `DATABASE_URL` you get demo mode.
For real mode, follow docs/OWN_AUTH_SETUP.md (migrate + seed + env).

## Quality checks

```bash
npm run typecheck
npm run lint
npm test
```

## Tech

Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS 4,
PostgreSQL (own auth, `pg`), Google Gemini, Telegram Bot API.

## Security notes

- Webhooks verify signatures when secrets are configured and fail closed in
  production when they are not. Set `FACEBOOK_APP_SECRET`,
  `TIKTOK_WEBHOOK_SECRET`, `TIKTOK_VERIFY_TOKEN`, and `CHAT_API_KEY`.
- Never commit `.env*` files or `data/` (customer data). Rotate any secret
  that was ever committed. `DATABASE_URL`/`SESSION_SECRET` are server-only,
  never in chat.

## License

MIT — see [LICENSE](LICENSE).
