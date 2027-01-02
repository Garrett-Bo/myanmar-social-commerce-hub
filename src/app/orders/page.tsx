'use client';

import React, { useState, useEffect } from 'react';
import { useAuth } from '@/context/auth-context';
import { apiJson, apiPatch, apiPost } from '@/lib/client-api';
import { SlipPanel } from '@/components/slip-panel';
import Link from 'next/link';

import { Order, OrderStatus, Product } from '@/types';
import { toBurmeseNumerals } from '@/lib/burmese-converter';
import {
  ShoppingBag,
  CheckCircle2,
  Clock,
  Truck,
  CreditCard,
  Eye,
  Phone,
  MapPin,
  Filter,
  X,
  Check,
  Receipt,
} from 'lucide-react';


export default function OrdersPage() {
  const { currentShop, isDemo } = useAuth();
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | OrderStatus>('all');
  const [selectedSlipOrder, setSelectedSlipOrder] = useState<Order | null>(null);
  const [search, setSearch] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [detail, setDetail] = useState<Order | null>(null);
  const [showManual, setShowManual] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [manual, setManual] = useState({
    customerName: '', customerPhone: '', township: '', fullAddress: '',
    productId: '', quantity: '1', paymentMethod: 'cod', deliveryFeeMmk: '',
    isTest: false,
  });
  const [edit, setEdit] = useState({
    customerName: '', customerPhone: '', township: '', fullAddress: '',
    notes: '', deliveryFeeMmk: '', refundStatus: 'none',
    refundAmountMmk: '', refundReason: '', codCollectedAmountMmk: '',
  });

  useEffect(() => {
    async function loadOrders() {
      setIsLoading(true); setLoadError(null);
      try {
        const data = await apiJson<{ orders: Order[]; hasMore?: boolean }>(
          `/api/orders?shopId=${encodeURIComponent(currentShop.id)}&limit=50`);
        setOrders(data.orders);
        setHasMore(Boolean(data.hasMore));
        apiJson<{ products: Product[] }>(
          `/api/products?shopId=${encodeURIComponent(currentShop.id)}&limit=200`)
          .then((d) => setProducts(d.products ?? [])).catch(() => undefined);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Failed to load orders');
      } finally { setIsLoading(false); }
    }
    loadOrders();
  }, [currentShop.id]);

  const filteredOrders = orders.filter((o) => {
    if (statusFilter !== 'all' && o.status !== statusFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hay = [o.customerName, o.customerPhone, o.township, o.id, o.status]
        .join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  async function loadMore() {
    const params = new URLSearchParams({
      shopId: currentShop.id, limit: '50', offset: String(orders.length) });
    if (search.trim()) params.set('search', search.trim());
    if (statusFilter !== 'all') params.set('status', statusFilter);
    const data = await apiJson<{ orders: Order[]; hasMore?: boolean }>(
      `/api/orders?${params}`);
    setOrders((prev) => [...prev,
      ...data.orders.filter((o) => !prev.some((p) => p.id === o.id))]);
    setHasMore(Boolean(data.hasMore));
  }

  async function serverSearch() {
    const params = new URLSearchParams({ shopId: currentShop.id, limit: '50' });
    if (search.trim()) params.set('search', search.trim());
    if (statusFilter !== 'all') params.set('status', statusFilter);
    const data = await apiJson<{ orders: Order[]; hasMore?: boolean }>(
      `/api/orders?${params}`);
    setOrders(data.orders); setHasMore(Boolean(data.hasMore));
  }

  async function bulkStatus(status: OrderStatus) {
    try {
      const result = await apiPatch<{ updated: string[]; failed: { id: string; error: string }[] }>(
        '/api/orders', { shopId: currentShop.id, orderIds: [...checked], status });
      setOrders((prev) => prev.map((o) =>
        result.updated.includes(o.id) ? { ...o, status } : o));
      setChecked(new Set());
      if (result.failed.length) {
        setLoadError(`${result.updated.length} updated; ${result.failed.length} failed: ${result.failed[0].error}`);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Bulk update failed');
    }
  }

  async function createManual(e: React.FormEvent) {
    e.preventDefault();
    try {
      const { order } = await apiPost<{ order: Order }>('/api/orders', {
        shopId: currentShop.id,
        customerName: manual.customerName, customerPhone: manual.customerPhone,
        township: manual.township, fullAddress: manual.fullAddress,
        items: [{ productId: manual.productId, quantity: Number(manual.quantity) || 1 }],
        paymentMethod: manual.paymentMethod,
        deliveryFeeMmk: manual.deliveryFeeMmk ? Number(manual.deliveryFeeMmk) : undefined,
        isTest: manual.isTest,
      });
      setOrders((prev) => [order, ...prev]);
      setShowManual(false);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not create order');
    }
  }

  function openDetail(order: Order) {
    setDetail(order);
    setEdit({
      customerName: order.customerName, customerPhone: order.customerPhone,
      township: order.township, fullAddress: order.fullAddress,
      notes: order.notes ?? '', deliveryFeeMmk: String(order.deliveryFeeMmk),
      refundStatus: order.refundStatus ?? 'none',
      refundAmountMmk: order.refundAmountMmk ? String(order.refundAmountMmk) : '',
      refundReason: order.refundReason ?? '',
      codCollectedAmountMmk: order.codCollectedAmountMmk
        ? String(order.codCollectedAmountMmk) : '',
    });
  }

  async function saveEdit() {
    if (!detail) return;
    try {
      const { order } = await apiPatch<{ order: Order }>('/api/orders', {
        shopId: currentShop.id, orderId: detail.id,
        edit: {
          customerName: edit.customerName, customerPhone: edit.customerPhone,
          township: edit.township, fullAddress: edit.fullAddress,
          notes: edit.notes,
          // Money fields only when changed, so staff can edit contact
          // details without tripping the owner-only money guard.
          deliveryFeeMmk: Number(edit.deliveryFeeMmk) !== detail.deliveryFeeMmk
            ? Number(edit.deliveryFeeMmk) || 0 : undefined,
          refundStatus: edit.refundStatus !== (detail.refundStatus ?? 'none')
            ? edit.refundStatus : undefined,
          refundAmountMmk: edit.refundAmountMmk
            && Number(edit.refundAmountMmk) !== detail.refundAmountMmk
            ? Number(edit.refundAmountMmk) : undefined,
          refundReason: edit.refundReason !== (detail.refundReason ?? '')
            ? edit.refundReason : undefined,
          codCollectedAmountMmk: edit.codCollectedAmountMmk
            ? Number(edit.codCollectedAmountMmk) : undefined,
        },
      });
      setOrders((prev) => prev.map((o) => (o.id === order.id ? order : o)));
      setDetail(order);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not save order');
    }
  }

  const updateOrderStatus = async (orderId: string, newStatus: OrderStatus) => {
    try {
      await apiPatch('/api/orders', { shopId: currentShop.id, orderId, status: newStatus });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to update order');
      return;
    }
    setOrders((prev) =>
      prev.map((o) => (o.id === orderId ? { ...o, status: newStatus } : o))
    );
  };

  const totalRevenueMmk = orders
    .filter((o) => ['confirmed', 'shipped', 'delivered'].includes(o.status))
    .reduce((acc, o) => acc + o.totalMmk, 0);

  const pendingApprovalCount = orders.filter(
    (o) => o.status === 'pending_approval' || o.status === 'pending_slip'
  ).length;

  return (
    <div className="flex-1 bg-slate-50 p-4 sm:p-6 lg:p-8 overflow-y-auto">
      <div className="max-w-7xl mx-auto space-y-6">
        {isDemo && <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">Demo mode — sample orders. Set DATABASE_URL (docs/OWN_AUTH_SETUP.md) to use real orders.</p>}
        {isLoading && <p className="text-xs text-slate-500">Loading orders…</p>}
        {loadError && <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">{loadError}</p>}
        {!isLoading && !loadError && orders.length === 0 && <p className="text-xs text-slate-500">No orders yet.</p>}
        {/* Header & Metrics */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-white p-6 rounded-2xl border border-slate-200 shadow-xs">
          <div>
            <h1 className="text-xl font-bold text-slate-900 flex items-center space-x-2">
              <ShoppingBag className="w-6 h-6 text-amber-600" />
              <span className="burmese-heading">အော်ဒါများနှင့် ငွေလွှဲစလစ် စစ်ဆေးခြင်း (Orders & Slips)</span>
            </h1>
            <p className="text-xs text-slate-500 mt-1 burmese-text">
              Facebook Messenger နှင့် TikTok မှ AI စနစ်ဖြင့် အလိုအလျောက် ရယူထားသော အော်ဒါများ
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <button type="button" onClick={() => setShowManual(true)}
              className="inline-flex items-center gap-1.5 min-h-11 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold">
              New manual order
            </button>
            <a href={`/api/orders?shopId=${encodeURIComponent(currentShop.id)}&format=csv${statusFilter !== 'all' ? `&status=${statusFilter}` : ''}${search.trim() ? `&search=${encodeURIComponent(search.trim())}` : ''}`}
              className="inline-flex items-center gap-1.5 min-h-11 px-4 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Export CSV
            </a>
            <Link href="/orders/rider-list" className="inline-flex items-center gap-1.5 min-h-11 px-4 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              <Truck className="w-4 h-4" /> Rider list
            </Link>
            <div className="bg-amber-50/80 border border-amber-200 px-3.5 py-2 rounded-xl text-center shadow-2xs">
              <span className="text-slate-500 block text-[10px] font-medium">Total Revenue (စုစုပေါင်း)</span>
              <span className="font-extrabold text-amber-900 text-sm">
                {totalRevenueMmk.toLocaleString()} MMK
              </span>
              <span className="text-[10px] text-amber-700 block burmese-text">
                ({toBurmeseNumerals(totalRevenueMmk.toLocaleString())} ကျပ်)
              </span>
            </div>

            <div className="bg-amber-100/60 border border-amber-300 px-3.5 py-2 rounded-xl text-center shadow-2xs">
              <span className="text-amber-800 block text-[10px] font-semibold">Pending Slips (စလစ်စစ်ရန်)</span>
              <span className="font-extrabold text-amber-950 text-sm">
                {pendingApprovalCount} Orders
              </span>
            </div>
          </div>
        </div>

        {/* Filter Bar (23): search + full lifecycle + bulk shipped/delivered */}
        <div className="bg-white p-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-600 space-y-2">
          <div className="flex flex-col sm:flex-row gap-2">
            <input value={search} onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void serverSearch()}
              placeholder="Search customer, phone, township, order ID…"
              className="min-h-11 flex-1 rounded-lg border border-slate-300 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500" />
            <button type="button" onClick={() => void serverSearch()}
              className="min-h-11 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white">
              Search all orders
            </button>
          </div>
          <div className="flex items-center space-x-2 overflow-x-auto">
            <Filter className="w-4 h-4 ml-2 text-slate-400 shrink-0" />
            {(['all', 'pending_slip', 'pending_approval', 'confirmed', 'shipped',
               'delivered', 'returned', 'cancelled'] as const).map((st) => (
              <button key={st} type="button" onClick={() => setStatusFilter(st)}
                className={`min-h-11 px-3 rounded-lg whitespace-nowrap capitalize ${statusFilter === st
                  ? 'bg-slate-900 text-white font-semibold' : 'hover:bg-slate-100'}`}>
                {st === 'all' ? `All (${orders.length})` : st.replace(/_/g, ' ')}
              </button>
            ))}
          </div>
          {checked.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2">
              <span className="font-semibold text-amber-900">{checked.size} selected</span>
              <button type="button" onClick={() => void bulkStatus('shipped')}
                className="min-h-11 rounded-lg bg-slate-900 px-3 font-semibold text-white">
                Mark shipped
              </button>
              <button type="button" onClick={() => void bulkStatus('delivered')}
                className="min-h-11 rounded-lg bg-emerald-700 px-3 font-semibold text-white">
                Mark delivered
              </button>
              <span className="text-amber-800">Confirm / cancel / return stay one-by-one (owner).</span>
            </div>
          )}
        </div>

        {/* Orders Table / Cards */}
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-600">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-700 font-semibold uppercase tracking-wider text-[11px]">
                <tr>
                  <th className="p-4"><span className="sr-only">Select</span></th>
                  <th className="p-4">Order ID & Date</th>
                  <th className="p-4">Customer Info</th>
                  <th className="p-4">Township & Deli</th>
                  <th className="p-4">Items Ordered</th>
                  <th className="p-4">Payment</th>
                  <th className="p-4">Total (MMK)</th>
                  <th className="p-4">Status</th>
                  <th className="p-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredOrders.map((ord) => {
                  const isBusGate = ord.township?.includes('Gate') || ord.township?.includes('ဂိတ်') || !['Yangon', 'Mandalay', 'Sanchaung', 'Bahan', 'Kamayut', 'Chanayethazan', 'Mahaaungmye'].some(t => ord.township?.includes(t));

                  return (
                    <tr key={ord.id} className="hover:bg-amber-50/20 transition-colors">
                      <td className="p-4">
                        <input type="checkbox" aria-label={`Select order ${ord.id}`}
                          checked={checked.has(ord.id)}
                          onChange={(e) => setChecked((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(ord.id); else next.delete(ord.id);
                            return next;
                          })}
                          className="h-5 w-5 accent-amber-600" />
                      </td>
                      <td className="p-4 font-mono font-medium text-slate-900">
                        <div className="text-amber-800 font-bold">#{ord.id}</div>
                        <div className="text-[10px] text-slate-400">{ord.createdAt}</div>
                      </td>

                      <td className="p-4">
                        <div className="font-bold text-slate-900 burmese-heading">{ord.customerName}</div>
                        <div className="text-[11px] text-slate-500 flex items-center mt-0.5 font-mono">
                          <Phone className="w-3 h-3 mr-1 text-slate-400" />
                          {ord.customerPhone}
                        </div>
                      </td>

                      <td className="p-4">
                        <div className="font-semibold text-slate-900 flex items-center">
                          <MapPin className="w-3 h-3 mr-1 text-amber-600" />
                          <span className="burmese-text">{ord.township}</span>
                          {isBusGate && (
                            <span className="ml-1.5 badge-busgate text-[9px] px-1.5 py-0.2 rounded font-bold">
                              ကားဂိတ်
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate max-w-xs burmese-text" title={ord.fullAddress}>
                          {ord.fullAddress}
                        </div>
                      </td>

                      <td className="p-4">
                        <div className="space-y-1">
                          {ord.items.map((item, i) => (
                            <div key={i} className="text-slate-800 burmese-text">
                              <span className="font-medium">{item.name}</span>{' '}
                              <span className="text-slate-500 font-mono">x{item.quantity}</span>
                            </div>
                          ))}
                        </div>
                      </td>

                      <td className="p-4">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-bold ${
                            ord.paymentMethod === 'kpay'
                              ? 'badge-royal'
                              : ord.paymentMethod === 'wavepay'
                              ? 'badge-shwe'
                              : 'badge-jade'
                          }`}
                        >
                          <CreditCard className="w-3 h-3 mr-1" />
                          {ord.paymentMethod.toUpperCase()}
                        </span>
                        <span className="block mt-1 text-[11px] font-semibold text-slate-600">
                          {(ord.paymentType ?? (ord.paymentMethod === 'cod' ? 'cod' : 'prepaid')) === 'cod'
                            ? 'COD — collect on delivery' : 'Prepaid'}
                        </span>
                        {(ord.status === 'pending_approval' || ord.status === 'pending_slip' || ord.paymentSlipUrl) && (
                          <button
                            onClick={() => setSelectedSlipOrder(ord)}
                            className="mt-1 min-h-11 text-xs text-amber-700 hover:text-amber-900 font-bold flex items-center transition-colors"
                          >
                            <Eye className="w-3.5 h-3.5 mr-1" />
                            {ord.paymentSlipUrl ? 'View / check slip' : 'Check slip'}
                          </button>
                        )}
                      </td>

                      <td className="p-4">
                        <div className="font-extrabold text-amber-900 text-sm font-mono">
                          {ord.totalMmk.toLocaleString()} MMK
                        </div>
                        <div className="text-[10px] text-slate-500 burmese-text">
                          ({toBurmeseNumerals(ord.totalMmk.toLocaleString())} ကျပ်)
                        </div>
                        <div className="text-[10px] text-slate-400 font-normal">
                          Deli: {ord.deliveryFeeMmk.toLocaleString()} MMK
                        </div>
                      </td>

                      <td className="p-4">
                        {ord.status === 'pending_approval' && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold badge-shwe">
                            <Clock className="w-3 h-3 mr-1" />
                            Verify Slip
                          </span>
                        )}
                        {ord.status === 'confirmed' && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold badge-jade">
                            <CheckCircle2 className="w-3 h-3 mr-1" />
                            Confirmed
                          </span>
                        )}
                        {ord.status === 'shipped' && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold badge-busgate">
                            <Truck className="w-3 h-3 mr-1" />
                            Shipped
                          </span>
                        )}
                        {['delivered', 'returned', 'cancelled', 'pending_slip'].includes(ord.status) && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200 capitalize">
                            {ord.status.replace(/_/g, ' ')}
                          </span>
                        )}
                        {ord.isTest && (
                          <span className="ml-1 inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900">Test</span>
                        )}
                        {ord.refundStatus && ord.refundStatus !== 'none' && (
                          <span className="block mt-1 text-[11px] font-semibold text-red-700">
                            Refund {ord.refundStatus}
                            {ord.refundAmountMmk ? ` · ${ord.refundAmountMmk.toLocaleString()} MMK` : ''}
                          </span>
                        )}
                        {ord.riderName && (
                          <span className="block mt-1 text-[11px] text-slate-500">Rider: {ord.riderName}</span>
                        )}
                      </td>

                      <td className="p-4 text-right">
                        <div className="flex items-center justify-end space-x-1.5">
                          {ord.status === 'pending_approval' && (
                            <button
                              onClick={() => updateOrderStatus(ord.id, 'confirmed')}
                              className="min-h-11 px-3 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-semibold text-xs transition-colors"
                            >
                              Approve Slip
                            </button>
                          )}
                          {ord.status === 'confirmed' && (
                            <button
                              onClick={() => updateOrderStatus(ord.id, 'shipped')}
                              className="min-h-11 px-3 bg-slate-900 hover:bg-slate-800 text-white rounded-lg font-semibold text-xs transition-colors"
                            >
                              Mark Shipped
                            </button>
                          )}
                          {ord.status === 'shipped' && (
                            <>
                              <button onClick={() => updateOrderStatus(ord.id, 'delivered')}
                                className="min-h-11 px-3 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg font-semibold text-xs">
                                Delivered
                              </button>
                              <button onClick={() => updateOrderStatus(ord.id, 'returned')}
                                className="min-h-11 px-3 border border-red-300 text-red-700 rounded-lg font-semibold text-xs">
                                Returned
                              </button>
                            </>
                          )}
                          {['pending_slip', 'pending_approval', 'confirmed'].includes(ord.status) && (
                            <button onClick={() => updateOrderStatus(ord.id, 'cancelled')}
                              className="min-h-11 px-3 border border-slate-300 text-slate-600 rounded-lg font-semibold text-xs">
                              Cancel
                            </button>
                          )}
                          <button onClick={() => openDetail(ord)}
                            className="min-h-11 px-3 border border-slate-300 text-slate-700 rounded-lg font-semibold text-xs">
                            Detail / edit
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {hasMore && (
        <button type="button" onClick={() => void loadMore()}
          className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700">
          Load more orders
        </button>
      )}

      {showManual && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form onSubmit={createManual}
            className="bg-white w-full max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-slate-200 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900">New manual order</h3>
              <button type="button" onClick={() => setShowManual(false)} aria-label="Close"
                className="min-h-11 min-w-11 rounded-lg bg-slate-100 flex items-center justify-center"><X className="w-4 h-4" /></button>
            </div>
            <p className="text-xs text-slate-500">Price and stock are checked on the server from your catalog. Tick test order for onboarding.</p>
            {([
              ['customerName', 'Customer name', 'text'],
              ['customerPhone', 'Phone', 'tel'],
              ['township', 'Township', 'text'],
              ['fullAddress', 'Full address', 'text'],
              ['quantity', 'Quantity', 'number'],
              ['deliveryFeeMmk', 'Delivery fee MMK (blank = township fee)', 'number'],
            ] as const).map(([key, label, type]) => (
              <label key={key} className="block text-sm">
                <span className="text-xs font-semibold text-slate-600">{label}</span>
                <input required={key === 'customerPhone' || key === 'township'}
                  type={type} value={manual[key]}
                  onChange={(e) => setManual({ ...manual, [key]: e.target.value })}
                  className="w-full min-h-11 px-3 border border-slate-300 rounded-lg text-sm" />
              </label>
            ))}
            <label className="block text-sm"><span className="text-xs font-semibold text-slate-600">Product</span>
              <select required value={manual.productId}
                onChange={(e) => setManual({ ...manual, productId: e.target.value })}
                className="w-full min-h-11 px-3 border border-slate-300 rounded-lg text-sm bg-white">
                <option value="">Choose a product…</option>
                {products.map((prod) => (
                  <option key={prod.id} value={prod.id}>
                    {prod.nameMm} · {prod.priceMmk.toLocaleString()} MMK · stock {prod.stockQuantity}
                  </option>
                ))}
              </select></label>
            <label className="block text-sm"><span className="text-xs font-semibold text-slate-600">Payment</span>
              <select value={manual.paymentMethod}
                onChange={(e) => setManual({ ...manual, paymentMethod: e.target.value })}
                className="w-full min-h-11 px-3 border border-slate-300 rounded-lg text-sm bg-white">
                <option value="cod">COD</option><option value="kpay">KPay</option>
                <option value="wavepay">WavePay</option><option value="cbpay">CB Pay</option>
                <option value="ayapay">AYA Pay</option>
              </select></label>
            <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={manual.isTest}
                onChange={(e) => setManual({ ...manual, isTest: e.target.checked })}
                className="h-5 w-5 accent-amber-600" /> Test order (onboarding)
            </label>
            <button className="w-full min-h-11 rounded-lg bg-amber-600 text-white text-sm font-semibold">
              Create order
            </button>
          </form>
        </div>
      )}

      {detail && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white w-full max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-slate-200 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900">Order detail</h3>
              <button type="button" onClick={() => setDetail(null)} aria-label="Close"
                className="min-h-11 min-w-11 rounded-lg bg-slate-100 flex items-center justify-center"><X className="w-4 h-4" /></button>
            </div>
            <p className="text-xs font-mono text-slate-500">{detail.id} · {detail.status} · {detail.createdAt}</p>
            <ul className="text-sm space-y-1">
              {detail.items.map((item, i) => (
                <li key={i} className="flex justify-between">
                  <span>{item.name} × {item.quantity}</span>
                  <span className="font-mono">{(item.priceMmk * item.quantity).toLocaleString()} MMK</span>
                </li>
              ))}
              <li className="flex justify-between border-t border-dashed border-slate-200 pt-1 font-bold">
                <span>Total</span><span className="font-mono">{detail.totalMmk.toLocaleString()} MMK</span>
              </li>
            </ul>
            {([
              ['customerName', 'Customer name'], ['customerPhone', 'Phone'],
              ['township', 'Township'], ['fullAddress', 'Full address'],
              ['notes', 'Notes'], ['deliveryFeeMmk', 'Delivery fee MMK (owner)'],
              ['refundAmountMmk', 'Refund amount MMK (owner)'],
              ['refundReason', 'Refund reason'],
              ['codCollectedAmountMmk', 'COD collected MMK'],
            ] as const).map(([key, label]) => (
              <label key={key} className="block text-sm">
                <span className="text-xs font-semibold text-slate-600">{label}</span>
                <input value={edit[key]}
                  onChange={(e) => setEdit({ ...edit, [key]: e.target.value })}
                  className="w-full min-h-11 px-3 border border-slate-300 rounded-lg text-sm" />
              </label>
            ))}
            <label className="block text-sm"><span className="text-xs font-semibold text-slate-600">Refund status (owner)</span>
              <select value={edit.refundStatus}
                onChange={(e) => setEdit({ ...edit, refundStatus: e.target.value })}
                className="w-full min-h-11 px-3 border border-slate-300 rounded-lg text-sm bg-white">
                <option value="none">None</option><option value="pending">Pending</option>
                <option value="refunded">Refunded</option><option value="rejected">Rejected</option>
              </select></label>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => void saveEdit()}
                className="min-h-11 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white">
                Save changes
              </button>
              <button type="button" onClick={() => { setSelectedSlipOrder(detail); setDetail(null); }}
                className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700">
                Slips / balance
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Slip check: upload, AI/manual extraction, match, seller confirm */}
      {selectedSlipOrder && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white w-full max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-slate-200">
            <div className="p-4 border-b border-slate-200 flex items-center justify-between sticky top-0 bg-white">
              <div className="flex items-center gap-2">
                <Receipt className="w-4 h-4 text-amber-600" />
                <div>
                  <h3 className="font-bold text-slate-900 text-sm burmese-heading">KPay / WavePay slip check</h3>
                  <p className="text-[11px] text-slate-500 font-mono">Order #{selectedSlipOrder.id}</p>
                </div>
              </div>
              <button onClick={() => setSelectedSlipOrder(null)} aria-label="Close"
                className="w-11 h-11 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <dl className="text-sm space-y-1.5">
                <div className="flex justify-between gap-3"><dt className="text-slate-500">Customer</dt>
                  <dd className="font-medium text-slate-900 text-right burmese-text">{selectedSlipOrder.customerName} ({selectedSlipOrder.customerPhone})</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-slate-500">Township</dt>
                  <dd className="font-medium text-slate-900 burmese-text">{selectedSlipOrder.township}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-slate-500">Delivery fee</dt>
                  <dd className="font-medium text-slate-900">{selectedSlipOrder.deliveryFeeMmk.toLocaleString()} MMK</dd></div>
                <div className="flex justify-between gap-3 border-t border-dashed border-slate-200 pt-1.5">
                  <dt className="font-semibold text-slate-700">Order total</dt>
                  <dd className="font-bold text-slate-900">{selectedSlipOrder.totalMmk.toLocaleString()} MMK
                    <span className="block text-[11px] font-normal text-slate-500 burmese-text">({toBurmeseNumerals(selectedSlipOrder.totalMmk.toLocaleString())} ကျပ်)</span></dd></div>
              </dl>
              <SlipPanel shopId={currentShop.id} order={selectedSlipOrder}
                onConfirm={async (o) => { await updateOrderStatus(o.id, 'confirmed'); setSelectedSlipOrder(null); }} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

