'use client';
import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { CheckCircle2, Mail } from 'lucide-react';

function VerifyEmailInner() {
  const params = useSearchParams();
  const token = params.get('token') ?? '';
  const [state, setState] = useState<'working' | 'done' | 'error' | 'idle'>(
    token ? 'working' : 'idle');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!token) return;
    fetch('/api/auth/verify-email', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    }).then(async (res) => {
      const json = await res.json().catch(() => ({}));
      if (res.ok) { setState('done'); }
      else { setState('error'); setMessage(json.error ?? 'Verification failed.'); }
    }).catch(() => { setState('error'); setMessage('Verification failed. Try again.'); });
  }, [token]);

  async function resend() {
    setMessage('');
    const res = await fetch('/api/auth/verify-email', { method: 'PUT' });
    const json = await res.json().catch(() => ({}));
    setMessage(res.ok ? (json.message ?? 'Verification email sent.')
      : (json.error ?? 'Sign in first, then request a new link.'));
  }

  return (
    <main className="mx-auto flex w-full max-w-md flex-col px-4 py-10 text-slate-900">
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-amber-100">
          {state === 'done'
            ? <CheckCircle2 className="h-6 w-6 text-emerald-700" aria-hidden />
            : <Mail className="h-6 w-6 text-amber-700" aria-hidden />}
        </div>
        <h1 className="mt-4 text-lg font-bold">Verify your email</h1>
        <p className="mt-1 text-sm text-slate-600">
          {state === 'working' && 'Verifying…'}
          {state === 'done' && 'Email verified. You can now create a shop or accept a team invitation.'}
          {state === 'error' && message}
          {state === 'idle' && 'Open the verification link from your email, or sign in and request a new one.'}
        </p>
        {message && state !== 'error' && (
          <p className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">{message}</p>
        )}
        <div className="mt-5 flex gap-2">
          <button type="button" onClick={resend}
            className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-semibold hover:bg-slate-50">
            Resend verification email
          </button>
          <Link href="/login"
            className="inline-flex min-h-11 items-center rounded-lg bg-amber-500 px-4 text-sm font-bold text-slate-950 hover:bg-amber-400">
            Sign in
          </Link>
        </div>
      </div>
    </main>
  );
}

export default function VerifyEmailPage() {
  return <Suspense><VerifyEmailInner /></Suspense>;
}
