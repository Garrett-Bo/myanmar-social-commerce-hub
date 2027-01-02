import { NextRequest, NextResponse } from 'next/server';
import { AuthError, requireShopMember } from '@/lib/auth/require';
import { isDbConfigured } from '@/lib/db/postgres';
import { sendOutbound, type ChannelPlatform } from '@/lib/channels/send';

export async function POST(req: NextRequest) {
  const { shopId, platform, customerPlatformId, text } = await req.json().catch(() => ({}));
  if (!shopId || !platform || !customerPlatformId || !text)
    return NextResponse.json({ ok: false, error: 'Missing shop, platform, customer or text' }, { status: 400 });
  if (!isDbConfigured())
    return NextResponse.json({ ok: false, demo: true, reason: 'demo_mode', error: 'Demo mode: no database configured, message not sent.' }, { status: 503 });
  try {
    await requireShopMember(shopId);
  } catch (err) {
    if (err instanceof AuthError)
      return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    throw err;
  }
  const mapped = (platform === 'messenger' ? 'facebook' : platform) as ChannelPlatform;
  const result = await sendOutbound({ shopId, platform: mapped, customerId: customerPlatformId, text });
  return NextResponse.json(result, { status: result.ok ? 200 : 502 });
}
