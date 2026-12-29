-- Phase 6: billing, AI usage metering, admin audit.
-- Pricing (Bo, accepted): base 30,000 MMK/mo or 300,000/yr incl. TikTok OR
-- Viber + owner + 500 AI replies/mo. Messenger/Telegram/extra connection
-- +10,000/mo, staff seat +5,000/mo, AI top-up 10,000 per 500 (never unlimited).

create table if not exists shop_subscriptions (
  shop_id uuid primary key references shops(id) on delete cascade,
  status text not null default 'trial' check (status in ('trial','active','paused','cancelled')),
  cycle text not null default 'monthly' check (cycle in ('monthly','annual')),
  base_included_channel text not null default 'tiktok' check (base_included_channel in ('tiktok','viber')),
  trial_ends_at timestamptz,
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists ai_usage_events (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops(id) on delete cascade,
  provider text not null default 'gemini',
  model text,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cost_mmk numeric(12,2) not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists idx_ai_usage_shop_time on ai_usage_events(shop_id, created_at desc);

create table if not exists ai_topups (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops(id) on delete cascade,
  replies integer not null check (replies > 0),
  amount_mmk numeric(12,2) not null check (amount_mmk >= 0),
  granted_by text,
  created_at timestamptz not null default now()
);

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops(id) on delete cascade,
  amount_mmk numeric(12,2) not null check (amount_mmk >= 0),
  method text not null check (method in ('kpay','wavepay','cash')),
  period text,
  status text not null default 'paid' check (status in ('paid','pending','void')),
  note text,
  created_at timestamptz not null default now()
);

create table if not exists admin_audit_log (
  id uuid primary key default gen_random_uuid(),
  admin_email text not null,
  action text not null,
  shop_id uuid references shops(id) on delete set null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table shop_subscriptions enable row level security;
alter table ai_usage_events enable row level security;
alter table ai_topups enable row level security;
alter table payments enable row level security;
alter table admin_audit_log enable row level security;

-- Members may read their own shop's billing/usage. All writes are
-- service-role only (admin actions / server metering), so no insert/update
-- policies for authenticated users.
drop policy if exists "members read subscription" on shop_subscriptions;
create policy "members read subscription" on shop_subscriptions for select
  using (exists (select 1 from shop_members m where m.shop_id = shop_subscriptions.shop_id and m.user_id = auth.uid()));
drop policy if exists "members read usage" on ai_usage_events;
create policy "members read usage" on ai_usage_events for select
  using (exists (select 1 from shop_members m where m.shop_id = ai_usage_events.shop_id and m.user_id = auth.uid()));
drop policy if exists "members read topups" on ai_topups;
create policy "members read topups" on ai_topups for select
  using (exists (select 1 from shop_members m where m.shop_id = ai_topups.shop_id and m.user_id = auth.uid()));
drop policy if exists "members read payments" on payments;
create policy "members read payments" on payments for select
  using (exists (select 1 from shop_members m where m.shop_id = payments.shop_id and m.user_id = auth.uid()));
-- admin_audit_log: no authenticated policies (service role only).
