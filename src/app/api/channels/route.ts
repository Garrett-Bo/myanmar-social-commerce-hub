import { NextRequest, NextResponse } from 'next/server';

import { AuthError, requireShopMember, requireShopOwner } from '@/lib/auth/require';
import { demoModeAllowed, isDbConfigured, query, queryOne, withTransaction } from '@/lib/db/postgres';
import { decryptSecret, encryptSecret } from '@/lib/channels/secret-crypto';
import {
  canAddConnection, effectiveConnections, entitlementReason,
  type SubscriptionLimits,
} from '@/lib/limits';
import { checkRateLimits } from '@/lib/auth/rate-limit';
import { readJsonOrNull } from '@/lib/http/request';

/**
 * Channel connections API.
 *
 * GET    /api/channels?shopId=...            list (masked, member)
 * POST   /api/channels                       connect/reconnect (OWNER only)
 * PATCH  /api/channels                       { action: 'toggle'|'test' } (OWNER)
 * DELETE /api/channels?shopId=...&id=...     disconnect (OWNER)
 *
 * Ownership: a (platform, page_id) can belong to only ONE shop (global
 * partial unique index + pre-check). Where the provider allows it the
 * token is verified against the claimed page/account before saving:
 * Facebook Page token -> Graph /me id must match pageId; Telegram bot
 * token -> getMe id/username; Viber bot token -> get_account_info id.
 * TikTok has no plain-token identity endpoint, so pageId is required,
 * globally unique, and reported as unverified (partner OAuth later).
 *
 * Entitlement: base plan includes ONE connection and it must be TikTok
 * OR Viber (the first such connection sets base_included_channel).
 * Messenger/Telegram/any extra is +10,000 MMK/month via paid
 * connections. Checks run in a transaction under a per-shop lock and
 * fail closed; expired trial/subscription cannot connect.
 *
 * Secrets are encrypted at rest (AES-256-GCM, lib/channels/secret-crypto)
 * and never returned; Facebook tokens travel in the Authorization
 * header, never the URL. Demo mode is non-production only.
 */

type Platform = 'facebook' | 'tiktok' | 'telegram' | 'viber';
const PLATFORMS: Platform[] = ['facebook', 'tiktok', 'telegram', 'viber'];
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
  access_token?: string | null;
  webhook_secret?: string | null;
}

const MASKED_COLUMNS =
  'id, shop_id, platform, account_name, page_id, avatar_url, is_active, status, last_message_at, last_error, token_hint';
const SUB_COLUMNS =
  'status, cycle, base_included_channel, trial_ends_at, current_period_end, ' +
  'paid_connections, paid_seats, extras_expire_at, ai_paused, grace_ends_at';

function maskChannel(row: ChannelRow) {
  return {
    id: row.id, shop_id: row.shop_id, platform: row.platform,
    account_name: row.account_name, page_id: row.page_id,
    avatar_url: row.avatar_url, is_active: row.is_active,
    status: row.status,
    last_message_at: row.last_message_at instanceof Date
      ? row.last_message_at.toISOString() : row.last_message_at,
    last_error: row.last_error, token_hint: row.token_hint,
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
    id: `demo-${platform}`, shop_id: 'demo', platform,
    account_name: null, page_id: null, avatar_url: null,
    is_active: false, status: 'disconnected', last_message_at: null,
    last_error: null, token_hint: null, demo: true,
  }));
}

async function requireMember(shopId: string): Promise<string | NextResponse> {
  try {
    const { role } = await requireShopMember(shopId);
    return role;
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.status, err.message);
    return jsonError(500, 'Auth is not configured on the server.');
  }
}

async function requireOwner(shopId: string): Promise<string | NextResponse> {
  try {
    const { role } = await requireShopOwner(shopId);
    return role;
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.status, err.message);
    return jsonError(500, 'Auth is not configured on the server.');
  }
}

function isPlatform(value: unknown): value is Platform {
  return typeof value === 'string' && (PLATFORMS as string[]).includes(value);
}

function cleanString(value: unknown, max = 200): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

interface VerifiedIdentity {
  pageId: string;
  accountName: string | null;
  verified: boolean;
  detail: string;
}

/**
 * Verify the token belongs to the claimed page/account where the
 * provider API allows it. Throws Error with a user-safe message.
 */
async function verifyChannelOwnership(
  platform: Platform, accessToken: string, claimedPageId: string | null,
  claimedName: string | null,
): Promise<VerifiedIdentity> {
  const timeout = AbortSignal.timeout(10_000);
  if (platform === 'facebook') {
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/me?fields=id,name`,
      { headers: { Authorization: `Bearer ${accessToken}` }, signal: timeout },
    ).catch(() => null);
    const body = res ? await res.json().catch(() => null) as
      { id?: string; name?: string; error?: { message?: string } } | null : null;
    if (!res?.ok || !body?.id) {
      throw new Error(
        `Messenger rejected this token${body?.error?.message ? `: ${body.error.message}` : ''}. ` +
        'Use a Facebook Page access token for your Page.');
    }
    if (claimedPageId && claimedPageId !== body.id) {
      throw new Error(
        'This token belongs to a different Facebook Page than the Page ID entered. ' +
        'Check the Page ID, or use the token for that Page.');
    }
    return { pageId: body.id, accountName: body.name ?? claimedName,
      verified: true, detail: 'Page ownership verified with Facebook.' };
  }
  if (platform === 'telegram') {
    const res = await fetch(
      `https://api.telegram.org/bot${encodeURIComponent(accessToken)}/getMe`,
      { signal: timeout },
    ).catch(() => null);
    const body = res ? await res.json().catch(() => null) as
      { ok?: boolean; result?: { id?: number; username?: string; first_name?: string };
        description?: string } | null : null;
    if (!res?.ok || !body?.ok || !body.result?.id) {
      throw new Error(
        `Telegram rejected this bot token${body?.description ? `: ${body.description}` : ''}.`);
    }
    const botId = String(body.result.id);
    const username = body.result.username ? `@${body.result.username}` : null;
    if (claimedPageId && claimedPageId !== botId
        && claimedPageId !== username && claimedPageId !== body.result.username) {
      throw new Error('This token belongs to a different Telegram bot than the ID entered.');
    }
    return { pageId: botId,
      accountName: username ?? body.result.first_name ?? claimedName,
      verified: true, detail: 'Bot ownership verified with Telegram.' };
  }
  if (platform === 'viber') {
    const res = await fetch('https://chatapi.viber.com/pa/get_account_info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json',
        'X-Viber-Auth-Token': accessToken },
      body: '{}', signal: timeout,
    }).catch(() => null);
    const body = res ? await res.json().catch(() => null) as
      { status?: number; status_message?: string; id?: string; name?: string } | null : null;
    if (!res?.ok || !body || (body.status !== undefined && body.status !== 0)) {
      throw new Error(
        `Viber rejected this bot token${body?.status_message ? `: ${body.status_message}` : ''}.`);
    }
    const pageId = body.id ? String(body.id) : claimedPageId;
    if (!pageId) {
      throw new Error('Enter your Viber Public Account / bot ID so this connection can be routed.');
    }
    if (claimedPageId && body.id && claimedPageId !== String(body.id)) {
      throw new Error('This token belongs to a different Viber account than the ID entered.');
    }
    return { pageId, accountName: body.name ?? claimedName,
      verified: Boolean(body.id),
      detail: body.id ? 'Account ownership verified with Viber.'
        : 'Viber token accepted; account ID taken from your entry.' };
  }
  // TikTok: no plain-token identity endpoint without partner OAuth.
  if (!claimedPageId) {
    throw new Error(
      'Enter your TikTok shop/channel ID. It must be unique to your shop; ' +
      'ownership verification needs TikTok partner OAuth (not available yet).');
  }
  return { pageId: claimedPageId, accountName: claimedName, verified: false,
    detail: 'TikTok ID saved unverified (no plain-token identity check exists yet).' };
}

export async function GET(request: NextRequest) {
  const shopId = request.nextUrl.searchParams.get('shopId');
  if (!shopId) return jsonError(400, 'shopId is required.');
  if (!isDbConfigured()) {
    if (!demoModeAllowed()) return jsonError(503, 'Server is not configured (DATABASE_URL missing).');
    return NextResponse.json({ demo: true, channels: demoChannels() });
  }
  const member = await requireMember(shopId);
  if (member instanceof NextResponse) return member;
  try {
    const rows = await query<ChannelRow>(
      `SELECT ${MASKED_COLUMNS} FROM channel_connections
        WHERE shop_id = $1 ORDER BY platform ASC`, [shopId]);
    const sub = await queryOne<SubscriptionLimits>(
      `SELECT ${SUB_COLUMNS} FROM shop_subscriptions WHERE shop_id = $1`, [shopId]);
    return NextResponse.json({
      demo: false, channels: rows.map(maskChannel),
      paidConnections: effectiveConnections(sub),
      baseIncludedChannel: sub?.base_included_channel ?? 'tiktok',
      entitlement: entitlementReason(sub),
    });
  } catch {
    return jsonError(500, 'Could not load channels.');
  }
}

export async function POST(request: NextRequest) {
  const body = await readJsonOrNull(request, 32 * 1024);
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
  const claimedPageId = cleanString(body.pageId, 120);
  const webhookSecret = cleanString(body.webhookSecret, 512);
  const avatarUrl = cleanString(body.avatarUrl, 1024);

  if (!isDbConfigured()) {
    if (!demoModeAllowed()) return jsonError(503, 'Server is not configured (DATABASE_URL missing).');
    return NextResponse.json({
      demo: true,
      channel: {
        id: `demo-${platform}`, shop_id: shopId, platform,
        account_name: accountName, page_id: claimedPageId,
        avatar_url: avatarUrl, is_active: true,
        status: LIMITED_PLATFORMS.includes(platform) ? 'limited' : 'active',
        last_message_at: null, last_error: null,
        token_hint: tokenHint(accessToken), demo: true,
      },
      note: 'Demo mode: connection accepted for preview only, token was not stored.',
    }, { status: 201 });
  }

  const owner = await requireOwner(shopId);
  if (owner instanceof NextResponse) return owner;
  const rate = checkRateLimits([
    { key: `channel-connect:shop:${shopId}`, limit: 20, windowMs: 60 * 60 * 1000 },
  ]);
  if (!rate.ok) {
    return jsonError(429, 'Too many connection attempts. Try again later.',
      { retryAfterSec: rate.retryAfterSec });
  }

  let identity: VerifiedIdentity;
  try {
    identity = await verifyChannelOwnership(
      platform, accessToken, claimedPageId, accountName);
  } catch (err) {
    return jsonError(422, err instanceof Error ? err.message : 'Ownership verification failed.');
  }

  try {
    const result = await withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',
        [`channels:${shopId}`]);
      const subRes = await client.query<SubscriptionLimits>(
        `SELECT ${SUB_COLUMNS} FROM shop_subscriptions WHERE shop_id = $1 FOR UPDATE`,
        [shopId]);
      const subscription = subRes.rows[0] ?? null;
      const reason = entitlementReason(subscription);
      if (reason) return { error: jsonError(402, reason, { code: 'no_entitlement' }) };

      // Global ownership: another shop already holds this page/account.
      const other = await client.query<{ id: string }>(
        `SELECT id FROM channel_connections
          WHERE platform = $1 AND page_id = $2 AND shop_id <> $3
            AND status <> 'disconnected' LIMIT 1`,
        [platform, identity.pageId, shopId]);
      if (other.rows[0]) {
        return { error: jsonError(409,
          'This page/account is already connected to another shop. ' +
          'Disconnect it there first, or contact support if this is your page.',
          { code: 'channel_owned_elsewhere' }) };
      }

      const existingRes = await client.query<{ id: string; is_active: boolean }>(
        `SELECT id, is_active FROM channel_connections
          WHERE shop_id = $1 AND platform = $2 ORDER BY updated_at DESC LIMIT 1`,
        [shopId, platform]);
      const existing = existingRes.rows[0] ?? null;
      const activeRes = await client.query<{ id: string; platform: Platform }>(
        `SELECT id, platform FROM channel_connections
          WHERE shop_id = $1 AND is_active = true`, [shopId]);
      const otherActive = activeRes.rows.filter((r) => r.id !== existing?.id);

      // Base-channel rule: the included connection is TikTok OR Viber.
      // Messenger/Telegram always need a paid extra connection.
      const limit = effectiveConnections(subscription);
      const isBasePlatform = platform === 'tiktok' || platform === 'viber';
      if (!isBasePlatform && limit < 2) {
        return { error: jsonError(402,
          'Your base plan includes one TikTok or Viber connection. ' +
          'Messenger/Telegram is an extra connection (+10,000 MMK/month) — ' +
          'pay for an extra connection on the Billing page first.',
          { code: 'extra_connection_required', limit }) };
      }
      if (isBasePlatform && otherActive.length === 0) {
        // First included connection chooses the base channel.
        await client.query(
          `UPDATE shop_subscriptions SET base_included_channel = $2
            WHERE shop_id = $1`, [shopId, platform]);
      } else if (isBasePlatform && limit < 2
          && !otherActive.some((r) => r.platform === platform)) {
        // A second base-type channel is still an extra connection; the
        // count check below also catches this, kept explicit for clarity.
      }
      const check = canAddConnection(subscription, otherActive.length);
      if (!check.allowed) {
        return { error: jsonError(402,
          check.reason ?? 'Connection limit reached.',
          { code: 'connection_limit', limit: check.limit, active: otherActive.length }) };
      }

      const fields = [
        identity.accountName ?? platform,
        identity.pageId,
        encryptSecret(accessToken),
        encryptSecret(webhookSecret),
        avatarUrl,
        LIMITED_PLATFORMS.includes(platform) ? 'limited' : 'active',
        tokenHint(accessToken),
      ];
      const row = existing
        ? (await client.query<ChannelRow>(
            `UPDATE channel_connections
                SET account_name = $3, page_id = $4, access_token = $5,
                    webhook_secret = $6, avatar_url = $7, is_active = true,
                    status = $8, token_hint = $9, last_error = NULL
              WHERE id = $1 AND shop_id = $2
              RETURNING ${MASKED_COLUMNS}`,
            [existing.id, shopId, ...fields])).rows[0]
        : (await client.query<ChannelRow>(
            `INSERT INTO channel_connections
               (shop_id, platform, account_name, page_id, access_token,
                webhook_secret, avatar_url, is_active, status, token_hint, last_error)
             VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, $9, NULL)
             RETURNING ${MASKED_COLUMNS}`,
            [shopId, platform, ...fields])).rows[0];
      return { row, existed: Boolean(existing) };
    });
    if ('error' in result && result.error) return result.error;
    if (!result.row) return jsonError(500, 'Could not save the connection.');
    return NextResponse.json(
      { demo: false, channel: maskChannel(result.row),
        ownershipVerified: identity.verified, note: identity.detail },
      { status: result.existed ? 200 : 201 });
  } catch (err) {
    if ((err as { code?: string })?.code === '23505') {
      return jsonError(409,
        'This page/account is already connected to another shop. ' +
        'Disconnect it there first, or contact support if this is your page.',
        { code: 'channel_owned_elsewhere' });
    }
    console.error('[api/channels] connect failed', err);
    return jsonError(500, 'Could not save the connection. Please try again.');
  }
}

export async function PATCH(request: NextRequest) {
  const body = await readJsonOrNull(request, 16 * 1024);
  if (!body) return jsonError(400, 'Invalid JSON body.');
  const shopId = cleanString(body.shopId, 100);
  const id = cleanString(body.id, 100);
  const action = body.action;
  if (!shopId || !id) return jsonError(400, 'shopId and id are required.');
  if (action !== 'toggle' && action !== 'test') {
    return jsonError(400, "action must be 'toggle' or 'test'.");
  }
  if (!isDbConfigured()) {
    if (!demoModeAllowed()) return jsonError(503, 'Server is not configured (DATABASE_URL missing).');
    return NextResponse.json({ demo: true, ok: true,
      note: 'Demo mode: nothing was changed or tested against a real account.' });
  }
  const owner = await requireOwner(shopId);
  if (owner instanceof NextResponse) return owner;

  const channel = await queryOne<ChannelRow>(
    `SELECT ${MASKED_COLUMNS}, access_token FROM channel_connections
      WHERE id = $1 AND shop_id = $2`, [id, shopId]).catch(() => null);
  if (!channel) return jsonError(404, 'Channel connection not found.');

  if (action === 'toggle') {
    const nextActive = typeof body.isActive === 'boolean'
      ? body.isActive : !channel.is_active;
    if (nextActive && !channel.is_active) {
      // Reactivation re-checks entitlement + base rule transactionally.
      const gate = await withTransaction(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',
          [`channels:${shopId}`]);
        const subRes = await client.query<SubscriptionLimits>(
          `SELECT ${SUB_COLUMNS} FROM shop_subscriptions WHERE shop_id = $1 FOR UPDATE`,
          [shopId]);
        const subscription = subRes.rows[0] ?? null;
        const reason = entitlementReason(subscription);
        if (reason) return jsonError(402, reason, { code: 'no_entitlement' });
        const limit = effectiveConnections(subscription);
        if (channel.platform !== 'tiktok' && channel.platform !== 'viber' && limit < 2) {
          return jsonError(402,
            'Messenger/Telegram needs a paid extra connection (+10,000 MMK/month).',
            { code: 'extra_connection_required', limit });
        }
        const activeRes = await client.query<{ count: number }>(
          `SELECT COUNT(*)::int AS count FROM channel_connections
            WHERE shop_id = $1 AND is_active = true AND id <> $2`, [shopId, id]);
        const check = canAddConnection(subscription, activeRes.rows[0]?.count ?? 0);
        if (!check.allowed) {
          return jsonError(402, check.reason ?? 'Connection limit reached.',
            { code: 'connection_limit', limit: check.limit });
        }
        // Another shop may have claimed this page while it was paused.
        const other = await client.query<{ id: string }>(
          `SELECT id FROM channel_connections
            WHERE platform = $1 AND page_id = $2 AND shop_id <> $3
              AND status <> 'disconnected' LIMIT 1`,
          [channel.platform, channel.page_id, shopId]);
        if (other.rows[0]) {
          return jsonError(409,
            'This page/account is now connected to another shop.',
            { code: 'channel_owned_elsewhere' });
        }
        return null;
      }).catch(() => jsonError(500, 'Could not verify the plan limit. Please try again.'));
      if (gate) return gate;
    }
    const row = await queryOne<ChannelRow>(
      `UPDATE channel_connections SET is_active = $3, status = $4
        WHERE id = $1 AND shop_id = $2 RETURNING ${MASKED_COLUMNS}`,
      [channel.id, shopId, nextActive,
       nextActive
         ? LIMITED_PLATFORMS.includes(channel.platform) ? 'limited' : 'active'
         : 'paused']).catch(() => null);
    if (!row) return jsonError(500, 'Could not update the channel.');
    return NextResponse.json({ demo: false, ok: true, channel: maskChannel(row) });
  }

  const test = await testChannel(channel);
  const status = test.ok
    ? LIMITED_PLATFORMS.includes(channel.platform) ? 'limited' : 'active'
    : test.limited ? 'limited' : 'error';
  const lastError = test.ok || test.limited ? null : test.detail.slice(0, 500);
  await query(
    `UPDATE channel_connections SET status = $3, last_error = $4
      WHERE id = $1 AND shop_id = $2`,
    [channel.id, shopId, status, lastError]).catch(() => undefined);
  return NextResponse.json({
    demo: false, ok: test.ok, limited: test.limited ?? false,
    detail: test.detail,
    channel: maskChannel({ ...channel, status, last_error: lastError }),
  });
}

async function testChannel(
  channel: ChannelRow,
): Promise<{ ok: boolean; limited?: boolean; detail: string }> {
  let token: string | null;
  try {
    token = decryptSecret(channel.access_token);
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : 'Stored token cannot be read.' };
  }
  if (!token) return { ok: false, detail: 'No token stored. Reconnect this channel.' };
  try {
    const identity = await verifyChannelOwnership(
      channel.platform, token, channel.page_id, channel.account_name);
    if (channel.platform === 'tiktok' || channel.platform === 'viber') {
      return { ok: false, limited: true, detail:
        channel.platform === 'tiktok'
          ? 'Token saved (unverified). TikTok sending needs an approved partner app + shop OAuth — reply in TikTok Seller Center.'
          : `${identity.detail} Viber sending needs subscribed customers — reply in the Viber app for now.` };
    }
    return { ok: true, detail: identity.detail };
  } catch (err) {
    return { ok: false,
      detail: err instanceof Error ? err.message : 'Could not reach the provider. Try again.' };
  }
}

export async function DELETE(request: NextRequest) {
  const shopId = request.nextUrl.searchParams.get('shopId');
  const id = request.nextUrl.searchParams.get('id');
  if (!shopId || !id) return jsonError(400, 'shopId and id are required.');
  if (!isDbConfigured()) {
    if (!demoModeAllowed()) return jsonError(503, 'Server is not configured (DATABASE_URL missing).');
    return NextResponse.json({ demo: true, ok: true,
      note: 'Demo mode: nothing was stored, so nothing was disconnected.' });
  }
  const owner = await requireOwner(shopId);
  if (owner instanceof NextResponse) return owner;
  const row = await queryOne<{ id: string }>(
    `UPDATE channel_connections
        SET is_active = false, status = 'disconnected',
            access_token = '', webhook_secret = NULL,
            token_hint = NULL, last_error = NULL
      WHERE id = $1 AND shop_id = $2 RETURNING id`,
    [id, shopId]).catch(() => null);
  if (!row) return jsonError(404, 'Channel connection not found.');
  return NextResponse.json({ demo: false, ok: true });
}
