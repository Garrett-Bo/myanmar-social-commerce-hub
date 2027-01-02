import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/admin";
import { AuthError, requireAdmin } from "@/lib/auth/require";
import type { PoolClient } from "pg";
import { isDbConfigured, query, queryOne, withTransaction } from "@/lib/db/postgres";
import { PRICING, validateBillingAmount } from "@/lib/pricing";
import { isEntitled, paidConnections, paidSeats, type SubscriptionLimits } from "@/lib/limits";
import { readJsonOrNull } from "@/lib/http/request";

/**
 * Admin review of billing payment requests (slip data submitted by shops).
 * Admin-only: requireAdmin() (session + ADMIN_EMAILS); demo mode (no
 * DATABASE_URL) returns 503 and stores nothing.
 *
 * GET   pending requests, oldest first, with shop name.
 * POST  { requestId, action: "approve" | "reject", reason? }
 *
 * Approve runs in ONE transaction: claim the request (pending -> approved,
 * so two admins cannot double-credit), record a payments row, and apply
 * the entitlement by kind:
 *        monthly / annual   extend current_period_end, status active,
 *                           clear ai_paused + grace
 *        extra_connection   paid_connections + 1
 *        extra_seat         paid_seats + 1
 *        ai_topup           ai_topups row (500 replies per 10,000 MMK)
 * Any failure rolls the whole approval back to pending.
 *
 * Approve first re-checks the amount for fixed-price kinds (extra
 * connection/seat, AI top-up packs) and the base-price floor for plans,
 * so a legacy pending request claimed before amount validation existed
 * cannot grant an entitlement underpaid. Plan totals are validated at
 * claim time (paid extras can change between claim and approval).
 *
 * Reject: status -> rejected with a reason the shop can see on /billing,
 * plus an audit entry. The txn ID is then free for a corrected resubmission.
 */

export const dynamic = "force-dynamic";

type BillingKind =
  | "monthly"
  | "annual"
  | "ai_topup"
  | "extra_connection"
  | "extra_seat";

interface BillingRequestRow {
  id: string;
  shop_id: string;
  kind: BillingKind;
  amount_mmk: number;
  method: string;
  txn_id: string;
  sender_name: string | null;
  sender_phone: string | null;
  status: string;
  created_at: string | Date;
  [key: string]: unknown;
}

function addMonths(date: Date, months: number): Date {
  const next = new Date(date);
  next.setMonth(next.getMonth() + months);
  return next;
}

/** Admin email, or a NextResponse error to return as-is. */
async function requireAdminActor(): Promise<string | NextResponse> {
  if (!isDbConfigured()) {
    return NextResponse.json(
      { error: "Demo mode: billing review needs a configured database.", demo: true },
      { status: 503 },
    );
  }
  try {
    const user = await requireAdmin();
    return user.email;
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: "Admin access required." }, { status: err.status });
    }
    throw err;
  }
}

const REQUEST_COLUMNS =
  "br.id, br.shop_id, br.kind, br.amount_mmk, br.method, br.txn_id, br.sender_name, br.sender_phone, br.slip_data, br.status, br.reviewed_by, br.reviewed_at, br.reject_reason, br.created_at";

export async function GET() {
  const actor = await requireAdminActor();
  if (actor instanceof NextResponse) return actor;
  await query(
    `UPDATE billing_requests SET status = 'expired'
      WHERE status = 'pending'
        AND COALESCE(expires_at, created_at + interval '7 days') <= now()`,
  ).catch(() => undefined);

  try {
    const rows = await query<BillingRequestRow & { shop_name: string }>(
      `SELECT ${REQUEST_COLUMNS}, s.name AS shop_name
         FROM billing_requests br
         JOIN shops s ON s.id = br.shop_id
        WHERE br.status = 'pending'
        ORDER BY br.created_at ASC
        LIMIT 100`,
    );
    // Preserve the previous response shape: shops: { name }.
    const requests = rows.map(({ shop_name, ...row }) => ({
      ...row,
      shops: { name: shop_name },
    }));
    return NextResponse.json({ requests });
  } catch {
    return NextResponse.json(
      { error: "Could not load pending billing requests." },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  const actor = await requireAdminActor();
  if (actor instanceof NextResponse) return actor;
  const actorEmail = actor;

  const body = await readJsonOrNull(request, 16 * 1024);
  if (!body) {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const requestId = String(body.requestId ?? body.request_id ?? "").trim();
  const action = String(body.action ?? "").trim();
  const reason = String(body.reason ?? "").trim();

  if (!requestId || (action !== "approve" && action !== "reject")) {
    return NextResponse.json(
      { error: 'Provide requestId and action "approve" or "reject".' },
      { status: 400 },
    );
  }
  if (action === "reject" && !reason) {
    return NextResponse.json(
      { error: "A reason is required when rejecting, so the shop knows what to fix." },
      { status: 400 },
    );
  }

  const reviewedAt = new Date();

  if (action === "reject") {
    const rejected = await withTransaction(async (client) => {
      const { rows } = await client.query<BillingRequestRow>(
        `UPDATE billing_requests
            SET status = 'rejected', reject_reason = $2,
                reviewed_by = $3, reviewed_at = $4
          WHERE id = $1 AND status = 'pending'
          RETURNING id, shop_id, kind, amount_mmk, method, txn_id, status`,
        [requestId, reason, actorEmail, reviewedAt],
      );
      return rows[0] ?? null;
    }).catch(() => null);
    if (!rejected) {
      return NextResponse.json(
        { error: "Billing request not found or already reviewed." },
        { status: 409 },
      );
    }
    await safeAudit(actorEmail, "billing.reject", rejected, { reason });
    return NextResponse.json({ ok: true, status: "rejected" });
  }

  // --- Approve: recalculate + claim + payment + entitlement, one txn. ---
  // The amount is re-validated INSIDE the transaction against the
  // subscription as it stands at approval time: extras added between
  // claim and approval are charged, so a renewal cannot renew extras
  // underpaid. Extra connection/seat approval requires a valid trial or
  // paid plan and never mints/extends a plan by itself.
  try {
    const result = await withTransaction(async (client) => {
      const { rows: reqRows } = await client.query<BillingRequestRow & {
        expires_at: string | Date | null;
      }>(
        `SELECT id, shop_id, kind, amount_mmk, method, txn_id, sender_name,
                sender_phone, status, created_at, expires_at
           FROM billing_requests WHERE id = $1 FOR UPDATE`,
        [requestId],
      );
      const pending = reqRows[0];
      if (!pending || pending.status !== "pending") return null;
      const expiresAt = pending.expires_at
        ? new Date(pending.expires_at)
        : new Date(new Date(pending.created_at).getTime() + 7 * 24 * 60 * 60 * 1000);
      if (expiresAt.getTime() <= Date.now()) {
        await client.query(
          `UPDATE billing_requests SET status = 'expired' WHERE id = $1`,
          [requestId]);
        throw new BillingApprovalError(410,
          "This payment claim has expired (7 days). Ask the shop to resubmit.");
      }
      // An approved txn anywhere (or a confirmed slip in another shop)
      // can never be approved again for a different shop.
      const dup = await client.query<{ claimed: boolean }>(
        `SELECT (
           EXISTS (SELECT 1 FROM billing_requests
                    WHERE id <> $1 AND method = $2
                      AND lower(txn_id) = lower($3) AND status = 'approved')
           OR EXISTS (SELECT 1 FROM payment_slips
                       WHERE shop_id <> $4 AND lower(transaction_id) = lower($3)
                         AND status = 'confirmed')
         ) AS claimed`,
        [pending.id, pending.method, pending.txn_id, pending.shop_id]);
      if (dup.rows[0]?.claimed) {
        throw new BillingApprovalError(409,
          "This transaction ID was already approved/confirmed for another shop. " +
          "Verify the receiving account record before rejecting this claim.");
      }
      const { rows: subRows } = await client.query<SubscriptionLimits & {
        shop_id: string;
      }>(
        `SELECT shop_id, status, cycle, base_included_channel, trial_ends_at,
                current_period_end, paid_connections, paid_seats,
                extras_expire_at, ai_paused, grace_ends_at
           FROM shop_subscriptions WHERE shop_id = $1 FOR UPDATE`,
        [pending.shop_id]);
      const subscription = subRows[0] ?? null;

      const validation = validateBillingAmount(pending.kind, pending.amount_mmk, {
        paidConnections: paidConnections(subscription),
        paidSeats: paidSeats(subscription),
      });
      if (!validation.ok) {
        throw new BillingApprovalError(422,
          `Claimed amount ${pending.amount_mmk.toLocaleString("en-US")} MMK does not ` +
          `match pricing at approval time (expected exactly ` +
          `${validation.expectation.expectedAmount.toLocaleString("en-US")} MMK: ` +
          `${validation.expectation.breakdown}). Extras may have changed since ` +
          `the claim was submitted. Reject it and ask the shop to resubmit.`,
          validation.expectation.expectedAmount);
      }
      if ((pending.kind === "extra_connection" || pending.kind === "extra_seat")
          && !isEntitled(subscription)) {
        throw new BillingApprovalError(422,
          "Extra connections/seats need a valid trial or paid plan first. " +
          "Approving this alone would create a plan the shop did not pay for. " +
          "Ask the shop to pay the base plan, then resubmit.");
      }

      const { rows: claimedRows } = await client.query<BillingRequestRow>(
        `UPDATE billing_requests
            SET status = 'approved', reject_reason = $2,
                reviewed_by = $3, reviewed_at = $4
          WHERE id = $1 AND status = 'pending'
          RETURNING id, shop_id, kind, amount_mmk, method, txn_id,
                    sender_name, sender_phone, status, created_at`,
        [requestId, reason || null, actorEmail, reviewedAt],
      );
      const billingRequest = claimedRows[0];
      if (!billingRequest) return null;

      const paymentMethod = ["kpay", "wavepay"].includes(billingRequest.method)
        ? billingRequest.method : "cash";
      await client.query(
        `INSERT INTO payments (shop_id, amount_mmk, method, status, period, note)
         VALUES ($1, $2, $3, 'paid', $4, $5)`,
        [billingRequest.shop_id, billingRequest.amount_mmk, paymentMethod,
         billingRequest.kind,
         `txn ${billingRequest.txn_id} req ${billingRequest.id} method ${billingRequest.method}`],
      );
      const entitlement = await applyEntitlement(client, billingRequest, subscription);
      return { billingRequest, entitlement };
    });

    if (!result) {
      return NextResponse.json(
        { error: "Billing request not found or already reviewed." },
        { status: 409 },
      );
    }
    await safeAudit(actorEmail, "billing.approve", result.billingRequest, result.entitlement);
    return NextResponse.json({ ok: true, status: "approved", entitlement: result.entitlement });
  } catch (error) {
    if (error instanceof BillingApprovalError) {
      return NextResponse.json(
        { error: error.message,
          ...(error.expectedAmount ? { expectedAmount: error.expectedAmount } : {}) },
        { status: error.status },
      );
    }
    console.error("Billing approval failed:", error);
    return NextResponse.json(
      { error: "Approval failed and was rolled back to pending. Please try again." },
      { status: 500 },
    );
  }
}

class BillingApprovalError extends Error {
  status: number;
  expectedAmount?: number;
  constructor(status: number, message: string, expectedAmount?: number) {
    super(message);
    this.status = status;
    this.expectedAmount = expectedAmount;
  }
}

type TxClient = PoolClient;

async function applyEntitlement(
  client: TxClient,
  billingRequest: BillingRequestRow,
  subscription: (SubscriptionLimits & { shop_id: string }) | null,
): Promise<Record<string, unknown>> {
  const { shop_id: shopId, kind, amount_mmk: amount } = billingRequest;
  const now = new Date();

  if (kind === "ai_topup") {
    const packs = Math.max(1, Math.floor(amount / PRICING.topupPrice));
    const replies = packs * PRICING.topupReplies;
    await client.query(
      `INSERT INTO ai_topups (shop_id, replies, amount_mmk, granted_by)
       VALUES ($1, $2, $3, 'billing_request')`,
      [shopId, replies, amount],
    );
    // A top-up alone never activates a plan; balance is usable once the
    // shop has a valid trial/paid subscription.
    return { kind, repliesGranted: replies };
  }

  if (kind === "extra_connection" || kind === "extra_seat") {
    // Period-bound add-on: count +1 until the current trial/period end
    // (annual plans: one month, matching the 10,000/5,000 monthly price;
    // a later annual renewal charges extras for the year). Status and
    // period are NOT changed — no free plan mint.
    if (!subscription || !isEntitled(subscription, now)) {
      throw new BillingApprovalError(422,
        "Extra connections/seats need a valid trial or paid plan first.");
    }
    const periodEnd = subscription.status === "trial"
      ? new Date(subscription.trial_ends_at as string)
      : new Date(subscription.current_period_end as string);
    const oneMonth = addMonths(now, 1);
    const extrasExpireAt = subscription.cycle === "annual" && periodEnd > oneMonth
      ? oneMonth : periodEnd;
    const connections = paidConnections(subscription)
      + (kind === "extra_connection" ? 1 : 0);
    const seats = paidSeats(subscription) + (kind === "extra_seat" ? 1 : 0);
    await client.query(
      `UPDATE shop_subscriptions
          SET paid_connections = $2, paid_seats = $3, extras_expire_at = $4
        WHERE shop_id = $1`,
      [shopId, connections, seats, extrasExpireAt],
    );
    return { kind, status: subscription.status, cycle: subscription.cycle,
      paid_connections: connections, paid_seats: seats,
      extras_expire_at: extrasExpireAt.toISOString() };
  }

  // monthly / annual: exact amount (incl. current extras) was validated
  // above. Extend from period end when still future; extras paid in
  // this renewal stay live until the new period end.
  const currentEnd = subscription?.current_period_end
    ? new Date(subscription.current_period_end) : null;
  const base = currentEnd && currentEnd > now ? currentEnd : now;
  const periodEnd = addMonths(base, kind === "annual" ? 12 : 1);
  const connections = paidConnections(subscription);
  const seats = paidSeats(subscription);
  await client.query(
    `INSERT INTO shop_subscriptions
       (shop_id, status, cycle, base_included_channel, current_period_end,
        paid_connections, paid_seats, extras_expire_at, ai_paused, grace_ends_at)
     VALUES ($1, 'active', $2, $3, $4, $5, $6, $4, false, NULL)
     ON CONFLICT (shop_id) DO UPDATE SET
       status = 'active', cycle = EXCLUDED.cycle,
       current_period_end = EXCLUDED.current_period_end,
       paid_connections = EXCLUDED.paid_connections,
       paid_seats = EXCLUDED.paid_seats,
       extras_expire_at = EXCLUDED.extras_expire_at,
       ai_paused = false, grace_ends_at = NULL`,
    [shopId, kind, subscription?.base_included_channel ?? "tiktok",
     periodEnd, connections, seats],
  );
  return {
    kind, subscriptionId: shopId,
    ...(subscription ? {} : { created: true }),
    status: "active", cycle: kind,
    current_period_end: periodEnd.toISOString(),
    paid_connections: connections, paid_seats: seats,
    extras_expire_at: periodEnd.toISOString(),
  };
}

async function safeAudit(
  actorEmail: string,
  action: string,
  billingRequest: BillingRequestRow,
  metadata: Record<string, unknown>,
): Promise<void> {
  try {
    await audit(actorEmail, action, billingRequest.shop_id, {
      billingRequestId: billingRequest.id,
      kind: billingRequest.kind,
      amount_mmk: billingRequest.amount_mmk,
      method: billingRequest.method,
      txnId: billingRequest.txn_id,
      ...metadata,
    });
  } catch {
    // Audit failure must not undo a completed billing decision; the
    // payments row and reviewed_by/at on the request remain as evidence.
  }
}
