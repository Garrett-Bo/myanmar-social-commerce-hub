import 'server-only';

import { normalizeBurmese } from '@/lib/burmese-converter';
import { processCustomerMessage } from '@/lib/gemini-agent';
import { demoDb as db } from '@/lib/demo/demo-db';
import { demoModeAllowed, isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import { decryptSecret } from '@/lib/channels/secret-crypto';
import { rowToProduct, type ProductRow } from '@/lib/data/products';
import { createChatOrder } from '@/lib/data/orders';
import type { PlatformType, Shop } from '@/types';
import { logReplyUsage } from '@/lib/ai/usage';
import { aiBlockHoldingReply, releaseAiReservation, reserveAiReply } from '@/lib/ai/allowance';
import { tryRuleReply } from '@/lib/ai/rule-reply';
import { sendPushToShop } from '@/lib/push';

/**
 * Inbound webhook processing (server-only).
 * No user session here: the route verifies the provider signature first,
 * then the shop is resolved from the channel connection matching
 * (platform, page_id). A shop_id from the webhook payload is never trusted.
 * Every query after that filters by the resolved shop_id.
 * Demo mode (no DATABASE_URL): existing mock behaviour, labelled demo.
 */
export const isRealMode = isDbConfigured();

export interface InboundMessage {
  platform: PlatformType;
  pageId: string; // channel identifier: FB page id / TikTok shop-channel id
  senderId: string;
  platformMessageId?: string;
  text: string;
  customerName?: string;
}

type ChannelShopRow = {
  channel_id: string;
  // Server-only: used by the calling route to dispatch the reply, never
  // put in an HTTP response.
  access_token: string;
  shop_id: string;
  shop_name: string;
  owner_email: string;
  kpay_number: string | null;
  kpay_name: string | null;
  wave_number: string | null;
  wave_name: string | null;
  opening_hours_text: string | null;
};

type ConversationRow = {
  id: string;
  ai_status: string;
  ai_paused: boolean;
  unread_count: number;
};

/** Returns reply text, or null when no shop / duplicate / nothing to send. */
export async function handleInboundMessage(msg: InboundMessage): Promise<{ reply: string; accessToken?: string; shopName: string } | null> {
  const normalized = normalizeBurmese(msg.text);
  if (!isDbConfigured() && !demoModeAllowed()) {
    console.error('[webhook] production without DATABASE_URL: failing closed');
    return null;
  }
  if (!isDbConfigured()) {
    // Demo fallback: existing mock behaviour, unchanged.
    const match = msg.pageId ? await db.findShopByChannel(msg.platform, msg.pageId) : null;
    if (!match?.shop) { console.warn(`[${msg.platform} Webhook demo] No shop for ${msg.pageId}`); return null; }
    const products = await db.getProducts(match.shop.id);
    const ai = await processCustomerMessage(normalized, {
      shop: match.shop, products,
      customerName: msg.customerName || `Customer (${msg.senderId.slice(-4)})`,
      conversationHistory: [{ role: 'user', content: normalized }],
      platform: msg.platform,
      senderPlatformId: msg.senderId,
      // Demo only: labelled mock store, never presented as a real order.
      orderPersistence: 'demo',
    });
    return { reply: ai.replyTextMm, accessToken: match.channel?.accessToken, shopName: match.shop.name };
  }

  // Unambiguous routing: the global unique index should make >1 row
  // impossible; if legacy duplicates exist, fail closed instead of
  // guessing which shop owns the page.
  const channelRows = await query<ChannelShopRow>(
    `SELECT c.id AS channel_id, c.access_token,
            s.id AS shop_id, s.name AS shop_name, s.owner_email,
            s.kpay_number, s.kpay_name, s.wave_number, s.wave_name,
            s.opening_hours_text
       FROM channel_connections c
       JOIN shops s ON s.id = c.shop_id
      WHERE c.platform = $1 AND c.page_id = $2 AND c.is_active = true
        AND c.status <> 'disconnected'
      LIMIT 2`,
    [msg.platform, msg.pageId],
  );
  if (channelRows.length !== 1) {
    console.warn(`[${msg.platform} Webhook] ${channelRows.length} shops for page ${msg.pageId}; dropping`);
    return null;
  }
  const channel = { ...channelRows[0],
    access_token: decryptSecret(channelRows[0].access_token) ?? '' };
  const shop: Shop = { id: channel.shop_id, name: channel.shop_name, ownerEmail: channel.owner_email,
    kpayNumber: channel.kpay_number ?? undefined, kpayName: channel.kpay_name ?? undefined,
    waveNumber: channel.wave_number ?? undefined, waveName: channel.wave_name ?? undefined,
    openingHoursText: channel.opening_hours_text ?? undefined };

  // Upsert conversation, insert inbound message (idempotent on platform_message_id).
  const conv = await queryOne<ConversationRow>(
    `INSERT INTO conversations
       (shop_id, platform, customer_platform_id, customer_name, last_message, last_message_at)
     VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (shop_id, platform, customer_platform_id) DO UPDATE SET
       customer_name = COALESCE(EXCLUDED.customer_name, conversations.customer_name),
       last_message = EXCLUDED.last_message,
       last_message_at = now()
     RETURNING id, ai_status, ai_paused, unread_count`,
    [shop.id, msg.platform, msg.senderId, msg.customerName ?? null, normalized],
  );
  if (!conv) throw new Error('conversation upsert: no row returned');

  try {
    await query(
      `INSERT INTO messages
         (shop_id, conversation_id, platform, platform_message_id, sender_type, raw_content, normalized_content)
       VALUES ($1, $2, $3, $4, 'customer', $5, $6)`,
      [shop.id, conv.id, msg.platform, msg.platformMessageId ?? null, msg.text, normalized],
    );
  } catch (err) {
    if ((err as { code?: string })?.code === '23505') {
      console.log('[Webhook] Duplicate message ignored', msg.platformMessageId);
      return null;
    }
    throw err;
  }

  const bumpUnread = () => query(
    `UPDATE conversations SET unread_count = unread_count + 1
      WHERE id = $1 AND shop_id = $2`,
    [conv.id, shop.id],
  );

  // Push wake-up (27): empty payload, no customer content leaves via the
  // push service. No-op when VAPID is not configured.
  void sendPushToShop(shop.id).catch(() => undefined);

  // Human takeover: inbound is stored above; AI stays silent until resumed.
  if (conv.ai_paused || conv.ai_status !== 'auto') {
    await bumpUnread();
    // Triage (21): a human-takeover thread with new inbound needs a human.
    await query(
      'UPDATE conversations SET needs_human = true WHERE id = $1 AND shop_id = $2',
      [conv.id, shop.id]).catch(() => undefined);
    return null;
  }
  const productRows = await query<ProductRow>(
    `SELECT id, shop_id, sku, name_mm, name_en, category, price_mmk, stock_quantity,
            image_url, is_available, variants, created_at, updated_at
       FROM products
      WHERE shop_id = $1 AND is_available = true AND archived_at IS NULL`,
    [shop.id],
  );
  const products = productRows.map(rowToProduct);

  // AI gate (never unlimited): overdue past grace, monthly 500 + top-up
  // allowance, then the daily cap. Zero-cost rule replies stay allowed
  // and do not count against the allowance (see lib/ai/allowance.ts);
  // otherwise a Burmese holding reply is stored and sent.
  const allowance = await reserveAiReply(shop.id);
  if (!allowance.allowed) {
    const rule = tryRuleReply({ message: normalized, shop, products,
      customerName: msg.customerName });
    const holding = rule ?? aiBlockHoldingReply(allowance.reason, shop.name);
    await query(
      `INSERT INTO messages
         (shop_id, conversation_id, platform, sender_type, raw_content, normalized_content)
       VALUES ($1, $2, $3, 'ai', $4, $4)`,
      [shop.id, conv.id, msg.platform, holding],
    );
    await query(
      `UPDATE conversations
          SET last_message = $3, last_message_at = now(), unread_count = unread_count + 1
        WHERE id = $1 AND shop_id = $2`,
      [conv.id, shop.id, holding],
    );
    if (rule) {
      await logReplyUsage(shop.id, { aiSource: 'rule', aiProvider: 'rule', costMmk: 0 })
        .catch((e) => console.error('[webhook] rule usage log failed', e));
    }
    return { reply: holding, accessToken: channel.access_token, shopName: shop.name };
  }

  const historyRows = await query<{ sender_type: string; raw_content: string; normalized_content: string | null }>(
    `SELECT sender_type, raw_content, normalized_content
       FROM messages
      WHERE conversation_id = $1 AND shop_id = $2
      ORDER BY created_at DESC
      LIMIT 10`,
    [conv.id, shop.id],
  );
  const history = historyRows.reverse().map((r) => ({
    role: r.sender_type === 'customer' ? 'user' as const : 'model' as const,
    content: r.normalized_content ?? r.raw_content,
  }));

  try {
    const ai = await processCustomerMessage(normalized, {
      shop, products,
      customerName: msg.customerName || `Customer (${msg.senderId.slice(-4)})`,
      conversationHistory: history.length ? history : [{ role: 'user', content: normalized }],
      platform: msg.platform,
      senderPlatformId: msg.senderId,
      // Real mode: a completed checkout is inserted into the Postgres orders
      // table for the shop resolved above from the channel row (never a
      // payload shop_id), linked to this conversation. The platform message
      // id is the idempotency key, so a redelivered webhook cannot create a
      // second order even if it somehow gets past the message dedupe above.
      orderPersistence: 'postgres',
      persistOrder: (draft) => createChatOrder(shop.id, {
        ...draft,
        conversationId: conv.id,
        idempotencyKey: msg.platformMessageId
          ? `webhook:${msg.platform}:${msg.platformMessageId}`
          : undefined,
      }),
    });

    await query(
      `INSERT INTO messages
         (shop_id, conversation_id, platform, sender_type, raw_content, normalized_content)
       VALUES ($1, $2, $3, 'ai', $4, $4)`,
      [shop.id, conv.id, msg.platform, ai.replyTextMm],
    );
    await query(
      `UPDATE conversations SET last_message = $3, last_message_at = now()
        WHERE id = $1 AND shop_id = $2`,
      [conv.id, shop.id, ai.replyTextMm],
    );

    await logReplyUsage(shop.id, ai); // awaited: metering must not drift
    return { reply: ai.replyTextMm, accessToken: channel.access_token, shopName: shop.name };
  } finally {
    await releaseAiReservation(allowance.reservationId);
  }
}
