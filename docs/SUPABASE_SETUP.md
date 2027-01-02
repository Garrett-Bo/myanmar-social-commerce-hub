# Supabase Setup — ShweShop AI

> **Superseded.** ShweShop now uses own email+password auth on any
> Postgres. Follow [OWN_AUTH_SETUP.md](OWN_AUTH_SETUP.md) instead.
> This file is kept only as history.

For Bo. Code is ready; these are the clicks only you can do. Free tier is enough.
**Never paste the service-role key into chat, GitHub, or any NEXT_PUBLIC_ variable.**

## 1. Create the project
1. Go to https://supabase.com and sign in / create an account.
2. New project: name `shweshop-ai` (or similar).
3. Region: **Southeast Asia (Singapore)** — closest to Myanmar.
4. Set a strong database password and save it in your password manager.
5. Wait for provisioning to finish.

## 2. Run the schema SQL
In the Supabase dashboard: **SQL Editor → New query**, then run each file in order:
1. `supabase/migrations/001_multi_tenant_schema.sql` (shops, channel_connections, products, orders + RLS)
2. `supabase/migrations/002_shop_members.sql` (user ↔ shop membership)
3. `supabase/migrations/003_membership_rls.sql` (Phase 2: membership-based RLS, replaces JWT shop_id claim policies)
4. `supabase/migrations/004_order_audit_and_confirm.sql` (Phase 3: order audit + atomic confirm/stock decrement)
5. `supabase/migrations/005_conversations_messages.sql` (Phase 4: inbox conversations/messages)
6. `supabase/migrations/006_billing_usage.sql` (admin/pricing: subscriptions, AI usage, top-ups, payments, audit)
7. `supabase/migrations/007_delivery_takeover.sql` (slip metadata, per-shop delivery fees, COD/prepaid, human takeover `ai_paused`, AI provider metering `source`, per-shop daily cap)

## 3. Enable magic-link login
1. **Authentication → Providers → Email**: enable Email provider.
2. Magic link / OTP sign-in is part of the email provider; no password needed.
3. **Authentication → URL Configuration**:
   - Site URL: your production URL (or `http://localhost:3000` for now)
   - Redirect URLs, add both:
     - `http://localhost:3000/auth/callback`
     - `https://<your-production-domain>/auth/callback`

## 4. Copy keys into .env.local
**Project Settings → API**, then in `.env.local` (copy from `.env.example`):

```
NEXT_PUBLIC_SUPABASE_URL=https://<your-project-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon public key>
SUPABASE_SERVICE_ROLE_KEY=<service_role key>
```

- URL + anon key are public-safe; Row Level Security protects the data.
- **Service-role key bypasses RLS. Server-only. Never share it in chat, never commit it, never prefix it with NEXT_PUBLIC_.**

## 5. Test
1. `npm install && npm run dev`
2. Open http://localhost:3000/login
3. Enter your email → Send link → open the email → you should land back signed in.
4. Without signing in, opening `/` should redirect to `/login` once env vars are set.
   (With no env vars set, middleware is a no-op so the demo still runs.)

## 6. First login + onboarding (Phase 2)
1. Sign in at `/login` with the magic link.
2. If you have no shop yet, go to `/onboarding`, enter shop name (KPay optional),
   Create shop — this inserts your shop and your `owner` row in `shop_members`.
3. The shop switcher now only lists shops you are a member of. Sign out is via
   the auth context (`signOut`); localStorage only remembers your selected
   member shop, it never grants access.

## 7. Isolation test checklist (two users)
- [ ] User A signs in, creates Shop A at `/onboarding`.
- [ ] User B (different email) signs in, creates Shop B.
- [ ] A sees only Shop A in the switcher; B sees only Shop B.
- [ ] In Supabase SQL editor as A (or via app), A cannot select B's
      products/orders/channel_connections; B cannot select A's.
- [ ] `POST /api/chat` with A's session + Shop B's id returns 401;
      with Shop A's id it succeeds. Without session or API key: 401.
- [ ] Staff added by an owner can access that shop; staff cannot add members.

## 8. Phase 3 test checklist (products/orders data layer)
- [ ] Run migration 004 in the SQL editor.
- [ ] Signed in as Shop A owner, open Catalog: empty state shows (no mock products).
- [ ] Add a product; refresh — it persists. Adjust stock +/-; refresh — persisted.
- [ ] Send a chat message via the app/`/api/chat` with your session + shop id
      asking about that product — the AI answer uses your real product/price.
- [ ] Create an order row (SQL editor or Phase 4 webhook), open Orders: it lists.
- [ ] Confirm the order: status becomes confirmed, product stock decrements,
      confirming again does not decrement twice, stock never goes negative.
- [ ] User B cannot see Shop A's products or orders in Catalog/Orders or via SQL.
- [ ] With Supabase env vars removed, the app still runs in labelled demo mode.

## What is NOT done yet
Phase 4 wires real Facebook/TikTok webhooks to create orders, and removes the
mock JSON store. Until then, do not put real customer data in the demo.

## Phase 4 checklist — real webhooks

1. Run `supabase/migrations/005_conversations_messages.sql` after 001-004.
2. Insert a `channel_connections` row for your test Facebook Page (platform `facebook`, page_id, access_token) linked to your shop.
3. Set `FACEBOOK_APP_SECRET`, `SUPABASE_SERVICE_ROLE_KEY` in deployment env; point Meta webhook to `/api/webhooks/facebook`.
4. Send a Messenger message to the Page; check `conversations` + `messages` rows and the AI reply in the inbox.
5. Resend/retry the same webhook event: still one message row (idempotency on platform_message_id).
6. TikTok: confirm live payload shape + signature header before relying on it; extraction is conservative.

## Migration 007 checklist — slips, delivery, takeover, PWA, AI provider

- [ ] Run `007_delivery_takeover.sql` after 001–006 (safe to re-run).
- [ ] Orders: open an order, **Check slip**, upload a KPay/WavePay slip.
      With no AI key configured it must say so and manual entry must work;
      amount matching the order total shows green, a different amount red.
      Confirm runs the existing confirm flow (stock decrements once).
- [ ] Slip screenshots are **not stored by design** (Bo, 2026-12-29):
      only extracted slip data is kept; the account transaction is proof.
- [ ] Settings → Delivery fees: add default township fees, edit one fee,
      toggle COD off for a township, refresh — values persist.
- [ ] Orders → Rider list: confirmed orders listed, COD collect total
      correct, Print gives a plain table (no app chrome).
- [ ] Inbox: pause AI on a conversation, send a customer message —
      it appears in the inbox, AI does not reply. Reply manually —
      AI stays paused. Resume AI — replies resume.
- [ ] AI provider: set `AI_PROVIDER` + that provider's key (see
      `docs/AI_PROVIDERS.md`). Check `ai_usage_events` rows carry
      provider/model/tokens. Daily cap: `shops.ai_daily_reply_cap` or
      `AI_DAILY_CAP_DEFAULT`.
- [ ] PWA: manifest + theme colour are in place; generate
      `public/icons/icon-192.png` and `icon-512.png` from
      `public/icons/icon.svg` before relying on install prompts.
      No service worker is shipped yet (deliberate: avoids stale-cache
      bugs; add one only with an update strategy). Set
      `NEXT_PUBLIC_ADMIN_EMAILS` (same emails as `ADMIN_EMAILS`) so the
      Admin item appears in mobile bottom nav for admins.

## Migration 008 checklist — channels, billing, invitations, analytics

- [ ] Run `008_channels_billing_invites.sql` after 001-007 (re-runnable).
- [ ] Settings -> Channels: connect TikTok or Viber (included), try adding
      Messenger before paying for the extra connection — limit error shows.
      Tokens are masked in UI and never returned by the API.
- [ ] Inbox manual reply on Messenger/Telegram reaches the customer;
      TikTok/Viber show their documented send limits (Viber notification-only).
- [ ] Billing: submit KPay/WavePay slip data only (no screenshot stored),
      admin approves in /admin, plan/top-up activates; duplicate txn rejected.
- [ ] Team: invite staff, seat limit blocks beyond paid seats, accept link
      works only for the invited email, owner can remove staff.
- [ ] Analytics + /admin/analytics show real aggregates; demo labelled.
- [ ] Overdue: after grace, subscription ai_paused stops AI replies.
