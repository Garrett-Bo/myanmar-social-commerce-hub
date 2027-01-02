'use client';
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, Circle, ListChecks } from 'lucide-react';
import { apiJson } from '@/lib/client-api';

interface Step { key: string; label: string; done: boolean; href: string }
interface State {
  demo?: boolean; steps: Step[]; done: number; total: number; complete: boolean;
}

/** Onboarding checklist (19) from real shop state via /api/onboarding. */
export function OnboardingChecklist({ shopId }: { shopId: string }) {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!shopId) return;
    apiJson<State>(`/api/onboarding?shopId=${encodeURIComponent(shopId)}`)
      .then(setState)
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load checklist'));
  }, [shopId]);

  if (error) return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
      Setup checklist unavailable: {error}
    </section>
  );
  if (!state) return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500">
      Loading setup checklist…
    </section>
  );
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
          <ListChecks className="h-4 w-4 text-amber-600" /> Shop setup
        </h2>
        <span className="text-xs font-semibold text-slate-600">
          {state.done} of {state.total} done{state.demo ? ' (demo)' : ''}
        </span>
      </div>
      <div className="mt-3 h-2 rounded-full bg-slate-100" role="progressbar"
        aria-valuenow={state.done} aria-valuemin={0} aria-valuemax={state.total}>
        <div className="h-2 rounded-full bg-amber-600"
          style={{ width: `${state.total ? (state.done / state.total) * 100 : 0}%` }} />
      </div>
      <ul className="mt-3 divide-y divide-slate-100">
        {state.steps.map((step) => (
          <li key={step.key}>
            <Link href={step.href}
              className="flex min-h-11 items-center gap-2.5 py-1 text-sm hover:bg-slate-50 rounded-lg px-1">
              {step.done
                ? <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
                : <Circle className="h-5 w-5 shrink-0 text-slate-300" />}
              <span className={step.done ? 'text-slate-500 line-through' : 'font-medium text-slate-900'}>
                {step.label}
              </span>
              {!step.done && <span className="ml-auto text-xs font-semibold text-amber-700">Do it</span>}
            </Link>
          </li>
        ))}
      </ul>
      {state.complete && (
        <p className="mt-3 text-sm font-semibold text-emerald-700">
          Setup complete — your shop is ready to sell.
        </p>
      )}
      {!state.complete && (
        <p className="mt-2 text-xs text-slate-500">
          Test order: Orders → New manual order → tick “test order”, or place a real order from chat.
        </p>
      )}
    </section>
  );
}
