import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** Server-only HMAC signing helpers shared by sessions and auth tokens. */

let devFallbackSecret: string | null = null;

export function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (secret && secret.length >= 32) return secret;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET must be set to a random string of at least 32 characters in production.');
  }
  if (!devFallbackSecret) {
    devFallbackSecret = createHash('sha256')
      .update(`shweshop-dev-only-${process.pid}-${Date.now()}`)
      .digest('hex');
    console.warn('[auth] SESSION_SECRET unset/short: using an ephemeral dev secret. Sessions/tokens will not survive a restart.');
  }
  return devFallbackSecret;
}

export function sign(value: string): string {
  return createHmac('sha256', sessionSecret()).update(value).digest('base64url');
}

export function verifySignature(value: string, signature: string): boolean {
  const expected = Buffer.from(sign(value));
  const actual = Buffer.from(signature);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
