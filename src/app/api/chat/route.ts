import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { processCustomerMessage } from '@/lib/gemini-agent';
import { INITIAL_PRODUCTS, INITIAL_SHOP } from '@/lib/store';

// TODO(Phase 2): replace the shared-secret gate with real Supabase Auth session
// checks and per-shop membership. The browser UI must NOT embed CHAT_API_KEY;
// route UI calls through an authenticated server route instead. Until then this
// endpoint is for trusted server-side/simulator use only — protecting the Gemini
// billing key takes priority over keeping the mock demo open.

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
  const apiKey = process.env.CHAT_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: 'Chat API not configured' }, { status: 503 });
  }
  if (!keyMatches(req.headers.get('x-api-key'), apiKey)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  if (rateLimited(ip)) {
    return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
  }
  try {
    const { message, customerName, history } = await req.json();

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
