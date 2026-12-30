import { NextRequest, NextResponse } from "next/server";
import { audit, requireAdmin } from "@/lib/admin";
import { PRICING } from "@/lib/pricing";
import { paidConnections, paidSeats } from "@/lib/limits";
import { createAdminClient } from "@/lib/supabase/server";

/**
 * Admin review of billing payment requests (slip data submitted by shops).
 *
 * GET   pending requests, oldest first, with shop name.
 * POST  { requestId, action: "approve" | "reject", reason? }
 *
 * Approve:
 *   1. claims the request (pending -> approved) so two admins cannot
 *      double-credit the same payment,
 *   2. records a payments row,
 *   3. applies the entitlement by kind:
 *        monthly / annual   extend current_period_end, status active,
 *                           clear ai_paused + grace
 *        extra_connection   paid_connections + 1
 *        extra_seat         paid_seats + 1
 *        ai_topup           ai_topups row (500 replies per 10,000 MMK)
 *   4. writes an audit log entry.
 *   Any failure after the claim rolls the request back to pending.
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
  amount: number;
  method: string;
  txn_id: string;
  sender_name: string | null;
  sender_phone: string | null;
  status: string;
  created_at: string;
}

function addMonths(date: Date, months: number): Date {
  const next = new Date(date);
  next.setMonth(next.getMonth() + months);
  return next;
}

export async function GET() {
  const adminUser = await requireAdmin();
  if (!adminUser) {
    return NextResponse.json({ error: "Admin access required." }, { status: 403 });
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("billing_requests")
    .select("*, shops(name)")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(100);

  if (error) {
    return NextResponse.json(
      { error: "Could not load pending billing requests." },
      { status: 500 },
    );
  }
  return NextResponse.json({ requests: data ?? [] });
}

export async function POST(request: NextRequest) {
  const adminUser = await requireAdmin();
  if (!adminUser) {
    return NextResponse.json({ error: "Admin access required." }, { status: 403 });
  }
  const actorEmail = adminUser.email ?? "admin";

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

  const admin = createAdminClient();
  const { data: row, error: fetchError } = await admin
    .from("billing_requests")
    .select("*")
    .eq("id", requestId)
    .maybeSingle();

  if (fetchError || !row) {
    return NextResponse.json({ error: "Billing request not found." }, { status: 404 });
  }
  const billingRequest = row as BillingRequestRow;
  if (billingRequest.status !== "pending") {
    return NextResponse.json(
      { error: `This request was already ${billingRequest.status}.` },
      { status: 409 },
    );
  }

  const reviewedAt = new Date().toISOString();

  if (action === "reject") {
    const { error } = await admin
      .from("billing_requests")
      .update({
        status: "rejected",
        review_reason: reason,
        reviewed_by: actorEmail,
        reviewed_at: reviewedAt,
      })
      .eq("id", requestId)
      .eq("status", "pending");
    if (error) {
      return NextResponse.json({ error: "Could not reject the request." }, { status: 500 });
    }
    await safeAudit(actorEmail, "billing.reject", billingRequest, { reason });
    return NextResponse.json({ ok: true, status: "rejected" });
  }

  // --- Approve -------------------------------------------------------------
  // Claim first: the conditional update is the lock against double-credit.
  const { data: claimed, error: claimError } = await admin
    .from("billing_requests")
    .update({
      status: "approved",
      review_reason: reason || null,
      reviewed_by: actorEmail,
      reviewed_at: reviewedAt,
    })
    .eq("id", requestId)
    .eq("status", "pending")
    .select("id")
    .maybeSingle();

  if (claimError || !claimed) {
    return NextResponse.json(
      { error: "This request was already reviewed." },
      { status: 409 },
    );
  }

  try {
    const { error: paymentError } = await admin.from("payments").insert({
      shop_id: billingRequest.shop_id,
      amount: billingRequest.amount,
      method: billingRequest.method,
      txn_id: billingRequest.txn_id,
      kind: billingRequest.kind,
      status: "confirmed",
      billing_request_id: billingRequest.id,
    });
    if (paymentError) throw paymentError;

    const entitlement = await applyEntitlement(billingRequest);
    await safeAudit(actorEmail, "billing.approve", billingRequest, entitlement);
    return NextResponse.json({ ok: true, status: "approved", entitlement });
  } catch (error) {
    // Roll the claim back so the payment can be reviewed again; a payments
    // row may already exist, so surface that in the audit trail.
    await admin
      .from("billing_requests")
      .update({ status: "pending", reviewed_by: null, reviewed_at: null })
      .eq("id", requestId);
    await safeAudit(actorEmail, "billing.approve_failed", billingRequest, {
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json(
      { error: "Approval failed part-way and was rolled back to pending. Check the audit log." },
      { status: 500 },
    );
  }
}

async function applyEntitlement(
  billingRequest: BillingRequestRow,
): Promise<Record<string, unknown>> {
  const admin = createAdminClient();
  const { shop_id: shopId, kind, amount } = billingRequest;

  if (kind === "ai_topup") {
    const packs = Math.max(1, Math.floor(amount / PRICING.aiTopupPrice));
    const replies = packs * PRICING.aiTopupReplies;
    const { error } = await admin.from("ai_topups").insert({
      shop_id: shopId,
      replies,
      remaining: replies,
      billing_request_id: billingRequest.id,
    });
    if (error) throw error;
    return { kind, repliesGranted: replies };
  }

  const { data: subscription } = await admin
    .from("subscriptions")
    .select("*")
    .eq("shop_id", shopId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const now = new Date();
  const patch: Record<string, unknown> = {
    status: "active",
    updated_at: now.toISOString(),
  };

  if (kind === "monthly" || kind === "annual") {
    // Extend from the current period end when it is still in the future so
    // early renewal does not eat paid days; otherwise start from today.
    const currentEnd = subscription?.current_period_end
      ? new Date(subscription.current_period_end)
      : null;
    const base = currentEnd && currentEnd > now ? currentEnd : now;
    patch.plan = kind;
    patch.current_period_start = (subscription?.current_period_start &&
    currentEnd &&
    currentEnd > now
      ? new Date(subscription.current_period_start)
      : now
    ).toISOString();
    patch.current_period_end = addMonths(base, kind === "annual" ? 12 : 1).toISOString();
    patch.ai_paused = false;
    patch.grace_ends_at = null;
  } else if (kind === "extra_connection") {
    patch.paid_connections = paidConnections(subscription) + 1;
  } else if (kind === "extra_seat") {
    patch.paid_seats = paidSeats(subscription) + 1;
  }

  if (subscription) {
    const { error } = await admin
      .from("subscriptions")
      .update(patch)
      .eq("id", subscription.id);
    if (error) throw error;
    return { kind, subscriptionId: subscription.id, ...patch };
  }

  const { data: created, error } = await admin
    .from("subscriptions")
    .insert({
      shop_id: shopId,
      plan: kind === "annual" ? "annual" : "monthly",
      paid_connections: paidConnections(null),
      paid_seats: paidSeats(null),
      current_period_start: now.toISOString(),
      current_period_end: addMonths(now, kind === "annual" ? 12 : 1).toISOString(),
      ...patch,
    })
    .select("id")
    .single();
  if (error) throw error;
  return { kind, subscriptionId: created.id, created: true, ...patch };
}

async function safeAudit(
  actorEmail: string,
  action: string,
  billingRequest: BillingRequestRow,
  metadata: Record<string, unknown>,
): Promise<void> {
  try {
    await audit({
      actorEmail,
      action,
      shopId: billingRequest.shop_id,
      metadata: {
        billingRequestId: billingRequest.id,
        kind: billingRequest.kind,
        amount: billingRequest.amount,
        method: billingRequest.method,
        txnId: billingRequest.txn_id,
        ...metadata,
      },
    });
  } catch {
    // Audit failure must not undo a completed billing decision; the
    // payments row and reviewed_by/at on the request remain as evidence.
  }
}
