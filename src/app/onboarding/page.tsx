'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/auth-context';

/** First-shop onboarding: signed-in user with no shop creates one and becomes owner. */
export default function OnboardingPage() {
  const { createNewShop, userEmail, isDemo, needsOnboarding, isLoading } = useAuth();
  const router = useRouter();
  const [name, setName] = useState('');
  const [kpayNumber, setKpayNumber] = useState('');
  const [kpayName, setKpayName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await createNewShop(name.trim(), userEmail ?? '', kpayNumber || undefined, kpayName || undefined);
      router.push('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create your shop. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (isLoading) return <main className="p-8 text-sm text-slate-500">Loading…</main>;
  if (isDemo) return <main className="p-8 text-sm text-slate-500">Demo mode: set Supabase env vars to enable real shops. See docs/SUPABASE_SETUP.md.</main>;
  if (!userEmail) return <main className="p-8 text-sm text-slate-500">Please sign in first at <a className="underline" href="/login">/login</a>.</main>;
  if (!needsOnboarding) return <main className="p-8 text-sm text-slate-500">You already have a shop. <a className="underline" href="/">Go to inbox</a>.</main>;

  return (
    <main className="mx-auto max-w-md p-8">
      <h1 className="text-xl font-bold text-slate-900">Create your shop</h1>
      <p className="mt-1 text-sm text-slate-500">Signed in as {userEmail}. You will be the owner.</p>
      <form onSubmit={onSubmit} className="mt-6 space-y-3">
        <input required value={name} onChange={(e) => setName(e.target.value)}
          placeholder="Shop name" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        <input value={kpayNumber} onChange={(e) => setKpayNumber(e.target.value)}
          placeholder="KPay number (optional)" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        <input value={kpayName} onChange={(e) => setKpayName(e.target.value)}
          placeholder="KPay name (optional)" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        {error && <p className="text-xs text-red-600">{error}</p>}
        <button disabled={busy} className="w-full rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
          {busy ? 'Creating…' : 'Create shop'}
        </button>
      </form>
    </main>
  );
}
