import { NextResponse } from 'next/server';
import { query } from '@/lib/db/postgres';
import { consumeAuthToken, createAuthToken } from '@/lib/auth/tokens';
import { sendVerificationEmail } from '@/lib/auth/email';
import { getCurrentUser } from '@/lib/auth/session';
import { checkRateLimits, clientIp } from '@/lib/auth/rate-limit';
import { demoModeResponse, jsonError, readJsonBody } from '@/lib/auth/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST { token } — consume the signed expiring email_verify token. */
export async function POST(request: Request) {
  const demo = demoModeResponse();
  if (demo) return demo;
  const body = await readJsonBody(request);
  const token = typeof body.token === 'string' ? body.token : '';
  if (!token) return jsonError(400, 'This verification link is invalid or has expired.');
  const limit = checkRateLimits([
    { key: `verify:ip:${clientIp(request)}`, limit: 20, windowMs: 15 * 60 * 1000 },
  ]);
  if (!limit.ok) return jsonError(429, 'Too many attempts. Try again later.',
    { 'Retry-After': String(limit.retryAfterSec) });
  const record = await consumeAuthToken(token, 'email_verify');
  if (!record?.userId) {
    return jsonError(400, 'This verification link is invalid, expired, or already used. Request a new one.');
  }
  await query(
    'UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()), updated_at = now() WHERE id = $1',
    [record.userId],
  );
  return NextResponse.json({ ok: true, emailVerified: true });
}

/** PUT — resend verification to the signed-in user's own email. */
export async function PUT(request: Request) {
  const demo = demoModeResponse();
  if (demo) return demo;
  const user = await getCurrentUser();
  if (!user) return jsonError(401, 'Sign in required.');
  if (user.emailVerified) return NextResponse.json({ ok: true, emailVerified: true });
  const limit = checkRateLimits([
    { key: `verify-resend:user:${user.id}`, limit: 3, windowMs: 60 * 60 * 1000 },
    { key: `verify-resend:ip:${clientIp(request)}`, limit: 10, windowMs: 60 * 60 * 1000 },
  ]);
  if (!limit.ok) return jsonError(429, 'Too many attempts. Try again later.',
    { 'Retry-After': String(limit.retryAfterSec) });
  const token = await createAuthToken({
    purpose: 'email_verify', userId: user.id, email: user.email,
  });
  await sendVerificationEmail(user.email, token);
  return NextResponse.json({ ok: true, message: 'Verification email sent (valid 24 hours).' });
}
