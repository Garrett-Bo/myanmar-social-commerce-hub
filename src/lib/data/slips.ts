import 'server-only';

import { isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import { AuthError, requireShopMember } from '@/lib/auth/require';
import type { PaymentSlip } from '@/types';
import { matchSlipAmount as matchSlipAmountPure, slipBalance } from '@/lib/enhancements';

/** True when DATABASE_URL is set (real mode, not demo). */
export const isRealDataConfigured = isDbConfigured();

/** Exact-amount match against the order total (pure logic in
 *  src/lib/enhancements.ts so unit tests can import it without
 *  server-only). No tolerance. */
export const matchSlipAmount = matchSlipAmountPure;

/** Store slip metadata only — extracted data, never the screenshot image
 *  (the receiving account's own transaction record is the proof). */
export async function savePaymentSlip(
  slip: Omit<PaymentSlip, 'id' | 'createdAt'>, extracted?: Record<string, unknown>,
): Promise<PaymentSlip> {
  if (!isDbConfigured()) {
    return { ...slip, id: `demo-slip-${Date.now()}`, createdAt: new Date().toISOString() };
  }
  const { user, role } = await requireShopMember(slip.shopId);
  // Confirming/rejecting is a money decision (owner only) on every path,
  // including saving a slip already marked confirmed.
  if ((slip.status === 'confirmed' || slip.status === 'rejected') && role !== 'owner') {
    throw new AuthError(403, 'Only the shop owner can confirm or reject payment slips.');
  }
  // A linked order/conversation must belong to this shop, not another one.
  if (slip.orderId) {
    const order = await queryOne<{ id: string }>(
      'SELECT id FROM orders WHERE id = $1 AND shop_id = $2',
      [slip.orderId, slip.shopId],
    );
    if (!order) throw new Error('Order not found for this shop');
  }
  if (slip.conversationId) {
    const conv = await queryOne<{ id: string }>(
      'SELECT id FROM conversations WHERE id = $1 AND shop_id = $2',
      [slip.conversationId, slip.shopId],
    );
    if (!conv) throw new Error('Conversation not found for this shop');
  }
  try {
    const row = await queryOne<{ id: string; created_at: string | Date }>(
      `INSERT INTO payment_slips
         (shop_id, order_id, conversation_id, method, amount_mmk, sender_name,
          sender_phone, transaction_id, image_name, extracted, source,
          match_status, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14)
       RETURNING id, created_at`,
      [
        slip.shopId, slip.orderId ?? null, slip.conversationId ?? null,
        slip.method, slip.amountMmk ?? null, slip.senderName ?? null,
        slip.senderPhone ?? null, slip.transactionId ?? null,
        slip.imageName ?? null, JSON.stringify(extracted ?? {}),
        slip.source, slip.matchStatus, slip.status, user.id,
      ],
    );
    if (!row) throw new Error('Failed to save slip: no row returned');
    return {
      ...slip, id: row.id,
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    };
  } catch (err) {
    if ((err as { code?: string })?.code === '23505') {
      throw new Error('This transaction ID was already recorded for this shop — possible reused slip. Check before confirming.');
    }
    throw err;
  }
}

export async function setSlipStatus(
  slipId: string, status: PaymentSlip['status'], shopId?: string,
  rejectReason?: string,
): Promise<void> {
  if (!isDbConfigured() || slipId.startsWith('demo-')) return;
  // Resolve the slip's shop (id only, no slip content), then require
  // membership. If the caller passes shopId it must match the slip's shop.
  const slip = await queryOne<{ shop_id: string }>(
    'SELECT shop_id FROM payment_slips WHERE id = $1',
    [slipId],
  );
  if (!slip) throw new Error('Slip not found');
  if (shopId && shopId !== slip.shop_id) throw new Error('Slip not found for this shop');
  const { user, role } = await requireShopMember(slip.shop_id);
  // Confirming/rejecting a payment slip is a money decision: owner only.
  // Staff can still record slips (savePaymentSlip) for owner review.
  if ((status === 'confirmed' || status === 'rejected') && role !== 'owner') {
    throw new AuthError(403, 'Only the shop owner can confirm or reject payment slips.');
  }
  if (status === 'rejected' && !rejectReason?.trim()) {
    throw new AuthError(400, 'Give a reject reason so the customer knows what to fix.');
  }
  const updated = await queryOne<{ order_id: string | null; amount_mmk: number | string | null }>(
    `UPDATE payment_slips
        SET status = $3,
            confirmed_at = CASE WHEN $3 = 'confirmed' THEN now() ELSE NULL END,
            confirmed_by = CASE WHEN $3 = 'confirmed' THEN $4::uuid ELSE NULL END,
            reject_reason = CASE WHEN $3 = 'rejected' THEN $5 ELSE reject_reason END
      WHERE id = $1 AND shop_id = $2
      RETURNING order_id, amount_mmk`,
    [slipId, slip.shop_id, status, user.id, rejectReason?.slice(0, 500) ?? null],
  );
  await query(
    `INSERT INTO payment_slip_events
       (shop_id, slip_id, order_id, event_type, detail, amount_mmk, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [slip.shop_id, slipId, updated?.order_id ?? null,
     status === 'confirmed' ? 'confirmed' : status === 'rejected' ? 'rejected' : 'recorded',
     rejectReason?.slice(0, 500) ?? null,
     updated?.amount_mmk ?? null, user.id]).catch(() => undefined);
}

/** Slip list + balance for an order (24). Confirmed slips count as paid;
 *  partial payments leave a balance due, overpayment is flagged, never
 *  silently absorbed. Data only — no image is stored or returned. */
export async function listOrderSlips(shopId: string, orderId: string) {
  if (!isDbConfigured()) return { slips: [], events: [], balance: null, demo: true };
  await requireShopMember(shopId);
  const order = await queryOne<{ total_mmk: number | string }>(
    'SELECT total_mmk FROM orders WHERE id = $1 AND shop_id = $2', [orderId, shopId]);
  if (!order) throw new Error('Order not found for this shop');
  const [slips, events] = await Promise.all([
    query<{ id: string; method: string; amount_mmk: number | string | null;
            sender_name: string | null; sender_phone: string | null;
            transaction_id: string | null; match_status: string; status: string;
            reject_reason: string | null; requested_new_at: string | Date | null;
            created_at: string | Date }>(
      `SELECT id, method, amount_mmk, sender_name, sender_phone, transaction_id,
              match_status, status, reject_reason, requested_new_at, created_at
         FROM payment_slips WHERE shop_id = $1 AND order_id = $2
        ORDER BY created_at DESC`, [shopId, orderId]),
    query(
      `SELECT id, slip_id, event_type, detail, amount_mmk, created_at
         FROM payment_slip_events WHERE shop_id = $1 AND order_id = $2
        ORDER BY created_at DESC LIMIT 50`, [shopId, orderId]),
  ]);
  const balance = slipBalance(Number(order.total_mmk),
    slips.map((x) => ({ amountMmk: x.amount_mmk == null ? null : Number(x.amount_mmk), status: x.status })));
  return { slips, events, balance, demo: false };
}

/** Request a new slip (24): records the request + returns the message to
 *  send the customer. Sending itself goes through the normal inbox reply
 *  path so a channel failure is never hidden. Owner or staff may ask. */
export async function requestNewSlip(input: {
  shopId: string; orderId?: string; conversationId?: string;
  slipId?: string; reason?: string;
}): Promise<{ message: string }> {
  if (!isDbConfigured()) {
    return { message: 'Demo mode: slip requests need a configured database.' };
  }
  const { user } = await requireShopMember(input.shopId);
  const reason = input.reason?.trim().slice(0, 500);
  if (input.slipId) {
    await query(
      `UPDATE payment_slips SET requested_new_at = now()
        WHERE id = $1 AND shop_id = $2`, [input.slipId, input.shopId]);
  }
  await query(
    `INSERT INTO payment_slip_events
       (shop_id, slip_id, order_id, conversation_id, event_type, detail, created_by)
     VALUES ($1, $2, $3, $4, 'new_slip_requested', $5, $6)`,
    [input.shopId, input.slipId ?? null, input.orderId ?? null,
     input.conversationId ?? null, reason ?? null, user.id]);
  return {
    message: reason
      ? `ငွေလွှဲစလစ် အသစ်ပြန်ပို့ပေးပါရှင့်။ အကြောင်းရင်း: ${reason} (Please send a new payment slip. Reason: ${reason})`
      : 'ငွေလွှဲစလစ် အသစ်ပြန်ပို့ပေးပါရှင့်။ (Please send a new payment slip screenshot.)',
  };
}
