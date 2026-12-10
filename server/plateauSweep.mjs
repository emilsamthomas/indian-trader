import { runWalkforwardBacktest } from './strategyEngine.mjs';
import { DEFAULT_RISK_PROFILE } from './riskController.mjs';

export function runParameterSweep({
  symbolCandles,
  riskProfile,
  enabledStrategies,
  parameter,
  steps = 9,
  spread = 0.2,
}) {
  if (typeof parameter !== 'string' || !parameter) {
    throw new TypeError('parameter must name a numeric risk-profile setting.');
  }
  if (!Number.isInteger(steps) || steps < 2) {
    throw new RangeError('steps must be an integer of at least 2.');
  }
  if (!Number.isFinite(spread) || spread < 0) {
    throw new RangeError('spread must be a non-negative number.');
  }

  const baseValue = Number(riskProfile?.[parameter] ?? DEFAULT_RISK_PROFILE[parameter]);
  if (!Number.isFinite(baseValue)) {
    throw new RangeError(`${parameter} is not a numeric risk-profile setting.`);
  }

  const results = [];
  for (let index = 0; index < steps; index += 1) {
    const factor = 1 - spread + (2 * spread * index) / (steps - 1);
    const value = baseValue * factor;
    const report = runWalkforwardBacktest({
      symbolCandles,
      riskProfile: { ...riskProfile, [parameter]: value },
      enabledStrategies,
      compact: true,
    });
    results.push({
      value,
      expectancy_r: report.avg_net_r,
      trades: report.total_trades,
    });
  }
  return results;
}

export function plateauWidth(results, threshold) {
  if (!Array.isArray(results) || !results.length || !Number.isFinite(threshold)) return 0;
  const sorted = results
    .filter((result) => Number.isFinite(result.value) && Number.isFinite(result.expectancy_r))
    .sort((a, b) => a.value - b.value);
  if (sorted.length < 2) return 0;

  const sweepWidth = sorted.at(-1).value - sorted[0].value;
  if (!(sweepWidth > 0)) return 0;

  let bestWidth = 0;
  let bandStart = null;
  let bandEnd = null;
  for (const result of sorted) {
    if (result.expectancy_r > threshold) {
      if (bandStart === null) bandStart = result.value;
      bandEnd = result.value;
    } else if (bandStart !== null) {
      bestWidth = Math.max(bestWidth, bandEnd - bandStart);
      bandStart = null;
      bandEnd = null;
    }
  }
  if (bandStart !== null) bestWidth = Math.max(bestWidth, bandEnd - bandStart);
  return bestWidth / sweepWidth;
}
