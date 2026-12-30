import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { sendOutbound } from '@/lib/channels/send';
export async function POST(req: NextRequest) {
  const { shopId, platform, customerPlatformId, text } = await req.json().catch(() => ({}));
  if (!shopId || !platform || !customerPlatformId || !text)
    return NextResponse.json({ ok: false, error: 'Missing shop, platform, customer or text' }, { status: 400 });
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: 'Sign in required' }, { status: 401 });
  const { data: member } = await supabase.from('shop_members').select('role')
    .eq('shop_id', shopId).eq('user_id', user.id).maybeSingle();
  if (!member) return NextResponse.json({ ok: false, error: 'Not a member of this shop' }, { status: 403 });
  const mapped = platform === 'messenger' ? 'facebook' : platform;
  const result = await sendOutbound({ shopId, platform: mapped, customerId: customerPlatformId, text });
  return NextResponse.json(result, { status: result.ok ? 200 : 502 });
}
