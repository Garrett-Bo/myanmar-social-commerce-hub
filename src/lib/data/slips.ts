import 'server-only';

import { isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import { AuthError, requireShopMember } from '@/lib/auth/require';
import type { PaymentSlip } from '@/types';

/** True when DATABASE_URL is set (real mode, not demo). */
export const isRealDataConfigured = isDbConfigured();

/** Exact-amount match against the order total. No tolerance: a slip for a
 *  different amount is a mismatch the seller must look at, never auto-pass. */
export function matchSlipAmount(
  amountMmk: number | null | undefined, orderTotalMmk: number | null | undefined,
): PaymentSlip['matchStatus'] {
  if (!amountMmk || !orderTotalMmk) return 'manual_review';
  return Math.round(amountMmk) === Math.round(orderTotalMmk) ? 'matched' : 'mismatch';
}

/** Store slip metadata only — extracted data, never the screenshot image
 *  (the receiving account's own transaction record is the proof). */
export async function savePaymentSlip(
  slip: Omit<PaymentSlip, 'id' | 'createdAt'>, extracted?: Record<string, unknown>,
): Promise<PaymentSlip> {
  if (!isDbConfigured()) {
    return { ...slip, id: `demo-slip-${Date.now()}`, createdAt: new Date().toISOString() };
  }
  const { user } = await requireShopMember(slip.shopId);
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
  await query(
    `UPDATE payment_slips
        SET status = $3,
            confirmed_at = CASE WHEN $3 = 'confirmed' THEN now() ELSE NULL END,
            confirmed_by = CASE WHEN $3 = 'confirmed' THEN $4::uuid ELSE NULL END
      WHERE id = $1 AND shop_id = $2`,
    [slipId, slip.shop_id, status, user.id],
  );
}
