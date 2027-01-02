"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  AlertTriangle,
  BadgeCheck,
  Clock3,
  LogIn,
  Mail,
  Store,
  XCircle,
} from "lucide-react";
import { useAuth } from "@/context/auth-context";

/**
 * Accept a team invitation. The invitee must be signed in with the exact
 * email the invitation was sent to; the server enforces the match and the
 * seat limit again at accept time.
 */

interface InvitePreview {
  email: string;
  role: string;
  status: string;
  expiresAt: string;
  shopName: string;
}

export default function InvitePage() {
  const params = useParams<{ token: string }>();
  const token = typeof params?.token === "string" ? params.token : "";
  const { isDemo, userEmail, refreshShops } = useAuth();

  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    if (!token) {
      setError("This invite link is missing its token.");
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/invitations?token=${encodeURIComponent(token)}`,
        );
        const json = (await res.json().catch(() => ({}))) as {
          invitation?: InvitePreview;
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok || !json.invitation) {
          setError(json.error ?? "This invite link is not valid.");
        } else {
          setPreview(json.invitation);
        }
      } catch {
        if (!cancelled) setError("Could not load this invitation. Check your connection.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function accept() {
    setError(null);
    if (isDemo) {
      setError("Demo mode — sign in with the invited email to accept for real.");
      return;
    }
    setAccepting(true);
    try {
      const res = await fetch("/api/invitations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "accept", token }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(json.error ?? "Could not accept the invitation.");
        return;
      }
      await refreshShops();
      setAccepted(true);
    } catch {
      setError("Network error. Check your connection and try again.");
    } finally {
      setAccepting(false);
    }
  }

  const emailMatches =
    preview !== null &&
    userEmail !== null &&
    userEmail.toLowerCase() === preview.email.toLowerCase();
  const signInHref = `/login?next=${encodeURIComponent(`/invite/${token}`)}`;

  return (
    <main className="mx-auto flex w-full max-w-md flex-col px-4 py-10 text-slate-900">
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-amber-100">
          <Store className="h-6 w-6 text-amber-700" aria-hidden />
        </div>

        {loading ? (
          <p className="mt-4 text-sm text-slate-500">Loading invitation…</p>
        ) : accepted ? (
          <>
            <h1 className="mt-4 text-lg font-bold">You&apos;re in</h1>
            <p className="mt-1 flex items-start gap-2 text-sm text-slate-600">
              <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
              You joined {preview?.shopName ?? "the shop"} as {preview?.role ?? "staff"}.
            </p>
            <Link
              href="/"
              className="mt-4 block rounded-lg bg-amber-500 px-4 py-2.5 text-center text-sm font-bold text-slate-950 transition hover:bg-amber-400"
            >
              Open ShweShop
            </Link>
          </>
        ) : preview ? (
          <>
            <h1 className="mt-4 text-lg font-bold">
              Join {preview.shopName} on ShweShop
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              You were invited as <span className="font-semibold">{preview.role}</span>.
            </p>
            <dl className="mt-4 space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
              <div className="flex items-center gap-2">
                <Mail className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
                <span className="min-w-0 truncate">{preview.email}</span>
              </div>
              <div className="flex items-center gap-2">
                <Clock3 className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
                <span>
                  Expires{" "}
                  {new Date(preview.expiresAt).toLocaleDateString("en-GB", {
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                  })}
                </span>
              </div>
            </dl>

            {isDemo && (
              <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
                Demo mode — acceptance is disabled
              </p>
            )}

            {preview.status !== "pending" ? (
              <p className="mt-4 flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden />
                This invitation is {preview.status}. Ask the shop owner for a new link.
              </p>
            ) : !userEmail ? (
              <>
                <p className="mt-4 text-sm text-slate-600">
                  Sign in with <span className="font-semibold">{preview.email}</span> to
                  accept. The invitation only works for that email.
                </p>
                <Link
                  href={signInHref}
                  className="mt-3 flex items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-amber-400"
                >
                  <LogIn className="h-4 w-4" aria-hidden />
                  Sign in to accept
                </Link>
                <p className="mt-3 text-sm text-slate-600">
                  No account yet?{" "}
                  <Link href="/register" className="font-semibold underline">
                    Register with {preview.email}
                  </Link>{" "}
                  first, then reopen this invite link.
                </p>
              </>
            ) : !emailMatches ? (
              <p className="mt-4 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                You are signed in as {userEmail}, but this invitation is for{" "}
                {preview.email}. Sign out and sign in with the invited email.
              </p>
            ) : (
              <button
                type="button"
                onClick={() => void accept()}
                disabled={accepting}
                className="mt-4 w-full rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {accepting ? "Joining…" : `Accept and join ${preview.shopName}`}
              </button>
            )}
          </>
        ) : null}

        {error && (
          <p className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800">
            {error}
          </p>
        )}
      </div>
    </main>
  );
}
