-- =============================================================================
-- ShweShop own-auth + own-Postgres schema (slice 1 of the Supabase removal).
-- Canonical full schema for a FRESH Postgres database: table/column shapes
-- are carried over from supabase/migrations/001-008, minus auth.users, RLS
-- policies and Supabase roles. Tenancy is enforced in the app layer
-- (src/lib/auth/require.ts) — there is no RLS safety net anymore.
--
-- BASELINE for fresh databases (migration 000). Existing databases must
-- upgrade through db/migrations/*.sql via `npm run db:migrate`, which
-- tracks applied versions in schema_migrations — re-running this file
-- alone does NOT upgrade existing tables.
-- Idempotent: safe to re-run (IF NOT EXISTS everywhere). It does NOT convert
-- an existing Supabase database in place (auth.users FKs/RLS would remain);
-- point DATABASE_URL at a fresh database and run `npm run db:migrate`.
-- Only extension used: pgcrypto (gen_random_uuid).
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE OR REPLACE FUNCTION update_timestamp()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- -----------------------------------------------------------------------------
-- Auth (new: replaces Supabase Auth)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL UNIQUE, -- stored lower-cased by the app
    password_hash TEXT NOT NULL, -- scrypt$N$r$p$salt$hash (src/lib/auth/password.ts)
    email_verified_at TIMESTAMPTZ, -- NULL = unverified (no admin/invite/shop-create)
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS trg_users_updated_at ON users;
CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION update_timestamp();

CREATE TABLE IF NOT EXISTS sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE, -- sha256 of the cookie token; raw token never stored
    expires_at TIMESTAMPTZ NOT NULL,
    user_agent TEXT,
    ip TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS auth_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    purpose TEXT NOT NULL CHECK (purpose IN ('password_reset', 'invite', 'email_verify')),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    email TEXT,
    shop_id UUID, -- FK added below once shops exists
    token_hash TEXT NOT NULL UNIQUE, -- sha256 of the random part; raw token never stored
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_user_purpose ON auth_tokens (user_id, purpose);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_expires_at ON auth_tokens (expires_at);

-- -----------------------------------------------------------------------------
-- Shops + membership (001, 002, 007 ai_daily_reply_cap)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shops (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    owner_email TEXT NOT NULL,
    telegram_chat_id TEXT,
    telegram_bot_token TEXT,
    google_sheet_id TEXT,
    kpay_number TEXT,
    kpay_name TEXT,
    wave_number TEXT,
    wave_name TEXT,
    ai_daily_reply_cap INTEGER CHECK (ai_daily_reply_cap IS NULL OR ai_daily_reply_cap >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS trg_shops_updated_at ON shops;
CREATE TRIGGER trg_shops_updated_at BEFORE UPDATE ON shops
    FOR EACH ROW EXECUTE FUNCTION update_timestamp();

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'auth_tokens_shop_id_fk') THEN
        ALTER TABLE auth_tokens ADD CONSTRAINT auth_tokens_shop_id_fk
            FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS shop_members (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('owner', 'staff')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, shop_id)
);
CREATE INDEX IF NOT EXISTS idx_shop_members_shop_id ON shop_members (shop_id);

-- Membership helpers (003), now taking the user id explicitly.
CREATE OR REPLACE FUNCTION is_shop_member(p_user_id UUID, p_shop_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM shop_members WHERE user_id = p_user_id AND shop_id = p_shop_id);
$$;
CREATE OR REPLACE FUNCTION is_shop_owner(p_user_id UUID, p_shop_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM shop_members
                    WHERE user_id = p_user_id AND shop_id = p_shop_id AND role = 'owner');
$$;

-- -----------------------------------------------------------------------------
-- Channels (001 + 008 widened platform/status/token_hint)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS channel_connections (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('facebook', 'tiktok', 'telegram', 'viber')),
    account_name TEXT NOT NULL,
    page_id TEXT NOT NULL,
    access_token TEXT NOT NULL, -- AES-256-GCM encrypted (enc:v1:...), server-only
    webhook_secret TEXT, -- encrypted the same way when present
    avatar_url TEXT,
    is_active BOOLEAN NOT NULL DEFAULT true,
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'paused', 'error', 'limited', 'disconnected')),
    last_message_at TIMESTAMPTZ,
    last_error TEXT,
    token_hint TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_channel_shop_platform_page UNIQUE (shop_id, platform, page_id)
);
DROP TRIGGER IF EXISTS trg_channel_connections_updated_at ON channel_connections;
CREATE TRIGGER trg_channel_connections_updated_at BEFORE UPDATE ON channel_connections
    FOR EACH ROW EXECUTE FUNCTION update_timestamp();
CREATE INDEX IF NOT EXISTS idx_channel_connections_shop_id ON channel_connections (shop_id);
CREATE INDEX IF NOT EXISTS idx_channel_connections_lookup ON channel_connections (shop_id, platform, page_id);
CREATE INDEX IF NOT EXISTS idx_channel_connections_routing ON channel_connections (platform, page_id)
    WHERE is_active = true;
CREATE INDEX IF NOT EXISTS channel_connections_shop_platform_idx ON channel_connections (shop_id, platform);
CREATE INDEX IF NOT EXISTS channel_connections_shop_active_idx ON channel_connections (shop_id)
    WHERE is_active = true;
-- Global channel ownership: one page/account, one shop (010).
CREATE UNIQUE INDEX IF NOT EXISTS uq_channel_platform_page_global
    ON channel_connections (platform, page_id)
    WHERE page_id IS NOT NULL AND page_id <> '' AND status <> 'disconnected';

-- -----------------------------------------------------------------------------
-- Products + orders (001 + 007 payment_type; items stay JSONB, no order_items)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    sku TEXT NOT NULL,
    name_mm TEXT NOT NULL,
    name_en TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'General',
    price_mmk NUMERIC(12, 2) NOT NULL CHECK (price_mmk >= 0),
    stock_quantity INTEGER NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
    image_url TEXT,
    is_available BOOLEAN NOT NULL DEFAULT true,
    variants JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_products_shop_sku UNIQUE (shop_id, sku)
);
DROP TRIGGER IF EXISTS trg_products_updated_at ON products;
CREATE TRIGGER trg_products_updated_at BEFORE UPDATE ON products
    FOR EACH ROW EXECUTE FUNCTION update_timestamp();
CREATE INDEX IF NOT EXISTS idx_products_shop_id ON products (shop_id);
CREATE INDEX IF NOT EXISTS idx_products_shop_sku ON products (shop_id, sku);
CREATE INDEX IF NOT EXISTS idx_products_shop_category ON products (shop_id, category);
CREATE INDEX IF NOT EXISTS idx_products_shop_available ON products (shop_id, is_available);

CREATE TABLE IF NOT EXISTS orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('facebook', 'tiktok', 'manual')),
    customer_platform_id TEXT NOT NULL,
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    township TEXT NOT NULL,
    full_address TEXT NOT NULL,
    items JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{productId, name, quantity, priceMmk}]
    subtotal_mmk NUMERIC(14, 2) NOT NULL CHECK (subtotal_mmk >= 0),
    delivery_fee_mmk NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (delivery_fee_mmk >= 0),
    total_mmk NUMERIC(14, 2) NOT NULL CHECK (total_mmk >= 0),
    payment_method TEXT NOT NULL CHECK (payment_method IN ('kpay', 'wavepay', 'cod', 'cbpay', 'ayapay')),
    payment_type TEXT CHECK (payment_type IN ('cod', 'prepaid')),
    payment_slip_url TEXT,
    status TEXT NOT NULL DEFAULT 'pending_slip'
        CHECK (status IN ('pending_slip', 'pending_approval', 'confirmed', 'shipped', 'cancelled')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS trg_orders_updated_at ON orders;
CREATE TRIGGER trg_orders_updated_at BEFORE UPDATE ON orders
    FOR EACH ROW EXECUTE FUNCTION update_timestamp();
CREATE INDEX IF NOT EXISTS idx_orders_shop_id ON orders (shop_id);
CREATE INDEX IF NOT EXISTS idx_orders_shop_status ON orders (shop_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_shop_created_at ON orders (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_customer_lookup ON orders (shop_id, customer_platform_id);
CREATE INDEX IF NOT EXISTS idx_orders_customer_phone ON orders (shop_id, customer_phone);

-- Order audit + atomic confirm (004; auth.uid() -> p_user_id param)
CREATE TABLE IF NOT EXISTS order_status_audit (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    from_status TEXT,
    to_status TEXT NOT NULL,
    changed_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION confirm_order(p_order_id UUID, p_shop_id UUID, p_user_id UUID)
RETURNS orders
LANGUAGE plpgsql
AS $$
DECLARE
    v_order orders;
    v_item JSONB;
    v_updated INT;
BEGIN
    IF NOT is_shop_member(p_user_id, p_shop_id) THEN
        RAISE EXCEPTION 'not a member of this shop';
    END IF;

    SELECT * INTO v_order FROM orders
     WHERE id = p_order_id AND shop_id = p_shop_id
     FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'order not found';
    END IF;
    IF v_order.status = 'confirmed' THEN
        RETURN v_order; -- idempotent: already confirmed, do not decrement twice
    END IF;
    IF v_order.status IN ('shipped', 'cancelled') THEN
        RAISE EXCEPTION 'cannot confirm an order in status %', v_order.status;
    END IF;

    FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(v_order.items, '[]'::jsonb))
    LOOP
        UPDATE products
           SET stock_quantity = stock_quantity - (v_item->>'quantity')::INT,
               is_available = (stock_quantity - (v_item->>'quantity')::INT) > 0
         WHERE id = (v_item->>'productId')::UUID
           AND shop_id = p_shop_id
           AND stock_quantity >= (v_item->>'quantity')::INT;
        GET DIAGNOSTICS v_updated = ROW_COUNT;
        IF v_updated = 0 THEN
            RAISE EXCEPTION 'insufficient stock for product %', v_item->>'productId';
        END IF;
    END LOOP;

    UPDATE orders SET status = 'confirmed'
     WHERE id = p_order_id AND shop_id = p_shop_id
     RETURNING * INTO v_order;

    INSERT INTO order_status_audit (order_id, shop_id, from_status, to_status, changed_by)
    VALUES (p_order_id, p_shop_id, NULL, 'confirmed', p_user_id);

    RETURN v_order;
END;
$$;

-- -----------------------------------------------------------------------------
-- Conversations + messages (005 + 007 takeover + 008 platform widening;
-- messages.platform widened too, which 008 missed for telegram/viber)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS conversations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('facebook', 'tiktok', 'telegram', 'viber')),
    customer_platform_id TEXT NOT NULL,
    customer_name TEXT,
    ai_status TEXT NOT NULL DEFAULT 'auto' CHECK (ai_status IN ('auto', 'paused', 'human_takeover')),
    ai_paused BOOLEAN NOT NULL DEFAULT false,
    ai_paused_at TIMESTAMPTZ,
    ai_paused_by UUID REFERENCES users(id) ON DELETE SET NULL,
    last_message TEXT,
    last_message_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    unread_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_conversation_shop_platform_customer UNIQUE (shop_id, platform, customer_platform_id)
);
CREATE TABLE IF NOT EXISTS messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('facebook', 'tiktok', 'telegram', 'viber')),
    platform_message_id TEXT,
    sender_type TEXT NOT NULL CHECK (sender_type IN ('customer', 'ai', 'human_agent')),
    raw_content TEXT NOT NULL,
    normalized_content TEXT,
    media_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_messages_platform_message
    ON messages (shop_id, platform, platform_message_id)
    WHERE platform_message_id IS NOT NULL;

-- Chat/webhook order linkage + idempotency (added after conversations exists
-- so the FK target is present on a fresh DB; ADD COLUMN IF NOT EXISTS also
-- upgrades an existing orders table when schema.sql is re-applied).
-- conversation_id: which inbox thread produced the order (NULL for manual).
-- idempotency_key: caller-scoped dedupe key, e.g. 'webhook:facebook:<mid>'
-- or 'chat:<client key>'; a redelivered webhook / retried chat submit with
-- the same key returns the original order instead of creating a duplicate.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS conversation_id UUID
    REFERENCES conversations(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_shop_idempotency_key
    ON orders (shop_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_conversation_id
    ON orders (conversation_id) WHERE conversation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_conversations_shop_last ON conversations (shop_id, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_conversation_created ON messages (conversation_id, created_at);

CREATE OR REPLACE FUNCTION sync_conversation_ai_pause() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.ai_paused IS DISTINCT FROM OLD.ai_paused THEN
        NEW.ai_status := CASE WHEN NEW.ai_paused THEN 'human_takeover' ELSE 'auto' END;
        NEW.ai_paused_at := CASE WHEN NEW.ai_paused THEN now() ELSE NULL END;
    ELSIF NEW.ai_status IS DISTINCT FROM OLD.ai_status THEN
        NEW.ai_paused := (NEW.ai_status <> 'auto');
        NEW.ai_paused_at := CASE WHEN NEW.ai_paused THEN now() ELSE NULL END;
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_conversations_ai_pause ON conversations;
CREATE TRIGGER trg_conversations_ai_pause BEFORE UPDATE ON conversations
    FOR EACH ROW EXECUTE FUNCTION sync_conversation_ai_pause();

-- -----------------------------------------------------------------------------
-- Billing / usage / admin (006 + 007 source + 008 entitlements)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shop_subscriptions (
    shop_id UUID PRIMARY KEY REFERENCES shops(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'trial' CHECK (status IN ('trial', 'active', 'paused', 'cancelled')),
    cycle TEXT NOT NULL DEFAULT 'monthly' CHECK (cycle IN ('monthly', 'annual')),
    base_included_channel TEXT NOT NULL DEFAULT 'tiktok' CHECK (base_included_channel IN ('tiktok', 'viber')),
    trial_ends_at TIMESTAMPTZ,
    current_period_end TIMESTAMPTZ,
    paid_connections INTEGER NOT NULL DEFAULT 1 CHECK (paid_connections >= 1),
    paid_seats INTEGER NOT NULL DEFAULT 1 CHECK (paid_seats >= 1),
    extras_expire_at TIMESTAMPTZ, -- add-ons are period-bound, not lifetime
    ai_paused BOOLEAN NOT NULL DEFAULT false,
    grace_ends_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS trg_shop_subscriptions_updated_at ON shop_subscriptions;
CREATE TRIGGER trg_shop_subscriptions_updated_at BEFORE UPDATE ON shop_subscriptions
    FOR EACH ROW EXECUTE FUNCTION update_timestamp();

CREATE TABLE IF NOT EXISTS ai_usage_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    provider TEXT NOT NULL DEFAULT 'gemini',
    model TEXT,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cost_mmk NUMERIC(12, 2) NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'ai' CHECK (source IN ('ai', 'rule', 'slip_vision')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_shop_time ON ai_usage_events (shop_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_topups (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    replies INTEGER NOT NULL CHECK (replies > 0),
    amount_mmk NUMERIC(12, 2) NOT NULL CHECK (amount_mmk >= 0),
    granted_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_reservations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('ai', 'slip_vision')),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_reservations_shop_expiry
    ON ai_reservations (shop_id, expires_at);

CREATE TABLE IF NOT EXISTS payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    amount_mmk NUMERIC(12, 2) NOT NULL CHECK (amount_mmk >= 0),
    method TEXT NOT NULL CHECK (method IN ('kpay', 'wavepay', 'cash')),
    period TEXT,
    status TEXT NOT NULL DEFAULT 'paid' CHECK (status IN ('paid', 'pending', 'void')),
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin_audit_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    admin_email TEXT NOT NULL,
    action TEXT NOT NULL,
    shop_id UUID REFERENCES shops(id) ON DELETE SET NULL,
    detail JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- Delivery fees + payment slips (007 + 008 review fields; slip image not stored)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS delivery_fees (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    township TEXT NOT NULL,
    region TEXT,
    fee_mmk NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (fee_mmk >= 0),
    cod_available BOOLEAN NOT NULL DEFAULT true,
    est_days TEXT,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_delivery_fees_shop_township UNIQUE (shop_id, township)
);
DROP TRIGGER IF EXISTS trg_delivery_fees_updated_at ON delivery_fees;
CREATE TRIGGER trg_delivery_fees_updated_at BEFORE UPDATE ON delivery_fees
    FOR EACH ROW EXECUTE FUNCTION update_timestamp();
CREATE INDEX IF NOT EXISTS idx_delivery_fees_shop ON delivery_fees (shop_id) WHERE is_active;

CREATE TABLE IF NOT EXISTS payment_slips (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
    conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
    method TEXT NOT NULL DEFAULT 'kpay' CHECK (method IN ('kpay', 'wavepay', 'other')),
    amount_mmk NUMERIC(14, 2) CHECK (amount_mmk IS NULL OR amount_mmk >= 0),
    sender_name TEXT,
    sender_phone TEXT,
    transaction_id TEXT,
    image_name TEXT,
    storage_path TEXT, -- extracted data only by design; image itself is not stored
    extracted JSONB NOT NULL DEFAULT '{}'::jsonb,
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'ai_vision')),
    match_status TEXT NOT NULL DEFAULT 'manual_review'
        CHECK (match_status IN ('matched', 'mismatch', 'manual_review')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    confirmed_by UUID REFERENCES users(id) ON DELETE SET NULL,
    confirmed_at TIMESTAMPTZ,
    mismatch_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS trg_payment_slips_updated_at ON payment_slips;
CREATE TRIGGER trg_payment_slips_updated_at BEFORE UPDATE ON payment_slips
    FOR EACH ROW EXECUTE FUNCTION update_timestamp();
CREATE INDEX IF NOT EXISTS idx_payment_slips_shop_order ON payment_slips (shop_id, order_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS payment_slips_txn_unique_idx
    ON payment_slips (shop_id, method, transaction_id)
    WHERE transaction_id IS NOT NULL AND transaction_id <> ''
      AND COALESCE(status, '') <> 'rejected';
CREATE INDEX IF NOT EXISTS payment_slips_transaction_idx ON payment_slips (method, transaction_id)
    WHERE transaction_id IS NOT NULL AND transaction_id <> '';

-- -----------------------------------------------------------------------------
-- Invitations + billing requests (008; invited_by now references users)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shop_invitations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
    token_hash TEXT NOT NULL UNIQUE, -- sha256 of the emailed token; server-only
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '7 days'),
    accepted_at TIMESTAMPTZ,
    invited_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS shop_invitations_pending_unique_idx
    ON shop_invitations (shop_id, lower(email)) WHERE accepted_at IS NULL;
CREATE INDEX IF NOT EXISTS shop_invitations_shop_idx ON shop_invitations (shop_id, created_at DESC);

CREATE TABLE IF NOT EXISTS billing_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('monthly', 'annual', 'ai_topup', 'extra_connection', 'extra_seat')),
    amount_mmk INTEGER NOT NULL CHECK (amount_mmk > 0),
    method TEXT NOT NULL CHECK (method IN ('kpay', 'wavepay', 'ayapay', 'bank', 'other')),
    txn_id TEXT,
    sender_name TEXT,
    sender_phone TEXT,
    slip_data JSONB NOT NULL DEFAULT '{}'::jsonb, -- extracted slip fields only, never the image
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
    expires_at TIMESTAMPTZ, -- pending claims expire after 7 days
    reviewed_by TEXT,
    reviewed_at TIMESTAMPTZ,
    reject_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Shop-scoped pending duplicate block (no cross-shop DoS) + globally
-- unique approved txn (never approved twice). See migration 010.
CREATE UNIQUE INDEX IF NOT EXISTS billing_requests_txn_shop_unique_idx
    ON billing_requests (shop_id, method, lower(txn_id))
    WHERE txn_id IS NOT NULL AND txn_id <> ''
      AND status IN ('pending', 'approved');
CREATE UNIQUE INDEX IF NOT EXISTS billing_requests_txn_approved_unique_idx
    ON billing_requests (method, lower(txn_id))
    WHERE txn_id IS NOT NULL AND txn_id <> '' AND status = 'approved';
CREATE INDEX IF NOT EXISTS billing_requests_pending_expiry_idx
    ON billing_requests (expires_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS billing_requests_shop_status_idx
    ON billing_requests (shop_id, status, created_at DESC);
-- 009: widen billing_requests.method for ayapay/bank/other (idempotent;
-- CREATE TABLE IF NOT EXISTS above does not alter an existing table).
ALTER TABLE billing_requests DROP CONSTRAINT IF EXISTS billing_requests_method_check;
ALTER TABLE billing_requests ADD CONSTRAINT billing_requests_method_check
    CHECK (method IN ('kpay', 'wavepay', 'ayapay', 'bank', 'other'));
CREATE INDEX IF NOT EXISTS billing_requests_pending_idx
    ON billing_requests (created_at) WHERE status = 'pending';

-- -----------------------------------------------------------------------------
-- Enhancements 19-34 (migration 011, appended so fresh installs match)
-- -----------------------------------------------------------------------------
-- 011: enhancements 19-34 (onboarding, inbox triage, customer context,
-- order lifecycle, slips balance, catalog, riders, PWA push, analytics,
-- invites, admin support, pagination indexes, observability support).
-- Idempotent. Fresh installs also get this from db/schema.sql (appended).
-- Slips stay data-only: no image column is added anywhere here.

ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ;
ALTER TABLE shops ADD COLUMN IF NOT EXISTS onboarding_test_order_at TIMESTAMPTZ;

-- Catalog (25): archive + low-stock threshold + description.
ALTER TABLE products ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE products ADD COLUMN IF NOT EXISTS low_stock_threshold INTEGER NOT NULL DEFAULT 5
  CHECK (low_stock_threshold >= 0);
ALTER TABLE products ADD COLUMN IF NOT EXISTS description TEXT;
CREATE INDEX IF NOT EXISTS idx_products_shop_archived ON products (shop_id, archived_at);
CREATE INDEX IF NOT EXISTS idx_products_shop_low_stock
  ON products (shop_id, stock_quantity) WHERE archived_at IS NULL;

-- Riders (26).
CREATE TABLE IF NOT EXISTS riders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    phone TEXT,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_riders_shop_name_phone UNIQUE (shop_id, name, phone)
);
DROP TRIGGER IF EXISTS trg_riders_updated_at ON riders;
CREATE TRIGGER trg_riders_updated_at BEFORE UPDATE ON riders
    FOR EACH ROW EXECUTE FUNCTION update_timestamp();
CREATE INDEX IF NOT EXISTS idx_riders_shop ON riders (shop_id) WHERE is_active;

-- Orders lifecycle (23/26): delivered/returned + refund + COD collection.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('pending_slip','pending_approval','confirmed','shipped',
                    'delivered','returned','cancelled'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_status TEXT NOT NULL DEFAULT 'none'
  CHECK (refund_status IN ('none','pending','refunded','rejected'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_amount_mmk NUMERIC(14,2)
  CHECK (refund_amount_mmk IS NULL OR refund_amount_mmk >= 0);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_reason TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS returned_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cod_collected_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cod_collected_amount_mmk NUMERIC(14,2)
  CHECK (cod_collected_amount_mmk IS NULL OR cod_collected_amount_mmk >= 0);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS rider_id UUID REFERENCES riders(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_orders_shop_status_created
  ON orders (shop_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_shop_rider ON orders (shop_id, rider_id)
  WHERE rider_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_shop_phone_created
  ON orders (shop_id, customer_phone, created_at DESC);

-- Inbox triage + customer context (21/22).
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS assigned_to UUID
  REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS needs_human BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS customer_phone TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS customer_township TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS tags JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS last_read_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_conversations_shop_triage
  ON conversations (shop_id, needs_human, unread_count, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_shop_assigned
  ON conversations (shop_id, assigned_to) WHERE assigned_to IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_conversation_created_id
  ON messages (conversation_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS customer_profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    customer_platform_id TEXT NOT NULL,
    display_name TEXT,
    phone TEXT,
    township TEXT,
    notes TEXT,
    tags JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_customer_profiles_shop_platform_customer
      UNIQUE (shop_id, platform, customer_platform_id)
);
DROP TRIGGER IF EXISTS trg_customer_profiles_updated_at ON customer_profiles;
CREATE TRIGGER trg_customer_profiles_updated_at BEFORE UPDATE ON customer_profiles
    FOR EACH ROW EXECUTE FUNCTION update_timestamp();

CREATE TABLE IF NOT EXISTS quick_replies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS trg_quick_replies_updated_at ON quick_replies;
CREATE TRIGGER trg_quick_replies_updated_at BEFORE UPDATE ON quick_replies
    FOR EACH ROW EXECUTE FUNCTION update_timestamp();
CREATE INDEX IF NOT EXISTS idx_quick_replies_shop ON quick_replies (shop_id, created_at);

-- Slips (24): reject reason + event history. Extracted data only.
ALTER TABLE payment_slips ADD COLUMN IF NOT EXISTS reject_reason TEXT;
ALTER TABLE payment_slips ADD COLUMN IF NOT EXISTS requested_new_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS payment_slip_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    slip_id UUID REFERENCES payment_slips(id) ON DELETE CASCADE,
    order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
    conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
    event_type TEXT NOT NULL CHECK (event_type IN
      ('recorded','confirmed','rejected','new_slip_requested','partial_payment','overpayment')),
    detail TEXT,
    amount_mmk NUMERIC(14,2),
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_slip_events_shop_order
  ON payment_slip_events (shop_id, order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_slip_events_slip
  ON payment_slip_events (slip_id, created_at DESC);

-- PWA push subscriptions (27). Endpoint/keys are per-browser push
-- credentials: server-only, never returned to other members.
CREATE TABLE IF NOT EXISTS push_subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    shop_id UUID REFERENCES shops(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_shop ON push_subscriptions (shop_id);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions (user_id);

-- Admin support (30): shop notes + channel error history.
CREATE TABLE IF NOT EXISTS admin_shop_notes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    admin_email TEXT NOT NULL,
    note TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_admin_shop_notes_shop
  ON admin_shop_notes (shop_id, created_at DESC);
CREATE TABLE IF NOT EXISTS channel_error_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    channel_id UUID REFERENCES channel_connections(id) ON DELETE SET NULL,
    platform TEXT NOT NULL,
    error TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_channel_error_events_shop
  ON channel_error_events (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_billing_requests_created
  ON billing_requests (created_at DESC);

-- -----------------------------------------------------------------------------
-- 012 cleanup/hardening 35-40 (see db/migrations/012_cleanup_hardening_35_40.sql)
-- -----------------------------------------------------------------------------
-- Per-shop opening hours (40): Burmese display text answered verbatim by
-- zero-cost rule replies. NULL/blank = not configured, never invented.
ALTER TABLE shops ADD COLUMN IF NOT EXISTS opening_hours_text TEXT
  CHECK (opening_hours_text IS NULL OR char_length(opening_hours_text) <= 200);

-- Session idle timeout (39): last activity stamp. NULL on rows that
-- predate this migration; the app stamps them on first request instead
-- of logging everyone out.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_sessions_last_seen_at ON sessions (last_seen_at);
