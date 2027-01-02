/**
 * Pure aggregation helpers for seller + admin analytics.
 *
 * No database, no React, no fetching in here: pages query rows (pg,
 * shop_id-filtered, membership-checked) and pass them in, which keeps every number on screen traceable to a real row. The only
 * invented numbers in this file are the clearly labelled demo rows at the
 * bottom, used only when the app is in demo mode.
 */

export type OrderRow = {
  items: unknown;
  total_mmk: number | string | null;
  township: string | null;
  status: string | null;
  created_at: string | Date;
};

export type ConversationRow = {
  id: string;
  created_at: string | Date;
};

export type AiUsageRow = {
  cost_mmk: number | string | null;
  created_at: string | Date;
};

/** Statuses that count as earned revenue. Everything else is pipeline. */
export const REVENUE_STATUSES = ["confirmed", "shipped", "delivered"] as const;

export function toNumber(value: number | string | null | undefined): number {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

export function formatMmk(value: number): string {
  return `${Math.round(value).toLocaleString("en-US")} MMK`;
}

export function formatPercent(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return "—";
  return `${(ratio * 100).toFixed(1)}%`;
}

/** ISO timestamp `days` before `now` — the start of a rolling window. */
export function windowStartIso(days: number, now: Date = new Date()): string {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

export type SellerSummary = {
  conversations: number;
  aiReplies: number;
  aiCostMmk: number;
  orders: number;
  revenueMmk: number;
  /** orders / conversations, or null when there were no conversations. */
  conversion: number | null;
  averageOrderMmk: number | null;
};

export function summarizeSeller(input: {
  conversations: ConversationRow[];
  aiUsage: AiUsageRow[];
  orders: OrderRow[];
}): SellerSummary {
  const revenueOrders = input.orders.filter((o) =>
    (REVENUE_STATUSES as readonly string[]).includes(
      (o.status ?? "").toLowerCase(),
    ),
  );
  const revenueMmk = revenueOrders.reduce(
    (sum, o) => sum + toNumber(o.total_mmk),
    0,
  );

  return {
    conversations: input.conversations.length,
    // One ai_usage_events row = one billed AI reply (see docs/CHANNELS_BILLING.md).
    aiReplies: input.aiUsage.length,
    aiCostMmk: input.aiUsage.reduce((sum, e) => sum + toNumber(e.cost_mmk), 0),
    orders: input.orders.length,
    revenueMmk,
    conversion:
      input.conversations.length > 0
        ? input.orders.length / input.conversations.length
        : null,
    averageOrderMmk:
      revenueOrders.length > 0 ? revenueMmk / revenueOrders.length : null,
  };
}

type OrderItem = { name: string; qty: number; lineTotalMmk: number };

/**
 * Normalise one entry of orders.items (jsonb). Item shapes have drifted
 * across channels, so accept the field names already in use rather than
 * dropping rows: name/title/product_name, qty/quantity,
 * price_mmk/unit_price_mmk/price, total_mmk/line_total_mmk.
 */
function parseItem(raw: unknown): OrderItem | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const name =
    [item.name, item.title, item.product_name].find(
      (v): v is string => typeof v === "string" && v.trim().length > 0,
    ) ?? "Unnamed item";
  const qtyRaw = toNumber(
    (item.qty ?? item.quantity) as number | string | null | undefined,
  );
  const qty = qtyRaw > 0 ? qtyRaw : 1;
  const unitPrice = toNumber(
    (item.price_mmk ?? item.unit_price_mmk ?? item.price) as
      | number
      | string
      | null
      | undefined,
  );
  const lineTotal = toNumber(
    (item.total_mmk ?? item.line_total_mmk) as
      | number
      | string
      | null
      | undefined,
  );
  return {
    name: name.trim(),
    qty,
    lineTotalMmk: lineTotal > 0 ? lineTotal : unitPrice * qty,
  };
}

export function parseOrderItems(items: unknown): OrderItem[] {
  if (!Array.isArray(items)) return [];
  return items
    .map(parseItem)
    .filter((i): i is OrderItem => i !== null);
}

export type ProductDemand = {
  name: string;
  qty: number;
  revenueMmk: number;
  orders: number;
};

/** Top products by quantity sold, aggregated from orders.items jsonb. */
export function topProducts(orders: OrderRow[], limit = 8): ProductDemand[] {
  const byName = new Map<string, ProductDemand>();
  for (const order of orders) {
    const seenInOrder = new Set<string>();
    for (const item of parseOrderItems(order.items)) {
      const entry =
        byName.get(item.name) ??
        { name: item.name, qty: 0, revenueMmk: 0, orders: 0 };
      entry.qty += item.qty;
      entry.revenueMmk += item.lineTotalMmk;
      if (!seenInOrder.has(item.name)) {
        entry.orders += 1;
        seenInOrder.add(item.name);
      }
      byName.set(item.name, entry);
    }
  }
  return [...byName.values()]
    .sort((a, b) => b.qty - a.qty || b.revenueMmk - a.revenueMmk)
    .slice(0, limit);
}

export type TownshipDemand = {
  township: string;
  orders: number;
  revenueMmk: number;
};

/** Orders and confirmed/shipped revenue grouped by delivery township. */
export function townshipDemand(orders: OrderRow[]): TownshipDemand[] {
  const byTownship = new Map<string, TownshipDemand>();
  for (const order of orders) {
    const township = order.township?.trim() || "Not recorded";
    const entry =
      byTownship.get(township) ??
      { township, orders: 0, revenueMmk: 0 };
    entry.orders += 1;
    if (
      (REVENUE_STATUSES as readonly string[]).includes(
        (order.status ?? "").toLowerCase(),
      )
    ) {
      entry.revenueMmk += toNumber(order.total_mmk);
    }
    byTownship.set(township, entry);
  }
  return [...byTownship.values()].sort(
    (a, b) => b.orders - a.orders || b.revenueMmk - a.revenueMmk,
  );
}

export type DailyPoint = { date: string; orders: number; revenueMmk: number };

/**
 * Orders + revenue per calendar day (UTC) for the last `days` days,
 * oldest first, including zero days so bars stay honest about gaps.
 */
export function dailySeries(
  orders: OrderRow[],
  days = 14,
  now: Date = new Date(),
): DailyPoint[] {
  const points: DailyPoint[] = [];
  const byDate = new Map<string, DailyPoint>();
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
    const date = d.toISOString().slice(0, 10);
    const point = { date, orders: 0, revenueMmk: 0 };
    points.push(point);
    byDate.set(date, point);
  }
  for (const order of orders) {
    const day = order.created_at instanceof Date
      ? order.created_at.toISOString().slice(0, 10)
      : String(order.created_at).slice(0, 10);
    const point = byDate.get(day);
    if (!point) continue;
    point.orders += 1;
    if (
      (REVENUE_STATUSES as readonly string[]).includes(
        (order.status ?? "").toLowerCase(),
      )
    ) {
      point.revenueMmk += toNumber(order.total_mmk);
    }
  }
  return points;
}

/** Bar width as a 0–100 percentage of the largest value; 0 when all zero. */
export function barPercent(value: number, max: number): number {
  if (max <= 0 || value <= 0) return 0;
  return Math.max(2, Math.round((value / max) * 100));
}

/* ------------------------------------------------------------------ */
/* Demo data — sample rows only, always labelled in the UI.            */
/* ------------------------------------------------------------------ */

export const DEMO_LABEL = "Demo sample data — not your shop's numbers";

function daysAgoIso(days: number, hour: number, now: Date): string {
  const d = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  d.setUTCHours(hour, 15, 0, 0);
  return d.toISOString();
}

export function demoSellerRows(now: Date = new Date()): {
  conversations: ConversationRow[];
  aiUsage: AiUsageRow[];
  orders: OrderRow[];
} {
  const orders: OrderRow[] = [
    { items: [{ name: "Cotton Longyi", qty: 2, price_mmk: 18500 }], total_mmk: 40000, township: "Kamaryut", status: "shipped", created_at: daysAgoIso(1, 10, now) },
    { items: [{ name: "Thanaka Powder 100g", qty: 3, price_mmk: 6500 }], total_mmk: 22500, township: "Hlaing", status: "confirmed", created_at: daysAgoIso(2, 14, now) },
    { items: [{ name: "Cotton Longyi", qty: 1, price_mmk: 18500 }, { name: "Silk Scarf", qty: 1, price_mmk: 24000 }], total_mmk: 45500, township: "Kamaryut", status: "shipped", created_at: daysAgoIso(4, 9, now) },
    { items: [{ name: "Instant Tea Mix (30 pack)", qty: 5, price_mmk: 9000 }], total_mmk: 48000, township: "Insein", status: "confirmed", created_at: daysAgoIso(6, 16, now) },
    { items: [{ name: "Thanaka Powder 100g", qty: 2, price_mmk: 6500 }], total_mmk: 16000, township: "Sanchaung", status: "pending", created_at: daysAgoIso(8, 11, now) },
    { items: [{ name: "Silk Scarf", qty: 2, price_mmk: 24000 }], total_mmk: 51000, township: "Hlaing", status: "shipped", created_at: daysAgoIso(11, 13, now) },
    { items: [{ name: "Cotton Longyi", qty: 4, price_mmk: 18500 }], total_mmk: 77000, township: "Mayangone", status: "confirmed", created_at: daysAgoIso(15, 10, now) },
    { items: [{ name: "Instant Tea Mix (30 pack)", qty: 2, price_mmk: 9000 }], total_mmk: 21000, township: "Kamaryut", status: "cancelled", created_at: daysAgoIso(19, 15, now) },
  ];

  const conversations: ConversationRow[] = Array.from({ length: 26 }, (_, i) => ({
    id: `demo-conversation-${i + 1}`,
    created_at: daysAgoIso(i % 21, 8 + (i % 10), now),
  }));

  const aiUsage: AiUsageRow[] = Array.from({ length: 118 }, (_, i) => ({
    cost_mmk: 14,
    created_at: daysAgoIso(i % 21, 8 + (i % 11), now),
  }));

  return { conversations, aiUsage, orders };
}
