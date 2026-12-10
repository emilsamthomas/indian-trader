import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeZerodhaMisCharges } from '../server/riskController.mjs';
import { mulberry32 } from '../server/nullHarness.mjs';
import { plateauWidth } from '../server/plateauSweep.mjs';
import { countTrials, recordTrial } from '../server/trialRegistry.mjs';
import {
  COST_STRESS_MULTIPLIER,
  deflatedSharpeRatio,
  DSR_MIN,
  NULL_PERCENTILE_MIN,
  percentileRank,
  PLATEAU_MIN_FRACTION,
} from '../server/validationStats.mjs';

test('DSR falls as the number of strategy trials increases', () => {
  const fourTrials = deflatedSharpeRatio({
    sr: 0.5,
    trades: 200,
    trials: 4,
    skew: 0,
    kurtosis: 3,
  });
  const sixtyTrials = deflatedSharpeRatio({
    sr: 0.5,
    trades: 200,
    trials: 60,
    skew: 0,
    kurtosis: 3,
  });
  assert.ok(fourTrials.dsr > DSR_MIN);
  assert.ok(sixtyTrials.dsr < fourTrials.dsr);
});

test('DSR guards invalid trial counts, sample sizes, and variance', () => {
  assert.equal(deflatedSharpeRatio({ sr: 1, trades: 1, trials: 10, skew: 0, kurtosis: 3 }).dsr, 0);
  assert.equal(deflatedSharpeRatio({ sr: 1, trades: 10, trials: 1, skew: 0, kurtosis: 3 }).dsr, 0);
  assert.equal(deflatedSharpeRatio({ sr: 10, trades: 10, trials: 10, skew: 0, kurtosis: -100 }).dsr, 0);
});

test('percentileRank is monotonic and assigns 1 to a distribution maximum', () => {
  const distribution = [-1, 0, 0.5, 1];
  assert.ok(percentileRank(0, distribution) <= percentileRank(0.5, distribution));
  assert.equal(percentileRank(1, distribution), 1);
});

test('mulberry32 produces the same stream for the same seed', () => {
  const first = mulberry32(42);
  const second = mulberry32(42);
  assert.deepEqual(
    Array.from({ length: 20 }, () => first()),
    Array.from({ length: 20 }, () => second())
  );
});

test('recordTrial dedupes parameter objects regardless of key order', () => {
  const originalTraderDataDir = process.env.TRADER_DATA_DIR;
  const traderDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trial-registry-'));
  process.env.TRADER_DATA_DIR = traderDataDir;
  try {
    assert.equal(countTrials(), 0);
    assert.equal(recordTrial({ risk: 1, nested: { z: 2, a: 3 } }), 1);
    assert.equal(recordTrial({ nested: { a: 3, z: 2 }, risk: 1 }), 1);
    assert.equal(recordTrial({ risk: 2 }), 2);
    assert.equal(countTrials(), 2);
  } finally {
    if (originalTraderDataDir === undefined) delete process.env.TRADER_DATA_DIR;
    else process.env.TRADER_DATA_DIR = originalTraderDataDir;
    fs.rmSync(traderDataDir, { recursive: true, force: true });
  }
});

test('plateauWidth returns the fraction of the sweep occupied by the widest passing band', () => {
  const results = [
    { value: 0, expectancy_r: -0.1 },
    { value: 1, expectancy_r: 0.2 },
    { value: 2, expectancy_r: 0.3 },
    { value: 3, expectancy_r: -0.1 },
    { value: 4, expectancy_r: 0.2 },
  ];
  assert.equal(plateauWidth(results, 0), 0.25);
  assert.equal(PLATEAU_MIN_FRACTION, 0.1);
});

test('costMultiplier doubles modeled charges at the stress threshold', () => {
  const normal = computeZerodhaMisCharges('LONG', 100, 105, 10);
  const stressed = computeZerodhaMisCharges('LONG', 100, 105, 10, COST_STRESS_MULTIPLIER);
  assert.ok(normal.total > 0);
  assert.equal(stressed.total, normal.total * COST_STRESS_MULTIPLIER);
  assert.equal(NULL_PERCENTILE_MIN, 95);
});
