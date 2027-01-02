import { NextRequest, NextResponse } from 'next/server';
import { createHmac, timingSafeEqual } from 'crypto';
import { handleInboundMessage } from '@/lib/webhooks/process';
import { sendTikTokMessage } from '@/lib/tiktok';
import { BodyTooLargeError, readTextLimited } from '@/lib/http/request';


// TikTok signing conventions vary by product/API version, so this is conservative:
// when TIKTOK_WEBHOOK_SECRET is set, POSTs must carry a valid HMAC-SHA256 of the
// raw body in x-tiktok-signature / x-signature / tiktok-signature (hex, optional
// "sha256=" prefix). Unsigned/invalid POSTs are rejected. Confirm the exact header
// against the TikTok app's webhook docs before going live (Phase 4).
function verifyTikTokSignature(rawBody: string, req: NextRequest): boolean {
  const secret = process.env.TIKTOK_WEBHOOK_SECRET;
  if (!secret) return process.env.NODE_ENV !== 'production';
  const header = req.headers.get('x-tiktok-signature') || req.headers.get('x-signature') || req.headers.get('tiktok-signature');
  if (!header) return false;
  const provided = header.replace(/^sha256=/, '').trim();
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  const a = Buffer.from(expected, 'hex'); const b = Buffer.from(provided, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

// TikTok Webhook Verification Handshake (GET)
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const challenge = searchParams.get('challenge') || searchParams.get('hub.challenge');
  const verifyToken = process.env.TIKTOK_VERIFY_TOKEN;
  const providedToken = searchParams.get('verify_token') || searchParams.get('hub.verify_token');
  if (challenge) {
    // Do not echo arbitrary challenges: require matching verify token when configured,
    // and fail closed in production when it is not.
    const tokenOk = Boolean(verifyToken && providedToken
      && Buffer.from(providedToken).length === Buffer.from(verifyToken).length
      && timingSafeEqual(Buffer.from(providedToken), Buffer.from(verifyToken)));
    if (verifyToken ? tokenOk : process.env.NODE_ENV !== 'production') {
      return new Response(challenge, { status: 200 });
    }
    return new Response('Forbidden', { status: 403 });
  }
  return NextResponse.json({ status: 'ok', service: 'tiktok-webhook' }, { status: 200 });
}

// TikTok Shop / Direct Message Webhook Receiver (POST)
// Phase 4: same dedupe/routing/storage shape as Facebook via handleInboundMessage.
// Payload uncertainty: TikTok event shapes vary by product/API version; field
// extraction below is conservative and must be confirmed against the live app.
export async function POST(req: NextRequest) {
  let rawBody: string;
  try {
    rawBody = await readTextLimited(req, 256 * 1024);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
    }
    throw err;
  }
  if (!verifyTikTokSignature(rawBody, req)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }
  try {
    const body = JSON.parse(rawBody);
    if (body.event === 'im.message.receive' || body.type === 'message') {
      const senderId = body.data?.sender_id || body.sender_id || 'tt_user_unknown';
      const conversationId = body.data?.conversation_id || body.conversation_id || senderId;
      const rawText = body.data?.content?.text || body.content?.text || body.text || '';
      const channelIdentifier = body.data?.shop_id || body.shop_id || body.data?.channel_id || body.channel_id || body.data?.page_id || body.page_id || body.data?.app_key || body.app_key || '';
      const messageId = body.data?.message_id || body.message_id || body.data?.msg_id || undefined;
      if (rawText && channelIdentifier) {
        const text = String(rawText).slice(0, 4000);
        const result = await handleInboundMessage({
          platform: 'tiktok', pageId: String(channelIdentifier), senderId: String(senderId),
          platformMessageId: messageId ? String(messageId) : undefined, text,
          customerName: `TikTok Customer (${String(senderId).slice(-4)})`,
        });
        if (result) {
          const token = result.accessToken || process.env.TIKTOK_ACCESS_TOKEN;
          if (token) console.log('[TikTok Outbound]', await sendTikTokMessage(conversationId, result.reply, token));
          else console.log('[TikTok Outbound Skipped] No access token');
        }
      }
    }
  } catch (e) { console.error('TikTok Webhook Error:', e); }
  return NextResponse.json({ code: 0, message: 'success' }, { status: 200 });
}
