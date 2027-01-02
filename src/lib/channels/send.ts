import 'server-only';

import { isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import { decryptSecret } from '@/lib/channels/secret-crypto';
import { entitlementReason, type SubscriptionLimits } from '@/lib/limits';

/**
 * Outbound channel sending (server-only).
 *
 * The channel access token is fetched server-side (shop_id-filtered) and
 * used only inside this module. It is never returned, logged, or put in an
 * error message. Callers get a plain { ok } result they can show to staff.
 * Callers must authorise first (requireShopMember in the API route / data
 * layer); this module is also reached from signature-verified webhooks via
 * the shop resolved from the channel connection, never a payload shop_id.
 *
 * Platform reality:
 * - facebook (Messenger): Graph API send works with a Page access token,
 *   inside Meta's 24-hour messaging window (or with an approved tag).
 * - telegram: Bot API sendMessage works with a BotFather token, but only to
 *   users who have started the bot (chat_id = customer_platform_id).
 * - tiktok: there is no plain-token send. TikTok Shop / Business messaging
 *   requires an approved partner app and shop authorisation (OAuth), which
 *   we do not have yet, so we return a documented-limit result instead of
 *   pretending. Inbound webhook handling can still record conversations.
 * - viber: sending requires a registered Viber Bot / Public Account with a
 *   bot token and the user must have subscribed to the bot first. Until the
 *   bot registration + subscribe flow is wired, we return a documented-limit
 *   result rather than calling the API with an unverified setup.
 */

export type ChannelPlatform = 'facebook' | 'tiktok' | 'telegram' | 'viber';

export type SendOutboundResult =
  | { ok: true; platform: ChannelPlatform; providerMessageId?: string }
  | {
      ok: false;
      platform: ChannelPlatform;
      /** Machine-readable reason for UI / retry logic. */
      reason:
        | 'no_active_channel'
        | 'missing_token'
        | 'demo_mode'
        | 'unsupported_platform'
        | 'provider_error'
        | 'network_error';
      /** Human-readable detail, safe to show to staff. Never contains a token. */
      detail: string;
    };

export interface SendOutboundInput {
  shopId: string;
  platform: ChannelPlatform;
  /** Platform-side customer id (PSID for Messenger, chat_id for Telegram). */
  customerId: string;
  text: string;
}

const GRAPH_VERSION = 'v21.0';

/**
 * TikTok/Viber send gates (topic 40). Both stay OFF (honest documented
 * limit) until Bo completes the partner/bot registration manually and
 * flips the env flag - see docs/SHEETS_AND_CHANNEL_OAUTH.md:
 * - Viber: VIBER_SEND_ENABLED=true + the shop's registered bot token
 *   stored as the channel token. Customers must have subscribed.
 * - TikTok: TIKTOK_SEND_ENABLED=true + TIKTOK_PARTNER_SEND_URL set to
 *   the send endpoint from the approved partner app's docs, + the
 *   shop OAuth access token stored as the channel token. We do not
 *   guess a TikTok endpoint; the partner contract supplies it.
 */
function documentedLimit(platform: ChannelPlatform): string | null {
  if (platform === 'viber') {
    return process.env.VIBER_SEND_ENABLED === 'true'
      ? null
      : 'Viber outbound messaging needs a registered Viber Bot/Public Account and the customer must subscribe to the bot first. Sending is not enabled on this deployment yet; reply in the Viber app for now.';
  }
  if (platform === 'tiktok') {
    return process.env.TIKTOK_SEND_ENABLED === 'true' &&
      process.env.TIKTOK_PARTNER_SEND_URL?.trim()
      ? null
      : 'TikTok outbound messaging needs an approved TikTok partner app and shop OAuth authorisation; a pasted token cannot send. Reply in TikTok Seller Center for now.';
  }
  return null;
}

interface ChannelRow {
  id: string;
  access_token: string | null;
  page_id: string | null;
}

async function markChannel(
  shopId: string,
  channelId: string,
  patch: { last_message_at?: string; last_error?: string | null; status?: string },
  platform?: string,
): Promise<void> {
  // Best-effort bookkeeping: a failed status update must not fail the send.
  try {
    await query(
      `UPDATE channel_connections
          SET last_message_at = COALESCE($3::timestamptz, last_message_at),
              last_error = $4,
              status = COALESCE($5, status)
        WHERE id = $1 AND shop_id = $2`,
      [channelId, shopId, patch.last_message_at ?? null,
       patch.last_error ?? null, patch.status ?? null],
    );
    // Channel error history for admin support (30). Detail strings are
    // already token-free (see SendResult.detail contract above).
    if (patch.last_error && platform) {
      await query(
        `INSERT INTO channel_error_events (shop_id, channel_id, platform, error)
         VALUES ($1, $2, $3, $4)`,
        [shopId, channelId, platform, patch.last_error.slice(0, 500)],
      ).catch(() => undefined);
    }
  } catch { /* ignore */ }
}

async function sendMessenger(
  token: string,
  customerId: string,
  text: string,
): Promise<{ providerMessageId?: string }> {
  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/me/messages`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        recipient: { id: customerId },
        messaging_type: 'RESPONSE',
        message: { text },
      }),
    },
  );

  const body = (await res.json().catch(() => null)) as
    | { message_id?: string; error?: { message?: string; code?: number } }
    | null;

  if (!res.ok || body?.error) {
    // Graph error messages do not contain the token; still, only pass the
    // message + code through, never the request URL.
    throw new Error(
      `Messenger send failed (${res.status})${body?.error?.code ? ` code ${body.error.code}` : ''}: ${body?.error?.message ?? 'unknown error'}`,
    );
  }
  return { providerMessageId: body?.message_id };
}

async function sendTelegram(
  token: string,
  customerId: string,
  text: string,
): Promise<{ providerMessageId?: string }> {
  const res = await fetch(
    `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: customerId, text }),
    },
  );

  const body = (await res.json().catch(() => null)) as
    | {
        ok?: boolean;
        result?: { message_id?: number };
        description?: string;
        error_code?: number;
      }
    | null;

  if (!res.ok || !body?.ok) {
    throw new Error(
      `Telegram send failed (${body?.error_code ?? res.status}): ${body?.description ?? 'unknown error'}`,
    );
  }
  return {
    providerMessageId:
      body.result?.message_id != null ? String(body.result.message_id) : undefined,
  };
}

async function sendViber(
  token: string,
  customerId: string,
  text: string,
): Promise<{ providerMessageId?: string }> {
  // Viber Bot API: receiver must be a subscribed user id.
  const res = await fetch('https://chatapi.viber.com/pa/send_message', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Viber-Auth-Token': token,
    },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ receiver: customerId, type: 'text', text }),
  });
  const body = (await res.json().catch(() => null)) as
    | { status?: number; status_message?: string; message_token?: number }
    | null;
  if (!res.ok || (body?.status !== undefined && body.status !== 0)) {
    throw new Error(
      `Viber send failed (${res.status}): ${body?.status_message ?? 'unknown error'}`);
  }
  return {
    providerMessageId:
      body?.message_token != null ? String(body.message_token) : undefined,
  };
}

async function sendTikTokPartner(
  token: string,
  customerId: string,
  text: string,
): Promise<{ providerMessageId?: string }> {
  // Partner-gated: endpoint + payload contract come from the approved
  // TikTok partner app. TIKTOK_PARTNER_SEND_URL must be that endpoint;
  // the shop OAuth token is sent as a bearer token. Adjust the payload
  // keys to the partner contract when it is issued - do not enable the
  // flag before then.
  const url = process.env.TIKTOK_PARTNER_SEND_URL!.trim();
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ recipient_id: customerId, message: { text } }),
  });
  const body = (await res.json().catch(() => null)) as
    | { message_id?: string; error?: { message?: string } }
    | null;
  if (!res.ok || body?.error) {
    throw new Error(
      `TikTok partner send failed (${res.status}): ${body?.error?.message ?? 'unknown error'}`);
  }
  return { providerMessageId: body?.message_id };
}

/**
 * Send a text message to a customer on the shop's active channel.
 * Never throws for expected failures; check `result.ok`.
 */
export async function sendOutbound(
  input: SendOutboundInput,
): Promise<SendOutboundResult> {
  const { shopId, platform, customerId, text } = input;

  const limit = documentedLimit(platform);
  if (limit) {
    return { ok: false, platform, reason: 'unsupported_platform', detail: limit };
  }

  if (!isDbConfigured()) {
    return {
      ok: false,
      platform,
      reason: 'demo_mode',
      detail: 'Demo mode: no database configured, message not sent.',
    };
  }

  let channel: ChannelRow | null;
  try {
    channel = await queryOne<ChannelRow>(
      `SELECT id, access_token, page_id
         FROM channel_connections
        WHERE shop_id = $1 AND platform = $2 AND is_active = true
        ORDER BY updated_at DESC
        LIMIT 1`,
      [shopId, platform],
    );
  } catch (err) {
    return {
      ok: false,
      platform,
      reason: 'provider_error',
      detail: `Could not load the ${platform} connection: ${err instanceof Error ? err.message : 'unknown error'}`,
    };
  }

  if (!channel) {
    return {
      ok: false,
      platform,
      reason: 'no_active_channel',
      detail: `No active ${platform} connection for this shop. Connect it in Settings → Channels.`,
    };
  }
  if (!channel.access_token) {
    return {
      ok: false,
      platform,
      reason: 'missing_token',
      detail: `The ${platform} connection has no token stored. Reconnect it in Settings → Channels.`,
    };
  }
  // Expired trial/subscription cannot send on connected channels either.
  const subscription = await queryOne<SubscriptionLimits>(
    `SELECT status, cycle, base_included_channel, trial_ends_at,
            current_period_end, paid_connections, paid_seats,
            extras_expire_at, ai_paused, grace_ends_at
       FROM shop_subscriptions WHERE shop_id = $1`, [shopId]).catch(() => null);
  const reason = entitlementReason(subscription);
  if (reason) {
    return { ok: false, platform, reason: 'provider_error', detail: reason };
  }
  let plainToken: string;
  try {
    plainToken = decryptSecret(channel.access_token) ?? '';
  } catch (err) {
    return { ok: false, platform, reason: 'missing_token',
      detail: err instanceof Error ? err.message : 'Stored token cannot be read. Reconnect it.' };
  }
  if (!plainToken) {
    return { ok: false, platform, reason: 'missing_token',
      detail: `The ${platform} connection has no token stored. Reconnect it in Settings → Channels.` };
  }

  try {
    const sent =
      platform === 'facebook'
        ? await sendMessenger(plainToken, customerId, text)
        : platform === 'telegram'
          ? await sendTelegram(plainToken, customerId, text)
          : platform === 'viber'
            ? await sendViber(plainToken, customerId, text)
            : await sendTikTokPartner(plainToken, customerId, text);

    await markChannel(shopId, channel.id, {
      last_message_at: new Date().toISOString(),
      last_error: null,
      status: 'active',
    });

    return { ok: true, platform, providerMessageId: sent.providerMessageId };
  } catch (err) {
    const detail =
      err instanceof Error ? err.message : 'Unknown error while sending.';
    const isNetwork = err instanceof TypeError; // fetch() network failure

    await markChannel(shopId, channel.id, {
      last_error: detail.slice(0, 500),
      status: 'error',
    }, platform);

    return {
      ok: false,
      platform,
      reason: isNetwork ? 'network_error' : 'provider_error',
      detail,
    };
  }
}
