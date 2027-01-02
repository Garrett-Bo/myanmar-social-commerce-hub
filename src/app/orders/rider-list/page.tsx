'use client';
import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Printer, ArrowLeft, Download, Share2 } from 'lucide-react';
import { useAuth } from '@/context/auth-context';
import { apiJson, apiPatch, apiPost } from '@/lib/client-api';
import type { Order } from '@/types';

/** Printable rider list: confirmed/shipped orders grouped by township.
 *  COD rows show cash to collect; prepaid rows show 0 to collect.
 *  Print CSS (globals.css) renders a plain bordered table. */
export default function RiderListPage() {
  const { currentShop, isDemo } = useAuth();
  const [orders, setOrders] = useState<Order[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [scope, setScope] = useState<'today' | 'all' | 'date'>('today');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [riders, setRiders] = useState<{ id: string; name: string; phone?: string }[]>([]);
  const [newRider, setNewRider] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    async function load() {
      setLoading(true); setError('');
      try {
        const { orders } = await apiJson<{ orders: Order[] }>(
          `/api/orders?shopId=${encodeURIComponent(currentShop.id)}&limit=200`);
        setOrders(orders);
        apiJson<{ riders: { id: string; name: string; phone?: string }[] }>(
          `/api/riders?shopId=${encodeURIComponent(currentShop.id)}`)
          .then((d) => setRiders(d.riders ?? [])).catch(() => undefined);
      }
      catch (err) { setError(err instanceof Error ? err.message : 'Failed to load orders'); }
      finally { setLoading(false); }
    }
    if (currentShop.id) void load();
  }, [currentShop.id]);

  const rows = useMemo(() => {
    const today = new Date().toDateString();
    return orders
      .filter((o) => ['confirmed', 'shipped', 'delivered'].includes(o.status))
      .filter((o) => {
        if (scope === 'all') return true;
        const created = new Date(o.createdAt);
        if (Number.isNaN(created.getTime())) return scope === 'today';
        if (scope === 'date') return created.toISOString().slice(0, 10) === date;
        return created.toDateString() === today;
      })
      .sort((a, b) => a.township.localeCompare(b.township) || a.customerName.localeCompare(b.customerName));
  }, [orders, scope, date]);

  async function assignRider(order: Order, riderId: string) {
    try {
      const { order: updated } = await apiPatch<{ order: Order }>('/api/orders', {
        shopId: currentShop.id, orderId: order.id,
        edit: { riderId: riderId || null } });
      setOrders((prev) => prev.map((o) => o.id === order.id
        ? { ...updated, riderName: riders.find((r) => r.id === riderId)?.name }
        : o));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not assign rider');
    }
  }

  async function markDelivered(order: Order, collectCod: boolean) {
    try {
      if (order.status !== 'delivered') {
        await apiPatch('/api/orders', {
          shopId: currentShop.id, orderId: order.id, status: 'delivered' });
      }
      if (collectCod) {
        await apiPatch('/api/orders', {
          shopId: currentShop.id, orderId: order.id,
          edit: { codCollectedAmountMmk: order.totalMmk } });
      }
      setOrders((prev) => prev.map((o) => o.id === order.id
        ? { ...o, status: 'delivered' as const,
            codCollectedAmountMmk: collectCod ? o.totalMmk : o.codCollectedAmountMmk,
            codCollectedAt: collectCod ? new Date().toISOString() : o.codCollectedAt }
        : o));
      setNote(collectCod
        ? `Delivered and COD ${order.totalMmk.toLocaleString()} MMK collected (owner records collection).`
        : 'Marked delivered.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not mark delivered');
    }
  }

  async function addRider() {
    if (!newRider.trim()) return;
    try {
      const { rider } = await apiPost<{ rider: { id: string; name: string } }>(
        '/api/riders', { shopId: currentShop.id, name: newRider.trim() });
      setRiders((prev) => [...prev, rider]);
      setNewRider('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add rider (owner only)');
    }
  }

  function exportCsv() {
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [
      ['customer', 'phone', 'township', 'address', 'items', 'payment',
       'collect_mmk', 'status', 'rider', 'cod_collected_mmk'].join(','),
      ...rows.map((o) => {
        const isCod = (o.paymentType ?? (o.paymentMethod === 'cod' ? 'cod' : 'prepaid')) === 'cod';
        return [o.customerName, o.customerPhone, o.township, o.fullAddress,
          o.items.map((i) => `${i.name} x${i.quantity}`).join('; '),
          isCod ? 'COD' : o.paymentMethod, isCod ? o.totalMmk : 0,
          o.status, o.riderName ?? '', o.codCollectedAmountMmk ?? '']
          .map(esc).join(',');
      }),
    ].join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = `rider-list-${date}.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  async function shareList() {
    const text = rows.map((o) => {
      const isCod = (o.paymentType ?? (o.paymentMethod === 'cod' ? 'cod' : 'prepaid')) === 'cod';
      return `${o.customerName} · ${o.customerPhone} · ${o.township} · ${isCod ? `collect ${o.totalMmk.toLocaleString()} MMK` : 'prepaid'}`;
    }).join('\n');
    const payload = `${currentShop.name || 'Shop'} delivery list (${rows.length})\n${text}`;
    try {
      if (navigator.share) await navigator.share({ title: 'Rider list', text: payload });
      else {
        await navigator.clipboard.writeText(payload);
        setNote('Rider list copied — paste it to your rider.');
      }
    } catch { /* user cancelled share */ }
  }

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
              Confirmed, shipped and delivered orders for the chosen date. {isDemo && 'Demo mode: sample orders.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex rounded-lg border border-slate-300 bg-white p-0.5 text-sm font-medium">
              {(['today', 'date', 'all'] as const).map((s) => (
                <button key={s} type="button" onClick={() => setScope(s)}
                  className={`min-h-11 px-3 rounded-md ${scope === s ? 'bg-slate-900 text-white' : 'text-slate-600'}`}>
                  {s === 'today' ? 'Today' : s === 'date' ? 'Pick date' : 'All open'}
                </button>
              ))}
            </div>
            {scope === 'date' && (
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
                aria-label="Delivery date"
                className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm" />
            )}
            <button type="button" onClick={exportCsv}
              className="inline-flex items-center gap-1.5 min-h-11 px-4 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-700">
              <Download className="w-4 h-4" /> CSV
            </button>
            <button type="button" onClick={() => void shareList()}
              className="inline-flex items-center gap-1.5 min-h-11 px-4 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-700">
              <Share2 className="w-4 h-4" /> Share
            </button>
            <button type="button" onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 min-h-11 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold">
              <Printer className="w-4 h-4" /> Print
            </button>
          </div>
        </div>

        <div className="no-print flex flex-col sm:flex-row gap-2">
          <input value={newRider} onChange={(e) => setNewRider(e.target.value)}
            placeholder="Add rider name (owner)"
            className="min-h-11 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm" />
          <button type="button" onClick={() => void addRider()}
            className="min-h-11 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white">
            Add rider
          </button>
        </div>
        {note && <p className="no-print text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">{note}</p>}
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
                    <th className="py-2 pr-3 font-semibold text-right">Collect (MMK)</th>
                    <th className="py-2 pr-3 font-semibold no-print">Rider</th>
                    <th className="py-2 font-semibold no-print">Done</th>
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
                        <td className="py-2.5 pr-3 text-right font-semibold text-slate-900 whitespace-nowrap">
                          {isCod ? o.totalMmk.toLocaleString() : '0'}
                          {o.codCollectedAt && (
                            <span className="block text-xs font-semibold text-emerald-700">
                              Collected {(o.codCollectedAmountMmk ?? 0).toLocaleString()}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 pr-3 no-print">
                          <select aria-label={`Rider for ${o.customerName}`}
                            value={o.riderId ?? ''}
                            onChange={(e) => void assignRider(o, e.target.value)}
                            className="min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-xs">
                            <option value="">Unassigned</option>
                            {riders.map((r) => (
                              <option key={r.id} value={r.id}>{r.name}</option>
                            ))}
                          </select>
                          {o.riderName && <span className="hidden print:block">{o.riderName}</span>}
                        </td>
                        <td className="py-2.5 no-print whitespace-nowrap">
                          {o.status === 'delivered' ? (
                            <span className="text-xs font-bold text-emerald-700">Delivered</span>
                          ) : (
                            <span className="flex gap-1.5">
                              <button type="button" onClick={() => void markDelivered(o, false)}
                                className="min-h-11 rounded-lg bg-emerald-700 px-2.5 text-xs font-semibold text-white">
                                Delivered
                              </button>
                              {isCod && !o.codCollectedAt && (
                                <button type="button" onClick={() => void markDelivered(o, true)}
                                  className="min-h-11 rounded-lg bg-amber-600 px-2.5 text-xs font-semibold text-white">
                                  + COD collected
                                </button>
                              )}
                            </span>
                          )}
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
