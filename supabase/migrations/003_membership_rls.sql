-- Phase 2: membership-based RLS (replaces JWT shop_id claim policies from 001).
-- Run after 001 and 002. Safe to re-run.
-- Tenancy rule: a signed-in user can only touch rows for shops where a
-- shop_members row exists for auth.uid(). Owners manage memberships.
-- Service role bypasses RLS as before (server-only).

-- Helpers (SECURITY DEFINER so policies on shop_members do not recurse).
CREATE OR REPLACE FUNCTION public.is_shop_member(target_shop_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.shop_members
    WHERE user_id = auth.uid() AND shop_id = target_shop_id
  );
$$;

CREATE OR REPLACE FUNCTION public.is_shop_owner(target_shop_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.shop_members
    WHERE user_id = auth.uid() AND shop_id = target_shop_id AND role = 'owner'
  );
$$;

ALTER TABLE shops ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_members ENABLE ROW LEVEL SECURITY;

-- Drop old claim-based policies from 001.
DROP POLICY IF EXISTS "tenant_isolation_shops" ON shops;
DROP POLICY IF EXISTS "tenant_isolation_channel_connections" ON channel_connections;
DROP POLICY IF EXISTS "tenant_isolation_products" ON products;
DROP POLICY IF EXISTS "tenant_isolation_orders" ON orders;

-- shops: members read/update; any signed-in user may create a shop they own
-- (owner_email must match their email; onboarding then inserts owner membership).
DROP POLICY IF EXISTS "shops_member_select" ON shops;
CREATE POLICY "shops_member_select" ON shops FOR SELECT
  USING (auth.role() = 'service_role' OR public.is_shop_member(id));

DROP POLICY IF EXISTS "shops_create_own" ON shops;
CREATE POLICY "shops_create_own" ON shops FOR INSERT
  WITH CHECK (auth.role() = 'service_role' OR owner_email = auth.jwt() ->> 'email');

DROP POLICY IF EXISTS "shops_owner_update" ON shops;
CREATE POLICY "shops_owner_update" ON shops FOR UPDATE
  USING (auth.role() = 'service_role' OR public.is_shop_owner(id))
  WITH CHECK (auth.role() = 'service_role' OR public.is_shop_owner(id));

DROP POLICY IF EXISTS "shops_owner_delete" ON shops;
CREATE POLICY "shops_owner_delete" ON shops FOR DELETE
  USING (auth.role() = 'service_role' OR public.is_shop_owner(id));

-- Tenant tables: full access for members of that shop only.
DROP POLICY IF EXISTS "channel_connections_member_all" ON channel_connections;
CREATE POLICY "channel_connections_member_all" ON channel_connections FOR ALL
  USING (auth.role() = 'service_role' OR public.is_shop_member(shop_id))
  WITH CHECK (auth.role() = 'service_role' OR public.is_shop_member(shop_id));

DROP POLICY IF EXISTS "products_member_all" ON products;
CREATE POLICY "products_member_all" ON products FOR ALL
  USING (auth.role() = 'service_role' OR public.is_shop_member(shop_id))
  WITH CHECK (auth.role() = 'service_role' OR public.is_shop_member(shop_id));

DROP POLICY IF EXISTS "orders_member_all" ON orders;
CREATE POLICY "orders_member_all" ON orders FOR ALL
  USING (auth.role() = 'service_role' OR public.is_shop_member(shop_id))
  WITH CHECK (auth.role() = 'service_role' OR public.is_shop_member(shop_id));

-- shop_members: read own rows; owners read/manage all rows for their shops;
-- a user may insert their own owner row for a shop whose owner_email matches
-- (first-shop onboarding). Staff cannot self-join arbitrary shops.
DROP POLICY IF EXISTS "shop_members_read_own" ON shop_members;
CREATE POLICY "shop_members_read_own" ON shop_members FOR SELECT
  USING (auth.role() = 'service_role' OR user_id = auth.uid() OR public.is_shop_owner(shop_id));

DROP POLICY IF EXISTS "shop_members_owner_insert" ON shop_members;
CREATE POLICY "shop_members_owner_insert" ON shop_members FOR INSERT
  WITH CHECK (
    auth.role() = 'service_role'
    OR public.is_shop_owner(shop_id)
    OR (
      user_id = auth.uid() AND role = 'owner'
      AND EXISTS (
        SELECT 1 FROM public.shops
        WHERE id = shop_id AND owner_email = auth.jwt() ->> 'email'
      )
    )
  );

DROP POLICY IF EXISTS "shop_members_owner_update" ON shop_members;
CREATE POLICY "shop_members_owner_update" ON shop_members FOR UPDATE
  USING (auth.role() = 'service_role' OR public.is_shop_owner(shop_id))
  WITH CHECK (auth.role() = 'service_role' OR public.is_shop_owner(shop_id));

DROP POLICY IF EXISTS "shop_members_owner_delete" ON shop_members;
CREATE POLICY "shop_members_owner_delete" ON shop_members FOR DELETE
  USING (auth.role() = 'service_role' OR public.is_shop_owner(shop_id));
