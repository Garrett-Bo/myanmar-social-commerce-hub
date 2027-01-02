import 'server-only';

import { isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import { requireShopMember } from '@/lib/auth/require';
import { sendOutbound, type ChannelPlatform } from '@/lib/channels/send';
import type { Conversation, Message } from '@/types';

/**
 * Data layer: conversations + messages (server-only).
 * Real mode: membership check first, every query filters by shop_id.
 * Demo mode (no DATABASE_URL): list* throw / writes no-op exactly as before,
 * so callers keep using their ephemeral demo store and label it demo.
 *
 */
export const isRealDataConfigured = isDbConfigured();

type ConversationRow = {
  id: string; shop_id: string; platform: string;
  customer_platform_id: string; customer_name: string | null;
  ai_status: string; ai_paused: boolean | null;
  last_message: string | null; last_message_at: string | Date;
  unread_count: number | null;
};

type MessageRow = {
  id: string; conversation_id: string; sender_type: string;
  raw_content: string; normalized_content: string | null;
  media_url: string | null; created_at: string | Date;
};

function iso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export async function listConversations(shopId: string): Promise<Conversation[]> {
  await requireShopMember(shopId);
  const rows = await query<ConversationRow>(
    `SELECT id, shop_id, platform, customer_platform_id, customer_name,
            ai_status, ai_paused, last_message, last_message_at, unread_count
       FROM conversations
      WHERE shop_id = $1
      ORDER BY last_message_at DESC`,
    [shopId],
  );
  return rows.map((r) => ({
    id: r.id, shopId: r.shop_id,
    platform: r.platform as Conversation['platform'],
    customerPlatformId: r.customer_platform_id,
    customerName: r.customer_name ?? 'Customer',
    aiStatus: r.ai_status as Conversation['aiStatus'],
    aiPaused: r.ai_paused ?? r.ai_status !== 'auto',
    lastMessage: r.last_message ?? '', lastMessageAt: iso(r.last_message_at),
    unreadCount: r.unread_count ?? 0,
  }));
}

/**
 * Resolve a conversation's shop, then require membership of that shop.
 * The first lookup returns only shop_id (no conversation content) so a
 * non-member learns nothing beyond "not a member".
 */
async function requireConversationMember(conversationId: string) {
  const row = await queryOne<{ shop_id: string }>(
    'SELECT shop_id FROM conversations WHERE id = $1',
    [conversationId],
  );
  if (!row) throw new Error('Conversation not found');
  const member = await requireShopMember(row.shop_id);
  return { shopId: row.shop_id, ...member };
}

export async function listMessages(conversationId: string): Promise<Message[]> {
  const { shopId } = await requireConversationMember(conversationId);
  const rows = await query<MessageRow>(
    `SELECT id, conversation_id, sender_type, raw_content, normalized_content, media_url, created_at
       FROM messages
      WHERE conversation_id = $1 AND shop_id = $2
      ORDER BY created_at ASC`,
    [conversationId, shopId],
  );
  return rows.map((r) => ({
    id: r.id, conversationId: r.conversation_id,
    senderType: r.sender_type as Message['senderType'],
    rawContent: r.raw_content,
    normalizedContent: r.normalized_content ?? r.raw_content,
    mediaUrl: r.media_url ?? undefined, createdAt: iso(r.created_at),
  }));
}

/** Human takeover toggle. Writes both ai_paused and ai_status; the DB
 *  trigger keeps them in sync. Demo mode: caller updates local state. */
export async function setAiPaused(conversationId: string, paused: boolean): Promise<void> {
  if (!isDbConfigured()) return;
  const { shopId, user } = await requireConversationMember(conversationId);
  await query(
    `UPDATE conversations
        SET ai_paused = $3,
            ai_status = $4,
            ai_paused_by = $5
      WHERE id = $1 AND shop_id = $2`,
    [conversationId, shopId, paused, paused ? 'human_takeover' : 'auto', paused ? user.id : null],
  );
}

/** Manual seller reply: stores the message, auto-pauses AI (takeover), then
 *  sends it out on the shop's channel. Demo mode: no-op, caller keeps local
 *  state (labelled demo in the UI). */
export async function sendManualReply(conv: Conversation, text: string): Promise<void> {
  if (!isDbConfigured()) return;
  const { user } = await requireShopMember(conv.shopId);
  // The conversation must belong to the shop the caller claims.
  const owned = await queryOne<{ id: string }>(
    'SELECT id FROM conversations WHERE id = $1 AND shop_id = $2',
    [conv.id, conv.shopId],
  );
  if (!owned) throw new Error('Conversation not found for this shop');
  await query(
    `INSERT INTO messages
       (shop_id, conversation_id, platform, sender_type, raw_content, normalized_content)
     VALUES ($1, $2, $3, 'human_agent', $4, $4)`,
    [conv.shopId, conv.id, conv.platform, text],
  );
  await query(
    `UPDATE conversations
        SET ai_paused = true, ai_status = 'human_takeover', ai_paused_by = $3,
            last_message = $4, last_message_at = now(), unread_count = 0
      WHERE id = $1 AND shop_id = $2`,
    [conv.id, conv.shopId, user.id, text],
  );
  const platform = (conv.platform === 'manual' ? 'facebook' : conv.platform) as ChannelPlatform;
  const result = await sendOutbound({
    shopId: conv.shopId, platform, customerId: conv.customerPlatformId, text,
  });
  if (!result.ok) {
    throw new Error(result.detail || 'Saved in inbox, but channel send failed');
  }
}
