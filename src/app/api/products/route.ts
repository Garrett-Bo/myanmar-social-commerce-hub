import { NextResponse } from 'next/server';
import { readJsonOrNull } from '@/lib/http/request';
import { AuthError } from '@/lib/auth/require';
import {
  listProductsPage, createProduct, adjustProductStock, deleteProduct,
  updateProduct,
} from '@/lib/data/products';
import { pageMeta, parsePageParams } from '@/lib/enhancements';
import { captureError, newRequestId } from '@/lib/observability';
import type { Product } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function fail(err: unknown, requestId: string) {
  if (err instanceof AuthError) {
    return NextResponse.json({ error: err.message, requestId }, { status: err.status });
  }
  captureError(err, { requestId, route: '/api/products' });
  return NextResponse.json(
    { error: err instanceof Error ? err.message : 'Something went wrong.', requestId },
    { status: 500 });
}

/** GET ?shopId=&limit=&offset=&search=&category=&archived=1|only&lowStock=1
 *  Catalog maintain (25) + pagination (31). Image is a URL field; there is
 *  no upload storage wired, so no fake upload endpoint is offered. */
export async function GET(request: Request) {
  const requestId = newRequestId(request);
  try {
    const params = new URL(request.url).searchParams;
    const shopId = params.get('shopId') ?? '';
    const page = parsePageParams(params);
    const archived = params.get('archived');
    const { products, total, lowStockCount } = await listProductsPage(shopId, {
      page,
      search: params.get('search') ?? undefined,
      category: params.get('category') ?? undefined,
      includeArchived: archived === '1',
      archivedOnly: archived === 'only',
      lowStockOnly: params.get('lowStock') === '1',
    });
    return NextResponse.json(
      { products, lowStockCount, ...pageMeta(total, page) },
      { headers: { 'x-request-id': requestId } });
  } catch (err) { return fail(err, requestId); }
}

export async function POST(request: Request) {
  const requestId = newRequestId(request);
  try {
    const body = ((await readJsonOrNull(request, 64 * 1024)) ?? {}) as { product?: Omit<Product, 'id'> };
    if (!body.product?.shopId || !body.product?.nameMm) {
      return NextResponse.json({ error: 'A shop and product name are required.' }, { status: 400 });
    }
    if (body.product.imageUrl && !/^https?:\/\//i.test(body.product.imageUrl)) {
      return NextResponse.json({ error: 'Image URL must start with http:// or https://.' }, { status: 400 });
    }
    return NextResponse.json({ product: await createProduct(body.product) }, { status: 201 });
  } catch (err) { return fail(err, requestId); }
}

/** PATCH { shopId, productId, delta }                 stock adjust
 *  PATCH { shopId, productId, updates: {...} }        edit fields/variants/
 *                                                     archive (archived: bool) */
export async function PATCH(request: Request) {
  const requestId = newRequestId(request);
  try {
    const body = ((await readJsonOrNull(request, 64 * 1024)) ?? {}) as {
      shopId?: string; productId?: string; delta?: number;
      updates?: Partial<Product> & { archived?: boolean };
    };
    if (!body.shopId || !body.productId) {
      return NextResponse.json({ error: 'shopId and productId are required.' }, { status: 400 });
    }
    if (body.updates) {
      if (body.updates.imageUrl && !/^https?:\/\//i.test(body.updates.imageUrl)) {
        return NextResponse.json({ error: 'Image URL must start with http:// or https://.' }, { status: 400 });
      }
      const updates = { ...body.updates };
      if (Array.isArray(updates.variants)) {
        updates.variants = updates.variants.map(String).map((v) => v.trim()).filter(Boolean).slice(0, 50);
      }
      return NextResponse.json(
        { product: await updateProduct(body.shopId, body.productId, updates) });
    }
    if (typeof body.delta !== 'number') {
      return NextResponse.json({ error: 'delta or updates is required.' }, { status: 400 });
    }
    return NextResponse.json(
      { product: await adjustProductStock(body.shopId, body.productId, body.delta) });
  } catch (err) { return fail(err, requestId); }
}

export async function DELETE(request: Request) {
  const requestId = newRequestId(request);
  try {
    const body = ((await readJsonOrNull(request, 64 * 1024)) ?? {}) as { shopId?: string; productId?: string };
    if (!body.shopId || !body.productId) {
      return NextResponse.json({ error: 'shopId and productId are required.' }, { status: 400 });
    }
    await deleteProduct(body.shopId, body.productId);
    return NextResponse.json({ ok: true });
  } catch (err) { return fail(err, requestId); }
}
