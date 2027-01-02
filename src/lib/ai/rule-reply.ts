import { normalizeBurmese } from '@/lib/burmese-converter';
import { classifyBurmeseIntent, matchCatalogProducts } from '@/lib/gemini-agent';
import { matchRuleReply } from '@/lib/ai/rules';
import { lookupTownshipDelivery } from '@/lib/myanmar-townships';
import type { Product, Shop } from '@/types';

/**
 * Rules-before-AI reply attempt for when AI spend is blocked (monthly
 * allowance exhausted, overdue past grace, daily cap).
 *
 * Decision: zero-cost rule replies (greeting, matched product price/stock,
 * matched township delivery/COD, configured opening hours) stay allowed
 * while AI is paused and do NOT count against the monthly allowance —
 * they cost nothing and keep basic selling working. Callers log them as
 * source='rule' (never counted; only source='ai' consumes allowance).
 *
 * This deliberately does not call processCustomerMessage: that path can
 * spend on a provider and finalise orders. Matching here is the simple
 * direct match (no conversation-history/draft product fallback), so a
 * message the agent would have answered from history may get the holding
 * reply instead — acceptable while AI is blocked. Order-intent messages
 * never get a rule reply here, so checkout is never faked while paused.
 */
export function tryRuleReply(opts: {
  message: string;
  shop: Shop;
  products: Product[];
  customerName?: string;
}): string | null {
  const normalizedInput = normalizeBurmese(opts.message);
  const { intent } = classifyBurmeseIntent(opts.message);
  const isOrderIntent = intent === 'order_intent' || intent === 'checkout_info';
  if (isOrderIntent) return null;
  return matchRuleReply({
    normalizedInput,
    intent,
    shop: opts.shop,
    products: opts.products,
    matchedProducts: matchCatalogProducts(opts.message, opts.products),
    matchedDelivery: lookupTownshipDelivery(normalizedInput),
    customerName: opts.customerName,
    isOrderIntent,
  });
}
