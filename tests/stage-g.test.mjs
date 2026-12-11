import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const stageGTraderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'indian-trader-stageg-'));
process.env.TRADER_DATA_DIR = stageGTraderDir;

const [{ checkMarketSession, reconcilePositions }, { loadNiftyMetadata }] = await Promise.all([
  import('../server/autopilot.mjs'),
  import('../server/configStore.mjs'),
]);
import {
  calculateAggregateAcceptance,
  calculateStrategyAcceptance,
  runWalkforwardBacktest,
} from '../server/strategyEngine.mjs';
import {
  mergeRiskProfile,
  nseTickSize,
  roundToNseTick,
  sizeAndValidateSignal,
} from '../server/riskController.mjs';
import { runRandomEntryNull } from '../server/nullHarness.mjs';
import { COST_STRESS_MULTIPLIER } from '../server/validationStats.mjs';

async function withSecListCsv(contents, callback) {
  const originalTraderDataDir = process.env.TRADER_DATA_DIR;
  const traderDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walkforward-'));
  process.env.TRADER_DATA_DIR = traderDataDir;
  const securityListPath = path.join(traderDataDir, 'sec_list.csv');
  try {
    fs.writeFileSync(securityListPath, contents);
    return await callback(securityListPath);
  } finally {
    if (originalTraderDataDir === undefined) delete process.env.TRADER_DATA_DIR;
    else process.env.TRADER_DATA_DIR = originalTraderDataDir;
    fs.rmSync(traderDataDir, { recursive: true, force: true });
  }
}

test('NSE tick ladder and conservative rounding', () => {
  assert.equal(nseTickSize(249.99), 0.01);
  assert.equal(nseTickSize(250), 0.05);
  assert.equal(nseTickSize(1001), 0.1);
  assert.equal(roundToNseTick(250.03, 'up'), 250.05);
});

test('broker reconciliation compares signed MIS quantities and ignores CNC', () => {
  const local = {
    RELIANCE: { side: 'LONG', qty: 10 },
    TCS: { side: 'SHORT', qty: 4 },
  };
  const matching = reconcilePositions(local, [
    { tradingsymbol: 'RELIANCE', product: 'MIS', quantity: 10 },
    { tradingsymbol: 'TCS', product: 'MIS', quantity: -4 },
    { tradingsymbol: 'INFY', product: 'CNC', quantity: 30 },
  ]);
  assert.equal(matching.ok, true);

  const mismatch = reconcilePositions(local, [
    { tradingsymbol: 'RELIANCE', product: 'MIS', quantity: 8 },
    { tradingsymbol: 'TCS', product: 'MIS', quantity: -4 },
  ]);
  assert.deepEqual(mismatch.differences.RELIANCE, { local: 10, broker: 8 });
});

test('market session gate rejects out-of-hours, weekends, and configured holidays', () => {
  assert.equal(checkMarketSession('2026-12-08', '09:14').ok, false);
  assert.equal(checkMarketSession('2026-12-12', '10:00').ok, false);
  assert.equal(
    checkMarketSession('2026-12-08', '10:00', { holidays: ['2026-12-08'] }).ok,
    false
  );
  assert.equal(checkMarketSession('2026-12-08', '09:15', { holidays: [] }).ok, true);
});

test('risk controller blocks kill switch, circuit bands, and trade-to-trade exclusions', () => {
  const base = {
    symbol: 'RELIANCE',
    side: 'LONG',
    entryPrice: 100,
    rawStop: 97,
    rawTarget: 110,
    nowHhmm: '10:00',
  };
  const killed = sizeAndValidateSignal({
    ...base,
    dayState: { kill_switch_triggered: true },
  });
  assert.equal(killed.approved, false);
  assert.match(killed.reasons.join(' '), /Kill-Switch/);

  const atCircuit = sizeAndValidateSignal({
    ...base,
    circuitBand: { lower: 80, upper: 100 },
  });
  assert.equal(atCircuit.approved, false);
  assert.match(atCircuit.reasons.join(' '), /circuit band/);

  const excluded = sizeAndValidateSignal({
    ...base,
    dayState: { trade_to_trade_excluded: ['RELIANCE'] },
  });
  assert.equal(excluded.approved, false);
  assert.match(excluded.reasons.join(' '), /Trade-to-trade exclusion/);
});

test('risk profile overrides cannot relax the hard trading limits', () => {
  const profile = mergeRiskProfile({
    capital_inr: 100000,
    max_leverage: 4,
    risk_per_trade_pct: 5,
    daily_loss_limit_pct: 10,
    max_trades_per_day: 10,
    max_concurrent_positions: 5,
    min_net_rr: 1,
    max_charge_to_risk_pct: 50,
    no_entry_before: '09:00',
    no_entry_after: '14:00',
    cas_flat_by: '15:30',
    non_cas_flat_by: '15:30',
  });
  assert.equal(profile.capital_inr, 50000);
  assert.equal(profile.max_leverage, 2);
  assert.equal(profile.risk_per_trade_pct, 1);
  assert.equal(profile.daily_loss_limit_pct, 2);
  assert.equal(profile.max_trades_per_day, 3);
  assert.equal(profile.max_concurrent_positions, 2);
  assert.equal(profile.min_net_rr, 1.45);
  assert.equal(profile.max_charge_to_risk_pct, 20);
  assert.equal(profile.no_entry_before, '09:30');
  assert.equal(profile.no_entry_after, '13:30');
  assert.equal(profile.cas_flat_by, '15:00');
  assert.equal(profile.non_cas_flat_by, '15:10');
});

test('Stage G acceptance requires 30 strategy trades and 200 aggregate trades with both performance thresholds', () => {
  const qualifying = Array.from({ length: 200 }, (_, index) => (index % 2 ? 0.1 : 0.2));
  assert.equal(calculateStrategyAcceptance(qualifying.slice(0, 30)).acceptance_passed, true);
  assert.equal(calculateStrategyAcceptance(qualifying.slice(0, 29)).acceptance_passed, false);
  assert.equal(calculateStrategyAcceptance(qualifying).acceptance_passed, true);
  assert.equal(calculateAggregateAcceptance(qualifying).acceptance_passed, true);
  assert.equal(calculateAggregateAcceptance(qualifying.slice(1)).acceptance_passed, false);

  const weakSharpe = Array.from({ length: 200 }, (_, index) => (index % 2 ? -0.5 : 0.8));
  assert.equal(calculateStrategyAcceptance(weakSharpe).acceptance_passed, false);
  assert.equal(calculateAggregateAcceptance(weakSharpe).acceptance_passed, false);

  const weakExpectancy = Array.from({ length: 200 }, (_, index) => (index % 2 ? 0 : 0.05));
  assert.equal(calculateStrategyAcceptance(weakExpectancy.slice(0, 30)).acceptance_passed, false);
  assert.equal(calculateAggregateAcceptance(weakExpectancy).acceptance_passed, false);
});

test('walk-forward backtest reports the held-out split only when both partitions exist', async () => {
  const dates = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08'];
  const makeCandles = (days) => ({
    RELIANCE: days.flatMap((date) =>
      Array.from({ length: 6 }, (_, index) => {
        const minute = 15 + index * 5;
        const hhmm = `${String(9 + Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
        return {
          ist: `${date}T${hhmm}:00+05:30`,
          open: 100,
          high: 100,
          low: 100,
          close: 100,
          volume: 0,
        };
      })
    ),
  });

  await withSecListCsv('SYMBOL,SERIES\n', () => {
    const splitReport = runWalkforwardBacktest({ symbolCandles: makeCandles(dates) });
    assert.equal(splitReport.sessions_tested, dates.length);
    assert.equal(splitReport.out_of_sample, true);
    assert.equal(splitReport.split_date, dates[2]);
    assert.equal(splitReport.by_strategy.ORB_REGIME.trades, 0);
    assert.equal(splitReport.aggregate_acceptance.trades, 0);
    assert.ok(Number.isInteger(splitReport.trial_count));
    assert.equal('expectancy_gate_passed' in splitReport, false);
    assert.ok(Array.isArray(splitReport.equity_curve));
    assert.ok(Array.isArray(splitReport.recent_trades));

    const unsplitReport = runWalkforwardBacktest({ symbolCandles: makeCandles(dates.slice(0, 1)) });
    assert.equal(unsplitReport.out_of_sample, false);
    assert.equal(unsplitReport.split_date, null);
    assert.equal(unsplitReport.aggregate_acceptance.trades, 0);

    const compactReport = runWalkforwardBacktest({
      symbolCandles: makeCandles(dates),
      compact: true,
    });
    assert.equal('equity_curve' in compactReport, false);
    assert.equal('recent_trades' in compactReport, false);
    assert.deepEqual(compactReport.aggregate_acceptance, splitReport.aggregate_acceptance);
  });
});

test('walk-forward backtest rejects an ORB candidate at the upper circuit band and BE/BZ symbols', async () => {
  const metadata = loadNiftyMetadata().RELIANCE;
  const originalBand = metadata.band;
  const bar = (date, minute, open, high, low, close, volume = 100) => ({
    ist: `${date}T${String(9 + Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00+05:30`,
    open,
    high,
    low,
    close,
    volume,
  });
  const previousSession = Array.from({ length: 6 }, (_, index) =>
    bar('2026-01-05', 15 + index * 5, 100, 100.1, 99.8, 100 + 0.02 * Math.sin((index / 2) * Math.PI * 2))
  );
  const today = [];
  for (let index = 0; index < 15; index += 1) {
    let close = index === 14 ? 100.19 : 99.7 + 0.02 * Math.sin((index / 2) * Math.PI * 2);
    if (index === 13) close = 100;
    const open = index === 14 ? 100.1 : index ? today[index - 1].close : close;
    const high = index < 3 ? 100.1 : Math.max(open, close) + 0.015;
    const low = index < 3 ? 99.9 : Math.min(open, close) - 0.015;
    today.push(bar('2026-01-06', 15 + index * 5, open, high, low, close, index === 14 ? 200 : 100));
  }
  today.push(bar('2026-01-06', 90, 100.19, 102, 100.1, 101));
  const symbolCandles = { RELIANCE: [...previousSession, ...today] };
  const tradesOnCandidateDay = (report) =>
    report.equity_curve.find((session) => session.date === '2026-01-06').trades;

  await withSecListCsv('SYMBOL,NAME OF COMPANY,SERIES\nRELIANCE,Reliance Industries Ltd.,EQ\n', async (securityListPath) => {
    try {
      metadata.band = null;
      const baseline = runWalkforwardBacktest({ symbolCandles, enabledStrategies: ['ORB_REGIME'] });
      assert.equal(tradesOnCandidateDay(baseline), 1, 'fixture should produce an ORB candidate');
      assert.ok(baseline.avg_net_r > 0);

      const costStressed = runWalkforwardBacktest({
        symbolCandles,
        enabledStrategies: ['ORB_REGIME'],
        costMultiplier: COST_STRESS_MULTIPLIER,
      });
      assert.ok(costStressed.avg_net_r > 0);

      const nullResult = await runRandomEntryNull({
        symbolCandles,
        enabledStrategies: ['ORB_REGIME'],
        iterations: 3,
        seed: 42,
        real_r: baseline.avg_net_r,
      });
      const repeatedNullResult = await runRandomEntryNull({
        symbolCandles,
        enabledStrategies: ['ORB_REGIME'],
        iterations: 3,
        seed: 42,
        real_r: baseline.avg_net_r,
      });
      assert.deepEqual(nullResult, repeatedNullResult);
      assert.equal(nullResult.iterations, 3);
      assert.ok(Number.isFinite(nullResult.null_mean_r));
      assert.ok(Number.isFinite(nullResult.null_p95_r));
      assert.ok(nullResult.percentile >= 0 && nullResult.percentile <= 100);

      metadata.band = 0.2;
      const atUpperBand = runWalkforwardBacktest({ symbolCandles, enabledStrategies: ['ORB_REGIME'] });
      assert.equal(tradesOnCandidateDay(atUpperBand), 0);

      metadata.band = null;
      for (const series of ['BE', 'BZ']) {
        fs.writeFileSync(securityListPath, `SYMBOL,NAME OF COMPANY,SERIES\nRELIANCE,Reliance Industries Ltd.,${series}\n`);
        const tradeToTrade = runWalkforwardBacktest({ symbolCandles, enabledStrategies: ['ORB_REGIME'] });
        assert.equal(tradesOnCandidateDay(tradeToTrade), 0);
      }
    } finally {
      metadata.band = originalBand;
    }
  });
});
