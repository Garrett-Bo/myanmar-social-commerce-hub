/**
 * Formatting + checkout-extraction helpers split out of gemini-agent.ts
 * (topic 36). Pure functions, no behaviour change; gemini-agent.ts
 * re-exports these so existing imports keep working.
 */
import { convertBurmeseDigits, normalizeMyanmarPhone } from '../burmese-converter';
import { isRegionalPrepaidOnly } from '../myanmar-townships';
import type { Order, PaymentMethod, Shop, TownshipDeliveryInfo } from '@/types';

/**
 * 3. Formatting Helpers
 */
export function formatProductPriceMmk(priceMmk: number): string {
  return `${priceMmk.toLocaleString()} MMK`;
}

export function formatStockStatus(stockQuantity: number): string {
  return stockQuantity > 0
    ? `✅ In-stock (${stockQuantity} ခုကျန်)`
    : `❌ လက်ရှိ ပစ္စည်းပြတ်နေပါသည် (Out of stock)`;
}

export function formatOrderVoucher(
  order: Partial<Order>,
  shop: Shop,
  delivery?: TownshipDeliveryInfo | null
): string {
  const lines: string[] = [];
  lines.push('🧾 *အော်ဒါဘောက်ချာ (Order Voucher)*');
  lines.push('━━━━━━━━━━━━━━━━━━━━');
  lines.push(`🛒 *ဆိုင်အမည်:* ${shop.name}`);
  lines.push(`🆔 *ဘောက်ချာအမှတ်:* \`${order.id || '-'}\``);
  lines.push(`👤 *ဝယ်သူအမည်:* ${order.customerName || 'Customer'}`);
  lines.push(`📞 *ဖုန်းနံပါတ်:* ${order.customerPhone || '-'}`);
  lines.push(
    `📍 *ပို့ဆောင်မည့်လိပ်စာ:* ${order.fullAddress || '-'}${order.township ? ` (${order.township})` : ''}`
  );
  lines.push('');
  lines.push('📦 *မှာယူထားသော ပစ္စည်းများ:*');

  const burmeseNumerals = ['၁', '၂', '၃', '၄', '၅', '၆', '၇', '၈', '၉', '၁၀'];
  if (order.items && order.items.length > 0) {
    order.items.forEach((item, idx) => {
      const itemTotal = (item.quantity * item.priceMmk).toLocaleString();
      const unitPrice = item.priceMmk.toLocaleString();
      const numLabel = burmeseNumerals[idx] || (idx + 1).toString();
      lines.push(`  ${numLabel}။ ${item.name} x ${item.quantity} = ${itemTotal} ကျပ် (${unitPrice} ကျပ်/ခု)`);
    });
  }

  lines.push('');
  lines.push(`💰 *ပစ္စည်းကျသင့်ငွေ:* ${(order.subtotalMmk || 0).toLocaleString()} ကျပ်`);

  const estDays = delivery?.estDays ? ` (${delivery.estDays})` : '';
  const feeStr = (order.deliveryFeeMmk || 0).toLocaleString();
  lines.push(`🚚 *ပို့ဆောင်ခ${order.township ? ` (${order.township}${estDays})` : ''}:* ${feeStr} ကျပ်`);
  lines.push(`💵 *စုစုပေါင်း ကျသင့်ငွေ:* *${(order.totalMmk || 0).toLocaleString()} ကျပ်*`);

  let paymentLabel = 'အိမ်အရောက်ငွေချေ (Cash on Delivery)';
  if (order.paymentMethod === 'kpay') {
    paymentLabel = `KBZPay ကြိုလွှဲ (${shop.kpayNumber || '-'} - ${shop.kpayName || '-'})`;
  } else if (order.paymentMethod === 'wavepay') {
    paymentLabel = `WavePay ကြိုလွှဲ (${shop.waveNumber || '-'} - ${shop.waveName || '-'})`;
  }
  lines.push(`💳 *ငွေချေစနစ်:* ${paymentLabel}`);
  lines.push('━━━━━━━━━━━━━━━━━━━━');

  if (order.paymentMethod === 'kpay' || order.paymentMethod === 'wavepay') {
    lines.push('⚠️ _ငွေလွှဲပြီးပါက ငွေလွှဲပြေစာ (Screenshot/Slip) လေး ပို့ပေးပါရှင့်။_');
  }

  lines.push('ကျေးဇူးပြု၍ အော်ဒါအသေးစိတ်လေး စစ်ဆေးပေးပါရှင့်။');
  lines.push('အားပေးမှုကို အထူးပင် ကျေးဇူးတင်ရှိပါသည်ရှင့် 🙏🌸');

  return lines.join('\n');
}

export function formatMissingAttributesPrompt(
  missing: ('product' | 'name' | 'phone' | 'township' | 'payment')[],
  shop: Shop,
  delivery: TownshipDeliveryInfo | null,
  customerName?: string
): string {
  let text = `မင်္ဂလာပါရှင့် ${customerName && customerName !== 'Customer' ? customerName + ' ' : ''}🌸\n`;
  text += `အော်ဒါအတည်ပြုနိုင်ရန်အတွက် အောက်ပါ အချက်အလက်လေးများ ပို့ပေးပါရှင့် -\n\n`;

  const burmeseNumerals = ['၁', '၂', '၃', '၄', '၅'];
  let idx = 0;
  for (const m of missing) {
    const num = burmeseNumerals[idx] || (idx + 1).toString();
    if (m === 'product') text += `${num}။ မှာယူလိုသည့် ပစ္စည်းအမည် နှင့် အရေအတွက်\n`;
    if (m === 'name') text += `${num}။ လက်ခံမည့် အမည်\n`;
    if (m === 'phone') text += `${num}။ ဆက်သွယ်ရမည့် ဖုန်းနံပါတ် (09-xxx)\n`;
    if (m === 'township') text += `${num}။ ပို့ဆောင်ပေးရမည့် မြို့နယ် နှင့် အသေးစိတ်လိပ်စာ\n`;
    if (m === 'payment') {
      const isPrepaid = delivery ? isRegionalPrepaidOnly(delivery.nameEn) : false;
      if (isPrepaid) {
        text += `${num}။ ငွေချေနည်းလမ်း (KPay သို့မဟုတ် WavePay ကြိုလွှဲစနစ်)\n`;
      } else {
        text += `${num}။ ငွေချေနည်းလမ်း (KPay / WavePay / အိမ်အရောက်ငွေချေ COD)\n`;
      }
    }
    idx++;
  }

  if (missing.includes('payment') && shop.kpayNumber) {
    text += `\n(KPay ဖြင့်လွှဲယူလိုပါက KPay: ${shop.kpayNumber} - ${shop.kpayName} သို့ လွှဲပြီး ပြေစာလေး ပို့ပေးထားလို့ရပါတယ်ရှင့် 💕)`;
  }

  return text;
}

/**
 * 4. 5-Attribute Conversational Checkout Extraction Helpers
 */
const BURMESE_NUMBER_WORDS: Record<string, number> = {
  'တစ်': 1, 'တ': 1, 'နှစ်': 2, 'နှ': 2, 'သုံး': 3, 'လေး': 4,
  'ငါး': 5, 'ခြောက်': 6, 'ခုနစ်': 7, 'ခုန်': 7, 'ရှစ်': 8, 'ကိုး': 9, 'ဆယ်': 10,
};

export function extractQuantity(text: string, productKeyword?: string): number {
  // Strip phone numbers first to avoid numeric confusion
  const withoutPhone = text.replace(/(?:\+?95\s*0?9|0095\s*9|09|9)[0-9\s.-]{7,15}/g, '');
  const converted = convertBurmeseDigits(withoutPhone);

  // Pattern A: Burmese word numbers + classifier
  const wordMatch = converted.match(
    /(တစ်|တ|နှစ်|နှ|သုံး|လေး|ငါး|ခြောက်|ခုနစ်|ခုန်|ရှစ်|ကိုး|ဆယ်)\s*(?:ဘူး|ခု|ထည်|စုံ|စောင်|ချောင်း|လုံး|ကတ်)/
  );
  if (wordMatch && BURMESE_NUMBER_WORDS[wordMatch[1]]) {
    return BURMESE_NUMBER_WORDS[wordMatch[1]];
  }

  // Pattern B: Digits + classifier (e.g. "2 ဘူး", "3 ခု", "5 ထည်", "2 pcs")
  const digitClassifierMatch = converted.match(
    /(\d+)\s*(?:ဘူး|ခု|ထည်|စုံ|စောင်|ချောင်း|လုံး|ကတ်|pcs?|items?|pack|box)/i
  );
  if (digitClassifierMatch) {
    const qty = parseInt(digitClassifierMatch[1], 10);
    if (!isNaN(qty) && qty > 0 && qty < 1000) return qty;
  }

  // Pattern C: Product keyword + digit or digit + product keyword
  if (productKeyword) {
    const kwRegex = new RegExp(`(?:${productKeyword}\\s*(\\d+)|(\\d+)\\s*${productKeyword})`, 'i');
    const kwMatch = converted.match(kwRegex);
    if (kwMatch) {
      const qty = parseInt(kwMatch[1] || kwMatch[2], 10);
      if (!isNaN(qty) && qty > 0 && qty < 1000) return qty;
    }
  }

  // Default quantity = 1
  return 1;
}

export function extractCustomerName(text: string, defaultName?: string): string {
  const nameRegex = /(?:အမည်|နာမည်|လက်ခံသူ|Name)\s*[:：\-—]?\s*([A-Za-z\u1000-\u104F\s]+?)(?:[,\n၊။]|$)/i;
  const match = text.match(nameRegex);
  if (match && match[1].trim().length > 1) {
    let raw = match[1].trim();
    // Strip trailing polite Burmese particles: ပါ, ရှင့်, ခင်ဗျာ, နော်
    raw = raw.replace(/\s*(?:ပါ|ရှင့်|ခင်ဗျာ|နော်)+$/g, '').trim();
    if (raw.length > 1) return raw;
  }
  return defaultName || 'Customer';
}

export function extractCustomerPhone(text: string): string | undefined {
  const converted = convertBurmeseDigits(text);
  const phoneRegex = /(?:\+?95\s*0?9|0095\s*9|09|9)[0-9\s.-]{7,15}/;
  const match = converted.match(phoneRegex);
  if (match) {
    const normalized = normalizeMyanmarPhone(match[0]);
    if (normalized) return normalized;
  }
  return undefined;
}

export function extractPaymentMethod(
  text: string,
  deliveryInfo: TownshipDeliveryInfo | null
): { paymentMethod?: PaymentMethod; isPrepaidViolation: boolean } {
  const lower = text.toLowerCase();
  let paymentMethod: PaymentMethod | undefined = undefined;
  let isPrepaidViolation = false;

  if (
    lower.includes('kpay') ||
    lower.includes('kbzpay') ||
    lower.includes('ကေပေး') ||
    lower.includes('ကေဖေ')
  ) {
    paymentMethod = 'kpay';
  } else if (
    lower.includes('wavepay') ||
    lower.includes('wave pay') ||
    lower.includes('wave') ||
    lower.includes('ဝေ့ပေး') ||
    lower.includes('ဝေ့ဖေ')
  ) {
    paymentMethod = 'wavepay';
  } else if (
    lower.includes('cod') ||
    lower.includes('cash on delivery') ||
    lower.includes('အိမ်ရောက်ငွေချေ') ||
    lower.includes('အိမ်အရောက်ငွေချေ') ||
    lower.includes('ပစ္စည်းရောက်မှငွေချေ') ||
    lower.includes('ပစ္စည်းရောက်မှငွေရှင်း')
  ) {
    const isPrepaid = deliveryInfo
      ? isRegionalPrepaidOnly(deliveryInfo.nameEn)
      : isRegionalPrepaidOnly(text);
    if (isPrepaid) {
      isPrepaidViolation = true;
      paymentMethod = undefined; // Reject COD for regional cities and highway bus gates
    } else {
      paymentMethod = 'cod';
    }
  }

  return { paymentMethod, isPrepaidViolation };
}

export function extractFullAddress(text: string, deliveryInfo: TownshipDeliveryInfo | null): string {
  const addressRegex = /(?:လိပ်စာ|အိမ်လိပ်စာ|Address)\s*[:：\-—]?\s*([^\n,၊]+)/i;
  const match = text.match(addressRegex);
  if (match && match[1].trim()) {
    return match[1].trim();
  }
  return deliveryInfo ? `${deliveryInfo.nameMm}မြို့နယ်` : '';
}
