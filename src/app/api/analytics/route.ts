import { NextResponse } from 'next/server';
import { isDbConfigured, query } from '@/lib/db/postgres';
import { AuthError, requireShopMember } from '@/lib/auth/require';
import { percentChange, toCsv } from '@/lib/enhancements';
import { captureError, newRequestId } from '@/lib/observability';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Seller analytics (28). Backward compatible rows for the existing
 * dashboard, plus real SQL breakdowns:
 *  GET ?shopId=&days=30                 legacy window
 *  GET ?shopId=&from=YYYY-MM-DD&to=YYYY-MM-DD&compare=1
 *  GET ?shopId=&from=&to=&format=csv    daily export
 * Revenue = confirmed/shipped/delivered orders (not pending/cancelled/
 * returned). Funnel: conversations -> orders -> confirmed+ -> delivered.
 */
const REVENUE_STATUSES = ['confirmed', 'shipped', 'delivered'];

function parseRange(params: URLSearchParams): { from: Date; to: Date } {
  const fromParam = params.get('from');
  const toParam = params.get('to');
  if (fromParam && toParam) {
    const from = new Date(`${fromParam}T00:00:00.000Z`);
    const to = new Date(`${toParam}T00:00:00.000Z`);
    if (!Number.isNaN(from.getTime()) && !Number.isNaN(to.getTime()) && to > from) {
      // Cap the window at 366 days so one request cannot scan forever.
      const capped = new Date(Math.min(to.getTime(), from.getTime() + 366 * 86400_000));
      return { from, to: capped };
    }
  }
  const days = Math.min(90, Math.max(1, Number(params.get('days') ?? 30) || 30));
  const to = new Date();
  return { from: new Date(to.getTime() - days * 86400_000), to };
}

async function summary(shopId: string, from: Date, to: Date) {
  const row = (await query<{
    conversations: number; orders: number; confirmed: number;
    delivered: number; revenue: number | string; ai_replies: number;
    repeat_customers: number; customers: number;
  }>(
    `SELECT
       (SELECT COUNT(*)::int FROM conversations
         WHERE shop_id = $1 AND created_at >= $2 AND created_at < $3) AS conversations,
       (SELECT COUNT(*)::int FROM orders
         WHERE shop_id = $1 AND created_at >= $2 AND created_at < $3
           AND is_test = false) AS orders,
       (SELECT COUNT(*)::int FROM orders
         WHERE shop_id = $1 AND created_at >= $2 AND created_at < $3
           AND status = ANY($4::text[])) AS confirmed,
       (SELECT COUNT(*)::int FROM orders
         WHERE shop_id = $1 AND created_at >= $2 AND created_at < $3
           AND status = 'delivered') AS delivered,
       COALESCE((SELECT SUM(total_mmk) FROM orders
         WHERE shop_id = $1 AND created_at >= $2 AND created_at < $3
           AND status = ANY($4::text[])), 0) AS revenue,
       (SELECT COUNT(*)::int FROM ai_usage_events
         WHERE shop_id = $1 AND created_at >= $2 AND created_at < $3) AS ai_replies,
       (SELECT COUNT(*)::int FROM (
          SELECT customer_phone FROM orders
           WHERE shop_id = $1 AND created_at >= $2 AND created_at < $3
             AND status = ANY($4::text[])
           GROUP BY customer_phone HAVING COUNT(*) > 1) r) AS repeat_customers,
       (SELECT COUNT(DISTINCT customer_phone)::int FROM orders
         WHERE shop_id = $1 AND created_at >= $2 AND created_at < $3
           AND status = ANY($4::text[])) AS customers`,
    [shopId, from, to, REVENUE_STATUSES]))[0];
  return {
    conversations: row?.conversations ?? 0,
    orders: row?.orders ?? 0,
    confirmed: row?.confirmed ?? 0,
    delivered: row?.delivered ?? 0,
    revenueMmk: Number(row?.revenue ?? 0),
    aiReplies: row?.ai_replies ?? 0,
    repeatCustomers: row?.repeat_customers ?? 0,
    customers: row?.customers ?? 0,
  };
}

export async function GET(request: Request) {
  const requestId = newRequestId(request);
  const params = new URL(request.url).searchParams;
  const shopId = params.get('shopId') ?? '';
  if (!isDbConfigured()) {
    return NextResponse.json({
      demo: true, conversations: [], aiUsage: [], orders: [],
      summary: null, compare: null, byChannel: [], byPayment: [], funnel: null,
    });
  }
  try {
    await requireShopMember(shopId);
    const { from, to } = parseRange(params);
    const compare = params.get('compare') === '1';
    const span = to.getTime() - from.getTime();
    const prevFrom = new Date(from.getTime() - span);

    const [conversations, aiUsage, orders, current, previous, byChannel, byPayment, daily] =
      await Promise.all([
        query('SELECT id, created_at, platform FROM conversations WHERE shop_id = $1 AND created_at >= $2 AND created_at < $3',
          [shopId, from, to]),
        query('SELECT cost_mmk, created_at FROM ai_usage_events WHERE shop_id = $1 AND created_at >= $2 AND created_at < $3',
          [shopId, from, to]),
        query(
          `SELECT items, total_mmk, township, status, created_at, platform,
                  payment_method, customer_phone
             FROM orders
            WHERE shop_id = $1 AND created_at >= $2 AND created_at < $3
            ORDER BY created_at DESC LIMIT 5000`,
          [shopId, from, to]),
        summary(shopId, from, to),
        compare ? summary(shopId, prevFrom, from) : Promise.resolve(null),
        query(
          `SELECT platform, COUNT(*)::int AS orders,
                  COALESCE(SUM(total_mmk) FILTER (WHERE status = ANY($4::text[])), 0) AS revenue_mmk
             FROM orders
            WHERE shop_id = $1 AND created_at >= $2 AND created_at < $3
            GROUP BY platform ORDER BY orders DESC`,
          [shopId, from, to, REVENUE_STATUSES]),
        query(
          `SELECT payment_method, COUNT(*)::int AS orders,
                  COALESCE(SUM(total_mmk) FILTER (WHERE status = ANY($4::text[])), 0) AS revenue_mmk
             FROM orders
            WHERE shop_id = $1 AND created_at >= $2 AND created_at < $3
            GROUP BY payment_method ORDER BY orders DESC`,
          [shopId, from, to, REVENUE_STATUSES]),
        query<{ day: string; orders: number; revenue_mmk: number | string }>(
          `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
                  COUNT(*)::int AS orders,
                  COALESCE(SUM(total_mmk) FILTER (WHERE status = ANY($4::text[])), 0) AS revenue_mmk
             FROM orders
            WHERE shop_id = $1 AND created_at >= $2 AND created_at < $3
            GROUP BY 1 ORDER BY 1 ASC`,
          [shopId, from, to, REVENUE_STATUSES]),
      ]);

    if (params.get('format') === 'csv') {
      const csv = toCsv(['day', 'orders', 'revenue_mmk'],
        daily.map((d) => [d.day, d.orders, Number(d.revenue_mmk)]));
      return new NextResponse(csv, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="analytics-daily.csv"',
          'x-request-id': requestId,
        },
      });
    }

    const funnel = {
      conversations: current.conversations,
      orders: current.orders,
      confirmed: current.confirmed,
      delivered: current.delivered,
      conversationToOrderPct: current.conversations
        ? (current.orders / current.conversations) * 100 : null,
      orderToConfirmedPct: current.orders
        ? (current.confirmed / current.orders) * 100 : null,
    };
    const compareOut = previous ? {
      previous,
      changePct: {
        revenueMmk: percentChange(current.revenueMmk, previous.revenueMmk),
        orders: percentChange(current.orders, previous.orders),
        conversations: percentChange(current.conversations, previous.conversations),
      },
    } : null;

    return NextResponse.json({
      demo: false, conversations, aiUsage, orders,
      range: { from: from.toISOString(), to: to.toISOString() },
      summary: current, compare: compareOut, byChannel, byPayment, funnel, daily,
    }, { headers: { 'x-request-id': requestId } });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    captureError(err, { requestId, route: '/api/analytics' });
    return NextResponse.json({ error: 'Could not load analytics.' }, { status: 500 });
  }
}
