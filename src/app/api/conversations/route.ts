import { NextResponse } from 'next/server';
import { readJsonOrNull } from '@/lib/http/request';
import { isDbConfigured } from '@/lib/db/postgres';
import { AuthError } from '@/lib/auth/require';
import {
  assignConversation, createQuickReply, deleteQuickReply,
  getCustomerContext, listConversationsPage, listMessagesPage,
  listQuickReplies, markConversationRead, sendManualReply, setAiPaused,
  setNeedsHuman, updateCustomerContext,
} from '@/lib/data/conversations';
import { pageMeta, parsePageParams } from '@/lib/enhancements';
import { captureError, newRequestId } from '@/lib/observability';
import type { Conversation } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET  ?shopId=&limit=&offset=&search=&platform=&unread=1&needsHuman=1
 *      &assignedTo=                       inbox list, triage filters (21/31)
 * GET  ?conversationId=&limit=&offset=    messages, load-older paging (31)
 * GET  ?conversationId=&context=1         customer context panel (22)
 * GET  ?shopId=&quickReplies=1            shop quick replies (21)
 * POST { action: 'pause'|'reply'|'assign'|'needsHuman'|'read'|
 *                'customer'|'quickReplyCreate'|'quickReplyDelete', ... }
 * Demo mode: { demo: true, …empty } — client keeps its simulator store.
 */
function fail(err: unknown, requestId: string) {
  if (err instanceof AuthError) {
    return NextResponse.json({ error: err.message, requestId }, { status: err.status });
  }
  captureError(err, { requestId, route: '/api/conversations' });
  return NextResponse.json(
    { error: err instanceof Error ? err.message : 'Something went wrong.', requestId },
    { status: 500 });
}

export async function GET(request: Request) {
  const requestId = newRequestId(request);
  const params = new URL(request.url).searchParams;
  const conversationId = params.get('conversationId');
  const shopId = params.get('shopId') ?? '';
  if (!isDbConfigured()) {
    return NextResponse.json(conversationId
      ? { demo: true, messages: [], total: 0, hasMore: false }
      : { demo: true, conversations: [], total: 0, hasMore: false, unreadTotal: 0 });
  }
  try {
    if (params.get('quickReplies') === '1') {
      return NextResponse.json({ quickReplies: await listQuickReplies(shopId) });
    }
    if (conversationId && params.get('context') === '1') {
      return NextResponse.json(await getCustomerContext(conversationId));
    }
    if (conversationId) {
      const page = parsePageParams(params, 50, 200);
      const { messages, total } = await listMessagesPage(conversationId, page);
      return NextResponse.json({ messages, ...pageMeta(total, page) });
    }
    const page = parsePageParams(params, 50, 200);
    const { conversations, total, unreadTotal } = await listConversationsPage(shopId, {
      page,
      search: params.get('search') ?? undefined,
      platform: params.get('platform') ?? undefined,
      unreadOnly: params.get('unread') === '1',
      needsHumanOnly: params.get('needsHuman') === '1',
      assignedTo: params.get('assignedTo') ?? undefined,
    });
    return NextResponse.json(
      { conversations, unreadTotal, ...pageMeta(total, page) },
      { headers: { 'x-request-id': requestId } });
  } catch (err) { return fail(err, requestId); }
}

export async function POST(request: Request) {
  const requestId = newRequestId(request);
  if (!isDbConfigured()) return NextResponse.json({ demo: true, ok: true });
  try {
    const body = ((await readJsonOrNull(request, 64 * 1024)) ?? {}) as {
      action?: string; conversationId?: string; paused?: boolean;
      conversation?: Conversation; text?: string; shopId?: string;
      assigneeUserId?: string | null; needsHuman?: boolean;
      phone?: string; township?: string; notes?: string; tags?: unknown;
      title?: string; body?: string; quickReplyId?: string;
    };
    switch (body.action) {
      case 'pause':
        if (!body.conversationId) break;
        await setAiPaused(body.conversationId, Boolean(body.paused));
        return NextResponse.json({ ok: true });
      case 'reply':
        if (!body.conversation?.id || !body.conversation?.shopId
          || typeof body.text !== 'string' || !body.text.trim()) break;
        await sendManualReply(body.conversation, body.text);
        return NextResponse.json({ ok: true });
      case 'assign':
        if (!body.conversationId) break;
        await assignConversation(body.conversationId, body.assigneeUserId ?? null);
        return NextResponse.json({ ok: true });
      case 'needsHuman':
        if (!body.conversationId) break;
        await setNeedsHuman(body.conversationId, Boolean(body.needsHuman));
        return NextResponse.json({ ok: true });
      case 'read':
        if (!body.conversationId) break;
        await markConversationRead(body.conversationId);
        return NextResponse.json({ ok: true });
      case 'customer':
        if (!body.conversationId) break;
        await updateCustomerContext(body.conversationId, {
          phone: body.phone, township: body.township,
          notes: body.notes, tags: body.tags,
        });
        return NextResponse.json({ ok: true });
      case 'quickReplyCreate':
        if (!body.shopId || !body.title?.trim() || !body.body?.trim()) break;
        return NextResponse.json(
          { quickReply: await createQuickReply(body.shopId, body.title, body.body) },
          { status: 201 });
      case 'quickReplyDelete':
        if (!body.shopId || !body.quickReplyId) break;
        await deleteQuickReply(body.shopId, body.quickReplyId);
        return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: 'Unknown action or missing fields.' }, { status: 400 });
  } catch (err) { return fail(err, requestId); }
}
