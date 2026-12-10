import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const traderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'indian-trader-hardening-'));
process.env.TRADER_DATA_DIR = traderDir;

const [
  { autopilotDaemon, buildKiteOrderTag, repairProtection },
  { saveIntegrations },
  { sizeAndValidateSignal },
  { createApiAuthMiddleware },
  { ALL_STRATEGIES },
] = await Promise.all([
  import('../server/autopilot.mjs'),
  import('../server/configStore.mjs'),
  import('../server/riskController.mjs'),
  import('../server.mjs'),
  import('../server/strategyEngine.mjs'),
]);

test('Prompt 1: live position closed while Kite token is missing stays open, triggers kill switch, and marks reconciliation dirty', async () => {
  saveIntegrations({
    kite: { api_key: '', access_token: '' },
  });

  autopilotDaemon.state.execution_mode = 'live_paper';
  autopilotDaemon.state.day_state.kill_switch_triggered = false;
  autopilotDaemon.state.reconciliation = { ok: true, differences: {}, checked_at: null };
  const livePos = {
    symbol: 'RELIANCE',
    side: 'LONG',
    exit_transaction: 'SELL',
    qty: 10,
    entry: 1400,
    last_price: 1390,
    stop: 1388,
    current_stop: 1388,
    target: 1425,
    tick: 0.1,
    opened_in_mode: 'kite_live',
    protection: 'EXCHANGE',
    kite_sl_order_id: 'SL-101',
  };
  autopilotDaemon.state.day_state.open_positions = { RELIANCE: livePos };

  await autopilotDaemon.closePosition('RELIANCE', livePos, 1388, 'STOP_LOSS');

  assert.equal(autopilotDaemon.state.day_state.kill_switch_triggered, true);
  assert.equal(autopilotDaemon.state.reconciliation.ok, false);
  assert.ok('RELIANCE' in autopilotDaemon.state.day_state.open_positions);

  const panicResult = await autopilotDaemon.panicFlattenAll('TEST_PANIC');
  assert.equal(panicResult.ok, false);
  assert.ok('RELIANCE' in autopilotDaemon.state.day_state.open_positions);

  await assert.rejects(
    () =>
      autopilotDaemon.recordClosedPosition('RELIANCE', livePos, 1388, 'STOP_LOSS', {
        fillSource: 'paper',
      }),
    /Refusing to record simulated paper exit fill for kite_live position/
  );
  autopilotDaemon.state.day_state.open_positions = {};
});

test('Prompt 2: repairProtection marks unrepairable live position MISSING and engages kill switch', async () => {
  saveIntegrations({
    kite: { api_key: '', access_token: '' },
  });
  autopilotDaemon.state.day_state.kill_switch_triggered = false;
  autopilotDaemon.state.reconciliation = { ok: true, differences: {}, checked_at: null };
  autopilotDaemon.state.day_state.open_positions = {
    TCS: {
      symbol: 'TCS',
      side: 'LONG',
      exit_transaction: 'SELL',
      qty: 5,
      entry: 4100,
      stop: 4070,
      current_stop: 4070,
      sl_order_limit_price: 4050,
      opened_in_mode: 'kite_live',
      protection: 'PENDING',
    },
  };

  const res = await repairProtection(autopilotDaemon);
  assert.equal(res.ok, false);
  assert.equal(autopilotDaemon.state.day_state.open_positions.TCS.protection, 'MISSING');
  assert.equal(autopilotDaemon.state.day_state.kill_switch_triggered, true);
  assert.equal(autopilotDaemon.state.reconciliation.ok, false);
  autopilotDaemon.state.day_state.open_positions = {};
});

test('Prompt 3: recordStrategyAcceptance stores tamper-evident SHA-256, risk_profile, and capital_inr', () => {
  const sampleReport = {
    starting_capital_inr: 30000,
    out_of_sample: true,
    aggregate_acceptance: {
      trades: 220,
      expectancy_net_r: 0.12,
      trade_sharpe: 0.85,
      acceptance_passed: true,
    },
    by_strategy: Object.fromEntries(
      ALL_STRATEGIES.map((s) => [
        s,
        {
          trades: s === 'SQUEEZE_CLIMAX' ? 22 : 60,
          expectancy_net_r: s === 'SQUEEZE_CLIMAX' ? 0.01 : 0.12,
          trade_sharpe: s === 'SQUEEZE_CLIMAX' ? 0.2 : 0.85,
          acceptance_passed: s !== 'SQUEEZE_CLIMAX',
        },
      ])
    ),
  };

  const rec = autopilotDaemon.recordStrategyAcceptance('unit_test_dataset', sampleReport);
  assert.equal(rec.capital_inr, 30000);
  assert.equal(rec.dataset, 'unit_test_dataset');
  assert.equal(rec.out_of_sample, true);
  assert.match(rec.report_sha256, /^[0-9a-f]{64}$/);
  assert.ok(rec.risk_profile && rec.risk_profile.capital_inr === 30000);
});

test('Prompt 4: post-rounding risk validation enforces 1.10x allowed cap and includes actual_risk_inr and risk_drift_pct', () => {
  const sized = sizeAndValidateSignal({
    symbol: 'RELIANCE',
    side: 'LONG',
    entryPrice: 1400,
    rawStop: 1385,
    rawTarget: 1435,
    cas: true,
    riskProfile: { capital_inr: 30000, risk_per_trade_pct: 1.0 },
    dayState: {},
    nowHhmm: '10:00',
  });

  assert.equal(sized.approved, true);
  assert.ok(Number.isFinite(sized.actual_risk_inr));
  assert.ok(Number.isFinite(sized.risk_drift_pct));
  assert.ok(sized.actual_risk_inr <= 300 * 1.1);
});

test('Prompt 5: gap-honest paper fills apply worse-of stop/open plus 1 tick and 1 tick adverse on targets', async () => {
  const posLong = {
    symbol: 'HDFCBANK',
    side: 'LONG',
    qty: 10,
    entry: 1700,
    stop: 1690,
    current_stop: 1690,
    target: 1720,
    tick: 0.1,
    opened_in_mode: 'live_paper',
    protection: 'EXCHANGE',
    strategy: 'ORB_REGIME',
    entry_time: '09:45',
  };
  autopilotDaemon.state.day_state.open_positions = { HDFCBANK: { ...posLong } };

  // Gap below stop: bar open 1685 < stop 1690 -> fill at 1685 - 0.1 = 1684.90
  await autopilotDaemon.closePosition(
    'HDFCBANK',
    autopilotDaemon.state.day_state.open_positions.HDFCBANK,
    1690,
    'STOP_LOSS',
    { open: 1685, high: 1688, low: 1682, close: 1684 }
  );
  assert.equal(autopilotDaemon.state.closed_trades[0].exit, 1684.9);

  // Target hit: target 1720 -> 1 tick adverse for LONG = 1719.90
  autopilotDaemon.state.day_state.open_positions = { HDFCBANK: { ...posLong } };
  await autopilotDaemon.closePosition(
    'HDFCBANK',
    autopilotDaemon.state.day_state.open_positions.HDFCBANK,
    1720,
    'TARGET_HIT',
    { open: 1715, high: 1722, low: 1714, close: 1721 }
  );
  assert.equal(autopilotDaemon.state.closed_trades[0].exit, 1719.9);
});

test('Prompt 6 & 7: API auth middleware verifies Bearer/Basic with timingSafeEqual and order tag is 20 chars', () => {
  const tag = buildKiteOrderTag('550e8400-e29b-41d4-a716-446655440000');
  assert.equal(tag.length, 20);
  assert.match(tag, /^ce_[0-9a-f]{17}$/);

  const mw = createApiAuthMiddleware(() => 'secret-pass-123');

  const callMw = (pathStr, authHeader) => {
    let statusCode = 200;
    let headers = {};
    let nextCalled = false;
    const req = {
      path: pathStr,
      url: pathStr,
      headers: authHeader ? { authorization: authHeader } : {},
    };
    const res = {
      setHeader(k, v) {
        headers[k] = v;
      },
      status(code) {
        statusCode = code;
        return this;
      },
      json() {
        return this;
      },
    };
    mw(req, res, () => {
      nextCalled = true;
    });
    return { statusCode, headers, nextCalled };
  };

  assert.equal(callMw('/api/health', null).nextCalled, true);
  assert.equal(callMw('/api/auth/kite/callback', null).nextCalled, true);
  assert.equal(callMw('/api/auth/fyers/callback', null).nextCalled, true);

  const unauth = callMw('/api/state', null);
  assert.equal(unauth.nextCalled, false);
  assert.equal(unauth.statusCode, 401);
  assert.ok(unauth.headers['WWW-Authenticate']);

  assert.equal(callMw('/api/state', 'Bearer wrong').statusCode, 401);
  assert.equal(callMw('/api/state', 'Bearer secret-pass-123').nextCalled, true);

  const basicValid = Buffer.from('operator:secret-pass-123', 'utf8').toString('base64');
  assert.equal(callMw('/api/settings', `Basic ${basicValid}`).nextCalled, true);
});
