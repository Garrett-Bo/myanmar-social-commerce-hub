import { NextResponse } from 'next/server';
import { queryOne } from '@/lib/db/postgres';
import { DUMMY_PASSWORD_HASH, verifyPassword } from '@/lib/auth/password';
import { createSession } from '@/lib/auth/session';
import { checkRateLimit, clientIp } from '@/lib/auth/rate-limit';
import { demoModeResponse, jsonError, normalizeEmail, readJsonBody } from '@/lib/auth/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const demo = demoModeResponse();
  if (demo) return demo;

  const body = await readJsonBody(request);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!email || !password) return jsonError(400, 'Enter your email and password.');

  const limit = checkRateLimit(`login:${clientIp(request)}:${email}`, 10, 15 * 60 * 1000);
  if (!limit.ok) {
    return jsonError(429, 'Too many attempts. Try again later.', {
      'Retry-After': String(limit.retryAfterSec),
    });
  }

  const user = await queryOne<{ id: string; email: string; password_hash: string }>(
    'SELECT id, email, password_hash FROM users WHERE email = $1',
    [email],
  );
  // Always run scrypt (dummy hash when unknown) + one generic error, so the
  // response does not reveal whether the email is registered.
  const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_PASSWORD_HASH);
  if (!user || !ok) return jsonError(401, 'Invalid email or password.');

  await createSession(user.id, {
    userAgent: request.headers.get('user-agent'),
    ip: clientIp(request),
  });
  return NextResponse.json({ user: { id: user.id, email: user.email } });
}
