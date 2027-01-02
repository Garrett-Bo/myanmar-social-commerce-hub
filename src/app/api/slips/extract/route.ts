import { NextRequest, NextResponse } from 'next/server';
import { tryRequireShopMember } from '@/lib/auth/require';
import { isDbConfigured } from '@/lib/db/postgres';
import { extractSlipWithVision, getAiProviderConfig } from '@/lib/ai/provider';
import { matchSlipAmount } from '@/lib/data/slips';
import { releaseAiReservation, reserveSlipVision } from '@/lib/ai/allowance';
import { logAiUsageStrict } from '@/lib/ai/usage';
import { checkRateLimits } from '@/lib/auth/rate-limit';
import { readJsonOrNull } from '@/lib/http/request';

/**
 * POST /api/slips/extract { shopId, imageBase64, mimeType, orderTotalMmk? }
 * AI vision for KPay/WavePay slips. The image is processed in-memory
 * only and NEVER stored (extracted data only, by design).
 *
 * Cost control: slip vision is counted and capped like AI replies —
 * entitled subscription required, daily cap counts ai + slip_vision,
 * monthly slip cap (SLIP_VISION_MONTHLY_CAP, default 200), per-shop
 * rate limit, reservation against concurrent calls, and every provider
 * attempt is logged (awaited) as source='slip_vision'. Unconfigured /
 * capped / failed extraction returns extracted:null for manual entry.
 */
const MAX_BASE64_CHARS = 6_000_000; // ~4.5MB image

export async function POST(req: NextRequest) {
  let reservationId: string | null = null;
  try {
    const body = await readJsonOrNull(req, 7 * 1024 * 1024);
    if (!body) {
      return NextResponse.json({ error: 'Image missing or too large (max ~4.5MB)' },
        { status: 413 });
    }
    const { shopId, imageBase64, mimeType, orderTotalMmk } = body as {
      shopId?: string; imageBase64?: string; mimeType?: string;
      orderTotalMmk?: number;
    };
    const cfg = getAiProviderConfig();
    if (!cfg.configured) {
      return NextResponse.json({ configured: false, provider: cfg.provider, extracted: null,
        message: 'AI slip reading is not configured (set AI_PROVIDER + provider API key). Enter the slip details manually.' });
    }
    if (!isDbConfigured()) {
      return NextResponse.json({ configured: false, provider: cfg.provider, extracted: null,
        message: 'Demo mode: AI slip reading needs a configured database + a signed-in shop member. Enter details manually.' });
    }
    const member = shopId ? await tryRequireShopMember(shopId) : null;
    if (!member || !shopId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const rate = checkRateLimits([
      { key: `slip-extract:shop:${shopId}`, limit: 30, windowMs: 60 * 60 * 1000 },
      { key: `slip-extract:user:${member.user.id}`, limit: 30, windowMs: 60 * 60 * 1000 },
    ]);
    if (!rate.ok) {
      return NextResponse.json({ configured: true, extracted: null,
        message: 'Too many slip reads. Enter the details manually or try again later.' },
        { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } });
    }
    if (typeof imageBase64 !== 'string' || !imageBase64
        || imageBase64.length > MAX_BASE64_CHARS) {
      return NextResponse.json({ error: 'Image missing or too large (max ~4.5MB)' },
        { status: 400 });
    }
    if (typeof mimeType !== 'string' || !mimeType.startsWith('image/')) {
      return NextResponse.json({ error: 'mimeType must be an image type' }, { status: 400 });
    }

    const gate = await reserveSlipVision(shopId);
    reservationId = gate.reservationId;
    if (!gate.allowed) {
      return NextResponse.json({ configured: true, provider: cfg.provider, extracted: null,
        capped: true, reason: gate.reason,
        message: 'AI slip reading is paused for this shop (plan or usage cap). Enter the details manually.' });
    }

    const result = await extractSlipWithVision(imageBase64, mimeType);
    // Count every provider attempt, success or failure, awaited.
    await logAiUsageStrict(
      shopId,
      result?.meta.provider ?? cfg.provider,
      result?.meta.model ?? cfg.model,
      result?.meta.inputTokens ?? 0,
      result?.meta.outputTokens ?? 0,
      result?.meta.costMmk ?? 0,
      'slip_vision',
    );
    if (!result) {
      return NextResponse.json({ configured: true, provider: cfg.provider, extracted: null,
        message: 'Could not read this slip automatically. Enter the details manually.' });
    }
    return NextResponse.json({
      configured: true, provider: cfg.provider, model: cfg.model,
      extracted: result.extraction,
      matchStatus: matchSlipAmount(result.extraction.amountMmk, Number(orderTotalMmk) || null),
    });
  } catch (err) {
    console.error('Slip extract error:', err);
    return NextResponse.json({ configured: true, extracted: null,
      message: 'Slip reading failed. Enter the details manually.' });
  } finally {
    await releaseAiReservation(reservationId);
  }
}
