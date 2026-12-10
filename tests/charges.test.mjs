import test from 'node:test';
import assert from 'node:assert/strict';
import { computeZerodhaMisCharges } from '../server/riskController.mjs';

test('brokerage is capped at ₹20 per leg for large notional', () => {
  const charges = computeZerodhaMisCharges('LONG', 500, 600, 1000);

  assert.equal(charges.brokerage, 40);
});

test('STT is charged on the sell leg for both LONG and SHORT trades', () => {
  const longCharges = computeZerodhaMisCharges('LONG', 500, 550, 100);
  const shortCharges = computeZerodhaMisCharges('SHORT', 550, 500, 100);

  assert.equal(longCharges.stt, 13.75);
  assert.equal(shortCharges.stt, 13.75);
});

test('GST excludes stamp duty from its taxable base', () => {
  const charges = computeZerodhaMisCharges('LONG', 500, 550, 100);

  assert.equal(charges.stamp, 1.5);
  assert.equal(charges.gst, 6.25);
  assert.notEqual(charges.gst, 6.52);
});

test('100-share round trip at ₹500 totals ₹53.02 in charges', () => {
  const charges = computeZerodhaMisCharges('LONG', 500, 500, 100);

  assert.equal(charges.total, 53.02);
});
