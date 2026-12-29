-- Phase 1: shop membership tenancy.
-- Adapted to existing schema in 001_multi_tenant_schema.sql (shops.id UUID).
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS shop_members (
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('owner', 'staff')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, shop_id)
);

CREATE INDEX IF NOT EXISTS idx_shop_members_shop_id ON shop_members (shop_id);

ALTER TABLE shop_members ENABLE ROW LEVEL SECURITY;

-- Members can read their own memberships.
DROP POLICY IF EXISTS "shop_members_read_own" ON shop_members;
CREATE POLICY "shop_members_read_own" ON shop_members
    FOR SELECT
    USING (auth.uid() = user_id);

-- NOTE (Phase 2): tenant policies in 001 use auth.jwt() shop_id claim.
-- Phase 2 should switch shops/products/orders/channel_connections policies
-- to EXISTS (SELECT 1 FROM shop_members WHERE user_id = auth.uid() AND shop_id = <table>.shop_id)
-- once memberships are populated. Do not enable that until seed/owner rows exist,
-- or existing demo data becomes inaccessible.
