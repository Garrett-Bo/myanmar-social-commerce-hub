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

export function getPool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set. Set it to enable own-auth/Postgres mode (see docs/OWN_AUTH.md).');
  }
  if (!global.__shweshopPgPool) {
    global.__shweshopPgPool = new Pool({
      connectionString,
      max: Number(process.env.PG_POOL_MAX ?? 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      // Managed Postgres (Neon/Supabase/Railway...) usually needs TLS; pg
      // honours sslmode in the connection string. PG_SSL=require forces it.
      ssl: process.env.PG_SSL === 'require' ? { rejectUnauthorized: false } : undefined,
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
