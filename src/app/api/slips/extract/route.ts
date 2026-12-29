import { NextRequest, NextResponse } from 'next/server';
import { requireShopMember } from '@/lib/supabase/require-shop-member';
import { extractSlipWithVision, getAiProviderConfig } from '@/lib/ai/provider';
import { matchSlipAmount } from '@/lib/data/slips';
import { logAiUsage } from '@/lib/admin';

/**
 * POST /api/slips/extract { shopId, imageBase64, mimeType, orderTotalMmk? }
 * Env-gated AI vision for KPay/WavePay slips. NEVER breaks the flow:
 * unconfigured provider / demo mode / extraction failure all return 200 with
 * { configured, extracted: null } so the UI falls back to manual entry.
 * The image is processed in-memory only; nothing is stored (bucket TODO).
 */
const MAX_BASE64_CHARS = 6_000_000; // ~4.5MB image

export async function POST(req: NextRequest) {
  try {
    const { shopId, imageBase64, mimeType, orderTotalMmk } = await req.json();
    const cfg = getAiProviderConfig();
    const supabaseConfigured = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);

    if (!cfg.configured) {
      return NextResponse.json({ configured: false, provider: cfg.provider, extracted: null,
        message: 'AI slip reading is not configured (set AI_PROVIDER + provider API key). Enter the slip details manually.' });
    }
    if (!supabaseConfigured) {
      return NextResponse.json({ configured: false, provider: cfg.provider, extracted: null,
        message: 'Demo mode: AI slip reading needs Supabase + a signed-in shop member. Enter details manually.' });
    }
    const member = shopId ? await requireShopMember(shopId) : null;
    if (!member) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    if (typeof imageBase64 !== 'string' || !imageBase64 || imageBase64.length > MAX_BASE64_CHARS) {
      return NextResponse.json({ error: 'Image missing or too large (max ~4.5MB)' }, { status: 400 });
    }
    if (typeof mimeType !== 'string' || !mimeType.startsWith('image/')) {
      return NextResponse.json({ error: 'mimeType must be an image type' }, { status: 400 });
    }

    const result = await extractSlipWithVision(imageBase64, mimeType);
    if (!result) {
      return NextResponse.json({ configured: true, provider: cfg.provider, extracted: null,
        message: 'Could not read this slip automatically. Enter the details manually.' });
    }
    void logAiUsage(shopId, result.meta.provider, result.meta.model,
      result.meta.inputTokens, result.meta.outputTokens, result.meta.costMmk, 'slip_vision');
    return NextResponse.json({
      configured: true, provider: cfg.provider, model: cfg.model,
      extracted: result.extraction,
      matchStatus: matchSlipAmount(result.extraction.amountMmk, Number(orderTotalMmk) || null),
    });
  } catch (err) {
    console.error('Slip extract error:', err);
    return NextResponse.json({ configured: true, extracted: null,
      message: 'Slip reading failed. Enter the details manually.' });
  }
}
