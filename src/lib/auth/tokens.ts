import { randomBytes } from 'node:crypto';
import { queryOne } from '@/lib/db/postgres';
import { sha256Hex, sign, verifySignature } from './secret';

/**
 * Signed, expiring, single-use tokens (password reset, shop invite, ...).
 * Wire format: <purpose>.<random>.<expiresAtMs>.<HMAC(purpose.random.expiresAtMs)>
 * The signature + expiry are checked before touching the DB; only
 * sha256(random) is stored in auth_tokens, and consumption is an atomic
 * UPDATE ... WHERE used_at IS NULL so a token can never be replayed.
 */
export type AuthTokenPurpose = 'password_reset' | 'invite' | 'email_verify';

export interface AuthTokenRecord {
  id: string;
  purpose: AuthTokenPurpose;
  userId: string | null;
  email: string | null;
  shopId: string | null;
  metadata: Record<string, unknown>;
  expiresAt: string;
}

type TokenRow = {
  id: string;
  purpose: AuthTokenPurpose;
  user_id: string | null;
  email: string | null;
  shop_id: string | null;
  metadata: Record<string, unknown> | null;
  expires_at: Date | string;
};

function toRecord(row: TokenRow): AuthTokenRecord {
  return {
    id: row.id,
    purpose: row.purpose,
    userId: row.user_id,
    email: row.email,
    shopId: row.shop_id,
    metadata: row.metadata ?? {},
    expiresAt:
      row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at),
  };
}

const DEFAULT_TTL_MS: Record<AuthTokenPurpose, number> = {
  password_reset: 60 * 60 * 1000, // 1 hour
  invite: 7 * 24 * 60 * 60 * 1000, // 7 days
  email_verify: 24 * 60 * 60 * 1000, // 24 hours
};

export async function createAuthToken(input: {
  purpose: AuthTokenPurpose;
  userId?: string | null;
  email?: string | null;
  shopId?: string | null;
  metadata?: Record<string, unknown>;
  ttlMs?: number;
}): Promise<string> {
  const random = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + (input.ttlMs ?? DEFAULT_TTL_MS[input.purpose]));
  await queryOne(
    `INSERT INTO auth_tokens (purpose, user_id, email, shop_id, token_hash, metadata, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
     RETURNING id`,
    [
      input.purpose,
      input.userId ?? null,
      input.email?.toLowerCase() ?? null,
      input.shopId ?? null,
      sha256Hex(random),
      JSON.stringify(input.metadata ?? {}),
      expiresAt,
    ],
  );
  const payload = `${input.purpose}.${random}.${expiresAt.getTime()}`;
  return `${payload}.${sign(payload)}`;
}

function parseToken(
  token: string,
  expectedPurpose: AuthTokenPurpose,
): { random: string; expiresAtMs: number } | null {
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [purpose, random, expiresRaw, signature] = parts;
  if (purpose !== expectedPurpose) return null; // purpose-bound
  if (!/^[A-Za-z0-9_-]{40,}$/.test(random)) return null;
  const expiresAtMs = Number(expiresRaw);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) return null;
  if (!verifySignature(`${purpose}.${random}.${expiresRaw}`, signature)) return null;
  return { random, expiresAtMs };
}

/** Validate without consuming (e.g. to render an invite/reset page). */
export async function peekAuthToken(
  token: string,
  purpose: AuthTokenPurpose,
): Promise<AuthTokenRecord | null> {
  const parsed = parseToken(token, purpose);
  if (!parsed) return null;
  const row = await queryOne<TokenRow>(
    `SELECT id, purpose, user_id, email, shop_id, metadata, expires_at
       FROM auth_tokens
      WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()`,
    [sha256Hex(parsed.random), purpose],
  );
  return row ? toRecord(row) : null;
}

/** Validate and atomically mark used. Returns null if invalid/expired/replayed. */
export async function consumeAuthToken(
  token: string,
  purpose: AuthTokenPurpose,
): Promise<AuthTokenRecord | null> {
  const parsed = parseToken(token, purpose);
  if (!parsed) return null;
  const row = await queryOne<TokenRow>(
    `UPDATE auth_tokens
        SET used_at = now()
      WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()
      RETURNING id, purpose, user_id, email, shop_id, metadata, expires_at`,
    [sha256Hex(parsed.random), purpose],
  );
  return row ? toRecord(row) : null;
}
