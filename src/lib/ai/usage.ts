import 'server-only';

import { demoModeAllowed, isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import type { AgentResponse } from '@/lib/gemini-agent';

/**
 * Server-only AI cost/cap helpers. Daily cap = shops.ai_daily_reply_cap
 * when set, else AI_DAILY_CAP_DEFAULT (default 100). Never unlimited and
 * NaN-safe: a non-finite/negative env value falls back to 100, a cap of
 * 0 means AI is off. Counts source='ai' AND 'slip_vision' today (UTC),
 * so slip reading cannot bypass the daily cost cap.
 * Metering FAILS CLOSED: a broken usage query caps AI (rule/holding
 * replies still work) instead of uncapping spend.
 */

export function dailyCapDefault(): number {
  const n = Number(process.env.AI_DAILY_CAP_DEFAULT ?? 100);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 100;
}

export async function checkDailyAiCap(
  shopId: string,
): Promise<{ capped: boolean; used: number; cap: number }> {
  const fallbackCap = dailyCapDefault();
  if (!isDbConfigured() && demoModeAllowed()) {
    return { capped: false, used: 0, cap: fallbackCap };
  }
  if (!isDbConfigured() || !shopId) {
    return { capped: true, used: 0, cap: fallbackCap };
  }
  try {
    const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
    const row = await queryOne<{ cap: number | null; used: number }>(
      `SELECT s.ai_daily_reply_cap AS cap,
              (SELECT COUNT(*)::int FROM ai_usage_events u
                WHERE u.shop_id = s.id AND u.source IN ('ai', 'slip_vision')
                  AND u.created_at >= $2) AS used
         FROM shops s
        WHERE s.id = $1`,
      [shopId, dayStart],
    );
    if (!row) return { capped: true, used: 0, cap: fallbackCap };
    const rawCap = row.cap ?? fallbackCap;
    const cap = Number.isFinite(rawCap) && rawCap >= 0
      ? Math.floor(rawCap) : fallbackCap;
    const used = Math.max(0, Math.floor(row.used) || 0);
    return { capped: used >= cap, used, cap };
  } catch (err) {
    console.error('[ai/usage] daily cap check failed, failing CLOSED', err);
    return { capped: true, used: 0, cap: fallbackCap };
  }
}

/** Strict usage log: throws on failure so callers can fail closed. */
export async function logAiUsageStrict(
  shopId: string, provider: string, model: string | undefined,
  inputTokens: number, outputTokens: number, costMmk: number,
  source: 'ai' | 'rule' | 'slip_vision',
): Promise<void> {
  if (!shopId) throw new Error('logAiUsageStrict: shopId required');
  if (!isDbConfigured()) {
    if (demoModeAllowed()) return;
    throw new Error('logAiUsageStrict: database not configured');
  }
  await query(
    `INSERT INTO ai_usage_events
       (shop_id, provider, model, input_tokens, output_tokens, cost_mmk, source)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [shopId, provider, model ?? null,
     Math.max(0, Math.floor(inputTokens) || 0),
     Math.max(0, Math.floor(outputTokens) || 0),
     Number.isFinite(costMmk) ? costMmk : 0, source],
  );
}

/**
 * Log one reply's provider/model/tokens/cost. Awaited by reply paths
 * (not fire-and-forget) so metering cannot silently drift; throws on
 * failure in real mode.
 */
export async function logReplyUsage(
  shopId: string,
  response: Pick<AgentResponse, 'aiSource' | 'aiProvider' | 'aiModel' | 'inputTokens' | 'outputTokens' | 'costMmk'>,
): Promise<void> {
  if (!shopId) return;
  await logAiUsageStrict(
    shopId,
    response.aiProvider ?? 'rule',
    response.aiModel,
    response.inputTokens ?? 0,
    response.outputTokens ?? 0,
    response.costMmk ?? 0,
    response.aiSource ?? 'rule',
  );
}
