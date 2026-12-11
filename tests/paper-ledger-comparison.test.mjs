import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  emitDualPaperSignals,
  getPaperComparisonSummary,
  recordDualPaperFills,
} from '../server/paperLedger.mjs';

function makeTradingDates(count, startIso = '2024-01-01') {
  const dates = [];
  const d = new Date(`${startIso}T00:00:00Z`);
  while (dates.length < count) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) dates.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return dates;
}

function makeSeries(dates, fn) {
  return dates.map((date, i) => {
    const close = fn(i);
    return {
      ts: Date.parse(`${date}T09:15:00Z`),
      date,
      open: close,
      high: close * 1.01,
      low: close * 0.99,
      close,
      volume: 2000000,
    };
  });
}

test('dual paper ledgers diverge when market EW is below 200-DMA on identical data', () => {
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-dual-'));
  try {
    const dates = makeTradingDates(270);
    // 5 weak stocks pull EW market below its 200-DMA, while 2 strong winners stay above their own 200-DMA
    const candlesMap = {
      WINNER1: makeSeries(dates, (i) => 100 + i * 0.8),
      WINNER2: makeSeries(dates, (i) => 120 + i * 0.6),
      DRAG1: makeSeries(dates, (i) => (i < 150 ? 200 : Math.max(50, 200 - (i - 150) * 1.1))),
      DRAG2: makeSeries(dates, (i) => (i < 150 ? 200 : Math.max(50, 200 - (i - 150) * 1.1))),
      DRAG3: makeSeries(dates, (i) => (i < 150 ? 200 : Math.max(50, 200 - (i - 150) * 1.1))),
      DRAG4: makeSeries(dates, (i) => (i < 150 ? 200 : Math.max(50, 200 - (i - 150) * 1.1))),
      DRAG5: makeSeries(dates, (i) => (i < 150 ? 200 : Math.max(50, 200 - (i - 150) * 1.1))),
    };

    const emitted = emitDualPaperSignals(candlesMap, { stateDir: tmpState });
    assert.equal(emitted.gate_on.event_type, 'GATE_OFF_CASH_SIGNAL');
    assert.equal(emitted.gate_on.snapshot.selected.length, 0);
    assert.equal(emitted.gate_off.event_type, 'SIGNAL_PENDING_NEXT_OPEN');
    assert.equal(emitted.gate_off.snapshot.selected.length, 2);

    const summary = getPaperComparisonSummary({ stateDir: tmpState });
    assert.equal(summary.ok, true);
    assert.equal(summary.frozen_engine_ok, true);
    assert.equal(summary.shared_signal_dates, 1);
    assert.equal(summary.divergent_signals, 1);
    assert.equal(summary.gate_on.positions.length, 0);
    assert.equal(summary.gate_off.positions.length, 2);
    assert.ok(summary.gate_off.deployed_inr > 0);
    assert.equal(summary.gate_on.deployed_inr, 0);

    const filled = recordDualPaperFills(candlesMap, { WINNER1: 320, WINNER2: 285 }, { arms: ['gate_off'], stateDir: tmpState });
    assert.equal(filled.gate_off.seq, 2);
    assert.equal(filled.gate_off.fills.length, 2);
    const afterFill = getPaperComparisonSummary({ stateDir: tmpState });
    assert.equal(afterFill.gate_off.event_count, 2);
    assert.equal(afterFill.gate_off.last_event_type, 'NEXT_OPEN_FILL_RECORDED');
  } finally {
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});
