import { createAdminClient } from '@/lib/supabase/server';
import { isSupabaseReal, logAiUsage } from '@/lib/admin';
import type { AgentResponse } from '@/lib/gemini-agent';

/**
 * Server-only AI cost/cap helpers. Daily cap = shops.ai_daily_reply_cap when
 * set, else AI_DAILY_CAP_DEFAULT (default 100). Never unlimited: a cap of 0
 * means AI replies are off for the shop (rules/holding reply still work).
 * Counts only source='ai' events today (UTC day boundary; note for Bo).
 * All helpers fail open on metering errors except an explicit cap hit —
 * a broken usage query must not silence a shop, but a counted cap must hold.
 */
export async function checkDailyAiCap(shopId: string): Promise<{ capped: boolean; used: number; cap: number }> {
  const fallbackCap = Number(process.env.AI_DAILY_CAP_DEFAULT ?? 100);
  if (!isSupabaseReal || !shopId) return { capped: false, used: 0, cap: fallbackCap };
  try {
    const db = createAdminClient();
    const { data: shop } = await db.from('shops')
      .select('ai_daily_reply_cap').eq('id', shopId).maybeSingle();
    const cap = shop?.ai_daily_reply_cap ?? fallbackCap;
    if (cap <= 0) return { capped: true, used: 0, cap };
    const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
    const { count } = await db.from('ai_usage_events')
      .select('id', { count: 'exact', head: true })
      .eq('shop_id', shopId).eq('source', 'ai')
      .gte('created_at', dayStart.toISOString());
    const used = count ?? 0;
    return { capped: used >= cap, used, cap };
  } catch {
    return { capped: false, used: 0, cap: fallbackCap };
  }
}

/** Log one reply's provider/model/tokens/cost. Rule replies log cost 0. */
export async function logReplyUsage(shopId: string, response: AgentResponse): Promise<void> {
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
