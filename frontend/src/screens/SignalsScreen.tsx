import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { quantApi } from '../api/client';
import type { DaemonState, TradeSide } from '../api/types';
import { evaluateSignalEconomics, formatINR } from '../utils/format';

interface SignalsScreenProps {
  daemonState?: DaemonState;
  demoMode: boolean;
  isVisible: boolean;
  onInspectChart: (symbol: string) => void;
  onValidateSignal: (symbol: string, side: TradeSide) => void;
}

export function SignalsScreen({
  daemonState,
  demoMode,
  isVisible,
  onInspectChart,
  onValidateSignal,
}: SignalsScreenProps) {
  const [filterMode, setFilterMode] = useState<'all' | 'qualified'>('all');
  const [query, setQuery] = useState('');

  const isArmed = Boolean(daemonState?.running);
  const signalsQuery = useQuery({
    queryKey: ['signals', demoMode],
    queryFn: () => quantApi.getSignals(demoMode),
    refetchInterval: isVisible ? (isArmed ? 5000 : 30000) : false,
    refetchIntervalInBackground: false,
  });

  const rows = useMemo(() => {
    const raw = signalsQuery.data?.signals || daemonState?.latest_signals || [];
    const riskProfile = daemonState?.risk_profile;
    const q = query.trim().toUpperCase();

    return raw
      .map((sig) => ({
        signal: sig,
        econ: evaluateSignalEconomics(sig, riskProfile),
        qualified: sig.score >= 70,
      }))
      .filter((item) => {
        if (filterMode === 'qualified' && !item.qualified) return false;
        if (q && !item.signal.symbol.toUpperCase().includes(q) && !item.signal.strategy.toUpperCase().includes(q)) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.signal.score - a.signal.score);
  }, [signalsQuery.data, daemonState?.latest_signals, daemonState?.risk_profile, filterMode, query]);

  const qualifiedCount = rows.filter((r) => r.qualified).length;
  const highDragCount = rows.filter((r) => r.econ.chargeToRiskPct > 20).length;

  return (
    <div className="flex flex-col gap-3">
      {/* Screen Header & Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 bg-[#0c111c] border border-[#1c2536] rounded-md">
        <div>
          <h1 className="text-sm font-semibold text-[#f1f5f9]">Scored Signal Candidates</h1>
          <p className="text-xs text-[#8b9bb4] tabular-mono">
            {rows.length} candidate(s) · {qualifiedCount} qualified (score ≥ 70) · {highDragCount} high charge drag (&gt;20%)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-[#64748b] absolute left-2.5 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter symbol or strategy"
              aria-label="Filter signals"
              className="w-44 pl-7 pr-2.5 py-1 text-xs bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] placeholder:text-[#64748b] focus:outline-none focus:border-sky-500"
            />
          </div>

          <div className="flex items-center p-0.5 bg-[#070a10] border border-[#1c2536] rounded">
            <button
              type="button"
              onClick={() => setFilterMode('all')}
              className={`px-2.5 py-1 text-xs rounded transition-colors cursor-pointer whitespace-nowrap ${
                filterMode === 'all'
                  ? 'bg-[#172133] text-[#f1f5f9] font-medium'
                  : 'text-[#8b9bb4] hover:text-[#e8eef7]'
              }`}
            >
              All Signals
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('qualified')}
              className={`px-2.5 py-1 text-xs rounded transition-colors cursor-pointer whitespace-nowrap ${
                filterMode === 'qualified'
                  ? 'bg-emerald-500/20 text-emerald-300 font-medium'
                  : 'text-[#8b9bb4] hover:text-[#e8eef7]'
              }`}
            >
              Score ≥ 70
            </button>
          </div>
        </div>
      </div>

      {/* Signals Table */}
      <div className="bg-[#0c111c] border border-[#1c2536] rounded-md overflow-x-auto">
        {signalsQuery.isLoading ? (
          <div className="p-6 text-xs text-[#8b9bb4] tabular-mono">Fetching scored candidates…</div>
        ) : signalsQuery.isError ? (
          <div className="p-6 text-xs text-red-400">
            Failed to load /api/signals: {(signalsQuery.error as Error).message}
          </div>
        ) : rows.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm font-medium text-[#cbd5e1]">No active signal candidates</p>
            <p className="text-xs text-[#8b9bb4] mt-1">
              Candidates populate automatically when the daemon scans NSE sessions between 09:30 and 13:30 IST.
            </p>
          </div>
        ) : (
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#1c2536] text-[11px] font-medium text-[#8b9bb4] bg-[#090d16]">
                <th className="py-2 px-3">Symbol</th>
                <th className="py-2 px-2">Side</th>
                <th className="py-2 px-2">Strategy</th>
                <th className="py-2 px-2 text-right">Score</th>
                <th className="py-2 px-2 text-right">Entry</th>
                <th className="py-2 px-2 text-right">Stop</th>
                <th className="py-2 px-2 text-right">Target</th>
                <th className="py-2 px-2 text-right">Net R:R</th>
                <th className="py-2 px-2 text-right">Charge / Risk</th>
                <th className="py-2 px-3">Rationale</th>
                <th className="py-2 px-3 text-right">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#151d2b] text-xs">
              {rows.map(({ signal, econ, qualified }) => {
                const highDrag = econ.chargeToRiskPct > 20;
                return (
                  <tr
                    key={`${signal.symbol}-${signal.strategy}-${signal.hhmm || ''}`}
                    className={`transition-colors ${
                      qualified
                        ? 'bg-emerald-500/[0.06] hover:bg-emerald-500/[0.11]'
                        : 'hover:bg-[#111827]'
                    }`}
                  >
                    <td className="py-2.5 px-3 tabular-mono whitespace-nowrap">
                      <span className="font-semibold text-[#f1f5f9]">{signal.symbol}</span>
                      {signal.hhmm && (
                        <span className="text-[11px] text-[#64748b] ml-1.5">{signal.hhmm}</span>
                      )}
                    </td>
                    <td className="py-2.5 px-2 tabular-mono whitespace-nowrap font-semibold">
                      <span className={signal.side === 'LONG' ? 'text-emerald-400' : 'text-red-400'}>
                        {signal.side}
                      </span>
                    </td>
                    <td className="py-2.5 px-2 text-[#cbd5e1] whitespace-nowrap">
                      {signal.strategy}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-mono whitespace-nowrap">
                      <span
                        className={`font-semibold ${
                          qualified ? 'text-emerald-300' : 'text-[#94a3b8]'
                        }`}
                      >
                        {signal.score}
                      </span>
                      {qualified && (
                        <span className="ml-1.5 text-[10px] font-semibold text-emerald-400">
                          ≥70
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-mono whitespace-nowrap text-[#e8eef7]">
                      {formatINR(signal.entry)}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-mono whitespace-nowrap text-red-400">
                      {formatINR(signal.stop)}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-mono whitespace-nowrap text-emerald-400">
                      {formatINR(signal.target)}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-mono whitespace-nowrap">
                      <span
                        className={
                          econ.netRr >= (daemonState?.risk_profile?.min_net_rr ?? 1.45)
                            ? 'text-emerald-300 font-semibold'
                            : 'text-amber-300 font-medium'
                        }
                      >
                        {econ.netRr.toFixed(2)}R
                      </span>
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-mono whitespace-nowrap">
                      {highDrag ? (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-red-500/20 border border-red-500/50 text-red-300 font-semibold text-[11px]">
                          {econ.chargeToRiskPct.toFixed(1)}% &gt;20%
                        </span>
                      ) : (
                        <span className="text-[#cbd5e1]">{econ.chargeToRiskPct.toFixed(1)}%</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-[#94a3b8] max-w-[260px] truncate" title={signal.rationale}>
                      {signal.rationale || '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onInspectChart(signal.symbol)}
                          className="px-2 py-1 text-[11px] font-medium text-[#cbd5e1] bg-[#141c2c] hover:bg-[#1d283d] border border-[#243044] rounded transition-colors cursor-pointer"
                        >
                          Chart
                        </button>
                        <button
                          type="button"
                          onClick={() => onValidateSignal(signal.symbol, signal.side)}
                          className="px-2 py-1 text-[11px] font-medium text-sky-300 bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/30 rounded transition-colors cursor-pointer"
                        >
                          Validate
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
