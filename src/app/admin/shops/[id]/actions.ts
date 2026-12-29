'use server';
import { revalidatePath } from 'next/cache';
import { requireAdmin, audit, isSupabaseReal } from '@/lib/admin';
import { createAdminClient } from '@/lib/supabase/server';
import { PRICING } from '@/lib/pricing';

async function guard(shopId: string) {
  const admin = await requireAdmin();
  if (!admin) throw new Error('Not an admin');
  return admin;
}
async function upsertSub(shopId: string, patch: object) {
  if (!isSupabaseReal) return;
  const { error } = await createAdminClient().from('shop_subscriptions')
    .upsert({ shop_id: shopId, ...patch, updated_at: new Date().toISOString() }, { onConflict: 'shop_id' });
  if (error) throw new Error(error.message);
}
export async function setStatus(shopId: string, status: string) {
  const admin = await guard(shopId);
  await upsertSub(shopId, { status });
  await audit(admin, `subscription.${status}`, shopId, {});
  revalidatePath(`/admin/shops/${shopId}`); revalidatePath('/admin');
}
export async function extendTrial(shopId: string) {
  const admin = await guard(shopId);
  const end = new Date(Date.now() + 14 * 864e5).toISOString();
  await upsertSub(shopId, { status: 'trial', trial_ends_at: end, current_period_end: end });
  await audit(admin, 'trial.extend_14d', shopId, { end });
  revalidatePath(`/admin/shops/${shopId}`);
}
export async function grantTopup(shopId: string) {
  const admin = await guard(shopId);
  if (isSupabaseReal) {
    const { error } = await createAdminClient().from('ai_topups').insert({
      shop_id: shopId, replies: PRICING.topupReplies, amount_mmk: PRICING.topupPrice, granted_by: admin });
    if (error) throw new Error(error.message);
  }
  await audit(admin, 'ai_topup.grant', shopId, { replies: PRICING.topupReplies });
  revalidatePath(`/admin/shops/${shopId}`);
}
export async function recordPayment(shopId: string, formData: FormData) {
  const admin = await guard(shopId);
  const amount = Number(formData.get('amount') || 0);
  const method = String(formData.get('method') || 'kpay');
  const period = String(formData.get('period') || '');
  if (isSupabaseReal && amount > 0) {
    const { error } = await createAdminClient().from('payments')
      .insert({ shop_id: shopId, amount_mmk: amount, method, period: period || null });
    if (error) throw new Error(error.message);
    await upsertSub(shopId, { status: 'active' });
  }
  await audit(admin, 'payment.record', shopId, { amount, method, period });
  revalidatePath(`/admin/shops/${shopId}`);
}
