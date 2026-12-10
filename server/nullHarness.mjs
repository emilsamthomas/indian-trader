import { runWalkforwardBacktest } from './strategyEngine.mjs';
import { percentileRank } from './validationStats.mjs';

export function mulberry32(seed) {
  let state = Number(seed) >>> 0;
  return function nextRandom() {
    let value = (state += 0x6D2B79F5);
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function percentileValue(values, percentile) {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (sorted.length - 1) * percentile;
  const lowerIndex = Math.floor(rank);
  const upperIndex = Math.ceil(rank);
  const weight = rank - lowerIndex;
  return sorted[lowerIndex] * (1 - weight) + sorted[upperIndex] * weight;
}

export async function runRandomEntryNull({
  symbolCandles,
  riskProfile,
  enabledStrategies,
  iterations = 200,
  seed = 1,
  real_r,
}) {
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new RangeError('iterations must be a positive integer.');
  }
  if (!Number.isFinite(real_r)) {
    throw new TypeError('real_r must be supplied as a finite expectancy in R.');
  }

  const distribution = [];
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const random = mulberry32((Number(seed) + iteration) >>> 0);
    const report = runWalkforwardBacktest({
      symbolCandles,
      riskProfile,
      enabledStrategies,
      compact: true,
      entryBarSelector: ({ sessionBars, signalTime }) => {
        const eligibleBars = sessionBars.filter((bar) => {
          const time = bar.ist.slice(11, 16);
          return time >= signalTime && time >= '09:30' && time <= '13:30';
        });
        if (!eligibleBars.length) return null;
        return eligibleBars[Math.floor(random() * eligibleBars.length)];
      },
    });
    distribution.push(Number(report.avg_net_r) || 0);
  }

  return {
    iterations,
    null_mean_r: distribution.reduce((sum, value) => sum + value, 0) / iterations,
    null_p95_r: percentileValue(distribution, 0.95),
    real_r,
    percentile: percentileRank(real_r, distribution) * 100,
  };
}
