import { NextResponse } from 'next/server';
import { readJsonOrNull } from '@/lib/http/request';
import { AuthError } from '@/lib/auth/require';
import {
  bulkUpdateOrderStatus, createManualOrder, editOrder, getOrderDetail,
  listOrdersPage, updateOrderStatus, type OrderEdit,
} from '@/lib/data/orders';
import { pageMeta, parsePageParams, toCsv } from '@/lib/enhancements';
import { captureError, newRequestId } from '@/lib/observability';
import type { OrderStatus, PaymentMethod } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STATUSES: OrderStatus[] = [
  'pending_slip', 'pending_approval', 'confirmed', 'shipped',
  'delivered', 'returned', 'cancelled',
];

function fail(err: unknown, requestId: string) {
  if (err instanceof AuthError) {
    return NextResponse.json({ error: err.message, requestId },
      { status: err.status, headers: { 'x-request-id': requestId } });
  }
  captureError(err, { requestId, route: '/api/orders' });
  return NextResponse.json(
    { error: err instanceof Error ? err.message : 'Something went wrong.', requestId },
    { status: 500, headers: { 'x-request-id': requestId } });
}

/** GET ?shopId=&limit=&offset=&search=&status=&platform=&paymentMethod=
 *      &from=&to=&riderId=           paginated list (31) + search/filter (23)
 *  GET ?shopId=&orderId=             detail + audit + slips (23)
 *  GET ?shopId=&format=csv&...       CSV export of the filtered set (23) */
export async function GET(request: Request) {
  const requestId = newRequestId(request);
  try {
    const params = new URL(request.url).searchParams;
    const shopId = params.get('shopId') ?? '';
    const orderId = params.get('orderId');
    if (orderId) {
      const detail = await getOrderDetail(shopId, orderId);
      return NextResponse.json(detail, { headers: { 'x-request-id': requestId } });
    }
    const isCsv = params.get('format') === 'csv';
    const page = parsePageParams(params, isCsv ? 1000 : 50, isCsv ? 5000 : 200);
    const { orders, total } = await listOrdersPage(shopId, {
      page,
      search: params.get('search') ?? undefined,
      status: params.get('status') ?? undefined,
      platform: params.get('platform') ?? undefined,
      paymentMethod: params.get('paymentMethod') ?? undefined,
      from: params.get('from') ?? undefined,
      to: params.get('to') ?? undefined,
      riderId: params.get('riderId') ?? undefined,
    });
    if (isCsv) {
      const csv = toCsv(
        ['order_id', 'created_at', 'customer', 'phone', 'township', 'address',
         'items', 'subtotal_mmk', 'delivery_fee_mmk', 'total_mmk',
         'payment_method', 'payment_type', 'status', 'refund_status', 'rider'],
        orders.map((o) => [
          o.id, o.createdAt, o.customerName, o.customerPhone, o.township,
          o.fullAddress,
          o.items.map((i) => `${i.name} x${i.quantity}`).join('; '),
          o.subtotalMmk, o.deliveryFeeMmk, o.totalMmk, o.paymentMethod,
          o.paymentType ?? '', o.status, o.refundStatus ?? 'none',
          o.riderName ?? '',
        ]));
      return new NextResponse(csv, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="orders.csv"',
          'x-request-id': requestId,
        },
      });
    }
    return NextResponse.json(
      { orders, ...pageMeta(total, page) },
      { headers: { 'x-request-id': requestId } });
  } catch (err) { return fail(err, requestId); }
}

/** POST { shopId, customerName, customerPhone, township, fullAddress?,
 *         items: [{productId, quantity}], paymentMethod, deliveryFeeMmk?,
 *         isTest? }  manual / test order, DB-repriced (19/23) */
export async function POST(request: Request) {
  const requestId = newRequestId(request);
  try {
    const body = ((await readJsonOrNull(request, 64 * 1024)) ?? {}) as {
      shopId?: string; customerName?: string; customerPhone?: string;
      township?: string; fullAddress?: string;
      items?: { productId: string; quantity: number }[];
      paymentMethod?: PaymentMethod; deliveryFeeMmk?: number; isTest?: boolean;
    };
    if (!body.shopId || !body.customerPhone || !body.township
      || !body.items?.length || !body.paymentMethod) {
      return NextResponse.json(
        { error: 'shopId, customerPhone, township, items and paymentMethod are required.' },
        { status: 400 });
    }
    const order = await createManualOrder(body.shopId, {
      customerName: body.customerName?.trim() || 'Customer',
      customerPhone: body.customerPhone, township: body.township,
      fullAddress: body.fullAddress, items: body.items,
      paymentMethod: body.paymentMethod,
      deliveryFeeMmk: body.deliveryFeeMmk, isTest: body.isTest,
    });
    return NextResponse.json({ order }, { status: 201 });
  } catch (err) { return fail(err, requestId); }
}

/** PATCH { shopId, orderId, status }              lifecycle move (23)
 *  PATCH { shopId, orderIds[], status }           bulk shipped/delivered
 *  PATCH { shopId, orderId, edit: {...} }         edit / refund / COD / rider */
export async function PATCH(request: Request) {
  const requestId = newRequestId(request);
  try {
    const body = ((await readJsonOrNull(request, 64 * 1024)) ?? {}) as {
      shopId?: string; orderId?: string; orderIds?: string[];
      status?: OrderStatus; edit?: OrderEdit;
    };
    if (!body.shopId) {
      return NextResponse.json({ error: 'shopId is required.' }, { status: 400 });
    }
    if (body.orderIds?.length && body.status) {
      if (!STATUSES.includes(body.status)) {
        return NextResponse.json({ error: 'Valid status is required.' }, { status: 400 });
      }
      return NextResponse.json(
        await bulkUpdateOrderStatus(body.shopId, body.orderIds, body.status));
    }
    if (!body.orderId) {
      return NextResponse.json({ error: 'orderId is required.' }, { status: 400 });
    }
    if (body.edit) {
      return NextResponse.json(
        { order: await editOrder(body.shopId, body.orderId, body.edit) });
    }
    if (!body.status || !STATUSES.includes(body.status)) {
      return NextResponse.json({ error: 'A valid status is required.' }, { status: 400 });
    }
    return NextResponse.json(
      { order: await updateOrderStatus(body.shopId, body.orderId, body.status) });
  } catch (err) { return fail(err, requestId); }
}
