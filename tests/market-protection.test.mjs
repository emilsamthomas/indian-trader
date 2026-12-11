import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const traderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'indian-trader-mp-'));
process.env.TRADER_DATA_DIR = traderDir;

const {
  buildKiteOrderForm,
  cancelKiteOrderAndVerify,
  MARKET_PROTECTION_PCT,
} = await import('../server/autopilot.mjs');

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

test('failed stop cancellation retries twice with 300ms backoff and requires CANCELLED status', async () => {
  const cancelCalls = [];
  const delays = [];
  const result = await cancelKiteOrderAndVerify(
    'stop-1',
    async (orderId) => {
      cancelCalls.push(orderId);
      return { ok: false };
    },
    async (orderId) => {
      assert.equal(orderId, 'stop-1');
      return { status: 'CANCELLED' };
    },
    async (ms) => delays.push(ms)
  );

  assert.deepEqual(cancelCalls, ['stop-1', 'stop-1', 'stop-1']);
  assert.deepEqual(delays, [300, 300]);
  assert.equal(result.ok, true);
  assert.equal(result.status, 'CANCELLED');
});

test('successful cancel response does not permit exit until broker confirms cancellation', async () => {
  let cancelCalls = 0;
  const result = await cancelKiteOrderAndVerify(
    'stop-2',
    async () => {
      cancelCalls += 1;
      return { ok: true };
    },
    async () => ({ status: 'OPEN' }),
    async () => assert.fail('successful cancellation should not be retried')
  );

  assert.equal(cancelCalls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'OPEN');
});
