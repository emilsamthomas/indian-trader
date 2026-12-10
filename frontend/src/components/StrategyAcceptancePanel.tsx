import { AlertOctagon, CheckCircle2, XCircle } from 'lucide-react';
import type { StrategyAcceptance } from '../api/types';
import {
  evaluateStrategyPassed,
  formatExpectancyR,
  formatSharpe,
  isAggregateAcceptancePassing,
} from '../utils/acceptance';

interface StrategyAcceptancePanelProps {
  acceptance: StrategyAcceptance | null | undefined;
  enabledStrategies?: string[];
  executionMode?: string;
}

const KNOWN_STRATEGIES = [
  'ORB_REGIME',
  'VWAP_SMC_PULLBACK',
  'VWAP_BAND_REVERSION',
  'SQUEEZE_CLIMAX',
];

export function StrategyAcceptancePanel({
  acceptance,
  enabledStrategies = KNOWN_STRATEGIES,
  executionMode,
}: StrategyAcceptancePanelProps) {
  const gate = isAggregateAcceptancePassing(acceptance, enabledStrategies);
  const agg = acceptance?.aggregate_acceptance;
  const enabledSet = new Set(enabledStrategies);

  const strategyNames = Array.from(
    new Set([
      ...KNOWN_STRATEGIES,
      ...enabledStrategies,
      ...Object.keys(acceptance?.by_strategy || {}),
    ])
  );

  return (
    <section
      aria-label="Strategy Acceptance Gate"
      className="bg-[#0c111c] border border-[#1c2536] rounded-md overflow-hidden"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[#1c2536] bg-[#0a0f19]">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
          <h2 className="text-xs font-semibold text-[#f1f5f9]">
            Strategy Acceptance Gate (Pre-Live)
          </h2>
          <span className="text-[11px] text-[#64748b] tabular-mono">
            {acceptance
              ? `${acceptance.dataset} · ${acceptance.out_of_sample ? 'OOS Verified' : 'IN-SAMPLE ONLY'}`
              : 'No walk-forward report loaded'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-mono">
          <span className="text-[#8b9bb4]">
            Aggregate:{' '}
            <strong className="text-[#e8eef7]">{agg ? agg.trades : 0}</strong>/200 trades
          </span>
          <span className="text-[#2c3a52]" aria-hidden="true">
            ·
          </span>
          <span className="text-[#8b9bb4]">
            Exp:{' '}
            <strong
              className={
                (agg?.expectancy_net_r ?? -1) > 0.05 ? 'text-emerald-400' : 'text-red-400'
              }
            >
              {formatExpectancyR(agg?.expectancy_net_r)}
            </strong>
          </span>
          <span className="text-[#2c3a52]" aria-hidden="true">
            ·
          </span>
          <span className="text-[#8b9bb4]">
            Sharpe:{' '}
            <strong
              className={(agg?.trade_sharpe ?? -1) > 0.5 ? 'text-emerald-400' : 'text-red-400'}
            >
              {formatSharpe(agg?.trade_sharpe)}
            </strong>
          </span>
          <span className="text-[#2c3a52]" aria-hidden="true">
            ·
          </span>
          {gate.passed ? (
            <span className="inline-flex items-center gap-1 font-semibold text-emerald-400">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>GATE PASS</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 font-semibold text-red-400">
              <XCircle className="w-3.5 h-3.5" />
              <span>GATE FAIL</span>
            </span>
          )}
        </div>
      </div>

      {/* Prominent Banner Whenever Aggregate Gate Fails */}
      {!gate.passed && (
        <div
          role="alert"
          className="px-3 py-2 bg-red-600/15 border-b border-red-500/50 text-xs text-red-100 flex flex-wrap items-start justify-between gap-2"
        >
          <div className="flex items-start gap-2">
            <AlertOctagon className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold text-red-200">
                AGGREGATE ACCEPTANCE GATE FAILED — LIVE ARMING BLOCKED
              </span>
              <span className="text-red-100/90 ml-1.5">
                {gate.reasons.join(' ')}
              </span>
            </div>
          </div>
          {executionMode === 'kite_live' && (
            <span className="text-[11px] font-semibold tabular-mono text-red-200 shrink-0">
              KITE LIVE REFUSED UNTIL PASS
            </span>
          )}
        </div>
      )}

      {/* Per-Strategy Acceptance Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-[#1c2536] text-[11px] text-[#8b9bb4] bg-[#090d16]">
              <th className="py-1.5 px-3 font-medium">Strategy</th>
              <th className="py-1.5 px-3 font-medium">Status</th>
              <th className="py-1.5 px-3 font-medium text-right">Trades (≥30)</th>
              <th className="py-1.5 px-3 font-medium text-right">Expectancy (R)</th>
              <th className="py-1.5 px-3 font-medium text-right">Sharpe (&gt;0.50)</th>
              <th className="py-1.5 px-3 font-medium text-right">Gate</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#151d2b] tabular-mono">
            {strategyNames.map((name) => {
              const metrics = acceptance?.by_strategy?.[name];
              const passed = evaluateStrategyPassed(metrics);
              const isEnabled = enabledSet.has(name);

              return (
                <tr
                  key={name}
                  className={
                    !passed && isEnabled ? 'bg-red-500/[0.04]' : 'hover:bg-[#101726]'
                  }
                >
                  <td className="py-1.5 px-3 font-semibold text-[#e8eef7] whitespace-nowrap">
                    {name}
                  </td>
                  <td className="py-1.5 px-3 text-[11px] text-[#8b9bb4] whitespace-nowrap">
                    {isEnabled ? 'Enabled' : 'Disabled'}
                  </td>
                  <td
                    className={`py-1.5 px-3 text-right ${
                      (metrics?.trades ?? 0) >= 30 ? 'text-[#e8eef7]' : 'text-red-400 font-semibold'
                    }`}
                  >
                    {metrics ? metrics.trades : '0'}
                  </td>
                  <td
                    className={`py-1.5 px-3 text-right ${
                      (metrics?.expectancy_net_r ?? -1) > 0.05
                        ? 'text-emerald-400'
                        : 'text-red-400 font-semibold'
                    }`}
                  >
                    {formatExpectancyR(metrics?.expectancy_net_r)}
                  </td>
                  <td
                    className={`py-1.5 px-3 text-right ${
                      (metrics?.trade_sharpe ?? -1) > 0.5
                        ? 'text-emerald-400'
                        : 'text-red-400 font-semibold'
                    }`}
                  >
                    {formatSharpe(metrics?.trade_sharpe)}
                  </td>
                  <td className="py-1.5 px-3 text-right whitespace-nowrap">
                    {passed ? (
                      <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>PASS</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-red-400 font-semibold">
                        <XCircle className="w-3.5 h-3.5" />
                        <span>FAIL</span>
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
