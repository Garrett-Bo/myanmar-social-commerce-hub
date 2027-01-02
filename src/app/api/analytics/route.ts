import { NextResponse } from 'next/server';
import { isDbConfigured, query } from '@/lib/db/postgres';
import { AuthError, requireShopMember } from '@/lib/auth/require';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Seller analytics rows for the last N days (default 30, max 90).
 *  Aggregation stays in src/lib/analytics.ts on the client. */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const shopId = params.get('shopId') ?? '';
  const days = Math.min(90, Math.max(1, Number(params.get('days') ?? 30) || 30));
  if (!isDbConfigured()) {
    return NextResponse.json({ demo: true, conversations: [], aiUsage: [], orders: [] });
  }
  try {
    await requireShopMember(shopId);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const [conversations, aiUsage, orders] = await Promise.all([
      query('SELECT id, created_at FROM conversations WHERE shop_id = $1 AND created_at >= $2', [shopId, since]),
      query('SELECT cost_mmk, created_at FROM ai_usage_events WHERE shop_id = $1 AND created_at >= $2', [shopId, since]),
      query(
        `SELECT items, total_mmk, township, status, created_at FROM orders
          WHERE shop_id = $1 AND created_at >= $2 ORDER BY created_at DESC`,
        [shopId, since],
      ),
    ]);
    return NextResponse.json({ demo: false, conversations, aiUsage, orders });
  } catch (err) {
    if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error('[api/analytics]', err);
    return NextResponse.json({ error: 'Could not load analytics.' }, { status: 500 });
  }
}
