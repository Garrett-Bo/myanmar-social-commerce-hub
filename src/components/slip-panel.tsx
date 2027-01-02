'use client';
import React, { useRef, useState } from 'react';
import { Upload, ScanLine, CheckCircle2, AlertTriangle, HelpCircle, Check } from 'lucide-react';
import { apiPatch, apiPost } from '@/lib/client-api';
import type { Order, PaymentSlip } from '@/types';

/** Exact-amount match, no tolerance (mirrors src/lib/data/slips.ts). */
function matchSlipAmount(amountMmk: number | null, orderTotalMmk: number | null): PaymentSlip['matchStatus'] {
  if (!amountMmk || !orderTotalMmk) return 'manual_review';
  return Math.round(amountMmk) === Math.round(orderTotalMmk) ? 'matched' : 'mismatch';
}

/**
 * KPay/WavePay slip check: upload -> optional AI vision extraction (env-gated,
 * manual fallback always) -> amount matched against the order total ->
 * seller confirms, which runs the existing confirm_order flow via onConfirm.
 * Only slip metadata is saved; the image is previewed in-browser and not
 * stored at all — extracted data only, by design.
 */
export function SlipPanel({ shopId, order, conversationId, onConfirm }: {
  shopId: string;
  order?: Order;
  conversationId?: string;
  onConfirm?: (order: Order) => Promise<void> | void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(order?.paymentSlipUrl ?? null);
  const [imageName, setImageName] = useState('');
  const [method, setMethod] = useState<'kpay' | 'wavepay' | 'other'>(
    order?.paymentMethod === 'wavepay' ? 'wavepay' : 'kpay');
  const [amount, setAmount] = useState('');
  const [senderName, setSenderName] = useState('');
  const [senderPhone, setSenderPhone] = useState('');
  const [txnId, setTxnId] = useState('');
  const [expectedTotal, setExpectedTotal] = useState(order ? String(order.totalMmk) : '');
  const [source, setSource] = useState<'manual' | 'ai_vision'>('manual');
  const [extractedRaw, setExtractedRaw] = useState<Record<string, unknown> | undefined>();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  const amountNum = Number(amount.replace(/[^0-9.]/g, '')) || null;
  const totalNum = Number(expectedTotal.replace(/[^0-9.]/g, '')) || null;
  const match = matchSlipAmount(amountNum, totalNum);

  async function handleFile(file: File) {
    setError(''); setNote(''); setSaved(false);
    setImageName(file.name);
    setPreview(URL.createObjectURL(file));
    setBusy(true);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
        r.onerror = reject;
        r.readAsDataURL(file);
      });
      const res = await fetch('/api/slips/extract', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId, imageBase64: base64, mimeType: file.type, orderTotalMmk: totalNum }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.extracted) {
        const e = data.extracted;
        if (e.amountMmk) setAmount(String(e.amountMmk));
        if (e.senderName) setSenderName(e.senderName);
        if (e.senderPhone) setSenderPhone(e.senderPhone);
        if (e.transactionId) setTxnId(e.transactionId);
        if (e.method) setMethod(e.method);
        setSource('ai_vision');
        setExtractedRaw(e);
        setNote(`Read by AI (${data.provider ?? 'vision'}). Check every field against the slip before confirming.`);
      } else {
        setNote(data.message || 'Enter the slip details manually.');
      }
    } catch {
      setNote('AI slip reading unavailable. Enter the details manually.');
    } finally { setBusy(false); }
  }

  async function save(confirm: boolean) {
    setError(''); setBusy(true);
    try {
      const { slip } = await apiPost<{ slip: PaymentSlip }>('/api/slips', {
        slip: {
          shopId, orderId: order?.id, conversationId, method,
          amountMmk: amountNum ?? undefined,
          senderName: senderName || undefined, senderPhone: senderPhone || undefined,
          transactionId: txnId || undefined, imageName: imageName || undefined,
          source, matchStatus: match, status: confirm ? 'confirmed' : 'pending',
        },
        extracted: extractedRaw,
      });
      if (confirm && order && onConfirm) {
        await onConfirm(order); // existing atomic confirm_order flow
        await apiPatch('/api/slips', { slipId: slip.id, status: 'confirmed', shopId });
      }
      setSaved(true);
      setNote(confirm ? 'Slip confirmed and order confirmed.' : 'Slip details saved for review.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save slip');
    } finally { setBusy(false); }
  }

  const inputCls = 'w-full min-h-11 px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500';
  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <input ref={fileRef} type="file" accept="image/*" className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleFile(f); }} />
        <button type="button" disabled={busy} onClick={() => fileRef.current?.click()}
          className="inline-flex items-center gap-1.5 min-h-11 px-4 rounded-lg bg-slate-900 text-white text-sm font-semibold disabled:opacity-50">
          <Upload className="w-4 h-4" /> {busy ? 'Reading slip…' : 'Upload slip'}
        </button>
        <span className="text-xs text-slate-500 inline-flex items-center gap-1">
          <ScanLine className="w-3.5 h-3.5" /> AI reading if configured; manual entry always works.
        </span>
      </div>

      {preview && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={preview} alt="Payment slip preview" className="max-h-72 w-auto rounded-lg border border-slate-200 object-contain bg-white" />
      )}
      <p className="text-xs text-slate-500">Slip image is previewed only and never stored. Extracted/manual details below are saved.</p>
      {note && <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">{note}</p>}
      {error && <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="block"><span className="text-xs font-semibold text-slate-600">Method</span>
          <select value={method} onChange={(e) => setMethod(e.target.value as typeof method)} className={inputCls}>
            <option value="kpay">KPay</option><option value="wavepay">WavePay</option><option value="other">Other</option>
          </select></label>
        <label className="block"><span className="text-xs font-semibold text-slate-600">Amount (MMK)</span>
          <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="e.g. 35500" className={inputCls} /></label>
        <label className="block"><span className="text-xs font-semibold text-slate-600">Sender name</span>
          <input value={senderName} onChange={(e) => setSenderName(e.target.value)} className={inputCls} /></label>
        <label className="block"><span className="text-xs font-semibold text-slate-600">Sender phone</span>
          <input inputMode="tel" value={senderPhone} onChange={(e) => setSenderPhone(e.target.value)} className={inputCls} /></label>
        <label className="block"><span className="text-xs font-semibold text-slate-600">Transaction ID</span>
          <input value={txnId} onChange={(e) => setTxnId(e.target.value)} className={inputCls} /></label>
        {!order && (
          <label className="block"><span className="text-xs font-semibold text-slate-600">Expected order total (MMK)</span>
            <input inputMode="numeric" value={expectedTotal} onChange={(e) => setExpectedTotal(e.target.value)} className={inputCls} /></label>
        )}
      </div>

      <div className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-sm font-semibold ${
        match === 'matched' ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
        : match === 'mismatch' ? 'bg-red-50 border-red-200 text-red-800'
        : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
        {match === 'matched' ? <CheckCircle2 className="w-4 h-4 shrink-0" />
          : match === 'mismatch' ? <AlertTriangle className="w-4 h-4 shrink-0" />
          : <HelpCircle className="w-4 h-4 shrink-0" />}
        <span>
          {match === 'matched' && `Amount matches order total ${totalNum?.toLocaleString()} MMK.`}
          {match === 'mismatch' && `Mismatch: slip ${amountNum?.toLocaleString()} MMK vs order total ${totalNum?.toLocaleString()} MMK. Do not confirm until resolved.`}
          {match === 'manual_review' && 'Enter the slip amount to check it against the order total.'}
        </span>
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => void save(false)}
          className="min-h-11 px-4 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 disabled:opacity-50">
          Save slip details
        </button>
        {order && onConfirm && (
          <button type="button" disabled={busy || match === 'mismatch'} onClick={() => void save(true)}
            className="inline-flex items-center gap-1.5 min-h-11 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold disabled:opacity-50">
            <Check className="w-4 h-4" /> Confirm payment &amp; order
          </button>
        )}
        {!order && <span className="text-xs text-slate-500 self-center">Confirm the order from Orders once the amount matches.</span>}
        {saved && <span className="text-xs font-semibold text-emerald-700 self-center">Saved</span>}
      </div>
    </div>
  );
}
