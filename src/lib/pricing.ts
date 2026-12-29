/** ShweShop pricing — accepted by Bo 2026-12-29. All amounts MMK. */
export const PRICING = {
  baseMonthly: 30_000,
  baseAnnual: 300_000, // pay 10 months, get 12
  includedChannel: ['tiktok', 'viber'] as const, // one of these included in base
  extraConnectionMonthly: 10_000, // Messenger, Telegram, or any extra connection
  staffSeatMonthly: 5_000, // owner seat included
  includedAiRepliesPerMonth: 500,
  topupReplies: 500,
  topupPrice: 10_000, // no annual discount on top-ups
} as const;

export type Channel = 'tiktok' | 'viber' | 'messenger' | 'telegram';

export interface BillableShop {
  cycle: 'monthly' | 'annual';
  baseIncludedChannel: 'tiktok' | 'viber';
  connections: Channel[]; // active connections
  seats: number; // total members incl. owner
}

/**
 * Monthly-equivalent price. Examples:
 * - TikTok only, owner only: 30,000
 * - TikTok + Messenger, 2 seats: 30,000 + 10,000 + 5,000 = 45,000
 * - Viber + Messenger + Telegram, 4 seats, annual base:
 *   25,000 (300k/12) + 20,000 + 15,000 = 60,000/mo equivalent
 */
export function calculateMonthly(shop: BillableShop) {
  const base = shop.cycle === 'annual' ? PRICING.baseAnnual / 12 : PRICING.baseMonthly;
  const extraConnections = shop.connections.filter((c) => c !== shop.baseIncludedChannel).length;
  const extraSeats = Math.max(0, shop.seats - 1);
  const connections = extraConnections * PRICING.extraConnectionMonthly;
  const seats = extraSeats * PRICING.staffSeatMonthly;
  return { base, connections, seats, total: base + connections + seats };
}

export function aiAllowance(usedThisMonth: number, topupRepliesGranted: number) {
  const total = PRICING.includedAiRepliesPerMonth + topupRepliesGranted;
  return { total, used: usedThisMonth, remaining: Math.max(0, total - usedThisMonth) };
}

export const fmtMmk = (n: number) => `${Math.round(n).toLocaleString('en-US')} MMK`;
