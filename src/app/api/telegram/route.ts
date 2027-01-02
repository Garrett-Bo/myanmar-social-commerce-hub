import { NextRequest, NextResponse } from 'next/server';
import { sendTelegramOrderNotification } from '@/lib/telegram';
import { INITIAL_SHOP } from '@/lib/store';
import { AuthError, requireShopMember } from '@/lib/auth/require';
import { demoModeAllowed, isDbConfigured, queryOne } from '@/lib/db/postgres';
import { decryptSecret } from '@/lib/channels/secret-crypto';
import { readJsonOrNull } from '@/lib/http/request';
import type { Order, Shop } from '@/types';

/**
 * Order alert to the shop's Telegram chat.
 * Real mode: caller must be a shop member, and the bot token / chat id are
 * loaded from the shop row server-side — a client-supplied shop object
 * (and any token inside it) is never trusted. The order must belong to
 * that shop. Demo mode (no DATABASE_URL): mock shop, labelled demo.
 */
export async function POST(req: NextRequest) {
  try {
    const { order, shopId } = ((await readJsonOrNull(req, 64 * 1024)) ?? {}) as {
      order: Order;
      shopId?: string;
      shop?: { id?: string };
    };
    if (!order) return NextResponse.json({ success: false, error: 'order is required' }, { status: 400 });

    if (!isDbConfigured()) {
      if (!demoModeAllowed()) {
        return NextResponse.json({ success: false, error: 'Server is not configured.' }, { status: 503 });
      }
      const success = await sendTelegramOrderNotification(order, INITIAL_SHOP);
      return NextResponse.json({ success, demo: true });
    }

    const resolvedShopId = shopId ?? order.shopId;
    if (!resolvedShopId)
      return NextResponse.json({ success: false, error: 'shopId is required' }, { status: 400 });
    try {
      await requireShopMember(resolvedShopId);
    } catch (err) {
      if (err instanceof AuthError)
        return NextResponse.json({ success: false, error: err.message }, { status: err.status });
      throw err;
    }
    if (order.shopId && order.shopId !== resolvedShopId)
      return NextResponse.json({ success: false, error: 'Order does not belong to this shop' }, { status: 403 });

    const row = await queryOne<{
      id: string; name: string; owner_email: string;
      telegram_chat_id: string | null; telegram_bot_token: string | null;
    }>(
      `SELECT id, name, owner_email, telegram_chat_id, telegram_bot_token
         FROM shops WHERE id = $1`,
      [resolvedShopId],
    );
    if (!row) return NextResponse.json({ success: false, error: 'Shop not found' }, { status: 404 });
    const shop: Shop = {
      id: row.id, name: row.name, ownerEmail: row.owner_email,
      telegramChatId: row.telegram_chat_id ?? undefined,
      telegramBotToken: decryptSecret(row.telegram_bot_token) ?? undefined,
    };
    const success = await sendTelegramOrderNotification(order, shop);
    return NextResponse.json({ success });
  } catch (err) {
    console.error('Telegram API Error:', err);
    return NextResponse.json({ error: 'Failed to send alert' }, { status: 500 });
  }
}
