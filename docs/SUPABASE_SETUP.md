# Supabase Setup — ShweShop AI (Phase 1)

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

## What is NOT done yet
Mock shop-switching and the JSON data layer are still in place. Phase 2 wires
tenancy (shop_members) into the app; Phase 3 moves shops/products/orders/messages
to Supabase queries. Until then, do not put real customer data in the demo.
