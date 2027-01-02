"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Banknote,
  Bot,
  MapPin,
  MessageSquare,
  Package,
  Percent,
  ShoppingBag,
} from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { apiJson } from "@/lib/client-api";
import {
  DEMO_LABEL,
  barPercent,
  dailySeries,
  demoSellerRows,
  formatMmk,
  formatPercent,
  summarizeSeller,
  topProducts,
  townshipDemand,
  type AiUsageRow,
  type ConversationRow,
  type OrderRow,
} from "@/lib/analytics";

const WINDOW_DAYS = 30;

type Rows = {
  conversations: ConversationRow[];
  aiUsage: AiUsageRow[];
  orders: OrderRow[];
  summary?: {
    conversations: number; orders: number; confirmed: number;
    delivered: number; revenueMmk: number; aiReplies: number;
    repeatCustomers: number; customers: number;
  } | null;
  compare?: {
    previous: { revenueMmk: number; orders: number; conversations: number };
    changePct: { revenueMmk: number | null; orders: number | null;
                 conversations: number | null };
  } | null;
  byChannel?: { platform: string; orders: number; revenue_mmk: number | string }[];
  byPayment?: { payment_method: string; orders: number; revenue_mmk: number | string }[];
  funnel?: {
    conversations: number; orders: number; confirmed: number; delivered: number;
    conversationToOrderPct: number | null; orderToConfirmedPct: number | null;
  } | null;
};

type LoadState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "no-shop" }
  | { kind: "ready"; rows: Rows };

export default function AnalyticsPage() {
  const { currentShop, isDemo } = useAuth();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [from, setFrom] = useState(() =>
    new Date(Date.now() - 29 * 86400_000).toISOString().slice(0, 10));
  const [to, setTo] = useState(() =>
    new Date(Date.now() + 86400_000).toISOString().slice(0, 10));
  const [compare, setCompare] = useState(true);
  const [rangeKey, setRangeKey] = useState(0);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      if (isDemo) {
        setState({ kind: "ready", rows: demoSellerRows() });
        return;
      }
      if (!currentShop?.id) {
        setState({ kind: "no-shop" });
        return;
      }

      setState({ kind: "loading" });
      try {
        const params = new URLSearchParams({
          shopId: currentShop.id, from, to,
          ...(compare ? { compare: "1" } : {}) });
        const rows = await apiJson<Rows>(`/api/analytics?${params}`);
        if (cancelled) return;
        setState({ kind: "ready", rows });
      } catch (err) {
        if (cancelled) return;
        setState({
          kind: "error",
          message: `Could not load analytics: ${err instanceof Error ? err.message : "try again"}`,
        });
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [currentShop?.id, isDemo, rangeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-6 text-slate-900">
      <header className="mb-5">
        <h1 className="text-xl font-semibold tracking-tight">Analytics</h1>
        <p className="mt-1 text-sm text-slate-500">
          {from} to {to}
          {currentShop?.name ? ` · ${currentShop.name}` : ""}. Revenue counts
          confirmed, shipped and delivered orders only.
        </p>
        {!isDemo && currentShop?.id && (
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <label className="text-xs font-semibold text-slate-600">From
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)}
                className="mt-1 block min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm" />
            </label>
            <label className="text-xs font-semibold text-slate-600">To (exclusive)
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)}
                className="mt-1 block min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm" />
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={compare}
                onChange={(e) => setCompare(e.target.checked)}
                className="h-5 w-5 accent-amber-600" />
              Compare previous period
            </label>
            <button type="button" onClick={() => setRangeKey((k) => k + 1)}
              className="min-h-11 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white">
              Apply
            </button>
            <a href={`/api/analytics?shopId=${encodeURIComponent(currentShop.id)}&from=${from}&to=${to}&format=csv`}
              className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700">
              Export daily CSV
            </a>
          </div>
        )}
        {isDemo && (
          <p className="mt-3 inline-block rounded-md bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-900">
            {DEMO_LABEL}
          </p>
        )}
      </header>

      {state.kind === "loading" && (
        <p className="py-10 text-center text-sm text-slate-500">
          Loading your last {WINDOW_DAYS} days…
        </p>
      )}

      {state.kind === "no-shop" && (
        <EmptyState
          title="No shop selected"
          body="Sign in and pick a shop to see its conversations, orders and revenue here."
        />
      )}

      {state.kind === "error" && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {state.message}
        </div>
      )}

      {state.kind === "ready" && <Dashboard rows={state.rows} />}
    </main>
  );
}

function Dashboard({ rows }: { rows: Rows }) {
  const summary = useMemo(() => summarizeSeller(rows), [rows]);
  const products = useMemo(() => topProducts(rows.orders), [rows.orders]);
  const townships = useMemo(() => townshipDemand(rows.orders), [rows.orders]);
  const daily = useMemo(() => dailySeries(rows.orders, 14), [rows.orders]);

  const hasAnything =
    summary.conversations > 0 || summary.orders > 0 || summary.aiReplies > 0;
  if (!hasAnything) {
    return (
      <EmptyState
        title={`Nothing in the last ${WINDOW_DAYS} days yet`}
        body="Once customers message your shop and orders come in, conversations, AI replies, revenue and top products will show up here."
      />
    );
  }

  const maxProductQty = Math.max(0, ...products.map((p) => p.qty));
  const maxTownshipOrders = Math.max(0, ...townships.map((t) => t.orders));
  const maxDailyRevenue = Math.max(0, ...daily.map((d) => d.revenueMmk));

  const cards = [
    {
      icon: MessageSquare,
      label: "Conversations",
      value: summary.conversations.toLocaleString("en-US"),
      hint: "new chats started",
    },
    {
      icon: Bot,
      label: "AI replies",
      value: summary.aiReplies.toLocaleString("en-US"),
      hint: `${formatMmk(summary.aiCostMmk)} AI cost`,
    },
    {
      icon: ShoppingBag,
      label: "Orders",
      value: summary.orders.toLocaleString("en-US"),
      hint: "all statuses",
    },
    {
      icon: Banknote,
      label: "Revenue",
      value: formatMmk(summary.revenueMmk),
      hint: "confirmed + shipped + delivered",
    },
    {
      icon: Percent,
      label: "Conversion",
      value: formatPercent(summary.conversion),
      hint: "orders ÷ conversations",
    },
    {
      icon: Package,
      label: "Avg. order",
      value:
        summary.averageOrderMmk === null
          ? "—"
          : formatMmk(summary.averageOrderMmk),
      hint: "confirmed + shipped + delivered",
    },
  ];

  return (
    <div className="space-y-8">
      <section
        aria-label="Summary"
        className="grid grid-cols-2 gap-3 sm:grid-cols-3"
      >
        {cards.map(({ icon: Icon, label, value, hint }) => (
          <div
            key={label}
            className="rounded-lg border border-slate-200 bg-white px-3.5 py-3"
          >
            <p className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
              <Icon className="h-3.5 w-3.5 text-amber-600" aria-hidden />
              {label}
            </p>
            <p className="mt-1.5 text-lg font-semibold leading-none">{value}</p>
            <p className="mt-1.5 text-xs text-slate-400">{hint}</p>
          </div>
        ))}
      </section>

      <section aria-label="Revenue by day">
        <h2 className="text-sm font-semibold">Revenue by day</h2>
        <p className="mt-0.5 text-xs text-slate-500">
          Confirmed + shipped, last 14 days. Empty bars are days with no
          revenue.
        </p>
        <div className="mt-3 flex h-28 items-end gap-1.5">
          {daily.map((day) => (
            <div
              key={day.date}
              className="flex flex-1 flex-col items-center gap-1.5"
              title={`${day.date}: ${formatMmk(day.revenueMmk)} · ${day.orders} orders`}
            >
              <div
                className="w-full rounded-t bg-amber-500"
                style={{
                  height: `${barPercent(day.revenueMmk, maxDailyRevenue)}%`,
                  minHeight: day.revenueMmk > 0 ? 3 : 0,
                }}
              />
              <span className="text-[10px] leading-none text-slate-400">
                {day.date.slice(8)}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section aria-label="Top products">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold">
          <Package className="h-4 w-4 text-amber-600" aria-hidden />
          Top products
        </h2>
        {products.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">
            No order items recorded in this window yet.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[26rem] text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs text-slate-500">
                  <th className="px-3.5 py-2 font-medium">Product</th>
                  <th className="px-3.5 py-2 text-right font-medium">Qty</th>
                  <th className="px-3.5 py-2 text-right font-medium">Orders</th>
                  <th className="px-3.5 py-2 text-right font-medium">
                    Item revenue
                  </th>
                </tr>
              </thead>
              <tbody>
                {products.map((product) => (
                  <tr
                    key={product.name}
                    className="border-b border-slate-100 last:border-0"
                  >
                    <td className="px-3.5 py-2.5">
                      <span className="block font-medium">{product.name}</span>
                      <span className="mt-1 block h-1.5 w-full max-w-40 rounded bg-slate-100">
                        <span
                          className="block h-full rounded bg-amber-500"
                          style={{
                            width: `${barPercent(product.qty, maxProductQty)}%`,
                          }}
                        />
                      </span>
                    </td>
                    <td className="px-3.5 py-2.5 text-right tabular-nums">
                      {product.qty.toLocaleString("en-US")}
                    </td>
                    <td className="px-3.5 py-2.5 text-right tabular-nums">
                      {product.orders.toLocaleString("en-US")}
                    </td>
                    <td className="px-3.5 py-2.5 text-right tabular-nums">
                      {formatMmk(product.revenueMmk)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-label="Township demand">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold">
          <MapPin className="h-4 w-4 text-amber-600" aria-hidden />
          Township demand
        </h2>
        {townships.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">
            No orders in this window yet, so there is no township demand to
            show.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[22rem] text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs text-slate-500">
                  <th className="px-3.5 py-2 font-medium">Township</th>
                  <th className="px-3.5 py-2 text-right font-medium">Orders</th>
                  <th className="px-3.5 py-2 text-right font-medium">
                    Revenue
                  </th>
                </tr>
              </thead>
              <tbody>
                {townships.map((row) => (
                  <tr
                    key={row.township}
                    className="border-b border-slate-100 last:border-0"
                  >
                    <td className="px-3.5 py-2.5">
                      <span className="block font-medium">{row.township}</span>
                      <span className="mt-1 block h-1.5 w-full max-w-40 rounded bg-slate-100">
                        <span
                          className="block h-full rounded bg-slate-700"
                          style={{
                            width: `${barPercent(row.orders, maxTownshipOrders)}%`,
                          }}
                        />
                      </span>
                    </td>
                    <td className="px-3.5 py-2.5 text-right tabular-nums">
                      {row.orders.toLocaleString("en-US")}
                    </td>
                    <td className="px-3.5 py-2.5 text-right tabular-nums">
                      {formatMmk(row.revenueMmk)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {(rows.byChannel || rows.byPayment || rows.funnel) && (
        <section aria-label="Breakdowns" className="space-y-4">
          <h2 className="text-sm font-semibold">Channel, payment &amp; funnel</h2>
          {rows.compare && (
            <p className="text-sm text-slate-600">
              vs previous period: revenue{" "}
              <strong>{rows.compare.changePct.revenueMmk === null
                ? "—" : `${rows.compare.changePct.revenueMmk.toFixed(1)}%`}</strong>
              {" · "}orders{" "}
              <strong>{rows.compare.changePct.orders === null
                ? "—" : `${rows.compare.changePct.orders.toFixed(1)}%`}</strong>
              {" · "}conversations{" "}
              <strong>{rows.compare.changePct.conversations === null
                ? "—" : `${rows.compare.changePct.conversations.toFixed(1)}%`}</strong>
            </p>
          )}
          {rows.summary && (
            <p className="text-sm text-slate-600">
              Repeat customers: <strong>{rows.summary.repeatCustomers}</strong>
              {" of "}{rows.summary.customers} customers ordered more than once
              in this range.
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-slate-200 bg-white p-3.5">
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">By channel</h3>
              {(rows.byChannel ?? []).length === 0
                ? <p className="mt-2 text-sm text-slate-500">No orders yet.</p>
                : (rows.byChannel ?? []).map((r) => (
                  <p key={r.platform} className="mt-1.5 flex justify-between text-sm capitalize">
                    <span>{r.platform} · {r.orders} orders</span>
                    <span className="font-semibold">{formatMmk(Number(r.revenue_mmk))}</span>
                  </p>))}
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-3.5">
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">By payment</h3>
              {(rows.byPayment ?? []).length === 0
                ? <p className="mt-2 text-sm text-slate-500">No orders yet.</p>
                : (rows.byPayment ?? []).map((r) => (
                  <p key={r.payment_method} className="mt-1.5 flex justify-between text-sm uppercase">
                    <span>{r.payment_method} · {r.orders} orders</span>
                    <span className="font-semibold">{formatMmk(Number(r.revenue_mmk))}</span>
                  </p>))}
            </div>
          </div>
          {rows.funnel && (
            <div className="rounded-lg border border-slate-200 bg-white p-3.5 text-sm space-y-1.5">
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">Funnel</h3>
              <p>Conversations <strong>{rows.funnel.conversations}</strong>
                {" → "}Orders <strong>{rows.funnel.orders}</strong>
                {rows.funnel.conversationToOrderPct !== null
                  && ` (${rows.funnel.conversationToOrderPct.toFixed(1)}%)`}</p>
              <p>Orders <strong>{rows.funnel.orders}</strong>
                {" → "}Confirmed <strong>{rows.funnel.confirmed}</strong>
                {rows.funnel.orderToConfirmedPct !== null
                  && ` (${rows.funnel.orderToConfirmedPct.toFixed(1)}%)`}
                {" → "}Delivered <strong>{rows.funnel.delivered}</strong></p>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-lg border border-dashed border-slate-300 px-4 py-10 text-center">
      <p className="text-sm font-medium text-slate-700">{title}</p>
      <p className="mx-auto mt-1 max-w-sm text-sm text-slate-500">{body}</p>
    </div>
  );
}
