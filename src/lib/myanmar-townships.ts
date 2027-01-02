/**
 * Myanmar Townships and Standard Delivery Matrix (Milestone 2 Specification)
 * Complete 58-entry verified township matrix + 3 highway express bus gate hubs.
 * Supports Yangon (Inner & Suburbs), Mandalay, Naypyitaw, Regional Major Cities, and Highway Express Bus Terminals.
 */

import { TownshipDeliveryInfo } from '@/types';

export type { TownshipDeliveryInfo };

import { MYANMAR_DELIVERY_MATRIX, TOWNSHIP_ALIASES } from './townships/data';

export { MYANMAR_DELIVERY_MATRIX };

/**
 * Pre-compiled, specificity-ordered lookup index to ensure longest / most specific match wins.
 */
interface SearchToken {
  pattern: string;
  item: TownshipDeliveryInfo;
}

const SEARCH_INDEX: SearchToken[] = (() => {
  const tokens: SearchToken[] = [];
  for (const item of MYANMAR_DELIVERY_MATRIX) {
    const rawAliases = TOWNSHIP_ALIASES[item.nameEn] || [];
    const patterns = new Set([
      item.nameMm,
      item.nameEn.toLowerCase(),
      ...rawAliases.map((a) => a.toLowerCase().trim()),
    ]);
    for (const p of patterns) {
      if (p) {
        tokens.push({ pattern: p, item });
      }
    }
  }
  // Sort descending by pattern length (longest / most specific match first)
  tokens.sort((a, b) => b.pattern.length - a.pattern.length);
  return tokens;
})();

/**
 * Enriches delivery object with backward-compatible PROJECT.md aliases.
 */
function enrichDeliveryInfo(entry: TownshipDeliveryInfo): TownshipDeliveryInfo {
  return {
    ...entry,
    townshipMm: entry.nameMm,
    townshipEn: entry.nameEn,
    feeMmk: entry.standardFeeMmk,
    isCodAvailable: entry.codAvailable,
    estimatedDays: entry.estDays,
  };
}

/**
 * Searches and finds delivery details for a given township or location query in Burmese or English.
 * Supports exact matches, alias matching, suffix/prefix stripping, and disambiguation.
 */
export function lookupTownshipDelivery(query: string): TownshipDeliveryInfo | null {
  if (!query || typeof query !== 'string') return null;
  const rawTrimmed = query.trim();
  const queryLower = rawTrimmed.toLowerCase();

  // Tier 1: Exact matches against name or aliases
  for (const entry of SEARCH_INDEX) {
    if (queryLower === entry.pattern || rawTrimmed === entry.pattern) {
      return enrichDeliveryInfo(entry.item);
    }
  }

  // Tier 2: Strip common prefixes and suffixes
  // First, strip common suffixes (e.g. "စမ်းချောင်းမြို့နယ်", "မော်လမြိုင်မြို့", "နေပြည်တော်မြို့")
  const suffixStripped = queryLower
    .replace(/\s*(မြို့နယ်|မြို့|township|tsp|city|ကားဂိတ်|ဂိတ်|bus gate|gate)$/gi, '')
    .trim();

  if (suffixStripped && suffixStripped !== queryLower) {
    for (const entry of SEARCH_INDEX) {
      if (suffixStripped === entry.pattern) {
        return enrichDeliveryInfo(entry.item);
      }
    }
  }

  // Next, strip metro prefixes (e.g. "Yangon Sanchaung", "ရန်ကုန် စမ်းချောင်း")
  const targetForPrefix = suffixStripped || queryLower;
  const prefixStripped = targetForPrefix
    .replace(/^(မန္တလေး|နေပြည်တော်|ရန်ကုန်|yangon|mandalay|naypyitaw)\s*/gi, '')
    .trim();

  if (prefixStripped) {
    if (prefixStripped !== queryLower) {
      for (const entry of SEARCH_INDEX) {
        if (prefixStripped === entry.pattern) {
          return enrichDeliveryInfo(entry.item);
        }
      }
    }
  } else {
    // Prefix stripping collapsed query to "" (pure metro name)
    const metroToken = queryLower.match(/^(မန္တလေး|နေပြည်တော်|ရန်ကုန်|yangon|mandalay|naypyitaw)/i)?.[0];
    if (metroToken) {
      for (const entry of SEARCH_INDEX) {
        if (metroToken === entry.pattern) {
          return enrichDeliveryInfo(entry.item);
        }
      }
      return null;
    }
  }

  // Tier 3: Substring pattern matching (longest pattern first)
  for (const entry of SEARCH_INDEX) {
    // Only match patterns of length >= 3 to prevent accidental single-char/noise matches
    if (entry.pattern.length >= 3) {
      if (queryLower.includes(entry.pattern) || rawTrimmed.includes(entry.pattern)) {
        return enrichDeliveryInfo(entry.item);
      }
    }
  }

  return null;
}

/**
 * Returns true if the queried location or township requires 100% prepaid payment (COD not available).
 * Yangon, Mandalay, and Naypyitaw return false (COD available).
 * Regional Major Cities and Highway Express Bus Gates return true (Prepaid only).
 */
export function isRegionalPrepaidOnly(query: string): boolean {
  if (!query || typeof query !== 'string') return false;

  const matched = lookupTownshipDelivery(query);
  if (matched) {
    return !matched.codAvailable;
  }

  const normalized = query.trim().toLowerCase();

  // Highway bus gate or regional cargo indicators ALWAYS require prepaid
  const regionalIndicators = [
    'ကားဂိတ်',
    'အဝေးပြေး',
    'ဂိတ်ချ',
    'တန်ဆာခ',
    'နယ်ဝေး',
    'နယ်စုံ',
    'highway',
    'express gate',
    'bus gate',
    'bus terminal',
    'prepaid only',
  ];

  if (regionalIndicators.some((k) => normalized.includes(k))) {
    return true;
  }

  // Pure metro region indicators (Yangon, Mandalay, Naypyitaw) support COD -> return false
  const metroIndicators = ['yangon', 'mandalay', 'naypyitaw', 'ရန်ကုန်', 'မန္တလေး', 'နေပြည်တော်'];
  if (metroIndicators.some((k) => normalized.includes(k))) {
    return false;
  }

  return false;
}
