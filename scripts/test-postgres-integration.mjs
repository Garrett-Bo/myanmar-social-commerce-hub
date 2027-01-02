/**
 * Postgres integration smoke test (33). Run against a THROWAWAY database:
 *   DATABASE_URL=postgres://... npm run db:migrate
 *   DATABASE_URL=postgres://... npm run test:integration
 * It checks migration 011 objects exist and the order status graph
 * constraint accepts delivered/returned. It writes only inside a
 * transaction that is rolled back. Without DATABASE_URL it exits 2
 * (not a pass) so CI cannot silently skip it when it should run.
 */
import pg from 'pg';

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required for the Postgres integration test.');
  process.exit(2);
}
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const checks = [
    ["table riders", "SELECT to_regclass('public.riders') AS v"],
    ["table customer_profiles", "SELECT to_regclass('public.customer_profiles') AS v"],
    ["table quick_replies", "SELECT to_regclass('public.quick_replies') AS v"],
    ["table payment_slip_events", "SELECT to_regclass('public.payment_slip_events') AS v"],
    ["table push_subscriptions", "SELECT to_regclass('public.push_subscriptions') AS v"],
    ["table admin_shop_notes", "SELECT to_regclass('public.admin_shop_notes') AS v"],
    ["orders.refund_status",
     "SELECT column_name AS v FROM information_schema.columns WHERE table_name='orders' AND column_name='refund_status'"],
    ["conversations.assigned_to",
     "SELECT column_name AS v FROM information_schema.columns WHERE table_name='conversations' AND column_name='assigned_to'"],
    ["products.archived_at",
     "SELECT column_name AS v FROM information_schema.columns WHERE table_name='products' AND column_name='archived_at'"],
    ["users.last_active_at",
     "SELECT column_name AS v FROM information_schema.columns WHERE table_name='users' AND column_name='last_active_at'"],
  ];
  for (const [name, sql] of checks) {
    const { rows } = await client.query(sql);
    if (!rows[0]?.v) throw new Error(`missing: ${name} (run npm run db:migrate)`);
    console.log(`ok ${name}`);
  }
  await client.query('BEGIN');
  const { rows } = await client.query(
    `INSERT INTO shops (name, owner_email) VALUES ('integration-test', 'it@example.com')
     RETURNING id`);
  const shopId = rows[0].id;
  for (const status of ['delivered', 'returned']) {
    await client.query(
      `INSERT INTO orders (shop_id, platform, customer_platform_id, customer_name,
         customer_phone, township, full_address, subtotal_mmk, total_mmk,
         payment_method, status)
       VALUES ($1, 'manual', 'manual:09', 'IT', '09', 'Kamaryut', 'x', 1000, 1000, 'cod', $2)`,
      [shopId, status]);
    console.log(`ok orders.status=${status}`);
  }
  await client.query('ROLLBACK');
  console.log('Postgres integration smoke test passed (rolled back).');
} finally {
  await client.end();
}
