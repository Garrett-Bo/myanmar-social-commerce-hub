# ShweShop AI — Myanmar Social Commerce Hub

A prototype for Myanmar online sellers: one inbox for Facebook Messenger and
TikTok messages, a Burmese-first AI sales agent (Google Gemini), township
delivery rates, KPay/WavePay order workflow, and Telegram order alerts.

> **Status: prototype / simulator.** This is not a production SaaS yet.
> See [docs/P1_PLAN.md](docs/P1_PLAN.md) for the plan to make it a real
> multi-tenant product (auth + Supabase).

## What is real vs mock today

| Area | Today |
|---|---|
| Inbox UI, catalog/orders/settings pages | Real UI, mock/seed data |
| Burmese AI agent, Zawgyi→Unicode | Real code, needs `GEMINI_API_KEY` |
| Facebook/TikTok webhooks | Routes exist, signature-verified (Phase 0); not yet verified against live Meta/TikTok apps |
| Database | JSON file + browser localStorage. Supabase schema/RLS exists but is **not wired up yet** |
| Auth / multi-tenancy | Mock shop-switching. Real auth is Phase 2 |
| Google Sheets | CSV import/export only, no Sheets API sync yet |
| Payments | Manual KPay/WavePay slip workflow, no gateway |
| `/api/chat` | Protected by `CHAT_API_KEY` + rate limit; mock shop data |

## Quick start

```bash
git clone https://github.com/Garrett-Bo/myanmar-social-commerce-hub.git
cd myanmar-social-commerce-hub
npm install
cp .env.example .env.local   # fill in your own values, never commit them
npm run dev
```

Open http://localhost:3000.

## Tech

Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS 4,
Google Gemini, Telegram Bot API. Supabase (PostgreSQL + RLS) planned — see P1 plan.

## Security notes

- Webhooks verify signatures when secrets are configured and fail closed in
  production when they are not. Set `FACEBOOK_APP_SECRET`,
  `TIKTOK_WEBHOOK_SECRET`, `TIKTOK_VERIFY_TOKEN`, and `CHAT_API_KEY`.
- Never commit `.env*` files or `data/` (customer data). Rotate any secret
  that was ever committed.
