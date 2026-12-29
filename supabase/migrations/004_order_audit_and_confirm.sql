-- Phase 3: order status audit + atomic confirm (stock decrement, no negatives).
-- Run after 001, 002, 003.

CREATE TABLE IF NOT EXISTS order_status_audit (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    from_status TEXT,
    to_status TEXT NOT NULL,
    changed_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE order_status_audit ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS order_audit_member_read ON order_status_audit;
CREATE POLICY order_audit_member_read ON order_status_audit
    FOR SELECT USING (is_shop_member(shop_id));
-- Inserts happen via confirm_order() / service role only; no client insert policy.

CREATE OR REPLACE FUNCTION confirm_order(p_order_id UUID, p_shop_id UUID)
RETURNS orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_order orders;
    v_item JSONB;
    v_updated INT;
BEGIN
    IF NOT is_shop_member(p_shop_id) THEN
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
    VALUES (p_order_id, p_shop_id, NULL, 'confirmed', auth.uid());

    RETURN v_order;
END;
$$;
REVOKE ALL ON FUNCTION confirm_order(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION confirm_order(UUID, UUID) TO authenticated;
