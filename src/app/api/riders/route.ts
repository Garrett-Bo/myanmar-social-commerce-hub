import { NextResponse } from 'next/server';
import { readJsonOrNull } from '@/lib/http/request';
import { AuthError } from '@/lib/auth/require';
import { createRider, deactivateRider, listRiders } from '@/lib/data/delivery';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function fail(err: unknown) {
  if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.status });
  console.error('[api/riders]', err);
  return NextResponse.json({ error: err instanceof Error ? err.message : 'Something went wrong.' }, { status: 500 });
}

/** Riders (26). List: any member. Add/remove: owner (delivery settings). */
export async function GET(request: Request) {
  try {
    const shopId = new URL(request.url).searchParams.get('shopId') ?? '';
    return NextResponse.json(await listRiders(shopId));
  } catch (err) { return fail(err); }
}

export async function POST(request: Request) {
  try {
    const body = ((await readJsonOrNull(request, 16 * 1024)) ?? {}) as {
      shopId?: string; name?: string; phone?: string;
    };
    if (!body.shopId || !body.name?.trim()) {
      return NextResponse.json({ error: 'shopId and rider name are required.' }, { status: 400 });
    }
    return NextResponse.json(
      { rider: await createRider(body.shopId, body.name, body.phone) }, { status: 201 });
  } catch (err) { return fail(err); }
}

export async function DELETE(request: Request) {
  try {
    const body = ((await readJsonOrNull(request, 16 * 1024)) ?? {}) as {
      shopId?: string; riderId?: string;
    };
    if (!body.shopId || !body.riderId) {
      return NextResponse.json({ error: 'shopId and riderId are required.' }, { status: 400 });
    }
    await deactivateRider(body.shopId, body.riderId);
    return NextResponse.json({ ok: true });
  } catch (err) { return fail(err); }
}
