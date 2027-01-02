/**
 * Apply db/schema.sql to DATABASE_URL. Idempotent — safe to re-run.
 * Usage: npm run db:migrate
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { requireDatabaseUrl } from './env';

async function main(): Promise<void> {
  const pool = new Pool({
    connectionString: requireDatabaseUrl(),
    ssl: process.env.PG_SSL === 'require' ? { rejectUnauthorized: false } : undefined,
  });
  try {
    const schema = readFileSync(join(process.cwd(), 'db', 'schema.sql'), 'utf8');
    await pool.query(schema);
    const { rows } = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' ORDER BY table_name`,
    );
    console.log(`Migration applied. Tables (${rows.length}): ${rows.map((r) => r.table_name).join(', ')}`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
