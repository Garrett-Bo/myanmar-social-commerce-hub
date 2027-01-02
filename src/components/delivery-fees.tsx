'use client';
import React, { useEffect, useState } from 'react';
import { Truck, Plus, Search, Trash2 } from 'lucide-react';
import { apiJson, apiPost } from '@/lib/client-api';
import type { DeliveryFee } from '@/types';

/** Per-shop township delivery fee matrix. Real mode reads/writes
 *  delivery_fees via /api/delivery-fees; demo mode shows the built-in matrix,
 *  labelled, with local-only edits. */
export function DeliveryFees({ shopId }: { shopId: string }) {
  const [fees, setFees] = useState<DeliveryFee[]>([]);
  const [demo, setDemo] = useState(true);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [query, setQuery] = useState('');
  const [newTownship, setNewTownship] = useState('');
  const [savingId, setSavingId] = useState('');

  async function load() {
    if (!shopId) return;
    try {
      const r = await apiJson<{ fees: DeliveryFee[]; demo: boolean }>(`/api/delivery-fees?shopId=${encodeURIComponent(shopId)}`);
      setFees(r.fees); setDemo(r.demo); setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load delivery fees');
    }
  }
  useEffect(() => { void load(); }, [shopId]); // eslint-disable-line react-hooks/exhaustive-deps

  function patch(id: string, p: Partial<DeliveryFee>) {
    setFees((prev) => prev.map((f) => (f.id === id ? { ...f, ...p } : f)));
  }
  async function save(fee: DeliveryFee) {
    setSavingId(fee.id); setError(''); setNote('');
    try {
      const { fee: saved } = await apiPost<{ fee: DeliveryFee }>('/api/delivery-fees', { fee });
      patch(fee.id, saved);
      setNote(demo ? 'Demo mode: change kept on this screen only.' : `Saved ${fee.township}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save');
    } finally { setSavingId(''); }
  }
  async function seed() {
    setError(''); setNote('');
    try { await apiPost('/api/delivery-fees', { action: 'seed', shopId }); await load(); setNote('Default township fees added. Edit any row to match your rider rates.'); }
    catch (err) { setError(err instanceof Error ? err.message : 'Failed to seed'); }
  }
  async function removeFee(fee: DeliveryFee) {
    if (!window.confirm(`Delete the ${fee.township} delivery fee row?`)) return;
    setError(''); setNote('');
    if (demo || fee.id.startsWith('new-') || fee.id.startsWith('demo-')) {
      setFees((prev) => prev.filter((f) => f.id !== fee.id));
      setNote(demo ? 'Demo mode: row removed on this screen only.' : `Removed ${fee.township}.`);
      return;
    }
    try {
      const res = await fetch('/api/delivery-fees', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId, feeId: fee.id }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Delete failed (owner only)');
      setFees((prev) => prev.filter((f) => f.id !== fee.id));
      setNote(`Deleted ${fee.township} fee.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete fee');
    }
  }
  function addRow() {
    const township = newTownship.trim();
    if (!township) return;
    if (fees.some((f) => f.township.toLowerCase() === township.toLowerCase())) {
      setError(`${township} is already in the list.`); return;
    }
    setFees((prev) => [{ id: `new-${township}`, shopId, township, feeMmk: 3000, codAvailable: true, estDays: '1-2 Days', isActive: true }, ...prev]);
    setNewTownship(''); setQuery('');
  }

  const visible = fees.filter((f) =>
    !query || f.township.toLowerCase().includes(query.toLowerCase()) ||
    (f.region ?? '').toLowerCase().includes(query.toLowerCase()));
  const cell = 'min-h-11 px-2 py-1.5 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500';

  return (
    <section className="bg-white p-4 sm:p-6 rounded-xl border border-slate-200 space-y-4">
      <div>
        <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
          <Truck className="w-4 h-4 text-amber-600" /> Delivery fees by township
        </h2>
        <p className="text-xs text-slate-500 mt-1">
          Your shop&apos;s own rider rates. COD off = prepaid KPay/WavePay only for that township.
          {demo && ' Demo mode: built-in default matrix, edits are not saved.'}
        </p>
      </div>
      {error && <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
      {note && <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">{note}</p>}

      <div className="flex flex-col sm:flex-row gap-2">
        <label className="flex items-center gap-2 flex-1 border border-slate-300 rounded-lg px-3 min-h-11 bg-white">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search township or region"
            className="flex-1 min-w-0 text-sm focus:outline-none bg-transparent" />
        </label>
        <div className="flex gap-2">
          <input value={newTownship} onChange={(e) => setNewTownship(e.target.value)}
            placeholder="New township" className={`${cell} flex-1 sm:w-40`} />
          <button type="button" onClick={addRow}
            className="inline-flex items-center gap-1 min-h-11 px-3 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700">
            <Plus className="w-4 h-4" /> Add
          </button>
        </div>
      </div>

      {!demo && fees.length === 0 && (
        <div className="text-sm text-slate-600 space-y-2">
          <p>No delivery fees set for this shop yet.</p>
          <button type="button" onClick={() => void seed()}
            className="min-h-11 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold">
            Add default township fees
          </button>
        </div>
      )}

      <div className="overflow-x-auto -mx-4 sm:mx-0 px-4 sm:px-0">
        <table className="w-full text-left text-sm min-w-[560px]">
          <thead>
            <tr className="text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200">
              <th className="py-2 pr-3 font-semibold">Township</th>
              <th className="py-2 pr-3 font-semibold">Region</th>
              <th className="py-2 pr-3 font-semibold">Fee (MMK)</th>
              <th className="py-2 pr-3 font-semibold">COD</th>
              <th className="py-2 pr-3 font-semibold">Est. days</th>
              <th className="py-2 font-semibold text-right">Save</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visible.map((f) => (
              <tr key={f.id} className={f.isActive ? '' : 'opacity-50'}>
                <td className="py-2 pr-3 font-medium text-slate-900 whitespace-nowrap">{f.township}</td>
                <td className="py-2 pr-3 text-slate-500 whitespace-nowrap">{f.region ?? '—'}</td>
                <td className="py-2 pr-3">
                  <input inputMode="numeric" aria-label={`Fee for ${f.township}`} value={f.feeMmk}
                    onChange={(e) => patch(f.id, { feeMmk: Number(e.target.value.replace(/[^0-9]/g, '')) || 0 })}
                    className={`${cell} w-28`} />
                </td>
                <td className="py-2 pr-3">
                  <button type="button" aria-pressed={f.codAvailable}
                    onClick={() => patch(f.id, { codAvailable: !f.codAvailable })}
                    className={`min-h-11 px-3 rounded-lg text-xs font-semibold border ${
                      f.codAvailable ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-300'}`}>
                    {f.codAvailable ? 'COD yes' : 'Prepaid'}
                  </button>
                </td>
                <td className="py-2 pr-3">
                  <input aria-label={`Estimated days for ${f.township}`} value={f.estDays ?? ''}
                    onChange={(e) => patch(f.id, { estDays: e.target.value })} className={`${cell} w-28`} />
                </td>
                <td className="py-2 text-right whitespace-nowrap">
                  <button type="button" aria-label={`Delete ${f.township} fee`}
                    onClick={() => void removeFee(f)}
                    className="mr-1.5 inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-red-300 text-red-700">
                    <Trash2 className="h-4 w-4" />
                  </button>
                  <button type="button" disabled={savingId === f.id} onClick={() => void save(f)}
                    className="min-h-11 px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold disabled:opacity-50">
                    {savingId === f.id ? 'Saving…' : 'Save'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {visible.length === 0 && fees.length > 0 && <p className="text-sm text-slate-500 py-4">No township matches “{query}”.</p>}
      </div>
    </section>
  );
}
