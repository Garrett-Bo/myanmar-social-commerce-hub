'use client';
import React, { useCallback, useEffect, useState } from 'react';
import { MapPin, Phone, Receipt, ShoppingBag, Tag } from 'lucide-react';
import { apiJson, apiPost } from '@/lib/client-api';

interface PastOrder {
  id: string; status: string; total_mmk: number | string;
  payment_method: string; township: string; created_at: string;
}
interface PendingSlip {
  id: string; method: string; amount_mmk: number | string | null;
  transaction_id: string | null; created_at: string;
}
interface Context {
  phone: string | null; township: string | null;
  notes: string | null; tags: string[];
  pastOrders: PastOrder[]; pendingSlips: PendingSlip[];
}

/** Customer context panel (22): phone/township, past orders, pending
 *  slips, editable notes/tags. Real data via /api/conversations?context=1. */
export function CustomerContext({ conversationId }: { conversationId: string }) {
  const [ctx, setCtx] = useState<Context | null>(null);
  const [error, setError] = useState('');
  const [phone, setPhone] = useState('');
  const [township, setTownship] = useState('');
  const [notes, setNotes] = useState('');
  const [tags, setTags] = useState('');
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    if (!conversationId) return;
    try {
      const data = await apiJson<Context>(
        `/api/conversations?conversationId=${encodeURIComponent(conversationId)}&context=1`);
      setCtx(data);
      setPhone(data.phone ?? ''); setTownship(data.township ?? '');
      setNotes(data.notes ?? ''); setTags((data.tags ?? []).join(', '));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load customer');
    }
  }, [conversationId]);

  useEffect(() => { void load(); }, [load]);

  async function save() {
    setSaved(false); setError('');
    try {
      await apiPost('/api/conversations', {
        action: 'customer', conversationId,
        phone: phone.trim() || undefined,
        township: township.trim() || undefined,
        notes: notes.trim() || undefined,
        tags,
      });
      setSaved(true);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save customer notes');
    }
  }

  const input = 'w-full min-h-11 px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500';
  if (error && !ctx) {
    return <div className="p-4 text-sm text-slate-600">Customer context unavailable: {error}</div>;
  }
  if (!ctx) return <div className="p-4 text-sm text-slate-500">Loading customer…</div>;
  return (
    <div className="p-4 space-y-4 text-sm">
      <h3 className="font-bold text-slate-900">Customer</h3>
      <div className="space-y-1 text-slate-700">
        <p className="flex items-center gap-2">
          <Phone className="h-4 w-4 text-amber-600" />
          {ctx.phone
            ? <a className="font-mono font-semibold" href={`tel:${ctx.phone}`}>{ctx.phone}</a>
            : <span className="text-slate-400">No phone yet</span>}
        </p>
        <p className="flex items-center gap-2">
          <MapPin className="h-4 w-4 text-amber-600" />
          {ctx.township ?? <span className="text-slate-400">No township yet</span>}
        </p>
        {(ctx.tags ?? []).length > 0 && (
          <p className="flex flex-wrap items-center gap-1.5 pt-1">
            <Tag className="h-4 w-4 text-amber-600" />
            {ctx.tags.map((t) => (
              <span key={t} className="rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-xs font-semibold text-amber-900">{t}</span>
            ))}
          </p>
        )}
      </div>

      <div>
        <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
          <ShoppingBag className="h-3.5 w-3.5" /> Past orders ({ctx.pastOrders.length})
        </h4>
        {ctx.pastOrders.length === 0
          ? <p className="mt-1 text-xs text-slate-500">No orders from this customer yet.</p>
          : <ul className="mt-1.5 space-y-1.5">
              {ctx.pastOrders.map((o) => (
                <li key={o.id} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-2 text-xs">
                  <span className="font-medium text-slate-800">{o.status} · {o.township}</span>
                  <span className="font-mono font-semibold text-slate-900">
                    {Number(o.total_mmk).toLocaleString()} MMK
                  </span>
                </li>
              ))}
            </ul>}
      </div>

      <div>
        <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
          <Receipt className="h-3.5 w-3.5" /> Pending slips ({ctx.pendingSlips.length})
        </h4>
        {ctx.pendingSlips.length === 0
          ? <p className="mt-1 text-xs text-slate-500">No slip waiting for review.</p>
          : <ul className="mt-1.5 space-y-1.5">
              {ctx.pendingSlips.map((s) => (
                <li key={s.id} className="rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-2 text-xs text-amber-900">
                  {s.method.toUpperCase()} · {s.amount_mmk == null ? 'amount unread' : `${Number(s.amount_mmk).toLocaleString()} MMK`}
                  {s.transaction_id ? ` · txn ${s.transaction_id}` : ''}
                </li>
              ))}
            </ul>}
      </div>

      <div className="space-y-2 border-t border-slate-200 pt-3">
        <label className="block"><span className="text-xs font-semibold text-slate-600">Phone</span>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} className={input} /></label>
        <label className="block"><span className="text-xs font-semibold text-slate-600">Township</span>
          <input value={township} onChange={(e) => setTownship(e.target.value)} className={input} /></label>
        <label className="block"><span className="text-xs font-semibold text-slate-600">Notes (staff only)</span>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} className={input} /></label>
        <label className="block"><span className="text-xs font-semibold text-slate-600">Tags (comma separated)</span>
          <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="VIP, COD ok" className={input} /></label>
        {error && <p className="text-xs text-red-700">{error}</p>}
        <button type="button" onClick={() => void save()}
          className="min-h-11 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white">
          Save customer
        </button>
        {saved && <span className="ml-2 text-xs font-semibold text-emerald-700">Saved</span>}
      </div>
    </div>
  );
}
