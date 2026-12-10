import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Clock, Search } from 'lucide-react';
import { quantApi } from '../api/client';
import type {
  CandleInterval,
  DaemonState,
  FixedScalePct,
  OpenPosition,
  SignalCandidate,
} from '../api/types';
import { FixedScaleChart } from '../components/FixedScaleChart';
import { StrategyAcceptancePanel } from '../components/StrategyAcceptancePanel';
import {
  computeFlatByCountdown,
  formatINR,
  formatNumber,
  formatPct,
  formatSignedINR,
} from '../utils/format';

interface TerminalScreenProps {
  symbol: string;
  onSymbolChange: (symbol: string) => void;
  onOpenValidator: (symbol: string) => void;
  daemonState?: DaemonState;
  demoMode: boolean;
  isVisible: boolean;
  nowMs: number;
}

const DEFAULT_QUICK_SYMBOLS = ['RELIANCE', 'HDFCBANK', 'ICICIBANK', 'TCS', 'SBIN', 'INFY', 'BEL', 'TATAMOTORS'];

function getModeDescriptor(mode?: string): { label: string; tone: string } {
  switch (mode) {
    case 'kite_live':
      return { label: 'KITE LIVE', tone: 'text-emerald-300 border-emerald-500/40 bg-emerald-500/15' };
    case 'replay_sim':
      return { label: 'REPLAY SIM', tone: 'text-sky-300 border-sky-500/40 bg-sky-500/15' };
    default:
      return { label: 'LIVE PAPER', tone: 'text-amber-300 border-amber-500/40 bg-amber-500/15' };
  }
}

export function TerminalScreen({
  symbol,
  onSymbolChange,
  onOpenValidator,
  daemonState,
  demoMode,
  isVisible,
  nowMs,
}: TerminalScreenProps) {
  const [interval, setInterval] = useState<CandleInterval>('5m');
  const [scaleOverride, setScaleOverride] = useState<FixedScalePct | null>(null);
  const [searchText, setSearchText] = useState<string>('');
  const [watchlistSort, setWatchlistSort] = useState<
    'strength' | 'rvol' | 'movers' | 'signals' | 'footprints'
  >('strength');
  const [sectorFilter, setSectorFilter] = useState<string>('ALL');
  const [morningPrepOpen, setMorningPrepOpen] = useState<boolean>(true);

  const universeQuery = useQuery({
    queryKey: ['universe', demoMode],
    queryFn: () => quantApi.getUniverse(demoMode),
    staleTime: 5 * 60 * 1000,
  });

  const isArmed = Boolean(daemonState?.running);

  const watchlistQuery = useQuery({
    queryKey: ['watchlist-ranked', demoMode],
    queryFn: () => quantApi.getRankedWatchlist(demoMode),
    refetchInterval: isVisible ? (isArmed ? 20000 : 45000) : false,
    refetchIntervalInBackground: false,
    staleTime: 15000,
  });

  const morningPrepQuery = useQuery({
    queryKey: ['morning-prep', demoMode],
    queryFn: () => quantApi.getMorningPrep(false, demoMode),
    enabled: morningPrepOpen,
    staleTime: 120_000,
    retry: false,
  });

  const footprintsQuery = useQuery({
    queryKey: ['footprints-1m', demoMode],
    queryFn: () => quantApi.getOneMinFootprints(false, demoMode),
    enabled: watchlistSort === 'footprints',
    refetchInterval: isVisible && watchlistSort === 'footprints' ? 30_000 : false,
    staleTime: 25_000,
    retry: false,
  });
  const chartQuery = useQuery({
    queryKey: ['chart', symbol, interval, demoMode],
    queryFn: () => quantApi.getChart(symbol, interval, demoMode),
    refetchInterval: isVisible ? (isArmed ? 15000 : 30000) : false,
    refetchIntervalInBackground: false,
  });

  const recommendedScale = chartQuery.data?.snapshot?.recommended_fixed_scale_pct;
  const scalePct: FixedScalePct =
    scaleOverride ?? (recommendedScale && [10, 20, 30].includes(recommendedScale) ? recommendedScale : 10);

  const handleSymbolSelect = (nextSym: string) => {
    const clean = nextSym.trim().toUpperCase();
    if (!clean) return;
    setScaleOverride(null);
    onSymbolChange(clean);
  };

  const handleScaleChange = (pct: FixedScalePct) => {
    setScaleOverride(pct);
  };

  const openPositions: OpenPosition[] = useMemo(() => {
    if (daemonState?.computed?.open_positions_list) {
      return daemonState.computed.open_positions_list;
    }
    return Object.values(daemonState?.day_state?.open_positions || {});
  }, [daemonState]);

  const matchingPosition = useMemo(
    () => openPositions.find((p) => p.symbol.toUpperCase() === symbol.toUpperCase()) || null,
    [openPositions, symbol]
  );

  const matchingSignal: SignalCandidate | null = useMemo(
    () =>
      (daemonState?.latest_signals || []).find(
        (s) => s.symbol.toUpperCase() === symbol.toUpperCase()
      ) || null,
    [daemonState?.latest_signals, symbol]
  );

  const watchlistSectors = useMemo(() => {
    const items = watchlistQuery.data?.items || [];
    return Array.from(new Set(items.map((i) => i.industry).filter(Boolean))).sort();
  }, [watchlistQuery.data]);

  const rankedWatchlist = useMemo(() => {
    const items = watchlistQuery.data?.items || [];
    const q = searchText.trim().toUpperCase();
    const filtered = items.filter((item) => {
      if (sectorFilter !== 'ALL' && item.industry !== sectorFilter) return false;
      if (q && !item.symbol.includes(q) && !item.name.toUpperCase().includes(q)) return false;
      if (watchlistSort === 'signals' && !item.signal && !item.has_position) return false;
      return true;
    });

    const sorted = [...filtered];
    if (watchlistSort === 'rvol') {
      sorted.sort((a, b) => b.rvol - a.rvol || b.strength_score - a.strength_score);
    } else if (watchlistSort === 'movers') {
      sorted.sort((a, b) => Math.abs(b.day_change_pct) - Math.abs(a.day_change_pct));
    } else if (watchlistSort === 'signals') {
      sorted.sort((a, b) => (b.signal?.score ?? 0) - (a.signal?.score ?? 0) || b.strength_score - a.strength_score);
    } else {
      sorted.sort((a, b) => {
        if (a.has_position !== b.has_position) return a.has_position ? -1 : 1;
        return b.strength_score - a.strength_score || b.rvol - a.rvol;
      });
    }
    return sorted;
  }, [watchlistQuery.data, searchText, sectorFilter, watchlistSort]);

  const filteredUniverse = useMemo(() => {
    const list = universeQuery.data?.nifty50 || [];
    const q = searchText.trim().toUpperCase();
    if (!q) return list.slice(0, 12);
    return list
      .filter((item) => item.symbol.includes(q) || item.name.toUpperCase().includes(q))
      .slice(0, 12);
  }, [universeQuery.data, searchText]);

  const snap = chartQuery.data?.snapshot;

  const nextFlatByTarget = useMemo(() => {
    if (matchingPosition?.flat_by) return matchingPosition.flat_by;
    if (openPositions.length > 0) {
      const sorted = [...openPositions]
        .map((p) => p.flat_by || '15:00')
        .sort((a, b) => a.localeCompare(b));
      return sorted[0];
    }
    return daemonState?.risk_profile?.cas_flat_by || '15:00';
  }, [matchingPosition, openPositions, daemonState?.risk_profile?.cas_flat_by]);

  const flatByCountdown = computeFlatByCountdown(nextFlatByTarget, nowMs);
  const modeDesc = getModeDescriptor(daemonState?.execution_mode);
  const totalOpenMtm = daemonState?.day_state?.unrealized_pnl_inr ?? 0;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 lg:grid lg:grid-cols-[1fr_290px] lg:gap-3">
        {/* PRIMARY COLUMN: Chart first (critical on mobile and dominant anchor on 1366x768) */}
        <div className="flex flex-col gap-2 min-w-0">
          {/* Symbol Header Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#0c111c] border border-[#1c2536] rounded-md">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="text-base font-bold tracking-tight text-[#f1f5f9] tabular-mono">
                {symbol}
              </h1>
              {snap && (
                <>
                  <span className="text-base font-semibold text-[#f1f5f9] tabular-mono">
                    {formatINR(snap.last_price)}
                  </span>
                  <span
                    className={`text-xs font-semibold tabular-mono ${
                      snap.day_change_pct >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {formatPct(snap.day_change_pct)}
                  </span>
                  <span className="text-xs text-[#8b9bb4]">
                    {snap.industry} · {snap.nifty50 ? 'NIFTY50' : 'NSE EQ'}
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (searchText.trim()) {
                    handleSymbolSelect(searchText);
                    setSearchText('');
                  }
                }}
                className="relative flex items-center"
              >
                <Search className="w-3.5 h-3.5 text-[#64748b] absolute left-2.5 pointer-events-none" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Symbol (e.g. RELIANCE)"
                  aria-label="Jump to NSE symbol"
                  className="w-40 sm:w-48 pl-7 pr-2.5 py-1 text-xs tabular-mono bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] placeholder:text-[#64748b] focus:outline-none focus:border-sky-500"
                />
              </form>
              <button
                type="button"
                onClick={() => onOpenValidator(symbol)}
                className="px-2.5 py-1 text-xs font-medium text-sky-300 bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/30 rounded transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Validate
              </button>
            </div>
          </div>

          {/* Chart Area */}
          <div className="h-[380px] sm:h-[420px] lg:h-[440px]">
            {chartQuery.isLoading ? (
              <div className="h-full flex items-center justify-center bg-[#090d16] border border-[#1c2536] rounded-md text-xs text-[#8b9bb4] tabular-mono">
                Loading {symbol} {interval} bars…
              </div>
            ) : chartQuery.isError ? (
              <div className="h-full flex flex-col items-center justify-center gap-2 bg-[#090d16] border border-red-500/30 rounded-md p-6 text-center">
                <p className="text-sm font-semibold text-red-400">
                  Chart data unavailable for {symbol}
                </p>
                <p className="text-xs text-[#8b9bb4] max-w-md">
                  {(chartQuery.error as Error).message}. Check backend connectivity or enable Demo Mode to inspect the terminal layout.
                </p>
              </div>
            ) : (
              <FixedScaleChart
                symbol={symbol}
                candles={chartQuery.data?.candles || []}
                vwapSeries={chartQuery.data?.vwap_series || []}
                instBarTimes={chartQuery.data?.institutional_bar_times || []}
                levels={snap?.levels}
                smc={snap?.smc}
                prevClose={snap?.prev_close ?? null}
                scalePct={scalePct}
                onScalePctChange={handleScaleChange}
                interval={interval}
                onIntervalChange={setInterval}
                openPosition={matchingPosition}
                candidateSignal={matchingSignal}
              />
            )}
          </div>

          {/* PANELS BENEATH CHART: Flat-By Countdown, Mode Badge, Position MTM */}
          <div
            aria-label="Execution Status Beneath Chart"
            className="grid grid-cols-1 sm:grid-cols-3 gap-2"
          >
            {/* 1. Flat-By Countdown */}
            <div className="bg-[#0c111c] border border-[#1c2536] rounded-md px-3 py-2 flex flex-col justify-between">
              <div className="flex items-center justify-between text-[11px] text-[#8b9bb4]">
                <span className="inline-flex items-center gap-1 font-medium">
                  <Clock className="w-3 h-3 text-[#64748b]" />
                  <span>Flat-By Countdown</span>
                </span>
                <span className="tabular-mono">{nextFlatByTarget} IST</span>
              </div>
              <div className="mt-1 flex items-baseline justify-between gap-2 tabular-mono">
                <span
                  className={`text-sm font-bold ${
                    flatByCountdown.past
                      ? 'text-red-400'
                      : flatByCountdown.urgent
                        ? 'text-amber-300'
                        : 'text-[#f1f5f9]'
                  }`}
                >
                  {flatByCountdown.label}
                </span>
                <span className="text-[11px] text-[#64748b]">
                  {matchingPosition
                    ? `${matchingPosition.symbol} ${matchingPosition.cas ? 'CAS' : 'EQ'}`
                    : openPositions.length > 0
                      ? 'Earliest MIS exit'
                      : 'CAS session cutoff'}
                </span>
              </div>
            </div>

            {/* 2. Mode Badge & Daemon Poll State */}
            <div className="bg-[#0c111c] border border-[#1c2536] rounded-md px-3 py-2 flex flex-col justify-between">
              <div className="flex items-center justify-between text-[11px] text-[#8b9bb4]">
                <span className="font-medium">Execution Mode</span>
                <span className="tabular-mono">
                  {isArmed ? 'ARMED · 5s poll' : 'IDLE · 30s poll'}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between gap-2">
                <span
                  className={`inline-flex items-center px-1.5 py-0.5 text-[11px] font-bold tabular-mono border rounded ${modeDesc.tone}`}
                >
                  {modeDesc.label}
                </span>
                <span
                  className="text-[11px] tabular-mono text-sky-300 truncate"
                  title={daemonState?.regime?.summary}
                >
                  {daemonState?.regime?.regime || 'IDLE'}
                  {typeof daemonState?.regime?.breadth_above_vwap_pct === 'number'
                    ? ` · ${daemonState.regime.breadth_above_vwap_pct.toFixed(0)}% > VWAP`
                    : ''}
                  {typeof daemonState?.regime?.avg_choppiness === 'number'
                    ? ` · CHOP ${daemonState.regime.avg_choppiness.toFixed(0)}`
                    : ''}
                </span>
              </div>
            </div>

            {/* 3. Position MTM */}
            <div className="bg-[#0c111c] border border-[#1c2536] rounded-md px-3 py-2 flex flex-col justify-between">
              <div className="flex items-center justify-between text-[11px] text-[#8b9bb4]">
                <span className="font-medium">
                  {matchingPosition ? `${matchingPosition.symbol} MTM` : 'Open Position MTM'}
                </span>
                <span className="tabular-mono">
                  {matchingPosition
                    ? `${matchingPosition.side} ×${matchingPosition.qty}`
                    : `${openPositions.length} open`}
                </span>
              </div>
              <div className="mt-1 flex items-baseline justify-between gap-2 tabular-mono">
                <span
                  className={`text-sm font-bold ${
                    (matchingPosition ? matchingPosition.unrealized_pnl_inr : totalOpenMtm) >= 0
                      ? 'text-emerald-400'
                      : 'text-red-400'
                  }`}
                >
                  {formatSignedINR(
                    matchingPosition ? matchingPosition.unrealized_pnl_inr : totalOpenMtm
                  )}
                </span>
                <span className="text-[11px] text-[#64748b] truncate">
                  {matchingPosition
                    ? `All MTM: ${formatSignedINR(totalOpenMtm)}`
                    : `Day Net: ${formatSignedINR(daemonState?.computed?.net_day_pnl_inr ?? 0)}`}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT SIDE RAIL: Compact Levels, Regime & Watchlist (stacks below chart on mobile) */}
        <aside className="flex flex-col gap-3 min-h-0">
          {/* Session Snapshot & Key Levels */}
          <section className="bg-[#0c111c] border border-[#1c2536] rounded-md p-3">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-xs font-semibold text-[#cbd5e1]">Key Levels &amp; Telemetry</h2>
              <span className="text-[11px] tabular-mono text-[#8b9bb4]">
                {chartQuery.data?.source ? chartQuery.data.source.split(' ')[0] : '—'}
              </span>
            </div>

            <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs tabular-mono">
              <div className="flex justify-between py-0.5 border-b border-[#151d2b]">
                <dt className="text-[#8b9bb4]">VWAP</dt>
                <dd className="text-amber-300 font-medium">{formatINR(snap?.vwap)}</dd>
              </div>
              <div className="flex justify-between py-0.5 border-b border-[#151d2b]">
                <dt className="text-[#8b9bb4]">VWAP Δ</dt>
                <dd
                  className={
                    (snap?.vwap_dist_pct ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'
                  }
                >
                  {formatPct(snap?.vwap_dist_pct)}
                </dd>
              </div>
              <div className="flex justify-between py-0.5 border-b border-[#151d2b]">
                <dt className="text-[#8b9bb4]">ORH</dt>
                <dd className="text-sky-300">{formatINR(snap?.levels?.or_high)}</dd>
              </div>
              <div className="flex justify-between py-0.5 border-b border-[#151d2b]">
                <dt className="text-[#8b9bb4]">ORL</dt>
                <dd className="text-slate-300">{formatINR(snap?.levels?.or_low)}</dd>
              </div>
              <div className="flex justify-between py-0.5 border-b border-[#151d2b]">
                <dt className="text-[#8b9bb4]">PDH</dt>
                <dd className="text-[#e8eef7]">{formatINR(snap?.levels?.pdh)}</dd>
              </div>
              <div className="flex justify-between py-0.5 border-b border-[#151d2b]">
                <dt className="text-[#8b9bb4]">PDL</dt>
                <dd className="text-[#e8eef7]">{formatINR(snap?.levels?.pdl)}</dd>
              </div>
              <div className="flex justify-between py-0.5">
                <dt className="text-[#8b9bb4]">RVOL</dt>
                <dd className={(snap?.rvol ?? 0) >= 1.5 ? 'text-cyan-300 font-semibold' : 'text-[#e8eef7]'}>
                  {formatNumber(snap?.rvol)}x
                </dd>
              </div>
              <div className="flex justify-between py-0.5">
                <dt className="text-[#8b9bb4]">CHOP-14</dt>
                <dd
                  className={
                    (snap?.choppiness_14 ?? 50) > 58
                      ? 'text-red-400'
                      : (snap?.choppiness_14 ?? 50) < 42
                        ? 'text-emerald-400'
                        : 'text-amber-300'
                  }
                >
                  {formatNumber(snap?.choppiness_14, 1)}
                </dd>
              </div>
            </dl>
          </section>

          {/* Session P&L & Open Positions Quick List */}
          <section className="bg-[#0c111c] border border-[#1c2536] rounded-md p-3">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-xs font-semibold text-[#cbd5e1]">Session Summary</h2>
              <span className="text-[11px] tabular-mono text-[#8b9bb4]">
                {daemonState?.day_state?.trades_taken ?? 0}/{daemonState?.risk_profile?.max_trades_per_day ?? 3} trades
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs tabular-mono mb-2 pb-2 border-b border-[#151d2b]">
              <div>
                <div className="text-[11px] text-[#8b9bb4]">Net Day P&amp;L</div>
                <div
                  className={`font-semibold text-sm ${
                    (daemonState?.computed?.net_day_pnl_inr ?? 0) >= 0
                      ? 'text-emerald-400'
                      : 'text-red-400'
                  }`}
                >
                  {formatSignedINR(daemonState?.computed?.net_day_pnl_inr ?? 0)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#8b9bb4]">Charges</div>
                <div className="font-semibold text-sm text-[#cbd5e1]">
                  {formatINR(daemonState?.day_state?.total_charges_inr ?? 0)}
                </div>
              </div>
            </div>

            {openPositions.length > 0 ? (
              <div className="flex flex-col divide-y divide-[#151d2b]">
                {openPositions.map((pos) => (
                  <button
                    key={pos.symbol}
                    type="button"
                    onClick={() => handleSymbolSelect(pos.symbol)}
                    className={`flex items-center justify-between py-1.5 text-left text-xs tabular-mono hover:bg-[#131b2c] px-1 rounded transition-colors cursor-pointer ${
                      pos.symbol === symbol ? 'bg-[#131b2c]' : ''
                    }`}
                  >
                    <div>
                      <span className={pos.side === 'LONG' ? 'text-emerald-400 mr-1.5' : 'text-red-400 mr-1.5'}>
                        {pos.side === 'LONG' ? 'L' : 'S'}
                      </span>
                      <span className="font-semibold text-[#e8eef7]">{pos.symbol}</span>
                      <span className="text-[#8b9bb4] ml-1.5">×{pos.qty}</span>
                    </div>
                    <span
                      className={
                        pos.unrealized_pnl_inr >= 0 ? 'text-emerald-400 font-medium' : 'text-red-400 font-medium'
                      }
                    >
                      {formatSignedINR(pos.unrealized_pnl_inr)}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[#64748b]">No open MIS positions.</p>
            )}
          </section>

          {/* Live Strength Watchlist */}
          <section className="bg-[#0c111c] border border-[#1c2536] rounded-md p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold text-[#cbd5e1]">Live Strength Watchlist</h2>
              <span className="text-[11px] tabular-mono text-[#64748b]">
                {watchlistQuery.isLoading
                  ? 'Scanning…'
                  : `${rankedWatchlist.length}/${watchlistQuery.data?.count ?? universeQuery.data?.count ?? DEFAULT_QUICK_SYMBOLS.length}`}
              </span>
            </div>

            {/* Sort Tabs + Sector Filter */}
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Watchlist sort">
                {(
                  [
                    ['strength', 'Strength'],
                    ['rvol', 'RVOL'],
                    ['movers', 'Movers'],
                    ['signals', 'Signals'],
                    ['footprints', '1m Surge'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={watchlistSort === key}
                    onClick={() => setWatchlistSort(key)}
                    className={`px-1.5 py-0.5 text-[10px] font-medium rounded border transition-colors cursor-pointer ${
                      watchlistSort === key
                        ? key === 'footprints'
                          ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                          : 'bg-sky-500/20 text-sky-200 border-sky-500/40'
                        : 'bg-[#090d16] text-[#8b9bb4] border-[#172030] hover:text-[#e8eef7]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {watchlistSectors.length > 0 && watchlistSort !== 'footprints' && (
                <select
                  aria-label="Filter watchlist by sector"
                  value={sectorFilter}
                  onChange={(e) => setSectorFilter(e.target.value)}
                  className="max-w-[92px] px-1 py-0.5 text-[10px] bg-[#070a10] border border-[#243044] rounded text-[#cbd5e1] truncate focus:outline-none focus:border-sky-500"
                >
                  <option value="ALL">All Sectors</option>
                  {watchlistSectors.map((sec) => (
                    <option key={sec} value={sec}>
                      {sec}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* 1m Institutional Footprint Surges View OR Ranked Watchlist */}
            {watchlistSort === 'footprints' ? (
              footprintsQuery.isLoading ? (
                <p className="text-xs text-[#64748b] py-2 tabular-mono">
                  Scanning 1m institutional volume surges…
                </p>
              ) : (footprintsQuery.data?.hits?.length ?? 0) > 0 ? (
                <div className="flex flex-col gap-1 max-h-[272px] overflow-y-auto pr-0.5">
                  {footprintsQuery.data!.hits.map((hit) => (
                    <button
                      key={`${hit.symbol}-${hit.time_ist || ''}`}
                      type="button"
                      onClick={() => {
                        setInterval('1m');
                        handleSymbolSelect(hit.symbol);
                      }}
                      className={`w-full px-2 py-1.5 text-left rounded border transition-colors cursor-pointer ${
                        hit.symbol === symbol
                          ? 'bg-cyan-500/15 border-cyan-500/50'
                          : 'bg-[#090d16] border-[#172030] hover:border-cyan-500/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5 text-xs tabular-mono">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-semibold text-[#f1f5f9] truncate">
                            {hit.symbol}
                          </span>
                          <span
                            className={`px-1 py-0 text-[9px] font-bold rounded border ${
                              hit.surge
                                ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50'
                                : 'bg-amber-500/15 text-amber-200 border-amber-500/40'
                            }`}
                          >
                            {formatNumber(hit.rvol_1m, 1)}x 1m
                          </span>
                        </div>
                        <span className="text-[#e8eef7]">{formatINR(hit.ltp)}</span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between text-[10px] tabular-mono">
                        <span
                          className={
                            hit.direction === 'BULL' ? 'text-emerald-400' : 'text-red-400'
                          }
                        >
                          {hit.trigger}
                        </span>
                        <span className="text-[#64748b]">{hit.time_ist || '1m'}</span>
                      </div>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[#64748b] py-2">
                  No 1m volume surges (≥1.6x) detected on latest scan. Click a stock during market hours to inspect 1m tape.
                </p>
              )
            ) : rankedWatchlist.length > 0 ? (
              <div className="flex flex-col gap-1 max-h-[272px] overflow-y-auto pr-0.5">
                {rankedWatchlist.map((item) => {
                  const isActive = item.symbol === symbol;
                  const barTone =
                    item.bias === 'BULL'
                      ? 'bg-emerald-400'
                      : item.bias === 'BEAR'
                        ? 'bg-red-400'
                        : 'bg-amber-300';
                  return (
                    <button
                      key={item.symbol}
                      type="button"
                      onClick={() => handleSymbolSelect(item.symbol)}
                      className={`w-full px-2 py-1.5 text-left rounded border transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-sky-500/15 border-sky-500/50'
                          : 'bg-[#090d16] border-[#172030] hover:border-[#2a3852]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5 text-xs tabular-mono">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-semibold text-[#f1f5f9] truncate">
                            {item.symbol}
                          </span>
                          {item.has_position && (
                            <span className="px-1 py-0 text-[9px] font-bold rounded bg-sky-500/20 text-sky-200 border border-sky-500/40">
                              POS
                            </span>
                          )}
                          {item.signal ? (
                            <span
                              className={`px-1 py-0 text-[9px] font-bold rounded border ${
                                item.signal.side === 'LONG'
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                                  : 'bg-red-500/15 text-red-300 border-red-500/40'
                              }`}
                            >
                              {item.signal.side === 'LONG' ? 'L' : 'S'}
                              {Math.round(item.signal.score)}
                            </span>
                          ) : item.orb_status !== 'INSIDE' ? (
                            <span
                              className={`px-1 py-0 text-[9px] font-semibold rounded border ${
                                item.orb_status === 'ABOVE_ORH'
                                  ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                                  : 'bg-red-500/10 text-red-300 border-red-500/30'
                              }`}
                            >
                              {item.orb_status === 'ABOVE_ORH' ? 'ORB↑' : 'ORB↓'}
                            </span>
                          ) : null}
                        </div>
                        <div className="flex items-baseline gap-1.5 shrink-0">
                          <span className="text-[#e8eef7]">{formatINR(item.ltp)}</span>
                          <span
                            className={`text-[10px] font-semibold ${
                              item.day_change_pct >= 0 ? 'text-emerald-400' : 'text-red-400'
                            }`}
                          >
                            {formatPct(item.day_change_pct)}
                          </span>
                        </div>
                      </div>

                      <div className="mt-1 flex items-center justify-between gap-2 text-[10px] tabular-mono text-[#8b9bb4]">
                        <div className="flex items-center gap-2">
                          <span
                            className={
                              item.rvol >= 1.8
                                ? 'text-cyan-300 font-semibold'
                                : item.rvol >= 1.3
                                  ? 'text-[#cbd5e1]'
                                  : 'text-[#64748b]'
                            }
                          >
                            RV {formatNumber(item.rvol, 1)}x
                          </span>
                          <span
                            className={
                              item.vwap_dist_pct >= 0 ? 'text-emerald-400/90' : 'text-red-400/90'
                            }
                          >
                            VW {formatPct(item.vwap_dist_pct)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <div className="w-12 h-1.5 bg-[#151d2b] rounded-full overflow-hidden">
                            <div
                              className={`h-full ${barTone}`}
                              style={{ width: `${Math.min(100, Math.max(4, item.strength_score))}%` }}
                            />
                          </div>
                          <span className="text-[#e8eef7] font-semibold w-5 text-right">
                            {item.strength_score}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : watchlistSort === 'signals' ? (
              <p className="text-xs text-[#64748b] py-2">
                No active signals yet. Arm Auto-Pilot during market hours or switch to Strength.
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-1">
                {(filteredUniverse.length > 0
                  ? filteredUniverse.map((u) => u.symbol)
                  : DEFAULT_QUICK_SYMBOLS
                ).map((sym) => (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => handleSymbolSelect(sym)}
                    className={`px-2 py-1 text-left text-xs tabular-mono rounded transition-colors cursor-pointer truncate ${
                      sym === symbol
                        ? 'bg-sky-500/20 text-sky-200 border border-sky-500/40 font-semibold'
                        : 'bg-[#090d16] text-[#94a3b8] hover:text-[#e8eef7] border border-[#172030]'
                    }`}
                  >
                    {sym}
                  </button>
                ))}
              </div>
            )}
          </section>
        </aside>
      </div>

      {/* 9:15 AM AUTOMATED MORNING PREP PANEL */}
      <section
        aria-label="Morning Prep 9:15 AM"
        className="bg-[#0c111c] border border-[#1c2536] rounded-md overflow-hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#0a0f19] border-b border-[#1c2536]">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setMorningPrepOpen((v) => !v)}
              className="text-xs font-semibold text-[#f1f5f9] hover:text-sky-300 transition-colors cursor-pointer"
            >
              {morningPrepOpen ? '▾' : '▸'} Morning Prep (9:15 AM In-Play Top 8)
            </button>
            <span className="text-[11px] text-[#64748b] tabular-mono">
              2-Day Momentum + Close Location + NSE Pre-Open IEP
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[10px] tabular-mono">
            {(morningPrepQuery.data?.sectors || []).slice(0, 4).map((sec) => (
              <span
                key={sec.sector}
                className={`px-1.5 py-0.5 rounded border ${
                  sec.avg_return_pct >= 0
                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                    : 'bg-red-500/10 text-red-300 border-red-500/30'
                }`}
              >
                {sec.sector}: {formatPct(sec.avg_return_pct)}
              </span>
            ))}
          </div>
        </div>

        {morningPrepOpen && (
          <div className="p-2.5">
            {morningPrepQuery.isLoading ? (
              <div className="text-xs text-[#64748b] tabular-mono">
                Building 9:15 AM pre-market sector &amp; momentum watchlist…
              </div>
            ) : (morningPrepQuery.data?.in_play?.length ?? 0) > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-1.5">
                {morningPrepQuery.data!.in_play.slice(0, 8).map((item) => (
                  <button
                    key={item.symbol}
                    type="button"
                    onClick={() => handleSymbolSelect(item.symbol)}
                    className={`p-2 text-left rounded border transition-colors cursor-pointer ${
                      item.symbol === symbol
                        ? 'bg-sky-500/15 border-sky-500/50'
                        : 'bg-[#090d16] border-[#172030] hover:border-[#2a3852]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 text-xs tabular-mono">
                      <span className="font-semibold text-[#f1f5f9] truncate">{item.symbol}</span>
                      <span
                        className={`text-[9px] font-bold px-1 rounded ${
                          item.direction === 'LONG'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-red-500/15 text-red-300'
                        }`}
                      >
                        {item.direction === 'LONG' ? 'L' : 'S'}
                      </span>
                    </div>
                    <div className="mt-1 flex items-baseline justify-between text-[11px] tabular-mono">
                      <span className="text-[#cbd5e1]">{formatINR(item.ltp)}</span>
                      <span
                        className={
                          item.two_day_return_pct >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }
                      >
                        {formatPct(item.two_day_return_pct)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between text-[9px] tabular-mono text-[#64748b]">
                      <span>CL {Math.round(item.close_loc_pct)}%</span>
                      <span>
                        {Math.abs(item.iep_gap_pct) >= 0.1
                          ? `IEP ${formatPct(item.iep_gap_pct)}`
                          : `Score ${Math.round(item.prep_score)}`}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div className="text-xs text-[#64748b]">
                Morning prep populates automatically from Fyers / NSE pre-open data.
              </div>
            )}
          </div>
        )}
      </section>

      {/* STRATEGY ACCEPTANCE PANEL — Always visible before attempting to arm live */}
      <StrategyAcceptancePanel
        acceptance={daemonState?.strategy_acceptance}
        enabledStrategies={daemonState?.enabled_strategies}
        executionMode={daemonState?.execution_mode}
        capitalInr={daemonState?.risk_profile?.capital_inr}
        demoMode={demoMode}
      />
    </div>
  );
}
