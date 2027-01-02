import { NextResponse } from 'next/server';
import { readJsonOrNull } from '@/lib/http/request';
import { AuthError } from '@/lib/auth/require';
import {
  listProducts, createProduct, adjustProductStock, deleteProduct,
} from '@/lib/data/products';
import type { Product } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Thin route over the server-only data layer (membership checked there in
 *  real mode; demo mode returns labelled mock data). */
function fail(err: unknown) {
  if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.status });
  console.error('[api/products]', err);
  return NextResponse.json({ error: err instanceof Error ? err.message : 'Something went wrong.' }, { status: 500 });
}

export async function GET(request: Request) {
  try {
    const shopId = new URL(request.url).searchParams.get('shopId') ?? '';
    return NextResponse.json({ products: await listProducts(shopId) });
  } catch (err) { return fail(err); }
}

export async function POST(request: Request) {
  try {
    const body = ((await readJsonOrNull(request, 64 * 1024)) ?? {}) as { product?: Omit<Product, 'id'> };
    if (!body.product?.shopId || !body.product?.nameMm) {
      return NextResponse.json({ error: 'A shop and product name are required.' }, { status: 400 });
    }
    return NextResponse.json({ product: await createProduct(body.product) }, { status: 201 });
  } catch (err) { return fail(err); }
}

export async function PATCH(request: Request) {
  try {
    const body = ((await readJsonOrNull(request, 64 * 1024)) ?? {}) as {
      shopId?: string; productId?: string; delta?: number;
    };
    if (!body.shopId || !body.productId || typeof body.delta !== 'number') {
      return NextResponse.json({ error: 'shopId, productId and delta are required.' }, { status: 400 });
    }
    return NextResponse.json({ product: await adjustProductStock(body.shopId, body.productId, body.delta) });
  } catch (err) { return fail(err); }
}

export async function DELETE(request: Request) {
  try {
    const body = ((await readJsonOrNull(request, 64 * 1024)) ?? {}) as { shopId?: string; productId?: string };
    if (!body.shopId || !body.productId) {
      return NextResponse.json({ error: 'shopId and productId are required.' }, { status: 400 });
    }
    await deleteProduct(body.shopId, body.productId);
    return NextResponse.json({ ok: true });
  } catch (err) { return fail(err); }
}
