import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { processCustomerMessage } from '@/lib/gemini-agent';
import { INITIAL_PRODUCTS, INITIAL_SHOP } from '@/lib/store';
import { tryRequireShopMember } from '@/lib/auth/require';
import { isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import { rowToProduct, ProductRow } from '@/lib/data/products';
import { createChatOrder } from '@/lib/data/orders';
import { logReplyUsage } from '@/lib/ai/usage';
import { aiBlockHoldingReply, aiBlockOwnerMessage, checkAiAllowance } from '@/lib/ai/allowance';
import { tryRuleReply } from '@/lib/ai/rule-reply';

// Authorised by EITHER a signed-in shop member (body.shopId, checked
// against shop_members) OR the trusted-server CHAT_API_KEY. The browser UI
// must NOT embed CHAT_API_KEY; it uses the session path. Session path loads
// the real shop/products from Postgres; API-key/demo keeps the mock shop.

// Simple in-memory rate limit: 20 requests/minute/IP (per instance).
const hits = new Map<string, { count: number; resetAt: number }>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || now > entry.resetAt) {
    hits.set(ip, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  entry.count += 1;
  return entry.count > 20;
}

function keyMatches(provided: string | null, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: NextRequest) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  if (rateLimited(ip)) {
    return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
  }
  try {
    const { message, customerName, history, shopId, conversationId, idempotencyKey } = await req.json();

    const apiKey = process.env.CHAT_API_KEY;
    const viaApiKey = Boolean(apiKey) && keyMatches(req.headers.get('x-api-key'), apiKey as string);
    const viaSession = !viaApiKey && shopId && isDbConfigured() ? await tryRequireShopMember(shopId) : null;
    if (!viaApiKey && !viaSession) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Real mode (session member + shopId) loads that shop's products from
    // Postgres, shop_id-filtered; membership was checked above. Demo /
    // API-key mode keeps the mock shop/products.
    let shop = INITIAL_SHOP;
    let products = INITIAL_PRODUCTS;
    if (viaSession && shopId) {
      const shopRow = await queryOne<{
        id: string; name: string; owner_email: string;
        kpay_number: string | null; kpay_name: string | null;
        wave_number: string | null; wave_name: string | null;
      }>(
        `SELECT id, name, owner_email, kpay_number, kpay_name, wave_number, wave_name
           FROM shops WHERE id = $1`,
        [shopId],
      );
      const productRows = await query<ProductRow>(
        `SELECT id, shop_id, sku, name_mm, name_en, category, price_mmk,
                stock_quantity, image_url, is_available, variants, created_at, updated_at
           FROM products
          WHERE shop_id = $1 AND is_available = true`,
        [shopId],
      );
      if (!shopRow) {
        return NextResponse.json({ error: 'Shop not found' }, { status: 404 });
      }
      if (shopRow) {
        shop = {
          ...INITIAL_SHOP, id: shopRow.id, name: shopRow.name,
          ownerEmail: shopRow.owner_email,
          kpayNumber: shopRow.kpay_number ?? undefined,
          kpayName: shopRow.kpay_name ?? undefined,
          waveNumber: shopRow.wave_number ?? undefined,
          waveName: shopRow.wave_name ?? undefined,
        };
      }
      products = productRows.map(rowToProduct);
    }

    // Human takeover: if this conversation is paused, store nothing here and
    // return no AI reply (webhook path stores inbound; see webhooks/process).
    // The conversation is looked up scoped to the member's shop; an id from
    // another shop (or a made-up one) simply does not resolve, so it can
    // neither pause the AI nor get linked to an order.
    let conversation: { id: string; platform: string; customer_platform_id: string } | null = null;
    if (viaSession && shopId && conversationId) {
      const conv = await queryOne<{
        id: string; platform: string; customer_platform_id: string;
        ai_paused: boolean; ai_status: string;
      }>(
        `SELECT id, platform, customer_platform_id, ai_paused, ai_status
           FROM conversations WHERE id = $1 AND shop_id = $2`,
        [conversationId, shopId],
      );
      if (conv && (conv.ai_paused || conv.ai_status !== 'auto')) {
        return NextResponse.json({ paused: true, replyText: '', replyTextMm: '',
          message: 'AI is paused for this conversation (human takeover).' });
      }
      if (conv) conversation = conv;
    }
    // AI gate (never unlimited): overdue past grace, monthly 500 + top-up
    // allowance, then the daily cap. Zero-cost rule replies stay allowed
    // and do not count against the allowance (see lib/ai/allowance.ts).
    if (viaSession && shopId) {
      const allowance = await checkAiAllowance(shopId);
      if (!allowance.allowed) {
        const rule = tryRuleReply({ message, shop, products,
          customerName: customerName || 'Customer' });
        const reply = rule ?? aiBlockHoldingReply(allowance.reason, shop.name);
        if (rule) {
          void logReplyUsage(shopId, { aiSource: 'rule', aiProvider: 'rule', costMmk: 0 });
        }
        return NextResponse.json({ capped: true, blocked: true, reason: allowance.reason,
          replyText: reply, replyTextMm: reply, aiSource: 'rule',
          message: aiBlockOwnerMessage(allowance),
          usage: { usedThisMonth: allowance.usedThisMonth,
            allowanceTotal: allowance.allowanceTotal, remaining: allowance.remaining } });
      }
    }

    const response = await processCustomerMessage(message, {
      shop,
      products,
      customerName: customerName || 'Customer',
      conversationHistory: history || [],
      // Orders table only allows facebook|tiktok|manual; other conversation
      // platforms (telegram/viber) are recorded as manual chat orders.
      platform: conversation?.platform === 'facebook' || conversation?.platform === 'tiktok'
        ? (conversation.platform as 'facebook' | 'tiktok')
        : 'manual',
      senderPlatformId: conversation?.customer_platform_id
        ?? (viaSession ? `member:${viaSession.user.id}` : 'chat-demo'),
      // Real mode is the session-member path only: membership for shopId was
      // checked above, and the closure pins order creation to that shop.
      // The CHAT_API_KEY / no-DATABASE_URL path stays labelled demo — a
      // payload shopId is never trusted to create a real order.
      orderPersistence: viaSession && shopId ? 'postgres' : 'demo',
      persistOrder: viaSession && shopId
        ? (draft) => createChatOrder(shopId, {
            ...draft,
            conversationId: conversation?.id,
            idempotencyKey: typeof idempotencyKey === 'string' && idempotencyKey.trim()
              ? `chat:${idempotencyKey.trim().slice(0, 128)}`
              : undefined,
          })
        : undefined,
    });

    if (viaSession && shopId) void logReplyUsage(shopId, response);
    return NextResponse.json({ ...response, demo: !(viaSession && shopId) });
  } catch (err) {
    console.error('Chat API Error:', err);
    return NextResponse.json({ error: 'Failed to process message' }, { status: 500 });
  }
}
