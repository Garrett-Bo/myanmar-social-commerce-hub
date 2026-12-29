import { Order, OrderStatus, PaymentMethod, PlatformType, OrderItem } from '@/types';
import { createClient } from '@/lib/supabase/client';
const isSupabaseConfigured = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
);
import { db } from '@/lib/db';

/**
 * Phase 3 data layer: orders.
 * Real mode: Supabase scoped by shop_id + RLS. Demo mode: mock/db store.
 * Note DB platform allows 'manual' too; app type is facebook|tiktok, manual
 * rows are surfaced as 'facebook' until the app type widens (Phase 4).
 */

export type OrderRow = {
  id: string; shop_id: string; platform: string;
  customer_platform_id: string; customer_name: string; customer_phone: string;
  township: string; full_address: string; items: unknown;
  subtotal_mmk: number | string; delivery_fee_mmk: number | string;
  total_mmk: number | string; payment_method: string;
  payment_slip_url: string | null; status: string; created_at: string;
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
    createdAt: r.created_at,
  };
}

export async function listOrders(shopId: string): Promise<Order[]> {
  if (!isSupabaseConfigured) return db.getOrders(shopId); // demo fallback
  if (!shopId) return [];
  const supabase = createClient();
  const { data, error } = await supabase
    .from('orders').select('*').eq('shop_id', shopId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(`Failed to load orders: ${error.message}`);
  return (data as OrderRow[]).map(rowToOrder);
}

export async function updateOrderStatus(
  shopId: string, orderId: string, status: OrderStatus
): Promise<Order> {
  if (!isSupabaseConfigured) {
    const updated = await db.updateOrderStatus(shopId, orderId, status);
    if (!updated) throw new Error('Order not found');
    return updated;
  }
  const supabase = createClient();
  // Confirming goes through the atomic RPC (migration 004): status change +
  // stock decrement + audit row in one transaction, never negative stock.
  if (status === 'confirmed') {
    const { data, error } = await supabase.rpc('confirm_order', {
      p_order_id: orderId, p_shop_id: shopId,
    });
    if (error) throw new Error(`Failed to confirm order: ${error.message}`);
    return rowToOrder(data as OrderRow);
  }
  const { data, error } = await supabase
    .from('orders').update({ status })
    .eq('id', orderId).eq('shop_id', shopId).select('*').single();
  if (error) throw new Error(`Failed to update order: ${error.message}`);
  return rowToOrder(data as OrderRow);
}
