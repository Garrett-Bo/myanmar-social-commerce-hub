/**
 * Seed demo data for own-auth/Postgres mode. Idempotent upserts with fixed
 * UUIDs, safe to re-run (passwords are reset to the demo values each run).
 * Usage: npm run db:seed   (run db:migrate first)
 *
 *   admin@shweshop.local / Admin123!  (admin only if listed in ADMIN_EMAILS)
 *   owner@demo.shop      / Demo123!   (owner of the demo shop)
 * CHANGE THESE PASSWORDS before any real deployment. Refuses to run with
 * NODE_ENV=production unless ALLOW_DEMO_SEED=true.
 */
import { Pool } from 'pg';
import { hashPassword } from '../src/lib/auth/password';
import { requireDatabaseUrl } from './env';
import { pgSslConfig } from '../src/lib/db/postgres';

const SHOP_ID = '11111111-1111-4111-8111-111111111111';
const PRODUCT_IDS = [
  '22222222-2222-4222-8222-222222222201',
  '22222222-2222-4222-8222-222222222202',
  '22222222-2222-4222-8222-222222222203',
];
const ORDER_IDS = [
  '33333333-3333-4333-8333-333333333301',
  '33333333-3333-4333-8333-333333333302',
];
const CONVERSATION_ID = '44444444-4444-4444-8444-444444444444';
const MESSAGE_IDS = [
  '55555555-5555-4555-8555-555555555501',
  '55555555-5555-4555-8555-555555555502',
];

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_SEED !== 'true') {
    console.error('Refusing to seed demo accounts in production. Set ALLOW_DEMO_SEED=true to override.');
    process.exit(1);
  }
  const pool = new Pool({
    connectionString: requireDatabaseUrl(),
    ssl: pgSslConfig(),
  });
  try {
    const upsertUser = async (email: string, password: string): Promise<string> => {
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, email_verified_at)
         VALUES ($1, $2, now())
         ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash,
           email_verified_at = COALESCE(users.email_verified_at, now()),
           updated_at = now()
         RETURNING id`,
        [email, await hashPassword(password)],
      );
      return rows[0].id;
    };

    const adminId = await upsertUser('admin@shweshop.local', 'Admin123!');
    const ownerId = await upsertUser('owner@demo.shop', 'Demo123!');

    await pool.query(
      `INSERT INTO shops (id, name, owner_email, kpay_number, kpay_name)
       VALUES ($1, 'Demo Shop', 'owner@demo.shop', '09123456789', 'Demo Shop')
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, owner_email = EXCLUDED.owner_email`,
      [SHOP_ID],
    );
    await pool.query(
      `INSERT INTO shop_members (user_id, shop_id, role) VALUES ($1, $2, 'owner')
       ON CONFLICT (user_id, shop_id) DO UPDATE SET role = 'owner'`,
      [ownerId, SHOP_ID],
    );
    await pool.query(
      `INSERT INTO shop_subscriptions (shop_id, status, cycle, base_included_channel, trial_ends_at)
       VALUES ($1, 'trial', 'monthly', 'tiktok', now() + interval '14 days')
       ON CONFLICT (shop_id) DO NOTHING`,
      [SHOP_ID],
    );
    await pool.query(
      `INSERT INTO delivery_fees (shop_id, township, region, fee_mmk, cod_available, est_days)
       VALUES ($1, 'Hledan', 'Yangon', 3000, true, '1-2 days')
       ON CONFLICT (shop_id, township) DO NOTHING`,
      [SHOP_ID],
    );

    const products: Array<[string, string, string, string, number, number]> = [
      // id, sku, name_mm, name_en, price_mmk, stock
      [PRODUCT_IDS[0], 'DEMO-001', 'တီရှပ်', 'Cotton T-Shirt', 15000, 50],
      [PRODUCT_IDS[1], 'DEMO-002', 'ဂျင်းဘောင်းဘီ', 'Jeans', 35000, 30],
      [PRODUCT_IDS[2], 'DEMO-003', 'ဦးထုပ်', 'Cap', 8000, 100],
    ];
    for (const [id, sku, nameMm, nameEn, price, stock] of products) {
      await pool.query(
        `INSERT INTO products (id, shop_id, sku, name_mm, name_en, category, price_mmk, stock_quantity)
         VALUES ($1, $2, $3, $4, $5, 'General', $6, $7)
         ON CONFLICT (id) DO UPDATE SET name_mm = EXCLUDED.name_mm, name_en = EXCLUDED.name_en,
           price_mmk = EXCLUDED.price_mmk, stock_quantity = EXCLUDED.stock_quantity`,
        [id, SHOP_ID, sku, nameMm, nameEn, price, stock],
      );
    }

    const orders = [
      {
        id: ORDER_IDS[0], status: 'pending_approval', paymentMethod: 'kpay', paymentType: 'prepaid',
        items: [{ productId: PRODUCT_IDS[0], name: 'Cotton T-Shirt', quantity: 2, priceMmk: 15000 }],
        subtotal: 30000, fee: 3000,
      },
      {
        id: ORDER_IDS[1], status: 'confirmed', paymentMethod: 'cod', paymentType: 'cod',
        items: [{ productId: PRODUCT_IDS[2], name: 'Cap', quantity: 1, priceMmk: 8000 }],
        subtotal: 8000, fee: 3000,
      },
    ];
    for (const order of orders) {
      await pool.query(
        `INSERT INTO orders (id, shop_id, platform, customer_platform_id, customer_name,
           customer_phone, township, full_address, items, subtotal_mmk, delivery_fee_mmk,
           total_mmk, payment_method, payment_type, status)
         VALUES ($1, $2, 'manual', 'demo-customer-1', 'Demo Customer', '09123456789',
           'Hledan', 'Hledan, Yangon', $3::jsonb, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (id) DO NOTHING`,
        [
          order.id, SHOP_ID, JSON.stringify(order.items), order.subtotal, order.fee,
          order.subtotal + order.fee, order.paymentMethod, order.paymentType, order.status,
        ],
      );
    }

    await pool.query(
      `INSERT INTO conversations (id, shop_id, platform, customer_platform_id, customer_name,
         last_message, last_message_at, unread_count)
       VALUES ($1, $2, 'facebook', 'demo-customer-1', 'Demo Customer',
         'တီရှပ် ၂ ထည် မှာချင်ပါတယ်', now(), 1)
       ON CONFLICT (id) DO NOTHING`,
      [CONVERSATION_ID, SHOP_ID],
    );
    const messages: Array<[string, string, string]> = [
      [MESSAGE_IDS[0], 'customer', 'မင်္ဂလာပါ၊ တီရှပ် ရှိပါသလား'],
      [MESSAGE_IDS[1], 'customer', 'တီရှပ် ၂ ထည် မှာချင်ပါတယ်'],
    ];
    for (const [id, senderType, content] of messages) {
      await pool.query(
        `INSERT INTO messages (id, shop_id, conversation_id, platform, sender_type, raw_content)
         VALUES ($1, $2, $3, 'facebook', $4, $5)
         ON CONFLICT (id) DO NOTHING`,
        [id, SHOP_ID, CONVERSATION_ID, senderType, content],
      );
    }

    console.log('Seed complete.');
    console.log(`  admin: admin@shweshop.local / Admin123! (id ${adminId}) — add to ADMIN_EMAILS, CHANGE PASSWORD`);
    console.log(`  owner: owner@demo.shop / Demo123! (id ${ownerId}) — CHANGE PASSWORD`);
    console.log(`  demo shop: ${SHOP_ID} (3 products, 2 orders, 1 conversation)`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
