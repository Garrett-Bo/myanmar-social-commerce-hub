import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/auth/require';
import { savePaymentSlip, setSlipStatus } from '@/lib/data/slips';
import type { PaymentSlip } from '@/types';
import { checkRateLimits } from '@/lib/auth/rate-limit';
import { readJsonOrNull } from '@/lib/http/request';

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
  } catch (err) { return fail(err); }
}

export async function PATCH(request: Request) {
  try {
    const body = ((await readJsonOrNull(request, 16 * 1024)) ?? {}) as {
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
