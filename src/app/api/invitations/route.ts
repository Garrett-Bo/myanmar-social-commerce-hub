import { createHash, randomBytes } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { canAddSeat, paidSeats } from "@/lib/limits";
import { createAdminClient, createClient } from "@/lib/supabase/server";

/**
 * Team invitations.
 *
 * POST   { shopId, email, role }        invite (owner/admin). Seat limit is
 *                                        enforced counting members + pending
 *                                        invites against paid_seats (default 1).
 *        { action: "accept", token }    accept; requires a signed-in user
 *                                        whose email matches the invitation.
 * GET    ?shopId=…                       members + pending invitations + seat usage.
 *        ?token=…                        invitation preview for the accept page
 *                                        (the token itself is the credential).
 * DELETE { shopId, memberId }            remove staff (owner only, never the owner).
 *        { shopId, invitationId }        revoke a pending invitation (owner/admin).
 *
 * Only the SHA-256 hash of the invite token is stored. The raw token is
 * returned once, as a shareable link — there is no invite-email sender yet,
 * so the owner sends the link over Viber/Messenger themselves.
 */

export const dynamic = "force-dynamic";

const INVITE_ROLES = ["admin", "staff"] as const;
const INVITE_TTL_DAYS = 7;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

interface Actor {
  userId: string;
  email: string | null;
  role: string;
}

async function requireMember(
  shopId: string,
  roles?: string[],
): Promise<Actor | NextResponse> {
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
  if (roles && !roles.includes(member.role)) {
    return NextResponse.json(
      { error: `Only ${roles.join(" or ")} can do this.` },
      { status: 403 },
    );
  }
  return { userId: user.id, email: user.email ?? member.email ?? null, role: member.role };
}

async function seatUsage(shopId: string) {
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  const [{ data: subscription }, members, pending] = await Promise.all([
    admin
      .from("shop_subscriptions")
      .select("paid_seats, status, current_period_end, ai_paused, grace_ends_at")
      .eq("shop_id", shopId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin
      .from("shop_members")
      .select("id", { count: "exact", head: true })
      .eq("shop_id", shopId),
    admin
      .from("shop_invitations")
      .select("id", { count: "exact", head: true })
      .eq("shop_id", shopId)
      .eq("status", "pending")
      .gt("expires_at", nowIso),
  ]);
  const memberCount = members.count ?? 0;
  const pendingCount = pending.count ?? 0;
  return {
    subscription,
    memberCount,
    pendingCount,
    limit: paidSeats(subscription),
    used: memberCount + pendingCount,
  };
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (body.action === "accept") {
    return acceptInvitation(String(body.token ?? "").trim());
  }
  return createInvitation(request, body);
}

async function createInvitation(
  request: NextRequest,
  body: Record<string, unknown>,
) {
  const shopId = String(body.shopId ?? body.shop_id ?? "").trim();
  const email = String(body.email ?? "").trim().toLowerCase();
  const role = String(body.role ?? "staff").trim();

  if (!shopId || !isEmail(email)) {
    return NextResponse.json(
      { error: "A shop and a valid email address are required." },
      { status: 400 },
    );
  }
  if (!INVITE_ROLES.includes(role as (typeof INVITE_ROLES)[number])) {
    return NextResponse.json(
      { error: "role must be \"admin\" or \"staff\". Ownership cannot be invited." },
      { status: 400 },
    );
  }

  const actor = await requireMember(shopId, ["owner", "admin"]);
  if (actor instanceof NextResponse) return actor;

  const admin = createAdminClient();

  const { data: existingMember } = await admin
    .from("shop_members")
    .select("id")
    .eq("shop_id", shopId)
    .ilike("email", email.replace(/[%_\\]/g, (ch) => `\\${ch}`))
    .maybeSingle();
  if (existingMember) {
    return NextResponse.json(
      { error: "That email is already a member of this shop." },
      { status: 409 },
    );
  }

  const { data: existingInvite } = await admin
    .from("shop_invitations")
    .select("id, expires_at")
    .eq("shop_id", shopId)
    .ilike("email", email.replace(/[%_\\]/g, (ch) => `\\${ch}`))
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (existingInvite) {
    return NextResponse.json(
      { error: "A pending invitation for that email already exists. Revoke it first to resend." },
      { status: 409 },
    );
  }

  const usage = await seatUsage(shopId);
  const check = canAddSeat(usage.subscription, usage.used);
  if (!check.allowed) {
    return NextResponse.json(
      {
        error: check.reason,
        seatLimit: check.limit,
        seatsUsed: check.used,
        upgrade: "extra_seat",
      },
      { status: 403 },
    );
  }

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(
    Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  const { data: invitation, error } = await admin
    .from("shop_invitations")
    .insert({
      shop_id: shopId,
      email,
      role,
      token_hash: hashToken(token),
      status: "pending",
      invited_by: actor.email,
      expires_at: expiresAt,
    })
    .select("id, email, role, status, expires_at, created_at")
    .single();

  if (error) {
    return NextResponse.json(
      { error: "Could not create the invitation. Please try again." },
      { status: 500 },
    );
  }

  const origin = request.nextUrl.origin;
  return NextResponse.json(
    { invitation, inviteUrl: `${origin}/invite/${token}` },
    { status: 201 },
  );
}

async function acceptInvitation(token: string) {
  if (!token) {
    return NextResponse.json({ error: "Invite token is required." }, { status: 400 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email) {
    return NextResponse.json(
      { error: "Sign in with the invited email address to accept." },
      { status: 401 },
    );
  }

  const admin = createAdminClient();
  const { data: invitation } = await admin
    .from("shop_invitations")
    .select("*")
    .eq("token_hash", hashToken(token))
    .maybeSingle();

  if (!invitation) {
    return NextResponse.json({ error: "This invite link is not valid." }, { status: 404 });
  }
  if (invitation.status !== "pending") {
    return NextResponse.json(
      { error: `This invitation was already ${invitation.status}.` },
      { status: 409 },
    );
  }
  if (new Date(invitation.expires_at).getTime() < Date.now()) {
    await admin
      .from("shop_invitations")
      .update({ status: "expired" })
      .eq("id", invitation.id);
    return NextResponse.json(
      { error: "This invitation has expired. Ask the shop owner for a new link." },
      { status: 410 },
    );
  }
  if (invitation.email.toLowerCase() !== user.email.toLowerCase()) {
    return NextResponse.json(
      {
        error: `This invitation is for ${invitation.email}. Sign in with that email to accept.`,
      },
      { status: 403 },
    );
  }

  const { data: alreadyMember } = await admin
    .from("shop_members")
    .select("id, role")
    .eq("shop_id", invitation.shop_id)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!alreadyMember) {
    // The pending invite reserved a seat, so members alone must be under the
    // limit; re-check in case paid_seats shrank after the invite was sent.
    const usage = await seatUsage(invitation.shop_id);
    if (usage.memberCount >= usage.limit) {
      return NextResponse.json(
        {
          error:
            "This shop has no free seats right now. The owner needs to add a seat on the Billing page first.",
          seatLimit: usage.limit,
          seatsUsed: usage.used,
        },
        { status: 403 },
      );
    }
    const { error: insertError } = await admin.from("shop_members").insert({
      shop_id: invitation.shop_id,
      user_id: user.id,
      email: user.email.toLowerCase(),
      role: invitation.role,
    });
    if (insertError) {
      return NextResponse.json(
        { error: "Could not join the shop. Please try again." },
        { status: 500 },
      );
    }
  }

  await admin
    .from("shop_invitations")
    .update({ status: "accepted", accepted_at: new Date().toISOString() })
    .eq("id", invitation.id);

  return NextResponse.json({
    ok: true,
    shopId: invitation.shop_id,
    role: alreadyMember?.role ?? invitation.role,
  });
}

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token")?.trim();
  if (token) return previewInvitation(token);

  const shopId = request.nextUrl.searchParams.get("shopId")?.trim() ?? "";
  if (!shopId) {
    return NextResponse.json({ error: "shopId is required." }, { status: 400 });
  }
  const actor = await requireMember(shopId);
  if (actor instanceof NextResponse) return actor;

  const admin = createAdminClient();
  const [{ data: members }, usage] = await Promise.all([
    admin
      .from("shop_members")
      .select("id, user_id, email, role, created_at")
      .eq("shop_id", shopId)
      .order("created_at", { ascending: true }),
    seatUsage(shopId),
  ]);

  // Pending invitations (with emails) are only shown to owner/admin.
  let invitations: unknown[] = [];
  if (actor.role === "owner" || actor.role === "admin") {
    const { data } = await admin
      .from("shop_invitations")
      .select("id, email, role, status, invited_by, expires_at, created_at")
      .eq("shop_id", shopId)
      .eq("status", "pending")
      .order("created_at", { ascending: false });
    invitations = data ?? [];
  }

  return NextResponse.json({
    members: members ?? [],
    invitations,
    seatLimit: usage.limit,
    seatsUsed: usage.used,
    memberCount: usage.memberCount,
    pendingCount: usage.pendingCount,
    currentRole: actor.role,
  });
}

async function previewInvitation(token: string) {
  const admin = createAdminClient();
  const { data: invitation } = await admin
    .from("shop_invitations")
    .select("email, role, status, expires_at, shops(name)")
    .eq("token_hash", hashToken(token))
    .maybeSingle();

  if (!invitation) {
    return NextResponse.json({ error: "This invite link is not valid." }, { status: 404 });
  }
  const expired =
    invitation.status === "pending" &&
    new Date(invitation.expires_at).getTime() < Date.now();
  const shop = invitation.shops as { name?: string } | { name?: string }[] | null;
  const shopName = Array.isArray(shop) ? shop[0]?.name : shop?.name;

  return NextResponse.json({
    invitation: {
      email: invitation.email,
      role: invitation.role,
      status: expired ? "expired" : invitation.status,
      expiresAt: invitation.expires_at,
      shopName: shopName ?? "a ShweShop store",
    },
  });
}

export async function DELETE(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const shopId = String(body.shopId ?? body.shop_id ?? "").trim();
  const memberId = String(body.memberId ?? body.member_id ?? "").trim();
  const invitationId = String(body.invitationId ?? body.invitation_id ?? "").trim();
  if (!shopId || (!memberId && !invitationId)) {
    return NextResponse.json(
      { error: "Provide shopId and memberId or invitationId." },
      { status: 400 },
    );
  }

  const admin = createAdminClient();

  if (invitationId) {
    const actor = await requireMember(shopId, ["owner", "admin"]);
    if (actor instanceof NextResponse) return actor;
    const { error } = await admin
      .from("shop_invitations")
      .update({ status: "revoked" })
      .eq("id", invitationId)
      .eq("shop_id", shopId)
      .eq("status", "pending");
    if (error) {
      return NextResponse.json({ error: "Could not revoke the invitation." }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  }

  // Removing a person is owner-only, and the owner can never be removed.
  const actor = await requireMember(shopId, ["owner"]);
  if (actor instanceof NextResponse) return actor;

  const { data: target } = await admin
    .from("shop_members")
    .select("id, user_id, email, role")
    .eq("id", memberId)
    .eq("shop_id", shopId)
    .maybeSingle();
  if (!target) {
    return NextResponse.json({ error: "Member not found." }, { status: 404 });
  }
  if (target.role === "owner") {
    return NextResponse.json(
      { error: "The shop owner cannot be removed." },
      { status: 403 },
    );
  }
  if (target.user_id === actor.userId) {
    return NextResponse.json(
      { error: "You cannot remove yourself." },
      { status: 403 },
    );
  }

  const { error } = await admin
    .from("shop_members")
    .delete()
    .eq("id", memberId)
    .eq("shop_id", shopId);
  if (error) {
    return NextResponse.json({ error: "Could not remove that member." }, { status: 500 });
  }
  return NextResponse.json({ ok: true, removedEmail: target.email });
}
