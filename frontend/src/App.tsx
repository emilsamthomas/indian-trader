import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertOctagon, AlertTriangle, RefreshCw, Shield, ShieldOff } from 'lucide-react';
import {
  DISPLAY_API_BASE,
  isBackendUnreachableError,
  quantApi,
} from './api/client';
import type { ReconciliationDiffEntry, TradeSide } from './api/types';
import { EgressPanel } from './components/EgressPanel';
import { PanicConfirmModal } from './components/PanicConfirmModal';
import { isAggregateAcceptancePassing } from './utils/acceptance';
import { useDocumentVisible } from './hooks/useDocumentVisible';
import { useIstClock } from './hooks/useIstClock';
import { AuditScreen } from './screens/AuditScreen';
import { PositionsScreen } from './screens/PositionsScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { SignalsScreen } from './screens/SignalsScreen';
import { TerminalScreen } from './screens/TerminalScreen';
import { ValidatorScreen } from './screens/ValidatorScreen';

type ScreenId = 'terminal' | 'signals' | 'positions' | 'validator' | 'settings' | 'audit';

const NAV_ITEMS: Array<{ id: ScreenId; label: string }> = [
  { id: 'terminal', label: 'Terminal' },
  { id: 'signals', label: 'Signals' },
  { id: 'positions', label: 'Positions' },
  { id: 'validator', label: 'Validator' },
  { id: 'settings', label: 'Settings' },
  { id: 'audit', label: 'Audit' },
];

function formatModeLabel(mode?: string): { text: string; tone: string } {
  switch (mode) {
    case 'kite_live':
      return { text: 'KITE LIVE', tone: 'text-emerald-300 border-emerald-500/40 bg-emerald-500/15' };
    case 'replay_sim':
      return { text: 'REPLAY', tone: 'text-sky-300 border-sky-500/40 bg-sky-500/15' };
    default:
      return { text: 'PAPER', tone: 'text-amber-300 border-amber-500/40 bg-amber-500/15' };
  }
}

function summarizeDivergences(
  differences?: Record<string, ReconciliationDiffEntry | string>
): string[] {
  if (!differences) return [];
  return Object.entries(differences).map(([sym, detail]) => {
    if (typeof detail === 'string') return `${sym}: ${detail}`;
    return `${sym} (local ${detail.local}, broker ${detail.broker})`;
  });
}

export default function App() {
  const queryClient = useQueryClient();
  const isVisible = useDocumentVisible();
  const istClock = useIstClock(isVisible);

  const [activeScreen, setActiveScreen] = useState<ScreenId>('terminal');
  const [symbol, setSymbol] = useState<string>('RELIANCE');
  const [validatorSide, setValidatorSide] = useState<TradeSide>('LONG');
  // null = auto (live if reachable, demo fixtures fallback if VITE_API_BASE unreachable)
  const [manualDemoMode, setManualDemoMode] = useState<boolean | null>(null);
  const [panicOpen, setPanicOpen] = useState<boolean>(false);
  const [actionBanner, setActionBanner] = useState<{ kind: 'info' | 'error'; text: string } | null>(
    null
  );

  // Reachability probe against real backend so unreachable or unauthenticated VITE_API_BASE triggers seamless Demo Mode fallback
  const liveProbeQuery = useQuery({
    queryKey: ['live-state-probe'],
    queryFn: () => quantApi.getState(false),
    enabled: manualDemoMode !== true,
    retry: 1,
    refetchInterval: isVisible ? 30000 : false,
    refetchIntervalInBackground: false,
  });

  const autoDemoFallback =
    manualDemoMode === null &&
    liveProbeQuery.isError &&
    isBackendUnreachableError(liveProbeQuery.error);

  const demoMode = manualDemoMode === true || autoDemoFallback;

  // /api/health: IST clock sync, market_open, holiday indicator (stops polling when tab hidden)
  const healthQuery = useQuery({
    queryKey: ['health', demoMode],
    queryFn: () => quantApi.getHealth(demoMode),
    refetchInterval: isVisible ? 30000 : false,
    refetchIntervalInBackground: false,
  });

  // /api/state: 5s when armed, 30s when idle, halted when document hidden
  const stateQuery = useQuery({
    queryKey: ['state', demoMode],
    queryFn: () => quantApi.getState(demoMode),
    refetchInterval: (query) => {
      if (!isVisible) return false;
      return query.state.data?.running ? 5000 : 30000;
    },
    refetchIntervalInBackground: false,
  });

  const daemonState = stateQuery.data;
  const isArmed = Boolean(daemonState?.running);

  // Monitor /api/positions for global unresolvable reconciliation divergence banner
  const reconPositionsQuery = useQuery({
    queryKey: ['positions', demoMode],
    queryFn: () => quantApi.getPositions(demoMode),
    refetchInterval: isVisible ? (isArmed ? 5000 : 30000) : false,
    refetchIntervalInBackground: false,
  });

  const armMutation = useMutation({
    mutationFn: () => quantApi.arm(daemonState?.execution_mode, demoMode),
    onSuccess: (res) => {
      if (!res.ok) {
        setActionBanner({ kind: 'error', text: res.error || 'Could not arm daemon.' });
      } else {
        setActionBanner({ kind: 'info', text: 'Auto-Pilot armed.' });
      }
      void queryClient.invalidateQueries({ queryKey: ['state'] });
    },
    onError: (err) => {
      setActionBanner({ kind: 'error', text: (err as Error).message });
    },
  });

  const disarmMutation = useMutation({
    mutationFn: () => quantApi.disarm(demoMode),
    onSuccess: () => {
      setActionBanner({ kind: 'info', text: 'Auto-Pilot disarmed.' });
      void queryClient.invalidateQueries({ queryKey: ['state'] });
    },
    onError: (err) => {
      setActionBanner({ kind: 'error', text: (err as Error).message });
    },
  });

  const panicMutation = useMutation({
    mutationFn: () => quantApi.panicFlatten(demoMode),
    onSuccess: () => {
      setPanicOpen(false);
      setActionBanner({
        kind: 'error',
        text: 'PANIC FLATTEN executed: daemon disarmed and kill-switch engaged.',
      });
      void queryClient.invalidateQueries({ queryKey: ['state'] });
      void queryClient.invalidateQueries({ queryKey: ['positions'] });
    },
    onError: (err) => {
      setPanicOpen(false);
      setActionBanner({ kind: 'error', text: `Panic flatten error: ${(err as Error).message}` });
    },
  });

  const health = healthQuery.data;
  const outsideIstHours = istClock.hhmm < '09:15' || istClock.hhmm > '15:30';
  const marketClosedOrHoliday = Boolean(
    health?.holiday || (health && !health.market_open) || outsideIstHours
  );

  const marketBannerTitle = health?.holiday
    ? 'NSE Market Holiday'
    : health && !health.market_open
      ? 'NSE Market Closed'
      : 'Outside NSE Market Hours (09:15–15:30 IST)';

  const reconciliationDivergence = useMemo(() => {
    const stateRecon = daemonState?.reconciliation;
    const posRecon = reconPositionsQuery.data?.reconciliation;
    const stateFlagged = stateRecon && stateRecon.ok === false;
    const posFlagged = posRecon && posRecon.ok === false;
    if (!stateFlagged && !posFlagged) return null;

    const diffs = {
      ...(stateRecon?.differences || {}),
      ...(posRecon?.differences || {}),
    };
    const items = summarizeDivergences(diffs);
    return {
      items,
      checkedAt: posRecon?.checked_at || stateRecon?.checked_at || null,
    };
  }, [daemonState?.reconciliation, reconPositionsQuery.data?.reconciliation]);

  const acceptanceGate = useMemo(
    () =>
      isAggregateAcceptancePassing(
        daemonState?.strategy_acceptance,
        daemonState?.enabled_strategies
      ),
    [daemonState?.strategy_acceptance, daemonState?.enabled_strategies]
  );

  const openPositionCount =
    daemonState?.computed?.open_positions_list?.length ??
    Object.keys(daemonState?.day_state?.open_positions || {}).length;

  const modeBadge = formatModeLabel(daemonState?.execution_mode);

  const handleInspectChart = (nextSymbol: string) => {
    setSymbol(nextSymbol.toUpperCase());
    setActiveScreen('terminal');
  };

  const handleOpenValidator = (nextSymbol: string, side: TradeSide = 'LONG') => {
    setSymbol(nextSymbol.toUpperCase());
    setValidatorSide(side);
    setActiveScreen('validator');
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#070a10] text-[#e8eef7]">
      {/* GLOBAL STICKY TOP BAR — Compact single-row (<52px) so mobile stays well below 15% sticky cap with PANIC pinned */}
      <header className="sticky top-0 z-30 bg-[#0a0f19] border-b border-[#1c2536] px-3 py-2">
        <div className="flex items-center justify-between gap-3">
          {/* Left: Brand + Desktop Navigation */}
          <div className="flex items-center gap-6 min-w-0">
            <span className="text-sm font-bold tracking-tight text-[#f1f5f9] whitespace-nowrap shrink-0">
              Thanvish Quant
            </span>

            <nav className="hidden md:flex items-center gap-4" aria-label="Primary sections">
              {NAV_ITEMS.map((item) => {
                const active = activeScreen === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveScreen(item.id)}
                    className={`py-1 text-xs font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer ${
                      active
                        ? 'text-[#f1f5f9] border-sky-400'
                        : 'text-[#8b9bb4] border-transparent hover:text-[#e8eef7]'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Right: IST Clock, Market Indicator, Mode Badge, Demo Toggle, Arm/Disarm, PANIC FLATTEN */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <div className="hidden lg:flex items-center gap-2 text-xs tabular-mono text-[#cbd5e1]">
              <span className="whitespace-nowrap">{istClock.hhmmss} IST</span>
              <span className="text-[#2c3a52]" aria-hidden="true">
                ·
              </span>
              <span
                className={`font-semibold whitespace-nowrap ${
                  marketClosedOrHoliday ? 'text-amber-400' : 'text-emerald-400'
                }`}
              >
                {health?.holiday ? 'HOLIDAY' : marketClosedOrHoliday ? 'CLOSED' : 'OPEN'}
              </span>
            </div>

            <span
              className={`hidden sm:inline-flex items-center px-1.5 py-0.5 text-[10px] font-semibold tabular-mono border rounded whitespace-nowrap shrink-0 ${modeBadge.tone}`}
            >
              {modeBadge.text}
            </span>

            <button
              type="button"
              onClick={() => {
                setManualDemoMode(demoMode ? false : true);
                setActionBanner(null);
              }}
              className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                demoMode
                  ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                  : 'bg-[#0e1524] border-[#243044] text-[#8b9bb4] hover:text-[#e8eef7]'
              }`}
              title="Toggle built-in NSE fixture dataset (activates automatically if backend is unreachable)"
            >
              {autoDemoFallback ? 'Demo (Auto)' : demoMode ? 'Demo On' : 'Demo'}
            </button>

            {isArmed ? (
              <button
                type="button"
                disabled={disarmMutation.isPending}
                onClick={() => disarmMutation.mutate()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-amber-200 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 rounded transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <ShieldOff className="w-3.5 h-3.5" />
                <span>{disarmMutation.isPending ? 'Disarming…' : 'Disarm'}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={armMutation.isPending}
                onClick={() => armMutation.mutate()}
                title={
                  daemonState?.execution_mode === 'kite_live' && !acceptanceGate.passed
                    ? 'Aggregate strategy acceptance gate failed — server will refuse KITE LIVE arming'
                    : 'Arm Auto-Pilot daemon'
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-emerald-200 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 rounded transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Shield className="w-3.5 h-3.5" />
                <span>{armMutation.isPending ? 'Arming…' : 'Arm'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setPanicOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold text-white bg-red-600 hover:bg-red-500 rounded transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <AlertOctagon className="w-3.5 h-3.5" />
              <span>PANIC FLATTEN</span>
            </button>
          </div>
        </div>
      </header>

      {/* MOBILE NAVIGATION & COMPACT CLOCK STRIP (Non-sticky so sticky cap stays <=15%) */}
      <div className="md:hidden bg-[#0a0f19] border-b border-[#1c2536] px-3 py-1.5 flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-[11px] tabular-mono text-[#94a3b8]">
          <span>{istClock.hhmmss} IST</span>
          <span>
            {health?.holiday ? 'NSE HOLIDAY' : marketClosedOrHoliday ? 'NSE CLOSED' : 'NSE OPEN'} ·{' '}
            {modeBadge.text}
          </span>
        </div>
        <nav className="flex items-center gap-1 overflow-x-auto pb-0.5" aria-label="Mobile sections">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveScreen(item.id)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded whitespace-nowrap shrink-0 cursor-pointer ${
                activeScreen === item.id
                  ? 'bg-[#172133] text-[#f1f5f9]'
                  : 'text-[#8b9bb4] hover:text-[#e8eef7]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </div>

      {/* PERSISTENT EGRESS PANEL — Exit address, IP family, whitelist match status */}
      <EgressPanel
        egress={daemonState?.egress}
        staticIp={daemonState?.static_ip}
        auditLog={daemonState?.audit_log}
        demoMode={demoMode}
      />

      {/* AUTO-DEMO FALLBACK NOTICE WHEN VITE_API_BASE IS UNREACHABLE */}
      {autoDemoFallback && (
        <div
          role="status"
          className="bg-sky-500/10 border-b border-sky-500/30 px-3 py-1.5 text-xs text-sky-200 flex flex-wrap items-center justify-between gap-2"
        >
          <span>
            Express API unreachable at <strong className="tabular-mono">{DISPLAY_API_BASE}</strong> — rendering built-in NSE fixture dataset.
          </span>
          <button
            type="button"
            onClick={() => {
              setManualDemoMode(null);
              void liveProbeQuery.refetch();
            }}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-200 hover:text-white underline cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Retry Live</span>
          </button>
        </div>
      )}

      {/* PERSISTENT AMBER BANNER: Market Closed, Holiday, or Outside 09:15–15:30 IST */}
      {marketClosedOrHoliday && (
        <div
          role="status"
          className="bg-amber-500/15 border-b border-amber-500/40 px-3 py-1.5 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="font-semibold">{marketBannerTitle}</span>
            <span className="text-amber-200/80">
              — Regular NSE equities session is 09:15–15:30 IST. Live entries are halted.
            </span>
          </div>
          <span className="tabular-mono text-[11px] text-amber-300">
            IST: {health?.ist_time || `${istClock.date} ${istClock.hhmm}`}
          </span>
        </div>
      )}

      {/* PERSISTENT RED BANNER: Reconciliation Divergence — Strictly Unresolvable / Non-Dismissible */}
      {reconciliationDivergence && (
        <div
          role="alert"
          aria-live="assertive"
          className="bg-red-600/25 border-b border-red-500/70 px-3 py-2 text-xs text-red-100 flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <AlertOctagon className="w-4 h-4 text-red-400 shrink-0" />
            <span className="font-bold text-red-200">
              RECONCILIATION DIVERGENCE — UNRESOLVABLE IN UI
            </span>
            <span className="tabular-mono text-red-100">
              {reconciliationDivergence.items.length > 0
                ? reconciliationDivergence.items.join(' · ')
                : 'Local and broker MIS positions do not match. New entries halted until broker state reconciles.'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setActiveScreen('positions')}
            className="text-[11px] font-semibold underline text-red-200 hover:text-white cursor-pointer whitespace-nowrap"
          >
            Inspect Positions
          </button>
        </div>
      )}

      {/* ACTION FEEDBACK BANNER (e.g. 409 Live Gate Refusal or Arm/Disarm Notice) */}
      {actionBanner && (
        <div
          className={`px-3 py-1.5 text-xs border-b flex items-center justify-between gap-2 ${
            actionBanner.kind === 'error'
              ? 'bg-red-500/15 border-red-500/40 text-red-200'
              : 'bg-sky-500/10 border-sky-500/30 text-sky-200'
          }`}
        >
          <span>{actionBanner.text}</span>
          <button
            type="button"
            onClick={() => setActionBanner(null)}
            className="text-[11px] underline opacity-80 hover:opacity-100 cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* MAIN VIEWPORT */}
      <main className="flex-1 p-3 max-w-[1600px] w-full mx-auto">
        {activeScreen === 'terminal' && (
          <TerminalScreen
            symbol={symbol}
            onSymbolChange={setSymbol}
            onOpenValidator={(sym) => handleOpenValidator(sym, 'LONG')}
            daemonState={daemonState}
            demoMode={demoMode}
            isVisible={isVisible}
            nowMs={istClock.nowMs}
          />
        )}

        {activeScreen === 'signals' && (
          <SignalsScreen
            daemonState={daemonState}
            demoMode={demoMode}
            isVisible={isVisible}
            onInspectChart={handleInspectChart}
            onValidateSignal={handleOpenValidator}
          />
        )}

        {activeScreen === 'positions' && (
          <PositionsScreen
            daemonState={daemonState}
            demoMode={demoMode}
            isVisible={isVisible}
            nowMs={istClock.nowMs}
            onInspectChart={handleInspectChart}
          />
        )}

        {activeScreen === 'validator' && (
          <ValidatorScreen
            key={`${symbol}-${validatorSide}`}
            initialSymbol={symbol}
            initialSide={validatorSide}
            demoMode={demoMode}
            onInspectChart={handleInspectChart}
          />
        )}

        {activeScreen === 'settings' && (
          <SettingsScreen daemonState={daemonState} demoMode={demoMode} />
        )}

        {activeScreen === 'audit' && <AuditScreen logs={daemonState?.audit_log || []} />}
      </main>

      <PanicConfirmModal
        open={panicOpen}
        openPositionCount={openPositionCount}
        pending={panicMutation.isPending}
        onCancel={() => setPanicOpen(false)}
        onConfirm={() => panicMutation.mutate()}
      />
    </div>
  );
}
