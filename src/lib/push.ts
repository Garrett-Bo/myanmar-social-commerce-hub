import 'server-only';
import { createSign, createPrivateKey } from 'crypto';
import { isDbConfigured, query } from '@/lib/db/postgres';
import { logEvent } from '@/lib/observability';

/**
 * Web Push (27) without a new dependency.
 *
 * Manual setup (docs/OPS.md): generate a VAPID key pair and set
 *   VAPID_PUBLIC_KEY   (also exposed to the browser to subscribe)
 *   VAPID_PRIVATE_KEY  (server only, never returned by any API)
 *   VAPID_SUBJECT      (mailto:you@example.com)
 * Without them push is honestly disabled: the API reports
 * configured:false and the UI says so instead of pretending.
 *
 * Payloads are sent empty (no RFC 8291 encryption): the push service
 * wakes the service worker, which shows a generic "new activity"
 * notification and the app badges/fetches real counts on open. No
 * customer message content ever travels through a push service.
 */

export function vapidPublicKey(): string | null {
  return process.env.VAPID_PUBLIC_KEY?.trim() || null;
}
export function pushConfigured(): boolean {
  return Boolean(vapidPublicKey() && process.env.VAPID_PRIVATE_KEY?.trim());
}

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromBase64url(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/** VAPID JWT (ES256) for one push endpoint origin. Keys are the raw
 *  base64url pair from `npx web-push generate-vapid-keys` or equivalent:
 *  public = 65-byte uncompressed point, private = 32-byte scalar. */
function vapidJwt(endpoint: string): string {
  const publicKey = vapidPublicKey()!;
  const privateKey = process.env.VAPID_PRIVATE_KEY!.trim();
  const pub = fromBase64url(publicKey);
  if (pub.length !== 65 || pub[0] !== 0x04) {
    throw new Error('VAPID_PUBLIC_KEY must be the 65-byte uncompressed P-256 point (base64url).');
  }
  const jwk = {
    kty: 'EC', crv: 'P-256',
    x: base64url(pub.subarray(1, 33)), y: base64url(pub.subarray(33, 65)),
    d: privateKey,
  };
  const key = createPrivateKey({ key: jwk as never, format: 'jwk' });
  const header = base64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = base64url(Buffer.from(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: process.env.VAPID_SUBJECT?.trim() || 'mailto:admin@example.com',
  })));
  const signer = createSign('SHA256');
  signer.update(`${header}.${payload}`);
  // JOSE needs raw r||s, not DER.
  const signature = signer.sign({ key, dsaEncoding: 'ieee-p1363' });
  return `${header}.${payload}.${base64url(signature)}`;
}

/** Send an empty wake-up push to every subscription of a shop.
 *  Best-effort; dead endpoints (404/410) are pruned. Returns counts. */
export async function sendPushToShop(
  shopId: string,
): Promise<{ sent: number; pruned: number; configured: boolean }> {
  if (!pushConfigured() || !isDbConfigured()) {
    return { sent: 0, pruned: 0, configured: pushConfigured() };
  }
  const subs = await query<{ id: string; endpoint: string }>(
    'SELECT id, endpoint FROM push_subscriptions WHERE shop_id = $1 LIMIT 200',
    [shopId]).catch(() => []);
  let sent = 0; let pruned = 0;
  for (const sub of subs) {
    try {
      const res = await fetch(sub.endpoint, {
        method: 'POST',
        headers: {
          TTL: '3600',
          Authorization: `vapid t=${vapidJwt(sub.endpoint)}, k=${vapidPublicKey()}`,
        },
        signal: AbortSignal.timeout(5000),
      });
      if (res.status === 404 || res.status === 410) {
        await query('DELETE FROM push_subscriptions WHERE id = $1', [sub.id])
          .catch(() => undefined);
        pruned += 1;
      } else if (res.ok || res.status === 201) sent += 1;
    } catch (err) {
      logEvent('warn', 'push_send_failed', {
        shopId, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return { sent, pruned, configured: true };
}
