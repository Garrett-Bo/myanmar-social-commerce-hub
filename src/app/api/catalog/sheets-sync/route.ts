import { NextResponse } from 'next/server';
import { isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import { AuthError, requireShopOwner } from '@/lib/auth/require';
import { readJsonOrNull } from '@/lib/http/request';
import { fetchSheetProductRows, sheetsSyncStatus } from '@/lib/google-sheets-api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST { shopId } - one-way Google Sheets -> catalog sync (topic 40).
 * Owner-only. Env-gated: without GOOGLE_SHEETS_SYNC_ENABLED + Google
 * credentials this returns 503 { disabled: true } and syncs nothing;
 * CSV import/export remains the working path. Rows upsert by
 * (shop_id, sku); products missing from the sheet are left alone
 * (no deletes from a spreadsheet edit).
 */
export async function POST(request: Request) {
  if (!isDbConfigured()) {
    return NextResponse.json(
      { error: 'Demo mode: Sheets sync needs a configured database.', demo: true },
      { status: 503 });
  }
  const status = sheetsSyncStatus();
  if (!status.enabled) {
    return NextResponse.json(
      { error: status.reason, disabled: true }, { status: 503 });
  }
  try {
    const body = (await readJsonOrNull<{ shopId?: string }>(request, 16 * 1024)) ?? {};
    const shopId = typeof body.shopId === 'string' ? body.shopId : '';
    await requireShopOwner(shopId);
    const shop = await queryOne<{ google_sheet_id: string | null }>(
      'SELECT google_sheet_id FROM shops WHERE id = $1', [shopId]);
    if (!shop?.google_sheet_id) {
      return NextResponse.json(
        { error: 'No Google Sheet ID saved for this shop yet.' }, { status: 400 });
    }
    const rows = await fetchSheetProductRows(shop.google_sheet_id);
    let upserted = 0;
    for (const row of rows) {
      await query(
        `INSERT INTO products
           (shop_id, sku, name_mm, name_en, category, price_mmk,
            stock_quantity, image_url, is_available)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (shop_id, sku) DO UPDATE SET
           name_mm = EXCLUDED.name_mm, name_en = EXCLUDED.name_en,
           category = EXCLUDED.category, price_mmk = EXCLUDED.price_mmk,
           stock_quantity = EXCLUDED.stock_quantity,
           image_url = EXCLUDED.image_url,
           is_available = EXCLUDED.is_available, archived_at = NULL`,
        [shopId, row.sku, row.nameMm, row.nameEn, row.category, row.priceMmk,
         row.stockQuantity, row.imageUrl || null, row.stockQuantity > 0]);
      upserted += 1;
    }
    return NextResponse.json({ ok: true, rowsRead: rows.length, upserted });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error('[api/catalog/sheets-sync]', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Sheets sync failed.' },
      { status: 502 });
  }
}
