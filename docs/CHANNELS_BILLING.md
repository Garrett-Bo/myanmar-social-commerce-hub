# Channels, billing, invitations, slips and analytics — setup

Operator runbook for the channel-connect, billing, invitation, slip-trust and
analytics work. It covers what to configure by hand, in what order, and what
each number in analytics actually means. No secrets belong in this file:
tokens go in the deployment environment / Supabase settings only, never in
git, chat, or screenshots.

## 1. Migration 008

Apply migrations in order — 001–007 first, then 008 — in the Supabase SQL
editor (or `supabase db push` if the CLI is linked). Migration 008 is the one
that adds the channel-connection, billing-request, invitation and slip-data
structures these features read and write.

Before applying:

1. Confirm the project is the Singapore-region project and you are in the
   right one (check the project ref in the URL, not just the name).
2. Take note of the current row counts for `shops`, `orders` and
   `shop_subscriptions` so you can sanity-check afterwards.

After applying, verify:

- [ ] The new tables/columns from 008 exist (Table Editor) and RLS is enabled
      on every new table — a new table with RLS off is readable by anyone
      with the anon key.
- [ ] Policies scope rows to the owning shop (seller can only see their own
      channel connections, billing requests, invitations and slips); admin
      access goes through the server-side admin check, not a public policy.
- [ ] Existing shops still load, and an existing shop can still open its
      inbox and orders (008 must not break 001–007 behaviour).
- [ ] The analytics pages load: `/analytics` as a seller and
      `/admin/analytics` as an admin. Zeroes on a fresh shop are correct;
      sample numbers must only ever appear with the demo label.

If 008 fails part-way, stop and fix forward with a new migration — do not
hand-edit tables in the dashboard to match, or the next environment will
drift.

## 2. Connecting channels

One connection per shop per channel. A connection stores the platform, the
external account/page/bot id, its token (server-side only, never sent to the
browser), and a status (`connected`, `error`, `disconnected`). Test every
connection with a real message from a second account before telling the
seller it works, and confirm the reply goes back on the same channel.

### Messenger (Meta)

1. In Meta for Developers, use the ShweShop app; add the Messenger product.
2. The seller must be an admin of their Facebook Page. They connect the Page
   and grant the messaging permissions the app requests — ShweShop cannot
   connect a Page the seller does not control.
3. Set the webhook callback URL to the deployed app's Messenger webhook and
   the verify token to the value in the deployment environment; subscribe
   the Page to message events.
4. Limits to know: replies outside the standard 24-hour messaging window are
   restricted by Meta policy; the app must pass Meta App Review for the
   messaging permissions before sellers outside the app's testers can
   connect. Until review passes, only Pages owned by app admins/testers
   work — say so plainly instead of debugging a "bug" that is a permission.

### Telegram

1. The seller creates a bot with @BotFather (`/newbot`) and pastes the bot
   token into ShweShop's connect screen. The token is a password: anyone
   with it controls the bot.
2. ShweShop registers the webhook for that bot; verify by messaging the bot
   and checking the conversation appears in the inbox.
3. Limits to know: a Telegram bot only sees messages sent to the bot (or
   group messages where privacy mode allows) — it cannot read the seller's
   personal chats. If the seller later revokes the token in BotFather, the
   connection breaks until they reconnect with the new token.

### Viber — notification-only

Viber is **notification-only** in ShweShop: it can alert the seller (new
order, payment slip received, AI cap reached) but it is not a two-way sales
channel. Do not promise sellers customer conversations over Viber, and do
not build order-taking flows on it. Viber's bot/public-account access for
full two-way commerce messaging is restricted and partner-gated; until that
changes, treat Viber as an alerting channel in the UI copy as well as the
code — label it "notifications" wherever a seller connects it.

### TikTok — partner approval required

TikTok Shop / messaging integration requires TikTok partner approval and
seller authorisation through TikTok's own flow; there is no token a seller
can simply paste in. Until partner approval is granted:

- Keep TikTok shown as "coming soon / partner approval pending", not as a
  broken connect button.
- Do not use unofficial scrapers or personal-account automation as a
  workaround — that risks the seller's TikTok account.
- When approval lands, the seller authorises their TikTok Shop in TikTok's
  OAuth screen; ShweShop stores the resulting tokens server-side and
  refreshes them before expiry.

### Token hygiene (all channels)

- Tokens live server-side only; the browser never receives them.
- On disconnect, delete the stored token and deregister the webhook where
  the platform allows it.
- If a token leaks (pasted in chat, committed, screenshotted), rotate it at
  the platform first, then reconnect — deleting the message is not enough.

## 3. Billing approve flow

Billing is manual-approval by design: the seller pays outside the app
(KBZPay/Wave/bank transfer), submits the payment with its slip data, and an
admin approves before anything is activated. Nothing auto-activates on
upload.

1. **Seller submits** a billing request: what they are buying (subscription
   month/year, extra channel, extra seat, or AI top-up), the amount in MMK,
   and the slip data (see §5). The request lands as a `payments` row with
   status `pending`. The seller sees "waiting for approval", not a success
   screen.
2. **Admin checks** the pending queue (`/admin/analytics` shows the pending
   count). Verify against the receiving account itself — amount, sender
   name/number, transaction reference and time — not just the slip data the
   seller typed. A slip is a claim, not proof.
3. **Approve** only when the money is confirmed received. Approval is one
   action with one effect:
   - subscription → `shop_subscriptions` extended/activated for the paid
     period;
   - AI top-up → an `ai_topups` row for the paid amount, which raises the
     shop's AI allowance;
   - extra channel/seat → the shop's limits raised accordingly.
   The `payments` row moves to `approved` with who approved it and when.
   Approving twice must not double-credit: if the row is already approved,
   the second approval is a no-op.
4. **Reject** with a reason the seller can act on (wrong amount, reference
   not found, duplicate). The row moves to `rejected`; nothing is
   activated. The seller submits a new request rather than editing the old
   one, so the audit trail stays clean.
5. **Pricing** (agreed 2026-12-29): base 30,000 MMK/month or
   300,000 MMK/year including the first TikTok-or-Viber connection, the
   owner seat and 500 AI replies/month; Messenger/Telegram/extra
   connections +10,000 MMK each; extra staff seat +5,000 MMK; AI top-up
   10,000 MMK per 500 replies, no annual discount on top-ups. AI is never
   unlimited — allowance plus top-ups, with the daily cap as the backstop.

## 4. Invitations and seat limits

- The shop owner invites staff by email (or phone) from shop settings. An
  invitation carries the shop, the invited address, a role (owner / staff),
  a single-use token and an expiry (7 days is a sane default); expired or
  already-accepted invitations cannot be reused.
- Accepting requires signing in with the invited address, so a forwarded
  link alone does not grant access to a different account.
- Seat limit = owner seat included in the base plan + paid extra seats.
  Pending invitations count against the limit, so a shop cannot invite ten
  people into two seats and race the acceptances. When the limit is hit,
  the owner must buy a seat or revoke a pending invitation/member first.
- Removing a member revokes their access immediately; their past actions
  (orders handled, replies sent) stay attributed to them in history.
- Only the owner can invite, remove members, connect channels or submit
  billing requests. Staff work the inbox and orders.

## 5. Slip data-only retention

Decision (2026-12-29): **store extracted slip data, not the slip image.**
The payment account's own transaction record is the source of truth, so
keeping screenshots only adds privacy and storage risk.

- When a seller submits a slip, extract the fields needed to verify it —
  amount, sender name/number, receiving account, transaction reference,
  date/time, and which billing request it belongs to — and store those
  fields on the payment record.
- The slip image itself is not retained: process it in memory / temporary
  storage, delete it once extraction finishes, and never put it in a public
  bucket. If extraction fails, ask the seller to re-upload or type the
  reference manually rather than keeping the image "just in case".
- Trust checks run on the extracted data: amount matches the request,
  reference has not been used before (duplicate reference = flag, do not
  auto-approve), timestamp is plausible, receiving account is ours.
  Mismatches go to the admin queue with the reason shown; they never
  auto-reject silently and never auto-approve.
- Access to slip data is limited to the shop owner and admins. It is
  financial data: do not include it in analytics, exports or support
  screenshots.
- Retention: keep slip data with the payment record for accounting/audit;
  if a shop is deleted, delete or anonymise its slip data with the rest of
  its billing history according to the same policy.

## 6. Analytics definitions

Both dashboards aggregate real rows at request time; there is no separate
analytics pipeline to keep in sync. Demo mode shows labelled sample data and
nothing else does.

### Seller dashboard (`/analytics`, last 30 days)

| Metric | Definition |
| --- | --- |
| Conversations | Rows in `conversations` for the shop created in the last 30 days. |
| AI replies | Rows in `ai_usage_events` for the shop in the window — one row per billed AI reply. AI cost is the sum of `cost_mmk` over the same rows. |
| Orders | Rows in `orders` for the shop in the window, all statuses. |
| Revenue | Sum of `total_mmk` over orders whose status is `confirmed` or `shipped`. Pending/cancelled orders are pipeline, not revenue, and are excluded even though they count in Orders. |
| Conversion | Orders ÷ conversations in the window. Shown as "—" when there were no conversations (never divide by zero, never show 0% for "no data"). It can exceed 100% if orders arrive without a tracked conversation. |
| Avg. order | Revenue ÷ number of confirmed/shipped orders. |
| Top products | Quantity and item revenue aggregated from `orders.items` (jsonb), grouped by item name. Item revenue uses the line total when present, else unit price × quantity; delivery fees in `total_mmk` are not attributed to products. |
| Township demand | Orders grouped by `orders.township` (blank → "Not recorded"), with confirmed/shipped revenue per township. |
| Revenue by day | Confirmed/shipped revenue per UTC calendar day, last 14 days, zero days included. |

### Admin dashboard (`/admin/analytics`, current month)

| Metric | Definition |
| --- | --- |
| MRR | Sum over active/trialing `shop_subscriptions` of the monthly price; yearly plans contribute price ÷ 12. Add-on channels/seats count only if they are part of the subscription price row. |
| AI cost (month) | Sum of `ai_usage_events.cost_mmk` since the 1st of the month (UTC), all shops, with the reply count alongside. |
| Top-up revenue (month) | Sum of `ai_topups.amount_mmk` since the 1st (UTC). Top-up rows are written only on approval (§3), so every row is collected revenue. The card also shows top-up revenue minus AI cost as a rough AI margin — it excludes subscription revenue, so it is not total profit. |
| Pending billing requests | Count of `payments` rows with status `pending`. This is the admin approval queue length. |
| Shops near AI cap | Subscribed shops whose AI replies this month (`ai_usage_events` rows) are ≥ 80% of their monthly allowance (included replies plus top-ups). At 100% the shop is out of AI replies until a top-up or the next cycle; rules-based replies and human takeover still work. |

### Caveats worth knowing

- Windows are rolling (seller: last 30×24h) and month boundaries are UTC,
  while sellers think in Asia/Yangon time. A late-evening order can land on
  a different analytics day than the seller expects; totals over the window
  are unaffected.
- Counts are row counts at query time. Deleting or back-dating rows changes
  history; treat `orders`, `conversations` and `ai_usage_events` as
  append-only for analytics to stay trustworthy.
- If a metric looks wrong, check the underlying rows first (status spelling
  on orders, `shop_id` on usage events) before changing the aggregation —
  the dashboards deliberately do no fuzzy matching beyond lower-casing
  order status.
