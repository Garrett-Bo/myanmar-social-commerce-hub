import { NextResponse } from 'next/server';
import { readJsonOrNull } from '@/lib/http/request';
import { AuthError } from '@/lib/auth/require';
import {
  deleteDeliveryFee, listDeliveryFees, upsertDeliveryFee, seedDeliveryFees,
} from '@/lib/data/delivery';
import type { DeliveryFee } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function fail(err: unknown) {
  if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.status });
  console.error('[api/delivery-fees]', err);
  return NextResponse.json({ error: err instanceof Error ? err.message : 'Something went wrong.' }, { status: 500 });
}

export async function GET(request: Request) {
  try {
    const shopId = new URL(request.url).searchParams.get('shopId') ?? '';
    return NextResponse.json(await listDeliveryFees(shopId)); // { fees, demo }
  } catch (err) { return fail(err); }
}

export async function POST(request: Request) {
  try {
    const body = ((await readJsonOrNull(request, 64 * 1024)) ?? {}) as {
      action?: string; shopId?: string; fee?: DeliveryFee;
    };
    if (body.action === 'seed' && body.shopId) {
      await seedDeliveryFees(body.shopId);
      return NextResponse.json(await listDeliveryFees(body.shopId));
    }
    if (body.fee?.shopId && body.fee?.township) {
      return NextResponse.json({ fee: await upsertDeliveryFee(body.fee) });
    }
    return NextResponse.json({ error: 'A fee with shopId and township is required.' }, { status: 400 });
  } catch (err) { return fail(err); }
}

/** DELETE { shopId, feeId } — remove a township fee row (26, owner only). */
export async function DELETE(request: Request) {
  try {
    const body = ((await readJsonOrNull(request, 16 * 1024)) ?? {}) as {
      shopId?: string; feeId?: string;
    };
    if (!body.shopId || !body.feeId) {
      return NextResponse.json({ error: 'shopId and feeId are required.' }, { status: 400 });
    }
    await deleteDeliveryFee(body.shopId, body.feeId);
    return NextResponse.json({ ok: true });
  } catch (err) { return fail(err); }
}
