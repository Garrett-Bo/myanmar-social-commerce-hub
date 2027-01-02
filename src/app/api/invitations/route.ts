import { createHash, randomBytes } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { canAddSeat, effectiveSeats } from "@/lib/limits";
import { AuthError, requireShopMember, requireVerifiedUser } from "@/lib/auth/require";
import { checkRateLimits } from "@/lib/auth/rate-limit";
import { readJsonOrNull } from "@/lib/http/request";
import type { AuthUser } from "@/lib/auth/session";
import { isDbConfigured, query, queryOne, withTransaction } from "@/lib/db/postgres";
import { isSmtpConfigured, sendInviteEmail } from "@/lib/auth/email";

/**
 * Team invitations.
 *
 * POST   { shopId, email, role }        invite (owner only — shop_members
 *                                        roles are owner|staff; an "admin"
 *                                        invitation joins as staff).
 *                                        Seat limit is enforced counting
 *                                        members + pending invites against
 *                                        paid_seats (default 1).
 *        { action: "accept", token }    accept; requires a signed-in user
 *                                        whose email matches the invitation.
 * GET    ?shopId=…                       members + pending invitations + seat usage.
 *        ?token=…                        invitation preview for the accept page
 *                                        (the token itself is the credential).
 * DELETE { shopId, memberId }            remove staff (owner only, never the
 *                                        owner; memberId is the user id).
 *        { shopId, invitationId }        revoke a pending invitation (owner).
 *
 * Only the SHA-256 hash of the invite token is stored (token_hash is never
 * selected into a response). The raw token is returned once, as a shareable
 * link, and emailed via SMTP when configured (29); without SMTP the owner
 * sends the link over Viber/Messenger themselves.
 * POST { action:"resend", shopId, invitationId }  rotate token + re-email
 * PATCH { shopId, memberId, role }                owner-only role change
 *
 * Schema mapping (db/schema.sql): shop_invitations has no status column —
 * pending = accepted_at IS NULL and not expired; revoking deletes the row
 * so the email can be re-invited. Invitation role 'staff' is stored as
 * 'member' (the schema's check) and mapped back in responses.
 * Demo mode (no DATABASE_URL): 503, nothing stored.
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

/** API role -> stored shop_invitations.role */
function storedRole(role: string): string {
  return role === "staff" ? "member" : role;
}
/** Stored role -> API role */
function apiRole(role: string): string {
  return role === "member" ? "staff" : role;
}

interface Actor {
  userId: string;
  email: string;
  role: string;
}

async function requireMember(
  shopId: string,
  roles?: string[],
): Promise<Actor | NextResponse> {
  if (!isDbConfigured()) {
    return NextResponse.json(
      { error: "Demo mode: invitations need a configured database.", demo: true },
      { status: 503 },
    );
  }
  try {
    const { user, role } = await requireShopMember(shopId);
    if (roles && !roles.includes(role)) {
      return NextResponse.json(
        { error: `Only ${roles.join(" or ")} can do this.` },
        { status: 403 },
      );
    }
    return { userId: user.id, email: user.email, role };
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}

async function seatUsage(shopId: string) {
  const row = await queryOne<{
    paid_seats: number | null;
    status: string | null;
    trial_ends_at: string | Date | null;
    extras_expire_at: string | Date | null;
    current_period_end: string | Date | null;
    ai_paused: boolean | null;
    grace_ends_at: string | Date | null;
    member_count: number;
    pending_count: number;
  }>(
    `SELECT sub.paid_seats, sub.status, sub.trial_ends_at, sub.extras_expire_at,
            sub.current_period_end,
            sub.ai_paused, sub.grace_ends_at,
            (SELECT COUNT(*)::int FROM shop_members m
              WHERE m.shop_id = $1) AS member_count,
            (SELECT COUNT(*)::int FROM shop_invitations i
              WHERE i.shop_id = $1 AND i.accepted_at IS NULL
                AND i.expires_at > now()) AS pending_count
       FROM (SELECT $1::uuid AS shop_id) base
       LEFT JOIN shop_subscriptions sub ON sub.shop_id = base.shop_id`,
    [shopId],
  );
  const subscription = row
    ? {
        paid_seats: row.paid_seats,
        status: row.status,
        trial_ends_at: row.trial_ends_at,
        extras_expire_at: row.extras_expire_at,
        current_period_end: row.current_period_end,
        ai_paused: row.ai_paused,
        grace_ends_at: row.grace_ends_at,
      }
    : null;
  const memberCount = row?.member_count ?? 0;
  const pendingCount = row?.pending_count ?? 0;
  return {
    subscription,
    memberCount,
    pendingCount,
    limit: effectiveSeats(subscription),
    used: memberCount + pendingCount,
  };
}

export async function POST(request: NextRequest) {
  const body = await readJsonOrNull(request, 16 * 1024);
  if (!body) {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (body.action === "resend") {
    return resendInvitation(request, body);
  }
  if (body.action === "accept") {
    try {
      return await acceptInvitation(String(body.token ?? "").trim());
    } catch (err) {
      if (err instanceof AuthError) {
        return NextResponse.json({ error: err.message }, { status: err.status });
      }
      throw err;
    }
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

  const actor = await requireMember(shopId, ["owner"]);
  if (actor instanceof NextResponse) return actor;
  const inviteLimit = checkRateLimits([
    { key: `invite:shop:${shopId}`, limit: 20, windowMs: 60 * 60 * 1000 },
  ]);
  if (!inviteLimit.ok) {
    return NextResponse.json({ error: "Too many invitations. Try again later." },
      { status: 429, headers: { "Retry-After": String(inviteLimit.retryAfterSec) } });
  }

  const existingMember = await queryOne<{ user_id: string }>(
    `SELECT m.user_id FROM shop_members m
       JOIN users u ON u.id = m.user_id
      WHERE m.shop_id = $1 AND lower(u.email) = $2`,
    [shopId, email],
  );
  if (existingMember) {
    return NextResponse.json(
      { error: "That email is already a member of this shop." },
      { status: 409 },
    );
  }

  // Expired invitations still occupy the (shop_id, lower(email)) pending
  // unique index, so clear them before checking / inserting.
  await query(
    `DELETE FROM shop_invitations
      WHERE shop_id = $1 AND lower(email) = $2
        AND accepted_at IS NULL AND expires_at <= now()`,
    [shopId, email],
  );
  const existingInvite = await queryOne<{ id: string }>(
    `SELECT id FROM shop_invitations
      WHERE shop_id = $1 AND lower(email) = $2
        AND accepted_at IS NULL AND expires_at > now()`,
    [shopId, email],
  );
  if (existingInvite) {
    return NextResponse.json(
      { error: "A pending invitation for that email already exists. Revoke it first to resend." },
      { status: 409 },
    );
  }

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(
    Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000,
  );

  // Seat check + insert in one transaction under a per-shop advisory
  // lock, so parallel invites cannot race past the paid seat limit.
  // Fail-closed: any error means no invitation is created.
  let invitation: {
    id: string; email: string; role: string;
    expires_at: string | Date; created_at: string | Date;
  } | null = null;
  let seatError: NextResponse | null = null;
  try {
    invitation = await withTransaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`seats:${shopId}`]);
      const usage = await seatUsage(shopId);
      const check = canAddSeat(usage.subscription, usage.used);
      if (!check.allowed) {
        seatError = NextResponse.json(
          { error: check.reason, seatLimit: check.limit,
            seatsUsed: check.used, upgrade: "extra_seat" },
          { status: 403 },
        );
        return null;
      }
      const { rows } = await client.query(
        `INSERT INTO shop_invitations
           (shop_id, email, role, token_hash, invited_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, email, role, expires_at, created_at`,
        [shopId, email, storedRole(role), hashToken(token), actor.userId, expiresAt],
      );
      return rows[0] ?? null;
    });
  } catch (err) {
    if ((err as { code?: string })?.code === "23505") {
      return NextResponse.json(
        { error: "A pending invitation for that email already exists. Revoke it first to resend." },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: "Could not create the invitation. Please try again." },
      { status: 500 },
    );
  }
  if (seatError) return seatError;
  if (!invitation) {
    return NextResponse.json(
      { error: "Could not create the invitation. Please try again." },
      { status: 500 },
    );
  }

  const origin = request.nextUrl.origin;
  let emailDelivered = false;
  if (isSmtpConfigured()) {
    const shop = await queryOne<{ name: string }>(
      "SELECT name FROM shops WHERE id = $1", [shopId]).catch(() => null);
    emailDelivered = await sendInviteEmail(email, token, shop?.name)
      .then(() => true).catch(() => false);
  }
  return NextResponse.json(
    {
      invitation: {
        ...invitation,
        role: apiRole(invitation.role),
        status: "pending",
      },
      inviteUrl: `${origin}/invite/${token}`,
      emailDelivered,
      emailConfigured: isSmtpConfigured(),
    },
    { status: 201 },
  );
}

async function acceptInvitation(token: string) {
  if (!token) {
    return NextResponse.json({ error: "Invite token is required." }, { status: 400 });
  }
  if (!isDbConfigured()) {
    return NextResponse.json(
      { error: "Demo mode: invitations need a configured database.", demo: true },
      { status: 503 },
    );
  }

  let user: AuthUser;
  try {
    // Verified email required: pre-registering the invited email must
    // not be enough to join the shop.
    user = await requireVerifiedUser();
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json(
        { error: err.status === 403 ? err.message
          : "Sign in with the invited email address to accept." },
        { status: err.status },
      );
    }
    throw err;
  }

  const invitation = await queryOne<{
    id: string; shop_id: string; email: string; role: string;
    expires_at: string | Date; accepted_at: string | Date | null;
  }>(
    `SELECT id, shop_id, email, role, expires_at, accepted_at
       FROM shop_invitations WHERE token_hash = $1`,
    [hashToken(token)],
  );
  if (!invitation) {
    return NextResponse.json({ error: "This invite link is not valid." }, { status: 404 });
  }
  if (invitation.accepted_at) {
    return NextResponse.json(
      { error: "This invitation was already accepted." },
      { status: 409 },
    );
  }
  if (new Date(invitation.expires_at).getTime() < Date.now()) {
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

  const alreadyMember = await queryOne<{ role: string }>(
    "SELECT role FROM shop_members WHERE shop_id = $1 AND user_id = $2",
    [invitation.shop_id, user.id],
  );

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
  }

  // Join + mark accepted atomically. shop_members roles are owner|staff,
  // so an "admin" invitation also joins as staff.
  await withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",
      [`seats:${invitation.shop_id}`]);
    if (!alreadyMember) {
      const usage = await seatUsage(invitation.shop_id);
      if (usage.memberCount >= usage.limit) {
        throw new AuthError(403,
          "This shop has no free seats right now. The owner needs to add a seat on the Billing page first.");
      }
    }
    await client.query(
      `INSERT INTO shop_members (user_id, shop_id, role)
       VALUES ($1, $2, 'staff')
       ON CONFLICT (user_id, shop_id) DO NOTHING`,
      [user.id, invitation.shop_id],
    );
    await client.query(
      `UPDATE shop_invitations SET accepted_at = now()
        WHERE id = $1 AND shop_id = $2 AND accepted_at IS NULL`,
      [invitation.id, invitation.shop_id],
    );
  });

  return NextResponse.json({
    ok: true,
    shopId: invitation.shop_id,
    role: alreadyMember?.role ?? "staff",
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

  const [members, usage] = await Promise.all([
    query<{ id: string; user_id: string; email: string; role: string;
            created_at: string | Date; last_active_at: string | Date | null }>(
      `SELECT m.user_id AS id, m.user_id, u.email, m.role, m.created_at,
              u.last_active_at
         FROM shop_members m
         JOIN users u ON u.id = m.user_id
        WHERE m.shop_id = $1
        ORDER BY m.created_at ASC`,
      [shopId],
    ),
    seatUsage(shopId),
  ]);

  // Pending invitations (with emails) are only shown to the owner.
  let invitations: unknown[] = [];
  if (actor.role === "owner") {
    const rows = await query<{
      id: string; email: string; role: string;
      invited_by: string | null;
      expires_at: string | Date; created_at: string | Date;
    }>(
      `SELECT i.id, i.email, i.role, inviter.email AS invited_by,
              i.expires_at, i.created_at
         FROM shop_invitations i
         LEFT JOIN users inviter ON inviter.id = i.invited_by
        WHERE i.shop_id = $1 AND i.accepted_at IS NULL AND i.expires_at > now()
        ORDER BY i.created_at DESC`,
      [shopId],
    );
    invitations = rows.map((r) => ({
      ...r,
      role: apiRole(r.role),
      status: "pending",
    }));
  }

  return NextResponse.json({
    members,
    invitations,
    seatLimit: usage.limit,
    seatsUsed: usage.used,
    memberCount: usage.memberCount,
    pendingCount: usage.pendingCount,
    currentRole: actor.role,
  });
}

async function previewInvitation(token: string) {
  if (!isDbConfigured()) {
    return NextResponse.json(
      { error: "Demo mode: invitations need a configured database.", demo: true },
      { status: 503 },
    );
  }
  const invitation = await queryOne<{
    email: string; role: string;
    expires_at: string | Date; accepted_at: string | Date | null;
    shop_name: string | null;
  }>(
    `SELECT i.email, i.role, i.expires_at, i.accepted_at, s.name AS shop_name
       FROM shop_invitations i
       JOIN shops s ON s.id = i.shop_id
      WHERE i.token_hash = $1`,
    [hashToken(token)],
  );
  if (!invitation) {
    return NextResponse.json({ error: "This invite link is not valid." }, { status: 404 });
  }
  const status = invitation.accepted_at
    ? "accepted"
    : new Date(invitation.expires_at).getTime() < Date.now()
      ? "expired"
      : "pending";

  return NextResponse.json({
    invitation: {
      email: invitation.email,
      role: apiRole(invitation.role),
      status,
      expiresAt: invitation.expires_at,
      shopName: invitation.shop_name ?? "a ShweShop store",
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

  if (invitationId) {
    const actor = await requireMember(shopId, ["owner"]);
    if (actor instanceof NextResponse) return actor;
    // No 'revoked' status in the schema: deleting frees the email/seat.
    const revoked = await queryOne<{ id: string }>(
      `DELETE FROM shop_invitations
        WHERE id = $1 AND shop_id = $2 AND accepted_at IS NULL
        RETURNING id`,
      [invitationId, shopId],
    ).catch(() => null);
    if (!revoked) {
      return NextResponse.json({ error: "Invitation not found." }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  }

  // Removing a person is owner-only, and the owner can never be removed.
  const actor = await requireMember(shopId, ["owner"]);
  if (actor instanceof NextResponse) return actor;

  const target = await queryOne<{ user_id: string; email: string; role: string }>(
    `SELECT m.user_id, u.email, m.role
       FROM shop_members m
       JOIN users u ON u.id = m.user_id
      WHERE m.user_id = $1 AND m.shop_id = $2`,
    [memberId, shopId],
  ).catch(() => null);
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

  await query(
    "DELETE FROM shop_members WHERE user_id = $1 AND shop_id = $2",
    [memberId, shopId],
  );
  return NextResponse.json({ ok: true, removedEmail: target.email });
}

/** Resend (29): owner only. Rotates the token (old link dies), extends
 *  expiry 7 days, emails via SMTP when configured, returns the new link
 *  once for manual sharing when it is not. */
async function resendInvitation(
  request: NextRequest, body: Record<string, unknown>,
) {
  const shopId = String(body.shopId ?? "").trim();
  const invitationId = String(body.invitationId ?? "").trim();
  if (!shopId || !invitationId) {
    return NextResponse.json(
      { error: "shopId and invitationId are required." }, { status: 400 });
  }
  const actor = await requireMember(shopId, ["owner"]);
  if (actor instanceof NextResponse) return actor;
  const limit = checkRateLimits([
    { key: `invite-resend:shop:${shopId}`, limit: 20, windowMs: 60 * 60 * 1000 },
  ]);
  if (!limit.ok) {
    return NextResponse.json({ error: "Too many resends. Try again later." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } });
  }
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000);
  const invitation = await queryOne<{ id: string; email: string; role: string }>(
    `UPDATE shop_invitations
        SET token_hash = $3, expires_at = $4
      WHERE id = $1 AND shop_id = $2 AND accepted_at IS NULL
      RETURNING id, email, role`,
    [invitationId, shopId, hashToken(token), expiresAt]).catch(() => null);
  if (!invitation) {
    return NextResponse.json({ error: "Invitation not found." }, { status: 404 });
  }
  let emailDelivered = false;
  if (isSmtpConfigured()) {
    const shop = await queryOne<{ name: string }>(
      "SELECT name FROM shops WHERE id = $1", [shopId]).catch(() => null);
    emailDelivered = await sendInviteEmail(invitation.email, token, shop?.name)
      .then(() => true).catch(() => false);
  }
  return NextResponse.json({
    ok: true,
    inviteUrl: `${request.nextUrl.origin}/invite/${token}`,
    emailDelivered,
    emailConfigured: isSmtpConfigured(),
    expiresAt,
  });
}

/** Role change (29): owner only. Promote staff to owner or demote an
 *  owner to staff, but never demote the last owner or yourself. */
export async function PATCH(request: NextRequest) {
  const body = await readJsonOrNull(request, 16 * 1024);
  if (!body) {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const shopId = String(body.shopId ?? "").trim();
  const memberId = String(body.memberId ?? "").trim();
  const role = String(body.role ?? "").trim();
  if (!shopId || !memberId || !["owner", "staff"].includes(role)) {
    return NextResponse.json(
      { error: "shopId, memberId and role (owner|staff) are required." },
      { status: 400 });
  }
  const actor = await requireMember(shopId, ["owner"]);
  if (actor instanceof NextResponse) return actor;
  if (memberId === actor.userId && role !== "owner") {
    return NextResponse.json(
      { error: "You cannot demote yourself." }, { status: 403 });
  }
  const target = await queryOne<{ role: string; owners: number }>(
    `SELECT m.role,
            (SELECT COUNT(*)::int FROM shop_members
              WHERE shop_id = $2 AND role = 'owner') AS owners
       FROM shop_members m WHERE m.user_id = $1 AND m.shop_id = $2`,
    [memberId, shopId]).catch(() => null);
  if (!target) {
    return NextResponse.json({ error: "Member not found." }, { status: 404 });
  }
  if (target.role === "owner" && role === "staff" && target.owners <= 1) {
    return NextResponse.json(
      { error: "A shop must keep at least one owner." }, { status: 403 });
  }
  await query(
    "UPDATE shop_members SET role = $3 WHERE user_id = $1 AND shop_id = $2",
    [memberId, shopId, role]);
  return NextResponse.json({ ok: true, memberId, role });
}
