# ShweShop AI — Myanmar Social Commerce Hub

A prototype becoming a real product for Myanmar online sellers: one inbox for
Facebook Messenger and TikTok messages, a Burmese-first AI sales agent
(Google Gemini), township delivery rates, KPay/WavePay order workflow, and
Telegram order alerts.

> **Status: Phase 0-4 code merged; manual Supabase setup pending.**
> Plan: [docs/P1_PLAN.md](docs/P1_PLAN.md) ·
> Setup: [docs/SUPABASE_SETUP.md](docs/SUPABASE_SETUP.md) ·
> CI: [docs/CI_SETUP.md](docs/CI_SETUP.md)

## Build status

| Phase | What | Status |
|---|---|---|
| 0 | Safety: webhook signatures, protected `/api/chat`, scrubbed env | Done |
| 1 | Supabase clients, magic-link auth, session middleware | Done (code) |
| 2 | Real tenancy: shop membership, RLS, onboarding | Done (code) |
| 3 | Products/orders via Supabase, atomic order confirm | Done (code) |
| 4 | Real webhooks, conversations/messages, idempotency, inbox | Done (code) |
| 5 | CI quality gate, pinned deps, LICENSE | This PR; workflow file added manually by Bo |
| — | Manual setup: create Supabase project (Singapore), run migrations 001-005, set env vars | **Pending (Bo)** |

## Demo mode vs real mode

- **Demo mode** (no Supabase env vars): mock shops/products/orders,
  shop-switcher, simulator inbox. Safe to explore, no real data.
- **Real mode** (Supabase env vars set): magic-link login, only your shops,
  products/orders/conversations from PostgreSQL with RLS, webhooks create
  real conversations. Follow docs/SUPABASE_SETUP.md.

## What is real vs mock today

| Area | Today |
|---|---|
| Inbox, catalog, orders, settings UI | Real UI; data source depends on mode above |
| Burmese AI agent, Zawgyi→Unicode | Real code, needs `GEMINI_API_KEY` |
| Facebook/TikTok webhooks | Signature-verified, idempotent; not yet verified against live Meta/TikTok apps |
| Database | Supabase schema/RLS + data layer in code; JSON/localStorage only in demo mode |
| Auth / multi-tenancy | Magic link + shop membership in real mode |
| Google Sheets | CSV import/export only, no Sheets API sync yet |
| Payments | Manual KPay/WavePay slip workflow, no gateway |

## Quick start

```bash
git clone https://github.com/Garrett-Bo/myanmar-social-commerce-hub.git
cd myanmar-social-commerce-hub
npm install
cp .env.example .env.local   # fill in your own values, never commit them
npm run dev
```

Open http://localhost:3000. Without Supabase env vars you get demo mode.
For real mode, do the manual setup in docs/SUPABASE_SETUP.md first.

## Quality checks

```bash
npm run typecheck
npm run lint
npm test
```

## Tech

Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS 4,
Supabase (PostgreSQL + RLS + Auth), Google Gemini, Telegram Bot API.

## Security notes

- Webhooks verify signatures when secrets are configured and fail closed in
  production when they are not. Set `FACEBOOK_APP_SECRET`,
  `TIKTOK_WEBHOOK_SECRET`, `TIKTOK_VERIFY_TOKEN`, and `CHAT_API_KEY`.
- Never commit `.env*` files or `data/` (customer data). Rotate any secret
  that was ever committed. Service-role key is server-only, never in chat.

## License

MIT — see [LICENSE](LICENSE).
