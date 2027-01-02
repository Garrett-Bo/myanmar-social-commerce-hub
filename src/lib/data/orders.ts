import 'server-only';

import type { Order, OrderStatus, PaymentMethod, PlatformType, OrderItem } from '@/types';
import { isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import { requireShopMember } from '@/lib/auth/require';
import { db } from '@/lib/db';

/**
 * Data layer: orders (server-only).
 * Real mode: membership check first, every query filters by shop_id.
 * Demo mode (no DATABASE_URL): mock/db store.
 * Note DB platform allows 'manual' too; app type is facebook|tiktok|manual.
 */

export type OrderRow = {
  id: string; shop_id: string; platform: string;
  customer_platform_id: string; customer_name: string; customer_phone: string;
  township: string; full_address: string; items: unknown;
  subtotal_mmk: number | string; delivery_fee_mmk: number | string;
  total_mmk: number | string; payment_method: string;
  payment_slip_url: string | null; status: string; created_at: string | Date;
  payment_type?: string | null;
};

export function rowToOrder(r: OrderRow): Order {
  return {
    id: r.id, shopId: r.shop_id,
    platform: (['facebook','tiktok','manual'].includes(r.platform) ? r.platform : 'manual') as PlatformType,
    customerPlatformId: r.customer_platform_id,
    customerName: r.customer_name, customerPhone: r.customer_phone,
    township: r.township, fullAddress: r.full_address,
    items: Array.isArray(r.items) ? (r.items as OrderItem[]) : [],
    subtotalMmk: Number(r.subtotal_mmk),
    deliveryFeeMmk: Number(r.delivery_fee_mmk),
    totalMmk: Number(r.total_mmk),
    paymentMethod: r.payment_method as PaymentMethod,
    paymentType: (r.payment_type === 'cod' || r.payment_type === 'prepaid')
      ? r.payment_type : (r.payment_method === 'cod' ? 'cod' : 'prepaid'),
    paymentSlipUrl: r.payment_slip_url ?? undefined,
    status: r.status as OrderStatus,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  };
}

const COLUMNS =
  'id, shop_id, platform, customer_platform_id, customer_name, customer_phone, township, full_address, items, subtotal_mmk, delivery_fee_mmk, total_mmk, payment_method, payment_type, payment_slip_url, status, created_at';

export async function listOrders(shopId: string): Promise<Order[]> {
  if (!isDbConfigured()) return db.getOrders(shopId); // demo fallback
  if (!shopId) return [];
  await requireShopMember(shopId);
  const rows = await query<OrderRow>(
    `SELECT ${COLUMNS} FROM orders WHERE shop_id = $1 ORDER BY created_at DESC`,
    [shopId],
  );
  return rows.map(rowToOrder);
}

export async function updateOrderStatus(
  shopId: string, orderId: string, status: OrderStatus
): Promise<Order> {
  if (!isDbConfigured()) {
    const updated = await db.updateOrderStatus(shopId, orderId, status);
    if (!updated) throw new Error('Order not found');
    return updated;
  }
  const { user } = await requireShopMember(shopId);
  // Confirming goes through the atomic confirm_order() function: status
  // change + stock decrement + audit row in one transaction, never negative
  // stock, and it re-checks membership for p_user_id inside the database.
  if (status === 'confirmed') {
    const row = await queryOne<OrderRow>(
      'SELECT * FROM confirm_order($1, $2, $3)',
      [orderId, shopId, user.id],
    );
    if (!row) throw new Error('Failed to confirm order: no row returned');
    return rowToOrder(row);
  }
  const row = await queryOne<OrderRow>(
    `UPDATE orders SET status = $3
      WHERE id = $1 AND shop_id = $2
      RETURNING ${COLUMNS}`,
    [orderId, shopId, status],
  );
  if (!row) throw new Error('Order not found');
  return rowToOrder(row);
}
