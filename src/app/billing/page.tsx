"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  CalendarClock,
  Clock3,
  Link2,
  ReceiptText,
  Send,
  Sparkles,
  Users,
  XCircle,
} from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { PRICING, calculateMonthly, expectedBillingAmount, fmtMmk } from "@/lib/pricing";
import { aiPauseState, paidConnections, paidSeats } from "@/lib/limits";
import { apiJson } from "@/lib/client-api";

/**
 * Billing: current plan, usage against paid limits, and slip-data payment
 * submission. No screenshot upload — the shop submits the transaction ID and
 * sender details, and admin matches them against the receiving account.
 */

type BillingKind =
  | "monthly"
  | "annual"
  | "ai_topup"
  | "extra_connection"
  | "extra_seat";

interface Subscription {
  plan?: string | null;
  status?: string | null;
  current_period_end?: string | null;
  paid_connections?: number | null;
  paid_seats?: number | null;
  ai_paused?: boolean | null;
  grace_ends_at?: string | null;
}

interface BillingRequest {
  id: string;
  kind: BillingKind;
  amount_mmk: number;
  method: string;
  txn_id: string;
  status: "pending" | "approved" | "rejected";
  reject_reason?: string | null;
  created_at: string;
}

const KIND_LABELS: Record<BillingKind, string> = {
  monthly: "Monthly plan",
  annual: "Annual plan",
  ai_topup: `AI top-up (${PRICING.topupReplies} replies)`,
  extra_connection: "Extra channel connection",
  extra_seat: "Extra staff seat",
};

const KIND_AMOUNTS: Record<BillingKind, number> = {
  monthly: PRICING.baseMonthly,
  annual: PRICING.baseAnnual,
  ai_topup: PRICING.topupPrice,
  extra_connection: PRICING.extraConnectionMonthly,
  extra_seat: PRICING.staffSeatMonthly,
};

const METHODS = [
  { value: "kpay", label: "KBZPay" },
  { value: "wavepay", label: "WavePay" },
  { value: "ayapay", label: "AYA Pay" },
  { value: "bank", label: "Bank transfer" },
  { value: "other", label: "Other" },
];

const DEMO_SUBSCRIPTION: Subscription = {
  plan: "monthly",
  status: "active",
  current_period_end: new Date(Date.now() + 12 * 24 * 60 * 60 * 1000).toISOString(),
  paid_connections: 2,
  paid_seats: 2,
  ai_paused: false,
  grace_ends_at: null,
};

function formatDate(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export default function BillingPage() {
  const { currentShop, isDemo } = useAuth();
  const shopId = currentShop?.id ?? null;

  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [connectionsUsed, setConnectionsUsed] = useState(0);
  const [seatsUsed, setSeatsUsed] = useState(0);
  const [topupRemaining, setTopupRemaining] = useState(0);
  const [aiUsed, setAiUsed] = useState(0);
  const [aiTotal, setAiTotal] = useState(PRICING.includedAiRepliesPerMonth);
  const [packs, setPacks] = useState(1);
  const [requests, setRequests] = useState<BillingRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [kind, setKind] = useState<BillingKind>("monthly");
  const [method, setMethod] = useState("kpay");
  const [amount, setAmount] = useState(String(KIND_AMOUNTS.monthly));
  const [txnId, setTxnId] = useState("");
  const [senderName, setSenderName] = useState("");
  const [senderPhone, setSenderPhone] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const load = useCallback(async () => {
    if (isDemo) {
      setSubscription(DEMO_SUBSCRIPTION);
      setConnectionsUsed(2);
      setSeatsUsed(2);
      setTopupRemaining(340);
      setAiUsed(342);
      setAiTotal(PRICING.includedAiRepliesPerMonth + 340);
      setRequests([]);
      setLoading(false);
      return;
    }
    if (!shopId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const [summary, requestsRes] = await Promise.all([
        apiJson<{
          subscription: Subscription | null;
          connectionsUsed: number;
          seatsUsed: number;
          topupReplies: number;
          aiUsage?: {
            usedThisMonth: number; allowanceTotal: number;
            topupRemaining: number; remaining: number;
          };
        }>(`/api/billing?shopId=${encodeURIComponent(shopId)}`),
        fetch(`/api/billing/requests?shopId=${encodeURIComponent(shopId)}`),
      ]);
      setSubscription(summary.subscription ?? null);
      setConnectionsUsed(summary.connectionsUsed ?? 0);
      setSeatsUsed(summary.seatsUsed ?? 0);
      // Real counts from ai_usage_events + ai_topups (lib/ai/allowance).
      setAiUsed(summary.aiUsage?.usedThisMonth ?? 0);
      setAiTotal(summary.aiUsage?.allowanceTotal ?? PRICING.includedAiRepliesPerMonth);
      setTopupRemaining(Math.max(0, summary.aiUsage?.topupRemaining ?? 0));
      if (requestsRes.ok) {
        const json = (await requestsRes.json()) as { requests?: BillingRequest[] };
        setRequests(json.requests ?? []);
      }
    } catch {
      setLoadError("Could not load your billing details. Pull to retry or reopen this page.");
    } finally {
      setLoading(false);
    }
  }, [isDemo, shopId]);

  useEffect(() => {
    void load();
  }, [load]);

  const connectionLimit = paidConnections(subscription);
  const seatLimit = paidSeats(subscription);
  const monthlyTotal = useMemo(
    () =>
      calculateMonthly({
        connections: Array.from({ length: Math.max(1, connectionLimit) }, (_, i) =>
          i === 0 ? "tiktok" : "messenger",
        ),
        seats: seatLimit,
        cycle: "monthly",
        baseIncludedChannel: "tiktok",
      }),
    [connectionLimit, seatLimit],
  );
  const allowance = {
    used: aiUsed, total: aiTotal,
    remaining: Math.max(0, aiTotal - aiUsed),
  };
  const expectation = expectedBillingAmount(kind, {
    paidConnections: connectionLimit, paidSeats: seatLimit,
    packs: kind === "ai_topup" ? packs : undefined,
  });
  const pause = aiPauseState(subscription);
  const pending = requests.filter((r) => r.status === "pending");

  function chooseKind(next: BillingKind) {
    setKind(next);
    setAmount(String(expectedBillingAmount(next, {
      paidConnections: connectionLimit, paidSeats: seatLimit,
      packs: next === "ai_topup" ? packs : undefined,
    }).expectedAmount));
    setFormError(null);
    setFormSuccess(null);
  }

  // Keep the amount at the exact expected price when the loaded plan
  // (paid connections/seats) arrives; typing a different amount is left
  // alone and the server rejects it with the expected amount.
  useEffect(() => {
    setAmount(String(expectedBillingAmount(kind, {
      paidConnections: connectionLimit, paidSeats: seatLimit,
      packs: kind === "ai_topup" ? packs : undefined,
    }).expectedAmount));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionLimit, seatLimit]);

  function startUpgrade(next: BillingKind) {
    chooseKind(next);
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    setFormSuccess(null);
    if (isDemo) {
      setFormError("Demo mode — payments are not submitted. Sign in with a real shop to pay.");
      return;
    }
    if (!shopId) {
      setFormError("No shop selected.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/billing/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shopId,
          kind,
          method,
          amount: Number(amount),
          ...(kind === "ai_topup" ? { packs } : {}),
          txnId: txnId.trim(),
          senderName: senderName.trim(),
          senderPhone: senderPhone.trim(),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setFormError(json.error ?? "Could not submit. Please try again.");
        return;
      }
      setFormSuccess(
        "Payment submitted. We will match the transaction ID against our account and activate it — usually within a few hours.",
      );
      setTxnId("");
      await load();
    } catch {
      setFormError("Network error. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const inputClass =
    "w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-200";
  const labelClass = "block text-xs font-semibold uppercase tracking-wide text-slate-500";

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-6 text-slate-900">
      <header className="mb-5">
        <h1 className="text-xl font-bold">Billing</h1>
        <p className="mt-1 text-sm text-slate-500">
          {currentShop?.name ? `${currentShop.name} · ` : ""}
          Plan, usage, and payments.
        </p>
        {isDemo && (
          <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
            Demo data — not a real shop or payment
          </p>
        )}
      </header>

      {loadError && (
        <p className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800">
          {loadError}
        </p>
      )}

      {pause.paused && (
        <p className="mb-4 flex gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {pause.reason === "overdue_past_grace"
            ? "AI replies are paused because payment is overdue. Pay below to switch them back on — rule-based replies still work."
            : "AI replies are currently paused for this shop. Rule-based replies still work."}
        </p>
      )}
      {!pause.paused && pause.inGrace && (
        <p className="mb-4 flex gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
          <Clock3 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          Payment is due. AI replies keep working until {formatDate(pause.graceEndsAt?.toISOString())} — pay before then to avoid a pause.
        </p>
      )}

      {/* Current plan */}
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className={labelClass}>Current plan</p>
            <p className="mt-1 text-lg font-bold capitalize">
              {loading ? "Loading…" : subscription?.plan ?? "No active plan"}
            </p>
            <p className="text-sm text-slate-500">
              {fmtMmk(monthlyTotal.total)}/month at your current connections and seats
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${
              subscription?.status === "active"
                ? "bg-emerald-100 text-emerald-800"
                : "bg-slate-100 text-slate-600"
            }`}
          >
            <BadgeCheck className="h-3.5 w-3.5" aria-hidden />
            {subscription?.status ?? "inactive"}
          </span>
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div className="rounded-lg bg-slate-50 p-3">
            <dt className="flex items-center gap-1 text-xs font-semibold text-slate-500">
              <CalendarClock className="h-3.5 w-3.5" aria-hidden /> Due date
            </dt>
            <dd className="mt-1 font-semibold">{formatDate(subscription?.current_period_end)}</dd>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <dt className="flex items-center gap-1 text-xs font-semibold text-slate-500">
              <Link2 className="h-3.5 w-3.5" aria-hidden /> Connections
            </dt>
            <dd className="mt-1 font-semibold">
              {connectionsUsed} / {connectionLimit} paid
            </dd>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <dt className="flex items-center gap-1 text-xs font-semibold text-slate-500">
              <Users className="h-3.5 w-3.5" aria-hidden /> Seats
            </dt>
            <dd className="mt-1 font-semibold">
              {seatsUsed} / {seatLimit} paid
            </dd>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <dt className="flex items-center gap-1 text-xs font-semibold text-slate-500">
              <Sparkles className="h-3.5 w-3.5" aria-hidden /> AI replies
            </dt>
            <dd className="mt-1 font-semibold">
              {allowance.used} / {allowance.total} this month{isDemo ? " (demo)" : ""}
              <span className="block text-xs font-normal text-slate-500">
                {allowance.remaining} remaining
                {topupRemaining > 0 ? ` · incl. ${topupRemaining} top-up left` : ""}
              </span>
            </dd>
          </div>
        </dl>
      </section>

      {/* Upgrades */}
      <section className="mt-4 grid gap-3 sm:grid-cols-3">
        {(
          [
            {
              kind: "extra_connection" as BillingKind,
              icon: Link2,
              title: "Extra connection",
              detail: `Add Messenger, Telegram, TikTok or Viber · ${fmtMmk(PRICING.extraConnectionMonthly)}/month`,
            },
            {
              kind: "extra_seat" as BillingKind,
              icon: Users,
              title: "Extra staff seat",
              detail: `Invite one more person · ${fmtMmk(PRICING.staffSeatMonthly)}/month`,
            },
            {
              kind: "ai_topup" as BillingKind,
              icon: Sparkles,
              title: "AI top-up",
              detail: `${PRICING.topupReplies} more AI replies · ${fmtMmk(PRICING.topupPrice)} once`,
            },
          ]
        ).map(({ kind: upgradeKind, icon: Icon, title, detail }) => (
          <button
            key={upgradeKind}
            type="button"
            onClick={() => startUpgrade(upgradeKind)}
            className="rounded-xl border border-slate-200 bg-white p-4 text-left transition hover:border-amber-400"
          >
            <Icon className="h-5 w-5 text-amber-600" aria-hidden />
            <span className="mt-2 block text-sm font-bold">{title}</span>
            <span className="mt-1 block text-xs leading-relaxed text-slate-500">{detail}</span>
          </button>
        ))}
      </section>

      {/* Submit payment */}
      <section className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="flex items-center gap-2 text-base font-bold">
          <ReceiptText className="h-5 w-5 text-amber-600" aria-hidden />
          Submit a payment
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          Pay to our KBZPay / WavePay / bank account, then enter the slip details
          below. No screenshot needed — we match the transaction ID against our
          account record.
        </p>

        <form ref={formRef} onSubmit={submit} className="mt-4 grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="billing-kind" className={labelClass}>Paying for</label>
            <select
              id="billing-kind"
              value={kind}
              onChange={(e) => chooseKind(e.target.value as BillingKind)}
              className={`${inputClass} mt-1`}
            >
              {(Object.keys(KIND_LABELS) as BillingKind[]).map((value) => (
                <option key={value} value={value}>
                  {KIND_LABELS[value]} — {fmtMmk(expectedBillingAmount(value, {
                    paidConnections: connectionLimit, paidSeats: seatLimit,
                  }).expectedAmount)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="billing-method" className={labelClass}>Payment method</label>
            <select
              id="billing-method"
              value={method}
              onChange={(e) => setMethod(e.target.value)}
              className={`${inputClass} mt-1`}
            >
              {METHODS.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
          </div>
          <div>
            {kind === "ai_topup" && (
              <div className="mb-3">
                <label htmlFor="billing-packs" className={labelClass}>
                  Top-up packs ({PRICING.topupReplies} replies each)
                </label>
                <input
                  id="billing-packs"
                  type="number" inputMode="numeric" min={1} max={100} step={1}
                  value={packs}
                  onChange={(e) => {
                    const next = Math.max(1, Math.min(100, Math.floor(Number(e.target.value)) || 1));
                    setPacks(next);
                    setAmount(String(next * PRICING.topupPrice));
                  }}
                  className={`${inputClass} mt-1`}
                />
              </div>
            )}
            <label htmlFor="billing-amount" className={labelClass}>Amount (MMK)</label>
            <input
              id="billing-amount"
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className={`${inputClass} mt-1`}
            />
            <p className="mt-1 text-xs text-slate-500">
              Exact amount required: {fmtMmk(expectation.expectedAmount)} ({expectation.breakdown}).
            </p>
          </div>
          <div>
            <label htmlFor="billing-txn" className={labelClass}>Transaction ID</label>
            <input
              id="billing-txn"
              required
              value={txnId}
              onChange={(e) => setTxnId(e.target.value)}
              placeholder="From your payment slip"
              autoComplete="off"
              className={`${inputClass} mt-1`}
            />
          </div>
          <div>
            <label htmlFor="billing-sender-name" className={labelClass}>Sender name</label>
            <input
              id="billing-sender-name"
              required
              value={senderName}
              onChange={(e) => setSenderName(e.target.value)}
              placeholder="Name on the sending account"
              autoComplete="name"
              className={`${inputClass} mt-1`}
            />
          </div>
          <div>
            <label htmlFor="billing-sender-phone" className={labelClass}>Sender phone</label>
            <input
              id="billing-sender-phone"
              required
              type="tel"
              value={senderPhone}
              onChange={(e) => setSenderPhone(e.target.value)}
              placeholder="09xxxxxxxxx"
              autoComplete="tel"
              className={`${inputClass} mt-1`}
            />
          </div>

          {formError && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800 sm:col-span-2">
              {formError}
            </p>
          )}
          {formSuccess && (
            <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800 sm:col-span-2">
              {formSuccess}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60 sm:col-span-2"
          >
            <Send className="h-4 w-4" aria-hidden />
            {submitting ? "Submitting…" : isDemo ? "Submit payment (demo)" : "Submit payment"}
          </button>
        </form>
      </section>

      {/* Requests */}
      <section className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="text-base font-bold">
          Payment requests{pending.length > 0 ? ` · ${pending.length} pending` : ""}
        </h2>
        {isDemo ? (
          <p className="mt-2 text-sm text-slate-500">
            Demo mode — submitted payments will appear here for a real shop.
          </p>
        ) : requests.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">
            No payments submitted yet. Your first submission will show here while we verify it.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100">
            {requests.map((r) => (
              <li key={r.id} className="flex items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">
                    {KIND_LABELS[r.kind] ?? r.kind} · {fmtMmk(r.amount_mmk)}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-slate-500">
                    {r.method.toUpperCase()} · Txn {r.txn_id} · {formatDate(r.created_at)}
                  </p>
                  {r.status === "rejected" && r.reject_reason && (
                    <p className="mt-1 text-xs text-red-700">{r.reject_reason}</p>
                  )}
                </div>
                <span
                  className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${
                    r.status === "approved"
                      ? "bg-emerald-100 text-emerald-800"
                      : r.status === "rejected"
                        ? "bg-red-100 text-red-800"
                        : "bg-amber-100 text-amber-800"
                  }`}
                >
                  {r.status === "approved" ? (
                    <BadgeCheck className="h-3.5 w-3.5" aria-hidden />
                  ) : r.status === "rejected" ? (
                    <XCircle className="h-3.5 w-3.5" aria-hidden />
                  ) : (
                    <Clock3 className="h-3.5 w-3.5" aria-hidden />
                  )}
                  {r.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
