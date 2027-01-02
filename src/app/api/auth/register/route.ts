import { NextResponse } from 'next/server';
import { queryOne } from '@/lib/db/postgres';
import { hashPassword } from '@/lib/auth/password';
import { createSession } from '@/lib/auth/session';
import { checkRateLimits, clientIp } from '@/lib/auth/rate-limit';
import { createAuthToken } from '@/lib/auth/tokens';
import { sendVerificationEmail } from '@/lib/auth/email';
import {
  demoModeResponse, jsonError, normalizeEmail, readJsonBody,
  validatePassword, PASSWORD_RULE_MESSAGE,
} from '@/lib/auth/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const demo = demoModeResponse();
  if (demo) return demo;

  const body = await readJsonBody(request);
  const email = normalizeEmail(body.email);
  const password = validatePassword(body.password, email);
  if (!email) return jsonError(400, 'Enter a valid email address.');
  if (!password) return jsonError(400, PASSWORD_RULE_MESSAGE);

  const limit = checkRateLimits([
    { key: `register:ip:${clientIp(request)}`, limit: 5, windowMs: 60 * 60 * 1000 },
    { key: `register:email:${email}`, limit: 3, windowMs: 60 * 60 * 1000 },
  ]);
  if (!limit.ok) {
    return jsonError(429, 'Too many attempts. Try again later.', {
      'Retry-After': String(limit.retryAfterSec),
    });
  }

  const passwordHash = await hashPassword(password);
  const user = await queryOne<{ id: string; email: string }>(
    `INSERT INTO users (email, password_hash) VALUES ($1, $2)
     ON CONFLICT (email) DO NOTHING
     RETURNING id, email`,
    [email, passwordHash],
  );
  if (!user) {
    // Generic on purpose: do not confirm whether the email is registered.
    return jsonError(409, 'Unable to register with those details. Try signing in instead.');
  }

  // Email verification (own signed expiring token, 24h). The session is
  // created so the user can request a resend, but unverified accounts
  // cannot be admin, accept invitations, or create shops (require.ts).
  // Dev without SMTP: the link is logged server-side only (email.ts);
  // it is never returned in this response.
  try {
    const token = await createAuthToken({
      purpose: 'email_verify', userId: user.id, email: user.email,
    });
    await sendVerificationEmail(user.email, token);
  } catch (err) {
    console.error('[auth] verification email failed', err);
  }
  await createSession(user.id, {
    userAgent: request.headers.get('user-agent'),
    ip: clientIp(request),
  });
  return NextResponse.json(
    { user: { id: user.id, email: user.email, emailVerified: false },
      emailVerificationRequired: true,
      message: 'Check your email for a verification link (valid 24 hours).' },
    { status: 201 },
  );
}
