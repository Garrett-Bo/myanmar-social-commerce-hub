import { randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import { sha256Hex, sign, verifySignature } from './secret';

/**
 * Cookie sessions backed by the `sessions` table.
 * Cookie value: <random token>.<HMAC(token)> — the signature lets middleware
 * reject junk cheaply; the DB stores only sha256(token), so a DB leak does
 * not hand out usable session cookies. Full validity (expiry/revocation)
 * is always checked server-side here.
 */
export const SESSION_COOKIE = 'shweshop_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export interface AuthUser {
  id: string;
  email: string;
  createdAt: string;
  emailVerified: boolean;
}

type UserRow = {
  id: string; email: string; created_at: Date | string;
  email_verified_at?: Date | string | null;
};

function toUser(row: UserRow): AuthUser {
  return {
    id: row.id,
    email: row.email,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    emailVerified: Boolean(row.email_verified_at),
  };
}

function cookieOptions(expires: Date) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    expires,
  };
}

/** Create a session row and set the httpOnly cookie. Returns the expiry. */
export async function createSession(
  userId: string,
  meta: { userAgent?: string | null; ip?: string | null } = {},
): Promise<Date> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, user_agent, ip)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, sha256Hex(token), expiresAt, meta.userAgent ?? null, meta.ip ?? null],
  );
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, `${token}.${sign(token)}`, cookieOptions(expiresAt));
  return expiresAt;
}

/** Parse + signature-check a raw cookie value; returns the token or null. */
export function parseSessionCookie(value: string | undefined | null): string | null {
  if (!value) return null;
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return null;
  const token = value.slice(0, dot);
  const signature = value.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]{40,}$/.test(token)) return null;
  return verifySignature(token, signature) ? token : null;
}

/** Resolve a raw cookie value to a user, or null (expired/revoked/unknown). */
export async function getUserFromCookieValue(
  value: string | undefined | null,
): Promise<AuthUser | null> {
  if (!isDbConfigured()) return null; // demo mode: no real sessions
  const token = parseSessionCookie(value);
  if (!token) return null;
  const row = await queryOne<UserRow & { session_id: string; expires_at: Date | string }>(
    `SELECT u.id, u.email, u.created_at, u.email_verified_at, s.id AS session_id, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1`,
    [sha256Hex(token)],
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await query('DELETE FROM sessions WHERE id = $1', [row.session_id]).catch(() => undefined);
    return null;
  }
  return toUser(row);
}

/** Current signed-in user from the request cookie, or null. */
export async function getCurrentUser(): Promise<AuthUser | null> {
  if (!isDbConfigured()) return null;
  const cookieStore = await cookies();
  return getUserFromCookieValue(cookieStore.get(SESSION_COOKIE)?.value);
}

/** Delete the current session row (if any) and clear the cookie. */
export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  const token = parseSessionCookie(cookieStore.get(SESSION_COOKIE)?.value);
  if (token && isDbConfigured()) {
    await query('DELETE FROM sessions WHERE token_hash = $1', [sha256Hex(token)]).catch(
      () => undefined,
    );
  }
  cookieStore.set(SESSION_COOKIE, '', { ...cookieOptions(new Date(0)), maxAge: 0 });
}

/** Revoke every session for a user (e.g. after a password reset). */
export async function destroyAllSessions(userId: string): Promise<void> {
  if (!isDbConfigured()) return;
  await query('DELETE FROM sessions WHERE user_id = $1', [userId]);
}
