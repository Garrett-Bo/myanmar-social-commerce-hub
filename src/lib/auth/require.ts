import { query, queryOne } from '@/lib/db/postgres';
import { getCurrentUser, type AuthUser } from './session';

/**
 * Server-side authorization guards (replaces Supabase RLS + require-shop-member).
 * Tenancy rule, same as before: a user may only touch a shop they are a
 * member of (shop_members row). Every data route must call one of these —
 * there is no database-level RLS safety net anymore.
 */
export class AuthError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type ShopRole = 'owner' | 'staff';

export function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isAdminEmail(email: string | null | undefined): boolean {
  return Boolean(email) && adminEmails().includes(email!.toLowerCase());
}

/** Signed-in user or throws AuthError(401). */
export async function requireUser(): Promise<AuthUser> {
  const user = await getCurrentUser();
  if (!user) throw new AuthError(401, 'Sign in required.');
  return user;
}

/**
 * Signed-in user with a VERIFIED email. Pre-registering someone else's
 * email must not grant anything: admin access, accepting an invitation,
 * creating a shop, and owner money/channel actions all require this.
 */
export async function requireVerifiedUser(): Promise<AuthUser> {
  const user = await requireUser();
  if (!user.emailVerified) {
    throw new AuthError(403,
      'Verify your email first — open the verification link we emailed you, ' +
      'or request a new one from the verify-email page.');
  }
  return user;
}

/** Verified shop owner (money, channels, billing, payment settings). */
export async function requireShopOwner(
  shopId: string,
): Promise<{ user: AuthUser; role: ShopRole }> {
  const member = await requireShopMember(shopId);
  if (member.role !== 'owner') {
    throw new AuthError(403, 'Only the shop owner can do this.');
  }
  if (!member.user.emailVerified) {
    throw new AuthError(403,
      'Verify your email first — open the verification link we emailed you.');
  }
  return member;
}

/**
 * Signed-in user + role for shopId, or throws AuthError(401/403).
 * Admins do NOT implicitly pass: admin routes use requireAdmin() instead,
 * so shop data access stays membership-scoped.
 */
export async function requireShopMember(
  shopId: string,
): Promise<{ user: AuthUser; role: ShopRole }> {
  const user = await requireUser();
  if (!shopId) throw new AuthError(400, 'shopId is required.');
  const row = await queryOne<{ role: ShopRole }>(
    'SELECT role FROM shop_members WHERE user_id = $1 AND shop_id = $2',
    [user.id, shopId],
  );
  if (!row) throw new AuthError(403, 'You are not a member of this shop.');
  // Last-active for the team list (29), throttled to one write / 5 min
  // and best-effort so a pre-011 database never breaks shop access.
  void query(
    `UPDATE users SET last_active_at = now()
      WHERE id = $1 AND (last_active_at IS NULL
        OR last_active_at < now() - interval '5 minutes')`, [user.id],
  ).catch(() => undefined);
  return { user, role: row.role };
}

/** Non-throwing variant for routes that fall back to demo/public behaviour. */
export async function tryRequireShopMember(
  shopId: string,
): Promise<{ user: AuthUser; role: ShopRole } | null> {
  try {
    return await requireShopMember(shopId);
  } catch {
    return null;
  }
}

/** Signed-in admin (ADMIN_EMAILS + verified email) or throws 401/403.
 *  The allowlist alone is not enough: an unverified pre-registration of
 *  an admin email must never become admin. */
export async function requireAdmin(): Promise<AuthUser> {
  const user = await requireVerifiedUser();
  if (!isAdminEmail(user.email)) throw new AuthError(403, 'Admin access required.');
  return user;
}
