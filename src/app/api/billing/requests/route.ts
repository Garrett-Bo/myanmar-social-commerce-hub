import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";

/**
 * Billing payment requests — slip DATA only.
 *
 * The shop pays by KBZPay / WavePay / bank transfer and submits the slip
 * details (method, amount, transaction ID, sender name/phone). No screenshot
 * is uploaded or stored: the transaction ID is matched against the receiving
 * account's own record during admin review.
 *
 * POST  member-only; duplicate transaction IDs are rejected across both
 *       billing_requests and payment_slips so one payment cannot be claimed
 *       twice (by the same shop or a different one).
 * GET   ?shopId=… — the shop's own requests, newest first.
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

interface MemberCheck {
  userId: string;
  email: string | null;
  role: string;
}

async function requireShopMember(
  shopId: string,
): Promise<MemberCheck | NextResponse> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  }

  const admin = createAdminClient();
  const { data: member } = await admin
    .from("shop_members")
    .select("role, email")
    .eq("shop_id", shopId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!member) {
    return NextResponse.json(
      { error: "You are not a member of this shop." },
      { status: 403 },
    );
  }
  return { userId: user.id, email: user.email ?? member.email ?? null, role: member.role };
}

/** Escape LIKE wildcards so a txn ID is matched exactly, case-insensitively. */
function exactIlike(value: string): string {
  return value.replace(/[%_\\]/g, (ch) => `\\${ch}`);
}

async function txnAlreadyClaimed(txnId: string): Promise<boolean> {
  const admin = createAdminClient();
  const pattern = exactIlike(txnId);

  // A rejected request frees its txn ID for a corrected resubmission;
  // pending/approved ones do not.
  const { data: existingRequest } = await admin
    .from("billing_requests")
    .select("id")
    .ilike("txn_id", pattern)
    .in("status", ["pending", "approved"])
    .limit(1)
    .maybeSingle();
  if (existingRequest) return true;

  // Slips recorded through the order-payment flow share the same txn space.
  const { data: existingSlip, error: slipError } = await admin
    .from("payment_slips")
    .select("id")
    .ilike("transaction_id", pattern)
    .limit(1)
    .maybeSingle();
  if (!slipError && existingSlip) return true;

  return false;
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

  const member = await requireShopMember(shopId);
  if (member instanceof NextResponse) return member;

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

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("billing_requests")
    .insert({
      shop_id: shopId,
      kind,
      amount_mmk: amount,
      method,
      txn_id: txnId,
      sender_name: senderName,
      sender_phone: senderPhone,
      status: "pending",
    })
    .select("*")
    .single();

  if (error) {
    // Unique index on txn_id (if present) is the backstop for the race
    // between the duplicate check above and this insert.
    if (error.code === "23505") {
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

  return NextResponse.json({ request: data }, { status: 201 });
}

export async function GET(request: NextRequest) {
  const shopId = request.nextUrl.searchParams.get("shopId")?.trim() ?? "";
  if (!shopId) {
    return NextResponse.json({ error: "shopId is required." }, { status: 400 });
  }

  const member = await requireShopMember(shopId);
  if (member instanceof NextResponse) return member;

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("billing_requests")
    .select("*")
    .eq("shop_id", shopId)
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) {
    return NextResponse.json(
      { error: "Could not load billing requests." },
      { status: 500 },
    );
  }
  return NextResponse.json({ requests: data ?? [] });
}
