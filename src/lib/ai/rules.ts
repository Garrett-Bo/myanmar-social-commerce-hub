import type { Product, Shop, TownshipDeliveryInfo } from '@/types';

/**
 * Rules-before-AI templates: zero-cost deterministic replies for the questions
 * that never need a model (greeting, a matched product's price/stock, a
 * matched township's delivery fee/COD, opening hours when configured).
 * Returns null when no rule confidently applies — the caller then uses the
 * AI provider, and finally the existing rule-engine fallback in gemini-agent.
 * Opening hours come from the shop's own opening_hours_text setting
 * (topic 40), falling back to the legacy SHOP_HOURS_MM env var. When
 * neither is set we never invent hours.
 */
export function matchRuleReply(opts: {
  normalizedInput: string;
  intent: string;
  shop: Shop;
  products: Product[];
  matchedProducts: Product[];
  matchedDelivery: TownshipDeliveryInfo | null;
  customerName?: string;
  isOrderIntent: boolean;
}): string | null {
  const { normalizedInput, intent, shop, matchedProducts, matchedDelivery } = opts;
  const lower = normalizedInput.toLowerCase();
  const name = opts.customerName || 'လူကြီးမင်း';

  const asksHours = /ဖွင့်ချိန်|ပိတ်ချိန်|opening hours|open.*time|ဘယ်ချိန်ဖွင့်/.test(lower);
  if (asksHours) {
    const hours = shop.openingHoursText?.trim() || process.env.SHOP_HOURS_MM?.trim();
    if (hours) return `မင်္ဂလာပါရှင့် ${name}။ ဆိုင်ဖွင့်ချိန်မှာ ${hours} ဖြစ်ပါတယ်ရှင့်။`;
    return null; // not configured: let AI/staff answer, do not invent
  }

  if (intent === 'greeting' && matchedProducts.length === 0 && !matchedDelivery && !opts.isOrderIntent) {
    return `မင်္ဂလာပါရှင့် ${name}။ ${shop.name} မှ ကြိုဆိုပါတယ်ရှင့်။ ဘာပစ္စည်းလေး ကြည့်ချင်ပါသလဲရှင့်? ဈေးနှုန်းနဲ့ မြို့နယ်ပို့ခလည်း မေးလို့ရပါတယ်ရှင့်။`;
  }

  const asksPrice = /ဈေး|price|ဘယ်လောက်|instock|in stock|လက်ကျန်|ရှိလား/.test(lower);
  if (asksPrice && matchedProducts.length > 0 && !opts.isOrderIntent) {
    const lines = matchedProducts.slice(0, 3).map((p) =>
      `- ${p.nameMm} (${p.nameEn}): ${p.priceMmk.toLocaleString()} ကျပ်` +
      (p.stockQuantity > 0 ? ` (လက်ကျန် ${p.stockQuantity} ခု)` : ' (လက်ကျန် ကုန်နေပါတယ်ရှင့်)'));
    let reply = `မင်္ဂလာပါရှင့် ${name}။\n${lines.join('\n')}`;
    if (matchedDelivery) {
      reply += `\n${matchedDelivery.nameMm} (${matchedDelivery.nameEn}) ပို့ခ ${matchedDelivery.standardFeeMmk.toLocaleString()} ကျပ်၊ ကြာချိန် ${matchedDelivery.estDays}၊ ` +
        (matchedDelivery.codAvailable ? 'အိမ်အရောက်ငွေချေ (COD) ရပါတယ်ရှင့်။' : 'KPay/WavePay ကြိုလွှဲရပါတယ်ရှင့် (COD မရပါ)။');
    }
    return reply;
  }

  const asksDelivery = /ပို့ခ|delivery|ပို့ဆောင်|ကားဂိတ်|ဘယ်နှစ်ရက်/.test(lower);
  if (asksDelivery && matchedDelivery && matchedProducts.length === 0 && !opts.isOrderIntent) {
    return `မင်္ဂလာပါရှင့် ${name}။ ${matchedDelivery.nameMm} (${matchedDelivery.nameEn}) မြို့နယ် ပို့ခ ${matchedDelivery.standardFeeMmk.toLocaleString()} ကျပ်၊ ` +
      `ကြာချိန် ${matchedDelivery.estDays} ခန့်၊ ` +
      (matchedDelivery.codAvailable ? 'အိမ်အရောက်ငွေချေ (COD) ရပါတယ်ရှင့်။' : 'KPay/WavePay ကြိုလွှဲစနစ်သာ ရပါတယ်ရှင့် (COD မရပါ)။');
  }

  return null;
}

/** Polite holding reply when the daily AI cap is reached (rule, zero cost). */
export function capHoldingReply(shopName: string): string {
  return `မင်္ဂလာပါရှင့်။ ${shopName} မှ မက်ဆေ့ချ်လက်ခံရရှိပါတယ်ရှင့်။ ဆိုင်တာဝန်ခံက အမြန်ဆုံး ပြန်လည်ဖြေကြားပေးပါမယ်ရှင့်။ ခဏစောင့်ပေးပါနော်။`;
}

/** Holding reply when the monthly AI allowance (incl. top-ups) is used up. */
export function allowanceExhaustedHoldingReply(shopName: string): string {
  return `မင်္ဂလာပါရှင့်။ ${shopName} ရဲ့ AI အကူအညီ ဒီလအတွက် အသုံးပြုခွင့် ပြည့်သွားပါပြီရှင့်။ ဆိုင်တာဝန်ခံက အမြန်ဆုံး ကိုယ်တိုင် ပြန်လည်ဖြေကြားပေးပါမယ်ရှင့်။ ခဏစောင့်ပေးပါနော်။`;
}

/** Holding reply when AI is paused (overdue past grace / cancelled). */
export function overdueHoldingReply(shopName: string): string {
  return `မင်္ဂလာပါရှင့်။ ${shopName} ရဲ့ AI အကူအညီ ခဏရပ်ထားပါတယ်ရှင့်။ ဆိုင်တာဝန်ခံက အမြန်ဆုံး ကိုယ်တိုင် ပြန်လည်ဖြေကြားပေးပါမယ်ရှင့်။ ခဏစောင့်ပေးပါနော်။`;
}
