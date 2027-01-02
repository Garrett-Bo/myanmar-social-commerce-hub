import { NextRequest, NextResponse } from 'next/server';

import { AuthError, requireShopMember } from '@/lib/auth/require';
import { isDbConfigured, query, queryOne } from '@/lib/db/postgres';

/**
 * Channel connections API.
 *
 * GET    /api/channels?shopId=...            list (masked, never any token)
 * POST   /api/channels                       connect / reconnect a channel
 * PATCH  /api/channels                       { action: 'toggle' | 'test' }
 * DELETE /api/channels?shopId=...&id=...     disconnect (clears stored token)
 *
 * Auth: the signed-in user must be a shop member (requireShopMember).
 * Every query filters by shop_id; access_token/webhook_secret are selected
 * only where the server itself needs them (token test) and are stripped
 * from every response by maskChannel / explicit column lists.
 *
 * Entitlement: the base plan includes 1 active connection (TikTok OR Viber).
 * Messenger, Telegram, or any extra connection is +10,000 MMK/month, tracked
 * as shop_subscriptions.paid_connections. Connecting beyond the paid count
 * returns 402 so the UI can offer the upgrade.
 *
 * Demo mode: when DATABASE_URL is unset, GET returns a clearly-labelled
 * demo list and writes are accepted without storing anything (the submitted
 * token is discarded, only its hint is echoed). Demo responses never
 * contain real shop data.
 */

type Platform = 'facebook' | 'tiktok' | 'telegram' | 'viber';

const PLATFORMS: Platform[] = ['facebook', 'tiktok', 'telegram', 'viber'];

/** Platforms that can be connected now but cannot send outbound yet. */
const LIMITED_PLATFORMS: Platform[] = ['tiktok', 'viber'];

const GRAPH_VERSION = 'v21.0';

interface ChannelRow {
  id: string;
  shop_id: string;
  platform: Platform;
  account_name: string | null;
  page_id: string | null;
  avatar_url: string | null;
  is_active: boolean;
  status: string;
  last_message_at: string | Date | null;
  last_error: string | null;
  token_hint: string | null;
  // Server-only fields, stripped before any response:
  access_token?: string | null;
  webhook_secret?: string | null;
}

const MASKED_COLUMNS =
  'id, shop_id, platform, account_name, page_id, avatar_url, is_active, status, last_message_at, last_error, token_hint';

function maskChannel(row: ChannelRow) {
  return {
    id: row.id,
    shop_id: row.shop_id,
    platform: row.platform,
    account_name: row.account_name,
    page_id: row.page_id,
    avatar_url: row.avatar_url,
    is_active: row.is_active,
    status: row.status,
    last_message_at:
      row.last_message_at instanceof Date
        ? row.last_message_at.toISOString()
        : row.last_message_at,
    last_error: row.last_error,
    token_hint: row.token_hint,
  };
}

function tokenHint(token: string): string {
  return token.length >= 4 ? `••••${token.slice(-4)}` : '••••';
}

function jsonError(status: number, error: string, extra?: Record<string, unknown>) {
  return NextResponse.json({ error, ...extra }, { status });
}

function demoChannels() {
  return PLATFORMS.map((platform) => ({
    id: `demo-${platform}`,
    shop_id: 'demo',
    platform,
    account_name: null,
    page_id: null,
    avatar_url: null,
    is_active: false,
    status: 'disconnected',
    last_message_at: null,
    last_error: null,
    token_hint: null,
    demo: true,
  }));
}

/**
 * Verify the signed-in user is a member of the shop.
 * Returns the member role, or a NextResponse error to return as-is.
 */
async function requireMember(shopId: string): Promise<string | NextResponse> {
  try {
    const { role } = await requireShopMember(shopId);
    return role;
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.status, err.message);
    return jsonError(500, 'Auth is not configured on the server.');
  }
}

/** Paid connection allowance; base plan = 1. */
async function paidConnectionLimit(shopId: string): Promise<number> {
  const row = await queryOne<{ paid_connections: number | null }>(
    'SELECT paid_connections FROM shop_subscriptions WHERE shop_id = $1',
    [shopId],
  ).catch(() => null);
  const value = row?.paid_connections;
  return typeof value === 'number' && value >= 1 ? value : 1;
}

async function activeConnectionIds(shopId: string): Promise<string[]> {
  const rows = await query<{ id: string }>(
    'SELECT id FROM channel_connections WHERE shop_id = $1 AND is_active = true',
    [shopId],
  ).catch(() => []);
  return rows.map((r) => r.id);
}

/**
 * 402 response when activating one more connection would exceed the plan,
 * or null when there is room. `excludeId` is the connection being
 * reconnected/reactivated, which does not consume a new slot.
 */
async function connectionLimitError(
  shopId: string,
  excludeId?: string,
): Promise<NextResponse | null> {
  const [limit, activeIds] = await Promise.all([
    paidConnectionLimit(shopId),
    activeConnectionIds(shopId),
  ]);
  const activeCount = activeIds.filter((id) => id !== excludeId).length;

  if (activeCount < limit) return null;
  return jsonError(
    402,
    `Your plan includes ${limit} active connection${limit === 1 ? '' : 's'} and ${activeCount} ${activeCount === 1 ? 'is' : 'are'} already active. Each extra connection (Messenger, Telegram, or another channel) is +10,000 MMK/month.`,
    { code: 'connection_limit', limit, active: activeCount },
  );
}

function isPlatform(value: unknown): value is Platform {
  return typeof value === 'string' && (PLATFORMS as string[]).includes(value);
}

function cleanString(value: unknown, max = 200): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

// ---------------------------------------------------------------------------
// GET — list connections (masked)
// ---------------------------------------------------------------------------

export async function GET(request: NextRequest) {
  const shopId = request.nextUrl.searchParams.get('shopId');
  if (!shopId) return jsonError(400, 'shopId is required.');

  if (!isDbConfigured()) {
    return NextResponse.json({ demo: true, channels: demoChannels() });
  }

  const member = await requireMember(shopId);
  if (member instanceof NextResponse) return member;

  let rows: ChannelRow[];
  try {
    rows = await query<ChannelRow>(
      `SELECT ${MASKED_COLUMNS} FROM channel_connections
        WHERE shop_id = $1 ORDER BY platform ASC`,
      [shopId],
    );
  } catch (err) {
    return jsonError(500, `Could not load channels: ${err instanceof Error ? err.message : 'unknown error'}`);
  }

  const limit = await paidConnectionLimit(shopId);
  return NextResponse.json({
    demo: false,
    channels: rows.map(maskChannel),
    paidConnections: limit,
  });
}

// ---------------------------------------------------------------------------
// POST — connect / reconnect
// Body: { shopId, platform, accountName?, pageId?, accessToken,
//         webhookSecret?, avatarUrl? }
// One connection per platform per shop: reconnecting replaces the token.
// ---------------------------------------------------------------------------

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!body) return jsonError(400, 'Invalid JSON body.');

  const shopId = cleanString(body.shopId, 100);
  const platform = body.platform;
  const accessToken = cleanString(body.accessToken, 4096);
  if (!shopId) return jsonError(400, 'shopId is required.');
  if (!isPlatform(platform)) {
    return jsonError(400, `platform must be one of: ${PLATFORMS.join(', ')}.`);
  }
  if (!accessToken) return jsonError(400, 'accessToken is required.');

  const accountName = cleanString(body.accountName, 120);
  const pageId = cleanString(body.pageId, 120);
  const webhookSecret = cleanString(body.webhookSecret, 512);
  const avatarUrl = cleanString(body.avatarUrl, 1024);

  if (!isDbConfigured()) {
    // Demo: accept and echo a masked placeholder. The token is NOT stored.
    return NextResponse.json(
      {
        demo: true,
        channel: {
          id: `demo-${platform}`,
          shop_id: shopId,
          platform,
          account_name: accountName,
          page_id: pageId,
          avatar_url: avatarUrl,
          is_active: true,
          status: LIMITED_PLATFORMS.includes(platform) ? 'limited' : 'active',
          last_message_at: null,
          last_error: null,
          token_hint: tokenHint(accessToken),
          demo: true,
        },
        note: 'Demo mode: connection accepted for preview only, token was not stored.',
      },
      { status: 201 },
    );
  }

  const member = await requireMember(shopId);
  if (member instanceof NextResponse) return member;

  // Existing connection for this platform? Reconnecting it does not use a
  // new paid slot, but reactivating a paused one does if the plan is full.
  let existing: { id: string; is_active: boolean } | null;
  try {
    existing = await queryOne<{ id: string; is_active: boolean }>(
      `SELECT id, is_active FROM channel_connections
        WHERE shop_id = $1 AND platform = $2
        ORDER BY updated_at DESC LIMIT 1`,
      [shopId, platform],
    );
  } catch (err) {
    return jsonError(500, `Could not check existing channels: ${err instanceof Error ? err.message : 'unknown error'}`);
  }

  const limitError = await connectionLimitError(shopId, existing?.id);
  if (limitError) return limitError;

  // account_name / page_id are NOT NULL in the schema; fall back to the
  // platform name / empty page id when the UI does not supply them yet
  // (webhook routing needs a real page_id, so the UI should collect it).
  const fields = [
    accountName ?? platform,
    pageId ?? '',
    accessToken,
    webhookSecret,
    avatarUrl,
    LIMITED_PLATFORMS.includes(platform) ? 'limited' : 'active',
    tokenHint(accessToken),
  ];

  let row: ChannelRow | null;
  try {
    row = existing
      ? await queryOne<ChannelRow>(
          `UPDATE channel_connections
              SET account_name = $3, page_id = $4, access_token = $5,
                  webhook_secret = $6, avatar_url = $7, is_active = true,
                  status = $8, token_hint = $9, last_error = NULL
            WHERE id = $1 AND shop_id = $2
            RETURNING ${MASKED_COLUMNS}`,
          [existing.id, shopId, ...fields],
        )
      : await queryOne<ChannelRow>(
          `INSERT INTO channel_connections
             (shop_id, platform, account_name, page_id, access_token,
              webhook_secret, avatar_url, is_active, status, token_hint, last_error)
           VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, $9, NULL)
           RETURNING ${MASKED_COLUMNS}`,
          [shopId, platform, ...fields],
        );
  } catch (err) {
    return jsonError(
      500,
      `Could not save the connection: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
  }
  if (!row) return jsonError(500, 'Could not save the connection: no row returned');

  return NextResponse.json(
    { demo: false, channel: maskChannel(row) },
    { status: existing ? 200 : 201 },
  );
}

// ---------------------------------------------------------------------------
// PATCH — toggle active/paused, or test the stored token
// Body: { shopId, id, action: 'toggle' | 'test', isActive? }
// ---------------------------------------------------------------------------

export async function PATCH(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!body) return jsonError(400, 'Invalid JSON body.');

  const shopId = cleanString(body.shopId, 100);
  const id = cleanString(body.id, 100);
  const action = body.action;
  if (!shopId || !id) return jsonError(400, 'shopId and id are required.');
  if (action !== 'toggle' && action !== 'test') {
    return jsonError(400, "action must be 'toggle' or 'test'.");
  }

  if (!isDbConfigured()) {
    return NextResponse.json({
      demo: true,
      ok: true,
      note: 'Demo mode: nothing was changed or tested against a real account.',
    });
  }

  const member = await requireMember(shopId);
  if (member instanceof NextResponse) return member;

  let channel: ChannelRow | null;
  try {
    // access_token is selected only so 'test' can verify it server-side;
    // maskChannel strips it from every response below.
    channel = await queryOne<ChannelRow>(
      `SELECT ${MASKED_COLUMNS}, access_token FROM channel_connections
        WHERE id = $1 AND shop_id = $2`,
      [id, shopId],
    );
  } catch (err) {
    return jsonError(500, `Could not load the channel: ${err instanceof Error ? err.message : 'unknown error'}`);
  }
  if (!channel) return jsonError(404, 'Channel connection not found.');

  if (action === 'toggle') {
    const nextActive =
      typeof body.isActive === 'boolean' ? body.isActive : !channel.is_active;

    if (nextActive && !channel.is_active) {
      const limitError = await connectionLimitError(shopId, channel.id);
      if (limitError) return limitError;
    }

    const row = await queryOne<ChannelRow>(
      `UPDATE channel_connections
          SET is_active = $3, status = $4
        WHERE id = $1 AND shop_id = $2
        RETURNING ${MASKED_COLUMNS}`,
      [
        channel.id, shopId, nextActive,
        nextActive
          ? LIMITED_PLATFORMS.includes(channel.platform) ? 'limited' : 'active'
          : 'paused',
      ],
    ).catch(() => null);
    if (!row) return jsonError(500, 'Could not update the channel.');
    return NextResponse.json({ demo: false, ok: true, channel: maskChannel(row) });
  }

  // action === 'test' — verify the stored token with the provider.
  const test = await testChannel(channel);
  const status = test.ok
    ? LIMITED_PLATFORMS.includes(channel.platform) ? 'limited' : 'active'
    : test.limited ? 'limited' : 'error';
  const lastError = test.ok || test.limited ? null : test.detail.slice(0, 500);

  await query(
    `UPDATE channel_connections SET status = $3, last_error = $4
      WHERE id = $1 AND shop_id = $2`,
    [channel.id, shopId, status, lastError],
  ).catch(() => undefined);

  return NextResponse.json({
    demo: false,
    ok: test.ok,
    limited: test.limited ?? false,
    detail: test.detail,
    channel: maskChannel({ ...channel, status, last_error: lastError }),
  });
}

async function testChannel(
  channel: ChannelRow,
): Promise<{ ok: boolean; limited?: boolean; detail: string }> {
  const token = channel.access_token;
  if (!token) {
    return { ok: false, detail: 'No token stored. Reconnect this channel.' };
  }

  try {
    if (channel.platform === 'telegram') {
      const res = await fetch(
        `https://api.telegram.org/bot${encodeURIComponent(token)}/getMe`,
      );
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        result?: { username?: string; first_name?: string };
        description?: string;
      } | null;
      if (!res.ok || !body?.ok) {
        return {
          ok: false,
          detail: `Telegram rejected the bot token: ${body?.description ?? res.status}`,
        };
      }
      const name = body.result?.username
        ? `@${body.result.username}`
        : (body.result?.first_name ?? 'bot');
      return { ok: true, detail: `Connected to Telegram bot ${name}.` };
    }

    if (channel.platform === 'facebook') {
      const res = await fetch(
        `https://graph.facebook.com/${GRAPH_VERSION}/me?fields=id,name&access_token=${encodeURIComponent(token)}`,
      );
      const body = (await res.json().catch(() => null)) as {
        id?: string;
        name?: string;
        error?: { message?: string };
      } | null;
      if (!res.ok || body?.error) {
        return {
          ok: false,
          detail: `Messenger rejected the Page token: ${body?.error?.message ?? res.status}`,
        };
      }
      return {
        ok: true,
        detail: `Connected to Facebook Page ${body?.name ?? body?.id ?? ''}.`.trim(),
      };
    }

    // TikTok / Viber: no plain-token identity endpoint we can call. Report
    // the documented limit honestly instead of a fake "connected" result.
    return {
      ok: false,
      limited: true,
      detail:
        channel.platform === 'tiktok'
          ? 'Token saved. TikTok sending needs an approved partner app + shop OAuth, so there is no live test yet — reply in TikTok Seller Center.'
          : 'Token saved. Viber sending needs a registered Bot/Public Account and subscribed customers, so there is no live test yet — reply in the Viber app.',
    };
  } catch {
    return { ok: false, detail: 'Could not reach the provider. Try again.' };
  }
}

// ---------------------------------------------------------------------------
// DELETE — disconnect: deactivate and wipe the stored token/secret
// ---------------------------------------------------------------------------

export async function DELETE(request: NextRequest) {
  const shopId = request.nextUrl.searchParams.get('shopId');
  const id = request.nextUrl.searchParams.get('id');
  if (!shopId || !id) return jsonError(400, 'shopId and id are required.');

  if (!isDbConfigured()) {
    return NextResponse.json({
      demo: true,
      ok: true,
      note: 'Demo mode: nothing was stored, so nothing was disconnected.',
    });
  }

  const member = await requireMember(shopId);
  if (member instanceof NextResponse) return member;

  let row: { id: string } | null;
  try {
    row = await queryOne<{ id: string }>(
      `UPDATE channel_connections
          SET is_active = false, status = 'disconnected',
              access_token = '', webhook_secret = NULL,
              token_hint = NULL, last_error = NULL
        WHERE id = $1 AND shop_id = $2
        RETURNING id`,
      [id, shopId],
    );
  } catch (err) {
    return jsonError(500, `Could not disconnect: ${err instanceof Error ? err.message : 'unknown error'}`);
  }
  if (!row) return jsonError(404, 'Channel connection not found.');

  return NextResponse.json({ demo: false, ok: true });
}
