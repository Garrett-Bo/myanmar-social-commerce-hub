/**
 * Basic in-memory fixed-window rate limiter for auth endpoints.
 * Caveat: per-process only. On multi-instance/serverless deployments each
 * instance counts separately; move to Postgres/Redis if that matters.
 */
type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): { ok: boolean; retryAfterSec: number } {
  const now = Date.now();
  // Opportunistic cleanup so the map cannot grow unbounded.
  if (buckets.size > 10_000) {
    for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
  }
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfterSec: 0 };
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
  }
  return { ok: true, retryAfterSec: 0 };
}

export function clientIp(request: Request): string {
  // Forwarded headers are spoofable when the app is reachable directly.
  // Only trust them when TRUST_PROXY_HEADERS=true, i.e. a known proxy
  // (Vercel/Railway/nginx you control) overwrites them. Otherwise every
  // direct caller shares the 'direct' bucket plus per-email/per-shop
  // buckets, which cannot be rotated by header forgery.
  if (process.env.TRUST_PROXY_HEADERS === 'true') {
    const forwarded = request.headers.get('x-forwarded-for');
    if (forwarded) return forwarded.split(',')[0].trim() || 'unknown';
    return request.headers.get('x-real-ip') ?? 'unknown';
  }
  return 'direct';
}

/** Check several buckets at once; first failure wins. */
export function checkRateLimits(
  buckets: { key: string; limit: number; windowMs: number }[],
): { ok: boolean; retryAfterSec: number } {
  for (const b of buckets) {
    const r = checkRateLimit(b.key, b.limit, b.windowMs);
    if (!r.ok) return r;
  }
  return { ok: true, retryAfterSec: 0 };
}
