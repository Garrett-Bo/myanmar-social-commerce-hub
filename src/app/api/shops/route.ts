import { NextResponse } from 'next/server';
import { isDbConfigured, queryOne, withTransaction } from '@/lib/db/postgres';
import { AuthError, requireShopMember, requireUser } from '@/lib/auth/require';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST  { name, kpayNumber?, kpayName? }  create shop + owner membership +
 *       trial subscription (14 days), atomically. Signed-in user only;
 *       owner_email is taken from the session, never from the body.
 * PATCH { shopId, updates }               update own shop (member only,
 *       allow-listed columns).
 * Demo mode (no DATABASE_URL): 503 { demo: true } — client uses mock shops.
 */

const COLUMNS =
  'id, name, owner_email, telegram_chat_id, google_sheet_id, kpay_number, kpay_name, wave_number, wave_name, created_at, updated_at';

function fail(err: unknown) {
  if (err instanceof AuthError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  console.error('[api/shops]', err);
  return NextResponse.json({ error: 'Something went wrong. Try again.' }, { status: 500 });
}

function demo() {
  return NextResponse.json(
    { error: 'Demo mode: shops need a configured database.', demo: true },
    { status: 503 },
  );
}

export async function POST(request: Request) {
  if (!isDbConfigured()) return demo();
  try {
    const user = await requireUser();
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return NextResponse.json({ error: 'Shop name is required.' }, { status: 400 });
    const kpayNumber = typeof body.kpayNumber === 'string' && body.kpayNumber.trim()
      ? body.kpayNumber.trim() : null;
    const kpayName = typeof body.kpayName === 'string' && body.kpayName.trim()
      ? body.kpayName.trim() : null;

    const shop = await withTransaction(async (client) => {
      const inserted = await client.query(
        `INSERT INTO shops (name, owner_email, kpay_number, kpay_name)
         VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
        [name, user.email, kpayNumber, kpayName],
      );
      const row = inserted.rows[0] as { id: string };
      await client.query(
        `INSERT INTO shop_members (user_id, shop_id, role) VALUES ($1, $2, 'owner')`,
        [user.id, row.id],
      );
      await client.query(
        `INSERT INTO shop_subscriptions (shop_id, status, cycle, base_included_channel, trial_ends_at)
         VALUES ($1, 'trial', 'monthly', 'tiktok', now() + interval '14 days')
         ON CONFLICT (shop_id) DO NOTHING`,
        [row.id],
      );
      return row;
    });
    return NextResponse.json({ shop }, { status: 201 });
  } catch (err) {
    return fail(err);
  }
}

const PATCHABLE: Record<string, string> = {
  name: 'name', telegramChatId: 'telegram_chat_id', googleSheetId: 'google_sheet_id',
  kpayNumber: 'kpay_number', kpayName: 'kpay_name',
  waveNumber: 'wave_number', waveName: 'wave_name',
};

export async function PATCH(request: Request) {
  if (!isDbConfigured()) return demo();
  try {
    const body = (await request.json().catch(() => ({}))) as {
      shopId?: string; updates?: Record<string, unknown>;
    };
    const shopId = typeof body.shopId === 'string' ? body.shopId : '';
    await requireShopMember(shopId);
    const sets: string[] = [];
    const params: unknown[] = [shopId];
    for (const [key, column] of Object.entries(PATCHABLE)) {
      const value = body.updates?.[key];
      if (value === undefined) continue;
      params.push(value === '' ? null : value);
      sets.push(`${column} = $${params.length}`);
    }
    if (sets.length === 0) {
      const shop = await queryOne(`SELECT ${COLUMNS} FROM shops WHERE id = $1`, [shopId]);
      return NextResponse.json({ shop });
    }
    const shop = await queryOne(
      `UPDATE shops SET ${sets.join(', ')} WHERE id = $1 RETURNING ${COLUMNS}`,
      params,
    );
    if (!shop) return NextResponse.json({ error: 'Shop not found.' }, { status: 404 });
    return NextResponse.json({ shop });
  } catch (err) {
    return fail(err);
  }
}
