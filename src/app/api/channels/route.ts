import { NextRequest, NextResponse } from 'next/server';

import { createAdminClient, createClient } from '@/lib/supabase/server';

/**
 * Channel connections API.
 *
 * GET    /api/channels?shopId=...            list (masked, never any token)
 * POST   /api/channels                       connect / reconnect a channel
 * PATCH  /api/channels                       { action: 'toggle' | 'test' }
 * DELETE /api/channels?shopId=...&id=...     disconnect (clears stored token)
 *
 * Auth: the signed-in user must be a shop member (checked with the normal
 * server client, so RLS applies). Token reads/writes then go through the
 * service-role client because access_token/webhook_secret are column-revoked
 * for authenticated users (migration 008).
 *
 * Entitlement: the base plan includes 1 active connection (TikTok OR Viber).
 * Messenger, Telegram, or any extra connection is +10,000 MMK/month, tracked
 * as shop_subscriptions.paid_connections. Connecting beyond the paid count
 * returns 402 so the UI can offer the upgrade.
 *
 * Demo mode: when no service-role client is configured, GET returns a
 * clearly-labelled demo list and writes are accepted without storing
 * anything (the submitted token is discarded, only its hint is echoed).
 * Demo responses never contain real shop data.
 */

type Platform = 'facebook' | 'tiktok' | 'telegram' | 'viber';

const PLATFORMS: Platform[] = ['facebook', 'tiktok', 'telegram', 'viber'];

/** Platforms that can be connected now but cannot send outbound yet. */
const LIMITED_PLATFORMS: Platform[] = ['tiktok', 'viber'];

const GRAPH_VERSION = 'v21.0';

type AdminClient = Awaited<ReturnType<typeof createAdminClient>>;

interface ChannelRow {
  id: string;
  shop_id: string;
  platform: Platform;
  account_name: string | null;
  page_id: string | null;
  avatar_url: string | null;
  is_active: boolean;
  status: string;
  last_message_at: string | null;
  last_error: string | null;
  token_hint: string | null;
  // Server-only fields, stripped before any response:
  access_token?: string | null;
  webhook_secret?: string | null;
}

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
    last_message_at: row.last_message_at,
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

async function getAdmin(): Promise<AdminClient | null> {
  try {
    const admin = await createAdminClient();
    return admin ?? null;
  } catch {
    return null; // no service-role key configured -> demo mode
  }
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
  let supabase: Awaited<ReturnType<typeof createClient>>;
  try {
    supabase = await createClient();
  } catch {
    return jsonError(500, 'Auth is not configured on the server.');
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return jsonError(401, 'Sign in first.');

  const { data, error } = await supabase
    .from('shop_members')
    .select('role')
    .eq('shop_id', shopId)
    .eq('user_id', user.id)
    .limit(1);

  if (error || !data || data.length === 0) {
    return jsonError(403, 'You are not a member of this shop.');
  }
  return (data[0] as { role: string }).role;
}

/** Paid connection allowance; base plan = 1. */
async function paidConnectionLimit(
  admin: NonNullable<AdminClient>,
  shopId: string,
): Promise<number> {
  const { data, error } = await admin
    .from('shop_subscriptions')
    .select('paid_connections')
    .eq('shop_id', shopId)
    .limit(1);

  if (error || !data || data.length === 0) return 1;
  const value = (data[0] as { paid_connections: number | null }).paid_connections;
  return typeof value === 'number' && value >= 1 ? value : 1;
}

async function activeConnectionIds(
  admin: NonNullable<AdminClient>,
  shopId: string,
): Promise<string[]> {
  const { data, error } = await admin
    .from('channel_connections')
    .select('id')
    .eq('shop_id', shopId)
    .eq('is_active', true);
  if (error || !data) return [];
  return (data as { id: string }[]).map((r) => r.id);
}

/**
 * 402 response when activating one more connection would exceed the plan,
 * or null when there is room. `excludeId` is the connection being
 * reconnected/reactivated, which does not consume a new slot.
 */
async function connectionLimitError(
  admin: NonNullable<AdminClient>,
  shopId: string,
  excludeId?: string,
): Promise<NextResponse | null> {
  const [limit, activeIds] = await Promise.all([
    paidConnectionLimit(admin, shopId),
    activeConnectionIds(admin, shopId),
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

  const admin = await getAdmin();
  if (!admin) {
    return NextResponse.json({ demo: true, channels: demoChannels() });
  }

  const member = await requireMember(shopId);
  if (member instanceof NextResponse) return member;

  const { data, error } = await admin
    .from('channel_connections')
    .select(
      'id, shop_id, platform, account_name, page_id, avatar_url, is_active, status, last_message_at, last_error, token_hint',
    )
    .eq('shop_id', shopId)
    .order('platform', { ascending: true });

  if (error) return jsonError(500, `Could not load channels: ${error.message}`);

  const limit = await paidConnectionLimit(admin, shopId);
  return NextResponse.json({
    demo: false,
    channels: ((data ?? []) as ChannelRow[]).map(maskChannel),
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

  const admin = await getAdmin();
  if (!admin) {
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
  const { data: existingRows, error: existingError } = await admin
    .from('channel_connections')
    .select('id, is_active')
    .eq('shop_id', shopId)
    .eq('platform', platform)
    .limit(1);
  if (existingError) {
    return jsonError(500, `Could not check existing channels: ${existingError.message}`);
  }
  const existing = (existingRows?.[0] ?? null) as
    | { id: string; is_active: boolean }
    | null;

  const limitError = await connectionLimitError(admin, shopId, existing?.id);
  if (limitError) return limitError;

  const fields = {
    account_name: accountName,
    page_id: pageId,
    access_token: accessToken,
    webhook_secret: webhookSecret,
    avatar_url: avatarUrl,
    is_active: true,
    status: LIMITED_PLATFORMS.includes(platform) ? 'limited' : 'active',
    token_hint: tokenHint(accessToken),
    last_error: null,
  };

  const query = existing
    ? admin.from('channel_connections').update(fields).eq('id', existing.id)
    : admin
        .from('channel_connections')
        .insert({ shop_id: shopId, platform, ...fields });

  const { data, error } = await query
    .select(
      'id, shop_id, platform, account_name, page_id, avatar_url, is_active, status, last_message_at, last_error, token_hint',
    )
    .limit(1);

  if (error || !data || data.length === 0) {
    return jsonError(
      500,
      `Could not save the connection: ${error?.message ?? 'no row returned'}`,
    );
  }

  return NextResponse.json(
    { demo: false, channel: maskChannel(data[0] as ChannelRow) },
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

  const admin = await getAdmin();
  if (!admin) {
    return NextResponse.json({
      demo: true,
      ok: true,
      note: 'Demo mode: nothing was changed or tested against a real account.',
    });
  }

  const member = await requireMember(shopId);
  if (member instanceof NextResponse) return member;

  const { data: rows, error } = await admin
    .from('channel_connections')
    .select(
      'id, shop_id, platform, account_name, page_id, avatar_url, is_active, status, last_message_at, last_error, token_hint, access_token',
    )
    .eq('id', id)
    .eq('shop_id', shopId)
    .limit(1);

  if (error) return jsonError(500, `Could not load the channel: ${error.message}`);
  const channel = (rows?.[0] ?? null) as ChannelRow | null;
  if (!channel) return jsonError(404, 'Channel connection not found.');

  if (action === 'toggle') {
    const nextActive =
      typeof body.isActive === 'boolean' ? body.isActive : !channel.is_active;

    if (nextActive && !channel.is_active) {
      const limitError = await connectionLimitError(admin, shopId, channel.id);
      if (limitError) return limitError;
    }

    const { data, error: updateError } = await admin
      .from('channel_connections')
      .update({
        is_active: nextActive,
        status: nextActive
          ? LIMITED_PLATFORMS.includes(channel.platform)
            ? 'limited'
            : 'active'
          : 'paused',
      })
      .eq('id', channel.id)
      .select(
        'id, shop_id, platform, account_name, page_id, avatar_url, is_active, status, last_message_at, last_error, token_hint',
      )
      .limit(1);

    if (updateError || !data || data.length === 0) {
      return jsonError(
        500,
        `Could not update the channel: ${updateError?.message ?? 'no row returned'}`,
      );
    }
    return NextResponse.json({
      demo: false,
      ok: true,
      channel: maskChannel(data[0] as ChannelRow),
    });
  }

  // action === 'test' — verify the stored token with the provider.
  const test = await testChannel(channel);

  await admin
    .from('channel_connections')
    .update({
      status: test.ok
        ? LIMITED_PLATFORMS.includes(channel.platform)
          ? 'limited'
          : 'active'
        : test.limited
          ? 'limited'
          : 'error',
      last_error: test.ok || test.limited ? null : test.detail.slice(0, 500),
    })
    .eq('id', channel.id);

  return NextResponse.json({
    demo: false,
    ok: test.ok,
    limited: test.limited ?? false,
    detail: test.detail,
    channel: maskChannel({
      ...channel,
      status: test.ok
        ? LIMITED_PLATFORMS.includes(channel.platform)
          ? 'limited'
          : 'active'
        : test.limited
          ? 'limited'
          : 'error',
      last_error: test.ok || test.limited ? null : test.detail,
    }),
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

  const admin = await getAdmin();
  if (!admin) {
    return NextResponse.json({
      demo: true,
      ok: true,
      note: 'Demo mode: nothing was stored, so nothing was disconnected.',
    });
  }

  const member = await requireMember(shopId);
  if (member instanceof NextResponse) return member;

  const { data, error } = await admin
    .from('channel_connections')
    .update({
      is_active: false,
      status: 'disconnected',
      // '' rather than null: works whether or not the column is NOT NULL.
      access_token: '',
      webhook_secret: '',
      token_hint: null,
      last_error: null,
    })
    .eq('id', id)
    .eq('shop_id', shopId)
    .select('id')
    .limit(1);

  if (error) return jsonError(500, `Could not disconnect: ${error.message}`);
  if (!data || data.length === 0) {
    return jsonError(404, 'Channel connection not found.');
  }

  return NextResponse.json({ demo: false, ok: true });
}
