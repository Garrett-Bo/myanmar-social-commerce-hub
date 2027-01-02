import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { processCustomerMessage } from '@/lib/gemini-agent';
import { INITIAL_PRODUCTS, INITIAL_SHOP } from '@/lib/store';
import { tryRequireShopMember } from '@/lib/auth/require';
import { isDbConfigured, query, queryOne } from '@/lib/db/postgres';
import { rowToProduct, ProductRow } from '@/lib/data/products';
import { createChatOrder } from '@/lib/data/orders';
import { logReplyUsage } from '@/lib/ai/usage';
import { aiBlockHoldingReply, aiBlockOwnerMessage, releaseAiReservation, reserveAiReply } from '@/lib/ai/allowance';
import { checkRateLimits, clientIp } from '@/lib/auth/rate-limit';
import { readJsonOrNull } from '@/lib/http/request';
import { demoModeAllowed } from '@/lib/db/postgres';
import { tryRuleReply } from '@/lib/ai/rule-reply';

// Authorised by EITHER a signed-in shop member (body.shopId, checked
// against shop_members) OR the trusted-server CHAT_API_KEY. The browser UI
// must NOT embed CHAT_API_KEY; it uses the session path. Session path loads
// the real shop/products from Postgres; API-key/demo keeps the mock shop.

function keyMatches(provided: string | null, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: NextRequest) {
  const ipLimit = checkRateLimits([
    { key: `chat:ip:${clientIp(req)}`, limit: 30, windowMs: 60 * 1000 },
  ]);
  if (!ipLimit.ok) {
    return NextResponse.json({ error: 'Rate limit exceeded' },
      { status: 429, headers: { 'Retry-After': String(ipLimit.retryAfterSec) } });
  }
  try {
    const body = await readJsonOrNull(req, 64 * 1024);
    if (!body) return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    const { customerName, shopId, conversationId, idempotencyKey } = body as {
      customerName?: string; shopId?: string; conversationId?: string;
      idempotencyKey?: string;
    };
    const message = typeof body.message === 'string' ? body.message.slice(0, 4000) : '';
    if (!message.trim()) {
      return NextResponse.json({ error: 'message is required' }, { status: 400 });
    }
    const history = Array.isArray(body.history) ? body.history.slice(-20) : [];
    if (shopId) {
      const shopLimit = checkRateLimits([
        { key: `chat:shop:${shopId}`, limit: 120, windowMs: 60 * 1000 },
      ]);
      if (!shopLimit.ok) {
        return NextResponse.json({ error: 'Rate limit exceeded' },
          { status: 429, headers: { 'Retry-After': String(shopLimit.retryAfterSec) } });
      }
    }

    const apiKey = process.env.CHAT_API_KEY;
    const keyOk = Boolean(apiKey) && keyMatches(req.headers.get('x-api-key'), apiKey as string);
    // CHAT_API_KEY is bound to ONE shop (CHAT_API_KEY_SHOP_ID) and goes
    // through that shop's allowance/metering. In production an unbound
    // key is disabled — it must never be unlimited free AI on mock data.
    const boundShopId = process.env.CHAT_API_KEY_SHOP_ID?.trim();
    const viaApiKey = keyOk && Boolean(boundShopId) && shopId === boundShopId
      && isDbConfigured();
    if (keyOk && !viaApiKey && process.env.NODE_ENV === 'production') {
      return NextResponse.json(
        { error: 'CHAT_API_KEY is not bound to this shop (set CHAT_API_KEY_SHOP_ID).' },
        { status: 403 });
    }
    const viaDemoKey = keyOk && !viaApiKey && demoModeAllowed();
    const viaSession = !viaApiKey && !viaDemoKey && shopId && isDbConfigured()
      ? await tryRequireShopMember(shopId) : null;
    if (!viaApiKey && !viaDemoKey && !viaSession) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const realShop = Boolean((viaSession || viaApiKey) && shopId);

    // Real mode (session member + shopId) loads that shop's products from
    // Postgres, shop_id-filtered; membership was checked above. Demo /
    // API-key mode keeps the mock shop/products.
    let shop = INITIAL_SHOP;
    let products = INITIAL_PRODUCTS;
    if (realShop && shopId) {
      const shopRow = await queryOne<{
        id: string; name: string; owner_email: string;
        kpay_number: string | null; kpay_name: string | null;
        wave_number: string | null; wave_name: string | null;
        opening_hours_text: string | null;
      }>(
        `SELECT id, name, owner_email, kpay_number, kpay_name, wave_number, wave_name,
                opening_hours_text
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
          openingHoursText: shopRow.opening_hours_text ?? undefined,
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
    if (realShop && shopId && conversationId) {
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
    let reservationId: string | null = null;
    if (realShop && shopId) {
      const allowance = await reserveAiReply(shopId);
      reservationId = allowance.reservationId ?? null;
      if (!allowance.allowed) {
        const rule = tryRuleReply({ message, shop, products,
          customerName: customerName || 'Customer' });
        const reply = rule ?? aiBlockHoldingReply(allowance.reason, shop.name);
        if (rule) {
          await logReplyUsage(shopId, { aiSource: 'rule', aiProvider: 'rule', costMmk: 0 })
            .catch((e) => console.error('[chat] rule usage log failed', e));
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
        ?? (viaSession ? `member:${viaSession.user.id}` : viaApiKey ? 'chat-api-key' : 'chat-demo'),
      // Real mode is the session-member path only: membership for shopId was
      // checked above, and the closure pins order creation to that shop.
      // The CHAT_API_KEY / no-DATABASE_URL path stays labelled demo — a
      // payload shopId is never trusted to create a real order.
      orderPersistence: realShop ? 'postgres' : 'demo',
      persistOrder: realShop && shopId
        ? (draft) => createChatOrder(shopId, {
            ...draft,
            conversationId: conversation?.id,
            idempotencyKey: typeof idempotencyKey === 'string' && idempotencyKey.trim()
              ? `chat:${idempotencyKey.trim().slice(0, 128)}`
              : undefined,
          })
        : undefined,
    });

    try {
      if (realShop && shopId) await logReplyUsage(shopId, response);
    } finally {
      await releaseAiReservation(reservationId);
    }
    return NextResponse.json({ ...response, demo: !realShop });
  } catch (err) {
    console.error('Chat API Error:', err);
    return NextResponse.json({ error: 'Failed to process message' }, { status: 500 });
  }
}
