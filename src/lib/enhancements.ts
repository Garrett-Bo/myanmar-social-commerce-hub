/**
 * Pure helpers for enhancements 19-34. No DB, no React, no server-only:
 * unit-tested with node:test (tests/unit/enhancements.test.ts) and shared
 * by API routes and client pages so rules cannot drift between them.
 */

export interface PageParams { limit: number; offset: number }

/** Clamp limit/offset from query strings. Default 50, max 200. */
export function parsePageParams(
  params: URLSearchParams, defaultLimit = 50, maxLimit = 200,
): PageParams {
  const rawLimit = Number(params.get('limit'));
  const rawOffset = Number(params.get('offset'));
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(maxLimit, Math.floor(rawLimit)) : defaultLimit;
  const offset = Number.isFinite(rawOffset) && rawOffset > 0
    ? Math.floor(rawOffset) : 0;
  return { limit, offset };
}

export function pageMeta(total: number, page: PageParams) {
  return {
    total, limit: page.limit, offset: page.offset,
    hasMore: page.offset + page.limit < total,
    nextOffset: page.offset + page.limit < total ? page.offset + page.limit : null,
  };
}

/** RFC-4180-ish CSV cell: quote when needed, double inner quotes,
 *  neutralise spreadsheet formula injection (=, +, -, @, tab, CR). */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export type OrderStatus =
  | 'pending_slip' | 'pending_approval' | 'confirmed' | 'shipped'
  | 'delivered' | 'returned' | 'cancelled';

/** Allowed forward transitions. 'confirmed' still runs confirm_order()
 *  (stock decrement) in the data layer; this only gates the status graph.
 *  Cancel is allowed before shipping; returned only after shipped/delivered. */
export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending_slip: ['pending_approval', 'confirmed', 'cancelled'],
  pending_approval: ['pending_slip', 'confirmed', 'cancelled'],
  confirmed: ['shipped', 'cancelled'],
  shipped: ['delivered', 'returned'],
  delivered: ['returned'],
  returned: [],
  cancelled: [],
};

export function canTransitionOrder(from: string, to: string): boolean {
  if (from === to) return true;
  const allowed = ORDER_TRANSITIONS[from as OrderStatus];
  return Boolean(allowed && allowed.includes(to as OrderStatus));
}

/** Money/owner decisions stay owner-only (PR A rule, extended). */
export function orderStatusNeedsOwner(to: string): boolean {
  return to === 'confirmed' || to === 'cancelled' || to === 'returned';
}

/** Bulk status is deliberately narrow: packing/delivery steps only.
 *  Confirm/cancel/return/refund stay one-by-one owner decisions. */
export function bulkStatusAllowed(to: string): boolean {
  return to === 'shipped' || to === 'delivered';
}

export interface SlipBalance {
  orderTotalMmk: number;
  confirmedPaidMmk: number;
  pendingMmk: number;
  balanceDueMmk: number;
  overpaidMmk: number;
  state: 'unpaid' | 'partial' | 'paid' | 'overpaid';
}

/** Partial / overpayment maths over CONFIRMED slips only. Pending slips
 *  are shown separately and never count as paid. */
export function slipBalance(
  orderTotalMmk: number,
  slips: { amountMmk?: number | null; status: string }[],
): SlipBalance {
  const total = Math.max(0, Math.round(orderTotalMmk || 0));
  let confirmed = 0; let pending = 0;
  for (const s of slips) {
    const amt = Math.max(0, Math.round(Number(s.amountMmk) || 0));
    if (s.status === 'confirmed') confirmed += amt;
    else if (s.status === 'pending') pending += amt;
  }
  const balanceDueMmk = Math.max(0, total - confirmed);
  const overpaidMmk = Math.max(0, confirmed - total);
  const state = overpaidMmk > 0 ? 'overpaid'
    : confirmed >= total && total > 0 ? 'paid'
    : confirmed > 0 ? 'partial' : 'unpaid';
  return {
    orderTotalMmk: total, confirmedPaidMmk: confirmed, pendingMmk: pending,
    balanceDueMmk, overpaidMmk, state,
  };
}

export interface OnboardingState {
  hasCatalog: boolean; hasDelivery: boolean; hasChannel: boolean;
  hasPayment: boolean; hasTestOrder: boolean;
}

export function onboardingProgress(s: OnboardingState) {
  const steps = [
    { key: 'catalog', label: 'Add products to your catalog', done: s.hasCatalog, href: '/catalog' },
    { key: 'delivery', label: 'Set delivery fees by township', done: s.hasDelivery, href: '/settings' },
    { key: 'channel', label: 'Connect TikTok, Viber, Messenger or Telegram', done: s.hasChannel, href: '/settings' },
    { key: 'payment', label: 'Add KPay / WavePay payment details', done: s.hasPayment, href: '/settings' },
    { key: 'test_order', label: 'Place a test order', done: s.hasTestOrder, href: '/orders' },
  ];
  const done = steps.filter((x) => x.done).length;
  return { steps, done, total: steps.length, complete: done === steps.length };
}

/** Percent change for analytics compare; null when previous is 0. */
export function percentChange(current: number, previous: number): number | null {
  if (!previous) return current ? null : 0;
  return ((current - previous) / Math.abs(previous)) * 100;
}

export function isLowStock(stockQuantity: number, threshold = 5, archived = false): boolean {
  return !archived && stockQuantity <= Math.max(0, threshold);
}

/** Normalise a tags input (array or comma string) to <=20 short tags. */
export function normalizeTags(input: unknown): string[] {
  const raw = Array.isArray(input) ? input
    : typeof input === 'string' ? input.split(',') : [];
  const seen = new Set<string>(); const out: string[] = [];
  for (const t of raw) {
    const tag = String(t).trim().slice(0, 40);
    if (tag && !seen.has(tag.toLowerCase())) {
      seen.add(tag.toLowerCase()); out.push(tag);
      if (out.length >= 20) break;
    }
  }
  return out;
}

/** Exact-amount slip match, no tolerance (shared client/server/tests). */
export function matchSlipAmount(
  amountMmk: number | null | undefined, orderTotalMmk: number | null | undefined,
): 'matched' | 'mismatch' | 'manual_review' {
  if (!amountMmk || !orderTotalMmk) return 'manual_review';
  return Math.round(amountMmk) === Math.round(orderTotalMmk) ? 'matched' : 'mismatch';
}
