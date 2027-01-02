'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Store } from 'lucide-react';
import { apiPost } from '@/lib/client-api';

const inputCls =
  'w-full min-h-11 rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await apiPost('/api/auth/forgot-password', { email: email.trim() });
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send the reset link. Try again.');
    } finally { setBusy(false); }
  }

  return (
    <main className="mx-auto flex w-full max-w-md flex-col px-4 py-10 text-slate-900">
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-amber-100">
          <Store className="h-6 w-6 text-amber-700" aria-hidden />
        </div>
        <h1 className="mt-4 text-lg font-bold">Forgot your password?</h1>
        <p className="mt-1 text-sm text-slate-600">
          Enter your account email and we will send a reset link. It expires
          and can be used once.
        </p>
        {sent ? (
          <p className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800">
            If that email is registered, a password reset link is on its way.
            Check your inbox.
          </p>
        ) : (
          <form onSubmit={onSubmit} className="mt-5 space-y-3">
            <label className="block">
              <span className="text-xs font-semibold text-slate-600">Email</span>
              <input type="email" required autoComplete="email" value={email}
                onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com"
                className={inputCls} />
            </label>
            {error && (
              <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>
            )}
            <button type="submit" disabled={busy}
              className="min-h-11 w-full rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60">
              {busy ? 'Sending…' : 'Send reset link'}
            </button>
          </form>
        )}
        <p className="mt-4 text-sm text-slate-600">
          Remembered it?{' '}
          <Link href="/login" className="font-semibold text-slate-900 underline">Sign in</Link>
        </p>
      </div>
    </main>
  );
}
