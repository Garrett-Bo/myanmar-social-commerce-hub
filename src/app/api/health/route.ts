import { NextResponse } from 'next/server';
import { isDbConfigured, queryOne } from '@/lib/db/postgres';
import { logEvent, newRequestId } from '@/lib/observability';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Health endpoint (32). Public but shallow: no versions, counts or
 *  config values leak — only ok/degraded + DB reachability + latency.
 *  Middleware must allow it (see PUBLIC_PATHS). */
export async function GET(request: Request) {
  const requestId = newRequestId(request);
  const started = Date.now();
  let db: 'ok' | 'not_configured' | 'error' = 'not_configured';
  if (isDbConfigured()) {
    try {
      await queryOne('SELECT 1 AS ok');
      db = 'ok';
    } catch (err) {
      db = 'error';
      logEvent('error', 'health_db_error', {
        requestId, message: err instanceof Error ? err.message : String(err) });
    }
  }
  const ok = db !== 'error'
    && !(db === 'not_configured' && process.env.NODE_ENV === 'production');
  return NextResponse.json(
    { ok, db, latencyMs: Date.now() - started, requestId },
    { status: ok ? 200 : 503, headers: { 'x-request-id': requestId } });
}
