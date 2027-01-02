'use client';

import React, { useState, useEffect } from 'react';
import { useAuth } from '@/context/auth-context';
import { apiJson, apiPatch, apiPost } from '@/lib/client-api';
import { Product } from '@/types';
import { exportProductsToCsv, parseGoogleSheetCsv } from '@/lib/google-sheets';
// CSV import/export always works. Sheets API sync is env-gated server-side
// (topic 40): the button below reports the honest disabled reason until
// the deployment is configured with Google credentials.
import { toBurmeseNumerals } from '@/lib/burmese-converter';
import {
  Package,
  Plus,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  Download,
  Upload,
} from 'lucide-react';


export default function CatalogPage() {
  const { currentShop, isDemo } = useAuth();
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [isImporting, setIsImporting] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [search, setSearch] = useState('');
  const [view, setView] = useState<'active' | 'low' | 'archived'>('active');
  const [hasMore, setHasMore] = useState(false);
  const [lowStockCount, setLowStockCount] = useState(0);
  const [editing, setEditing] = useState<Product | null>(null);
  const [editForm, setEditForm] = useState({
    nameMm: '', nameEn: '', sku: '', category: '', priceMmk: '',
    stockQuantity: '', imageUrl: '', variants: '', lowStockThreshold: '5',
    description: '',
  });
  const [newVariants, setNewVariants] = useState('');

  // Form State
  const [newSku, setNewSku] = useState('');
  const [newNameMm, setNewNameMm] = useState('');
  const [newNameEn, setNewNameEn] = useState('');
  const [newCategory, setNewCategory] = useState('Cosmetics');
  const [newPrice, setNewPrice] = useState('25000');
  const [newStock, setNewStock] = useState('10');
  const [newImageUrl, setNewImageUrl] = useState('https://images.unsplash.com/photo-1522335789203-aabd1fc54bc9?w=400&h=400&fit=crop');

  useEffect(() => {
    async function loadProducts() {
      setIsLoading(true); setLoadError(null);
      try {
        const data = await apiJson<{ products: Product[]; hasMore?: boolean; lowStockCount?: number }>(
          `/api/products?shopId=${encodeURIComponent(currentShop.id)}&limit=50`);
        setProducts(data.products);
        setHasMore(Boolean(data.hasMore));
        setLowStockCount(data.lowStockCount ?? 0);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Failed to load products');
      } finally { setIsLoading(false); }
    }
    loadProducts();
  }, [currentShop.id]);

  // Real CSV import: parse the chosen file and create each product via the
  // products API. No Google Sheet is connected and nothing syncs live.
  const handleImportCsv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setIsImporting(true);
    setImportMessage(null);
    try {
      const rows = parseGoogleSheetCsv(await file.text()).filter((r) => r.nameMm?.trim());
      if (rows.length === 0) {
        setImportMessage('No product rows found. Use the Export CSV format: SKU, Name (Burmese), Name (English), Category, Price (MMK), Stock Quantity, Image URL.');
        return;
      }
      let imported = 0;
      const created: Product[] = [];
      for (const row of rows) {
        try {
          const { product } = await apiPost<{ product: Product }>('/api/products', {
            product: {
              shopId: currentShop.id,
              sku: row.sku || `SKU-${Math.floor(Math.random() * 8999 + 1000)}`,
              nameMm: row.nameMm,
              nameEn: row.nameEn || row.nameMm,
              category: row.category || 'General',
              priceMmk: row.priceMmk || 0,
              stockQuantity: row.stockQuantity || 0,
              imageUrl: row.imageUrl || '',
              isAvailable: (row.stockQuantity || 0) > 0,
            },
          });
          created.push(product);
          imported += 1;
        } catch {
          // Counted below; one bad row must not lose the rest.
        }
      }
      if (created.length > 0) setProducts((prev) => [...created, ...prev]);
      const failed = rows.length - imported;
      setImportMessage(
        failed === 0
          ? `Imported ${imported} product${imported === 1 ? '' : 's'} from CSV.`
          : `Imported ${imported} of ${rows.length} products from CSV; ${failed} row${failed === 1 ? '' : 's'} failed. Check the failed rows and try again.`
      );
    } catch (err) {
      setImportMessage(err instanceof Error ? err.message : 'Could not read that CSV file.');
    } finally {
      setIsImporting(false);
    }
  };

  const handleAddProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNameMm.trim()) return;

    const input: Omit<Product, 'id'> = {
      shopId: currentShop.id,
      sku: newSku || `SKU-${Math.floor(Math.random() * 8999 + 1000)}`,
      nameMm: newNameMm,
      nameEn: newNameEn || newNameMm,
      category: newCategory,
      priceMmk: parseInt(newPrice, 10) || 0,
      stockQuantity: parseInt(newStock, 10) || 0,
      imageUrl: newImageUrl,
      isAvailable: parseInt(newStock, 10) > 0,
      variants: newVariants.split(',').map((v) => v.trim()).filter(Boolean),
    };

    try {
      const { product: prod } = await apiPost<{ product: Product }>('/api/products', { product: input });
      setProducts([prod, ...products]);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to create product');
      return;
    }
    setShowAddModal(false);
    // Reset form
    setNewNameMm('');
    setNewNameEn('');
  };

  const handleQuickStockUpdate = async (id: string, delta: number) => {
    try { await apiPatch('/api/products', { shopId: currentShop.id, productId: id, delta }); } catch (err) { setLoadError(err instanceof Error ? err.message : 'Failed to update stock'); return; }
    setProducts((prev) =>
      prev.map((p) => {
        if (p.id === id) {
          const updatedStock = Math.max(0, p.stockQuantity + delta);
          return {
            ...p,
            stockQuantity: updatedStock,
            isAvailable: updatedStock > 0,
          };
        }
        return p;
      })
    );
  };

  async function reload(nextView = view, nextSearch = search, append = false) {
    const params = new URLSearchParams({
      shopId: currentShop.id, limit: '50',
      offset: append ? String(products.length) : '0' });
    if (nextSearch.trim()) params.set('search', nextSearch.trim());
    if (nextView === 'low') params.set('lowStock', '1');
    if (nextView === 'archived') params.set('archived', 'only');
    try {
      const data = await apiJson<{ products: Product[]; hasMore?: boolean; lowStockCount?: number }>(
        `/api/products?${params}`);
      setProducts((prev) => append
        ? [...prev, ...data.products.filter((x) => !prev.some((p) => p.id === x.id))]
        : data.products);
      setHasMore(Boolean(data.hasMore));
      setLowStockCount(data.lowStockCount ?? 0);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load products');
    }
  }

  function openEdit(prod: Product) {
    setEditing(prod);
    setEditForm({
      nameMm: prod.nameMm, nameEn: prod.nameEn, sku: prod.sku,
      category: prod.category, priceMmk: String(prod.priceMmk),
      stockQuantity: String(prod.stockQuantity), imageUrl: prod.imageUrl ?? '',
      variants: (prod.variants ?? []).join(', '),
      lowStockThreshold: String(prod.lowStockThreshold ?? 5),
      description: prod.description ?? '',
    });
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    try {
      const { product } = await apiPatch<{ product: Product }>('/api/products', {
        shopId: currentShop.id, productId: editing.id,
        updates: {
          nameMm: editForm.nameMm, nameEn: editForm.nameEn, sku: editForm.sku,
          category: editForm.category,
          priceMmk: Number(editForm.priceMmk) || 0,
          stockQuantity: Number(editForm.stockQuantity) || 0,
          imageUrl: editForm.imageUrl,
          variants: editForm.variants.split(',').map((v) => v.trim()).filter(Boolean),
          lowStockThreshold: Number(editForm.lowStockThreshold) || 0,
          description: editForm.description,
        },
      });
      setProducts((prev) => prev.map((x) => (x.id === product.id ? product : x)));
      setEditing(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to save product');
    }
  }

  async function archiveProduct(prod: Product, archived: boolean) {
    try {
      const { product } = await apiPatch<{ product: Product }>('/api/products', {
        shopId: currentShop.id, productId: prod.id, updates: { archived } });
      setProducts((prev) => view === 'archived' && !archived
        ? prev.filter((x) => x.id !== prod.id)
        : prev.map((x) => (x.id === product.id ? product : x)));
      if (archived && view === 'active') {
        setProducts((prev) => prev.filter((x) => x.id !== prod.id));
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to archive product');
    }
  }

  async function deleteProduct(prod: Product) {
    if (!window.confirm(`Delete ${prod.nameMm} permanently? Archive instead if it has order history.`)) return;
    try {
      const res = await fetch('/api/products', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: currentShop.id, productId: prod.id }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Delete failed (owner only)');
      setProducts((prev) => prev.filter((x) => x.id !== prod.id));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to delete product');
    }
  }

  const handleExportCsv = () => {
    const csv = exportProductsToCsv(products);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `shwe_shop_catalog_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="flex-1 bg-slate-50 p-4 sm:p-6 lg:p-8 overflow-y-auto">
      <div className="max-w-7xl mx-auto space-y-6">
        {isDemo && <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">Demo mode — sample catalog. Set DATABASE_URL (docs/OWN_AUTH_SETUP.md) to use your real products.</p>}
        {isLoading && <p className="text-xs text-slate-500">Loading products…</p>}
        {loadError && <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">{loadError}</p>}
        {!isLoading && !loadError && products.length === 0 && <p className="text-xs text-slate-500">No products yet. Add your first product.</p>}
        {/* Header & Action Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-white p-6 rounded-2xl border border-slate-200 shadow-xs">
          <div>
            <h1 className="text-xl font-bold text-slate-900 flex items-center space-x-2">
              <Package className="w-6 h-6 text-amber-600" />
              <span className="burmese-heading">ကုန်ပစ္စည်းများနှင့် လက်ကျန်စာရင်း (Catalog & Stock)</span>
            </h1>
            <p className="text-xs text-slate-500 mt-1 burmese-text">
              AI Sales Agent မှ Facebook နှင့် TikTok ဖောက်သည်များထံ ပစ္စည်းဈေးနှုန်းနှင့် လက်ကျန်ကို တိုက်ရိုက် စစ်ဆေးဖြေကြားပေးပါသည်။
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleExportCsv}
              className="px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center space-x-1.5 transition-colors"
            >
              <Download className="w-3.5 h-3.5 text-slate-500" />
              <span>Export CSV</span>
            </button>

            <label
              className={`px-3.5 py-2 border border-slate-300 bg-white rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center space-x-1.5 ${isImporting ? 'opacity-60 pointer-events-none' : 'cursor-pointer'}`}
            >
              <Upload className="w-3.5 h-3.5 text-slate-500" />
              <span>{isImporting ? 'Importing CSV...' : 'Import CSV'}</span>
              <input type="file" accept=".csv,text/csv" className="hidden" onChange={handleImportCsv} disabled={isImporting} />
            </label>

            <button
              onClick={() => setShowAddModal(true)}
              className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold transition-all flex items-center space-x-1.5 shadow-sm shadow-amber-200/50"
            >
              <Plus className="w-4 h-4" />
              <span className="burmese-heading">+ ပစ္စည်းအသစ်ထည့်မည်</span>
            </button>
          </div>
        </div>

        {importMessage && (
          <p className="text-xs text-slate-700 bg-white border border-slate-200 rounded-xl px-3 py-2">{importMessage}</p>
        )}

        {/* Spreadsheet panel: CSV always; Sheets sync only when the
            deployment has Google credentials configured (topic 40). */}
        <div className="bg-white border border-slate-200 p-4 rounded-xl flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <p className="font-bold text-slate-900">Spreadsheet data: CSV, plus Sheets sync when configured</p>
              <p className="text-slate-600">
                Export a CSV, edit it in Sheets or Excel, then Import CSV to add those products
                here. One-way Google Sheets sync also exists, but only works after the
                deployment owner configures Google credentials and this shop's Sheet ID;
                until then the sync button says exactly that instead of pretending.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isDemo}
            onClick={async () => {
              try {
                const r = await apiPost<{ upserted: number }>(
                  '/api/catalog/sheets-sync', { shopId: currentShop.id });
                setImportMessage(`Sheets sync done: ${r.upserted} products updated.`);
              } catch (err) {
                setImportMessage(err instanceof Error ? err.message : 'Sheets sync failed.');
              }
            }}
            className="min-h-11 px-4 rounded-lg border border-slate-300 bg-white text-slate-800 font-semibold disabled:opacity-50 shrink-0"
          >
            Sync from Google Sheets
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col sm:flex-row gap-2">
          <input value={search} onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void reload(view, search)}
            placeholder="Search name, SKU, category…"
            className="min-h-11 flex-1 rounded-lg border border-slate-300 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500" />
          <button type="button" onClick={() => void reload(view, search)}
            className="min-h-11 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white">Search</button>
          <div className="flex gap-1 text-sm font-medium">
            {([['active', 'Active'], ['low', `Low stock (${lowStockCount})`],
               ['archived', 'Archived']] as const).map(([key, label]) => (
              <button key={key} type="button"
                onClick={() => { setView(key); void reload(key, search); }}
                className={`min-h-11 rounded-lg px-3 ${view === key
                  ? 'bg-amber-600 text-white font-semibold'
                  : 'border border-slate-300 text-slate-700'}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
        {lowStockCount > 0 && view === 'active' && (
          <p className="text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
            {lowStockCount} product{lowStockCount === 1 ? '' : 's'} at or below the low-stock threshold.
          </p>
        )}

        {/* Product Cards Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {products.map((prod) => (
            <div
              key={prod.id}
              className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs hover:shadow-md transition-shadow flex flex-col group"
            >
              <div className="relative h-44 bg-slate-100 overflow-hidden">
                <img
                  src={prod.imageUrl}
                  alt={prod.nameMm}
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                />
                <span className="absolute top-3 right-3 px-2.5 py-1 bg-slate-900/80 text-white text-[11px] font-mono font-medium rounded-full">
                  {prod.sku}
                </span>
                <span className="absolute bottom-3 left-3 px-2 py-0.5 bg-white text-slate-800 text-[10px] font-semibold rounded-md shadow-2xs">
                  {prod.category}
                </span>
              </div>

              <div className="p-4 flex-1 flex flex-col justify-between">
                <div>
                  <h3 className="font-bold text-slate-900 text-base leading-snug burmese-heading">
                    {prod.nameMm}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">{prod.nameEn}</p>

                  <div className="mt-3 flex items-baseline justify-between pt-2 border-t border-slate-100">
                    <div>
                      <span className="text-[11px] text-slate-400 block font-medium">Price (ဈေးနှုန်း):</span>
                      <p className="text-base font-extrabold text-amber-900 font-mono">
                        {prod.priceMmk.toLocaleString()} MMK
                      </p>
                      <p className="text-[11px] text-amber-700 burmese-text">
                        ({toBurmeseNumerals(prod.priceMmk.toLocaleString())} ကျပ်)
                      </p>
                    </div>

                    <div className="text-right">
                      <span className="text-[11px] text-slate-400 block font-medium">Stock (လက်ကျန်):</span>
                      {prod.stockQuantity > 0 ? (
                        <div className="mt-1">
                          <span className="badge-jade text-[11px] px-2 py-0.5 rounded-full font-bold inline-flex items-center">
                            <CheckCircle2 className="w-3 h-3 mr-1 text-emerald-600" />
                            {prod.stockQuantity} units
                          </span>
                          <span className="text-[10px] text-emerald-700 block burmese-text mt-0.5">
                            (လက်ကျန် {toBurmeseNumerals(prod.stockQuantity)} ခု)
                          </span>
                        </div>
                      ) : (
                        <div className="mt-1">
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-bold inline-flex items-center">
                            <AlertCircle className="w-3 h-3 mr-1 text-rose-500" />
                            Out of Stock
                          </span>
                          <span className="text-[10px] text-rose-600 block burmese-text mt-0.5">
                            (ပစ္စည်းပြတ်နေပါသည်)
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Quick Stock Modifier Buttons */}
                <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
                  <span className="text-slate-500 font-medium">Quick Stock:</span>
                  <div className="flex items-center space-x-1.5">
                    <button
                      onClick={() => handleQuickStockUpdate(prod.id, -1)}
                      className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold flex items-center justify-center transition-colors"
                    >
                      -1
                    </button>
                    <span className="px-2 font-mono font-bold text-slate-800">
                      {prod.stockQuantity}
                    </span>
                    <button
                      onClick={() => handleQuickStockUpdate(prod.id, 1)}
                      className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold flex items-center justify-center transition-colors"
                    >
                      +1
                    </button>
                    <button
                      onClick={() => handleQuickStockUpdate(prod.id, 10)}
                      className="px-2.5 h-7 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 font-bold flex items-center justify-center transition-colors text-[11px] border border-amber-200"
                    >
                      +10
                    </button>
                  </div>
                </div>
                {(prod.variants ?? []).length > 0 && (
                  <p className="mt-2 flex flex-wrap gap-1">
                    {(prod.variants ?? []).map((v) => (
                      <span key={v} className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">{v}</span>
                    ))}
                  </p>
                )}
                {prod.stockQuantity <= (prod.lowStockThreshold ?? 5) && !prod.archivedAt && (
                  <p className="mt-2 text-[11px] font-bold text-amber-800">
                    Low stock — at or below {prod.lowStockThreshold ?? 5}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap gap-1.5 border-t border-slate-100 pt-3">
                  <button type="button" onClick={() => openEdit(prod)}
                    className="min-h-11 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700">Edit</button>
                  {prod.archivedAt ? (
                    <button type="button" onClick={() => void archiveProduct(prod, false)}
                      className="min-h-11 rounded-lg border border-emerald-300 px-3 text-xs font-semibold text-emerald-700">Restore</button>
                  ) : (
                    <button type="button" onClick={() => void archiveProduct(prod, true)}
                      className="min-h-11 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700">Archive</button>
                  )}
                  <button type="button" onClick={() => void deleteProduct(prod)}
                    className="min-h-11 rounded-lg border border-red-300 px-3 text-xs font-semibold text-red-700">Delete</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>


      {hasMore && (
        <button type="button" onClick={() => void reload(view, search, true)}
          className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700">
          Load more products
        </button>
      )}

      {editing && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form onSubmit={saveEdit}
            className="bg-white w-full max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 space-y-3 text-sm">
            <h3 className="font-bold text-slate-900">Edit product</h3>
            {([
              ['nameMm', 'Name (Burmese)'], ['nameEn', 'Name (English)'],
              ['sku', 'SKU'], ['category', 'Category'],
              ['priceMmk', 'Price MMK'], ['stockQuantity', 'Stock'],
              ['imageUrl', 'Image URL (https://…)'],
              ['variants', 'Variants (comma separated, e.g. Red-M, Black-L)'],
              ['lowStockThreshold', 'Low-stock alert at'],
              ['description', 'Description'],
            ] as const).map(([key, label]) => (
              <label key={key} className="block">
                <span className="text-xs font-semibold text-slate-600">{label}</span>
                <input value={editForm[key]}
                  onChange={(e) => setEditForm({ ...editForm, [key]: e.target.value })}
                  className="w-full min-h-11 px-3 border border-slate-300 rounded-lg text-sm" />
              </label>
            ))}
            <p className="text-xs text-slate-500">
              Image upload storage is not wired yet — paste an image URL hosted
              elsewhere. Nothing is uploaded to ShweShop.
            </p>
            <div className="flex gap-2">
              <button className="min-h-11 rounded-lg bg-amber-600 px-4 font-semibold text-white">Save</button>
              <button type="button" onClick={() => setEditing(null)}
                className="min-h-11 rounded-lg border border-slate-300 px-4 font-semibold text-slate-700">Cancel</button>
            </div>
          </form>
        </div>
      )}

      {/* Add Product Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-lg rounded-2xl shadow-xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-bold text-slate-900 text-base">Add New Product to Catalog</h3>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-slate-400 hover:text-slate-600 font-bold text-sm"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleAddProduct} className="p-6 space-y-4 text-xs">
              <div>
                <label className="block text-slate-700 font-semibold mb-1">
                  Product Name in Burmese (မြန်မာအမည်) *
                </label>
                <input
                  type="text"
                  required
                  value={newNameMm}
                  onChange={(e) => setNewNameMm(e.target.value)}
                  placeholder="e.g. ပန်းပွင့်ဂါဝန် အသစ်"
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-semibold mb-1">
                  Product Name in English
                </label>
                <input
                  type="text"
                  value={newNameEn}
                  onChange={(e) => setNewNameEn(e.target.value)}
                  placeholder="e.g. Summer French Floral Dress"
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-semibold mb-1">SKU / Code</label>
                  <input
                    type="text"
                    value={newSku}
                    onChange={(e) => setNewSku(e.target.value)}
                    placeholder="e.g. DRESS-009"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-semibold mb-1">Category</label>
                  <select
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none bg-white"
                  >
                    <option value="Cosmetics">Cosmetics</option>
                    <option value="Skincare">Skincare</option>
                    <option value="Fashion">Fashion</option>
                    <option value="Bags & Accessories">Bags & Accessories</option>
                    <option value="Electronics">Electronics</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-semibold mb-1">Price (MMK) *</label>
                  <input
                    type="number"
                    required
                    value={newPrice}
                    onChange={(e) => setNewPrice(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-semibold mb-1">Initial Stock Count *</label>
                  <input
                    type="number"
                    required
                    value={newStock}
                    onChange={(e) => setNewStock(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-700 font-semibold mb-1">Image URL</label>
                <input
                  type="text"
                  value={newImageUrl}
                  onChange={(e) => setNewImageUrl(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-semibold mb-1">
                  Variants (comma separated)
                </label>
                <input type="text" value={newVariants}
                  onChange={(e) => setNewVariants(e.target.value)}
                  placeholder="Red-M, Black-L"
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none" />
                <p className="mt-1 text-[11px] text-slate-500">
                  Image is a URL only for now — upload storage is not wired, so
                  host the image elsewhere and paste its https URL.
                </p>
              </div>

              <div className="pt-3 border-t border-slate-200 flex justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 border border-slate-200 rounded-xl text-slate-600 hover:bg-slate-50 font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-semibold shadow-xs"
                >
                  Save Product
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
