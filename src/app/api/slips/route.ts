import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/auth/require';
import { savePaymentSlip, setSlipStatus } from '@/lib/data/slips';
import type { PaymentSlip } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Slip metadata only — never the screenshot image (by design). */
function fail(err: unknown) {
  if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.status });
  console.error('[api/slips]', err);
  return NextResponse.json({ error: err instanceof Error ? err.message : 'Something went wrong.' }, { status: 500 });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      slip?: Omit<PaymentSlip, 'id' | 'createdAt'>;
      extracted?: Record<string, unknown>;
    };
    if (!body.slip?.shopId) {
      return NextResponse.json({ error: 'A slip with shopId is required.' }, { status: 400 });
    }
    return NextResponse.json(
      { slip: await savePaymentSlip(body.slip, body.extracted) },
      { status: 201 },
    );
  } catch (err) { return fail(err); }
}

export async function PATCH(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      slipId?: string; status?: PaymentSlip['status']; shopId?: string;
    };
    if (!body.slipId || !body.status
      || !['pending', 'confirmed', 'rejected'].includes(body.status)) {
      return NextResponse.json({ error: 'slipId and a valid status are required.' }, { status: 400 });
    }
    await setSlipStatus(body.slipId, body.status, body.shopId);
    return NextResponse.json({ ok: true });
  } catch (err) { return fail(err); }
}
