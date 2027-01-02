import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Minimal .env.local/.env loader for CLI scripts (no dotenv dependency).
 * Existing process.env values always win. Only KEY=value lines are read;
 * surrounding quotes are stripped. Not a full dotenv implementation.
 */
export function loadEnvFiles(): void {
  for (const name of ['.env.local', '.env']) {
    const path = join(process.cwd(), name);
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!match) continue;
      const [, key, raw] = match;
      if (process.env[key] !== undefined) continue;
      process.env[key] = raw.replace(/^(['"])(.*)\1$/, '$2');
    }
  }
}

export function requireDatabaseUrl(): string {
  loadEnvFiles();
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set. Copy .env.example to .env.local and fill it in (see docs/OWN_AUTH.md).');
    process.exit(1);
  }
  return url;
}
