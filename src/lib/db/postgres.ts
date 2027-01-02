import { Pool, type PoolClient, type QueryResultRow } from 'pg';

/**
 * Own-Postgres data layer (replaces Supabase).
 * Server-only: never import from client components.
 *
 * Demo mode: when DATABASE_URL is unset the app keeps running on mock data
 * (see auth-context / middleware). Callers that need real data must check
 * isDbConfigured() first; getPool()/query() throw a clear config error.
 */

declare global {
  // eslint-disable-next-line no-var
  var __shweshopPgPool: Pool | undefined;
}

export function isDbConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}

/**
 * Demo mode is a local preview only. In production a missing DATABASE_URL
 * is a misconfiguration and must fail closed (middleware 503, no demo
 * admin, no mock shops) instead of opening the app to anyone.
 */
export function demoModeAllowed(): boolean {
  return !isDbConfigured() && process.env.NODE_ENV !== 'production';
}

export function productionDbMissing(): boolean {
  return !isDbConfigured() && process.env.NODE_ENV === 'production';
}

/**
 * TLS config for pg. PG_SSL=require|verify-full verifies the server
 * certificate by default (rejectUnauthorized: true). Set PG_SSL_CA to the
 * provider CA PEM (literal \n allowed) for private/self-signed CAs.
 * PG_SSL_REJECT_UNAUTHORIZED=false is an explicit, documented insecure
 * opt-out for providers whose cert chain cannot be verified — it is
 * never the silent default anymore. PG_SSL=disable turns TLS off.
 */
export function pgSslConfig(): false | { rejectUnauthorized: boolean; ca?: string } | undefined {
  const mode = (process.env.PG_SSL ?? '').trim().toLowerCase();
  if (!mode) return undefined; // honour sslmode in the connection string
  if (mode === 'disable' || mode === 'off' || mode === 'false') return false;
  if (mode === 'require' || mode === 'verify-ca' || mode === 'verify-full' || mode === 'true') {
    const ca = process.env.PG_SSL_CA?.replace(/\\n/g, '\n');
    return {
      rejectUnauthorized: process.env.PG_SSL_REJECT_UNAUTHORIZED !== 'false',
      ...(ca ? { ca } : {}),
    };
  }
  return undefined;
}

export function getPool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set. Set it to enable own-auth/Postgres mode (see docs/OWN_AUTH.md).');
  }
  if (!global.__shweshopPgPool) {
    global.__shweshopPgPool = new Pool({
      connectionString,
      max: (() => { const n = Number(process.env.PG_POOL_MAX ?? 10);
        return Number.isFinite(n) && n >= 1 ? Math.min(50, Math.floor(n)) : 10; })(),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      // Managed Postgres usually needs TLS. PG_SSL=require now VERIFIES
      // the certificate (see pgSslConfig); unset honours the URL sslmode.
      ssl: pgSslConfig(),
    });
    global.__shweshopPgPool.on('error', (err) => {
      console.error('[db] idle pool client error', err);
    });
  }
  return global.__shweshopPgPool;
}

/** Parameterised query helper. Always pass values via `params` ($1, $2...). */
export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const result = await getPool().query<T>(text, params as never[]);
  return result.rows;
}

/** First row or null. */
export async function queryOne<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}

/** Run `fn` inside a transaction; rolls back on throw. */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** For scripts/tests that must exit cleanly. */
export async function closePool(): Promise<void> {
  if (global.__shweshopPgPool) {
    await global.__shweshopPgPool.end();
    global.__shweshopPgPool = undefined;
  }
}
