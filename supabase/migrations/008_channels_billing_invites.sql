-- 008_channels_billing_invites.sql
-- ShweShop slice A: extra channels (Telegram/Viber), billing requests,
-- shop invitations, subscription entitlements, payment-slip review fields.
--
-- Re-runnable: every statement is guarded (IF NOT EXISTS / DROP ... IF EXISTS
-- before re-adding a constraint or policy), so applying it twice is a no-op
-- the second time.
--
-- Security model:
--   * channel_connections.access_token / webhook_secret and
--     shop_invitations.token_hash are NEVER readable by anon/authenticated
--     through PostgREST (column privileges are revoked below). All reads and
--     writes of those tables go through server routes using the service-role
--     client, which bypasses RLS. The API masks tokens (token_hint only).
--   * billing_requests amounts are computed server-side, so authenticated
--     users get read-only access; inserts/updates are service-role only.
--   * Invitations are created/accepted via service role only (the raw token
--     is emailed once; only its hash is stored). Owners may read the list,
--     but token_hash is column-revoked even for them.

begin;

-- ---------------------------------------------------------------------------
-- 1. channel_connections: widen platform, add health/status columns
-- ---------------------------------------------------------------------------

-- Drop whatever CHECK constraint currently limits `platform` on
-- channel_connections (and conversations, whose inbound rows would otherwise
-- fail a facebook/tiktok-only check for Telegram/Viber). The existing
-- constraint name is unknown / may be auto-generated, so scan pg_constraint
-- and carry the real table name. Our own v2 constraints are excluded so
-- re-running does not drop them before the DROP IF EXISTS below re-adds them.
do $$
declare
  c record;
begin
  for c in
    select rel.relname as table_name, con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'public'
      and rel.relname in ('channel_connections', 'conversations')
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%platform%'
      and con.conname not in (
        'channel_connections_platform_check_v2',
        'conversations_platform_check_v2'
      )
  loop
    execute format('alter table public.%I drop constraint %I',
                   c.table_name, c.conname);
  end loop;
end $$;

alter table public.channel_connections
  drop constraint if exists channel_connections_platform_check_v2;
alter table public.channel_connections
  add constraint channel_connections_platform_check_v2
  check (platform in ('facebook', 'tiktok', 'telegram', 'viber'));

do $$
begin
  if to_regclass('public.conversations') is not null then
    execute 'alter table public.conversations
               drop constraint if exists conversations_platform_check_v2';
    execute 'alter table public.conversations
               add constraint conversations_platform_check_v2
               check (platform in (''facebook'', ''tiktok'', ''telegram'', ''viber''))';
  end if;
end $$;

alter table public.channel_connections
  add column if not exists status text not null default 'active',
  add column if not exists last_message_at timestamptz,
  add column if not exists last_error text,
  add column if not exists token_hint text;

alter table public.channel_connections
  drop constraint if exists channel_connections_status_check;
alter table public.channel_connections
  add constraint channel_connections_status_check
  check (status in ('active', 'paused', 'error', 'limited', 'disconnected'));

-- Backfill status from the pre-existing is_active flag (only rows that still
-- carry the default and are inactive need fixing; safe to re-run).
update public.channel_connections
   set status = 'paused'
 where is_active = false
   and status = 'active';

-- Backfill token_hint (last 4 chars) for rows connected before this migration.
update public.channel_connections
   set token_hint = '••••' || right(access_token, 4)
 where token_hint is null
   and access_token is not null
   and length(access_token) >= 4;

create index if not exists channel_connections_shop_platform_idx
  on public.channel_connections (shop_id, platform);

create index if not exists channel_connections_shop_active_idx
  on public.channel_connections (shop_id)
  where is_active = true;

comment on column public.channel_connections.status is
  'active | paused | error | limited (connected, outbound not supported yet) | disconnected. Kept in sync with is_active by the API.';
comment on column public.channel_connections.token_hint is
  'Masked hint like ••••1234, safe to show in UI. The raw access_token never leaves the server.';

-- ---------------------------------------------------------------------------
-- 2. shop_subscriptions: entitlements
--    Base plan includes 1 connection (TikTok OR Viber) and the owner seat.
--    Extra connections +10,000 MMK, extra staff seat +5,000 MMK.
-- ---------------------------------------------------------------------------

alter table public.shop_subscriptions
  add column if not exists paid_connections integer not null default 1,
  add column if not exists paid_seats integer not null default 1,
  add column if not exists ai_paused boolean not null default false,
  add column if not exists grace_ends_at timestamptz;

alter table public.shop_subscriptions
  drop constraint if exists shop_subscriptions_paid_connections_check;
alter table public.shop_subscriptions
  add constraint shop_subscriptions_paid_connections_check
  check (paid_connections >= 1);

alter table public.shop_subscriptions
  drop constraint if exists shop_subscriptions_paid_seats_check;
alter table public.shop_subscriptions
  add constraint shop_subscriptions_paid_seats_check
  check (paid_seats >= 1);

comment on column public.shop_subscriptions.paid_connections is
  'How many active channel_connections the shop may run. Base plan = 1 (TikTok or Viber); Messenger/Telegram/each extra = +10,000 MMK.';
comment on column public.shop_subscriptions.paid_seats is
  'How many shop_members seats are paid for, including the owner. Extra seat = +5,000 MMK.';
comment on column public.shop_subscriptions.ai_paused is
  'Kill switch: when true, AI auto-replies stop (allowance exhausted, abuse, or manual pause) but human replies still work.';
comment on column public.shop_subscriptions.grace_ends_at is
  'End of the payment grace period after expiry; null when not in grace.';

-- ---------------------------------------------------------------------------
-- 3. shop_invitations
-- ---------------------------------------------------------------------------

create table if not exists public.shop_invitations (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops (id) on delete cascade,
  email text not null,
  role text not null default 'member'
    check (role in ('owner', 'admin', 'member')),
  token_hash text not null unique,
  expires_at timestamptz not null default (now() + interval '7 days'),
  accepted_at timestamptz,
  invited_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

-- One pending invitation per email per shop. Accepted/expired rows do not
-- block a fresh invite (expiry is handled by deleting or by accepted_at;
-- an expired-but-unaccepted row must be deleted/revoked by the API before
-- re-inviting the same email).
create unique index if not exists shop_invitations_pending_unique_idx
  on public.shop_invitations (shop_id, lower(email))
  where accepted_at is null;

create index if not exists shop_invitations_shop_idx
  on public.shop_invitations (shop_id, created_at desc);

comment on table public.shop_invitations is
  'Staff invitations. Only token_hash (sha256 of the emailed token) is stored. Create/accept via service role only; the API must not invite role=owner unless the inviter is the owner.';

-- ---------------------------------------------------------------------------
-- 4. billing_requests
--    Manual KBZPay/WavePay payment claims for subscription, AI top-up,
--    extra connection, or extra seat. Reviewed by admin, then applied to
--    shop_subscriptions / ai_topups by the review endpoint (service role).
-- ---------------------------------------------------------------------------

create table if not exists public.billing_requests (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops (id) on delete cascade,
  kind text not null
    check (kind in ('subscription', 'topup', 'connection', 'seat')),
  amount_mmk integer not null check (amount_mmk > 0),
  method text not null check (method in ('kpay', 'wavepay')),
  txn_id text,
  sender_name text,
  sender_phone text,
  slip_data jsonb not null default '{}'::jsonb,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  reviewed_by uuid references auth.users (id) on delete set null,
  reviewed_at timestamptz,
  reject_reason text,
  created_at timestamptz not null default now()
);

-- A transaction id can only be claimed once per payment method while it is
-- pending or approved. A rejected claim frees the txn_id for a corrected
-- resubmission.
create unique index if not exists billing_requests_txn_unique_idx
  on public.billing_requests (method, txn_id)
  where txn_id is not null
    and txn_id <> ''
    and status in ('pending', 'approved');

create index if not exists billing_requests_shop_status_idx
  on public.billing_requests (shop_id, status, created_at desc);

create index if not exists billing_requests_pending_idx
  on public.billing_requests (created_at)
  where status = 'pending';

comment on table public.billing_requests is
  'Manual payment claims (KBZPay/WavePay). slip_data holds extracted slip fields only, never the screenshot image. Amount is set server-side from pricing, not trusted from the client.';
comment on column public.billing_requests.slip_data is
  'Extracted slip data as JSON (amount, txn id, sender, timestamp, raw OCR fields). No image storage by design.';

-- ---------------------------------------------------------------------------
-- 5. payment_slips: review fields + duplicate guards
-- ---------------------------------------------------------------------------

alter table public.payment_slips
  add column if not exists confirmed_by uuid references auth.users (id) on delete set null,
  add column if not exists mismatch_reason text;

-- Same slip transaction cannot be recorded twice for a shop (per method)
-- unless the earlier record was rejected.
create unique index if not exists payment_slips_txn_unique_idx
  on public.payment_slips (shop_id, method, transaction_id)
  where transaction_id is not null
    and transaction_id <> ''
    and coalesce(status, '') <> 'rejected';

-- Fast duplicate lookup by transaction id alone (admin review / fraud check).
create index if not exists payment_slips_transaction_idx
  on public.payment_slips (method, transaction_id)
  where transaction_id is not null and transaction_id <> '';

comment on column public.payment_slips.confirmed_by is
  'User who confirmed this slip against the account transaction record.';
comment on column public.payment_slips.mismatch_reason is
  'Why the slip did not match the order (amount/sender/txn mismatch), shown to staff during review.';

-- ---------------------------------------------------------------------------
-- 6. RLS
--    Helpers public.is_shop_member(shop_id) / public.is_shop_owner(shop_id)
--    already exist. Service role bypasses RLS for all writes below.
-- ---------------------------------------------------------------------------

alter table public.shop_invitations enable row level security;
alter table public.billing_requests enable row level security;

-- Invitations: owner can read the list (token_hash is column-revoked below).
-- No insert/update/delete policies => service role only.
drop policy if exists shop_invitations_owner_read on public.shop_invitations;
create policy shop_invitations_owner_read
  on public.shop_invitations
  for select
  to authenticated
  using (public.is_shop_owner(shop_id));

-- Billing requests: any shop member can read their shop's requests.
-- No write policies => service role only (amounts are server-computed).
drop policy if exists billing_requests_member_read on public.billing_requests;
create policy billing_requests_member_read
  on public.billing_requests
  for select
  to authenticated
  using (public.is_shop_member(shop_id));

-- channel_connections: ensure member read exists without disturbing any
-- pre-existing policies. Writes go through /api/channels (service role).
alter table public.channel_connections enable row level security;

drop policy if exists channel_connections_member_read on public.channel_connections;
create policy channel_connections_member_read
  on public.channel_connections
  for select
  to authenticated
  using (public.is_shop_member(shop_id));

-- ---------------------------------------------------------------------------
-- 7. Column-level hardening: secrets must not be selectable via PostgREST,
--    even by shop members/owners. Grant SELECT on every non-secret column.
-- ---------------------------------------------------------------------------

do $$
declare
  cols text;
begin
  -- channel_connections: hide access_token + webhook_secret
  select string_agg(quote_ident(column_name), ', ')
    into cols
    from information_schema.columns
   where table_schema = 'public'
     and table_name = 'channel_connections'
     and column_name not in ('access_token', 'webhook_secret');

  execute 'revoke select, insert, update, delete
             on public.channel_connections from anon, authenticated';
  execute format('grant select (%s) on public.channel_connections to authenticated', cols);

  -- shop_invitations: hide token_hash
  select string_agg(quote_ident(column_name), ', ')
    into cols
    from information_schema.columns
   where table_schema = 'public'
     and table_name = 'shop_invitations'
     and column_name not in ('token_hash');

  execute 'revoke select, insert, update, delete
             on public.shop_invitations from anon, authenticated';
  execute format('grant select (%s) on public.shop_invitations to authenticated', cols);

  -- billing_requests: read-only for members, no client writes at all
  execute 'revoke insert, update, delete
             on public.billing_requests from anon, authenticated';
  execute 'grant select on public.billing_requests to authenticated';
end $$;

commit;
