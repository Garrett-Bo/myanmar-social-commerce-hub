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
  current_period_end?: string | Date | null;
  paid_connections?: number | null;
  paid_seats?: number | null;
  ai_paused?: boolean | null;
  grace_ends_at?: string | Date | null;
}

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
): LimitCheck {
  return check(paidConnections(subscription), currentConnections, "connection");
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
): LimitCheck {
  return check(paidSeats(subscription), membersAndPendingInvites, "seat");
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

export type AiPauseReason = "manual" | "overdue_past_grace" | "cancelled" | null;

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
