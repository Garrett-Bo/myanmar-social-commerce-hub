import { NextResponse } from 'next/server';
import { readJsonOrNull } from '@/lib/http/request';
import { AuthError } from '@/lib/auth/require';
import { listOrders, updateOrderStatus } from '@/lib/data/orders';
import type { OrderStatus } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STATUSES: OrderStatus[] = ['pending_slip', 'pending_approval', 'confirmed', 'shipped', 'cancelled'];

function fail(err: unknown) {
  if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.status });
  console.error('[api/orders]', err);
  return NextResponse.json({ error: err instanceof Error ? err.message : 'Something went wrong.' }, { status: 500 });
}

export async function GET(request: Request) {
  try {
    const shopId = new URL(request.url).searchParams.get('shopId') ?? '';
    return NextResponse.json({ orders: await listOrders(shopId) });
  } catch (err) { return fail(err); }
}

export async function PATCH(request: Request) {
  try {
    const body = ((await readJsonOrNull(request, 64 * 1024)) ?? {}) as {
      shopId?: string; orderId?: string; status?: OrderStatus;
    };
    if (!body.shopId || !body.orderId || !body.status || !STATUSES.includes(body.status)) {
      return NextResponse.json({ error: 'shopId, orderId and a valid status are required.' }, { status: 400 });
    }
    // 'confirmed' runs the atomic confirm_order() flow in the data layer.
    return NextResponse.json({ order: await updateOrderStatus(body.shopId, body.orderId, body.status) });
  } catch (err) { return fail(err); }
}
