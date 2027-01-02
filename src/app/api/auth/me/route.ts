import { NextResponse } from 'next/server';
import { isDbConfigured, query } from '@/lib/db/postgres';
import { getCurrentUser } from '@/lib/auth/session';
import { isAdminEmail } from '@/lib/auth/require';
import { jsonError } from '@/lib/auth/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Current user + their member shops (drives auth-context in slice 2).
 * Demo mode (no DATABASE_URL): 200 { user: null, demo: true }.
 * Configured but signed out: 401.
 */
export async function GET() {
  if (!isDbConfigured()) {
    return NextResponse.json({ user: null, shops: [], demo: true });
  }
  const user = await getCurrentUser();
  if (!user) return jsonError(401, 'Sign in required.');

  const shops = await query<{
    id: string; name: string; owner_email: string; role: 'owner' | 'staff';
    telegram_chat_id: string | null; google_sheet_id: string | null;
    kpay_number: string | null; kpay_name: string | null;
    wave_number: string | null; wave_name: string | null;
    created_at: Date | string; updated_at: Date | string;
  }>(
    `SELECT s.id, s.name, s.owner_email, m.role,
            s.telegram_chat_id, s.google_sheet_id,
            s.kpay_number, s.kpay_name, s.wave_number, s.wave_name,
            s.created_at, s.updated_at
       FROM shop_members m
       JOIN shops s ON s.id = m.shop_id
      WHERE m.user_id = $1
      ORDER BY s.created_at ASC`,
    [user.id],
  );

  return NextResponse.json({
    user: { id: user.id, email: user.email, isAdmin: isAdminEmail(user.email) },
    shops,
    demo: false,
  });
}
