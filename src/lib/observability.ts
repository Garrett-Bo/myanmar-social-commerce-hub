import 'server-only';
import { randomUUID } from 'crypto';

/**
 * Observability (32): structured JSON logs, request IDs, optional
 * Sentry-compatible error hook. No fake reporting: without SENTRY_DSN
 * errors are only logged (JSON, one line) for the host log collector.
 */

export function newRequestId(request?: Request): string {
  const incoming = request?.headers.get('x-request-id')?.trim();
  // Accept a sane upstream id (proxy), otherwise mint one.
  return incoming && /^[A-Za-z0-9._-]{8,128}$/.test(incoming) ? incoming : randomUUID();
}

export function logEvent(
  level: 'info' | 'warn' | 'error', event: string,
  fields: Record<string, unknown> = {},
): void {
  const line = JSON.stringify({
    ts: new Date().toISOString(), level, event, service: 'shweshop', ...fields,
  });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

/** Best-effort Sentry store-API capture when SENTRY_DSN is set.
 *  Fire-and-forget with a short timeout; never throws into a request. */
export function captureError(err: unknown, context: Record<string, unknown> = {}): void {
  const message = err instanceof Error ? err.message : String(err);
  logEvent('error', 'error', { message, ...context });
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return;
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.replace(/\//g, '');
    const publicKey = url.username;
    if (!projectId || !publicKey) return;
    const endpoint = `${url.protocol}//${url.host}/api/${projectId}/store/`;
    void fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=shweshop/1.0, sentry_key=${publicKey}`,
      },
      body: JSON.stringify({
        event_id: randomUUID().replace(/-/g, ''),
        timestamp: new Date().toISOString(),
        platform: 'node', level: 'error',
        exception: { values: [{ type: err instanceof Error ? err.name : 'Error', value: message }] },
        extra: context,
        environment: process.env.NODE_ENV ?? 'development',
      }),
      signal: AbortSignal.timeout(3000),
    }).catch(() => undefined);
  } catch { /* malformed DSN: log-only, documented in docs/OPS.md */ }
}

export function requestLogFields(request: Request, requestId: string) {
  const url = new URL(request.url);
  return { requestId, method: request.method, path: url.pathname };
}
