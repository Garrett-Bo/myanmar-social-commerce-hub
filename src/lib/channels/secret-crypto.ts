// Server-only by construction (node:crypto + env secrets); no
// 'server-only' import so scripts/encrypt-channel-secrets.ts can use it.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { sessionSecret } from '@/lib/auth/secret';

/**
 * Channel secrets at rest: AES-256-GCM, format enc:v1:<iv>:<tag>:<cipher>
 * (base64url parts). Key = SHA-256(CHANNEL_SECRET_KEY) when that env var
 * is set (>= 32 chars recommended), else SHA-256(SESSION_SECRET) as a
 * documented fallback. WARNING: rotating/losing the key makes stored
 * channel tokens unreadable — shops must reconnect. Set a dedicated
 * CHANNEL_SECRET_KEY in production and back it up with the DB backups.
 * Legacy plaintext values (no enc:v1: prefix) are returned as-is on read
 * so existing rows keep working until scripts/encrypt-channel-secrets.ts
 * (or a reconnect) encrypts them; new writes are always encrypted.
 */
const PREFIX = 'enc:v1:';

function key(): Buffer {
  const dedicated = process.env.CHANNEL_SECRET_KEY?.trim();
  const material = dedicated && dedicated.length >= 16 ? dedicated : sessionSecret();
  return createHash('sha256').update(material).digest();
}

export function isEncryptedSecret(value: string | null | undefined): boolean {
  return Boolean(value && value.startsWith(PREFIX));
}

export function encryptSecret(plain: string | null | undefined): string | null {
  if (!plain) return null;
  if (isEncryptedSecret(plain)) return plain;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${body.toString('base64url')}`;
}

export function decryptSecret(stored: string | null | undefined): string | null {
  if (!stored) return null;
  if (!isEncryptedSecret(stored)) return stored; // legacy plaintext
  const parts = stored.slice(PREFIX.length).split(':');
  if (parts.length !== 3) throw new Error('Stored channel secret is malformed. Reconnect the channel.');
  const [iv, tag, body] = parts.map((x) => Buffer.from(x, 'base64url'));
  try {
    const decipher = createDecipheriv('aes-256-gcm', key(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Stored channel secret cannot be decrypted (CHANNEL_SECRET_KEY changed?). Reconnect the channel.');
  }
}
