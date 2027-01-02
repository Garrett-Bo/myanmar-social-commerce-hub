'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Store } from 'lucide-react';
import { useAuth } from '@/context/auth-context';

const inputCls =
  'w-full min-h-11 rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500';

export default function RegisterPage() {
  const { register, isDemo } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await register(email.trim(), password);
      router.push('/onboarding'); // create first shop (or go to inbox if invited)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create your account. Try again.');
    } finally { setBusy(false); }
  }

  return (
    <main className="mx-auto flex w-full max-w-md flex-col px-4 py-10 text-slate-900">
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-amber-100">
          <Store className="h-6 w-6 text-amber-700" aria-hidden />
        </div>
        <h1 className="mt-4 text-lg font-bold">Create your ShweShop account</h1>
        <p className="mt-1 text-sm text-slate-600">
          Then verify your email from the link we send you — a verified
          email is required to create a shop or accept a team invitation.
          Invited by a shop owner? Register with the exact email the
          invitation was sent to, verify it, then open the invite link.
        </p>
        {isDemo && (
          <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            Demo mode — no database configured, so registration is disabled.
            See docs/OWN_AUTH_SETUP.md.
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
            <input type="password" required minLength={8} autoComplete="new-password"
              value={password} onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 10 characters, not a common password" className={inputCls} />
          </label>
          {error && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>
          )}
          <button type="submit" disabled={busy || isDemo}
            className="min-h-11 w-full rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60">
            {busy ? 'Creating account…' : 'Create account'}
          </button>
        </form>
        <p className="mt-4 text-sm text-slate-600">
          Already have an account?{' '}
          <Link href="/login" className="font-semibold text-slate-900 underline">Sign in</Link>
        </p>
      </div>
    </main>
  );
}
