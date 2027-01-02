'use client';
import React, { useCallback, useEffect, useState } from 'react';
import { LifeBuoy, Search } from 'lucide-react';

type Row = Record<string, unknown>;
const fmt = (v: unknown) => v === null || v === undefined ? '—' : String(v);

/** Admin support (30): audit log, billing history search, shop timeline
 *  with notes and channel errors. Data from /api/admin/support. */
export default function AdminSupportPage() {
  const [view, setView] = useState<'audit' | 'billing' | 'shop'>('audit');
  const [search, setSearch] = useState('');
  const [shopId, setShopId] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [shopData, setShopData] = useState<Row | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);

  const load = useCallback(async (nextOffset = 0) => {
    setLoading(true); setError('');
    try {
      const params = new URLSearchParams({ view, limit: '50', offset: String(nextOffset) });
      if (search.trim()) params.set('search', search.trim());
      if (view === 'shop') {
        if (!shopId.trim()) { setError('Enter a shop ID.'); return; }
        params.set('shopId', shopId.trim());
      }
      const res = await fetch(`/api/admin/support?${params}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not load support data');
      if (data.demo) { setError('Demo mode: set DATABASE_URL for live support data.'); setRows([]); return; }
      if (view === 'shop') setShopData(data);
      else {
        setRows(nextOffset ? (prev) => [...prev, ...(data.rows ?? [])] : (data.rows ?? []));
        setHasMore(Boolean(data.hasMore));
        setOffset(nextOffset);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load support data');
    } finally { setLoading(false); }
  }, [view, search, shopId]);

  useEffect(() => { if (view !== 'shop') void load(0); }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  async function addNote() {
    if (!note.trim() || !shopId.trim()) return;
    const res = await fetch('/api/admin/support', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shopId: shopId.trim(), note: note.trim() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setError(data.error || 'Could not add note'); return; }
    setNote(''); void load(0);
  }

  const timeline = (shopData?.timeline as Row[] | undefined) ?? [];
  const channels = (shopData?.channels as Row[] | undefined) ?? [];

  return (
    <div className="py-5 space-y-4">
      <h1 className="text-lg font-bold text-slate-900 flex items-center gap-2">
        <LifeBuoy className="h-5 w-5 text-amber-600" /> Support
      </h1>
      <div className="flex flex-wrap gap-2 text-sm font-medium">
        {(['audit', 'billing', 'shop'] as const).map((v) => (
          <button key={v} type="button" onClick={() => setView(v)}
            className={`min-h-11 rounded-lg px-4 ${view === v
              ? 'bg-slate-900 text-white' : 'border border-slate-300 bg-white text-slate-700'}`}>
            {v === 'audit' ? 'Audit log' : v === 'billing' ? 'Billing history' : 'Shop timeline'}
          </button>
        ))}
      </div>
      <div className="flex flex-col sm:flex-row gap-2">
        {view === 'shop' ? (
          <input value={shopId} onChange={(e) => setShopId(e.target.value)}
            placeholder="Shop ID (UUID)"
            className="min-h-11 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm font-mono" />
        ) : (
          <label className="flex min-h-11 flex-1 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3">
            <Search className="h-4 w-4 text-slate-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void load(0)}
              placeholder={view === 'audit' ? 'Search admin, action, detail' : 'Search txn, sender, shop, owner'}
              className="min-w-0 flex-1 text-sm focus:outline-none" />
          </label>
        )}
        <button type="button" onClick={() => void load(0)}
          className="min-h-11 rounded-lg bg-amber-600 px-4 text-sm font-semibold text-white">
          {loading ? 'Loading…' : 'Search'}
        </button>
      </div>
      {error && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}

      {view !== 'shop' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm min-w-[640px]">
            <thead><tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500">
              <th className="px-4 py-2 font-semibold">When</th>
              <th className="px-4 py-2 font-semibold">{view === 'audit' ? 'Admin / action' : 'Shop / kind'}</th>
              <th className="px-4 py-2 font-semibold">Detail</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => (
                <tr key={fmt(r.id)} className="align-top">
                  <td className="px-4 py-2.5 whitespace-nowrap text-slate-500">{fmt(r.created_at).slice(0, 19)}</td>
                  <td className="px-4 py-2.5 font-medium text-slate-900">
                    {view === 'audit'
                      ? <>{fmt(r.action)}<span className="block text-xs font-normal text-slate-500">{fmt(r.admin_email)} · {fmt(r.shop_name)}</span></>
                      : <>{fmt(r.kind)} · {Number(r.amount_mmk ?? 0).toLocaleString()} MMK
                          <span className="block text-xs font-normal text-slate-500">{fmt(r.shop_name)} · {fmt(r.owner_email)}</span></>}
                  </td>
                  <td className="px-4 py-2.5 text-slate-600 break-all">
                    {view === 'audit' ? JSON.stringify(r.detail ?? {})
                      : `${fmt(r.status)} · ${fmt(r.method)} · txn ${fmt(r.txn_id)} · ${fmt(r.sender_name)} ${fmt(r.sender_phone)}${r.reject_reason ? ` · rejected: ${fmt(r.reject_reason)}` : ''}`}
                  </td>
                </tr>
              ))}
              {rows.length === 0 && !loading && (
                <tr><td colSpan={3} className="px-4 py-6 text-slate-500">Nothing found.</td></tr>
              )}
            </tbody>
          </table>
          {hasMore && (
            <button type="button" onClick={() => void load(offset + 50)}
              className="m-3 min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-semibold">
              Load more
            </button>
          )}
        </div>
      )}

      {view === 'shop' && shopData && (
        <div className="space-y-4">
          <section className="rounded-xl border border-slate-200 bg-white p-4">
            <h2 className="font-bold text-slate-900">{fmt((shopData.shop as Row)?.name)}</h2>
            <p className="text-sm text-slate-500">{fmt((shopData.shop as Row)?.owner_email)}</p>
            <h3 className="mt-4 text-sm font-bold text-slate-900">Channels</h3>
            {channels.length === 0
              ? <p className="text-sm text-slate-500">No channels connected.</p>
              : channels.map((c) => (
                <p key={fmt(c.id)} className="text-sm text-slate-700">
                  {fmt(c.platform)} · {fmt(c.account_name)} · {fmt(c.status)}
                  {c.last_error ? <span className="block text-xs text-red-700">Last error: {fmt(c.last_error)}</span> : null}
                </p>))}
            <div className="mt-4 flex flex-col sm:flex-row gap-2">
              <input value={note} onChange={(e) => setNote(e.target.value)}
                placeholder="Add a support note for this shop"
                className="min-h-11 flex-1 rounded-lg border border-slate-300 px-3 text-sm" />
              <button type="button" onClick={() => void addNote()}
                className="min-h-11 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white">
                Add note
              </button>
            </div>
          </section>
          <section className="rounded-xl border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-bold text-slate-900 mb-2">Timeline</h3>
            {timeline.length === 0
              ? <p className="text-sm text-slate-500">No notes, billing, audit or channel errors yet.</p>
              : timeline.map((t, i) => (
                <div key={i} className="border-b border-slate-100 py-2 text-sm last:border-0">
                  <span className="font-semibold text-slate-900">{fmt(t.type)}</span>
                  <span className="text-slate-400"> · {fmt(t.at).slice(0, 19)}</span>
                  <span className="block text-xs text-slate-600 break-all">{JSON.stringify(t.data)}</span>
                </div>))}
          </section>
        </div>
      )}
    </div>
  );
}
