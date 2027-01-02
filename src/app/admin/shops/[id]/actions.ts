'use server';
import { revalidatePath } from 'next/cache';
import { audit } from '@/lib/admin';
import { requireAdmin } from '@/lib/auth/require';
import { isDbConfigured, query } from '@/lib/db/postgres';
import { PRICING } from '@/lib/pricing';

/**
 * Admin server actions. Real mode: requireAdmin() (session + ADMIN_EMAILS)
 * or the action throws. Demo mode (no DATABASE_URL): returns 'demo' and
 * writes nothing, so the labelled demo admin UI stays previewable.
 */
async function guard(): Promise<string> {
  if (!isDbConfigured()) return 'demo';
  const user = await requireAdmin();
  return user.email;
}

const SUBSCRIPTION_STATUSES = ['trial', 'active', 'paused', 'cancelled'] as const;

async function upsertSub(
  shopId: string,
  patch: {
    status?: string;
    trial_ends_at?: string;
    current_period_end?: string;
  },
) {
  if (!isDbConfigured()) return;
  await query(
    `INSERT INTO shop_subscriptions (shop_id, status, trial_ends_at, current_period_end)
     VALUES ($1, COALESCE($2, 'trial'), $3, $4)
     ON CONFLICT (shop_id) DO UPDATE SET
       status = COALESCE($2, shop_subscriptions.status),
       trial_ends_at = COALESCE($3, shop_subscriptions.trial_ends_at),
       current_period_end = COALESCE($4, shop_subscriptions.current_period_end)`,
    [shopId, patch.status ?? null, patch.trial_ends_at ?? null, patch.current_period_end ?? null],
  );
}

export async function setStatus(shopId: string, status: string) {
  const admin = await guard();
  if (!(SUBSCRIPTION_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`Invalid subscription status: ${status}`);
  }
  await upsertSub(shopId, { status });
  await audit(admin, `subscription.${status}`, shopId, {});
  revalidatePath(`/admin/shops/${shopId}`); revalidatePath('/admin');
}
export async function extendTrial(shopId: string) {
  const admin = await guard();
  const end = new Date(Date.now() + 14 * 864e5).toISOString();
  await upsertSub(shopId, { status: 'trial', trial_ends_at: end, current_period_end: end });
  await audit(admin, 'trial.extend_14d', shopId, { end });
  revalidatePath(`/admin/shops/${shopId}`);
}
export async function grantTopup(shopId: string) {
  const admin = await guard();
  if (isDbConfigured()) {
    await query(
      `INSERT INTO ai_topups (shop_id, replies, amount_mmk, granted_by)
       VALUES ($1, $2, $3, $4)`,
      [shopId, PRICING.topupReplies, PRICING.topupPrice, admin],
    );
  }
  await audit(admin, 'ai_topup.grant', shopId, { replies: PRICING.topupReplies });
  revalidatePath(`/admin/shops/${shopId}`);
}
export async function recordPayment(shopId: string, formData: FormData) {
  const admin = await guard();
  const amount = Number(formData.get('amount') || 0);
  const method = String(formData.get('method') || 'kpay');
  const period = String(formData.get('period') || '');
  if (!['kpay', 'wavepay', 'cash'].includes(method)) {
    throw new Error(`Invalid payment method: ${method}`);
  }
  if (isDbConfigured() && amount > 0) {
    await query(
      `INSERT INTO payments (shop_id, amount_mmk, method, period)
       VALUES ($1, $2, $3, $4)`,
      [shopId, amount, method, period || null],
    );
    await upsertSub(shopId, { status: 'active' });
  }
  await audit(admin, 'payment.record', shopId, { amount, method, period });
  revalidatePath(`/admin/shops/${shopId}`);
}
