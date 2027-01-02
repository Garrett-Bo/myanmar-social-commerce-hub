import { NextResponse } from 'next/server';
import { readJsonOrNull } from '@/lib/http/request';
import { isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import { AuthError, requireAdmin } from '@/lib/auth/require';
import { audit } from '@/lib/admin';
import { pageMeta, parsePageParams } from '@/lib/enhancements';
import { captureError, newRequestId } from '@/lib/observability';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Admin support tooling (30). Admin = verified ADMIN_EMAILS user.
 * GET ?view=audit&search=&limit=&offset=     admin audit log
 * GET ?view=billing&search=&status=          billing history search
 * GET ?view=shop&shopId=                     timeline + notes + channel
 *                                            errors + recent billing/orders
 * POST { shopId, note }                      add a support note
 * Channel tokens/secrets are never selected here.
 */
function fail(err: unknown, requestId: string) {
  if (err instanceof AuthError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  captureError(err, { requestId, route: '/api/admin/support' });
  return NextResponse.json({ error: 'Admin support request failed.' }, { status: 500 });
}

export async function GET(request: Request) {
  const requestId = newRequestId(request);
  if (!isDbConfigured()) {
    return NextResponse.json({ demo: true, rows: [], total: 0 });
  }
  try {
    await requireAdmin();
    const params = new URL(request.url).searchParams;
    const view = params.get('view') ?? 'audit';
    const search = params.get('search')?.trim();
    const page = parsePageParams(params, 50, 200);

    if (view === 'audit') {
      const where: string[] = ['1=1']; const args: unknown[] = [];
      if (search) {
        args.push(`%${search}%`); const ph = `$${args.length}`;
        where.push(`(admin_email ILIKE ${ph} OR action ILIKE ${ph}
                     OR detail::text ILIKE ${ph})`);
      }
      const [count, rows] = await Promise.all([
        queryOne<{ total: number }>(
          `SELECT COUNT(*)::int AS total FROM admin_audit_log WHERE ${where.join(' AND ')}`, args),
        query(
          `SELECT a.id, a.admin_email, a.action, a.shop_id, s.name AS shop_name,
                  a.detail, a.created_at
             FROM admin_audit_log a LEFT JOIN shops s ON s.id = a.shop_id
            WHERE ${where.join(' AND ')}
            ORDER BY a.created_at DESC
            LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
          [...args, page.limit, page.offset]),
      ]);
      return NextResponse.json({ demo: false, rows, ...pageMeta(count?.total ?? 0, page) });
    }

    if (view === 'billing') {
      const where: string[] = ['1=1']; const args: unknown[] = [];
      const status = params.get('status')?.trim();
      if (status) { args.push(status); where.push(`b.status = $${args.length}`); }
      if (search) {
        args.push(`%${search}%`); const ph = `$${args.length}`;
        where.push(`(b.txn_id ILIKE ${ph} OR b.sender_name ILIKE ${ph}
                     OR b.sender_phone ILIKE ${ph} OR s.name ILIKE ${ph}
                     OR s.owner_email ILIKE ${ph} OR b.kind ILIKE ${ph})`);
      }
      const [count, rows] = await Promise.all([
        queryOne<{ total: number }>(
          `SELECT COUNT(*)::int AS total FROM billing_requests b
             JOIN shops s ON s.id = b.shop_id WHERE ${where.join(' AND ')}`, args),
        query(
          `SELECT b.id, b.shop_id, s.name AS shop_name, s.owner_email,
                  b.kind, b.amount_mmk, b.method, b.txn_id, b.sender_name,
                  b.sender_phone, b.status, b.reviewed_by, b.reviewed_at,
                  b.reject_reason, b.created_at
             FROM billing_requests b JOIN shops s ON s.id = b.shop_id
            WHERE ${where.join(' AND ')}
            ORDER BY b.created_at DESC
            LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
          [...args, page.limit, page.offset]),
      ]);
      return NextResponse.json({ demo: false, rows, ...pageMeta(count?.total ?? 0, page) });
    }

    if (view === 'shop') {
      const shopId = params.get('shopId') ?? '';
      if (!shopId) {
        return NextResponse.json({ error: 'shopId is required.' }, { status: 400 });
      }
      const shop = await queryOne(
        `SELECT id, name, owner_email, created_at FROM shops WHERE id = $1`, [shopId]);
      if (!shop) return NextResponse.json({ error: 'Shop not found.' }, { status: 404 });
      const [notes, channelErrors, channels, billing, auditRows, orders] = await Promise.all([
        query(`SELECT id, admin_email, note, created_at FROM admin_shop_notes
                WHERE shop_id = $1 ORDER BY created_at DESC LIMIT 50`, [shopId]),
        query(`SELECT id, platform, error, created_at FROM channel_error_events
                WHERE shop_id = $1 ORDER BY created_at DESC LIMIT 50`, [shopId]),
        query(`SELECT id, platform, account_name, page_id, status, is_active,
                      last_message_at, last_error, token_hint, updated_at
                 FROM channel_connections WHERE shop_id = $1
                ORDER BY platform`, [shopId]),
        query(`SELECT id, kind, amount_mmk, method, txn_id, status, created_at,
                      reviewed_at, reject_reason
                 FROM billing_requests WHERE shop_id = $1
                ORDER BY created_at DESC LIMIT 20`, [shopId]),
        query(`SELECT id, admin_email, action, detail, created_at
                 FROM admin_audit_log WHERE shop_id = $1
                ORDER BY created_at DESC LIMIT 50`, [shopId]),
        query(`SELECT status, COUNT(*)::int AS count FROM orders
                WHERE shop_id = $1 GROUP BY status`, [shopId]),
      ]);
      // Timeline: merge the dated streams, newest first.
      const timeline = [
        ...(notes as { created_at: string }[]).map((n) => ({ type: 'note', at: n.created_at, data: n })),
        ...(channelErrors as { created_at: string }[]).map((n) => ({ type: 'channel_error', at: n.created_at, data: n })),
        ...(billing as { created_at: string }[]).map((n) => ({ type: 'billing', at: n.created_at, data: n })),
        ...(auditRows as { created_at: string }[]).map((n) => ({ type: 'audit', at: n.created_at, data: n })),
      ].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 100);
      return NextResponse.json({
        demo: false, shop, notes, channelErrors, channels, billing,
        audit: auditRows, orderCounts: orders, timeline,
      });
    }

    return NextResponse.json({ error: 'Unknown view.' }, { status: 400 });
  } catch (err) { return fail(err, requestId); }
}

export async function POST(request: Request) {
  const requestId = newRequestId(request);
  if (!isDbConfigured()) {
    return NextResponse.json({ demo: true, ok: false });
  }
  try {
    const admin = await requireAdmin();
    const body = ((await readJsonOrNull(request, 16 * 1024)) ?? {}) as {
      shopId?: string; note?: string;
    };
    if (!body.shopId || !body.note?.trim()) {
      return NextResponse.json({ error: 'shopId and note are required.' }, { status: 400 });
    }
    const row = await queryOne(
      `INSERT INTO admin_shop_notes (shop_id, admin_email, note)
       VALUES ($1, $2, $3) RETURNING id, admin_email, note, created_at`,
      [body.shopId, admin.email, body.note.trim().slice(0, 2000)]);
    await audit(admin.email, 'shop_note', body.shopId, { noteId: (row as { id: string }).id });
    return NextResponse.json({ note: row }, { status: 201 });
  } catch (err) { return fail(err, requestId); }
}
