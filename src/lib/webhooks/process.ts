import { normalizeBurmese } from '@/lib/burmese-converter';
import { processCustomerMessage } from '@/lib/gemini-agent';
import { db } from '@/lib/db';
import { createAdminClient } from '@/lib/supabase/server';
import { rowToProduct, type ProductRow } from '@/lib/data/products';
import type { PlatformType, Shop } from '@/types';
import { checkDailyAiCap, logReplyUsage } from '@/lib/ai/usage';
import { capHoldingReply } from '@/lib/ai/rules';

export const isRealMode = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
);

export interface InboundMessage {
  platform: PlatformType;
  pageId: string; // channel identifier: FB page id / TikTok shop-channel id
  senderId: string;
  platformMessageId?: string;
  text: string;
  customerName?: string;
}

/** Returns reply text, or null when no shop / duplicate / nothing to send. */
export async function handleInboundMessage(msg: InboundMessage): Promise<{ reply: string; accessToken?: string; shopName: string } | null> {
  const normalized = normalizeBurmese(msg.text);
  if (!isRealMode) {
    // Demo fallback: existing mock behaviour, unchanged.
    const match = msg.pageId ? await db.findShopByChannel(msg.platform, msg.pageId) : null;
    if (!match?.shop) { console.warn(`[${msg.platform} Webhook demo] No shop for ${msg.pageId}`); return null; }
    const products = await db.getProducts(match.shop.id);
    const ai = await processCustomerMessage(normalized, {
      shop: match.shop, products,
      customerName: msg.customerName || `Customer (${msg.senderId.slice(-4)})`,
      conversationHistory: [{ role: 'user', content: normalized }],
    });
    return { reply: ai.replyTextMm, accessToken: match.channel?.accessToken, shopName: match.shop.name };
  }

  const supabase = createAdminClient(); // service role, server-only
  const { data: channel } = await supabase.from('channel_connections')
    .select('*, shops(*)').eq('platform', msg.platform).eq('page_id', msg.pageId).eq('is_active', true).maybeSingle();
  if (!channel?.shops) { console.warn(`[${msg.platform} Webhook] No shop for page ${msg.pageId}`); return null; }
  const shopRow: any = channel.shops;
  const shop: Shop = { id: shopRow.id, name: shopRow.name, ownerEmail: shopRow.owner_email,
    kpayNumber: shopRow.kpay_number ?? undefined, kpayName: shopRow.kpay_name ?? undefined,
    waveNumber: shopRow.wave_number ?? undefined, waveName: shopRow.wave_name ?? undefined };

  // Upsert conversation, insert inbound message (idempotent on platform_message_id).
  const { data: conv, error: convErr } = await supabase.from('conversations').upsert({
    shop_id: shop.id, platform: msg.platform, customer_platform_id: msg.senderId,
    customer_name: msg.customerName ?? null, last_message: normalized, last_message_at: new Date().toISOString(),
  }, { onConflict: 'shop_id,platform,customer_platform_id' }).select('*').single();
  if (convErr) throw new Error(`conversation upsert: ${convErr.message}`);

  const { error: msgErr } = await supabase.from('messages').insert({
    shop_id: shop.id, conversation_id: conv.id, platform: msg.platform,
    platform_message_id: msg.platformMessageId ?? null, sender_type: 'customer',
    raw_content: msg.text, normalized_content: normalized,
  });
  if (msgErr) {
    if ((msgErr as any).code === '23505') { console.log('[Webhook] Duplicate message ignored', msg.platformMessageId); return null; }
    throw new Error(`message insert: ${msgErr.message}`);
  }

  // Human takeover: inbound is stored above; AI stays silent until resumed.
  if (conv.ai_paused || conv.ai_status !== 'auto') {
    await supabase.from('conversations')
      .update({ unread_count: (conv.unread_count ?? 0) + 1 }).eq('id', conv.id);
    return null;
  }
  // Per-shop daily AI cap: rules/holding reply only, never unlimited AI.
  const cap = await checkDailyAiCap(shop.id);
  if (cap.capped) {
    const holding = capHoldingReply(shop.name);
    await supabase.from('messages').insert({
      shop_id: shop.id, conversation_id: conv.id, platform: msg.platform,
      sender_type: 'ai', raw_content: holding, normalized_content: holding,
    });
    await supabase.from('conversations').update({
      last_message: holding, last_message_at: new Date().toISOString(),
      unread_count: (conv.unread_count ?? 0) + 1,
    }).eq('id', conv.id);
    return { reply: holding, accessToken: channel.access_token, shopName: shop.name };
  }

  const { data: productRows } = await supabase.from('products').select('*')
    .eq('shop_id', shop.id).eq('is_available', true);
  const { data: historyRows } = await supabase.from('messages').select('*')
    .eq('conversation_id', conv.id).order('created_at', { ascending: false }).limit(10);
  const history = (historyRows ?? []).reverse().map((r: any) => ({
    role: r.sender_type === 'customer' ? 'user' as const : 'assistant' as const,
    content: r.normalized_content ?? r.raw_content,
  }));

  const ai = await processCustomerMessage(normalized, {
    shop, products: ((productRows ?? []) as ProductRow[]).map(rowToProduct),
    customerName: msg.customerName || `Customer (${msg.senderId.slice(-4)})`,
    conversationHistory: history.length ? history : [{ role: 'user', content: normalized }],
  });

  await supabase.from('messages').insert({
    shop_id: shop.id, conversation_id: conv.id, platform: msg.platform,
    sender_type: 'ai', raw_content: ai.replyTextMm, normalized_content: ai.replyTextMm,
  });
  await supabase.from('conversations').update({
    last_message: ai.replyTextMm, last_message_at: new Date().toISOString(),
  }).eq('id', conv.id);

  void logReplyUsage(shop.id, ai);
  return { reply: ai.replyTextMm, accessToken: channel.access_token, shopName: shop.name };
}
