import { listAdminShops, requireAdmin, isDbReal } from '@/lib/admin';
import { queryOne } from '@/lib/db/postgres';
import { fmtMmk, aiAllowance } from '@/lib/pricing';

export const dynamic = 'force-dynamic';

/** Admin analytics (server component; own Postgres, no client data access). */
export default async function AdminAnalytics() {
  const admin = await requireAdmin();
  if (!admin) return <p className="py-8 text-sm text-slate-600">Admin access required. Set ADMIN_EMAILS and sign in.</p>;
  const { shops, demo } = await listAdminShops();
  let aiCost = 0, topupRevenue = 0, pending = 0;
  if (isDbReal && !demo) {
    const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
    const row = await queryOne<{ ai_cost: string; topup_revenue: string; pending: number }>(
      `SELECT
         COALESCE((SELECT SUM(cost_mmk) FROM ai_usage_events WHERE created_at >= $1), 0) AS ai_cost,
         COALESCE((SELECT SUM(amount_mmk) FROM ai_topups WHERE created_at >= $1), 0) AS topup_revenue,
         (SELECT COUNT(*)::int FROM billing_requests WHERE status = 'pending') AS pending`,
      [monthStart],
    );
    aiCost = Number(row?.ai_cost ?? 0);
    topupRevenue = Number(row?.topup_revenue ?? 0);
    pending = row?.pending ?? 0;
  }
  const mrr = shops.filter((s) => s.status === 'active').reduce((a, s) => a + s.monthlyTotal, 0);
  const near = shops
    .map((s) => ({ s, ...aiAllowance(s.aiUsedMonth, s.topupReplies) }))
    .filter((x) => x.total > 0 && x.used / x.total >= 0.8);
  const Stat = ({ l, v }: { l: string; v: string }) => (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
      <p className="text-[11px] font-semibold uppercase text-slate-500">{l}</p>
      <p className="mt-1 text-xl font-bold tabular-nums">{v}</p>
    </div>
  );
  return (
    <div className="space-y-6 py-5">
      {demo && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          Demo data. Live figures appear after DATABASE_URL setup (docs/OWN_AUTH_SETUP.md).
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat l="MRR (active)" v={fmtMmk(mrr)} />
        <Stat l="AI cost this month" v={fmtMmk(aiCost)} />
        <Stat l="Top-up revenue" v={fmtMmk(topupRevenue)} />
        <Stat l="Pending billing" v={String(pending)} />
      </div>
      <section>
        <h2 className="mb-2 text-sm font-bold">Shops near AI cap (80%+)</h2>
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          {near.length === 0
            ? <p className="px-4 py-6 text-sm text-slate-500">No shops near cap.</p>
            : near.map(({ s, used, total }) => (
              <div key={s.id} className="border-b border-slate-100 px-4 py-3 last:border-0">
                <div className="flex justify-between text-sm">
                  <span className="font-medium">{s.name}</span>
                  <span className="tabular-nums">{used}/{total}</span>
                </div>
                <div className="mt-2 h-2 rounded bg-slate-100">
                  <div className={`h-2 rounded ${used >= total ? 'bg-red-500' : 'bg-amber-500'}`}
                    style={{ width: `${Math.min(100, (used / total) * 100)}%` }} />
                </div>
              </div>
            ))}
        </div>
      </section>
    </div>
  );
}
