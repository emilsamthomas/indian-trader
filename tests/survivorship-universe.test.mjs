import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPointInTimeMembership,
  runUniverseModeBacktest,
} from '../server/survivorshipUniverse.mjs';

function makeTradingDates(count, startIso = '2023-01-02') {
  const dates = [];
  const d = new Date(`${startIso}T00:00:00Z`);
  while (dates.length < count) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      dates.push(d.toISOString().slice(0, 10));
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return dates;
}

function makeBars(dates, dailyRate, startPrice = 100) {
  let px = startPrice;
  return dates.map((date, idx) => {
    const open = px;
    const close = idx === 0 ? startPrice : px * (1 + dailyRate);
    px = close;
    return {
      ts: Date.parse(`${date}T09:15:00Z`),
      date,
      open: +open.toFixed(4),
      high: +(Math.max(open, close) * 1.005).toFixed(4),
      low: +(Math.min(open, close) * 0.995).toFixed(4),
      close: +close.toFixed(4),
      volume: 500000,
    };
  });
}

test('buildPointInTimeMembership walks reconstitutions backward accurately', () => {
  const currentSymbols = ['STAY', 'ADDED_2025', 'ADDED_2024'];
  const reconstitutions = [
    { effective_date: '2024-03-28', included: ['ADDED_2024'], excluded: ['REMOVED_2024'] },
    { effective_date: '2025-03-28', included: ['ADDED_2025'], excluded: ['REMOVED_2025'] },
  ];

  const asOf = buildPointInTimeMembership(currentSymbols, reconstitutions);

  const after2025 = asOf('2025-03-28');
  assert.deepEqual([...after2025].sort(), ['ADDED_2024', 'ADDED_2025', 'STAY']);

  const between = asOf('2025-03-27');
  assert.deepEqual([...between].sort(), ['ADDED_2024', 'REMOVED_2025', 'STAY']);

  const exact2024 = asOf('2024-03-28');
  assert.deepEqual([...exact2024].sort(), ['ADDED_2024', 'REMOVED_2025', 'STAY']);

  const before2024 = asOf('2024-03-27');
  assert.deepEqual([...before2024].sort(), ['REMOVED_2024', 'REMOVED_2025', 'STAY']);
});

test('runUniverseModeBacktest removes future-added survivors in point_in_time mode', () => {
  const dates = makeTradingDates(340, '2023-01-02');
  const reconstitutionDate = dates[330];

  const candlesMap = {
    STEADY: makeBars(dates, 0.0008, 100),
    DEMOTED_OK: makeBars(dates, 0.0018, 100),
    FUTURE_WINNER: makeBars(dates, 0.0045, 100),
  };

  const currentSymbols = ['STEADY', 'FUTURE_WINNER'];
  const reconstitutions = [
    {
      effective_date: reconstitutionDate,
      included: ['FUTURE_WINNER'],
      excluded: ['DEMOTED_OK'],
    },
  ];

  const common = {
    candlesMap,
    currentSymbols,
    reconstitutions,
    capitalInr: 300000,
    topK: 1,
    rebalanceDays: 21,
    lookbackDays: 200,
    minAdv20Inr: 1e6,
    useMarket200DmaCashGate: false,
    costMultiplier: 2.0,
  };

  const curr = runUniverseModeBacktest({ ...common, universeMode: 'current_survivors' });
  const pit = runUniverseModeBacktest({ ...common, universeMode: 'point_in_time' });

  assert.equal(curr.universe_mode, 'current_survivors');
  assert.equal(pit.universe_mode, 'point_in_time');
  assert.equal(curr.non_current_picks, 0);
  assert.ok(pit.non_current_picks > 0, 'point_in_time mode must pick historically eligible demoted stocks');
  assert.ok(
    curr.post_tax_cagr_pct > pit.post_tax_cagr_pct,
    `expected survivor-biased CAGR (${curr.post_tax_cagr_pct}) > PIT CAGR (${pit.post_tax_cagr_pct})`
  );
  assert.ok(
    curr.ew_cagr_pct > pit.ew_cagr_pct,
    `expected survivor-biased EW benchmark (${curr.ew_cagr_pct}) > PIT EW benchmark (${pit.ew_cagr_pct})`
  );
});

test('point_in_time gate-OFF arm produces a non-empty trade list', () => {
  const dates = makeTradingDates(340, '2023-01-02');
  const reconstitutionDate = dates[330];

  const candlesMap = {
    STEADY: makeBars(dates, 0.0008, 100),
    DEMOTED_OK: makeBars(dates, 0.0018, 100),
    FUTURE_WINNER: makeBars(dates, 0.0045, 100),
  };

  const res = runUniverseModeBacktest({
    candlesMap,
    currentSymbols: ['STEADY', 'FUTURE_WINNER'],
    reconstitutions: [
      {
        effective_date: reconstitutionDate,
        included: ['FUTURE_WINNER'],
        excluded: ['DEMOTED_OK'],
      },
    ],
    universeMode: 'point_in_time',
    capitalInr: 300000,
    topK: 1,
    rebalanceDays: 21,
    lookbackDays: 200,
    minAdv20Inr: 1e6,
    useMarket200DmaCashGate: false,
    costMultiplier: 2.0,
  });

  assert.ok(Array.isArray(res.closed_trades), 'closed_trades must be an array');
  assert.ok(res.closed_trades.length > 0, 'gate-OFF arm must produce a non-empty trade list');
  assert.equal(res.trades, res.closed_trades.length);
  assert.ok(Number.isFinite(res.calmar), 'calmar must be finite');
});

test('equal_weight_proxy fallback prices unrecoverable PIT members and applies distress drag', () => {
  const dates = makeTradingDates(340, '2023-01-02');
  const reconstitutionDate = dates[330];

  // DELISTED_NO_DATA was a historical PIT member before reconstitutionDate, but has no OHLCV bars.
  const candlesMap = {
    STEADY: makeBars(dates, 0.0008, 100),
    ACTIVE_B: makeBars(dates, 0.0014, 100),
    FUTURE_ADD: makeBars(dates, 0.0035, 100),
  };

  const common = {
    candlesMap,
    currentSymbols: ['STEADY', 'ACTIVE_B', 'FUTURE_ADD'],
    reconstitutions: [
      {
        effective_date: reconstitutionDate,
        included: ['FUTURE_ADD'],
        excluded: ['DELISTED_NO_DATA'],
      },
    ],
    universeMode: 'point_in_time',
    capitalInr: 300000,
    topK: 1,
    rebalanceDays: 21,
    lookbackDays: 200,
    minAdv20Inr: 1e6,
    useMarket200DmaCashGate: false,
    costMultiplier: 2.0,
  };

  const neutral = runUniverseModeBacktest({
    ...common,
    missingMemberPolicy: 'equal_weight_proxy',
    unrecoverableAnnualDragPct: 0,
  });
  const distressed = runUniverseModeBacktest({
    ...common,
    missingMemberPolicy: 'equal_weight_proxy',
    unrecoverableAnnualDragPct: -30,
  });
  const dropped = runUniverseModeBacktest({
    ...common,
    missingMemberPolicy: 'drop',
    unrecoverableAnnualDragPct: -30,
  });

  assert.equal(neutral.unrecoverable_fallback.policy, 'equal_weight_proxy');
  assert.equal(neutral.unrecoverable_fallback.missing_symbols_count, 1);
  assert.ok(neutral.unrecoverable_fallback.avg_missing_members_per_day > 0);
  assert.ok(neutral.unrecoverable_fallback.avg_missing_weight_pct > 0);
  assert.equal(distressed.unrecoverable_fallback.annual_drag_pct, -30);
  assert.ok(
    distressed.ew_cagr_pct < neutral.ew_cagr_pct,
    `expected distress-drag EW (${distressed.ew_cagr_pct}) < neutral proxy EW (${neutral.ew_cagr_pct})`
  );
  assert.equal(
    dropped.ew_cagr_pct,
    neutral.ew_cagr_pct,
    'drop policy ignores unrecoverable drag and matches 0%-drag equal-weight proxy'
  );
});
