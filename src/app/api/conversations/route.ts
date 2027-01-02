import { NextResponse } from 'next/server';
import { readJsonOrNull } from '@/lib/http/request';
import { isDbConfigured } from '@/lib/db/postgres';
import { AuthError } from '@/lib/auth/require';
import {
  listConversations, listMessages, setAiPaused, sendManualReply,
} from '@/lib/data/conversations';
import type { Conversation } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET  ?shopId=…          conversations for a member shop
 * GET  ?conversationId=…  messages (membership via the conversation's shop)
 * POST { action: 'pause', conversationId, paused }
 * POST { action: 'reply', conversation, text }  manual reply + AI takeover
 * Demo mode: { demo: true, …empty } — client keeps its simulator store.
 */
function fail(err: unknown) {
  if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.status });
  console.error('[api/conversations]', err);
  return NextResponse.json({ error: err instanceof Error ? err.message : 'Something went wrong.' }, { status: 500 });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const conversationId = params.get('conversationId');
  if (!isDbConfigured()) {
    return NextResponse.json(conversationId
      ? { demo: true, messages: [] }
      : { demo: true, conversations: [] });
  }
  try {
    if (conversationId) {
      return NextResponse.json({ messages: await listMessages(conversationId) });
    }
    const shopId = params.get('shopId') ?? '';
    return NextResponse.json({ conversations: await listConversations(shopId) });
  } catch (err) { return fail(err); }
}

export async function POST(request: Request) {
  if (!isDbConfigured()) return NextResponse.json({ demo: true, ok: true });
  try {
    const body = ((await readJsonOrNull(request, 64 * 1024)) ?? {}) as {
      action?: string; conversationId?: string; paused?: boolean;
      conversation?: Conversation; text?: string;
    };
    if (body.action === 'pause' && body.conversationId) {
      await setAiPaused(body.conversationId, Boolean(body.paused));
      return NextResponse.json({ ok: true });
    }
    if (body.action === 'reply' && body.conversation?.id && body.conversation?.shopId
      && typeof body.text === 'string' && body.text.trim()) {
      await sendManualReply(body.conversation, body.text);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: 'Unknown action or missing fields.' }, { status: 400 });
  } catch (err) { return fail(err); }
}
