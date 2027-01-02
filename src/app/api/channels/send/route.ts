import { NextRequest, NextResponse } from 'next/server';
import { AuthError, requireShopMember } from '@/lib/auth/require';
import { isDbConfigured } from '@/lib/db/postgres';
import { readJsonOrNull } from '@/lib/http/request';
import { checkRateLimits } from '@/lib/auth/rate-limit';
import { sendOutbound, type ChannelPlatform } from '@/lib/channels/send';

export async function POST(req: NextRequest) {
  const { shopId, platform, customerPlatformId, text } = ((await readJsonOrNull(req, 16 * 1024)) ?? {}) as { shopId?: string; platform?: string; customerPlatformId?: string; text?: string };
  if (!shopId || !platform || !customerPlatformId || !text)
    return NextResponse.json({ ok: false, error: 'Missing shop, platform, customer or text' }, { status: 400 });
  if (!isDbConfigured())
    return NextResponse.json({ ok: false, demo: true, reason: 'demo_mode', error: 'Demo mode: no database configured, message not sent.' }, { status: 503 });
  const rate = checkRateLimits([
    { key: `channel-send:shop:${shopId}`, limit: 120, windowMs: 60 * 1000 },
  ]);
  if (!rate.ok) {
    return NextResponse.json({ ok: false, error: 'Too many messages. Slow down.' },
      { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } });
  }
  try {
    await requireShopMember(shopId);
  } catch (err) {
    if (err instanceof AuthError)
      return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    throw err;
  }
  const mapped = (platform === 'messenger' ? 'facebook' : platform) as ChannelPlatform;
  const result = await sendOutbound({ shopId, platform: mapped, customerId: customerPlatformId, text: String(text).slice(0, 4000) });
  return NextResponse.json(result, { status: result.ok ? 200 : 502 });
}
