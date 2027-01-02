'use client';

import { useEffect, useState } from 'react';
import { PRICING, fmtMmk } from '@/lib/pricing';
import { UsageMeter } from '@/components/usage-meter';
import { useAuth } from '@/context/auth-context';

const rows: [string, string][] = [
  ['Base shop (monthly)', fmtMmk(PRICING.baseMonthly)],
  ['Base shop (annual, pay 10 get 12)', fmtMmk(PRICING.baseAnnual)],
  ['Included in base', 'TikTok OR Viber, owner seat, 500 AI replies/month'],
  ['Messenger connection', `+${fmtMmk(PRICING.extraConnectionMonthly)}/month`],
  ['Telegram connection', `+${fmtMmk(PRICING.extraConnectionMonthly)}/month`],
  ['Each extra connection', `+${fmtMmk(PRICING.extraConnectionMonthly)}/month`],
  ['Each staff seat', `+${fmtMmk(PRICING.staffSeatMonthly)}/month`],
  ['AI top-up', `${fmtMmk(PRICING.topupPrice)} per ${PRICING.topupReplies} replies`],
];

export default function PricingPage() {
  const { currentShop, isDemo } = useAuth();
  // Real AI usage counts for the signed-in shop in real mode; the demo
  // count below is labelled demo and only shown in demo mode / pre-load.
  const [aiUsage, setAiUsage] = useState<{ used: number; total: number; demo: boolean }>(
    { used: 342, total: PRICING.includedAiRepliesPerMonth, demo: true });

  useEffect(() => {
    if (isDemo || !currentShop?.id) {
      setAiUsage({ used: 342, total: PRICING.includedAiRepliesPerMonth, demo: true });
      return;
    }
    let cancelled = false;
    fetch(`/api/billing?shopId=${encodeURIComponent(currentShop.id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled || !json?.aiUsage) return;
        setAiUsage({ used: json.aiUsage.usedThisMonth,
          total: json.aiUsage.allowanceTotal, demo: false });
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [currentShop, isDemo]);

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-2xl">
        <h1 className="text-xl font-bold text-slate-900">Pricing</h1>
        <p className="mt-1 text-sm text-slate-600">
          Per shop, per connection, per staff seat. AI replies are metered so costs stay predictable — never unlimited, never a surprise bill.
        </p>
        <div className="mt-4 overflow-hidden rounded-xl border border-slate-200 bg-white">
          {rows.map(([k, v]) => (
            <div key={k} className="flex min-h-11 items-center justify-between gap-4 border-b border-slate-100 px-4 py-2.5 text-sm last:border-0">
              <span className="text-slate-600">{k}</span>
              <span className="text-right font-semibold tabular-nums text-slate-900">{v}</span>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs leading-5 text-slate-500">
          Example: TikTok + Messenger with 2 staff seats = {fmtMmk(45000)}/month.
          Payment by KPay or WavePay. Annual discount applies to base, connections and seats; AI top-ups are pay-as-you-go.
        </p>
        <div className="mt-4">
          <UsageMeter used={aiUsage.used} total={aiUsage.total} demo={aiUsage.demo} />
        </div>
      </div>
    </div>
  );
}
