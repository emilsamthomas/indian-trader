import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const traderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'indian-trader-order-test-'));
process.env.TRADER_DATA_DIR = traderDir;
process.env.SEBI_ALGO_SELF_CERTIFIED = 'true';

const [{ saveIntegrations }, { placeKiteOrderLive }] = await Promise.all([
  import('../server/configStore.mjs'),
  import('../server/providers.mjs'),
]);

test('adopts an accepted order after the POST transport times out without posting twice', async (t) => {
  saveIntegrations({
    kite: { api_key: 'test-api-key', access_token: 'test-access-token' },
    zero_ip: {
      enabled: true,
      proxy_url: 'https://proxy.invalid:8443',
      api_key: 'test-zero-ip-key',
      ipv6: '2001:db8::1',
    },
    compliance: { strategy_id: 'strategy-test' },
  });

  const database = new DatabaseSync(path.join(traderDir, 'state', 'trading.sqlite'));
  t.after(() => {
    try { database.close(); } catch {}
    try { fs.rmSync(traderDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch {}
  });
  const requests = [];
  let acceptedOrder;

  const transport = async (url, options = {}) => {
    const method = options.method || 'GET';
    requests.push({ url, method });

    if (method === 'POST') {
      const attempts = database.prepare(
        'SELECT client_order_id, status FROM order_attempts ORDER BY id'
      ).all();
      assert.equal(attempts.at(-1)?.status, 'PERSISTED');
      assert.match(attempts.at(-1)?.client_order_id || '', /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

      const form = options.body;
      assert.match(form.get('tag') || '', /^ce_[0-9a-f]{17}$/);
      assert.equal((form.get('tag') || '').length, 20);
      acceptedOrder = {
        order_id: 'accepted-order-1',
        tag: form.get('tag'),
        tradingsymbol: form.get('tradingsymbol'),
        transaction_type: form.get('transaction_type'),
        quantity: form.get('quantity'),
        order_type: form.get('order_type'),
        order_timestamp: new Date().toISOString(),
      };
      throw new Error('request timed out after server accepted the order');
    }

    return {
      status: 200,
      json: async () => ({ status: 'success', data: [acceptedOrder] }),
    };
  };

  const result = await placeKiteOrderLive({
    exchange: 'NSE',
    tradingsymbol: 'RELIANCE',
    transaction_type: 'BUY',
    quantity: 2,
    product: 'MIS',
    order_type: 'MARKET',
  }, transport);

  assert.equal(result.ok, true);
  assert.equal(result.recovered, true);
  assert.equal(result.order_id, 'accepted-order-1');
  assert.equal(requests.filter(({ method }) => method === 'POST').length, 1);
  assert.equal(requests.filter(({ method }) => method === 'GET').length, 1);

  const persistedAttempts = database.prepare(
    'SELECT client_order_id, status FROM order_attempts ORDER BY id'
  ).all();
  assert.deepEqual(persistedAttempts.map(({ status }) => status), [
    'PERSISTED',
    'OUTCOME_UNKNOWN',
    'RECOVERED',
  ]);
  assert.ok(persistedAttempts.every(({ client_order_id }) =>
    client_order_id === result.client_order_id
  ));
});
