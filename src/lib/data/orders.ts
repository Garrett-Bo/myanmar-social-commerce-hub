import 'server-only';

import type { Order, OrderStatus, PaymentMethod, PlatformType, OrderItem } from '@/types';
import { isDbConfigured, query, queryOne, withTransaction } from '@/lib/db/postgres';
import { AuthError, requireShopMember } from '@/lib/auth/require';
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
  conversation_id?: string | null;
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
  const { user, role } = await requireShopMember(shopId);
  // Money decisions are owner-only: confirming (stock + payment accepted)
  // and cancelling. Staff can still mark shipped / pending states.
  if ((status === 'confirmed' || status === 'cancelled') && role !== 'owner') {
    throw new AuthError(403, 'Only the shop owner can confirm or cancel orders.');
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
  const row = await queryOne<OrderRow>(
    `UPDATE orders SET status = $3
      WHERE id = $1 AND shop_id = $2
      RETURNING ${COLUMNS}`,
    [orderId, shopId, status],
  );
  if (!row) throw new Error('Order not found');
  return rowToOrder(row);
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
const CREATE_COLUMNS = `${COLUMNS}, conversation_id`;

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
