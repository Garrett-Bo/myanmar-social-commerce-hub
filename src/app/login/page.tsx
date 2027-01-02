'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Store } from 'lucide-react';
import { useAuth } from '@/context/auth-context';

const inputCls =
  'w-full min-h-11 rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500';

export default function LoginPage() {
  const { availableShops, switchShop, currentShop, isDemo, isLoading, userEmail, login } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await login(email.trim(), password);
      const next = new URLSearchParams(window.location.search).get('next');
      router.push(next && next.startsWith('/') ? next : '/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign in. Try again.');
    } finally { setBusy(false); }
  }

  return (
    <main className="mx-auto flex w-full max-w-md flex-col px-4 py-10 text-slate-900">
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-amber-100">
          <Store className="h-6 w-6 text-amber-700" aria-hidden />
        </div>
        <h1 className="mt-4 text-lg font-bold">Sign in to ShweShop</h1>
        <p className="mt-1 text-sm text-slate-600">
          Email and password for your seller account.
        </p>

        {isDemo && !isLoading && (
          <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            Demo mode — no database configured, so sign-in is disabled.
            Pick a demo shop below to explore. See docs/OWN_AUTH_SETUP.md.
          </p>
        )}
        {userEmail && (
          <p className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
            Signed in as {userEmail}.{' '}
            <Link href="/" className="font-semibold underline">Open inbox</Link>
          </p>
        )}

        <form onSubmit={onSubmit} className="mt-5 space-y-3">
          <label className="block">
            <span className="text-xs font-semibold text-slate-600">Email</span>
            <input type="email" required autoComplete="email" value={email}
              onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com"
              className={inputCls} />
          </label>
          <label className="block">
            <span className="text-xs font-semibold text-slate-600">Password</span>
            <input type="password" required autoComplete="current-password" value={password}
              onChange={(e) => setPassword(e.target.value)} placeholder="Your password"
              className={inputCls} />
          </label>
          {error && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>
          )}
          <button type="submit" disabled={busy || isDemo}
            className="min-h-11 w-full rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60">
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>

        <p className="mt-4 flex items-center justify-between text-sm">
          <Link href="/forgot-password" className="font-medium text-slate-600 underline">
            Forgot password?
          </Link>
          <Link href="/register" className="font-semibold text-slate-900 underline">
            Create account
          </Link>
        </p>

        {isDemo && availableShops.length > 0 && (
          <div className="mt-6 border-t border-slate-200 pt-4">
            <h2 className="text-sm font-bold">Demo shops</h2>
            <p className="mt-0.5 text-xs text-slate-500">Sample data only — not real shops.</p>
            <div className="mt-3 space-y-2">
              {availableShops.map((shop) => (
                <button key={shop.id} type="button"
                  onClick={() => { switchShop(shop.id); router.push('/'); }}
                  className={`flex min-h-11 w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-sm ${
                    shop.id === currentShop.id
                      ? 'border-amber-500 bg-amber-50'
                      : 'border-slate-200 hover:bg-slate-50'}`}>
                  <span>
                    <span className="font-semibold">{shop.name}</span>
                    <span className="block text-xs text-slate-500">{shop.ownerEmail}</span>
                  </span>
                  <span className="text-xs font-semibold text-slate-600">Open</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
