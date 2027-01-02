import { NextResponse } from 'next/server';
import { isDbConfigured, queryOne, withTransaction } from '@/lib/db/postgres';
import { AuthError, requireShopOwner, requireVerifiedUser } from '@/lib/auth/require';
import { checkRateLimits } from '@/lib/auth/rate-limit';
import { readJsonOrNull } from '@/lib/http/request';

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
  'id, name, owner_email, telegram_chat_id, google_sheet_id, kpay_number, kpay_name, wave_number, wave_name, opening_hours_text, created_at, updated_at';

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
    const user = await requireVerifiedUser();
    const limit = checkRateLimits([
      { key: `shop-create:user:${user.id}`, limit: 5, windowMs: 24 * 60 * 60 * 1000 },
    ]);
    if (!limit.ok) {
      return NextResponse.json({ error: 'Too many shop creations. Try again later.' },
        { status: 429, headers: { 'Retry-After': String(limit.retryAfterSec) } });
    }
    const body = (await readJsonOrNull(request, 16 * 1024)) ?? {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 120) {
      return NextResponse.json({ error: 'Shop name is required (max 120 characters).' }, { status: 400 });
    }
    const kpayNumber = typeof body.kpayNumber === 'string' && body.kpayNumber.trim()
      ? body.kpayNumber.trim() : null;
    const kpayName = typeof body.kpayName === 'string' && body.kpayName.trim()
      ? body.kpayName.trim() : null;

    const maxShops = (() => { const n = Number(process.env.MAX_SHOPS_PER_USER ?? 3);
      return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 3; })();
    const shop = await withTransaction(async (client) => {
      // Trial-abuse guard, inside the transaction with a per-user lock:
      // cap owned shops, and only the FIRST owned shop gets a free trial.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`shop-create:${user.id}`]);
      const owned = await client.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count FROM shop_members
          WHERE user_id = $1 AND role = 'owner'`, [user.id]);
      const ownedCount = owned.rows[0]?.count ?? 0;
      if (ownedCount >= maxShops) {
        throw new AuthError(403,
          `You already own ${ownedCount} shops (limit ${maxShops}). ` +
          'Contact us if you need more shops on one account.');
      }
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
      if (ownedCount === 0) {
        await client.query(
          `INSERT INTO shop_subscriptions (shop_id, status, cycle, base_included_channel, trial_ends_at)
           VALUES ($1, 'trial', 'monthly', 'tiktok', now() + interval '14 days')
           ON CONFLICT (shop_id) DO NOTHING`,
          [row.id],
        );
      } else {
        // Later shops start paused (no second free trial); paying a plan
        // on the Billing page activates them.
        await client.query(
          `INSERT INTO shop_subscriptions (shop_id, status, cycle, base_included_channel)
           VALUES ($1, 'paused', 'monthly', 'tiktok')
           ON CONFLICT (shop_id) DO NOTHING`,
          [row.id],
        );
      }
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
  openingHoursText: 'opening_hours_text',
};

export async function PATCH(request: Request) {
  if (!isDbConfigured()) return demo();
  try {
    const body = (await readJsonOrNull<{
      shopId?: string; updates?: Record<string, unknown>;
    }>(request, 16 * 1024)) ?? {};
    const shopId = typeof body.shopId === 'string' ? body.shopId : '';
    // Payment numbers / shop settings are owner-only; staff cannot
    // redirect KPay/Wave money by editing the shop.
    await requireShopOwner(shopId);
    const sets: string[] = [];
    const params: unknown[] = [shopId];
    for (const [key, column] of Object.entries(PATCHABLE)) {
      const value = body.updates?.[key];
      if (value === undefined) continue;
      if (key === 'openingHoursText' && value !== null && value !== '' &&
          (typeof value !== 'string' || value.trim().length > 200)) {
        return NextResponse.json(
          { error: 'Opening hours must be text of at most 200 characters.' },
          { status: 400 });
      }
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
