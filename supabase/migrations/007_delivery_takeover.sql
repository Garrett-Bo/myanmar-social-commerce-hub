-- Phase 7: payment slips, delivery fees, human takeover, AI provider metering.
-- Run AFTER 001-006. Safe to re-run (IF NOT EXISTS / DROP POLICY IF EXISTS).
-- Notes on what already existed: orders.payment_method + delivery_fee_mmk
-- (001) and conversations.ai_status (005) are kept; this adds the missing
-- pieces around them instead of duplicating columns.

-- 1. Delivery fee matrix, per shop -------------------------------------------
create table if not exists delivery_fees (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops(id) on delete cascade,
  township text not null,
  region text,
  fee_mmk numeric(12,2) not null default 0 check (fee_mmk >= 0),
  cod_available boolean not null default true,
  est_days text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint uq_delivery_fees_shop_township unique (shop_id, township)
);
create index if not exists idx_delivery_fees_shop on delivery_fees(shop_id) where is_active;
alter table delivery_fees enable row level security;
drop policy if exists "delivery_fees_member_all" on delivery_fees;
create policy "delivery_fees_member_all" on delivery_fees for all
  using (auth.role() = 'service_role' or public.is_shop_member(shop_id))
  with check (auth.role() = 'service_role' or public.is_shop_member(shop_id));

-- 2. Orders: COD vs prepaid (payment_method/delivery_fee_mmk exist from 001) --
alter table orders add column if not exists payment_type text
  check (payment_type in ('cod','prepaid'));
alter table orders add column if not exists delivery_fee_mmk numeric(10,2) not null default 0;
update orders set payment_type = case when payment_method = 'cod' then 'cod' else 'prepaid' end
 where payment_type is null;

-- 3. Payment slip metadata (image itself is NOT stored yet) -------------------
-- TODO(storage): create a private Supabase Storage bucket `payment-slips`
-- (member-only policies, path `<shop_id>/<order_id>/<uuid>.jpg`) and fill
-- storage_path on upload. Until then only extracted/manual metadata is kept
-- and the seller previews the image in-browser; nothing is persisted.
create table if not exists payment_slips (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops(id) on delete cascade,
  order_id uuid references orders(id) on delete set null,
  conversation_id uuid references conversations(id) on delete set null,
  method text not null default 'kpay' check (method in ('kpay','wavepay','other')),
  amount_mmk numeric(14,2) check (amount_mmk is null or amount_mmk >= 0),
  sender_name text,
  sender_phone text,
  transaction_id text,
  image_name text,
  storage_path text, -- TODO: private bucket, see note above
  extracted jsonb not null default '{}'::jsonb,
  source text not null default 'manual' check (source in ('manual','ai_vision')),
  match_status text not null default 'manual_review'
    check (match_status in ('matched','mismatch','manual_review')),
  status text not null default 'pending' check (status in ('pending','confirmed','rejected')),
  created_by uuid,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_payment_slips_shop_order on payment_slips(shop_id, order_id, created_at desc);
-- Same transaction id twice for one shop+method is almost always a reused slip.
create unique index if not exists uq_payment_slips_txn
  on payment_slips(shop_id, method, transaction_id)
  where transaction_id is not null and transaction_id <> '';
alter table payment_slips enable row level security;
drop policy if exists "payment_slips_member_all" on payment_slips;
create policy "payment_slips_member_all" on payment_slips for all
  using (auth.role() = 'service_role' or public.is_shop_member(shop_id))
  with check (auth.role() = 'service_role' or public.is_shop_member(shop_id));

-- 4. Human takeover: explicit ai_paused, kept in sync with ai_status (005) ----
alter table conversations add column if not exists ai_paused boolean not null default false;
alter table conversations add column if not exists ai_paused_at timestamptz;
alter table conversations add column if not exists ai_paused_by uuid;
update conversations set ai_paused = (ai_status <> 'auto') where ai_paused = false and ai_status <> 'auto';

create or replace function sync_conversation_ai_pause() returns trigger
language plpgsql as $$
begin
  if new.ai_paused is distinct from old.ai_paused then
    new.ai_status := case when new.ai_paused then 'human_takeover' else 'auto' end;
    new.ai_paused_at := case when new.ai_paused then now() else null end;
  elsif new.ai_status is distinct from old.ai_status then
    new.ai_paused := (new.ai_status <> 'auto');
    new.ai_paused_at := case when new.ai_paused then now() else null end;
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists trg_conversations_ai_pause on conversations;
create trigger trg_conversations_ai_pause before update on conversations
  for each row execute function sync_conversation_ai_pause();

-- Seller manual replies are inserted from the browser (human_agent only);
-- 005 only allowed member SELECT on messages. Customer/AI rows stay
-- service-role (webhook) only.
drop policy if exists "member_insert_human_messages" on messages;
create policy "member_insert_human_messages" on messages for insert
  with check (
    sender_type = 'human_agent'
    and exists (select 1 from shop_members m
                 where m.shop_id = messages.shop_id and m.user_id = auth.uid())
  );

-- 5. AI provider metering + per-shop daily cap --------------------------------
-- provider/model/input_tokens/output_tokens/cost_mmk exist from 006.
alter table ai_usage_events add column if not exists source text not null default 'ai'
  check (source in ('ai','rule','slip_vision'));
alter table shops add column if not exists ai_daily_reply_cap integer
  check (ai_daily_reply_cap is null or ai_daily_reply_cap >= 0);
-- null cap = AI_DAILY_CAP_DEFAULT env (see docs/AI_PROVIDERS.md). Never unlimited
-- by design: the env default applies when the column is null.
