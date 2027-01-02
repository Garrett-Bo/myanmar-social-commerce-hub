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

export type BillingKind =
  | 'monthly'
  | 'annual'
  | 'ai_topup'
  | 'extra_connection'
  | 'extra_seat';

export interface BillingExpectation {
  kind: BillingKind;
  /** Exact MMK amount a claim for this kind must state. */
  expectedAmount: number;
  /** Units granted on approval (top-up packs; 1 for everything else). */
  quantity: number;
  /** Human-readable price breakdown for error messages / the billing form. */
  breakdown: string;
}

/**
 * Exact amount a billing claim must state, from the pricing above.
 *
 * Plan renewals cover everything the shop has paid for, not just the base:
 * monthly = base + 10,000 per extra connection + 5,000 per extra seat;
 * annual = base annual (pay 10, get 12) with the same pay-10-get-12
 * applied to extra connections/seats. Extra connection/seat claims grant
 * exactly one unit on approval, so they must state exactly one unit's
 * monthly price. AI top-ups are packs: exactly 10,000 per 500 replies,
 * no annual discount; `packs` defaults to 1.
 */
export function expectedBillingAmount(
  kind: BillingKind,
  opts: { paidConnections?: number | null; paidSeats?: number | null; packs?: number } = {},
): BillingExpectation {
  const extraConnections = Math.max(0, Math.floor(opts.paidConnections ?? 1) - 1);
  const extraSeats = Math.max(0, Math.floor(opts.paidSeats ?? 1) - 1);
  switch (kind) {
    case 'monthly': {
      const expectedAmount =
        PRICING.baseMonthly +
        extraConnections * PRICING.extraConnectionMonthly +
        extraSeats * PRICING.staffSeatMonthly;
      return {
        kind, expectedAmount, quantity: 1,
        breakdown:
          `base ${fmtMmk(PRICING.baseMonthly)}/month` +
          (extraConnections ? ` + ${extraConnections} extra connection(s) ${fmtMmk(extraConnections * PRICING.extraConnectionMonthly)}` : '') +
          (extraSeats ? ` + ${extraSeats} extra seat(s) ${fmtMmk(extraSeats * PRICING.staffSeatMonthly)}` : ''),
      };
    }
    case 'annual': {
      // Pay 10 months, get 12 — for the base and for extras alike.
      const extraConnectionAnnual = PRICING.extraConnectionMonthly * 10;
      const extraSeatAnnual = PRICING.staffSeatMonthly * 10;
      const expectedAmount =
        PRICING.baseAnnual +
        extraConnections * extraConnectionAnnual +
        extraSeats * extraSeatAnnual;
      return {
        kind, expectedAmount, quantity: 1,
        breakdown:
          `base ${fmtMmk(PRICING.baseAnnual)}/year` +
          (extraConnections ? ` + ${extraConnections} extra connection(s) ${fmtMmk(extraConnections * extraConnectionAnnual)}` : '') +
          (extraSeats ? ` + ${extraSeats} extra seat(s) ${fmtMmk(extraSeats * extraSeatAnnual)}` : ''),
      };
    }
    case 'extra_connection':
      return {
        kind, expectedAmount: PRICING.extraConnectionMonthly, quantity: 1,
        breakdown: `1 extra connection at ${fmtMmk(PRICING.extraConnectionMonthly)}/month`,
      };
    case 'extra_seat':
      return {
        kind, expectedAmount: PRICING.staffSeatMonthly, quantity: 1,
        breakdown: `1 extra staff seat at ${fmtMmk(PRICING.staffSeatMonthly)}/month`,
      };
    case 'ai_topup': {
      const packs = Math.max(1, Math.floor(opts.packs ?? 1) || 1);
      return {
        kind, expectedAmount: packs * PRICING.topupPrice, quantity: packs,
        breakdown: `${packs} AI top-up pack(s) (${packs * PRICING.topupReplies} replies) at ${fmtMmk(PRICING.topupPrice)} per ${PRICING.topupReplies} replies`,
      };
    }
    default:
      throw new Error(`Unknown billing kind: ${String(kind)}`);
  }
}

export type BillingAmountValidation =
  | { ok: true; expectation: BillingExpectation }
  | { ok: false; expectation: BillingExpectation; error: string };

/**
 * Validate a claimed amount before a pending billing_request is created.
 * Exact match only: underpayment must not grant the entitlement, and
 * overpayment would be money taken for nothing extra (approval grants by
 * kind/packs). For top-ups without an explicit pack count, any exact
 * multiple of the pack price is accepted and the pack count is derived.
 */
export function validateBillingAmount(
  kind: BillingKind,
  amount: number,
  opts: { paidConnections?: number | null; paidSeats?: number | null; packs?: number } = {},
): BillingAmountValidation {
  if (kind === 'ai_topup' && opts.packs === undefined &&
      Number.isInteger(amount) && amount > 0 && amount % PRICING.topupPrice === 0) {
    return { ok: true, expectation: expectedBillingAmount(kind, { packs: amount / PRICING.topupPrice }) };
  }
  const expectation = expectedBillingAmount(
    kind,
    kind === 'ai_topup' && opts.packs === undefined
      ? { packs: Math.max(1, Math.round(amount / PRICING.topupPrice)) }
      : opts,
  );
  if (amount === expectation.expectedAmount) return { ok: true, expectation };
  return {
    ok: false,
    expectation,
    error:
      `Amount does not match the price for this payment. Expected exactly ` +
      `${fmtMmk(expectation.expectedAmount)} (${expectation.breakdown}), ` +
      `but you submitted ${fmtMmk(amount)}. ` +
      `Check the amount on your payment slip and submit again — ` +
      `if you paid a different amount, contact us instead of resubmitting.`,
  };
}
