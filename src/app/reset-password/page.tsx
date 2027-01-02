'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Store } from 'lucide-react';
import { apiPost } from '@/lib/client-api';

const inputCls =
  'w-full min-h-11 rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500';

export default function ResetPasswordPage() {
  const router = useRouter();
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setToken(new URLSearchParams(window.location.search).get('token') ?? '');
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) { setError('Passwords do not match.'); return; }
    setBusy(true); setError('');
    try {
      await apiPost('/api/auth/reset-password', { token, password });
      setDone(true);
      setTimeout(() => router.push('/login'), 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset your password. Try again.');
    } finally { setBusy(false); }
  }

  return (
    <main className="mx-auto flex w-full max-w-md flex-col px-4 py-10 text-slate-900">
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-amber-100">
          <Store className="h-6 w-6 text-amber-700" aria-hidden />
        </div>
        <h1 className="mt-4 text-lg font-bold">Set a new password</h1>
        {done ? (
          <p className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800">
            Password updated. Sign in with your new password…
          </p>
        ) : !token ? (
          <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
            This page needs the reset link from your email.{' '}
            <Link href="/forgot-password" className="font-semibold underline">
              Request a new link
            </Link>
          </p>
        ) : (
          <form onSubmit={onSubmit} className="mt-5 space-y-3">
            <label className="block">
              <span className="text-xs font-semibold text-slate-600">New password</span>
              <input type="password" required minLength={8} autoComplete="new-password"
                value={password} onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 10 characters, not a common password" className={inputCls} />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-slate-600">Confirm password</span>
              <input type="password" required minLength={8} autoComplete="new-password"
                value={confirm} onChange={(e) => setConfirm(e.target.value)}
                placeholder="Same password again" className={inputCls} />
            </label>
            {error && (
              <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>
            )}
            <button type="submit" disabled={busy}
              className="min-h-11 w-full rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60">
              {busy ? 'Updating…' : 'Update password'}
            </button>
            <p className="text-xs text-slate-500">
              Updating signs out every existing session.
            </p>
          </form>
        )}
      </div>
    </main>
  );
}
