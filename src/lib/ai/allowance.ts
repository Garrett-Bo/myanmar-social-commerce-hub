import 'server-only';

import { demoModeAllowed, isDbConfigured, query, queryOne, withTransaction } from '@/lib/db/postgres';
import {
  aiPauseState, isEntitled, subscriptionState, type SubscriptionLimits,
} from '@/lib/limits';
import { PRICING } from '@/lib/pricing';
import { checkDailyAiCap } from '@/lib/ai/usage';
import {
  allowanceExhaustedHoldingReply,
  capHoldingReply,
  overdueHoldingReply,
} from '@/lib/ai/rules';

/**
 * Monthly AI allowance + subscription enforcement (server-only).
 *
 * - 500 AI replies/month are included ONLY with a valid trial or paid
 *   plan (incl. overdue grace). Missing/expired/paused/cancelled
 *   subscriptions get no included replies — never free AI.
 * - Top-ups (10,000 MMK per 500) are a prepaid balance consumed
 *   CHRONOLOGICALLY: a month's excess can only consume top-ups granted
 *   in or before that month; a later top-up never retroactively covers
 *   earlier overage. Unused balance carries forward.
 * - Rule replies are zero-cost, stay allowed when AI is blocked, and
 *   never consume allowance. Callers try a rule reply first.
 * - Metering FAILS CLOSED: if usage/subscription cannot be read, AI is
 *   blocked (holding reply) rather than uncapped. Reservations
 *   (ai_reservations, 5-minute expiry) close the check-then-reply race:
 *   reserveAiReply() atomically checks + holds one reply under a
 *   per-shop advisory lock; the caller logs real usage, then releases.
 * - Demo mode (no DATABASE_URL, non-production only) is not enforced.
 */

export type AiBlockReason =
  | 'monthly_exhausted'
  | 'overdue_past_grace'
  | 'manual_pause'
  | 'cancelled'
  | 'trial_expired'
  | 'no_subscription'
  | 'paused'
  | 'daily_cap'
  | 'metering_error';

export interface AiUsageSummary {
  usedThisMonth: number;
  includedPerMonth: number;
  topupBalance: number;
  topupRemaining: number;
  allowanceTotal: number;
  remaining: number;
}

export interface AiAllowanceCheck extends AiUsageSummary {
  allowed: boolean;
  reason: AiBlockReason | null;
  overdue: boolean;
  inGrace: boolean;
  graceEndsAt: Date | null;
  dailyUsed: number;
  dailyCap: number;
  demo: boolean;
  reservationId?: string | null;
}

interface SubscriptionRow extends SubscriptionLimits {
  [key: string]: unknown;
}
interface MonthCountRow { month: string; used: number; [key: string]: unknown }
interface TopupMonthRow { month: string; replies: number; [key: string]: unknown }

const SUB_COLUMNS =
  'status, cycle, base_included_channel, trial_ends_at, current_period_end, ' +
  'paid_connections, paid_seats, extras_expire_at, ai_paused, grace_ends_at';

/**
 * Pure chronological allowance maths. `monthlyUsed` and `topupMonths`
 * are per-month aggregates (YYYY-MM, UTC), so cost is O(months), never
 * O(events). Top-ups granted in month M become available in month M;
 * earlier excess cannot consume them.
 */
export function computeAiUsageSummary(
  monthlyUsed: { month: string; used: number }[],
  topupMonths: { month: string; replies: number }[] | number,
  now: Date = new Date(),
  includedPerMonth: number = PRICING.includedAiRepliesPerMonth,
): AiUsageSummary {
  const included = Math.max(0, Math.floor(includedPerMonth) || 0);
  const currentMonth = now.toISOString().slice(0, 7);
  const usedByMonth = new Map<string, number>();
  for (const row of monthlyUsed) {
    if (row.month <= currentMonth) {
      usedByMonth.set(row.month, Math.max(0, Math.floor(row.used) || 0));
    }
  }
  const topupByMonth = new Map<string, number>();
  if (typeof topupMonths === 'number') {
    // Legacy callers passing a lifetime total: treat as granted long ago.
    topupByMonth.set('0000-01', Math.max(0, Math.floor(topupMonths) || 0));
  } else {
    for (const row of topupMonths) {
      if (row.month <= currentMonth) {
        topupByMonth.set(row.month,
          (topupByMonth.get(row.month) ?? 0) + Math.max(0, Math.floor(row.replies) || 0));
      }
    }
  }
  const months = [...new Set([...usedByMonth.keys(), ...topupByMonth.keys(), currentMonth])]
    .sort();
  let balance = 0;
  let topupBalanceThisMonth = 0;
  for (const month of months) {
    balance += topupByMonth.get(month) ?? 0;
    if (month === currentMonth) topupBalanceThisMonth = balance;
    const excess = Math.max(0, (usedByMonth.get(month) ?? 0) - included);
    balance = Math.max(0, balance - excess);
  }
  const usedThisMonth = usedByMonth.get(currentMonth) ?? 0;
  const allowanceTotal = included + topupBalanceThisMonth;
  return {
    usedThisMonth,
    includedPerMonth: included,
    topupBalance: topupBalanceThisMonth,
    topupRemaining: Math.max(0,
      topupBalanceThisMonth - Math.max(0, usedThisMonth - included)),
    allowanceTotal,
    remaining: Math.max(0, allowanceTotal - usedThisMonth),
  };
}

async function fetchSummary(
  shopId: string,
  subscription: SubscriptionLimits | null,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  runner: (sql: string, params: unknown[]) => Promise<any[]>,
): Promise<AiUsageSummary> {
  const months = await runner<MonthCountRow>(
    `SELECT to_char(date_trunc('month', timezone('UTC', created_at)), 'YYYY-MM') AS month,
            COUNT(*)::int AS used
       FROM ai_usage_events
      WHERE shop_id = $1 AND source = 'ai'
      GROUP BY 1`,
    [shopId],
  );
  const topups = await runner<TopupMonthRow>(
    `SELECT to_char(date_trunc('month', timezone('UTC', created_at)), 'YYYY-MM') AS month,
            COALESCE(SUM(replies), 0)::int AS replies
       FROM ai_topups WHERE shop_id = $1
      GROUP BY 1`,
    [shopId],
  );
  const included = isEntitled(subscription)
    ? PRICING.includedAiRepliesPerMonth : 0;
  return computeAiUsageSummary(months, topups, new Date(), included);
}

/** Real usage counts for one shop (usage meter / billing page). */
export async function getAiUsageSummary(shopId: string): Promise<AiUsageSummary> {
  const subscription = await queryOne<SubscriptionRow>(
    `SELECT ${SUB_COLUMNS} FROM shop_subscriptions WHERE shop_id = $1`, [shopId]);
  return fetchSummary(shopId, subscription,
    (sql: string, params: unknown[]) => query(sql, params));
}

const DEMO_SUMMARY: AiUsageSummary = {
  usedThisMonth: 0,
  includedPerMonth: PRICING.includedAiRepliesPerMonth,
  topupBalance: 0,
  topupRemaining: 0,
  allowanceTotal: PRICING.includedAiRepliesPerMonth,
  remaining: PRICING.includedAiRepliesPerMonth,
};

function blockedSummary(): AiUsageSummary {
  return { usedThisMonth: 0, includedPerMonth: 0, topupBalance: 0,
    topupRemaining: 0, allowanceTotal: 0, remaining: 0 };
}

function pauseReason(subscription: SubscriptionLimits | null): AiBlockReason | null {
  const pause = aiPauseState(subscription);
  if (!pause.paused) return null;
  switch (pause.reason) {
    case 'overdue_past_grace': return 'overdue_past_grace';
    case 'cancelled': return 'cancelled';
    case 'trial_expired': return 'trial_expired';
    case 'no_subscription': return 'no_subscription';
    case 'paused': return 'paused';
    default: return 'manual_pause';
  }
}

/**
 * Gate for one AI reply WITHOUT reserving (display/pre-check).
 * Fails closed on metering errors. Reply paths should use
 * reserveAiReply() so concurrent messages cannot overshoot together.
 */
export async function checkAiAllowance(shopId: string): Promise<AiAllowanceCheck> {
  if (!isDbConfigured() && demoModeAllowed()) {
    return { ...DEMO_SUMMARY, allowed: true, reason: null, overdue: false,
      inGrace: false, graceEndsAt: null, dailyUsed: 0, dailyCap: 0, demo: true };
  }
  if (!isDbConfigured() || !shopId) {
    return { ...blockedSummary(), allowed: false, reason: 'metering_error',
      overdue: false, inGrace: false, graceEndsAt: null,
      dailyUsed: 0, dailyCap: 0, demo: false };
  }
  try {
    const subscription = await queryOne<SubscriptionRow>(
      `SELECT ${SUB_COLUMNS} FROM shop_subscriptions WHERE shop_id = $1`, [shopId]);
    const [summary, daily, reserved] = await Promise.all([
      fetchSummary(shopId, subscription,
        (sql: string, params: unknown[]) => query(sql, params)),
      checkDailyAiCap(shopId),
      queryOne<{ count: number }>(
        `SELECT COUNT(*)::int AS count FROM ai_reservations
          WHERE shop_id = $1 AND kind = 'ai' AND expires_at > now()`, [shopId]),
    ]);
    const pause = aiPauseState(subscription);
    const base: AiAllowanceCheck = {
      ...summary, allowed: true, reason: null,
      overdue: pause.overdue, inGrace: pause.inGrace,
      graceEndsAt: pause.graceEndsAt,
      dailyUsed: daily.used, dailyCap: daily.cap, demo: false,
    };
    const reason = pauseReason(subscription);
    if (reason) return { ...base, allowed: false, reason };
    if (summary.usedThisMonth + (reserved?.count ?? 0) >= summary.allowanceTotal) {
      return { ...base, allowed: false, reason: 'monthly_exhausted' };
    }
    if (daily.capped) return { ...base, allowed: false, reason: 'daily_cap' };
    return base;
  } catch (err) {
    console.error('[ai/allowance] check failed, failing CLOSED', err);
    return { ...blockedSummary(), allowed: false, reason: 'metering_error',
      overdue: false, inGrace: false, graceEndsAt: null,
      dailyUsed: 0, dailyCap: 0, demo: false };
  }
}

/**
 * Atomically check + reserve one AI reply. On success the caller MUST
 * log usage (awaited) and then releaseAiReservation(reservationId).
 * Demo mode returns allowed with no reservation.
 */
export async function reserveAiReply(shopId: string): Promise<AiAllowanceCheck> {
  if (!isDbConfigured() && demoModeAllowed()) {
    return { ...DEMO_SUMMARY, allowed: true, reason: null, overdue: false,
      inGrace: false, graceEndsAt: null, dailyUsed: 0, dailyCap: 0,
      demo: true, reservationId: null };
  }
  if (!isDbConfigured() || !shopId) {
    return { ...blockedSummary(), allowed: false, reason: 'metering_error',
      overdue: false, inGrace: false, graceEndsAt: null,
      dailyUsed: 0, dailyCap: 0, demo: false, reservationId: null };
  }
  try {
    return await withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',
        [`ai-allowance:${shopId}`]);
      await client.query(
        'DELETE FROM ai_reservations WHERE shop_id = $1 AND expires_at <= now()',
        [shopId]);
      const subRes = await client.query<SubscriptionRow>(
        `SELECT ${SUB_COLUMNS} FROM shop_subscriptions WHERE shop_id = $1`, [shopId]);
      const subscription = subRes.rows[0] ?? null;
      const runner = async (sql: string, params: unknown[]) =>
        (await client.query(sql, params as never[])).rows;
      const summary = await fetchSummary(shopId, subscription, runner);
      const daily = await checkDailyAiCap(shopId);
      const reservedRes = await client.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count FROM ai_reservations
          WHERE shop_id = $1 AND kind = 'ai' AND expires_at > now()`, [shopId]);
      const reserved = reservedRes.rows[0]?.count ?? 0;
      const pause = aiPauseState(subscription);
      const base: AiAllowanceCheck = {
        ...summary, allowed: true, reason: null,
        overdue: pause.overdue, inGrace: pause.inGrace,
        graceEndsAt: pause.graceEndsAt,
        dailyUsed: daily.used, dailyCap: daily.cap, demo: false,
        reservationId: null,
      };
      const reason = pauseReason(subscription);
      if (reason) return { ...base, allowed: false, reason };
      if (summary.usedThisMonth + reserved >= summary.allowanceTotal) {
        return { ...base, allowed: false, reason: 'monthly_exhausted' as const };
      }
      if (daily.capped || daily.used + reserved >= daily.cap) {
        return { ...base, allowed: false, reason: 'daily_cap' as const };
      }
      const ins = await client.query<{ id: string }>(
        `INSERT INTO ai_reservations (shop_id, kind, expires_at)
         VALUES ($1, 'ai', now() + interval '5 minutes') RETURNING id`, [shopId]);
      return { ...base, reservationId: ins.rows[0]?.id ?? null };
    });
  } catch (err) {
    console.error('[ai/allowance] reserve failed, failing CLOSED', err);
    return { ...blockedSummary(), allowed: false, reason: 'metering_error',
      overdue: false, inGrace: false, graceEndsAt: null,
      dailyUsed: 0, dailyCap: 0, demo: false, reservationId: null };
  }
}

export async function releaseAiReservation(
  reservationId: string | null | undefined,
): Promise<void> {
  if (!reservationId || !isDbConfigured()) return;
  await query('DELETE FROM ai_reservations WHERE id = $1', [reservationId])
    .catch(() => undefined);
}

/**
 * Slip-vision gate: entitled subscription + daily cap (AI + slip-vision
 * counted together) + monthly slip cap (SLIP_VISION_MONTHLY_CAP,
 * default 200). Reserves like reserveAiReply; caller logs a
 * slip_vision usage event for every provider attempt, then releases.
 */
export async function reserveSlipVision(shopId: string): Promise<{
  allowed: boolean; reason: AiBlockReason | 'slip_cap' | null;
  reservationId: string | null; demo: boolean;
}> {
  if (!isDbConfigured() && demoModeAllowed()) {
    return { allowed: true, reason: null, reservationId: null, demo: true };
  }
  if (!isDbConfigured() || !shopId) {
    return { allowed: false, reason: 'metering_error', reservationId: null, demo: false };
  }
  const monthlyCapRaw = Number(process.env.SLIP_VISION_MONTHLY_CAP ?? 200);
  const monthlyCap = Number.isFinite(monthlyCapRaw) && monthlyCapRaw >= 0
    ? Math.floor(monthlyCapRaw) : 200;
  try {
    return await withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',
        [`ai-allowance:${shopId}`]);
      await client.query(
        'DELETE FROM ai_reservations WHERE shop_id = $1 AND expires_at <= now()',
        [shopId]);
      const subRes = await client.query<SubscriptionRow>(
        `SELECT ${SUB_COLUMNS} FROM shop_subscriptions WHERE shop_id = $1`, [shopId]);
      const subscription = subRes.rows[0] ?? null;
      const reason = pauseReason(subscription);
      if (reason) return { allowed: false, reason, reservationId: null, demo: false };
      if (subscriptionState(subscription) === 'missing') {
        return { allowed: false, reason: 'no_subscription' as const,
          reservationId: null, demo: false };
      }
      const daily = await checkDailyAiCap(shopId);
      const counts = await client.query<{ slip_month: number; reserved: number }>(
        `SELECT
           (SELECT COUNT(*)::int FROM ai_usage_events
             WHERE shop_id = $1 AND source = 'slip_vision'
               AND created_at >= date_trunc('month', timezone('UTC', now()))) AS slip_month,
           (SELECT COUNT(*)::int FROM ai_reservations
             WHERE shop_id = $1 AND expires_at > now()) AS reserved`,
        [shopId]);
      const slipMonth = counts.rows[0]?.slip_month ?? 0;
      const reserved = counts.rows[0]?.reserved ?? 0;
      if (slipMonth + reserved >= monthlyCap) {
        return { allowed: false, reason: 'slip_cap' as const,
          reservationId: null, demo: false };
      }
      if (daily.capped || daily.used + reserved >= daily.cap) {
        return { allowed: false, reason: 'daily_cap' as const,
          reservationId: null, demo: false };
      }
      const ins = await client.query<{ id: string }>(
        `INSERT INTO ai_reservations (shop_id, kind, expires_at)
         VALUES ($1, 'slip_vision', now() + interval '5 minutes') RETURNING id`,
        [shopId]);
      return { allowed: true, reason: null,
        reservationId: ins.rows[0]?.id ?? null, demo: false };
    });
  } catch (err) {
    console.error('[ai/allowance] slip reserve failed, failing CLOSED', err);
    return { allowed: false, reason: 'metering_error', reservationId: null, demo: false };
  }
}

/** Customer-facing Burmese holding reply for a blocked AI reply. */
export function aiBlockHoldingReply(reason: AiBlockReason | null, shopName: string): string {
  if (reason === 'monthly_exhausted') return allowanceExhaustedHoldingReply(shopName);
  if (reason === 'overdue_past_grace' || reason === 'cancelled'
      || reason === 'trial_expired' || reason === 'no_subscription'
      || reason === 'paused') {
    return overdueHoldingReply(shopName);
  }
  return capHoldingReply(shopName);
}

/** Owner-facing prompt (chat API message / billing), never sent to customers. */
export function aiBlockOwnerMessage(check: AiAllowanceCheck): string {
  switch (check.reason) {
    case 'monthly_exhausted':
      return `Monthly AI allowance used up (${check.usedThisMonth}/${check.allowanceTotal}). ` +
        `Buy an AI top-up on the Billing page (${PRICING.topupPrice.toLocaleString('en-US')} MMK ` +
        `per ${PRICING.topupReplies} replies) or reply manually. Rule-based replies still work.`;
    case 'overdue_past_grace':
      return 'AI replies are paused because payment is overdue past the grace period. ' +
        'Pay on the Billing page to switch them back on. Rule-based replies still work.';
    case 'trial_expired':
      return 'The free trial has ended, so AI replies are paused. ' +
        'Pay on the Billing page to switch them back on. Rule-based replies still work.';
    case 'no_subscription':
      return 'This shop has no subscription, so AI replies are paused. ' +
        'Pay on the Billing page to switch them on. Rule-based replies still work.';
    case 'cancelled':
    case 'paused':
      return 'AI replies are paused because this subscription is not active. ' +
        'Pay on the Billing page to reactivate. Rule-based replies still work.';
    case 'manual_pause':
      return 'AI replies are paused for this shop. Rule-based replies still work.';
    case 'daily_cap':
      return `Daily AI cap reached (${check.dailyUsed}/${check.dailyCap}). ` +
        'Rule-based replies still work.';
    case 'metering_error':
      return 'AI replies are temporarily paused (usage check failed). ' +
        'Rule-based replies still work; please try again shortly.';
    default:
      return '';
  }
}
