import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/admin";
import { AuthError, requireAdmin } from "@/lib/auth/require";
import type { PoolClient } from "pg";
import { isDbConfigured, query, queryOne, withTransaction } from "@/lib/db/postgres";
import { PRICING, validateBillingAmount } from "@/lib/pricing";
import { paidConnections, paidSeats } from "@/lib/limits";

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

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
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

  // --- Approve: amount guard, then claim + payment + entitlement. ---
  const pending = await queryOne<BillingRequestRow>(
    `SELECT id, shop_id, kind, amount_mmk, method, txn_id, sender_name,
            sender_phone, status, created_at
       FROM billing_requests WHERE id = $1 AND status = 'pending'`,
    [requestId],
  );
  if (!pending) {
    return NextResponse.json(
      { error: "Billing request not found or already reviewed." },
      { status: 409 },
    );
  }
  const amountOk =
    pending.kind === "monthly"
      ? pending.amount_mmk >= PRICING.baseMonthly
      : pending.kind === "annual"
        ? pending.amount_mmk >= PRICING.baseAnnual
        : validateBillingAmount(pending.kind, pending.amount_mmk).ok;
  if (!amountOk) {
    const expected =
      pending.kind === "monthly" ? PRICING.baseMonthly
      : pending.kind === "annual" ? PRICING.baseAnnual
      : validateBillingAmount(pending.kind, pending.amount_mmk).expectation.expectedAmount;
    return NextResponse.json(
      {
        error:
          `Claimed amount ${pending.amount_mmk.toLocaleString("en-US")} MMK does not ` +
          `match pricing for ${pending.kind} (expected ${expected.toLocaleString("en-US")} MMK` +
          `${pending.kind === "monthly" || pending.kind === "annual" ? " or more incl. paid extras" : ""}). ` +
          `Reject it and ask the shop to resubmit with the correct amount.`,
        expectedAmount: expected,
      },
      { status: 422 },
    );
  }

  // --- Claim + payment + entitlement in one transaction. ---
  try {
    const result = await withTransaction(async (client) => {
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

      // payments.method only allows kpay/wavepay/cash; other billing
      // methods (ayapay/bank/other) are recorded as cash with the real
      // method kept in the note and on the billing request itself.
      const paymentMethod = ["kpay", "wavepay"].includes(billingRequest.method)
        ? billingRequest.method
        : "cash";
      await client.query(
        `INSERT INTO payments (shop_id, amount_mmk, method, status, period, note)
         VALUES ($1, $2, $3, 'paid', $4, $5)`,
        [
          billingRequest.shop_id, billingRequest.amount_mmk, paymentMethod,
          billingRequest.kind,
          `txn ${billingRequest.txn_id} req ${billingRequest.id} method ${billingRequest.method}`,
        ],
      );

      const entitlement = await applyEntitlement(client, billingRequest);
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
    // Transaction rolled back: the request is still pending and no payment
    // or entitlement was recorded.
    console.error("Billing approval failed:", error);
    return NextResponse.json(
      { error: "Approval failed and was rolled back to pending. Please try again." },
      { status: 500 },
    );
  }
}

type TxClient = PoolClient;

async function applyEntitlement(
  client: TxClient,
  billingRequest: BillingRequestRow,
): Promise<Record<string, unknown>> {
  const { shop_id: shopId, kind, amount_mmk: amount } = billingRequest;

  if (kind === "ai_topup") {
    const packs = Math.max(1, Math.floor(amount / PRICING.topupPrice));
    const replies = packs * PRICING.topupReplies;
    await client.query(
      `INSERT INTO ai_topups (shop_id, replies, amount_mmk, granted_by)
       VALUES ($1, $2, $3, 'billing_request')`,
      [shopId, replies, amount],
    );
    return { kind, repliesGranted: replies };
  }

  const { rows: subRows } = await client.query<{
    shop_id: string;
    status: string;
    cycle: string;
    current_period_end: string | Date | null;
    paid_connections: number | null;
    paid_seats: number | null;
    ai_paused: boolean | null;
    grace_ends_at: string | Date | null;
  }>(
    `SELECT shop_id, status, cycle, current_period_end, paid_connections,
            paid_seats, ai_paused, grace_ends_at
       FROM shop_subscriptions
      WHERE shop_id = $1
      FOR UPDATE`,
    [shopId],
  );
  const subscription = subRows[0] ?? null;

  const now = new Date();
  const patch: {
    cycle?: string;
    current_period_end?: Date;
    ai_paused?: boolean;
    grace_ends_at?: Date | null;
    paid_connections?: number;
    paid_seats?: number;
  } = {};

  if (kind === "monthly" || kind === "annual") {
    // Extend from the current period end when it is still in the future so
    // early renewal does not eat paid days; otherwise start from today.
    const currentEnd = subscription?.current_period_end
      ? new Date(subscription.current_period_end)
      : null;
    const base = currentEnd && currentEnd > now ? currentEnd : now;
    patch.cycle = kind;
    patch.current_period_end = addMonths(base, kind === "annual" ? 12 : 1);
    patch.ai_paused = false;
    patch.grace_ends_at = null;
  } else if (kind === "extra_connection") {
    patch.paid_connections = paidConnections(subscription) + 1;
  } else if (kind === "extra_seat") {
    patch.paid_seats = paidSeats(subscription) + 1;
  }

  const cycle = patch.cycle ?? subscription?.cycle ?? "monthly";
  const periodEnd = patch.current_period_end
    ?? (subscription?.current_period_end ? new Date(subscription.current_period_end) : null)
    ?? addMonths(now, kind === "annual" ? 12 : 1);
  const connections = patch.paid_connections ?? paidConnections(subscription);
  const seats = patch.paid_seats ?? paidSeats(subscription);

  await client.query(
    `INSERT INTO shop_subscriptions
       (shop_id, status, cycle, current_period_end, paid_connections,
        paid_seats, ai_paused, grace_ends_at)
     VALUES ($1, 'active', $2, $3, $4, $5, $6, $7)
     ON CONFLICT (shop_id) DO UPDATE SET
       status = 'active', cycle = EXCLUDED.cycle,
       current_period_end = EXCLUDED.current_period_end,
       paid_connections = EXCLUDED.paid_connections,
       paid_seats = EXCLUDED.paid_seats,
       ai_paused = EXCLUDED.ai_paused,
       grace_ends_at = EXCLUDED.grace_ends_at`,
    [
      shopId, cycle, periodEnd, connections, seats,
      patch.ai_paused ?? subscription?.ai_paused ?? false,
      patch.grace_ends_at !== undefined
        ? patch.grace_ends_at
        : subscription?.grace_ends_at ?? null,
    ],
  );

  return {
    kind,
    subscriptionId: shopId,
    ...(subscription ? {} : { created: true }),
    status: "active",
    cycle,
    current_period_end: periodEnd.toISOString(),
    paid_connections: connections,
    paid_seats: seats,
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
