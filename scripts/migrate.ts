/**
 * Versioned migration runner.
 * Usage: npm run db:migrate [-- --status]
 *
 * - Fresh database: applies db/schema.sql (baseline 000), then every
 *   db/migrations/NNN_*.sql in order.
 * - Existing database: records the baseline as already applied and runs
 *   only unapplied numbered migrations (009, 010, ...), each in its own
 *   transaction. Applied versions + checksums live in schema_migrations;
 *   editing an already-applied migration file fails loudly.
 * Migrations must be idempotent where practical (IF NOT EXISTS etc.).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { requireDatabaseUrl } from './env';
import { pgSslConfig } from '../src/lib/db/postgres';

function checksum(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}

async function applyInTransaction(
  client: PoolClient, version: string, name: string, sql: string,
): Promise<void> {
  await client.query('BEGIN');
  try {
    await client.query(sql);
    await client.query(
      `INSERT INTO schema_migrations (version, name, checksum)
       VALUES ($1, $2, $3)
       ON CONFLICT (version) DO NOTHING`,
      [version, name, checksum(sql)],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

async function main(): Promise<void> {
  const statusOnly = process.argv.includes('--status');
  const pool = new Pool({
    connectionString: requireDatabaseUrl(),
    ssl: pgSslConfig(),
  });
  const client = await pool.connect();
  try {
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version TEXT PRIMARY KEY,
         name TEXT NOT NULL,
         checksum TEXT,
         applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
       )`,
    );
    const applied = new Map<string, string | null>();
    const { rows } = await client.query<{ version: string; checksum: string | null }>(
      'SELECT version, checksum FROM schema_migrations ORDER BY version',
    );
    for (const r of rows) applied.set(r.version, r.checksum);

    const migrationsDir = join(process.cwd(), 'db', 'migrations');
    const files = existsSync(migrationsDir)
      ? readdirSync(migrationsDir).filter((f) => /^\d+_.*\.sql$/.test(f)).sort()
      : [];

    if (statusOnly) {
      console.log(`Baseline 000: ${applied.has('000') ? 'applied' : 'not applied'}`);
      for (const file of files) {
        const version = file.split('_')[0];
        console.log(`${file}: ${applied.has(version) ? 'applied' : 'PENDING'}`);
      }
      return;
    }

    if (!applied.has('000')) {
      const { rows: existing } = await client.query<{ exists: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM information_schema.tables
                         WHERE table_schema = 'public' AND table_name = 'users') AS exists`,
      );
      if (existing[0]?.exists) {
        // Existing DB predates versioning: schema.sql was its baseline.
        // Do not re-apply it (it cannot upgrade existing tables); the
        // numbered migrations below carry the upgrades.
        await client.query(
          `INSERT INTO schema_migrations (version, name, checksum)
           VALUES ('000', 'baseline (pre-existing database)', NULL)
           ON CONFLICT (version) DO NOTHING`,
        );
        console.log('Existing database detected: baseline 000 recorded, applying numbered migrations.');
      } else {
        const schema = readFileSync(join(process.cwd(), 'db', 'schema.sql'), 'utf8');
        await applyInTransaction(client, '000', 'baseline schema.sql', schema);
        console.log('Baseline schema.sql applied (000).');
      }
      applied.set('000', null);
    }

    for (const file of files) {
      const version = file.split('_')[0];
      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      if (applied.has(version)) {
        const recorded = applied.get(version);
        if (recorded && recorded !== checksum(sql)) {
          throw new Error(
            `Migration ${file} was already applied but its contents changed. ` +
            'Never edit an applied migration; add a new numbered file instead.');
        }
        console.log(`${file}: already applied, skipped.`);
        continue;
      }
      await applyInTransaction(client, version, file, sql);
      console.log(`${file}: applied.`);
    }

    const { rows: tables } = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' ORDER BY table_name`,
    );
    console.log(`Migrations up to date. Tables (${tables.length}): ${tables.map((r) => r.table_name).join(', ')}`);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
