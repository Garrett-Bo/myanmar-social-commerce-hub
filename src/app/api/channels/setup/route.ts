import { NextResponse } from 'next/server';
import { isDbConfigured } from '@/lib/db/postgres';
import { AuthError, requireShopOwner } from '@/lib/auth/require';
import { appUrl } from '@/lib/auth/email';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Channel setup help (20): webhook URLs to paste into each platform and
 * whether the server-side verify secrets are configured. Secret VALUES
 * are never returned — the owner copies the verify token from the host
 * env (FB_VERIFY_TOKEN / TIKTOK_VERIFY_TOKEN), not from this API.
 * Owner only, like other channel settings.
 */
export async function GET(request: Request) {
  const shopId = new URL(request.url).searchParams.get('shopId') ?? '';
  const base = appUrl();
  const payload = {
    baseUrl: base,
    channels: [
      {
        platform: 'facebook', label: 'Messenger (Facebook Page)',
        webhookUrl: `${base}/api/webhooks/facebook`,
        verifyTokenEnv: 'FB_VERIFY_TOKEN',
        verifyTokenConfigured: Boolean(process.env.FB_VERIFY_TOKEN),
        steps: [
          'In Meta for Developers, open your app > Messenger > Settings.',
          'Paste the webhook URL and the FB_VERIFY_TOKEN value from your host env as the verify token.',
          'Subscribe the Page to the messages field, then connect the Page in Settings.',
        ],
        warning: null as string | null,
      },
      {
        platform: 'tiktok', label: 'TikTok Shop',
        webhookUrl: `${base}/api/webhooks/tiktok`,
        verifyTokenEnv: 'TIKTOK_VERIFY_TOKEN',
        verifyTokenConfigured: Boolean(process.env.TIKTOK_VERIFY_TOKEN),
        steps: [
          'In TikTok Seller Center / partner app, set the webhook URL above.',
          'Use the TIKTOK_VERIFY_TOKEN value from your host env for the challenge check.',
        ],
        warning: 'TikTok does not allow sending replies with a pasted token — that needs an approved TikTok partner app. Until then, reply in TikTok Seller Center; inbound orders still land in ShweShop.',
      },
      {
        platform: 'viber', label: 'Viber',
        webhookUrl: null as string | null,
        verifyTokenEnv: null as string | null,
        verifyTokenConfigured: false,
        steps: [
          'Register a Viber Bot / Public Account for your shop with Viber.',
          'Connect it in Settings with the bot authentication token Viber issues.',
        ],
        warning: 'Viber sending needs the registered bot plus subscribed customers. Until that registration is verified, reply in the Viber app.',
      },
      {
        platform: 'telegram', label: 'Telegram',
        webhookUrl: `${base}/api/telegram`,
        verifyTokenEnv: null as string | null,
        verifyTokenConfigured: false,
        steps: [
          'Create a bot with BotFather and connect its token in Settings.',
          'Telegram alerts go to the chat id saved in Settings.',
        ],
        warning: null as string | null,
      },
    ],
  };
  if (!isDbConfigured()) return NextResponse.json({ demo: true, ...payload });
  try {
    await requireShopOwner(shopId);
    return NextResponse.json({ demo: false, ...payload });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error('[api/channels/setup]', err);
    return NextResponse.json({ error: 'Could not load channel setup.' }, { status: 500 });
  }
}
