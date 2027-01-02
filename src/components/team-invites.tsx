"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Check,
  Clock3,
  Copy,
  Crown,
  Mail,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { PRICING, fmtMmk } from "@/lib/pricing";

/**
 * Team members + invitations, with paid-seat enforcement surfaced in the UI.
 * Drop into a settings page; it reads the current shop from useAuth.
 *
 * Invite links are emailed via SMTP when configured (29) and also shown
 * once for the owner to share (Viber/Messenger). Only the token hash is
 * stored server side; Resend rotates the token and re-emails.
 */

interface Member {
  id: string;
  user_id?: string;
  email: string | null;
  role: string;
  created_at?: string;
  last_active_at?: string | null;
}

interface Invitation {
  id: string;
  email: string;
  role: string;
  status: string;
  expires_at: string;
  created_at?: string;
}

interface TeamState {
  members: Member[];
  invitations: Invitation[];
  seatLimit: number;
  seatsUsed: number;
  currentRole: string | null;
}

const DEMO_TEAM: TeamState = {
  members: [
    { id: "demo-owner", email: "owner@demo.shop", role: "owner" },
    { id: "demo-staff", email: "staff@demo.shop", role: "staff" },
  ],
  invitations: [],
  seatLimit: 2,
  seatsUsed: 2,
  currentRole: "owner",
};

function roleBadge(role: string) {
  if (role === "owner") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
        <Crown className="h-3 w-3" aria-hidden /> Owner
      </span>
    );
  }
  if (role === "admin") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-0.5 text-xs font-semibold text-slate-700">
        <ShieldCheck className="h-3 w-3" aria-hidden /> Admin
      </span>
    );
  }
  return (
    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
      Staff
    </span>
  );
}

export function TeamInvites() {
  const { currentShop, isDemo, userEmail } = useAuth();
  const shopId = currentShop?.id ?? null;

  const [team, setTeam] = useState<TeamState | null>(null);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"staff" | "admin">("staff");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    if (isDemo) {
      setTeam(DEMO_TEAM);
      setLoading(false);
      return;
    }
    if (!shopId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`/api/invitations?shopId=${encodeURIComponent(shopId)}`);
      const json = (await res.json().catch(() => ({}))) as Partial<TeamState> & {
        error?: string;
      };
      if (!res.ok) throw new Error(json.error ?? "Could not load the team.");
      setTeam({
        members: json.members ?? [],
        invitations: json.invitations ?? [],
        seatLimit: json.seatLimit ?? 1,
        seatsUsed: json.seatsUsed ?? (json.members?.length ?? 0),
        currentRole: json.currentRole ?? null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the team.");
    } finally {
      setLoading(false);
    }
  }, [isDemo, shopId]);

  useEffect(() => {
    void load();
  }, [load]);

  const seatsFull = team !== null && team.seatsUsed >= team.seatLimit;
  const canInvite =
    team?.currentRole === "owner" || team?.currentRole === "admin";
  const isOwner = team?.currentRole === "owner";

  async function invite(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setInviteUrl(null);
    setCopied(false);
    if (isDemo) {
      setError("Demo mode — invitations are not sent. Sign in with a real shop to invite staff.");
      return;
    }
    if (!shopId) return;
    setBusy(true);
    try {
      const res = await fetch("/api/invitations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shopId, email: email.trim(), role }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        inviteUrl?: string;
        emailDelivered?: boolean;
        emailConfigured?: boolean;
      };
      if (!res.ok) {
        setError(json.error ?? "Could not create the invitation.");
        return;
      }
      setInviteUrl(json.inviteUrl ?? null);
      setNotice(json.emailDelivered
        ? "Invitation emailed."
        : json.emailConfigured
          ? "Email could not be delivered — share the link below instead."
          : "SMTP is not configured, so no email was sent — share the link below.");
      setEmail("");
      await load();
    } catch {
      setError("Network error. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function removeMember(member: Member) {
    if (isDemo || !shopId) return;
    if (!window.confirm(`Remove ${member.email ?? "this member"} from the shop?`)) return;
    setError(null);
    const res = await fetch("/api/invitations", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shopId, memberId: member.id }),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setError(json.error ?? "Could not remove that member.");
      return;
    }
    await load();
  }

  async function revokeInvite(invitation: Invitation) {
    if (isDemo || !shopId) return;
    setError(null);
    const res = await fetch("/api/invitations", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shopId, invitationId: invitation.id }),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setError(json.error ?? "Could not revoke that invitation.");
      return;
    }
    await load();
  }

  async function resendInvite(invitation: Invitation) {
    if (isDemo || !shopId) return;
    setError(null); setNotice(null);
    const res = await fetch("/api/invitations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "resend", shopId, invitationId: invitation.id }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      error?: string; inviteUrl?: string;
      emailDelivered?: boolean; emailConfigured?: boolean;
    };
    if (!res.ok) {
      setError(json.error ?? "Could not resend that invitation.");
      return;
    }
    setInviteUrl(json.inviteUrl ?? null);
    setNotice(json.emailDelivered
      ? `Invitation re-emailed to ${invitation.email}. The old link no longer works.`
      : "New invite link created (old link no longer works). Share it below.");
    await load();
  }

  async function changeRole(member: Member, nextRole: string) {
    if (isDemo || !shopId) return;
    setError(null);
    const res = await fetch("/api/invitations", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shopId, memberId: member.user_id ?? member.id, role: nextRole }),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setError(json.error ?? "Could not change that role.");
      return;
    }
    await load();
  }

  async function copyInviteUrl() {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const inputClass =
    "w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-200";

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 text-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-bold">
          <Users className="h-5 w-5 text-amber-600" aria-hidden />
          Team
        </h2>
        {team && (
          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600">
            {team.seatsUsed} / {team.seatLimit} seats used
          </span>
        )}
      </div>

      {isDemo && (
        <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
          Demo team — not real people
        </p>
      )}

      {team && (
        <div
          className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100"
          role="progressbar"
          aria-valuenow={team.seatsUsed}
          aria-valuemax={team.seatLimit}
          aria-label="Seats used"
        >
          <div
            className={`h-full ${seatsFull ? "bg-amber-500" : "bg-slate-700"}`}
            style={{
              width: `${Math.min(100, (team.seatsUsed / Math.max(1, team.seatLimit)) * 100)}%`,
            }}
          />
        </div>
      )}

      {error && (
        <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800">
          {error}
        </p>
      )}
      {notice && (
        <p className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-900">
          {notice}
        </p>
      )}

      {loading ? (
        <p className="mt-4 text-sm text-slate-500">Loading team…</p>
      ) : (
        <>
          <ul className="mt-3 divide-y divide-slate-100">
            {(team?.members ?? []).map((member) => (
              <li key={member.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">
                    {member.email ?? "Member"}
                    {userEmail && member.email === userEmail && (
                      <span className="font-normal text-slate-400"> (you)</span>
                    )}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {member.last_active_at
                      ? `Last active ${new Date(member.last_active_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
                      : "Last active: not recorded yet"}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {roleBadge(member.role)}
                  {isOwner && !isDemo && member.email !== userEmail && (
                    <select aria-label={`Role for ${member.email ?? "member"}`}
                      value={member.role === "owner" ? "owner" : "staff"}
                      onChange={(e) => void changeRole(member, e.target.value)}
                      className="min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-xs font-medium">
                      <option value="staff">Staff</option>
                      <option value="owner">Owner</option>
                    </select>
                  )}
                  {isOwner && member.role !== "owner" && (
                    <button
                      type="button"
                      onClick={() => void removeMember(member)}
                      aria-label={`Remove ${member.email ?? "member"}`}
                      className="rounded-lg border border-slate-200 p-1.5 text-slate-500 transition hover:border-red-300 hover:text-red-600"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  )}
                </div>
              </li>
            ))}
            {(team?.invitations ?? []).map((invitation) => (
              <li key={invitation.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{invitation.email}</p>
                  <p className="mt-0.5 flex items-center gap-1 text-xs text-slate-500">
                    <Clock3 className="h-3 w-3" aria-hidden />
                    Invited as {invitation.role} · expires{" "}
                    {new Date(invitation.expires_at).toLocaleDateString("en-GB", {
                      day: "numeric",
                      month: "short",
                    })}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                    Pending
                  </span>
                  {isOwner && !isDemo && (
                    <button type="button" onClick={() => void resendInvite(invitation)}
                      className="min-h-11 rounded-lg border border-slate-300 px-2.5 text-xs font-semibold text-slate-700">
                      Resend
                    </button>
                  )}
                  {canInvite && (
                    <button
                      type="button"
                      onClick={() => void revokeInvite(invitation)}
                      aria-label={`Revoke invitation for ${invitation.email}`}
                      className="rounded-lg border border-slate-200 p-1.5 text-slate-500 transition hover:border-red-300 hover:text-red-600"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>

          {canInvite && (
            <>
              {seatsFull ? (
                <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-3 text-sm text-amber-900">
                  <p className="font-semibold">All {team?.seatLimit} paid seats are in use.</p>
                  <p className="mt-1">
                    Pending invitations reserve a seat. Add a seat for{" "}
                    {fmtMmk(PRICING.staffSeatMonthly)}/month to invite more staff.
                  </p>
                  <Link
                    href="/billing"
                    className="mt-2 inline-block rounded-lg bg-amber-500 px-3 py-2 text-sm font-bold text-slate-950 transition hover:bg-amber-400"
                  >
                    Add a seat on Billing
                  </Link>
                </div>
              ) : (
                <form onSubmit={invite} className="mt-4 grid gap-2 sm:grid-cols-[1fr_auto_auto]">
                  <div className="relative">
                    <Mail
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                      aria-hidden
                    />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="staff@email.com"
                      aria-label="Invitee email"
                      className={`${inputClass} pl-9`}
                    />
                  </div>
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value as "staff" | "admin")}
                    aria-label="Invitee role"
                    className={inputClass}
                  >
                    <option value="staff">Staff</option>
                    <option value="admin">Admin</option>
                  </select>
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <UserPlus className="h-4 w-4" aria-hidden />
                    {busy ? "Inviting…" : "Invite"}
                  </button>
                </form>
              )}

              {inviteUrl && (
                <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-3 text-sm text-emerald-900">
                  <p className="font-semibold">Invitation created.</p>
                  <p className="mt-1">
                    Send this link to them (Viber or Messenger). It works once, for
                    that email only, and expires in 7 days.
                  </p>
                  <div className="mt-2 flex gap-2">
                    <input
                      readOnly
                      value={inviteUrl}
                      aria-label="Invite link"
                      className="min-w-0 flex-1 rounded-lg border border-emerald-300 bg-white px-3 py-2 text-xs text-slate-700"
                      onFocus={(e) => e.target.select()}
                    />
                    <button
                      type="button"
                      onClick={() => void copyInviteUrl()}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-bold text-white transition hover:bg-slate-700"
                    >
                      {copied ? (
                        <Check className="h-3.5 w-3.5" aria-hidden />
                      ) : (
                        <Copy className="h-3.5 w-3.5" aria-hidden />
                      )}
                      {copied ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {!canInvite && !isDemo && (
            <p className="mt-3 text-sm text-slate-500">
              Only the owner or an admin can invite or remove people.
            </p>
          )}
        </>
      )}
    </section>
  );
}

export default TeamInvites;
