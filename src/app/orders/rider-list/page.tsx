'use client';
import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Printer, ArrowLeft } from 'lucide-react';
import { useAuth } from '@/context/auth-context';
import { apiJson } from '@/lib/client-api';
import type { Order } from '@/types';

/** Printable rider list: confirmed/shipped orders grouped by township.
 *  COD rows show cash to collect; prepaid rows show 0 to collect.
 *  Print CSS (globals.css) renders a plain bordered table. */
export default function RiderListPage() {
  const { currentShop, isDemo } = useAuth();
  const [orders, setOrders] = useState<Order[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [scope, setScope] = useState<'today' | 'all'>('today');

  useEffect(() => {
    async function load() {
      setLoading(true); setError('');
      try { const { orders } = await apiJson<{ orders: Order[] }>(`/api/orders?shopId=${encodeURIComponent(currentShop.id)}`); setOrders(orders); }
      catch (err) { setError(err instanceof Error ? err.message : 'Failed to load orders'); }
      finally { setLoading(false); }
    }
    if (currentShop.id) void load();
  }, [currentShop.id]);

  const rows = useMemo(() => {
    const today = new Date().toDateString();
    return orders
      .filter((o) => o.status === 'confirmed' || o.status === 'shipped')
      .filter((o) => scope === 'all' || new Date(o.createdAt).toDateString() === today || Number.isNaN(Date.parse(o.createdAt)))
      .sort((a, b) => a.township.localeCompare(b.township) || a.customerName.localeCompare(b.customerName));
  }, [orders, scope]);

  const collectTotal = rows
    .filter((o) => (o.paymentType ?? (o.paymentMethod === 'cod' ? 'cod' : 'prepaid')) === 'cod')
    .reduce((acc, o) => acc + o.totalMmk, 0);

  return (
    <div className="flex-1 bg-slate-50 p-4 sm:p-6 overflow-y-auto">
      <div className="max-w-5xl mx-auto space-y-4">
        <div className="no-print flex flex-wrap items-center justify-between gap-3">
          <div>
            <Link href="/orders" className="inline-flex items-center gap-1 text-sm text-slate-600 min-h-11">
              <ArrowLeft className="w-4 h-4" /> Orders
            </Link>
            <h1 className="text-xl font-bold text-slate-900">Rider list</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Confirmed and shipped orders for delivery. {isDemo && 'Demo mode: sample orders.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex rounded-lg border border-slate-300 bg-white p-0.5 text-sm font-medium">
              {(['today', 'all'] as const).map((s) => (
                <button key={s} type="button" onClick={() => setScope(s)}
                  className={`min-h-11 px-3 rounded-md ${scope === s ? 'bg-slate-900 text-white' : 'text-slate-600'}`}>
                  {s === 'today' ? 'Today' : 'All open'}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 min-h-11 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold">
              <Printer className="w-4 h-4" /> Print
            </button>
          </div>
        </div>

        {loading && <p className="text-sm text-slate-500">Loading orders…</p>}
        {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}

        <div className="print-area bg-white border border-slate-200 rounded-xl p-4 sm:p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-slate-200">
            <h2 className="font-bold text-slate-900 burmese-heading">{currentShop.name || 'Shop'} — delivery list</h2>
            <p className="text-sm text-slate-600">
              {rows.length} orders · COD to collect: <strong className="text-slate-900">{collectTotal.toLocaleString()} MMK</strong>
            </p>
          </div>
          {rows.length === 0 && !loading ? (
            <p className="text-sm text-slate-500 py-6">No confirmed orders {scope === 'today' ? 'today' : ''} yet. Confirm an order first, then it appears here.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm min-w-[720px]">
                <thead>
                  <tr className="text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200">
                    <th className="py-2 pr-3 font-semibold">Customer</th>
                    <th className="py-2 pr-3 font-semibold">Phone</th>
                    <th className="py-2 pr-3 font-semibold">Township / address</th>
                    <th className="py-2 pr-3 font-semibold">Items</th>
                    <th className="py-2 pr-3 font-semibold">Payment</th>
                    <th className="py-2 font-semibold text-right">Collect (MMK)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((o) => {
                    const isCod = (o.paymentType ?? (o.paymentMethod === 'cod' ? 'cod' : 'prepaid')) === 'cod';
                    return (
                      <tr key={o.id} className="align-top">
                        <td className="py-2.5 pr-3 font-medium text-slate-900 burmese-text">{o.customerName}</td>
                        <td className="py-2.5 pr-3 font-mono text-slate-700 whitespace-nowrap">{o.customerPhone}</td>
                        <td className="py-2.5 pr-3 text-slate-700">
                          <span className="font-medium text-slate-900 burmese-text">{o.township}</span>
                          <span className="block text-xs text-slate-500 burmese-text">{o.fullAddress}</span>
                          <span className="block text-xs text-slate-400">Delivery fee {o.deliveryFeeMmk.toLocaleString()} MMK</span>
                        </td>
                        <td className="py-2.5 pr-3 text-slate-700 burmese-text">
                          {o.items.map((it, i) => <span key={i} className="block">{it.name} × {it.quantity}</span>)}
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">
                          <span className={`inline-block px-2 py-0.5 rounded text-[11px] font-bold border ${
                            isCod ? 'bg-amber-50 text-amber-900 border-amber-200' : 'bg-slate-100 text-slate-700 border-slate-200'}`}>
                            {isCod ? 'COD' : `Prepaid ${o.paymentMethod.toUpperCase()}`}
                          </span>
                        </td>
                        <td className="py-2.5 text-right font-semibold text-slate-900 whitespace-nowrap">
                          {isCod ? o.totalMmk.toLocaleString() : '0'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
