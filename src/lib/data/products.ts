import 'server-only';

import type { Product } from '@/types';
import { isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import { requireShopMember, requireShopOwner } from '@/lib/auth/require';
import { demoDb as db } from '@/lib/demo/demo-db';
import type { PageParams } from '@/lib/enhancements';

/**
 * Data layer: products (server-only).
 * Real mode (DATABASE_URL set): every call first checks shop membership
 * (requireShopMember) and every query filters by shop_id — there is no RLS
 * safety net anymore. Demo mode (no DATABASE_URL): mock/db store, labelled
 * demo in the UI. Client pages must go through an API route / server
 * component; do not import this from a client component.
 */

export type ProductRow = {
  id: string; shop_id: string; sku: string;
  name_mm: string; name_en: string; category: string;
  price_mmk: number | string; stock_quantity: number;
  image_url: string | null; is_available: boolean;
  variants: unknown; created_at?: string | Date; updated_at?: string | Date;
  archived_at?: string | Date | null; low_stock_threshold?: number | null;
  description?: string | null;
};

function iso(value: string | Date | undefined): string | undefined {
  if (!value) return undefined;
  return value instanceof Date ? value.toISOString() : String(value);
}

export function rowToProduct(r: ProductRow): Product {
  return {
    id: r.id, shopId: r.shop_id, sku: r.sku,
    nameMm: r.name_mm, nameEn: r.name_en, category: r.category,
    priceMmk: Number(r.price_mmk), stockQuantity: r.stock_quantity,
    imageUrl: r.image_url ?? undefined, isAvailable: r.is_available,
    variants: Array.isArray(r.variants) ? (r.variants as string[]) : [],
    archivedAt: iso(r.archived_at ?? undefined),
    lowStockThreshold: r.low_stock_threshold ?? 5,
    description: r.description ?? undefined,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

export function productToRow(p: Partial<Product> & { shopId: string }) {
  return {
    shop_id: p.shopId,
    ...(p.sku !== undefined && { sku: p.sku }),
    ...(p.nameMm !== undefined && { name_mm: p.nameMm }),
    ...(p.nameEn !== undefined && { name_en: p.nameEn }),
    ...(p.category !== undefined && { category: p.category }),
    ...(p.priceMmk !== undefined && { price_mmk: p.priceMmk }),
    ...(p.stockQuantity !== undefined && { stock_quantity: p.stockQuantity }),
    ...(p.imageUrl !== undefined && { image_url: p.imageUrl }),
    ...(p.isAvailable !== undefined && { is_available: p.isAvailable }),
    ...(p.variants !== undefined && { variants: p.variants }),
  };
}

const COLUMNS =
  'id, shop_id, sku, name_mm, name_en, category, price_mmk, stock_quantity, image_url, is_available, variants, archived_at, low_stock_threshold, description, created_at, updated_at';

export interface ListProductsOptions {
  page?: PageParams; search?: string; category?: string;
  includeArchived?: boolean; archivedOnly?: boolean; lowStockOnly?: boolean;
}

export async function listProductsPage(
  shopId: string, opts: ListProductsOptions = {},
): Promise<{ products: Product[]; total: number; lowStockCount: number }> {
  if (!isDbConfigured()) {
    let all = await db.getProducts(shopId); // demo fallback
    if (opts.search) {
      const q = opts.search.toLowerCase();
      all = all.filter((p) => [p.nameMm, p.nameEn, p.sku, p.category]
        .join(' ').toLowerCase().includes(q));
    }
    if (opts.lowStockOnly) {
      all = all.filter((p) => p.stockQuantity <= (p.lowStockThreshold ?? 5));
    }
    const page = opts.page ?? { limit: 50, offset: 0 };
    return {
      products: all.slice(page.offset, page.offset + page.limit),
      total: all.length,
      lowStockCount: all.filter((p) => p.stockQuantity <= (p.lowStockThreshold ?? 5)).length,
    };
  }
  if (!shopId) return { products: [], total: 0, lowStockCount: 0 };
  await requireShopMember(shopId);
  const where: string[] = ['shop_id = $1']; const params: unknown[] = [shopId];
  if (opts.archivedOnly) where.push('archived_at IS NOT NULL');
  else if (!opts.includeArchived) where.push('archived_at IS NULL');
  if (opts.category) { params.push(opts.category); where.push(`category = $${params.length}`); }
  if (opts.lowStockOnly) where.push('stock_quantity <= low_stock_threshold');
  if (opts.search) {
    params.push(`%${opts.search}%`); const ph = `$${params.length}`;
    where.push(`(name_mm ILIKE ${ph} OR name_en ILIKE ${ph} OR sku ILIKE ${ph} OR category ILIKE ${ph})`);
  }
  const page = opts.page ?? { limit: 50, offset: 0 };
  const [countRow, lowRow, rows] = await Promise.all([
    queryOne<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM products WHERE ${where.join(' AND ')}`, params),
    queryOne<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM products
        WHERE shop_id = $1 AND archived_at IS NULL
          AND stock_quantity <= low_stock_threshold`, [shopId]),
    query<ProductRow>(
      `SELECT ${COLUMNS} FROM products WHERE ${where.join(' AND ')}
        ORDER BY created_at DESC, id DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, page.limit, page.offset]),
  ]);
  return {
    products: rows.map(rowToProduct),
    total: countRow?.total ?? 0, lowStockCount: lowRow?.total ?? 0,
  };
}

export async function listProducts(shopId: string): Promise<Product[]> {
  return (await listProductsPage(shopId, { page: { limit: 200, offset: 0 } })).products;
}

export async function createProduct(input: Omit<Product, 'id'>): Promise<Product> {
  if (!isDbConfigured()) {
    return db.addProduct({ ...input, id: `prod-${Date.now()}` }); // demo fallback
  }
  await requireShopMember(input.shopId);
  const row = await queryOne<ProductRow>(
    `INSERT INTO products
       (shop_id, sku, name_mm, name_en, category, price_mmk, stock_quantity, image_url, is_available, variants, low_stock_threshold, description)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12)
     RETURNING ${COLUMNS}`,
    [
      input.shopId, input.sku, input.nameMm, input.nameEn,
      input.category ?? 'General', input.priceMmk, input.stockQuantity ?? 0,
      input.imageUrl ?? null, input.isAvailable ?? true,
      JSON.stringify(input.variants ?? []),
      Math.max(0, Math.floor(input.lowStockThreshold ?? 5)),
      input.description ?? null,
    ],
  );
  if (!row) throw new Error('Failed to create product: no row returned');
  return rowToProduct(row);
}

// Columns a caller may patch, mapped to their SQL names. Anything else in
// `updates` (id, shopId, timestamps) is ignored, never interpolated.
const PATCHABLE: Record<string, string> = {
  sku: 'sku', nameMm: 'name_mm', nameEn: 'name_en', category: 'category',
  priceMmk: 'price_mmk', stockQuantity: 'stock_quantity',
  imageUrl: 'image_url', isAvailable: 'is_available', variants: 'variants',
  lowStockThreshold: 'low_stock_threshold', description: 'description',
};

export async function updateProduct(
  shopId: string, productId: string, updates: Partial<Product>
): Promise<Product> {
  if (!isDbConfigured()) {
    // Demo store only supports stock deltas; apply locally in caller for other fields.
    const all = await db.getProducts(shopId);
    const found = all.find((p) => p.id === productId);
    if (!found) throw new Error('Product not found');
    return { ...found, ...updates };
  }
  await requireShopMember(shopId);
  const sets: string[] = [];
  const archived = (updates as Record<string, unknown>).archived;
  if (typeof archived === 'boolean') {
    sets.push(archived ? 'archived_at = now()' : 'archived_at = NULL');
    if (archived) sets.push('is_available = false');
  }
  const params: unknown[] = [productId, shopId];
  for (const [key, column] of Object.entries(PATCHABLE)) {
    const value = (updates as Record<string, unknown>)[key];
    if (value === undefined) continue;
    params.push(key === 'variants' ? JSON.stringify(value) : value);
    sets.push(`${column} = $${params.length}${key === 'variants' ? '::jsonb' : ''}`);
  }
  if (sets.length === 0) {
    const current = await queryOne<ProductRow>(
      `SELECT ${COLUMNS} FROM products WHERE id = $1 AND shop_id = $2`,
      [productId, shopId],
    );
    if (!current) throw new Error('Product not found');
    return rowToProduct(current);
  }
  const row = await queryOne<ProductRow>(
    `UPDATE products SET ${sets.join(', ')}
      WHERE id = $1 AND shop_id = $2
      RETURNING ${COLUMNS}`,
    params,
  );
  if (!row) throw new Error('Product not found');
  return rowToProduct(row);
}

export async function adjustProductStock(
  shopId: string, productId: string, delta: number
): Promise<Product> {
  if (!isDbConfigured()) {
    const updated = await db.updateProductStock(shopId, productId, delta);
    if (!updated) throw new Error('Product not found');
    return updated;
  }
  await requireShopMember(shopId);
  // Atomic relative update (clamped at 0); order-confirm decrement is the
  // confirm_order() function, which also refuses to go negative.
  const row = await queryOne<ProductRow>(
    `UPDATE products
        SET stock_quantity = GREATEST(0, stock_quantity + $3),
            is_available = GREATEST(0, stock_quantity + $3) > 0
      WHERE id = $1 AND shop_id = $2
      RETURNING ${COLUMNS}`,
    [productId, shopId, Math.trunc(delta)],
  );
  if (!row) throw new Error('Product not found');
  return rowToProduct(row);
}

export async function deleteProduct(shopId: string, productId: string): Promise<void> {
  if (!isDbConfigured()) return; // demo store has no delete; caller removes locally
  await requireShopOwner(shopId);
  await query('DELETE FROM products WHERE id = $1 AND shop_id = $2', [productId, shopId]);
}
