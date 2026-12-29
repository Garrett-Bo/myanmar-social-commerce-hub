import { createClient, createAdminClient } from '@/lib/supabase/server';
import { calculateMonthly, type Channel } from '@/lib/pricing';

/** Admin access: ADMIN_EMAILS env, comma-separated. Server only. */
export function isAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const list = (process.env.ADMIN_EMAILS ?? '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.includes(email.toLowerCase());
}

export const isSupabaseReal = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
);

export interface AdminShopRow {
  id: string; name: string; ownerEmail: string; createdAt: string;
  status: string; cycle: 'monthly' | 'annual'; baseIncludedChannel: 'tiktok' | 'viber';
  connections: Channel[]; seats: number; aiUsedMonth: number; topupReplies: number;
  monthlyTotal: number; currentPeriodEnd: string | null;
}

/** Demo rows so Bo can preview the admin UI before Supabase setup. Labelled in UI. */
export const DEMO_SHOPS: AdminShopRow[] = [
  { id: 'demo-1', name: 'Aung Thu Kha Trend Shop', ownerEmail: 'owner@example.com', createdAt: '2026-12-01',
    status: 'active', cycle: 'monthly', baseIncludedChannel: 'tiktok',
    connections: ['tiktok', 'messenger'], seats: 2, aiUsedMonth: 342, topupReplies: 0,
    monthlyTotal: 45000, currentPeriodEnd: '2027-01-01' },
  { id: 'demo-2', name: 'Shwe Yoke Lay Cosmetics', ownerEmail: 'seller@example.com', createdAt: '2026-12-15',
    status: 'trial', cycle: 'monthly', baseIncludedChannel: 'viber',
    connections: ['viber'], seats: 1, aiUsedMonth: 87, topupReplies: 0,
    monthlyTotal: 30000, currentPeriodEnd: null },
  { id: 'demo-3', name: 'Mandalay Phone Accessories', ownerEmail: 'shop@example.com', createdAt: '2026-11-20',
    status: 'paused', cycle: 'annual', baseIncludedChannel: 'tiktok',
    connections: ['tiktok', 'messenger', 'telegram'], seats: 4, aiUsedMonth: 0, topupReplies: 500,
    monthlyTotal: 60000, currentPeriodEnd: '2027-11-20' },
];

/** Returns admin email, or null. In demo mode (no Supabase) returns 'demo'. */
export async function requireAdmin(): Promise<string | null> {
  if (!isSupabaseReal) return 'demo';
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    return isAdminEmail(user?.email) ? (user!.email as string) : null;
  } catch { return null; }
}

export async function listAdminShops(): Promise<{ shops: AdminShopRow[]; demo: boolean }> {
  if (!isSupabaseReal) return { shops: DEMO_SHOPS, demo: true };
  const db = createAdminClient();
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  const [{ data: shops }, { data: subs }, { data: members }, { data: channels }, { data: usage }, { data: topups }] =
    await Promise.all([
      db.from('shops').select('id,name,owner_email,created_at').order('created_at', { ascending: false }),
      db.from('shop_subscriptions').select('*'),
      db.from('shop_members').select('shop_id'),
      db.from('channel_connections').select('shop_id,platform,is_active').eq('is_active', true),
      db.from('ai_usage_events').select('shop_id').gte('created_at', monthStart.toISOString()),
      db.from('ai_topups').select('shop_id,replies'),
    ]);
  const count = (rows: any[] | null, id: string) => (rows ?? []).filter((r) => r.shop_id === id).length;
  const rows: AdminShopRow[] = (shops ?? []).map((s: any) => {
    const sub = (subs ?? []).find((x: any) => x.shop_id === s.id);
    const conns = (channels ?? []).filter((c: any) => c.shop_id === s.id)
      .map((c: any) => (c.platform === 'facebook' ? 'messenger' : c.platform) as Channel);
    const billable = {
      cycle: (sub?.cycle ?? 'monthly') as 'monthly' | 'annual',
      baseIncludedChannel: (sub?.base_included_channel ?? 'tiktok') as 'tiktok' | 'viber',
      connections: conns, seats: Math.max(1, count(members, s.id)),
    };
    return {
      id: s.id, name: s.name, ownerEmail: s.owner_email, createdAt: s.created_at,
      status: sub?.status ?? 'trial', ...billable,
      aiUsedMonth: count(usage, s.id),
      topupReplies: (topups ?? []).filter((t: any) => t.shop_id === s.id)
        .reduce((a: number, t: any) => a + t.replies, 0),
      monthlyTotal: calculateMonthly(billable).total,
      currentPeriodEnd: sub?.current_period_end ?? null,
    };
  });
  return { shops: rows, demo: false };
}

export async function audit(adminEmail: string, action: string, shopId: string, detail: object) {
  if (!isSupabaseReal) return;
  try {
    await createAdminClient().from('admin_audit_log')
      .insert({ admin_email: adminEmail, action, shop_id: shopId, detail });
  } catch { /* audit must never break the action */ }
}

/** Best-effort AI usage metering. Never throws. */
export async function logAiUsage(shopId: string, provider = 'gemini', model?: string,
  inputTokens = 0, outputTokens = 0, costMmk = 0,
  source: 'ai' | 'rule' | 'slip_vision' = 'ai') {
  if (!isSupabaseReal || !shopId) return;
  const row = {
    shop_id: shopId, provider, model: model ?? null,
    input_tokens: inputTokens, output_tokens: outputTokens, cost_mmk: costMmk,
  };
  try {
    const { error } = await createAdminClient().from('ai_usage_events')
      .insert({ ...row, source });
    // Pre-migration-007 databases have no `source` column: retry without it
    // so metering is not lost during Bo's manual setup window.
    if (error) await createAdminClient().from('ai_usage_events').insert(row);
  } catch { /* metering must never break a reply */ }
}
