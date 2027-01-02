import 'server-only';

import { demoModeAllowed, isDbConfigured, query } from '@/lib/db/postgres';
import { requireAdmin as requireAdminUser } from '@/lib/auth/require';
import { calculateMonthly, type Channel } from '@/lib/pricing';

/** Admin access: ADMIN_EMAILS env, comma-separated. Server only. */
export function isAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const list = (process.env.ADMIN_EMAILS ?? '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.includes(email.toLowerCase());
}

/** Real mode = DATABASE_URL set. */
export const isDbReal = isDbConfigured();

export interface AdminShopRow {
  id: string; name: string; ownerEmail: string; createdAt: string;
  status: string; cycle: 'monthly' | 'annual'; baseIncludedChannel: 'tiktok' | 'viber';
  connections: Channel[]; seats: number; aiUsedMonth: number; topupReplies: number;
  monthlyTotal: number; currentPeriodEnd: string | null;
}

/** Demo rows so Bo can preview the admin UI before database setup. Labelled in UI. */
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

/** Returns admin email, or null. In demo mode (no DATABASE_URL) returns
 *  'demo' so Bo can preview the labelled demo admin UI. Real mode delegates
 *  to requireAdmin() (session + ADMIN_EMAILS) and maps its AuthError to
 *  null, preserving the admin layout/page contract. */
export async function requireAdmin(): Promise<string | null> {
  if (!isDbConfigured()) return demoModeAllowed() ? 'demo' : null;
  try {
    const user = await requireAdminUser();
    return user.email;
  } catch { return null; }
}

function iso(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

export async function listAdminShops(): Promise<{ shops: AdminShopRow[]; demo: boolean }> {
  if (!isDbConfigured()) {
    return demoModeAllowed() ? { shops: DEMO_SHOPS, demo: true } : { shops: [], demo: false };
  }
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  // Aggregated in SQL; channel access_token is never selected here.
  const rows = await query<{
    id: string; name: string; owner_email: string; created_at: string | Date;
    status: string | null; cycle: string | null; base_included_channel: string | null;
    current_period_end: string | Date | null;
    connections: string[] | null; seats: number; ai_used_month: number;
    topup_replies: number;
  }>(
    `SELECT s.id, s.name, s.owner_email, s.created_at,
            sub.status, sub.cycle, sub.base_included_channel, sub.current_period_end,
            COALESCE((SELECT array_agg(c.platform ORDER BY c.platform)
                        FROM channel_connections c
                       WHERE c.shop_id = s.id AND c.is_active = true), '{}') AS connections,
            (SELECT COUNT(*)::int FROM shop_members m WHERE m.shop_id = s.id) AS seats,
            (SELECT COUNT(*)::int FROM ai_usage_events u
              WHERE u.shop_id = s.id AND u.created_at >= $1) AS ai_used_month,
            COALESCE((SELECT SUM(t.replies)::int FROM ai_topups t
                       WHERE t.shop_id = s.id), 0) AS topup_replies
       FROM shops s
       LEFT JOIN shop_subscriptions sub ON sub.shop_id = s.id
      ORDER BY s.created_at DESC`,
    [monthStart],
  );
  const shops: AdminShopRow[] = rows.map((s) => {
    const conns = (s.connections ?? [])
      .map((platform) => (platform === 'facebook' ? 'messenger' : platform) as Channel);
    const billable = {
      cycle: (s.cycle ?? 'monthly') as 'monthly' | 'annual',
      baseIncludedChannel: (s.base_included_channel ?? 'tiktok') as 'tiktok' | 'viber',
      connections: conns, seats: Math.max(1, s.seats),
    };
    return {
      id: s.id, name: s.name, ownerEmail: s.owner_email,
      createdAt: iso(s.created_at) ?? '',
      status: s.status ?? 'trial', ...billable,
      aiUsedMonth: s.ai_used_month,
      topupReplies: s.topup_replies,
      monthlyTotal: calculateMonthly(billable).total,
      currentPeriodEnd: iso(s.current_period_end),
    };
  });
  return { shops, demo: false };
}

export async function audit(adminEmail: string, action: string, shopId: string, detail: object) {
  if (!isDbConfigured()) return;
  try {
    await query(
      'INSERT INTO admin_audit_log (admin_email, action, shop_id, detail) VALUES ($1, $2, $3, $4::jsonb)',
      [adminEmail, action, shopId || null, JSON.stringify(detail)],
    );
  } catch { /* audit must never break the action */ }
}

/** Best-effort AI usage metering. Never throws. */
export async function logAiUsage(shopId: string, provider = 'gemini', model?: string,
  inputTokens = 0, outputTokens = 0, costMmk = 0,
  source: 'ai' | 'rule' | 'slip_vision' = 'ai') {
  if (!isDbConfigured() || !shopId) return;
  try {
    await query(
      `INSERT INTO ai_usage_events
         (shop_id, provider, model, input_tokens, output_tokens, cost_mmk, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [shopId, provider, model ?? null, inputTokens, outputTokens, costMmk, source],
    );
  } catch { /* metering must never break a reply */ }
}
