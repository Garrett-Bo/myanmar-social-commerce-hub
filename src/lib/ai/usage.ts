import 'server-only';

import { isDbConfigured, queryOne } from '@/lib/db/postgres';
import { logAiUsage } from '@/lib/admin';
import type { AgentResponse } from '@/lib/gemini-agent';

/**
 * Server-only AI cost/cap helpers. Daily cap = shops.ai_daily_reply_cap when
 * set, else AI_DAILY_CAP_DEFAULT (default 100). Never unlimited: a cap of 0
 * means AI replies are off for the shop (rules/holding reply still work).
 * Counts only source='ai' events today (UTC day boundary; note for Bo).
 * Monthly allowance + overdue pause live in lib/ai/allowance.ts, which
 * calls checkDailyAiCap as its last gate. Helpers fail open on metering
 * errors except an explicit cap hit —
 * a broken usage query must not silence a shop, but a counted cap must hold.
 * Callers (chat route, webhook processor) have already authorised the shop:
 * session member / CHAT_API_KEY, or a signature-verified channel webhook.
 */
export async function checkDailyAiCap(shopId: string): Promise<{ capped: boolean; used: number; cap: number }> {
  const fallbackCap = Number(process.env.AI_DAILY_CAP_DEFAULT ?? 100);
  if (!isDbConfigured() || !shopId) return { capped: false, used: 0, cap: fallbackCap };
  try {
    const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
    const row = await queryOne<{ cap: number | null; used: number }>(
      `SELECT s.ai_daily_reply_cap AS cap,
              (SELECT COUNT(*)::int FROM ai_usage_events u
                WHERE u.shop_id = s.id AND u.source = 'ai'
                  AND u.created_at >= $2) AS used
         FROM shops s
        WHERE s.id = $1`,
      [shopId, dayStart],
    );
    const cap = row?.cap ?? fallbackCap;
    if (cap <= 0) return { capped: true, used: 0, cap };
    const used = row?.used ?? 0;
    return { capped: used >= cap, used, cap };
  } catch {
    return { capped: false, used: 0, cap: fallbackCap };
  }
}

/** Log one reply's provider/model/tokens/cost. Rule replies log cost 0. */
export async function logReplyUsage(
  shopId: string,
  response: Pick<AgentResponse, 'aiSource' | 'aiProvider' | 'aiModel' | 'inputTokens' | 'outputTokens' | 'costMmk'>,
): Promise<void> {
  if (!shopId) return;
  const source = response.aiSource ?? 'rule';
  await logAiUsage(
    shopId,
    response.aiProvider ?? 'rule',
    response.aiModel,
    response.inputTokens ?? 0,
    response.outputTokens ?? 0,
    response.costMmk ?? 0,
    source,
  );
}
