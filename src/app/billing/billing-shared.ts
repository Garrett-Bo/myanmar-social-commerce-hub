/** Billing types/labels/amounts split out of billing/page.tsx (topic 36).
 * Amounts come from PRICING - pricing itself is unchanged. */
import { PRICING } from "@/lib/pricing";

export type BillingKind =
  | "monthly"
  | "annual"
  | "ai_topup"
  | "extra_connection"
  | "extra_seat";

export interface Subscription {
  plan?: string | null;
  status?: string | null;
  current_period_end?: string | null;
  paid_connections?: number | null;
  paid_seats?: number | null;
  ai_paused?: boolean | null;
  grace_ends_at?: string | null;
}

export interface BillingRequest {
  id: string;
  kind: BillingKind;
  amount_mmk: number;
  method: string;
  txn_id: string;
  status: "pending" | "approved" | "rejected";
  reject_reason?: string | null;
  created_at: string;
}

export const KIND_LABELS: Record<BillingKind, string> = {
  monthly: "Monthly plan",
  annual: "Annual plan",
  ai_topup: `AI top-up (${PRICING.topupReplies} replies)`,
  extra_connection: "Extra channel connection",
  extra_seat: "Extra staff seat",
};

export const KIND_AMOUNTS: Record<BillingKind, number> = {
  monthly: PRICING.baseMonthly,
  annual: PRICING.baseAnnual,
  ai_topup: PRICING.topupPrice,
  extra_connection: PRICING.extraConnectionMonthly,
  extra_seat: PRICING.staffSeatMonthly,
};

export const METHODS = [
  { value: "kpay", label: "KBZPay" },
  { value: "wavepay", label: "WavePay" },
  { value: "ayapay", label: "AYA Pay" },
  { value: "bank", label: "Bank transfer" },
  { value: "other", label: "Other" },
];

export const DEMO_SUBSCRIPTION: Subscription = {
  plan: "monthly",
  status: "active",
  current_period_end: new Date(Date.now() + 12 * 24 * 60 * 60 * 1000).toISOString(),
  paid_connections: 2,
  paid_seats: 2,
  ai_paused: false,
  grace_ends_at: null,
};

export function formatDate(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

