# ShweShop AI — P1 Plan: Real Product (Auth + Supabase)

Goal: turn the prototype into a real multi-tenant product. No mock shop-switching, no JSON-file database, no unauthenticated AI endpoint.

## Phase 0 — Safety first (before any deploy)
1. Verify Facebook webhook `X-Hub-Signature-256` HMAC; verify TikTok signature; reject unsigned.
2. Auth + rate-limit `POST /api/chat`, or remove it; never default to a mock shop.
3. Scrub `.env.example` to placeholders; gitignore `data/`; remove committed `data/db.json`; rotate anything real ever committed.
4. README honesty pass: prototype status, mock vs live, correct clone/run steps.

Exit: safe to deploy a demo without billing/abuse risk.

## Phase 1 — Supabase foundation
5. Create Supabase project (Bo owns it). Apply existing schema/migrations; review RLS policies per table (shops, products, orders, conversations, messages, channel accounts).
6. Add `@supabase/supabase-js` + `@supabase/ssr`; server client (service role, server-only) and browser client (anon key + RLS). Env vars documented, never committed.
7. Seed script for demo shop/products behind a flag; production starts empty.

Exit: app can read/write Supabase in dev; JSON store still present but unused behind a flag.

## Phase 2 — Real auth + tenancy
8. Supabase Auth email login (magic link or password). Login page wired to real session; middleware protects app routes.
9. `shop_members` table: user ↔ shop, role (owner/staff). Current shop comes from membership, not localStorage. Shop switcher only lists member shops.
10. RLS: every tenant table filtered by membership; test with two users/two shops proving isolation.

Exit: two real users cannot see each other's shops, products, orders or messages.

## Phase 3 — Data layer migration (split per table)
11. Shops + settings → Supabase queries.
12. Products/catalog → Supabase; CSV import/export stays, renamed honestly until Sheets API sync.
13. Orders → Supabase with status audit trail; stock decrement in a transaction/RPC on confirm to prevent oversell.
14. Conversations/messages → Supabase; inbox reads real rows.
15. Delete `db.ts` JSON store and `eval('require')`; remove localStorage DB.

Exit: no mock data path in production; refresh/multi-device consistent.

## Phase 4 — Webhooks made real
16. Process all `entry.messaging[]` events; idempotency key on platform message ID (unique constraint) to dedupe retries.
17. Route webhook → shop by channel account ID stored in DB; tokens encrypted/at least server-only, never sent to browser.
18. AI agent runs server-side per shop with that shop's catalog/settings; reply dispatch with token from DB; log failures.

Exit: a real Facebook Page message creates a conversation, AI reply, and (when confirmed) an order in Supabase.

## Phase 5 — CI + quality gate
19. GitHub Actions on PR: install, typecheck, lint, test. Pin `@google/genai`; add `tsx`/Vitest properly; `npm test` passes clean.
20. Dependabot; LICENSE; screenshots + live demo in README.

Exit: every PR proves it builds and tests pass.

## Decisions Bo must make
- Supabase project ownership + region (Singapore closest).
- Auth method: magic link (simplest) vs password.
- First real tenant: own demo shop, or a friendly Myanmar seller pilot?
- Facebook app review: live Messenger needs Meta app + permissions review; TikTok Shop API access is partner-gated. Plan pilot on Facebook first.
- Gemini billing cap / per-shop AI usage limit.

## Suggested order of PRs
P0: 1-4 → Phase 1: 5-7 → Phase 2: 8-10 → Phase 3: 11-15 (one table per PR) → Phase 4: 16-18 → Phase 5: 19-20 throughout.
Merge stays with Bo for every PR.
