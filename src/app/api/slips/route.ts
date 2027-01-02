import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/auth/require';
import { listOrderSlips, requestNewSlip, savePaymentSlip, setSlipStatus } from '@/lib/data/slips';
import type { PaymentSlip } from '@/types';
import { checkRateLimits } from '@/lib/auth/rate-limit';
import { readJsonOrNull } from '@/lib/http/request';
import { captureError, newRequestId } from '@/lib/observability';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Slip metadata only — never the screenshot image (by design).
 *  GET ?shopId=&orderId=  slips + events + partial/overpayment balance (24)
 *  PATCH { slipId, status, shopId, rejectReason }  confirm/reject (owner)
 *  PATCH { action:'requestNew', shopId, orderId?, conversationId?, slipId?,
 *          reason? }  record a new-slip request, returns customer message */
function fail(err: unknown, requestId: string) {
  if (err instanceof AuthError) {
    return NextResponse.json({ error: err.message, requestId }, { status: err.status });
  }
  captureError(err, { requestId, route: '/api/slips' });
  return NextResponse.json(
    { error: err instanceof Error ? err.message : 'Something went wrong.', requestId },
    { status: 500 });
}

export async function GET(request: Request) {
  const requestId = newRequestId(request);
  try {
    const params = new URL(request.url).searchParams;
    const shopId = params.get('shopId') ?? '';
    const orderId = params.get('orderId') ?? '';
    if (!shopId || !orderId) {
      return NextResponse.json({ error: 'shopId and orderId are required.' }, { status: 400 });
    }
    return NextResponse.json(await listOrderSlips(shopId, orderId));
  } catch (err) { return fail(err, requestId); }
}

export async function POST(request: Request) {
  const requestId = newRequestId(request);
  try {
    const body = ((await readJsonOrNull(request, 64 * 1024)) ?? {}) as {
      slip?: Omit<PaymentSlip, 'id' | 'createdAt'>;
      extracted?: Record<string, unknown>;
    };
    if (!body.slip?.shopId) {
      return NextResponse.json({ error: 'A slip with shopId is required.' }, { status: 400 });
    }
    const rate = checkRateLimits([
      { key: `slip-save:shop:${body.slip.shopId}`, limit: 120, windowMs: 60 * 60 * 1000 },
    ]);
    if (!rate.ok) {
      return NextResponse.json({ error: 'Too many slip submissions. Try again later.' },
        { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } });
    }
    return NextResponse.json(
      { slip: await savePaymentSlip(body.slip, body.extracted) },
      { status: 201 },
    );
  } catch (err) { return fail(err, requestId); }
}

export async function PATCH(request: Request) {
  const requestId = newRequestId(request);
  try {
    const body = ((await readJsonOrNull(request, 16 * 1024)) ?? {}) as {
      action?: string;
      slipId?: string; status?: PaymentSlip['status']; shopId?: string;
      rejectReason?: string; orderId?: string; conversationId?: string;
      reason?: string;
    };
    if (body.action === 'requestNew') {
      if (!body.shopId) {
        return NextResponse.json({ error: 'shopId is required.' }, { status: 400 });
      }
      return NextResponse.json(await requestNewSlip({
        shopId: body.shopId, orderId: body.orderId,
        conversationId: body.conversationId, slipId: body.slipId,
        reason: body.reason,
      }));
    }
    if (!body.slipId || !body.status
      || !['pending', 'confirmed', 'rejected'].includes(body.status)) {
      return NextResponse.json({ error: 'slipId and a valid status are required.' }, { status: 400 });
    }
    await setSlipStatus(body.slipId, body.status, body.shopId, body.rejectReason);
    return NextResponse.json({ ok: true });
  } catch (err) { return fail(err, requestId); }
}
