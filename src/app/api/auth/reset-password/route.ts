import { NextResponse } from 'next/server';
import { query } from '@/lib/db/postgres';
import { hashPassword } from '@/lib/auth/password';
import { consumeAuthToken } from '@/lib/auth/tokens';
import { destroyAllSessions } from '@/lib/auth/session';
import { checkRateLimit, clientIp } from '@/lib/auth/rate-limit';
import {
  demoModeResponse, jsonError, readJsonBody,
  validatePassword, PASSWORD_RULE_MESSAGE,
} from '@/lib/auth/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const demo = demoModeResponse();
  if (demo) return demo;

  const body = await readJsonBody(request);
  const token = typeof body.token === 'string' ? body.token : '';
  const password = validatePassword(body.password);
  if (!token) return jsonError(400, 'This reset link is invalid or has expired.');
  if (!password) return jsonError(400, PASSWORD_RULE_MESSAGE);

  const limit = checkRateLimit(`reset:${clientIp(request)}`, 10, 15 * 60 * 1000);
  if (!limit.ok) {
    return jsonError(429, 'Too many attempts. Try again later.', {
      'Retry-After': String(limit.retryAfterSec),
    });
  }

  const record = await consumeAuthToken(token, 'password_reset');
  if (!record?.userId) return jsonError(400, 'This reset link is invalid or has expired.');

  // A reset link proves control of the inbox, so it also verifies email.
  await query(
    'UPDATE users SET password_hash = $1, email_verified_at = COALESCE(email_verified_at, now()), updated_at = now() WHERE id = $2', [
    await hashPassword(password),
    record.userId,
  ]);
  // A reset must kick out every existing session; user signs in fresh.
  await destroyAllSessions(record.userId);
  return NextResponse.json({ ok: true });
}
