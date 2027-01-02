import { NextRequest, NextResponse } from 'next/server';
import { createHmac, timingSafeEqual } from 'crypto';
import { handleInboundMessage } from '@/lib/webhooks/process';
import { sendFacebookMessage } from '@/lib/facebook';


// Verify Meta's X-Hub-Signature-256 HMAC over the RAW request body.
// FACEBOOK_APP_SECRET is preferred; FB_APP_SECRET kept for existing deployments.
function verifyFacebookSignature(rawBody: string, signatureHeader: string | null): boolean {
  const secret = process.env.FACEBOOK_APP_SECRET || process.env.FB_APP_SECRET;
  if (!secret) {
    // Fail closed in production; allow local dev without a secret configured.
    return process.env.NODE_ENV !== 'production';
  }
  if (!signatureHeader?.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  const provided = signatureHeader.slice('sha256='.length);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(provided, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

// Facebook Webhook Verification Challenge (GET)
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');

  const VERIFY_TOKEN = process.env.FB_VERIFY_TOKEN || 'shwe_shop_fb_token_2026';

  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    console.log('[Facebook Webhook Verified]');
    return new Response(challenge, { status: 200 });
  }

  return new Response('Forbidden', { status: 403 });
}

// Facebook Messenger Inbound Message Receiver & Outbound Dispatcher (POST)
// Phase 4: processes ALL entry[].messaging[] events, dedupes by message mid,
// stores conversation/message in Postgres (real mode), AI reply dispatched via
// Graph API when a token exists. Always 200 after signature verification so
// Meta does not retry-storm; failures are logged.
export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  if (!verifyFacebookSignature(rawBody, req.headers.get('x-hub-signature-256'))) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }
  try {
    const body = JSON.parse(rawBody);
    if (body.object !== 'page') return NextResponse.json({ status: 'EVENT_RECEIVED' }, { status: 200 });
    for (const entry of body.entry ?? []) {
      for (const event of entry.messaging ?? []) {
        try {
          if (!event?.message?.text || event.message.is_echo) continue;
          const result = await handleInboundMessage({
            platform: 'facebook', pageId: entry.id, senderId: event.sender.id,
            platformMessageId: event.message.mid, text: event.message.text,
          });
          if (!result) continue;
          const token = result.accessToken || process.env.FB_PAGE_ACCESS_TOKEN;
          if (token) console.log('[FB Outbound]', await sendFacebookMessage(event.sender.id, result.reply, token));
          else console.log('[FB Outbound Skipped] No access token');
        } catch (e) { console.error('[FB Webhook event error]', e); }
      }
    }
  } catch (e) { console.error('Facebook Webhook Error:', e); }
  return NextResponse.json({ status: 'EVENT_RECEIVED' }, { status: 200 });
}
