import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { processCustomerMessage } from '@/lib/gemini-agent';
import { INITIAL_PRODUCTS, INITIAL_SHOP } from '@/lib/store';
import { requireShopMember } from '@/lib/supabase/require-shop-member';
import { createClient } from '@/lib/supabase/server';
import { rowToProduct, ProductRow } from '@/lib/data/products';
import { checkDailyAiCap, logReplyUsage } from '@/lib/ai/usage';
import { capHoldingReply } from '@/lib/ai/rules';

// Phase 2: authorised by EITHER a signed-in shop member (body.shopId, checked
// against shop_members) OR the trusted-server CHAT_API_KEY. The browser UI
// must NOT embed CHAT_API_KEY; it uses the session path. Phase 3: session
// path loads real shop/products from Supabase; API-key/demo keeps mock.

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
    const { message, customerName, history, shopId, conversationId } = await req.json();

    const apiKey = process.env.CHAT_API_KEY;
    const viaApiKey = Boolean(apiKey) && keyMatches(req.headers.get('x-api-key'), apiKey as string);
    const viaSession = !viaApiKey && shopId ? await requireShopMember(shopId) : null;
    if (!viaApiKey && !viaSession) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Phase 3: real mode (session member + shopId) loads that shop's products
    // from Supabase (RLS + membership already checked). Demo/API-key mode
    // keeps the mock shop/products.
    let shop = INITIAL_SHOP;
    let products = INITIAL_PRODUCTS;
    if (viaSession && shopId) {
      const supabase = await createClient();
      const { data: shopRow } = await supabase
        .from('shops').select('*').eq('id', shopId).maybeSingle();
      const { data: productRows, error } = await supabase
        .from('products').select('*').eq('shop_id', shopId)
        .eq('is_available', true);
      if (error) throw new Error(`Failed to load shop products: ${error.message}`);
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
      products = (productRows as ProductRow[]).map(rowToProduct);
    }

    // Human takeover: if this conversation is paused, store nothing here and
    // return no AI reply (webhook path stores inbound; see webhooks/process).
    if (viaSession && shopId && conversationId) {
      const supabase = await createClient();
      const { data: conv } = await supabase.from('conversations')
        .select('ai_paused, ai_status').eq('id', conversationId).eq('shop_id', shopId).maybeSingle();
      if (conv && (conv.ai_paused || conv.ai_status !== 'auto')) {
        return NextResponse.json({ paused: true, replyText: '', replyTextMm: '',
          message: 'AI is paused for this conversation (human takeover).' });
      }
    }
    // Per-shop daily AI cap (never unlimited).
    if (viaSession && shopId) {
      const cap = await checkDailyAiCap(shopId);
      if (cap.capped) {
        const holding = capHoldingReply(shop.name);
        return NextResponse.json({ capped: true, replyText: holding, replyTextMm: holding,
          aiSource: 'rule', message: `Daily AI cap reached (${cap.used}/${cap.cap}).` });
      }
    }

    const response = await processCustomerMessage(message, {
      shop,
      products,
      customerName: customerName || 'Customer',
      conversationHistory: history || [],
    });

    if (viaSession && shopId) void logReplyUsage(shopId, response);
    return NextResponse.json(response);
  } catch (err) {
    console.error('Chat API Error:', err);
    return NextResponse.json({ error: 'Failed to process message' }, { status: 500 });
  }
}
