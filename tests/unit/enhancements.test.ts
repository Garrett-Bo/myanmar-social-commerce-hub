import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  bulkStatusAllowed, canTransitionOrder, csvCell, isLowStock,
  normalizeTags, onboardingProgress, orderStatusNeedsOwner, pageMeta,
  matchSlipAmount, parsePageParams, percentChange, slipBalance, toCsv,
} from '../../src/lib/enhancements';
import {
  PRICING, aiAllowance, calculateMonthly, expectedBillingAmount,
  validateBillingAmount,
} from '../../src/lib/pricing';

describe('pricing (unchanged accepted prices)', () => {
  it('base + included TikTok/Viber + 500 AI replies', () => {
    assert.equal(PRICING.baseMonthly, 30_000);
    assert.equal(PRICING.baseAnnual, 300_000);
    assert.equal(PRICING.includedAiRepliesPerMonth, 500);
    assert.equal(calculateMonthly({
      cycle: 'monthly', baseIncludedChannel: 'tiktok',
      connections: ['tiktok'], seats: 1,
    }).total, 30_000);
    assert.equal(calculateMonthly({
      cycle: 'monthly', baseIncludedChannel: 'tiktok',
      connections: ['tiktok', 'messenger'], seats: 2,
    }).total, 45_000);
  });
  it('allowance = 500 + top-ups, never negative remaining', () => {
    assert.deepEqual(aiAllowance(120, 500), { total: 1000, used: 120, remaining: 880 });
    assert.equal(aiAllowance(9999, 0).remaining, 0);
  });
  it('billing validation is exact-amount', () => {
    assert.equal(validateBillingAmount('monthly', 30_000).ok, true);
    assert.equal(validateBillingAmount('monthly', 29_999).ok, false);
    assert.equal(validateBillingAmount('ai_topup', 20_000).ok, true);
    assert.equal(validateBillingAmount('ai_topup', 15_000).ok, false);
    assert.equal(expectedBillingAmount('extra_seat').expectedAmount, 5_000);
    assert.equal(expectedBillingAmount('extra_connection').expectedAmount, 10_000);
    assert.equal(
      expectedBillingAmount('annual', { paidConnections: 2, paidSeats: 2 }).expectedAmount,
      300_000 + 100_000 + 50_000);
  });
});

describe('slips', () => {
  it('exact match only', () => {
    assert.equal(matchSlipAmount(35_500, 35_500), 'matched');
    assert.equal(matchSlipAmount(35_000, 35_500), 'mismatch');
    assert.equal(matchSlipAmount(null, 35_500), 'manual_review');
  });
  it('partial payment leaves balance due; pending does not count', () => {
    const b = slipBalance(50_000, [
      { amountMmk: 20_000, status: 'confirmed' },
      { amountMmk: 30_000, status: 'pending' },
      { amountMmk: 99_000, status: 'rejected' },
    ]);
    assert.equal(b.state, 'partial');
    assert.equal(b.balanceDueMmk, 30_000);
    assert.equal(b.pendingMmk, 30_000);
  });
  it('overpayment is flagged, split payments can complete', () => {
    assert.equal(slipBalance(50_000, [
      { amountMmk: 20_000, status: 'confirmed' },
      { amountMmk: 30_000, status: 'confirmed' },
    ]).state, 'paid');
    const over = slipBalance(50_000, [{ amountMmk: 55_000, status: 'confirmed' }]);
    assert.equal(over.state, 'overpaid');
    assert.equal(over.overpaidMmk, 5_000);
  });
});

describe('orders lifecycle', () => {
  it('transition graph', () => {
    assert.equal(canTransitionOrder('confirmed', 'shipped'), true);
    assert.equal(canTransitionOrder('shipped', 'delivered'), true);
    assert.equal(canTransitionOrder('delivered', 'returned'), true);
    assert.equal(canTransitionOrder('pending_slip', 'delivered'), false);
    assert.equal(canTransitionOrder('cancelled', 'confirmed'), false);
    assert.equal(canTransitionOrder('shipped', 'cancelled'), false);
  });
  it('owner-only money decisions; bulk is shipped/delivered only', () => {
    assert.equal(orderStatusNeedsOwner('confirmed'), true);
    assert.equal(orderStatusNeedsOwner('cancelled'), true);
    assert.equal(orderStatusNeedsOwner('returned'), true);
    assert.equal(orderStatusNeedsOwner('delivered'), false);
    assert.equal(bulkStatusAllowed('shipped'), true);
    assert.equal(bulkStatusAllowed('confirmed'), false);
  });
});

describe('pagination + csv', () => {
  it('clamps limit/offset', () => {
    assert.deepEqual(parsePageParams(new URLSearchParams('limit=9999&offset=-3')),
      { limit: 200, offset: 0 });
    assert.deepEqual(parsePageParams(new URLSearchParams('')), { limit: 50, offset: 0 });
    assert.equal(pageMeta(120, { limit: 50, offset: 50 }).hasMore, true);
    assert.equal(pageMeta(120, { limit: 50, offset: 100 }).nextOffset, null);
  });
  it('csv quoting + formula injection guard', () => {
    assert.equal(csvCell('a,b'), '"a,b"');
    assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
    assert.equal(toCsv(['a'], [['x"y']]), 'a\r\n"x""y"\r\n');
  });
});

describe('onboarding / analytics / catalog helpers', () => {
  it('checklist progress', () => {
    const p = onboardingProgress({
      hasCatalog: true, hasDelivery: true, hasChannel: false,
      hasPayment: true, hasTestOrder: false });
    assert.equal(p.done, 3);
    assert.equal(p.complete, false);
  });
  it('percent change handles zero previous', () => {
    assert.equal(percentChange(150, 100), 50);
    assert.equal(percentChange(10, 0), null);
    assert.equal(percentChange(0, 0), 0);
  });
  it('low stock + tags', () => {
    assert.equal(isLowStock(5, 5), true);
    assert.equal(isLowStock(6, 5), false);
    assert.equal(isLowStock(0, 5, true), false);
    assert.deepEqual(normalizeTags('VIP, vip, COD ok'), ['VIP', 'COD ok']);
  });
});
