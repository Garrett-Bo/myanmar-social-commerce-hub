import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { processCustomerMessage } from '@/lib/gemini-agent';
import { INITIAL_PRODUCTS, INITIAL_SHOP } from '@/lib/store';
import { requireShopMember } from '@/lib/supabase/require-shop-member';

// Phase 2: authorised by EITHER a signed-in shop member (body.shopId, checked
// against shop_members) OR the trusted-server CHAT_API_KEY. The browser UI
// must NOT embed CHAT_API_KEY; it uses the session path. NOTE: shop/products
// still come from the mock store until Phase 3 data migration.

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
    const { message, customerName, history, shopId } = await req.json();

    const apiKey = process.env.CHAT_API_KEY;
    const viaApiKey = Boolean(apiKey) && keyMatches(req.headers.get('x-api-key'), apiKey as string);
    const viaSession = !viaApiKey && shopId ? await requireShopMember(shopId) : null;
    if (!viaApiKey && !viaSession) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const response = await processCustomerMessage(message, {
      shop: INITIAL_SHOP,
      products: INITIAL_PRODUCTS,
      customerName: customerName || 'Customer',
      conversationHistory: history || [],
    });

    return NextResponse.json(response);
  } catch (err) {
    console.error('Chat API Error:', err);
    return NextResponse.json({ error: 'Failed to process message' }, { status: 500 });
  }
}
