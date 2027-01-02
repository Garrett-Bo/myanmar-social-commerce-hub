import 'server-only';

import type { Order, OrderStatus, PaymentMethod, PlatformType, OrderItem } from '@/types';
import { isDbConfigured, query, queryOne, withTransaction } from '@/lib/db/postgres';
import { AuthError, requireShopMember } from '@/lib/auth/require';
import {
  bulkStatusAllowed, canTransitionOrder, orderStatusNeedsOwner, type PageParams,
} from '@/lib/enhancements';
import { demoDb as db } from '@/lib/demo/demo-db';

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
  conversation_id?: string | null;
  refund_status?: string | null; refund_amount_mmk?: number | string | null;
  refund_reason?: string | null; delivered_at?: string | Date | null;
  returned_at?: string | Date | null; cancelled_at?: string | Date | null;
  cod_collected_at?: string | Date | null;
  cod_collected_amount_mmk?: number | string | null;
  rider_id?: string | null; rider_name?: string | null;
  notes?: string | null; is_test?: boolean | null;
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
    conversationId: r.conversation_id ?? undefined,
    refundStatus: (r.refund_status as Order['refundStatus']) ?? 'none',
    refundAmountMmk: r.refund_amount_mmk == null ? undefined : Number(r.refund_amount_mmk),
    refundReason: r.refund_reason ?? undefined,
    deliveredAt: r.delivered_at ? String(r.delivered_at instanceof Date ? r.delivered_at.toISOString() : r.delivered_at) : undefined,
    returnedAt: r.returned_at ? String(r.returned_at instanceof Date ? r.returned_at.toISOString() : r.returned_at) : undefined,
    cancelledAt: r.cancelled_at ? String(r.cancelled_at instanceof Date ? r.cancelled_at.toISOString() : r.cancelled_at) : undefined,
    codCollectedAt: r.cod_collected_at ? String(r.cod_collected_at instanceof Date ? r.cod_collected_at.toISOString() : r.cod_collected_at) : undefined,
    codCollectedAmountMmk: r.cod_collected_amount_mmk == null ? undefined : Number(r.cod_collected_amount_mmk),
    riderId: r.rider_id ?? undefined,
    riderName: r.rider_name ?? undefined,
    notes: r.notes ?? undefined,
    isTest: r.is_test ?? false,
  };
}

const COLUMNS =
  'id, shop_id, platform, customer_platform_id, customer_name, customer_phone, township, full_address, items, subtotal_mmk, delivery_fee_mmk, total_mmk, payment_method, payment_type, payment_slip_url, status, created_at, conversation_id, refund_status, refund_amount_mmk, refund_reason, delivered_at, returned_at, cancelled_at, cod_collected_at, cod_collected_amount_mmk, rider_id, notes, is_test';
// Rider name is joined where lists are read; single-row RETURNING uses COLUMNS.
const LIST_COLUMNS = COLUMNS.split(', ').map((c) => `o.${c}`).join(', ') + ', r.name AS rider_name';

export interface ListOrdersOptions {
  page?: PageParams; search?: string; status?: string; platform?: string;
  paymentMethod?: string; from?: string; to?: string; riderId?: string;
}

export async function listOrdersPage(
  shopId: string, opts: ListOrdersOptions = {},
): Promise<{ orders: Order[]; total: number }> {
  if (!isDbConfigured()) {
    let all = await db.getOrders(shopId); // demo fallback, labelled in UI
    if (opts.status) all = all.filter((o) => o.status === opts.status);
    if (opts.search) {
      const q = opts.search.toLowerCase();
      all = all.filter((o) => [o.customerName, o.customerPhone, o.township, o.id]
        .join(' ').toLowerCase().includes(q));
    }
    const total = all.length;
    const page = opts.page ?? { limit: 50, offset: 0 };
    return { orders: all.slice(page.offset, page.offset + page.limit), total };
  }
  if (!shopId) return { orders: [], total: 0 };
  await requireShopMember(shopId);
  const where: string[] = ['o.shop_id = $1'];
  const params: unknown[] = [shopId];
  const add = (clause: string, value: unknown) => {
    params.push(value); where.push(clause.replace('?', `$${params.length}`));
  };
  if (opts.status) add('o.status = ?', opts.status);
  if (opts.platform) add('o.platform = ?', opts.platform);
  if (opts.paymentMethod) add('o.payment_method = ?', opts.paymentMethod);
  if (opts.riderId) add('o.rider_id = ?::uuid', opts.riderId);
  if (opts.from) add('o.created_at >= ?::timestamptz', opts.from);
  if (opts.to) add('o.created_at < ?::timestamptz', opts.to);
  if (opts.search) {
    add(`(o.customer_name ILIKE ? OR o.customer_phone ILIKE ?
          OR o.township ILIKE ? OR o.id::text ILIKE ?)`,
        `%${opts.search}%`);
    // Reuse the same placeholder for all four ILIKEs.
    const ph = `$${params.length}`;
    where[where.length - 1] = where[where.length - 1].replaceAll('?', ph);
  }
  const page = opts.page ?? { limit: 50, offset: 0 };
  const countRow = await queryOne<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM orders o WHERE ${where.join(' AND ')}`, params);
  const rows = await query<OrderRow>(
    `SELECT ${LIST_COLUMNS} FROM orders o
       LEFT JOIN riders r ON r.id = o.rider_id
      WHERE ${where.join(' AND ')}
      ORDER BY o.created_at DESC, o.id DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, page.limit, page.offset]);
  return { orders: rows.map(rowToOrder), total: countRow?.total ?? 0 };
}

export async function listOrders(shopId: string): Promise<Order[]> {
  return (await listOrdersPage(shopId, { page: { limit: 200, offset: 0 } })).orders;
}

export async function updateOrderStatus(
  shopId: string, orderId: string, status: OrderStatus
): Promise<Order> {
  if (!isDbConfigured()) {
    const updated = await db.updateOrderStatus(shopId, orderId, status);
    if (!updated) throw new Error('Order not found');
    return updated;
  }
  const { user, role } = await requireShopMember(shopId);
  // Money decisions are owner-only: confirm (stock + payment accepted),
  // cancel and return. Staff can ship / mark delivered.
  if (orderStatusNeedsOwner(status) && role !== 'owner') {
    throw new AuthError(403, 'Only the shop owner can confirm, cancel or return orders.');
  }
  const current = await queryOne<{ status: string }>(
    'SELECT status FROM orders WHERE id = $1 AND shop_id = $2', [orderId, shopId]);
  if (!current) throw new Error('Order not found');
  if (!canTransitionOrder(current.status, status)) {
    throw new AuthError(409,
      `Order is ${current.status}; it cannot move to ${status}.`);
  }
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
  const stamp = status === 'delivered' ? ', delivered_at = COALESCE(delivered_at, now())'
    : status === 'returned' ? ', returned_at = COALESCE(returned_at, now())'
    : status === 'cancelled' ? ', cancelled_at = COALESCE(cancelled_at, now())' : '';
  const row = await queryOne<OrderRow>(
    `UPDATE orders SET status = $3${stamp}
      WHERE id = $1 AND shop_id = $2
      RETURNING ${COLUMNS}`,
    [orderId, shopId, status],
  );
  if (!row) throw new Error('Order not found');
  await query(
    `INSERT INTO order_status_audit (order_id, shop_id, from_status, to_status, changed_by)
     VALUES ($1, $2, $3, $4, $5)`,
    [orderId, shopId, current.status, status, user.id]).catch(() => undefined);
  return rowToOrder(row);
}

/** Manual order (23): same DB-repriced path as chat orders, platform
 *  'manual'. Delivery fee: shop fee row wins, else the entered fee. */
export async function createManualOrder(shopId: string, input: {
  customerName: string; customerPhone: string; township: string;
  fullAddress?: string; items: { productId: string; quantity: number }[];
  paymentMethod: PaymentMethod; deliveryFeeMmk?: number; isTest?: boolean;
}): Promise<Order> {
  await requireShopMember(shopId);
  const { order } = await createChatOrder(shopId, {
    platform: 'manual',
    customerPlatformId: `manual:${input.customerPhone.trim()}`,
    customerName: input.customerName, customerPhone: input.customerPhone,
    township: input.township, fullAddress: input.fullAddress ?? input.township,
    items: input.items, paymentMethod: input.paymentMethod,
    fallbackDeliveryFeeMmk: Math.max(0, input.deliveryFeeMmk ?? 0),
  });
  if (input.isTest) {
    await query('UPDATE orders SET is_test = true WHERE id = $1 AND shop_id = $2',
      [order.id, shopId]);
    await query('UPDATE shops SET onboarding_test_order_at = now() WHERE id = $1', [shopId])
      .catch(() => undefined);
    return { ...order, isTest: true };
  }
  return order;
}

export interface OrderEdit {
  customerName?: string; customerPhone?: string; township?: string;
  fullAddress?: string; notes?: string; riderId?: string | null;
  deliveryFeeMmk?: number; paymentMethod?: PaymentMethod;
  refundStatus?: string; refundAmountMmk?: number; refundReason?: string;
  codCollectedAmountMmk?: number;
}

/** Edit order (23/26). Contact/address/notes/rider: any member.
 *  Money fields (delivery fee, payment method, refund, COD collected):
 *  owner only. Total is recomputed server-side from subtotal + fee. */
export async function editOrder(
  shopId: string, orderId: string, edit: OrderEdit,
): Promise<Order> {
  if (!isDbConfigured()) throw new AuthError(503, 'Demo mode: order editing needs a configured database.');
  const { role } = await requireShopMember(shopId);
  // Recording cash actually collected on delivery is an operational
  // record any member/rider can make; pricing/refund decisions stay owner.
  const moneyTouched = edit.deliveryFeeMmk !== undefined || edit.paymentMethod !== undefined
    || edit.refundStatus !== undefined || edit.refundAmountMmk !== undefined;
  if (moneyTouched && role !== 'owner') {
    throw new AuthError(403, 'Only the shop owner can change payment or refund amounts.');
  }
  if (edit.refundStatus !== undefined
    && !['none', 'pending', 'refunded', 'rejected'].includes(edit.refundStatus)) {
    throw new AuthError(400, 'refundStatus must be none, pending, refunded or rejected.');
  }
  if (edit.riderId) {
    const rider = await queryOne<{ id: string }>(
      'SELECT id FROM riders WHERE id = $1 AND shop_id = $2 AND is_active = true',
      [edit.riderId, shopId]);
    if (!rider) throw new Error('Rider not found for this shop');
  }
  const sets: string[] = []; const params: unknown[] = [orderId, shopId];
  const set = (col: string, value: unknown, cast = '') => {
    params.push(value); sets.push(`${col} = $${params.length}${cast}`);
  };
  if (edit.customerName !== undefined) set('customer_name', edit.customerName.slice(0, 200));
  if (edit.customerPhone !== undefined) set('customer_phone', edit.customerPhone.slice(0, 40));
  if (edit.township !== undefined) set('township', edit.township.slice(0, 120));
  if (edit.fullAddress !== undefined) set('full_address', edit.fullAddress.slice(0, 500));
  if (edit.notes !== undefined) set('notes', edit.notes.slice(0, 1000) || null);
  if (edit.riderId !== undefined) set('rider_id', edit.riderId, '::uuid');
  if (edit.paymentMethod !== undefined) {
    set('payment_method', edit.paymentMethod);
    set('payment_type', edit.paymentMethod === 'cod' ? 'cod' : 'prepaid');
  }
  if (edit.deliveryFeeMmk !== undefined) {
    const fee = Math.max(0, Math.round(edit.deliveryFeeMmk));
    set('delivery_fee_mmk', fee);
    sets.push(`total_mmk = subtotal_mmk + $${params.length}`);
  }
  if (edit.refundStatus !== undefined) set('refund_status', edit.refundStatus);
  if (edit.refundAmountMmk !== undefined) {
    set('refund_amount_mmk', Math.max(0, Math.round(edit.refundAmountMmk)));
  }
  if (edit.refundReason !== undefined) set('refund_reason', edit.refundReason.slice(0, 500) || null);
  if (edit.codCollectedAmountMmk !== undefined) {
    set('cod_collected_amount_mmk', Math.max(0, Math.round(edit.codCollectedAmountMmk)));
    sets.push('cod_collected_at = now()');
  }
  if (sets.length === 0) throw new AuthError(400, 'Nothing to update.');
  const row = await queryOne<OrderRow>(
    `UPDATE orders SET ${sets.join(', ')} WHERE id = $1 AND shop_id = $2
     RETURNING ${COLUMNS}`, params);
  if (!row) throw new Error('Order not found');
  return rowToOrder(row);
}

/** Bulk shipped/delivered only (23): each order still passes the
 *  transition graph; failures are reported per order, not hidden. */
export async function bulkUpdateOrderStatus(
  shopId: string, orderIds: string[], status: OrderStatus,
): Promise<{ updated: string[]; failed: { id: string; error: string }[] }> {
  if (!bulkStatusAllowed(status)) {
    throw new AuthError(400, 'Bulk update only supports shipped or delivered. Confirm, cancel and return one by one.');
  }
  await requireShopMember(shopId);
  const updated: string[] = []; const failed: { id: string; error: string }[] = [];
  for (const id of orderIds.slice(0, 100)) {
    try { await updateOrderStatus(shopId, id, status); updated.push(id); }
    catch (err) { failed.push({ id, error: err instanceof Error ? err.message : 'Failed' }); }
  }
  return { updated, failed };
}

/** Order detail + audit trail + slip balance inputs (23/24). */
export async function getOrderDetail(shopId: string, orderId: string) {
  if (!isDbConfigured()) throw new AuthError(503, 'Demo mode: order detail needs a configured database.');
  await requireShopMember(shopId);
  const row = await queryOne<OrderRow>(
    `SELECT ${LIST_COLUMNS} FROM orders o LEFT JOIN riders r ON r.id = o.rider_id
      WHERE o.id = $1 AND o.shop_id = $2`, [orderId, shopId]);
  if (!row) throw new Error('Order not found');
  const [audit, slips] = await Promise.all([
    query(`SELECT from_status, to_status, changed_by, created_at
             FROM order_status_audit WHERE order_id = $1 AND shop_id = $2
            ORDER BY created_at ASC`, [orderId, shopId]),
    query(`SELECT id, method, amount_mmk, sender_name, sender_phone,
                  transaction_id, match_status, status, reject_reason,
                  requested_new_at, created_at
             FROM payment_slips WHERE order_id = $1 AND shop_id = $2
            ORDER BY created_at DESC`, [orderId, shopId]),
  ]);
  return { order: rowToOrder(row), audit, slips };
}

/**

 * Chat/webhook order creation (real mode only).
 *
 * Tenancy contract: `shopId` must already be resolved by the caller from a
 * trusted source — the channel_connections row for a signature-verified
 * webhook, or a session user who passed requireShopMember for chat. It must
 * never come from a webhook/chat payload. This function therefore does not
 * re-check membership (webhooks have no user session); it scopes every query
 * by shopId and re-reads product price/name/stock and the township delivery
 * fee from Postgres, so agent-extracted prices are never trusted either.
 *
 * Stock/confirm flow: the order is created pending (COD ->
 * 'pending_approval', prepaid -> 'pending_slip') WITHOUT decrementing stock.
 * Stock is decremented exactly once by confirm_order() when the seller
 * confirms; re-confirming is idempotent there. Creation only checks that
 * current stock covers the quantity — pending orders do not reserve stock,
 * so confirm can still fail with insufficient stock if another order took it.
 *
 * Idempotency: when idempotencyKey is supplied (webhook platform message id
 * / chat client key), a retry returns the original order with created=false
 * instead of inserting a duplicate (unique partial index in db/schema.sql).
 */
export interface ChatOrderInput {
  platform: PlatformType;
  customerPlatformId: string;
  customerName: string;
  customerPhone: string;
  township: string;
  fullAddress: string;
  items: { productId: string; quantity: number }[];
  paymentMethod: PaymentMethod;
  conversationId?: string;
  idempotencyKey?: string;
  /** Built-in township-matrix fee, used only when the shop has no active
   *  delivery_fees row for the township. */
  fallbackDeliveryFeeMmk: number;
  fallbackCodAvailable?: boolean;
}

export type ChatOrderErrorCode =
  | 'insufficient_stock' | 'product_not_found' | 'cod_not_available' | 'invalid_order';

export class ChatOrderError extends Error {
  code: ChatOrderErrorCode;
  productName?: string;
  availableQty?: number;
  requestedQty?: number;
  constructor(code: ChatOrderErrorCode, message: string,
              details?: { productName?: string; availableQty?: number; requestedQty?: number }) {
    super(message);
    this.code = code;
    this.productName = details?.productName;
    this.availableQty = details?.availableQty;
    this.requestedQty = details?.requestedQty;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CREATE_COLUMNS = COLUMNS;

export async function createChatOrder(
  shopId: string,
  input: ChatOrderInput,
): Promise<{ order: Order; created: boolean }> {
  if (!isDbConfigured()) {
    throw new ChatOrderError('invalid_order',
      'createChatOrder requires DATABASE_URL (real mode); demo mode uses the labelled mock store.');
  }
  if (!shopId || !UUID_RE.test(shopId)) {
    throw new ChatOrderError('invalid_order', 'A resolved shop id is required to create an order.');
  }
  if (!['facebook', 'tiktok', 'manual'].includes(input.platform)) {
    throw new ChatOrderError('invalid_order', `Unsupported order platform: ${input.platform}`);
  }
  if (!['kpay', 'wavepay', 'cod', 'cbpay', 'ayapay'].includes(input.paymentMethod)) {
    throw new ChatOrderError('invalid_order', `Unsupported payment method: ${input.paymentMethod}`);
  }
  const customerName = input.customerName?.trim() || 'Customer';
  const customerPhone = input.customerPhone?.trim();
  const township = input.township?.trim();
  if (!customerPhone || !township) {
    throw new ChatOrderError('invalid_order', 'Customer phone and township are required to create an order.');
  }
  // Aggregate duplicate product lines so the stock check sees the full qty.
  const qtyByProduct = new Map<string, number>();
  for (const item of input.items ?? []) {
    const qty = Math.floor(item.quantity);
    if (!item.productId || !UUID_RE.test(item.productId) || !(qty >= 1 && qty <= 999)) {
      throw new ChatOrderError('product_not_found',
        'An ordered product is not part of this shop catalogue.');
    }
    qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) ?? 0) + qty);
  }
  if (qtyByProduct.size === 0) {
    throw new ChatOrderError('invalid_order', 'An order needs at least one item.');
  }
  const idempotencyKey = input.idempotencyKey?.trim().slice(0, 200) || null;
  const status: OrderStatus = input.paymentMethod === 'cod' ? 'pending_approval' : 'pending_slip';

  return withTransaction(async (client) => {
    if (idempotencyKey) {
      const existing = await client.query<OrderRow>(
        `SELECT ${CREATE_COLUMNS} FROM orders
          WHERE shop_id = $1 AND idempotency_key = $2`,
        [shopId, idempotencyKey],
      );
      if (existing.rows[0]) return { order: rowToOrder(existing.rows[0]), created: false };
    }

    // Lock this shop's product rows; price/name/stock come from Postgres,
    // never from the agent draft. Products from another shop simply do not
    // match shop_id and are rejected below.
    const productIds = [...qtyByProduct.keys()];
    const productResult = await client.query<{
      id: string; name_mm: string; price_mmk: number | string;
      stock_quantity: number; is_available: boolean;
    }>(
      `SELECT id, name_mm, price_mmk, stock_quantity, is_available
         FROM products
        WHERE shop_id = $1 AND id = ANY($2::uuid[])
        FOR UPDATE`,
      [shopId, productIds],
    );
    const productById = new Map(productResult.rows.map((r) => [r.id, r]));
    const items: OrderItem[] = [];
    let subtotalMmk = 0;
    for (const [productId, quantity] of qtyByProduct) {
      const product = productById.get(productId);
      if (!product || !product.is_available) {
        throw new ChatOrderError('product_not_found',
          'An ordered product is not available in this shop.');
      }
      if (product.stock_quantity < quantity) {
        throw new ChatOrderError('insufficient_stock',
          `Insufficient stock for ${product.name_mm}.`,
          { productName: product.name_mm, availableQty: product.stock_quantity, requestedQty: quantity });
      }
      const priceMmk = Number(product.price_mmk);
      items.push({ productId, name: product.name_mm, quantity, priceMmk });
      subtotalMmk += priceMmk * quantity;
    }

    // Per-shop delivery fee wins over the built-in township matrix.
    const feeResult = await client.query<{ fee_mmk: number | string; cod_available: boolean }>(
      `SELECT fee_mmk, cod_available FROM delivery_fees
        WHERE shop_id = $1 AND lower(township) = lower($2) AND is_active = true
        LIMIT 1`,
      [shopId, township],
    );
    const feeRow = feeResult.rows[0];
    const deliveryFeeMmk = feeRow ? Number(feeRow.fee_mmk) : Math.max(0, input.fallbackDeliveryFeeMmk || 0);
    const codAvailable = feeRow ? feeRow.cod_available : input.fallbackCodAvailable !== false;
    if (input.paymentMethod === 'cod' && !codAvailable) {
      throw new ChatOrderError('cod_not_available',
        `Cash on delivery is not available for ${township}; prepaid payment is required.`);
    }

    // Conversation linkage is verified against this shop; an unknown or
    // cross-shop conversation id is dropped, never trusted or fatal.
    let conversationId: string | null = null;
    if (input.conversationId && UUID_RE.test(input.conversationId)) {
      const conv = await client.query<{ id: string }>(
        'SELECT id FROM conversations WHERE id = $1 AND shop_id = $2',
        [input.conversationId, shopId],
      );
      conversationId = conv.rows[0]?.id ?? null;
    }

    const inserted = await client.query<OrderRow>(
      `INSERT INTO orders
         (shop_id, platform, customer_platform_id, customer_name, customer_phone,
          township, full_address, items, subtotal_mmk, delivery_fee_mmk, total_mmk,
          payment_method, payment_type, status, conversation_id, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14, $15, $16)
       ON CONFLICT (shop_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
       RETURNING ${CREATE_COLUMNS}`,
      [
        shopId, input.platform,
        input.customerPlatformId?.trim() || 'unknown_customer',
        customerName, customerPhone, township,
        input.fullAddress?.trim() || township,
        JSON.stringify(items), subtotalMmk, deliveryFeeMmk, subtotalMmk + deliveryFeeMmk,
        input.paymentMethod, input.paymentMethod === 'cod' ? 'cod' : 'prepaid',
        status, conversationId, idempotencyKey,
      ],
    );
    if (!inserted.rows[0]) {
      // Lost a race with a concurrent retry carrying the same key.
      if (idempotencyKey) {
        const existing = await client.query<OrderRow>(
          `SELECT ${CREATE_COLUMNS} FROM orders
            WHERE shop_id = $1 AND idempotency_key = $2`,
          [shopId, idempotencyKey],
        );
        if (existing.rows[0]) return { order: rowToOrder(existing.rows[0]), created: false };
      }
      throw new ChatOrderError('invalid_order', 'Failed to create order: no row returned.');
    }
    const order = rowToOrder(inserted.rows[0]);
    await client.query(
      `INSERT INTO order_status_audit (order_id, shop_id, from_status, to_status, changed_by)
       VALUES ($1, $2, NULL, $3, NULL)`,
      [order.id, shopId, status],
    );
    return { order, created: true };
  });
}
