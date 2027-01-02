import { NextResponse } from 'next/server';
import { isDbConfigured, queryOne } from '@/lib/db/postgres';
import { AuthError, requireShopMember } from '@/lib/auth/require';
import { getAiUsageSummary } from '@/lib/ai/allowance';
import { effectiveConnections, effectiveSeats, entitlementReason } from '@/lib/limits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Billing summary for one member shop: subscription, usage counts, top-ups.
 *  Payment submission/history stays on /api/billing/requests. */
export async function GET(request: Request) {
  const shopId = new URL(request.url).searchParams.get('shopId') ?? '';
  if (!isDbConfigured()) return NextResponse.json({ demo: true });
  try {
    await requireShopMember(shopId);
    const row = await queryOne<{
      cycle: string | null; status: string | null;
      base_included_channel: string | null;
      trial_ends_at: string | Date | null;
      extras_expire_at: string | Date | null;
      current_period_end: string | Date | null;
      paid_connections: number | null; paid_seats: number | null;
      ai_paused: boolean | null; grace_ends_at: string | Date | null;
      connections_used: number; seats_used: number; topup_replies: number;
    }>(
      `SELECT sub.cycle, sub.status, sub.base_included_channel,
              sub.trial_ends_at, sub.extras_expire_at, sub.current_period_end,
              sub.paid_connections, sub.paid_seats, sub.ai_paused, sub.grace_ends_at,
              (SELECT COUNT(*)::int FROM channel_connections c
                WHERE c.shop_id = $1 AND c.status <> 'disconnected') AS connections_used,
              (SELECT COUNT(*)::int FROM shop_members m WHERE m.shop_id = $1) AS seats_used,
              COALESCE((SELECT SUM(t.replies)::int FROM ai_topups t
                         WHERE t.shop_id = $1), 0) AS topup_replies
         FROM (SELECT $1::uuid AS shop_id) base
         LEFT JOIN shop_subscriptions sub ON sub.shop_id = base.shop_id`,
      [shopId],
    );
    const aiUsage = await getAiUsageSummary(shopId);
    return NextResponse.json({
      demo: false,
      // Real counts: AI replies this calendar month (UTC) against the
      // 500 included + carried-over top-up balance. See lib/ai/allowance.
      aiUsage,
      subscription: row && row.status ? {
        plan: row.cycle, status: row.status,
        base_included_channel: row.base_included_channel,
        trial_ends_at: row.trial_ends_at,
        extras_expire_at: row.extras_expire_at,
        current_period_end: row.current_period_end,
        // paid_* = stored counts, used for renewal pricing (extras are
        // charged again on renewal). effective_* = usable right now
        // (0 when trial/plan expired, extras dropped after expiry).
        paid_connections: row.paid_connections,
        paid_seats: row.paid_seats,
        effective_connections: effectiveConnections(row),
        effective_seats: effectiveSeats(row),
        entitlement: entitlementReason(row),
        ai_paused: row.ai_paused, grace_ends_at: row.grace_ends_at,
      } : null,
      connectionsUsed: row?.connections_used ?? 0,
      seatsUsed: row?.seats_used ?? 0,
      topupReplies: row?.topup_replies ?? 0,
    });
  } catch (err) {
    if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error('[api/billing]', err);
    return NextResponse.json({ error: 'Could not load billing details.' }, { status: 500 });
  }
}
