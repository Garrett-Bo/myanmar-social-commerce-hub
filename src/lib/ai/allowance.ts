import 'server-only';

import { isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import { aiPauseState, type SubscriptionLimits } from '@/lib/limits';
import { PRICING } from '@/lib/pricing';
import { checkDailyAiCap } from '@/lib/ai/usage';
import {
  allowanceExhaustedHoldingReply,
  capHoldingReply,
  overdueHoldingReply,
} from '@/lib/ai/rules';

/**
 * Monthly AI allowance + overdue pause enforcement (server-only).
 *
 * Allowance model (pricing accepted 2026-12-29):
 *  - 500 AI replies/month included in the base plan, resetting each
 *    calendar month (UTC, same boundary as the existing daily cap).
 *  - AI top-ups (ai_topups, 10,000 MMK per 500) are a prepaid balance:
 *    a month's usage first consumes that month's included 500, any excess
 *    consumes top-up balance, and unused top-up balance carries over to
 *    later months. A top-up therefore never expires at month end.
 *  - Only source='ai' usage events count. Rules-before-AI replies are
 *    zero-cost: they stay allowed even when AI is exhausted/overdue and
 *    are logged as source='rule', so they never consume allowance.
 *    Callers must try a rule reply (see lib/ai/rule-reply.ts) before
 *    sending the holding reply below.
 *  - Overdue past the 3-day grace window (or manual ai_paused / cancelled,
 *    via aiPauseState in lib/limits.ts) pauses AI regardless of remaining
 *    allowance. Overdue-but-in-grace keeps replying.
 *  - The per-shop daily cap still applies on top of all of this.
 *
 * A missing subscription row is NOT unlimited: the 500/month allowance
 * still applies, it just is not overdue (no period end to be past).
 * Demo mode (no DATABASE_URL) is not enforced — there is no real shop.
 * Metering errors fail open (consistent with checkDailyAiCap) and are
 * logged: a broken usage query must not silence a paying shop. Note the
 * check-then-reply race: concurrent messages can each pass the check
 * before either logs usage, so the allowance can be exceeded by roughly
 * the number of simultaneous conversations. There is no reservation row.
 */

export type AiBlockReason =
  | 'monthly_exhausted'
  | 'overdue_past_grace'
  | 'manual_pause'
  | 'cancelled'
  | 'daily_cap';

export interface AiUsageSummary {
  /** AI (source='ai') replies used in the current calendar month (UTC). */
  usedThisMonth: number;
  includedPerMonth: number;
  /** Top-up balance available this month (granted minus past excess). */
  topupBalance: number;
  /** Top-up balance left after this month's usage so far. */
  topupRemaining: number;
  /** includedPerMonth + topupBalance. */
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
}

interface SubscriptionRow extends SubscriptionLimits {
  [key: string]: unknown;
}
interface MonthCountRow {
  month: string;
  used: number;
  [key: string]: unknown;
}
interface TopupRow {
  topup_replies: number;
  [key: string]: unknown;
}

/** Pure allowance maths, exported so the carry-over rule is reviewable. */
export function computeAiUsageSummary(
  monthlyUsed: { month: string; used: number }[],
  topupRepliesGranted: number,
  now: Date = new Date(),
): AiUsageSummary {
  const included = PRICING.includedAiRepliesPerMonth;
  const currentMonth = now.toISOString().slice(0, 7); // YYYY-MM, UTC
  let usedThisMonth = 0;
  let excessBeforeThisMonth = 0;
  for (const row of monthlyUsed) {
    const used = Math.max(0, Math.floor(row.used) || 0);
    if (row.month === currentMonth) usedThisMonth = used;
    else if (row.month < currentMonth) {
      excessBeforeThisMonth += Math.max(0, used - included);
    }
  }
  const topupBalance = Math.max(
    0,
    Math.max(0, Math.floor(topupRepliesGranted) || 0) - excessBeforeThisMonth,
  );
  const allowanceTotal = included + topupBalance;
  return {
    usedThisMonth,
    includedPerMonth: included,
    topupBalance,
    topupRemaining: Math.max(
      0,
      topupBalance - Math.max(0, usedThisMonth - included),
    ),
    allowanceTotal,
    remaining: Math.max(0, allowanceTotal - usedThisMonth),
  };
}

/** Real usage counts for one shop (usage meter / billing page). */
export async function getAiUsageSummary(shopId: string): Promise<AiUsageSummary> {
  const [months, topups] = await Promise.all([
    query<MonthCountRow>(
      `SELECT to_char(date_trunc('month', timezone('UTC', created_at)), 'YYYY-MM') AS month,
              COUNT(*)::int AS used
         FROM ai_usage_events
        WHERE shop_id = $1 AND source = 'ai'
        GROUP BY 1`,
      [shopId],
    ),
    queryOne<TopupRow>(
      `SELECT COALESCE(SUM(replies), 0)::int AS topup_replies
         FROM ai_topups WHERE shop_id = $1`,
      [shopId],
    ),
  ]);
  return computeAiUsageSummary(months, topups?.topup_replies ?? 0);
}

const DEMO_SUMMARY: AiUsageSummary = {
  usedThisMonth: 0,
  includedPerMonth: PRICING.includedAiRepliesPerMonth,
  topupBalance: 0,
  topupRemaining: 0,
  allowanceTotal: PRICING.includedAiRepliesPerMonth,
  remaining: PRICING.includedAiRepliesPerMonth,
};

/**
 * Gate for one AI reply: overdue/manual/cancelled pause, monthly
 * allowance, then the existing daily cap. Callers have already
 * authorised the shop (session member or verified webhook channel).
 */
export async function checkAiAllowance(shopId: string): Promise<AiAllowanceCheck> {
  if (!isDbConfigured() || !shopId) {
    return {
      ...DEMO_SUMMARY, allowed: true, reason: null,
      overdue: false, inGrace: false, graceEndsAt: null,
      dailyUsed: 0, dailyCap: 0, demo: true,
    };
  }
  try {
    const [subscription, summary, daily] = await Promise.all([
      queryOne<SubscriptionRow>(
        `SELECT status, current_period_end, paid_connections, paid_seats,
                ai_paused, grace_ends_at
           FROM shop_subscriptions WHERE shop_id = $1`,
        [shopId],
      ),
      getAiUsageSummary(shopId),
      checkDailyAiCap(shopId),
    ]);
    const pause = aiPauseState(subscription);
    const base: AiAllowanceCheck = {
      ...summary,
      allowed: true, reason: null,
      overdue: pause.overdue, inGrace: pause.inGrace,
      graceEndsAt: pause.graceEndsAt,
      dailyUsed: daily.used, dailyCap: daily.cap, demo: false,
    };
    if (pause.paused) {
      return {
        ...base, allowed: false,
        reason: pause.reason === 'overdue_past_grace'
          ? 'overdue_past_grace'
          : pause.reason === 'cancelled' ? 'cancelled' : 'manual_pause',
      };
    }
    if (summary.usedThisMonth >= summary.allowanceTotal) {
      return { ...base, allowed: false, reason: 'monthly_exhausted' };
    }
    if (daily.capped) {
      return { ...base, allowed: false, reason: 'daily_cap' };
    }
    return base;
  } catch (err) {
    console.error('[ai/allowance] check failed, failing open', err);
    return {
      ...DEMO_SUMMARY, allowed: true, reason: null,
      overdue: false, inGrace: false, graceEndsAt: null,
      dailyUsed: 0, dailyCap: 0, demo: false,
    };
  }
}

/** Customer-facing Burmese holding reply for a blocked AI reply. */
export function aiBlockHoldingReply(reason: AiBlockReason | null, shopName: string): string {
  if (reason === 'monthly_exhausted') return allowanceExhaustedHoldingReply(shopName);
  if (reason === 'overdue_past_grace' || reason === 'cancelled') {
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
    case 'cancelled':
      return 'AI replies are paused because this subscription is cancelled. ' +
        'Pay on the Billing page to reactivate. Rule-based replies still work.';
    case 'manual_pause':
      return 'AI replies are paused for this shop. Rule-based replies still work.';
    case 'daily_cap':
      return `Daily AI cap reached (${check.dailyUsed}/${check.dailyCap}). ` +
        'Rule-based replies still work.';
    default:
      return '';
  }
}
