import { createClient } from '@/lib/supabase/client';
import { MYANMAR_DELIVERY_MATRIX } from '@/lib/myanmar-townships';
import type { DeliveryFee } from '@/types';

export const isSupabaseConfigured = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);

/** Demo rows come from the built-in township matrix and are labelled demo in
 *  the UI; edits in demo mode are local-only (caller state). */
export function demoDeliveryFees(shopId: string): DeliveryFee[] {
  return MYANMAR_DELIVERY_MATRIX.map((t) => ({
    id: `demo-${t.nameEn}`, shopId, township: t.nameEn, region: t.region,
    feeMmk: t.standardFeeMmk, codAvailable: t.codAvailable,
    estDays: t.estDays, isActive: true,
  }));
}

export async function listDeliveryFees(shopId: string): Promise<{ fees: DeliveryFee[]; demo: boolean }> {
  if (!isSupabaseConfigured || !shopId) return { fees: demoDeliveryFees(shopId), demo: true };
  const supabase = createClient();
  const { data, error } = await supabase.from('delivery_fees').select('*')
    .eq('shop_id', shopId).order('township');
  if (error) throw new Error(`Failed to load delivery fees: ${error.message} (migration 007 run?)`);
  return {
    demo: false,
    fees: (data ?? []).map((r: any) => ({
      id: r.id, shopId: r.shop_id, township: r.township, region: r.region ?? undefined,
      feeMmk: Number(r.fee_mmk), codAvailable: r.cod_available,
      estDays: r.est_days ?? undefined, isActive: r.is_active,
    })),
  };
}

export async function upsertDeliveryFee(fee: DeliveryFee): Promise<DeliveryFee> {
  if (!isSupabaseConfigured) return fee; // demo: local only
  const supabase = createClient();
  const { data, error } = await supabase.from('delivery_fees').upsert({
    shop_id: fee.shopId, township: fee.township, region: fee.region ?? null,
    fee_mmk: fee.feeMmk, cod_available: fee.codAvailable,
    est_days: fee.estDays ?? null, is_active: fee.isActive,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'shop_id,township' }).select('*').single();
  if (error) throw new Error(`Failed to save delivery fee: ${error.message}`);
  return { ...fee, id: data.id };
}

/** Seed the shop's matrix from the built-in defaults (real mode only). */
export async function seedDeliveryFees(shopId: string): Promise<void> {
  if (!isSupabaseConfigured) return;
  const supabase = createClient();
  const rows = demoDeliveryFees(shopId).map((f) => ({
    shop_id: shopId, township: f.township, region: f.region ?? null,
    fee_mmk: f.feeMmk, cod_available: f.codAvailable, est_days: f.estDays ?? null,
  }));
  const { error } = await supabase.from('delivery_fees')
    .upsert(rows, { onConflict: 'shop_id,township', ignoreDuplicates: true });
  if (error) throw new Error(`Failed to seed delivery fees: ${error.message}`);
}
