import { createClient } from '@/lib/supabase/client';
import type { PaymentSlip } from '@/types';

export const isSupabaseConfigured = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);

/** Exact-amount match against the order total. No tolerance: a slip for a
 *  different amount is a mismatch the seller must look at, never auto-pass. */
export function matchSlipAmount(
  amountMmk: number | null | undefined, orderTotalMmk: number | null | undefined,
): PaymentSlip['matchStatus'] {
  if (!amountMmk || !orderTotalMmk) return 'manual_review';
  return Math.round(amountMmk) === Math.round(orderTotalMmk) ? 'matched' : 'mismatch';
}

/** Store slip metadata only. The image is not persisted until the private
 *  `payment-slips` storage bucket exists (TODO in migration 007). */
export async function savePaymentSlip(
  slip: Omit<PaymentSlip, 'id' | 'createdAt'>, extracted?: Record<string, unknown>,
): Promise<PaymentSlip> {
  if (!isSupabaseConfigured) {
    return { ...slip, id: `demo-slip-${Date.now()}`, createdAt: new Date().toISOString() };
  }
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase.from('payment_slips').insert({
    shop_id: slip.shopId, order_id: slip.orderId ?? null,
    conversation_id: slip.conversationId ?? null, method: slip.method,
    amount_mmk: slip.amountMmk ?? null, sender_name: slip.senderName ?? null,
    sender_phone: slip.senderPhone ?? null, transaction_id: slip.transactionId ?? null,
    image_name: slip.imageName ?? null, extracted: extracted ?? {},
    source: slip.source, match_status: slip.matchStatus, status: slip.status,
    created_by: user?.id ?? null,
  }).select('*').single();
  if (error) {
    if ((error as any).code === '23505') {
      throw new Error('This transaction ID was already recorded for this shop — possible reused slip. Check before confirming.');
    }
    throw new Error(`Failed to save slip: ${error.message} (migration 007 run?)`);
  }
  return { ...slip, id: data.id, createdAt: data.created_at };
}

export async function setSlipStatus(slipId: string, status: PaymentSlip['status']): Promise<void> {
  if (!isSupabaseConfigured || slipId.startsWith('demo-')) return;
  const supabase = createClient();
  const { error } = await supabase.from('payment_slips').update({
    status, confirmed_at: status === 'confirmed' ? new Date().toISOString() : null,
    updated_at: new Date().toISOString(),
  }).eq('id', slipId);
  if (error) throw new Error(`Failed to update slip: ${error.message}`);
}
