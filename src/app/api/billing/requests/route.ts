import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireShopMember } from "@/lib/auth/require";
import { isDbConfigured, query, queryOne } from "@/lib/db/postgres";
import { validateBillingAmount } from "@/lib/pricing";
import { paidConnections, paidSeats } from "@/lib/limits";

/**
 * Billing payment requests — slip DATA only.
 *
 * The shop pays by KBZPay / WavePay / bank transfer and submits the slip
 * details (method, amount, transaction ID, sender name/phone). No screenshot
 * is uploaded or stored: the transaction ID is matched against the receiving
 * account's own record during admin review.
 *
 * POST  member-only (requireShopMember); the claimed amount must exactly
 *       match pricing for the kind (plan total incl. paid extra
 *       connections/seats, one extra connection/seat, or AI top-up packs
 *       at 10,000 MMK per 500) or the claim is rejected with the expected
 *       amount before any pending request is created. Duplicate txn IDs are
 *       rejected across both billing_requests and payment_slips so one
 *       payment cannot be claimed twice (by the same shop or a different
 *       one). The cross-shop duplicate check is deliberate and returns only
 *       a yes/no, never the other shop's data.
 * GET   ?shopId=… — the shop's own requests, newest first, shop_id-filtered.
 * Demo mode (no DATABASE_URL): 503, nothing stored.
 */

export const dynamic = "force-dynamic";

const KINDS = [
  "monthly",
  "annual",
  "ai_topup",
  "extra_connection",
  "extra_seat",
] as const;
type BillingKind = (typeof KINDS)[number];

const METHODS = ["kpay", "wavepay", "ayapay", "bank", "other"] as const;
type PaymentMethod = (typeof METHODS)[number];

interface BillingRequestRow {
  id: string; shop_id: string; kind: string; amount_mmk: number;
  method: string; txn_id: string | null; sender_name: string | null;
  sender_phone: string | null; status: string;
  reviewed_by: string | null; reviewed_at: string | Date | null;
  reject_reason: string | null; created_at: string | Date;
  [key: string]: unknown;
}

const REQUEST_COLUMNS =
  "id, shop_id, kind, amount_mmk, method, txn_id, sender_name, sender_phone, status, reviewed_by, reviewed_at, reject_reason, created_at";

async function requireMember(
  shopId: string,
): Promise<{ userId: string; email: string; role: string } | NextResponse> {
  if (!isDbConfigured()) {
    return NextResponse.json(
      { error: "Demo mode: billing requests need a configured database.", demo: true },
      { status: 503 },
    );
  }
  try {
    const { user, role } = await requireShopMember(shopId);
    return { userId: user.id, email: user.email, role };
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}

async function txnAlreadyClaimed(txnId: string): Promise<boolean> {
  // A rejected request frees its txn ID for a corrected resubmission;
  // pending/approved ones do not. Slips recorded through the order-payment
  // flow share the same txn space. Exact match, case-insensitive.
  const row = await queryOne<{ claimed: boolean }>(
    `SELECT (
       EXISTS (SELECT 1 FROM billing_requests
                WHERE lower(txn_id) = lower($1)
                  AND status IN ('pending', 'approved'))
       OR EXISTS (SELECT 1 FROM payment_slips
                   WHERE lower(transaction_id) = lower($1))
     ) AS claimed`,
    [txnId],
  );
  return Boolean(row?.claimed);
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const shopId = String(body.shopId ?? body.shop_id ?? "").trim();
  const kind = String(body.kind ?? "").trim() as BillingKind;
  const method = String(body.method ?? "").trim().toLowerCase() as PaymentMethod;
  const amount = Number(body.amount);
  const packsRaw = body.packs ?? body.quantity;
  const packs = packsRaw === undefined ? undefined : Number(packsRaw);
  const txnId = String(body.txnId ?? body.txn_id ?? "").trim();
  const senderName = String(body.senderName ?? body.sender_name ?? "").trim();
  const senderPhone = String(body.senderPhone ?? body.sender_phone ?? "").trim();

  if (!shopId) {
    return NextResponse.json({ error: "shopId is required." }, { status: 400 });
  }
  if (!KINDS.includes(kind)) {
    return NextResponse.json(
      { error: `kind must be one of: ${KINDS.join(", ")}.` },
      { status: 400 },
    );
  }
  if (!METHODS.includes(method)) {
    return NextResponse.json(
      { error: `method must be one of: ${METHODS.join(", ")}.` },
      { status: 400 },
    );
  }
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(amount)) {
    return NextResponse.json(
      { error: "amount must be a positive whole number of MMK." },
      { status: 400 },
    );
  }
  if (packs !== undefined &&
      (!Number.isInteger(packs) || packs < 1 || packs > 100)) {
    return NextResponse.json(
      { error: "packs must be a whole number between 1 and 100." },
      { status: 400 },
    );
  }
  if (txnId.length < 4) {
    return NextResponse.json(
      { error: "Enter the transaction ID from your payment slip." },
      { status: 400 },
    );
  }
  if (!senderName || !senderPhone) {
    return NextResponse.json(
      { error: "Sender name and phone are required so we can match the payment." },
      { status: 400 },
    );
  }

  const member = await requireMember(shopId);
  if (member instanceof NextResponse) return member;

  // Amount must match pricing exactly (see validateBillingAmount). Plan
  // kinds are priced on what the shop has paid for (extra connections /
  // seats on the subscription), so fetch those before validating.
  let subscription: { paid_connections: number | null; paid_seats: number | null } | null;
  try {
    subscription = await queryOne(
      `SELECT paid_connections, paid_seats FROM shop_subscriptions WHERE shop_id = $1`,
      [shopId],
    );
  } catch {
    return NextResponse.json(
      { error: "Could not verify the price for this payment. Please try again." },
      { status: 500 },
    );
  }
  const validation = validateBillingAmount(kind, amount, {
    paidConnections: paidConnections(subscription),
    paidSeats: paidSeats(subscription),
    packs,
  });
  if (!validation.ok) {
    return NextResponse.json(
      {
        error: validation.error,
        expectedAmount: validation.expectation.expectedAmount,
        kind,
      },
      { status: 422 },
    );
  }

  if (await txnAlreadyClaimed(txnId)) {
    return NextResponse.json(
      {
        error:
          "This transaction ID has already been submitted. " +
          "If you paid again, use the new slip's transaction ID.",
      },
      { status: 409 },
    );
  }

  let data: BillingRequestRow | null;
  try {
    data = await queryOne<BillingRequestRow>(
      `INSERT INTO billing_requests
         (shop_id, kind, amount_mmk, method, txn_id, sender_name, sender_phone, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
       RETURNING ${REQUEST_COLUMNS}`,
      [shopId, kind, amount, method, txnId, senderName, senderPhone],
    );
  } catch (error) {
    // Unique index on (method, txn_id) is the backstop for the race
    // between the duplicate check above and this insert.
    if ((error as { code?: string })?.code === "23505") {
      return NextResponse.json(
        { error: "This transaction ID has already been submitted." },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: "Could not submit the payment. Please try again." },
      { status: 500 },
    );
  }
  if (!data) {
    return NextResponse.json(
      { error: "Could not submit the payment. Please try again." },
      { status: 500 },
    );
  }

  return NextResponse.json({ request: data }, { status: 201 });
}

export async function GET(request: NextRequest) {
  const shopId = request.nextUrl.searchParams.get("shopId")?.trim() ?? "";
  if (!shopId) {
    return NextResponse.json({ error: "shopId is required." }, { status: 400 });
  }

  const member = await requireMember(shopId);
  if (member instanceof NextResponse) return member;

  // Amount must match pricing exactly (see validateBillingAmount). Plan
  // kinds are priced on what the shop has paid for (extra connections /
  // seats on the subscription), so fetch those before validating.
  let subscription: { paid_connections: number | null; paid_seats: number | null } | null;
  try {
    subscription = await queryOne(
      `SELECT paid_connections, paid_seats FROM shop_subscriptions WHERE shop_id = $1`,
      [shopId],
    );
  } catch {
    return NextResponse.json(
      { error: "Could not verify the price for this payment. Please try again." },
      { status: 500 },
    );
  }
  const validation = validateBillingAmount(kind, amount, {
    paidConnections: paidConnections(subscription),
    paidSeats: paidSeats(subscription),
    packs,
  });
  if (!validation.ok) {
    return NextResponse.json(
      {
        error: validation.error,
        expectedAmount: validation.expectation.expectedAmount,
        kind,
      },
      { status: 422 },
    );
  }

  let data: BillingRequestRow[];
  try {
    data = await query<BillingRequestRow>(
      `SELECT ${REQUEST_COLUMNS} FROM billing_requests
        WHERE shop_id = $1
        ORDER BY created_at DESC
        LIMIT 50`,
      [shopId],
    );
  } catch {
    return NextResponse.json(
      { error: "Could not load billing requests." },
      { status: 500 },
    );
  }
  return NextResponse.json({ requests: data });
}
