import { notFound } from 'next/navigation';
import { listAdminShops } from '@/lib/admin';
import { calculateMonthly, aiAllowance, fmtMmk, PRICING } from '@/lib/pricing';
import { setStatus, extendTrial, grantTopup, recordPayment } from './actions';

export const dynamic = 'force-dynamic';
const btn = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:border-amber-600 hover:text-amber-800';
const primary = 'min-h-11 rounded-lg bg-amber-600 px-3 text-sm font-semibold text-white hover:bg-amber-700';

export default async function AdminShopDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { shops, demo } = await listAdminShops();
  const shop = shops.find((s) => s.id === id);
  if (!shop) notFound();
  const price = calculateMonthly(shop);
  const ai = aiAllowance(shop.aiUsedMonth, shop.topupReplies);
  const pct = Math.min(100, Math.round((ai.used / ai.total) * 100));
  return (
    <div className="py-5">
      {demo && <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
        Demo shop — actions are preview only until a database is connected.</p>}
      <h2 className="text-lg font-bold text-slate-900">{shop.name}</h2>
      <p className="text-sm text-slate-500">{shop.ownerEmail} · joined {shop.createdAt.slice(0, 10)}</p>

      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Plan</h3>
          <dl className="mt-2 space-y-1 text-sm tabular-nums">
            <div className="flex justify-between"><dt className="text-slate-500">Status</dt><dd className="font-medium capitalize">{shop.status}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Cycle</dt><dd className="capitalize">{shop.cycle}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Base ({shop.baseIncludedChannel} incl.)</dt><dd>{fmtMmk(price.base)}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Connections</dt><dd>{fmtMmk(price.connections)}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Seats ({shop.seats})</dt><dd>{fmtMmk(price.seats)}</dd></div>
            <div className="flex justify-between border-t border-slate-100 pt-1 font-bold"><dt>Monthly</dt><dd>{fmtMmk(price.total)}</dd></div>
          </dl>
          <p className="mt-2 text-xs text-slate-500">Channels: {shop.connections.join(', ') || 'none connected'}</p>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">AI replies this month</h3>
          <p className="mt-2 text-2xl font-bold tabular-nums text-slate-900">{ai.used}<span className="text-sm font-medium text-slate-500"> / {ai.total}</span></p>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
            <div className={`h-full ${pct > 85 ? 'bg-red-500' : 'bg-amber-600'}`} style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-2 text-xs text-slate-500">{ai.remaining} remaining · top-up {fmtMmk(PRICING.topupPrice)} / {PRICING.topupReplies}</p>
          <form action={grantTopup.bind(null, shop.id)} className="mt-3">
            <button className={primary}>Grant top-up (+{PRICING.topupReplies})</button>
          </form>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Actions</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            <form action={setStatus.bind(null, shop.id, 'active')}><button className={btn}>Activate</button></form>
            <form action={setStatus.bind(null, shop.id, 'paused')}><button className={btn}>Pause</button></form>
            <form action={extendTrial.bind(null, shop.id)}><button className={btn}>Extend trial 14d</button></form>
          </div>
          <form action={recordPayment.bind(null, shop.id)} className="mt-4 space-y-2">
            <label className="block text-xs font-medium text-slate-600">Record payment (MMK)
              <input name="amount" type="number" min="0" defaultValue={shop.monthlyTotal}
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 text-sm" /></label>
            <div className="flex gap-2">
              <select name="method" className="min-h-11 rounded-lg border border-slate-300 px-2 text-sm">
                <option value="kpay">KPay</option><option value="wavepay">WavePay</option><option value="cash">Cash</option>
              </select>
              <input name="period" placeholder="2027-01" className="min-h-11 w-full rounded-lg border border-slate-300 px-3 text-sm" />
            </div>
            <button className={primary}>Record payment + activate</button>
          </form>
        </section>
      </div>
    </div>
  );
}
