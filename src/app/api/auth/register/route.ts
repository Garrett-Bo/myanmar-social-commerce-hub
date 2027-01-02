import { NextResponse } from 'next/server';
import { queryOne } from '@/lib/db/postgres';
import { hashPassword } from '@/lib/auth/password';
import { createSession } from '@/lib/auth/session';
import { checkRateLimit, clientIp } from '@/lib/auth/rate-limit';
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
  const password = validatePassword(body.password);
  if (!email) return jsonError(400, 'Enter a valid email address.');
  if (!password) return jsonError(400, PASSWORD_RULE_MESSAGE);

  const limit = checkRateLimit(`register:${clientIp(request)}:${email}`, 5, 15 * 60 * 1000);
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

  await createSession(user.id, {
    userAgent: request.headers.get('user-agent'),
    ip: clientIp(request),
  });
  return NextResponse.json({ user: { id: user.id, email: user.email } }, { status: 201 });
}
