import Link from 'next/link';
import { listAdminShops } from '@/lib/admin';
import { fmtMmk, aiAllowance } from '@/lib/pricing';

export const dynamic = 'force-dynamic';

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-xl font-bold tabular-nums text-slate-900">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-slate-500">{sub}</p>}
    </div>
  );
}

export default async function AdminOverview() {
  const { shops, demo } = await listAdminShops();
  const active = shops.filter((s) => s.status === 'active');
  const trial = shops.filter((s) => s.status === 'trial');
  const paused = shops.filter((s) => s.status === 'paused');
  const mrr = active.reduce((a, s) => a + s.monthlyTotal, 0);
  const aiUsed = shops.reduce((a, s) => a + s.aiUsedMonth, 0);
  return (
    <div className="py-5">
      {demo && <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
        Demo data. Set Supabase env + ADMIN_EMAILS to see live shops.</p>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Shops" value={String(shops.length)} sub={`${active.length} active · ${trial.length} trial · ${paused.length} paused`} />
        <Stat label="MRR (active)" value={fmtMmk(mrr)} sub="Monthly equivalent, excl. top-ups" />
        <Stat label="AI replies this month" value={aiUsed.toLocaleString()} sub="Across all shops" />
        <Stat label="Trial pipeline" value={fmtMmk(trial.reduce((a, s) => a + s.monthlyTotal, 0))} sub="If trials convert" />
      </div>
      <h2 className="mb-2 mt-6 text-sm font-bold text-slate-900">Shops needing attention</h2>
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        {shops.filter((s) => s.status !== 'active' || aiAllowance(s.aiUsedMonth, s.topupReplies).remaining < 100).map((s) => (
          <Link key={s.id} href={`/admin/shops/${s.id}`}
            className="flex min-h-11 items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 text-sm last:border-0 hover:bg-slate-50">
            <span className="min-w-0">
              <span className="block truncate font-medium text-slate-900">{s.name}</span>
              <span className="block truncate text-xs text-slate-500">{s.ownerEmail}</span>
            </span>
            <span className="shrink-0 text-right">
              <span className="block font-semibold capitalize text-slate-700">{s.status}</span>
              <span className="block text-xs tabular-nums text-slate-500">
                AI {s.aiUsedMonth}/{aiAllowance(s.aiUsedMonth, s.topupReplies).total}</span>
            </span>
          </Link>
        ))}
        {shops.length === 0 && <p className="px-4 py-6 text-sm text-slate-500">No shops yet.</p>}
      </div>
    </div>
  );
}
