import { NextResponse } from 'next/server';
import { isDbConfigured, queryOne } from '@/lib/db/postgres';
import { AuthError, requireShopMember } from '@/lib/auth/require';
import { onboardingProgress } from '@/lib/enhancements';
import { captureError, newRequestId } from '@/lib/observability';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Onboarding checklist from real shop state (19): catalog, delivery
 *  fees, an active channel, payment details, a test (or any) order. */
export async function GET(request: Request) {
  const requestId = newRequestId(request);
  const shopId = new URL(request.url).searchParams.get('shopId') ?? '';
  if (!isDbConfigured()) {
    return NextResponse.json({ demo: true, ...onboardingProgress({
      hasCatalog: false, hasDelivery: false, hasChannel: false,
      hasPayment: false, hasTestOrder: false }) });
  }
  try {
    await requireShopMember(shopId);
    const row = await queryOne<{
      products: number; fees: number; channels: number;
      kpay_number: string | null; wave_number: string | null;
      onboarding_test_order_at: string | Date | null; orders: number;
    }>(
      `SELECT
         (SELECT COUNT(*)::int FROM products
           WHERE shop_id = $1 AND archived_at IS NULL) AS products,
         (SELECT COUNT(*)::int FROM delivery_fees
           WHERE shop_id = $1 AND is_active = true) AS fees,
         (SELECT COUNT(*)::int FROM channel_connections
           WHERE shop_id = $1 AND is_active = true
             AND status <> 'disconnected') AS channels,
         s.kpay_number, s.wave_number, s.onboarding_test_order_at,
         (SELECT COUNT(*)::int FROM orders WHERE shop_id = $1) AS orders
       FROM shops s WHERE s.id = $1`, [shopId]);
    if (!row) return NextResponse.json({ error: 'Shop not found.' }, { status: 404 });
    const state = {
      hasCatalog: row.products > 0,
      hasDelivery: row.fees > 0,
      hasChannel: row.channels > 0,
      hasPayment: Boolean(row.kpay_number || row.wave_number),
      hasTestOrder: Boolean(row.onboarding_test_order_at) || row.orders > 0,
    };
    return NextResponse.json(
      { demo: false, state, counts: {
          products: row.products, deliveryFees: row.fees,
          channels: row.channels, orders: row.orders },
        ...onboardingProgress(state) },
      { headers: { 'x-request-id': requestId } });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    captureError(err, { requestId, route: '/api/onboarding' });
    return NextResponse.json({ error: 'Could not load onboarding state.' }, { status: 500 });
  }
}
