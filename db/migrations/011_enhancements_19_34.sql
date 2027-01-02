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
