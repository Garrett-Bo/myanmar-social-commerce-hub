import { NextResponse } from 'next/server';
import { isDbConfigured, queryOne } from '@/lib/db/postgres';
import { createAuthToken } from '@/lib/auth/tokens';
import { sendPasswordResetEmail } from '@/lib/auth/email';
import { checkRateLimit, clientIp } from '@/lib/auth/rate-limit';
import { jsonError, normalizeEmail, readJsonBody } from '@/lib/auth/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Always answers the same generic 200 (when the input shape is valid) so it
 * cannot be used to enumerate registered emails. The reset link only ever
 * travels by email — never in this response.
 */
export async function POST(request: Request) {
  const body = await readJsonBody(request);
  const email = normalizeEmail(body.email);
  if (!email) return jsonError(400, 'Enter a valid email address.');

  const limit = checkRateLimit(`forgot:${clientIp(request)}:${email}`, 5, 15 * 60 * 1000);
  if (!limit.ok) {
    return jsonError(429, 'Too many attempts. Try again later.', {
      'Retry-After': String(limit.retryAfterSec),
    });
  }

  if (isDbConfigured()) {
    try {
      const user = await queryOne<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
      if (user) {
        const token = await createAuthToken({
          purpose: 'password_reset',
          userId: user.id,
          email,
        });
        await sendPasswordResetEmail(email, token);
      }
    } catch (err) {
      console.error('[auth] forgot-password failed', err);
    }
  }

  return NextResponse.json({
    ok: true,
    message: 'If that email is registered, a password reset link is on its way.',
  });
}
