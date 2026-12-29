import { Product } from '@/types';
import { createClient } from '@/lib/supabase/client';
const isSupabaseConfigured = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
);
import { db } from '@/lib/db';

/**
 * Phase 3 data layer: products.
 * Real mode (Supabase env set): queries scoped by shop_id; RLS (migration 003)
 * also enforces membership. Demo mode: existing mock/db store, unchanged.
 */

export type ProductRow = {
  id: string; shop_id: string; sku: string;
  name_mm: string; name_en: string; category: string;
  price_mmk: number | string; stock_quantity: number;
  image_url: string | null; is_available: boolean;
  variants: unknown; created_at?: string; updated_at?: string;
};

export function rowToProduct(r: ProductRow): Product {
  return {
    id: r.id, shopId: r.shop_id, sku: r.sku,
    nameMm: r.name_mm, nameEn: r.name_en, category: r.category,
    priceMmk: Number(r.price_mmk), stockQuantity: r.stock_quantity,
    imageUrl: r.image_url ?? undefined, isAvailable: r.is_available,
    variants: Array.isArray(r.variants) ? (r.variants as string[]) : [],
    createdAt: r.created_at, updatedAt: r.updated_at,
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

export async function listProducts(shopId: string): Promise<Product[]> {
  if (!isSupabaseConfigured) return db.getProducts(shopId); // demo fallback
  if (!shopId) return [];
  const supabase = createClient();
  const { data, error } = await supabase
    .from('products').select('*').eq('shop_id', shopId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(`Failed to load products: ${error.message}`);
  return (data as ProductRow[]).map(rowToProduct);
}

export async function createProduct(input: Omit<Product, 'id'>): Promise<Product> {
  if (!isSupabaseConfigured) {
    return db.addProduct({ ...input, id: `prod-${Date.now()}` }); // demo fallback
  }
  const supabase = createClient();
  const { data, error } = await supabase
    .from('products').insert(productToRow(input)).select('*').single();
  if (error) throw new Error(`Failed to create product: ${error.message}`);
  return rowToProduct(data as ProductRow);
}

export async function updateProduct(
  shopId: string, productId: string, updates: Partial<Product>
): Promise<Product> {
  if (!isSupabaseConfigured) {
    // Demo store only supports stock deltas; apply locally in caller for other fields.
    const all = await db.getProducts(shopId);
    const found = all.find((p) => p.id === productId);
    if (!found) throw new Error('Product not found');
    return { ...found, ...updates };
  }
  const supabase = createClient();
  const { data, error } = await supabase
    .from('products').update(productToRow({ ...updates, shopId }))
    .eq('id', productId).eq('shop_id', shopId).select('*').single();
  if (error) throw new Error(`Failed to update product: ${error.message}`);
  return rowToProduct(data as ProductRow);
}

export async function adjustProductStock(
  shopId: string, productId: string, delta: number
): Promise<Product> {
  if (!isSupabaseConfigured) {
    const updated = await db.updateProductStock(shopId, productId, delta);
    if (!updated) throw new Error('Product not found');
    return updated;
  }
  // Read-modify-write; atomic decrement on order confirm is migration 004 RPC.
  const supabase = createClient();
  const { data: current, error: readError } = await supabase
    .from('products').select('stock_quantity')
    .eq('id', productId).eq('shop_id', shopId).single();
  if (readError) throw new Error(`Failed to load product: ${readError.message}`);
  const next = Math.max(0, (current.stock_quantity as number) + delta);
  return updateProduct(shopId, productId, { stockQuantity: next, isAvailable: next > 0 });
}

export async function deleteProduct(shopId: string, productId: string): Promise<void> {
  if (!isSupabaseConfigured) return; // demo store has no delete; caller removes locally
  const supabase = createClient();
  const { error } = await supabase
    .from('products').delete().eq('id', productId).eq('shop_id', shopId);
  if (error) throw new Error(`Failed to delete product: ${error.message}`);
}
