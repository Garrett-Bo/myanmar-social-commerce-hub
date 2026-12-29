import Link from 'next/link';
import { aiAllowance, fmtMmk, PRICING } from '@/lib/pricing';

/** Seller-facing AI usage meter. Pass real counts in real mode. */
export function UsageMeter({ used, topupReplies = 0, demo = false }:
  { used: number; topupReplies?: number; demo?: boolean }) {
  const ai = aiAllowance(used, topupReplies);
  const pct = Math.min(100, Math.round((ai.used / ai.total) * 100));
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-bold text-slate-900">AI replies this month{demo ? ' (demo)' : ''}</h2>
        <p className="text-sm tabular-nums text-slate-600">{ai.used} / {ai.total}</p>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
        <div className={`h-full ${pct > 85 ? 'bg-red-500' : 'bg-amber-600'}`} style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-2 text-xs text-slate-500">
        {ai.remaining} remaining. Top-up: {fmtMmk(PRICING.topupPrice)} for {PRICING.topupReplies} replies.
        AI pauses at the limit — you can always reply manually.
      </p>
      <Link href="/pricing" className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-amber-800 underline underline-offset-2">
        See pricing
      </Link>
    </section>
  );
}
