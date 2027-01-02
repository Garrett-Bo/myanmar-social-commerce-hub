# ShweShop Admin

## Access
1. Set `ADMIN_EMAILS=you@example.com` in `.env.local` / deployment env (comma-separated for more admins).
2. Sign in with that email and its password (`/login`), then open `/admin`.
3. Anyone else is redirected to `/login`. Admin checks run server-side
   (`requireAdmin`: session + `ADMIN_EMAILS`); there is no service-role key.
4. Without `DATABASE_URL`, `/admin` shows labelled demo data so the UI can
   be previewed. Demo actions do not persist. Setup: docs/OWN_AUTH_SETUP.md.

## Manual payment workflow (launch)
1. Seller pays by KPay/WavePay and sends the slip.
2. Admin → Shops → shop → record amount, method, period (e.g. `2027-01`). This marks the shop active.
3. AI top-up: same page, "Grant top-up" after payment of 10,000 MMK. Allowance increases by 500 replies.
4. Pause/reactivate and trial extension are on the same page. Every action writes to `admin_audit_log`.

## Pricing
Base 30,000 MMK/month or 300,000/year (TikTok OR Viber + owner + 500 AI replies/month).
Messenger/Telegram/extra connection +10,000/month, staff seat +5,000/month,
AI top-up 10,000 per 500 replies. Schema: `db/schema.sql` via
`npm run db:migrate` (see docs/OWN_AUTH_SETUP.md).
