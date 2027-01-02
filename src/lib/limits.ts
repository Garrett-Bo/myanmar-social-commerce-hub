/**
 * Plan limit helpers for ShweShop.
 *
 * Pure functions only — no database access. Callers fetch the subscription
 * row (and current usage counts) and pass them in, so these helpers can be
 * used identically from server routes, client pages, and the AI reply path.
 *
 * Pricing shape (see src/lib/pricing.ts):
 *   base plan includes 1 channel connection, 1 seat (the owner),
 *   and 500 AI replies/month. Extra connections and seats are paid add-ons,
 *   recorded on the subscription as `paid_connections` / `paid_seats`
 *   (migration 008). Older rows may have those columns null — treat null as
 *   the included default of 1, never as 0 or unlimited.
 */

export const INCLUDED_CONNECTIONS = 1;
export const INCLUDED_SEATS = 1;

/** Days after the period end during which AI replies keep working. */
export const GRACE_DAYS = 3;

export interface SubscriptionLimits {
  status?: string | null;
  cycle?: string | null;
  base_included_channel?: string | null;
  trial_ends_at?: string | Date | null;
  current_period_end?: string | Date | null;
  paid_connections?: number | null;
  paid_seats?: number | null;
  /** Add-ons (extra connections/seats) are period-bound, never lifetime:
   *  they stop counting after this instant unless a renewal that charges
   *  for them extends it. Null on legacy rows = bound to period/trial end. */
  extras_expire_at?: string | Date | null;
  ai_paused?: boolean | null;
  grace_ends_at?: string | Date | null;
}

export type SubscriptionState =
  | 'missing' | 'trial' | 'active' | 'overdue_grace'
  | 'trial_expired' | 'expired' | 'paused' | 'cancelled';

export interface LimitCheck {
  allowed: boolean;
  /** Paid-for ceiling (includes the base plan's included unit). */
  limit: number;
  /** Units already in use (for seats: members + pending invitations). */
  used: number;
  remaining: number;
  reason: string | null;
}

function positiveInt(value: number | null | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
    return fallback;
  }
  return Math.floor(value);
}

/** Connections the shop has paid for. Defaults to the 1 included connection. */
export function paidConnections(
  subscription: SubscriptionLimits | null | undefined,
): number {
  return positiveInt(subscription?.paid_connections, INCLUDED_CONNECTIONS);
}

/** Seats the shop has paid for. Defaults to the 1 included owner seat. */
export function paidSeats(
  subscription: SubscriptionLimits | null | undefined,
): number {
  return positiveInt(subscription?.paid_seats, INCLUDED_SEATS);
}

function parseDateEarly(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Entitlement state at `now`. Fail-closed: a missing subscription row, an
 * expired trial, a paused/cancelled plan, or an active plan whose period
 * (plus grace) has ended grants NOTHING — no free 500 AI replies, no
 * included connection/seat. A valid trial and overdue-but-in-grace keep
 * working so a shop that pays a day late does not lose sales.
 */
export function subscriptionState(
  subscription: SubscriptionLimits | null | undefined,
  now: Date = new Date(),
): SubscriptionState {
  if (!subscription || !subscription.status) return 'missing';
  const status = subscription.status;
  if (status === 'cancelled' || status === 'canceled') return 'cancelled';
  if (status === 'paused') return 'paused';
  if (status === 'trial') {
    const end = parseDateEarly(subscription.trial_ends_at);
    return end && end.getTime() > now.getTime() ? 'trial' : 'trial_expired';
  }
  if (status === 'active' || status === 'past_due' || status === 'overdue') {
    const end = parseDateEarly(subscription.current_period_end);
    if (!end) return 'expired'; // active with no period end is not a paid plan
    if (end.getTime() > now.getTime()) return 'active';
    const grace = parseDateEarly(subscription.grace_ends_at)
      ?? new Date(end.getTime() + GRACE_DAYS * 24 * 60 * 60 * 1000);
    return grace.getTime() >= now.getTime() ? 'overdue_grace' : 'expired';
  }
  return 'expired';
}

export function isEntitled(
  subscription: SubscriptionLimits | null | undefined,
  now: Date = new Date(),
): boolean {
  const s = subscriptionState(subscription, now);
  return s === 'trial' || s === 'active' || s === 'overdue_grace';
}

export function entitlementReason(
  subscription: SubscriptionLimits | null | undefined,
  now: Date = new Date(),
): string | null {
  switch (subscriptionState(subscription, now)) {
    case 'trial': case 'active': case 'overdue_grace': return null;
    case 'missing': return 'This shop has no subscription yet. Pay for a plan on the Billing page first.';
    case 'trial_expired': return 'The free trial has ended. Pay for a plan on the Billing page to continue.';
    case 'paused': return 'This subscription is paused. Pay on the Billing page to reactivate.';
    case 'cancelled': return 'This subscription is cancelled. Pay on the Billing page to reactivate.';
    default: return 'Payment is overdue past the grace period. Pay on the Billing page to continue.';
  }
}

/** Stored extra units still inside their paid period at `now`. */
function extrasLive(
  subscription: SubscriptionLimits | null | undefined,
  now: Date,
): boolean {
  if (!isEntitled(subscription, now)) return false;
  const explicit = parseDateEarly(subscription?.extras_expire_at);
  if (explicit) return explicit.getTime() > now.getTime();
  // Legacy rows: extras were sold with the current period/trial, so they
  // are bound to that end (plus grace for an overdue active plan).
  const state = subscriptionState(subscription, now);
  if (state === 'trial') return true;
  const end = parseDateEarly(subscription?.current_period_end);
  if (!end) return false;
  if (state === 'overdue_grace') return true;
  return end.getTime() > now.getTime();
}

/** Connections usable right now (0 when not entitled). Pricing/renewal
 *  maths keeps using paidConnections() so expired extras are charged
 *  again on renewal instead of silently becoming free. */
export function effectiveConnections(
  subscription: SubscriptionLimits | null | undefined,
  now: Date = new Date(),
): number {
  if (!isEntitled(subscription, now)) return 0;
  return extrasLive(subscription, now)
    ? paidConnections(subscription) : INCLUDED_CONNECTIONS;
}

export function effectiveSeats(
  subscription: SubscriptionLimits | null | undefined,
  now: Date = new Date(),
): number {
  if (!isEntitled(subscription, now)) return 0;
  return extrasLive(subscription, now)
    ? paidSeats(subscription) : INCLUDED_SEATS;
}

function check(limit: number, used: number, unit: string): LimitCheck {
  const safeUsed = Math.max(0, Math.floor(used) || 0);
  const remaining = Math.max(0, limit - safeUsed);
  return {
    allowed: safeUsed < limit,
    limit,
    used: safeUsed,
    remaining,
    reason:
      safeUsed < limit
        ? null
        : `All ${limit} paid ${unit}${limit === 1 ? "" : "s"} are in use. ` +
          `Pay for an extra ${unit} on the Billing page to add another.`,
  };
}

/**
 * Can the shop connect another channel?
 * `currentConnections` should count live connections only
 * (exclude disconnected/revoked rows).
 */
export function canAddConnection(
  subscription: SubscriptionLimits | null | undefined,
  currentConnections: number,
  now: Date = new Date(),
): LimitCheck {
  const reason = entitlementReason(subscription, now);
  if (reason) {
    return { allowed: false, limit: 0, used: Math.max(0, currentConnections),
      remaining: 0, reason };
  }
  return check(effectiveConnections(subscription, now), currentConnections, "connection");
}

/**
 * Can the shop invite another person?
 * `membersAndPendingInvites` must count current shop_members PLUS pending,
 * unexpired invitations — an outstanding invite already reserves its seat,
 * otherwise a shop could invite past its paid limit and only find out at
 * accept time.
 */
export function canAddSeat(
  subscription: SubscriptionLimits | null | undefined,
  membersAndPendingInvites: number,
  now: Date = new Date(),
): LimitCheck {
  const reason = entitlementReason(subscription, now);
  if (reason) {
    return { allowed: false, limit: 0, used: Math.max(0, membersAndPendingInvites),
      remaining: 0, reason };
  }
  return check(effectiveSeats(subscription, now), membersAndPendingInvites, "seat");
}

function parseDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** When the grace window ends: explicit column, else period end + GRACE_DAYS. */
export function graceEndsAt(
  subscription: SubscriptionLimits | null | undefined,
): Date | null {
  const explicit = parseDate(subscription?.grace_ends_at);
  if (explicit) return explicit;
  const periodEnd = parseDate(subscription?.current_period_end);
  if (!periodEnd) return null;
  return new Date(periodEnd.getTime() + GRACE_DAYS * 24 * 60 * 60 * 1000);
}

/** Period has ended and payment is due (regardless of grace). */
export function isOverdue(
  subscription: SubscriptionLimits | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!subscription) return false;
  if (subscription.status === "past_due" || subscription.status === "overdue") {
    return true;
  }
  const periodEnd = parseDate(subscription.current_period_end);
  return periodEnd !== null && periodEnd.getTime() < now.getTime();
}

/** Overdue, but still inside the grace window. */
export function isInGrace(
  subscription: SubscriptionLimits | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!isOverdue(subscription, now)) return false;
  const graceEnd = graceEndsAt(subscription);
  return graceEnd !== null && graceEnd.getTime() >= now.getTime();
}

export type AiPauseReason =
  | "manual" | "overdue_past_grace" | "cancelled"
  | "trial_expired" | "no_subscription" | "paused" | null;

export interface AiPauseState {
  paused: boolean;
  reason: AiPauseReason;
  overdue: boolean;
  inGrace: boolean;
  graceEndsAt: Date | null;
}

/**
 * Should AI replies be paused for this shop right now?
 *
 * Paused when any of:
 *  - `ai_paused` was set manually (admin / abuse / cost cap), or
 *  - the subscription is cancelled, or
 *  - payment is overdue AND the grace window has run out.
 *
 * Overdue-but-in-grace keeps replying: a shop that pays a day late should
 * not lose sales in the meantime. Rules-based replies are unaffected either
 * way — this gate is for AI spend only. Never treat a missing subscription
 * row as unlimited AI; callers with no row should pass the shop's trial
 * defaults explicitly.
 */
export function aiPauseState(
  subscription: SubscriptionLimits | null | undefined,
  now: Date = new Date(),
): AiPauseState {
  const overdue = isOverdue(subscription, now);
  const inGrace = isInGrace(subscription, now);
  const graceEnd = graceEndsAt(subscription);

  if (subscription?.ai_paused) {
    return { paused: true, reason: "manual", overdue, inGrace, graceEndsAt: graceEnd };
  }
  if (subscription?.status === "cancelled" || subscription?.status === "canceled") {
    return { paused: true, reason: "cancelled", overdue, inGrace, graceEndsAt: graceEnd };
  }
  const state = subscriptionState(subscription, now);
  if (state === "missing") {
    return { paused: true, reason: "no_subscription", overdue, inGrace, graceEndsAt: graceEnd };
  }
  if (state === "trial_expired") {
    return { paused: true, reason: "trial_expired", overdue, inGrace, graceEndsAt: graceEnd };
  }
  if (state === "paused") {
    return { paused: true, reason: "paused", overdue, inGrace, graceEndsAt: graceEnd };
  }
  if (state === "expired") {
    return { paused: true, reason: "overdue_past_grace", overdue: true, inGrace: false, graceEndsAt: graceEnd };
  }
  if (overdue && !inGrace) {
    return {
      paused: true,
      reason: "overdue_past_grace",
      overdue,
      inGrace,
      graceEndsAt: graceEnd,
    };
  }
  return { paused: false, reason: null, overdue, inGrace, graceEndsAt: graceEnd };
}

/** Convenience boolean for the reply path. */
export function shouldPauseAi(
  subscription: SubscriptionLimits | null | undefined,
  now: Date = new Date(),
): boolean {
  return aiPauseState(subscription, now).paused;
}
