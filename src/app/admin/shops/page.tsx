import Link from 'next/link';
import { listAdminShops } from '@/lib/admin';
import { fmtMmk } from '@/lib/pricing';

export const dynamic = 'force-dynamic';

export default async function AdminShops({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q = '' } = await searchParams;
  const { shops, demo } = await listAdminShops();
  const filtered = shops.filter((s) =>
    `${s.name} ${s.ownerEmail} ${s.status}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="py-5">
      {demo && <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">Demo data.</p>}
      <form className="mb-3">
        <input name="q" defaultValue={q} placeholder="Search shop, email, status"
          className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm outline-none focus:border-amber-600 sm:max-w-sm" />
      </form>
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="hidden grid-cols-[1fr_110px_170px_130px_120px] gap-3 border-b border-slate-200 bg-slate-50 px-4 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500 md:grid">
          <span>Shop</span><span>Status</span><span>Connections / seats</span><span>AI this month</span><span className="text-right">Monthly</span>
        </div>
        {filtered.map((s) => (
          <Link key={s.id} href={`/admin/shops/${s.id}`}
            className="grid gap-1 border-b border-slate-100 px-4 py-3 text-sm last:border-0 hover:bg-slate-50 md:grid-cols-[1fr_110px_170px_130px_120px] md:items-center md:gap-3">
            <span className="min-w-0">
              <span className="block truncate font-medium text-slate-900">{s.name}</span>
              <span className="block truncate text-xs text-slate-500">{s.ownerEmail}</span>
            </span>
            <span className="capitalize text-slate-700">{s.status} · {s.cycle}</span>
            <span className="text-slate-600">{s.connections.join(', ') || 'none'} · {s.seats} seat{s.seats > 1 ? 's' : ''}</span>
            <span className="tabular-nums text-slate-600">{s.aiUsedMonth} replies</span>
            <span className="font-semibold tabular-nums text-slate-900 md:text-right">{fmtMmk(s.monthlyTotal)}</span>
          </Link>
        ))}
        {filtered.length === 0 && <p className="px-4 py-6 text-sm text-slate-500">No shops match.</p>}
      </div>
    </div>
  );
}
