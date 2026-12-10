import type { StrategyAcceptance, StrategyAcceptanceMetrics } from '../api/types';

export function formatExpectancyR(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}R`;
}

export function formatSharpe(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toFixed(2);
}

export function evaluateStrategyPassed(metrics?: StrategyAcceptanceMetrics | null): boolean {
  if (!metrics) return false;
  return Boolean(
    metrics.acceptance_passed &&
      metrics.trades >= 30 &&
      metrics.expectancy_net_r > 0.05 &&
      metrics.trade_sharpe > 0.5
  );
}

export function isAggregateAcceptancePassing(
  acceptance: StrategyAcceptance | null | undefined,
  enabledStrategies?: string[]
): { passed: boolean; reasons: string[] } {
  const reasons: string[] = [];

  if (!acceptance) {
    return {
      passed: false,
      reasons: ['No out-of-sample walk-forward acceptance report recorded on daemon.'],
    };
  }

  if (!acceptance.out_of_sample) {
    reasons.push('Evidence is not marked out-of-sample.');
  }

  const agg = acceptance.aggregate_acceptance;
  if (!agg) {
    reasons.push('Aggregate acceptance summary missing.');
  } else {
    if (agg.trades < 200) {
      reasons.push(`Aggregate OOS trades ${agg.trades} < 200 required.`);
    }
    if (agg.expectancy_net_r <= 0.05) {
      reasons.push(`Aggregate expectancy ${formatExpectancyR(agg.expectancy_net_r)} <= +0.05R.`);
    }
    if (agg.trade_sharpe <= 0.5) {
      reasons.push(`Aggregate Sharpe ${formatSharpe(agg.trade_sharpe)} <= 0.50.`);
    }
    if (!agg.acceptance_passed && reasons.length === 0) {
      reasons.push('Aggregate acceptance flag is FAIL.');
    }
  }

  const activeList =
    enabledStrategies && enabledStrategies.length > 0
      ? enabledStrategies
      : Object.keys(acceptance.by_strategy || {});

  for (const name of activeList) {
    const metrics = acceptance.by_strategy?.[name];
    if (!evaluateStrategyPassed(metrics)) {
      reasons.push(`${name} failed per-strategy gate (≥30 trades, >+0.05R, Sharpe >0.50).`);
    }
  }

  return { passed: reasons.length === 0, reasons };
}
