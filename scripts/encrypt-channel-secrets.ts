/**
 * Encrypt legacy plaintext channel secrets in place (idempotent).
 * Usage: npx tsx scripts/encrypt-channel-secrets.ts
 * Covers channel_connections.access_token / webhook_secret and the
 * legacy shops.telegram_bot_token. Rows already enc:v1:... are skipped.
 * Set CHANNEL_SECRET_KEY (or SESSION_SECRET) to the SAME value the app
 * uses, or the app will not be able to decrypt what this writes.
 */
import { Pool } from 'pg';
import { requireDatabaseUrl } from './env';
import { pgSslConfig } from '../src/lib/db/postgres';
import { encryptSecret, isEncryptedSecret } from '../src/lib/channels/secret-crypto';

async function main(): Promise<void> {
  const pool = new Pool({ connectionString: requireDatabaseUrl(), ssl: pgSslConfig() });
  try {
    const channels = await pool.query<{
      id: string; access_token: string | null; webhook_secret: string | null;
    }>('SELECT id, access_token, webhook_secret FROM channel_connections');
    let updated = 0;
    for (const row of channels.rows) {
      const access = row.access_token && !isEncryptedSecret(row.access_token)
        ? encryptSecret(row.access_token) : row.access_token;
      const secret = row.webhook_secret && !isEncryptedSecret(row.webhook_secret)
        ? encryptSecret(row.webhook_secret) : row.webhook_secret;
      if (access !== row.access_token || secret !== row.webhook_secret) {
        await pool.query(
          'UPDATE channel_connections SET access_token = $2, webhook_secret = $3 WHERE id = $1',
          [row.id, access ?? '', secret]);
        updated += 1;
      }
    }
    const shops = await pool.query<{ id: string; telegram_bot_token: string | null }>(
      'SELECT id, telegram_bot_token FROM shops WHERE telegram_bot_token IS NOT NULL');
    let shopsUpdated = 0;
    for (const row of shops.rows) {
      if (row.telegram_bot_token && !isEncryptedSecret(row.telegram_bot_token)) {
        await pool.query('UPDATE shops SET telegram_bot_token = $2 WHERE id = $1',
          [row.id, encryptSecret(row.telegram_bot_token)]);
        shopsUpdated += 1;
      }
    }
    console.log(`Encrypted ${updated} channel connection(s), ${shopsUpdated} legacy shop token(s).`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Encrypting channel secrets failed:', err);
  process.exit(1);
});
