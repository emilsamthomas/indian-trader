import test from 'node:test';
import assert from 'node:assert/strict';
import { buildKiteOrderForm, MARKET_PROTECTION_PCT } from '../server/autopilot.mjs';

const orderDetails = {
  symbol: 'RELIANCE',
  transactionType: 'BUY',
  qty: 10,
  strategyId: 'test-strategy',
};

test('Kite MARKET orders include non-zero market protection and SL orders omit it', () => {
  const marketOrder = buildKiteOrderForm({ ...orderDetails, orderType: 'MARKET' });
  const slOrder = buildKiteOrderForm({
    ...orderDetails,
    orderType: 'SL',
    price: 99,
    triggerPrice: 100,
  });

  assert.equal(Number(marketOrder.get('market_protection')), MARKET_PROTECTION_PCT);
  assert.ok(Number(marketOrder.get('market_protection')) > 0);
  assert.equal(slOrder.has('market_protection'), false);
});
