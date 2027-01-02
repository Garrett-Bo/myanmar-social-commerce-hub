import 'server-only';

import { isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import { requireShopMember, requireShopOwner } from '@/lib/auth/require';
import { MYANMAR_DELIVERY_MATRIX } from '@/lib/myanmar-townships';
import type { DeliveryFee } from '@/types';

/** True when DATABASE_URL is set (real mode, not demo). */
export const isRealDataConfigured = isDbConfigured();

/** Demo rows come from the built-in township matrix and are labelled demo in
 *  the UI; edits in demo mode are local-only (caller state). */
export function demoDeliveryFees(shopId: string): DeliveryFee[] {
  return MYANMAR_DELIVERY_MATRIX.map((t) => ({
    id: `demo-${t.nameEn}`, shopId, township: t.nameEn, region: t.region,
    feeMmk: t.standardFeeMmk, codAvailable: t.codAvailable,
    estDays: t.estDays, isActive: true,
  }));
}

type DeliveryFeeRow = {
  id: string; shop_id: string; township: string; region: string | null;
  fee_mmk: number | string; cod_available: boolean;
  est_days: string | null; is_active: boolean;
};

function rowToFee(r: DeliveryFeeRow): DeliveryFee {
  return {
    id: r.id, shopId: r.shop_id, township: r.township,
    region: r.region ?? undefined, feeMmk: Number(r.fee_mmk),
    codAvailable: r.cod_available, estDays: r.est_days ?? undefined,
    isActive: r.is_active,
  };
}

const COLUMNS = 'id, shop_id, township, region, fee_mmk, cod_available, est_days, is_active';

export async function listDeliveryFees(shopId: string): Promise<{ fees: DeliveryFee[]; demo: boolean }> {
  if (!isDbConfigured() || !shopId) return { fees: demoDeliveryFees(shopId), demo: true };
  await requireShopMember(shopId);
  const rows = await query<DeliveryFeeRow>(
    `SELECT ${COLUMNS} FROM delivery_fees WHERE shop_id = $1 ORDER BY township ASC`,
    [shopId],
  );
  return { demo: false, fees: rows.map(rowToFee) };
}

export async function upsertDeliveryFee(fee: DeliveryFee): Promise<DeliveryFee> {
  if (!isDbConfigured()) return fee; // demo: local only
  await requireShopOwner(fee.shopId); // delivery money settings: owner only
  const row = await queryOne<DeliveryFeeRow>(
    `INSERT INTO delivery_fees
       (shop_id, township, region, fee_mmk, cod_available, est_days, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (shop_id, township) DO UPDATE SET
       region = EXCLUDED.region, fee_mmk = EXCLUDED.fee_mmk,
       cod_available = EXCLUDED.cod_available, est_days = EXCLUDED.est_days,
       is_active = EXCLUDED.is_active
     RETURNING ${COLUMNS}`,
    [fee.shopId, fee.township, fee.region ?? null, fee.feeMmk,
     fee.codAvailable, fee.estDays ?? null, fee.isActive],
  );
  if (!row) throw new Error('Failed to save delivery fee: no row returned');
  return rowToFee(row);
}

/** Seed the shop's matrix from the built-in defaults (real mode only). */
export async function seedDeliveryFees(shopId: string): Promise<void> {
  if (!isDbConfigured()) return;
  await requireShopOwner(shopId);
  for (const f of demoDeliveryFees(shopId)) {
    await query(
      `INSERT INTO delivery_fees
         (shop_id, township, region, fee_mmk, cod_available, est_days)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (shop_id, township) DO NOTHING`,
      [shopId, f.township, f.region ?? null, f.feeMmk, f.codAvailable, f.estDays ?? null],
    );
  }
}

/** Delete a fee row (26). Owner only, like other delivery money settings. */
export async function deleteDeliveryFee(shopId: string, feeId: string): Promise<void> {
  if (!isDbConfigured()) return; // demo: caller removes locally
  await requireShopOwner(shopId);
  await query('DELETE FROM delivery_fees WHERE id = $1 AND shop_id = $2', [feeId, shopId]);
}

/** Riders (26): shop rider list for assignment on the rider sheet. */
export async function listRiders(shopId: string) {
  if (!isDbConfigured()) return { riders: [], demo: true };
  await requireShopMember(shopId);
  const riders = await query(
    `SELECT id, name, phone, is_active, created_at FROM riders
      WHERE shop_id = $1 AND is_active = true ORDER BY name ASC`, [shopId]);
  return { riders, demo: false };
}

export async function createRider(shopId: string, name: string, phone?: string) {
  if (!isDbConfigured()) throw new Error('Demo mode: riders need a configured database.');
  await requireShopOwner(shopId);
  return queryOne(
    `INSERT INTO riders (shop_id, name, phone) VALUES ($1, $2, $3)
     ON CONFLICT (shop_id, name, phone) DO UPDATE SET is_active = true
     RETURNING id, name, phone, is_active, created_at`,
    [shopId, name.trim().slice(0, 120), phone?.trim().slice(0, 40) || null]);
}

export async function deactivateRider(shopId: string, riderId: string): Promise<void> {
  if (!isDbConfigured()) return;
  await requireShopOwner(shopId);
  await query(
    'UPDATE riders SET is_active = false WHERE id = $1 AND shop_id = $2',
    [riderId, shopId]);
}
