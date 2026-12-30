import { createClient } from '@/lib/supabase/client';
import type { Conversation, Message } from '@/types';
export const isSupabaseConfigured = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
export async function listConversations(shopId: string): Promise<Conversation[]> {
  const supabase = createClient();
  const { data, error } = await supabase.from('conversations').select('*').eq('shop_id', shopId).order('last_message_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map((r: any) => ({
    id: r.id, shopId: r.shop_id, platform: r.platform, customerPlatformId: r.customer_platform_id,
    customerName: r.customer_name ?? 'Customer', aiStatus: r.ai_status,
    aiPaused: r.ai_paused ?? r.ai_status !== 'auto',
    lastMessage: r.last_message ?? '', lastMessageAt: r.last_message_at, unreadCount: r.unread_count ?? 0,
  }));
}
export async function listMessages(conversationId: string): Promise<Message[]> {
  const supabase = createClient();
  const { data, error } = await supabase.from('messages').select('*').eq('conversation_id', conversationId).order('created_at');
  if (error) throw error;
  return (data ?? []).map((r: any) => ({ id: r.id, conversationId: r.conversation_id, senderType: r.sender_type, rawContent: r.raw_content, normalizedContent: r.normalized_content ?? r.raw_content, mediaUrl: r.media_url ?? undefined, createdAt: r.created_at }));
}

/** Human takeover toggle. Writes both ai_paused (007) and ai_status (005);
 *  the DB trigger keeps them in sync. Demo mode: caller updates local state. */
export async function setAiPaused(conversationId: string, paused: boolean): Promise<void> {
  if (!isSupabaseConfigured) return;
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const { error } = await supabase.from('conversations').update({
    ai_paused: paused,
    ai_status: paused ? 'human_takeover' : 'auto',
    ai_paused_by: paused ? user?.id ?? null : null,
  }).eq('id', conversationId);
  if (error) throw new Error(`Failed to ${paused ? 'pause' : 'resume'} AI: ${error.message}`);
}

/** Manual seller reply: stores the message and auto-pauses AI (takeover).
 *  NOTE: this records the reply in the inbox; sending it out to
 *  Messenger/TikTok still needs the channel send API (existing gap). */
export async function sendManualReply(conv: Conversation, text: string): Promise<void> {
  if (!isSupabaseConfigured) return;
  const supabase = createClient();
  const { error } = await supabase.from('messages').insert({
    shop_id: conv.shopId, conversation_id: conv.id, platform: conv.platform,
    sender_type: 'human_agent', raw_content: text, normalized_content: text,
  });
  if (error) throw new Error(`Failed to save reply: ${error.message}`);
  await setAiPaused(conv.id, true);
  await supabase.from('conversations')
    .update({ last_message: text, last_message_at: new Date().toISOString(), unread_count: 0 })
    .eq('id', conv.id);
  const res = await fetch('/api/channels/send', { method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ shopId: conv.shopId, platform: conv.platform,
      customerPlatformId: conv.customerPlatformId, text }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.reason || data.error || 'Saved in inbox, but channel send failed');
}
