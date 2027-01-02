/** @deprecated Demo-only store moved to '@/lib/demo/demo-db' (topic 37).
 * This shim exists only for legacy scripts/tests. Real (Postgres) paths
 * must not import it - they use src/lib/data/* + src/lib/db/postgres. */
export * from './demo/demo-db';
