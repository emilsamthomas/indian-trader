import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertOctagon, CheckCircle2, FlaskConical, Play, TrendingUp, XCircle } from 'lucide-react';
import { quantApi } from '../api/client';
import type {
  BacktestRunResponse,
  BacktestTuneResponse,
  CncBacktestResponse,
  StrategyAcceptance,
} from '../api/types';
import {
  evaluateStrategyPassed,
  formatExpectancyR,
  formatSharpe,
  isAggregateAcceptancePassing,
} from '../utils/acceptance';
import { formatINR, formatSignedINR } from '../utils/format';

interface StrategyAcceptancePanelProps {
  acceptance: StrategyAcceptance | null | undefined;
  enabledStrategies?: string[];
  executionMode?: string;
  capitalInr?: number;
  demoMode?: boolean;
}

const KNOWN_STRATEGIES = [
  'ORB_REGIME',
  'VWAP_SMC_PULLBACK',
  'VWAP_BAND_REVERSION',
  'SQUEEZE_CLIMAX',
  'RS_LEADER_EOD',
];

type DatasetId = 'fyers_history' | 'nifty50_oct19' | 'live_recent' | 'reliance_60d';

export function StrategyAcceptancePanel({
  acceptance,
  enabledStrategies = KNOWN_STRATEGIES,
  executionMode,
  capitalInr = 30000,
  demoMode = false,
}: StrategyAcceptancePanelProps) {
  const queryClient = useQueryClient();
  const [dataset, setDataset] = useState<DatasetId>('fyers_history');
  const [capitalInput, setCapitalInput] = useState<string>(String(Math.round(capitalInr)));
  const [lastRun, setLastRun] = useState<BacktestRunResponse | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [ruleLabOpen, setRuleLabOpen] = useState(false);
  const [rulePrompt, setRulePrompt] = useState('RS_LEADER_EOD, risk 1%, max charges 15%');
  const [tuneResult, setTuneResult] = useState<BacktestTuneResponse | null>(null);
  const [cncLabOpen, setCncLabOpen] = useState(false);
  const [cncMode, setCncMode] = useState<'monthly_momentum' | 'qf_m1' | 'swing'>('qf_m1');
  const [cncResult, setCncResult] = useState<CncBacktestResponse | null>(null);

  const historyQuery = useQuery({
    queryKey: ['history-status', demoMode],
    queryFn: () => quantApi.getHistoryStatus('5m', demoMode),
    staleTime: 60_000,
    retry: false,
  });
  const hist = historyQuery.data;

  const cncSignalsQuery = useQuery({
    queryKey: ['cnc-signals', capitalInput],
    queryFn: () => {
      const cap = Number(capitalInput);
      return quantApi.getCncSignals(Number.isFinite(cap) && cap >= 5000 ? cap : capitalInr, 3);
    },
    enabled: cncLabOpen && !demoMode,
    staleTime: 120_000,
    retry: false,
  });

  const cncMutation = useMutation({
    mutationFn: () => {
      const cap = Number(capitalInput);
      return quantApi.runCncBacktest({
        mode: cncMode,
        capital_inr: Number.isFinite(cap) && cap >= 5000 ? cap : capitalInr,
        top_k: 3,
      });
    },
    onSuccess: (res) => {
      setCncResult(res);
      if (!res.ok) {
        setActionError(res.error || 'CNC 5Y backtest failed.');
      } else {
        setActionError(null);
      }
    },
    onError: (err: Error) => {
      setActionError(err.message);
    },
  });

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

  const backtestMutation = useMutation({
    mutationFn: () => {
      const cap = Number(capitalInput);
      return quantApi.runBacktest(
        {
          dataset,
          capital_inr: Number.isFinite(cap) && cap >= 5000 ? cap : capitalInr,
          enabled_strategies: enabledStrategies,
        },
        demoMode
      );
    },
    onSuccess: (res) => {
      setLastRun(res);
      if (!res.ok) {
        setActionError(res.error || 'Backtest failed.');
      } else {
        setActionError(null);
        void queryClient.invalidateQueries({ queryKey: ['state'] });
      }
    },
    onError: (err: Error) => {
      setActionError(err.message);
    },
  });

  const tuneMutation = useMutation({
    mutationFn: () => {
      const cap = Number(capitalInput);
      return quantApi.tuneBacktest(
        {
          dataset,
          rule_prompt: rulePrompt,
          capital_inr: Number.isFinite(cap) && cap >= 5000 ? cap : capitalInr,
        },
        demoMode
      );
    },
    onSuccess: (res) => {
      setTuneResult(res);
      if (!res.ok) {
        setActionError(res.error || 'Rule Lab stress test failed.');
      } else {
        setActionError(null);
      }
    },
    onError: (err: Error) => {
      setActionError(err.message);
    },
  });

  const toggleStrategyMutation = useMutation({
    mutationFn: (nextEnabled: string[]) =>
      quantApi.updateAutopilotConfig({ enabled_strategies: nextEnabled }, demoMode),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['state'] });
    },
    onError: (err: Error) => {
      setActionError(err.message);
    },
  });

  const handleToggleStrategy = (name: string) => {
    const isCurrentlyEnabled = enabledSet.has(name);
    if (isCurrentlyEnabled && enabledStrategies.length <= 1) {
      setActionError('At least one strategy must remain enabled.');
      return;
    }
    const next = isCurrentlyEnabled
      ? enabledStrategies.filter((s) => s !== name)
      : [...enabledStrategies, name];
    toggleStrategyMutation.mutate(next);
  };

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

        <div className="flex flex-wrap items-center gap-2 text-[11px] tabular-mono">
          {/* Interactive Walk-Forward Controls */}
          <div className="flex flex-wrap items-center gap-1.5 mr-1">
            <select
              aria-label="Backtest dataset"
              value={dataset}
              onChange={(e) => setDataset(e.target.value as DatasetId)}
              className="px-2 py-0.5 text-[11px] bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
            >
              <option value="fyers_history">
                {hist && hist.symbols_count > 0
                  ? `fyers_history (${hist.symbols_count} sym · ${hist.total_mb} MB)`
                  : 'fyers_history (run fetch-history.mjs)'}
              </option>
              <option value="nifty50_oct19">nifty50_oct19 (24 sym)</option>
              <option value="live_recent">live_recent (12 sym)</option>
              <option value="reliance_60d">reliance_60d (60d)</option>
            </select>
            <input
              type="number"
              min={5000}
              step={5000}
              aria-label="Backtest capital INR"
              value={capitalInput}
              onChange={(e) => setCapitalInput(e.target.value)}
              className="w-20 px-2 py-0.5 text-[11px] bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
              title="Capital (INR) for walk-forward sizing"
            />
            <button
              type="button"
              disabled={backtestMutation.isPending}
              onClick={() => backtestMutation.mutate()}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-sky-200 bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 rounded transition-colors cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3 h-3" />
              <span>{backtestMutation.isPending ? 'Running…' : 'Run Backtest'}</span>
            </button>
            <button
              type="button"
              onClick={() => setRuleLabOpen((prev) => !prev)}
              className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold border rounded transition-colors cursor-pointer ${
                ruleLabOpen
                  ? 'text-violet-200 bg-violet-500/25 border-violet-400/50'
                  : 'text-[#94a3b8] bg-[#070a10] hover:text-violet-200 border-[#243044]'
              }`}
              title="Test natural-language rules with 2x cost stress & Deflated Sharpe Ratio"
            >
              <FlaskConical className="w-3 h-3" />
              <span>Rule Lab</span>
            </button>
            <button
              type="button"
              onClick={() => setCncLabOpen((prev) => !prev)}
              className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold border rounded transition-colors cursor-pointer ${
                cncLabOpen
                  ? 'text-emerald-200 bg-emerald-500/20 border-emerald-400/50'
                  : 'text-[#94a3b8] bg-[#070a10] hover:text-emerald-200 border-[#243044]'
              }`}
              title="5-Year Daily Equity Delivery (CNC) Momentum & Swing Lab with real Zerodha CNC charges"
            >
              <TrendingUp className="w-3 h-3" />
              <span>CNC 5Y Lab</span>
            </button>
          </div>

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

      {/* Rule Lab Drawer (NL Parser + 2x Cost Stress + Deflated Sharpe Ratio) */}
      {ruleLabOpen && (
        <div className="px-3 py-2.5 bg-[#090d16] border-b border-violet-500/30 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={rulePrompt}
              onChange={(e) => setRulePrompt(e.target.value)}
              placeholder='e.g. "RS_LEADER_EOD, min RR 1.8, max charges 15%, risk 1%"'
              className="flex-1 min-w-[220px] px-2.5 py-1 text-xs bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] placeholder:text-[#4b5b73] focus:outline-none focus:border-violet-400"
            />
            <button
              type="button"
              disabled={tuneMutation.isPending}
              onClick={() => tuneMutation.mutate()}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-violet-100 bg-violet-600/25 hover:bg-violet-600/35 border border-violet-500/50 rounded transition-colors cursor-pointer disabled:opacity-50"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              <span>{tuneMutation.isPending ? 'Stress Testing…' : 'Test 2x Cost + DSR'}</span>
            </button>
          </div>
          {tuneResult?.ok && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] tabular-mono text-[#cbd5e1] bg-[#0c111c] border border-[#1c2536] rounded px-2.5 py-1.5">
              <span>
                Parsed: RR≥<strong>{tuneResult.applied_profile?.min_net_rr}</strong> · Fees≤
                <strong>{tuneResult.applied_profile?.max_charge_to_risk_pct}%</strong> · Risk{' '}
                <strong>{tuneResult.applied_profile?.risk_per_trade_pct}%</strong>
              </span>
              <span>
                1x OOS Exp:{' '}
                <strong
                  className={
                    (tuneResult.baseline_oos?.expectancy_r ?? -1) > 0
                      ? 'text-emerald-400'
                      : 'text-red-400'
                  }
                >
                  {formatExpectancyR(tuneResult.baseline_oos?.expectancy_r)}
                </strong>{' '}
                ({tuneResult.baseline_oos?.trades ?? 0} tr)
              </span>
              <span>
                2x Cost Exp:{' '}
                <strong
                  className={
                    (tuneResult.stress_2x_oos?.expectancy_r ?? -1) > 0
                      ? 'text-emerald-400'
                      : 'text-red-400'
                  }
                >
                  {formatExpectancyR(tuneResult.stress_2x_oos?.expectancy_r)}
                </strong>
              </span>
              <span>
                DSR ({tuneResult.dsr?.trials ?? 12} trials):{' '}
                <strong
                  className={tuneResult.dsr?.pass ? 'text-emerald-400' : 'text-amber-300'}
                >
                  {((tuneResult.dsr?.dsr ?? 0) * 100).toFixed(1)}%
                </strong>
              </span>
              <span
                className={`font-semibold ${
                  tuneResult.dsr?.pass ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                {tuneResult.dsr?.pass ? 'ROBUST EDGE' : 'NEEDS MORE OOS / LOWER COST'}
              </span>
            </div>
          )}
        </div>
      )}

      {/* CNC 5Y Delivery Lab Drawer (Real Zerodha CNC Charges: ₹0 brok + 0.1% buy/sell STT + ₹15.34 DP) */}
      {cncLabOpen && (
        <div className="px-3 py-2.5 bg-[#081014] border-b border-emerald-500/30 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="CNC strategy mode"
                value={cncMode}
                onChange={(e) => setCncMode(e.target.value as 'monthly_momentum' | 'qf_m1' | 'swing')}
                className="px-2 py-1 text-xs bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-emerald-400"
              >
                <option value="qf_m1">QF-M1 Residual Momentum (12-1M + Mkt 200-DMA Cash)</option>
                <option value="monthly_momentum">Plain Monthly Momentum (Top-3 · 12M &gt; 200-DMA)</option>
                <option value="swing">Daily Swing (RSI2 / RS Breakout / 50-DMA)</option>
              </select>
              <button
                type="button"
                disabled={cncMutation.isPending}
                onClick={() => cncMutation.mutate()}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-emerald-100 bg-emerald-600/25 hover:bg-emerald-600/35 border border-emerald-500/50 rounded transition-colors cursor-pointer disabled:opacity-50"
              >
                <TrendingUp className="w-3.5 h-3.5" />
                <span>{cncMutation.isPending ? 'Running 5Y CNC…' : 'Run 5Y CNC Backtest'}</span>
              </button>
            </div>
            <span className="text-[11px] tabular-mono text-[#7c93a8]">
              Real Zerodha CNC: ₹0 brok · 0.1% buy/sell STT · ₹15.34 DP sell fee
            </span>
          </div>

          {cncResult?.ok && cncResult.overall && (
            <div className="space-y-1.5 text-[11px] tabular-mono text-[#cbd5e1] bg-[#0b131b] border border-[#1c2b3a] rounded px-2.5 py-2">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="text-emerald-300 font-semibold">
                  Overall ({cncResult.symbols_count} syms · {cncResult.date_range}):
                </span>
                <span>
                  Net:{' '}
                  <strong
                    className={
                      cncResult.overall.net_pnl_inr >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }
                  >
                    {formatSignedINR(cncResult.overall.net_pnl_inr)} ({cncResult.overall.cagr_pct}%
                    CAGR)
                  </strong>
                </span>
                <span>
                  PF: <strong>{cncResult.overall.profit_factor}</strong>
                </span>
                <span>
                  Charges: <strong className="text-amber-300">{formatINR(cncResult.overall.total_charges_inr)}</strong>
                </span>
                <span>
                  Max DD: <strong>{cncResult.overall.max_drawdown_pct}%</strong>
                </span>
                <span>
                  Trades: <strong>{cncResult.overall.trades}</strong> (WR {cncResult.overall.win_rate_pct}%)
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[#94a3b8]">
                {cncResult.in_sample && (
                  <span>
                    IS (70%):{' '}
                    <strong
                      className={
                        cncResult.in_sample.net_pnl_inr >= 0 ? 'text-emerald-400' : 'text-red-400'
                      }
                    >
                      {formatSignedINR(cncResult.in_sample.net_pnl_inr)}
                    </strong>{' '}
                    (PF {cncResult.in_sample.profit_factor})
                  </span>
                )}
                {cncResult.out_of_sample && (
                  <span>
                    OOS (30%):{' '}
                    <strong
                      className={
                        cncResult.out_of_sample.net_pnl_inr >= 0 ? 'text-emerald-400' : 'text-red-400'
                      }
                    >
                      {formatSignedINR(cncResult.out_of_sample.net_pnl_inr)}
                    </strong>{' '}
                    (PF {cncResult.out_of_sample.profit_factor})
                  </span>
                )}
                {cncResult.stress_2x?.overall && (
                  <span>
                    2x Cost Overall:{' '}
                    <strong
                      className={
                        cncResult.stress_2x.overall.net_pnl_inr >= 0
                          ? 'text-emerald-400'
                          : 'text-red-400'
                      }
                    >
                      {formatSignedINR(cncResult.stress_2x.overall.net_pnl_inr)} (
                      {cncResult.stress_2x.overall.cagr_pct}% CAGR)
                    </strong>
                  </span>
                )}
              </div>
              {cncResult.post_tax && cncResult.benchmark_nifty50_ew && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 border-t border-[#1c2b3a] text-[#cbd5e1]">
                  <span>
                    After 20% STCG ({formatINR(cncResult.post_tax.stcg_tax_inr)} tax):{' '}
                    <strong
                      className={
                        cncResult.post_tax.cagr_pct >= 0 ? 'text-emerald-300' : 'text-red-400'
                      }
                    >
                      {formatSignedINR(cncResult.post_tax.net_pnl_inr)} ({cncResult.post_tax.cagr_pct}%
                      CAGR)
                    </strong>
                  </span>
                  <span>
                    NIFTY 50 EW Buy &amp; Hold:{' '}
                    <strong className="text-sky-300">
                      {cncResult.benchmark_nifty50_ew.cagr_pct}% CAGR
                    </strong>{' '}
                    (Max DD {cncResult.benchmark_nifty50_ew.max_drawdown_pct}%)
                  </span>
                  <span>
                    Post-Tax Alpha:{' '}
                    <strong
                      className={
                        cncResult.post_tax.alpha_vs_benchmark_cagr_pct >= 0
                          ? 'text-emerald-400'
                          : 'text-amber-400'
                      }
                    >
                      {cncResult.post_tax.alpha_vs_benchmark_cagr_pct >= 0 ? '+' : ''}
                      {cncResult.post_tax.alpha_vs_benchmark_cagr_pct}%/yr
                    </strong>
                  </span>
                  {cncResult.market_200dma_cash_gate && (
                    <span className="text-[#94a3b8]">
                      Cash Gate: <strong>{cncResult.cash_days_pct ?? 0}%</strong> days in cash
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {cncSignalsQuery.data?.ok && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] tabular-mono">
              <div className="bg-[#0b131b] border border-[#1c2b3a] rounded px-2.5 py-1.5">
                <div className="text-[10px] uppercase tracking-wider text-emerald-400 font-semibold mb-1">
                  Monthly Momentum Top-3 ({cncSignalsQuery.data.date || 'latest'})
                </div>
                {cncSignalsQuery.data.monthly_top_picks.length ? (
                  <div className="space-y-1">
                    {cncSignalsQuery.data.monthly_top_picks.map((p) => (
                      <div key={p.symbol} className="flex items-center justify-between text-[#e2e8f0]">
                        <span>
                          <strong>{p.symbol}</strong> · {formatINR(p.ltp)}
                        </span>
                        <span className="text-emerald-400">
                          +{p.ret_6m_pct}% (6M) · {p.suggested_qty} qty
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[#64748b]">No stocks currently above 200-DMA.</div>
                )}
              </div>

              <div className="bg-[#0b131b] border border-[#1c2b3a] rounded px-2.5 py-1.5">
                <div className="text-[10px] uppercase tracking-wider text-sky-400 font-semibold mb-1">
                  Daily Swing Setups ({cncSignalsQuery.data.swing_signals.length} matched)
                </div>
                {cncSignalsQuery.data.swing_signals.length ? (
                  <div className="space-y-1">
                    {cncSignalsQuery.data.swing_signals.slice(0, 3).map((s) => (
                      <div key={`${s.symbol}-${s.strategy}`} className="flex items-center justify-between text-[#e2e8f0]">
                        <span>
                          <strong>{s.symbol}</strong>{' '}
                          <span className="text-[#7c93a8]">{s.strategy.replace('CNC_', '')}</span>
                        </span>
                        <span className="text-sky-300">
                          {formatINR(s.entry_ref)} · {s.suggested_qty}q · fee ~{formatINR(s.est_cnc_charges_inr)}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[#64748b]">No daily swing setups on latest close.</div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Last Run Metrics Strip */}
      {lastRun?.ok && lastRun.report && (
        <div className="px-3 py-1.5 bg-sky-500/10 border-b border-sky-500/30 text-[11px] text-sky-100 flex flex-wrap items-center gap-x-4 gap-y-1 tabular-mono">
          <span>
            Last Run ({lastRun.dataset}, {lastRun.symbols_count} syms · {lastRun.report.sessions_tested}d):
          </span>
          <span>
            Win Rate: <strong>{lastRun.report.win_rate_pct}%</strong>
          </span>
          <span>
            PF: <strong>{lastRun.report.profit_factor}</strong>
          </span>
          <span>
            Net P&amp;L:{' '}
            <strong className={lastRun.report.net_pnl_inr >= 0 ? 'text-emerald-300' : 'text-red-300'}>
              {formatSignedINR(lastRun.report.net_pnl_inr)}
            </strong>
          </span>
          <span>
            Charges: <strong>{formatINR(lastRun.report.total_charges_inr)}</strong>
          </span>
          <span>
            Max DD: <strong>{lastRun.report.max_drawdown_pct}%</strong>
          </span>
        </div>
      )}

      {actionError && (
        <div className="px-3 py-1.5 bg-amber-500/15 border-b border-amber-500/40 text-xs text-amber-200">
          {actionError}
        </div>
      )}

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
                  <td className="py-1.5 px-3 text-[11px] whitespace-nowrap">
                    <button
                      type="button"
                      disabled={toggleStrategyMutation.isPending}
                      onClick={() => handleToggleStrategy(name)}
                      className={`px-2 py-0.5 rounded border text-[10px] font-semibold transition-colors cursor-pointer ${
                        isEnabled
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/25'
                          : 'bg-[#0e1524] text-[#64748b] border-[#243044] hover:text-[#cbd5e1]'
                      }`}
                      title={`Click to ${isEnabled ? 'disable' : 'enable'} ${name}`}
                    >
                      {isEnabled ? 'Enabled' : 'Disabled'}
                    </button>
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
