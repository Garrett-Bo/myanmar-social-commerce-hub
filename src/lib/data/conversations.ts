import { createClient } from '@/lib/supabase/client';
import type { Conversation, Message } from '@/types';
export const isSupabaseConfigured = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
export async function listConversations(shopId: string): Promise<Conversation[]> {
  const supabase = createClient();
  const { data, error } = await supabase.from('conversations').select('*').eq('shop_id', shopId).order('last_message_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map((r: any) => ({ id: r.id, shopId: r.shop_id, platform: r.platform, customerPlatformId: r.customer_platform_id, customerName: r.customer_name ?? 'Customer', aiStatus: r.ai_status, lastMessage: r.last_message ?? '', lastMessageAt: r.last_message_at, unreadCount: r.unread_count ?? 0 }));
}
export async function listMessages(conversationId: string): Promise<Message[]> {
  const supabase = createClient();
  const { data, error } = await supabase.from('messages').select('*').eq('conversation_id', conversationId).order('created_at');
  if (error) throw error;
  return (data ?? []).map((r: any) => ({ id: r.id, conversationId: r.conversation_id, senderType: r.sender_type, rawContent: r.raw_content, normalizedContent: r.normalized_content ?? r.raw_content, mediaUrl: r.media_url ?? undefined, createdAt: r.created_at }));
}
