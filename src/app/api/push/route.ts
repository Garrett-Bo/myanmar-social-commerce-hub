import { NextResponse } from 'next/server';
import { readJsonOrNull } from '@/lib/http/request';
import { isDbConfigured, query } from '@/lib/db/postgres';
import { AuthError, requireShopMember, requireUser } from '@/lib/auth/require';
import { pushConfigured, vapidPublicKey } from '@/lib/push';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Push subscriptions (27). GET returns only the PUBLIC VAPID key and
 *  whether push is configured — the private key never leaves the server.
 *  POST { shopId, subscription: { endpoint, keys: { p256dh, auth } } }
 *  DELETE { endpoint } */
export async function GET() {
  return NextResponse.json({
    configured: pushConfigured() && isDbConfigured(),
    vapidPublicKey: vapidPublicKey(),
  });
}

function fail(err: unknown) {
  if (err instanceof AuthError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  console.error('[api/push]', err);
  return NextResponse.json({ error: 'Push subscription failed.' }, { status: 500 });
}

export async function POST(request: Request) {
  try {
    if (!isDbConfigured()) {
      return NextResponse.json({ demo: true, ok: false, configured: false });
    }
    const body = ((await readJsonOrNull(request, 16 * 1024)) ?? {}) as {
      shopId?: string;
      subscription?: { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    };
    const endpoint = body.subscription?.endpoint?.trim();
    const p256dh = body.subscription?.keys?.p256dh?.trim();
    const auth = body.subscription?.keys?.auth?.trim();
    if (!endpoint || !p256dh || !auth || !/^https:\/\//.test(endpoint)) {
      return NextResponse.json({ error: 'A valid push subscription is required.' }, { status: 400 });
    }
    const { user } = body.shopId
      ? await requireShopMember(body.shopId)
      : { user: await requireUser() };
    await query(
      `INSERT INTO push_subscriptions (user_id, shop_id, endpoint, p256dh, auth, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (endpoint) DO UPDATE SET
         user_id = EXCLUDED.user_id, shop_id = EXCLUDED.shop_id,
         p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, last_seen_at = now()`,
      [user.id, body.shopId ?? null, endpoint.slice(0, 1000),
       p256dh.slice(0, 500), auth.slice(0, 200),
       request.headers.get('user-agent')?.slice(0, 300) ?? null]);
    return NextResponse.json({ ok: true, configured: pushConfigured() });
  } catch (err) { return fail(err); }
}

export async function DELETE(request: Request) {
  try {
    if (!isDbConfigured()) return NextResponse.json({ demo: true, ok: true });
    const user = await requireUser();
    const body = ((await readJsonOrNull(request, 16 * 1024)) ?? {}) as { endpoint?: string };
    if (!body.endpoint) {
      return NextResponse.json({ error: 'endpoint is required.' }, { status: 400 });
    }
    await query(
      'DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2',
      [body.endpoint, user.id]);
    return NextResponse.json({ ok: true });
  } catch (err) { return fail(err); }
}
