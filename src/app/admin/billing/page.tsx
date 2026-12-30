'use client';
import React, { useEffect, useState } from 'react';
export default function AdminBilling() {
  const [rows, setRows] = useState<any[]>([]); const [msg, setMsg] = useState('');
  const load = async () => { const r = await fetch('/api/admin/billing'); const d = await r.json().catch(()=>({}));
    setRows(d.requests ?? d.data ?? []); if (!r.ok) setMsg(d.error || 'Could not load billing requests'); };
  useEffect(() => { load(); }, []);
  const act = async (id: string, action: string) => {
    const reason = action === 'reject' ? prompt('Reject reason') || '' : '';
    const r = await fetch('/api/admin/billing', { method: 'POST', headers: {'content-type':'application/json'},
      body: JSON.stringify({ id, action, reason }) });
    const d = await r.json().catch(()=>({})); setMsg(r.ok ? `Request ${action}d.` : d.error || 'Action failed'); load();
  };
  return <div className="py-5 space-y-4"><h1 className="text-lg font-bold">Billing requests</h1>
    <p className="text-xs text-slate-500">Slip data only — no screenshots stored. Approve activates plan/top-up.</p>
    {msg && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs">{msg}</p>}
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      {rows.length===0 ? <p className="px-4 py-6 text-sm text-slate-500">No pending requests.</p> :
       rows.map((r:any)=><div key={r.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 text-sm last:border-0">
        <span><span className="font-medium">{r.kind}</span> · {Number(r.amount_mmk).toLocaleString()} MMK · {r.method}
        <span className="block text-xs text-slate-500">Txn {r.txn_id || '-'} · {r.sender_name || ''} {r.sender_phone || ''} · {r.status}</span></span>
        {r.status==='pending' && <span className="flex gap-2">
          <button className="min-h-11 rounded-lg bg-slate-900 px-4 text-white" onClick={()=>act(r.id,'approve')}>Approve</button>
          <button className="min-h-11 rounded-lg border border-slate-300 px-4" onClick={()=>act(r.id,'reject')}>Reject</button></span>}
       </div>)}
    </div></div>;
}
