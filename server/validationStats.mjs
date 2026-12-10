export const DSR_MIN = 0.95;
export const NULL_PERCENTILE_MIN = 95;
export const PLATEAU_MIN_FRACTION = 0.1;
export const COST_STRESS_MULTIPLIER = 2.0;

const EULER_GAMMA = 0.5772156649;
const PROBIT_CUTOFF = 0.02425;

function probit(p) {
  const a = [
    -39.6968302866538,
    220.946098424521,
    -275.928510446969,
    138.357751867269,
    -30.6647980661472,
    2.50662827745924,
  ];
  const b = [
    -54.4760987982241,
    161.585836858041,
    -155.698979859887,
    66.8013118877197,
    -13.2806815528857,
  ];
  const c = [
    -0.00778489400243029,
    -0.322396458041136,
    -2.40075827716184,
    -2.54973253934373,
    4.37466414146497,
    2.93816398269878,
  ];
  const d = [
    0.00778469570904146,
    0.32246712907004,
    2.445134137143,
    3.75440866190742,
  ];

  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  if (p < PROBIT_CUTOFF) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
      / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - PROBIT_CUTOFF) {
    return -probit(1 - p);
  }

  const q = p - 0.5;
  const r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q
    / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

function erf(x) {
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * absX);
  const polynomial = (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t
    - 0.284496736) * t + 0.254829592) * t;
  return sign * (1 - polynomial * Math.exp(-absX * absX));
}

function normalCdf(x) {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

export function deflatedSharpeRatio({ sr, trades, trials, skew, kurtosis }) {
  const result = { dsr: 0, expected_max_sr: 0, trials, trades };
  if (trades < 2 || trials < 2) return result;

  const variance = (
    1 - skew * sr + ((kurtosis - 1) / 4) * sr ** 2
  ) / (trades - 1);
  if (!Number.isFinite(variance) || variance <= 0 || !Number.isFinite(sr)) return result;

  const expectedMaxSr = Math.sqrt(variance) * (
    (1 - EULER_GAMMA) * probit(1 - 1 / trials)
    + EULER_GAMMA * probit(1 - 1 / (trials * Math.E))
  );
  const dsr = normalCdf((sr - expectedMaxSr) / Math.sqrt(variance));
  if (!Number.isFinite(expectedMaxSr) || !Number.isFinite(dsr)) return result;
  return { dsr, expected_max_sr: expectedMaxSr, trials, trades };
}

export function percentileRank(value, distribution) {
  if (!Number.isFinite(value) || !Array.isArray(distribution)) return 0;
  const finiteValues = distribution.filter(Number.isFinite);
  if (!finiteValues.length) return 0;
  return finiteValues.filter((sample) => sample <= value).length / finiteValues.length;
}
