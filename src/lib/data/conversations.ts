import 'server-only';

import { isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import { requireShopMember } from '@/lib/auth/require';
import { sendOutbound, type ChannelPlatform } from '@/lib/channels/send';
import type { Conversation, Message } from '@/types';
import { normalizeTags, type PageParams } from '@/lib/enhancements';
import { AuthError } from '@/lib/auth/require';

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
  assigned_to?: string | null; assigned_to_email?: string | null;
  needs_human?: boolean | null; customer_phone?: string | null;
  customer_township?: string | null; notes?: string | null; tags?: unknown;
};

const CONV_COLUMNS = `c.id, c.shop_id, c.platform, c.customer_platform_id,
  c.customer_name, c.ai_status, c.ai_paused, c.last_message, c.last_message_at,
  c.unread_count, c.assigned_to, u.email AS assigned_to_email, c.needs_human,
  c.customer_phone, c.customer_township, c.notes, c.tags`;

function rowToConversation(r: ConversationRow): Conversation {
  return {
    id: r.id, shopId: r.shop_id,
    platform: r.platform as Conversation['platform'],
    customerPlatformId: r.customer_platform_id,
    customerName: r.customer_name ?? 'Customer',
    aiStatus: r.ai_status as Conversation['aiStatus'],
    aiPaused: r.ai_paused ?? r.ai_status !== 'auto',
    lastMessage: r.last_message ?? '', lastMessageAt: iso(r.last_message_at),
    unreadCount: r.unread_count ?? 0,
    assignedTo: r.assigned_to ?? undefined,
    assignedToEmail: r.assigned_to_email ?? undefined,
    needsHuman: r.needs_human ?? false,
    customerPhone: r.customer_phone ?? undefined,
    customerTownship: r.customer_township ?? undefined,
    notes: r.notes ?? undefined,
    tags: Array.isArray(r.tags) ? (r.tags as string[]) : [],
  };
}

type MessageRow = {
  id: string; conversation_id: string; sender_type: string;
  raw_content: string; normalized_content: string | null;
  media_url: string | null; created_at: string | Date;
};

function iso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export interface ListConversationsOptions {
  page?: PageParams; search?: string; platform?: string;
  unreadOnly?: boolean; needsHumanOnly?: boolean; assignedTo?: string;
}

export async function listConversationsPage(
  shopId: string, opts: ListConversationsOptions = {},
): Promise<{ conversations: Conversation[]; total: number; unreadTotal: number }> {
  await requireShopMember(shopId);
  const where: string[] = ['c.shop_id = $1']; const params: unknown[] = [shopId];
  if (opts.platform) { params.push(opts.platform); where.push(`c.platform = $${params.length}`); }
  if (opts.unreadOnly) where.push('c.unread_count > 0');
  if (opts.needsHumanOnly) where.push('(c.needs_human = true OR c.ai_status <> \'auto\')');
  if (opts.assignedTo) { params.push(opts.assignedTo); where.push(`c.assigned_to = $${params.length}::uuid`); }
  if (opts.search) {
    params.push(`%${opts.search}%`); const ph = `$${params.length}`;
    where.push(`(c.customer_name ILIKE ${ph} OR c.last_message ILIKE ${ph}
                 OR c.customer_phone ILIKE ${ph} OR c.customer_platform_id ILIKE ${ph})`);
  }
  const page = opts.page ?? { limit: 50, offset: 0 };
  const [countRow, unreadRow, rows] = await Promise.all([
    queryOne<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM conversations c WHERE ${where.join(' AND ')}`, params),
    queryOne<{ total: number }>(
      `SELECT COALESCE(SUM(unread_count),0)::int AS total
         FROM conversations WHERE shop_id = $1`, [shopId]),
    query<ConversationRow>(
      `SELECT ${CONV_COLUMNS} FROM conversations c
         LEFT JOIN users u ON u.id = c.assigned_to
        WHERE ${where.join(' AND ')}
        ORDER BY c.needs_human DESC, c.last_message_at DESC, c.id DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, page.limit, page.offset]),
  ]);
  return {
    conversations: rows.map(rowToConversation),
    total: countRow?.total ?? 0, unreadTotal: unreadRow?.total ?? 0,
  };
}

export async function listConversations(shopId: string): Promise<Conversation[]> {
  return (await listConversationsPage(shopId, { page: { limit: 200, offset: 0 } })).conversations;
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

export async function listMessagesPage(
  conversationId: string, page: PageParams = { limit: 50, offset: 0 },
): Promise<{ messages: Message[]; total: number }> {
  const { shopId } = await requireConversationMember(conversationId);
  const countRow = await queryOne<{ total: number }>(
    'SELECT COUNT(*)::int AS total FROM messages WHERE conversation_id = $1 AND shop_id = $2',
    [conversationId, shopId]);
  // Latest page first in SQL, reversed to chronological for display.
  // offset walks backwards into history ("load older").
  const rows = await query<MessageRow>(
    `SELECT id, conversation_id, sender_type, raw_content, normalized_content, media_url, created_at
       FROM messages
      WHERE conversation_id = $1 AND shop_id = $2
      ORDER BY created_at DESC, id DESC
      LIMIT $3 OFFSET $4`,
    [conversationId, shopId, page.limit, page.offset]);
  return {
    total: countRow?.total ?? 0,
    messages: rows.reverse().map((r) => ({
      id: r.id, conversationId: r.conversation_id,
      senderType: r.sender_type as Message['senderType'],
      rawContent: r.raw_content,
      normalizedContent: r.normalized_content ?? r.raw_content,
      mediaUrl: r.media_url ?? undefined, createdAt: iso(r.created_at),
    })),
  };
}

export async function listMessages(conversationId: string): Promise<Message[]> {
  return (await listMessagesPage(conversationId, { limit: 100, offset: 0 })).messages;
}

/** Triage actions (21): assignment, needs-human flag, mark read. */
export async function assignConversation(
  conversationId: string, assigneeUserId: string | null,
): Promise<void> {
  const { shopId } = await requireConversationMember(conversationId);
  if (assigneeUserId) {
    const member = await queryOne<{ user_id: string }>(
      'SELECT user_id FROM shop_members WHERE shop_id = $1 AND user_id = $2',
      [shopId, assigneeUserId]);
    if (!member) throw new AuthError(400, 'Assignee is not a member of this shop.');
  }
  await query(
    `UPDATE conversations
        SET assigned_to = $3::uuid,
            assigned_at = CASE WHEN $3::uuid IS NULL THEN NULL ELSE now() END
      WHERE id = $1 AND shop_id = $2`,
    [conversationId, shopId, assigneeUserId]);
}

export async function setNeedsHuman(conversationId: string, needsHuman: boolean): Promise<void> {
  const { shopId } = await requireConversationMember(conversationId);
  await query(
    'UPDATE conversations SET needs_human = $3 WHERE id = $1 AND shop_id = $2',
    [conversationId, shopId, needsHuman]);
}

export async function markConversationRead(conversationId: string): Promise<void> {
  const { shopId } = await requireConversationMember(conversationId);
  await query(
    `UPDATE conversations SET unread_count = 0, last_read_at = now()
      WHERE id = $1 AND shop_id = $2`, [conversationId, shopId]);
}

/** Customer context (22): profile + past orders + pending slips for the
 *  inbox side panel. Phone/township fall back to the latest order. */
export async function getCustomerContext(conversationId: string) {
  const { shopId } = await requireConversationMember(conversationId);
  const conv = await queryOne<ConversationRow & { customer_platform_id: string }>(
    `SELECT ${CONV_COLUMNS} FROM conversations c
       LEFT JOIN users u ON u.id = c.assigned_to
      WHERE c.id = $1 AND c.shop_id = $2`, [conversationId, shopId]);
  if (!conv) throw new Error('Conversation not found');
  const [profile, orders, pendingSlips] = await Promise.all([
    queryOne(
      `SELECT phone, township, notes, tags, display_name FROM customer_profiles
        WHERE shop_id = $1 AND platform = $2 AND customer_platform_id = $3`,
      [shopId, conv.platform, conv.customer_platform_id]),
    query(
      `SELECT id, status, total_mmk, payment_method, township, customer_phone,
              items, created_at
         FROM orders
        WHERE shop_id = $1
          AND (conversation_id = $2 OR customer_platform_id = $3)
        ORDER BY created_at DESC LIMIT 10`,
      [shopId, conversationId, conv.customer_platform_id]),
    query(
      `SELECT id, order_id, method, amount_mmk, transaction_id, status, created_at
         FROM payment_slips
        WHERE shop_id = $1 AND status = 'pending'
          AND (conversation_id = $2 OR order_id IN
               (SELECT id FROM orders WHERE shop_id = $1 AND conversation_id = $2))
        ORDER BY created_at DESC LIMIT 10`,
      [shopId, conversationId]),
  ]);
  const latest = orders[0] as { customer_phone?: string; township?: string } | undefined;
  const p = profile as { phone?: string; township?: string; notes?: string; tags?: unknown } | null;
  return {
    conversation: rowToConversation(conv),
    phone: conv.customer_phone ?? p?.phone ?? latest?.customer_phone ?? null,
    township: conv.customer_township ?? p?.township ?? latest?.township ?? null,
    notes: conv.notes ?? p?.notes ?? null,
    tags: (Array.isArray(conv.tags) && conv.tags.length ? conv.tags : p?.tags) ?? [],
    pastOrders: orders,
    pendingSlips,
  };
}

export async function updateCustomerContext(
  conversationId: string,
  input: { phone?: string; township?: string; notes?: string; tags?: unknown },
): Promise<void> {
  const { shopId } = await requireConversationMember(conversationId);
  const conv = await queryOne<{ platform: string; customer_platform_id: string; customer_name: string | null }>(
    'SELECT platform, customer_platform_id, customer_name FROM conversations WHERE id = $1 AND shop_id = $2',
    [conversationId, shopId]);
  if (!conv) throw new Error('Conversation not found');
  const tags = input.tags === undefined ? undefined : normalizeTags(input.tags);
  await query(
    `UPDATE conversations
        SET customer_phone = COALESCE($3, customer_phone),
            customer_township = COALESCE($4, customer_township),
            notes = COALESCE($5, notes),
            tags = COALESCE($6::jsonb, tags)
      WHERE id = $1 AND shop_id = $2`,
    [conversationId, shopId,
     input.phone?.slice(0, 40) ?? null, input.township?.slice(0, 120) ?? null,
     input.notes?.slice(0, 2000) ?? null,
     tags === undefined ? null : JSON.stringify(tags)]);
  await query(
    `INSERT INTO customer_profiles
       (shop_id, platform, customer_platform_id, display_name, phone, township, notes, tags)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
     ON CONFLICT (shop_id, platform, customer_platform_id) DO UPDATE SET
       phone = COALESCE(EXCLUDED.phone, customer_profiles.phone),
       township = COALESCE(EXCLUDED.township, customer_profiles.township),
       notes = COALESCE(EXCLUDED.notes, customer_profiles.notes),
       tags = EXCLUDED.tags`,
    [shopId, conv.platform, conv.customer_platform_id, conv.customer_name,
     input.phone?.slice(0, 40) ?? null, input.township?.slice(0, 120) ?? null,
     input.notes?.slice(0, 2000) ?? null, JSON.stringify(tags ?? [])]);
}

/** Quick replies (21): shop-shared canned seller replies. */
export async function listQuickReplies(shopId: string) {
  await requireShopMember(shopId);
  return query(
    'SELECT id, title, body, created_at FROM quick_replies WHERE shop_id = $1 ORDER BY created_at ASC LIMIT 100',
    [shopId]);
}
export async function createQuickReply(shopId: string, title: string, body: string) {
  const { user } = await requireShopMember(shopId);
  return queryOne(
    `INSERT INTO quick_replies (shop_id, title, body, created_by)
     VALUES ($1, $2, $3, $4) RETURNING id, title, body, created_at`,
    [shopId, title.slice(0, 120), body.slice(0, 2000), user.id]);
}
export async function deleteQuickReply(shopId: string, id: string): Promise<void> {
  await requireShopMember(shopId);
  await query('DELETE FROM quick_replies WHERE id = $1 AND shop_id = $2', [id, shopId]);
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
