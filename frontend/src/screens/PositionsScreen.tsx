import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Lock } from 'lucide-react';
import { quantApi } from '../api/client';
import type { BrokerPosition, DaemonState, OpenPosition } from '../api/types';
import {
  computeFlatByCountdown,
  formatINR,
  formatPct,
  formatSignedINR,
  getCurrentIstParts,
} from '../utils/format';

interface PositionsScreenProps {
  daemonState?: DaemonState;
  demoMode: boolean;
  isVisible: boolean;
  nowMs: number;
  onInspectChart: (symbol: string) => void;
}

interface UnifiedPositionRow {
  symbol: string;
  side: 'LONG' | 'SHORT';
  qty: number;
  brokerQty: number | null;
  entry: number;
  ltp: number;
  mtmInr: number;
  currentStop: number | null;
  target: number | null;
  beLocked: boolean;
  flatBy: string;
  strategy: string;
  diverged: boolean;
}

export function PositionsScreen({
  daemonState,
  demoMode,
  isVisible,
  nowMs,
  onInspectChart,
}: PositionsScreenProps) {
  const [tradeDate, setTradeDate] = useState<string>(() => getCurrentIstParts().date);
  const isArmed = Boolean(daemonState?.running);

  const positionsQuery = useQuery({
    queryKey: ['positions', demoMode],
    queryFn: () => quantApi.getPositions(demoMode),
    refetchInterval: isVisible ? (isArmed ? 5000 : 30000) : false,
    refetchIntervalInBackground: false,
  });

  const tradesQuery = useQuery({
    queryKey: ['trades', tradeDate, demoMode],
    queryFn: () => quantApi.getTrades(tradeDate || undefined, demoMode),
    refetchInterval: isVisible ? 30000 : false,
    refetchIntervalInBackground: false,
  });

  const rows = useMemo<UnifiedPositionRow[]>(() => {
    const localList: OpenPosition[] =
      daemonState?.computed?.open_positions_list ||
      Object.values(daemonState?.day_state?.open_positions || {});
    const brokerList: BrokerPosition[] = positionsQuery.data?.positions || [];

    const localMap = new Map<string, OpenPosition>();
    for (const p of localList) {
      localMap.set(p.symbol.toUpperCase(), p);
    }

    const brokerMap = new Map<string, BrokerPosition>();
    for (const b of brokerList) {
      const sym = String(b.tradingsymbol || '').toUpperCase();
      if (!sym) continue;
      if (String(b.product || 'MIS').toUpperCase() !== 'MIS') continue;
      const qty = Number(b.quantity ?? b.qty ?? 0);
      if (qty !== 0) brokerMap.set(sym, b);
    }

    const diffs =
      positionsQuery.data?.reconciliation?.differences ||
      daemonState?.reconciliation?.differences ||
      {};

    const symbols = Array.from(new Set([...localMap.keys(), ...brokerMap.keys()])).sort();
    return symbols.map((sym) => {
      const local = localMap.get(sym);
      const broker = brokerMap.get(sym);
      const brokerSignedQty = broker ? Number(broker.quantity ?? broker.qty ?? 0) : null;

      if (local) {
        const ltp = Number(broker?.last_price || local.last_price || local.entry);
        const isLong = local.side === 'LONG';
        const mtmInr = Number.isFinite(local.unrealized_pnl_inr)
          ? local.unrealized_pnl_inr
          : (isLong ? ltp - local.entry : local.entry - ltp) * local.qty;
        return {
          symbol: sym,
          side: local.side,
          qty: local.qty,
          brokerQty: brokerSignedQty,
          entry: local.entry,
          ltp,
          mtmInr,
          currentStop: local.current_stop || local.stop,
          target: local.target,
          beLocked: Boolean(local.be_locked),
          flatBy: local.flat_by || '15:00',
          strategy: local.strategy || 'AUTO',
          diverged: Boolean(diffs[sym]),
        };
      }

      // Broker-only untracked MIS position (flagged as divergence)
      const signedQty = brokerSignedQty || 0;
      const entry = Number(broker?.average_price || 0);
      const ltp = Number(broker?.last_price || entry);
      const mtm = Number(broker?.pnl ?? broker?.m2m ?? (ltp - entry) * signedQty);
      return {
        symbol: sym,
        side: signedQty >= 0 ? 'LONG' : 'SHORT',
        qty: Math.abs(signedQty),
        brokerQty: signedQty,
        entry,
        ltp,
        mtmInr: mtm,
        currentStop: null,
        target: null,
        beLocked: false,
        flatBy: '15:00',
        strategy: 'UNTRACKED_BROKER',
        diverged: true,
      };
    });
  }, [daemonState, positionsQuery.data]);

  const totalMtm = rows.reduce((acc, r) => acc + r.mtmInr, 0);
  const reconciliation = positionsQuery.data?.reconciliation || daemonState?.reconciliation;
  const isUnavailable = Boolean(positionsQuery.data?.unavailable);
  const isDiverged = reconciliation ? !reconciliation.ok : false;
  const closedTrades = tradesQuery.data?.trades || daemonState?.closed_trades || [];

  return (
    <div className="flex flex-col gap-3">
      {/* Header & Reconciliation Summary */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 bg-[#0c111c] border border-[#1c2536] rounded-md">
        <div>
          <h1 className="text-sm font-semibold text-[#f1f5f9]">Reconciled MIS Positions</h1>
          <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#8b9bb4] tabular-mono">
            <span>{rows.length} open</span>
            <span aria-hidden="true">·</span>
            <span>
              Open MTM:{' '}
              <strong className={totalMtm >= 0 ? 'text-emerald-400' : 'text-red-400'}>
                {formatSignedINR(totalMtm)}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Realized Today:{' '}
              <strong
                className={
                  (daemonState?.day_state?.realized_pnl_inr ?? 0) >= 0
                    ? 'text-emerald-400'
                    : 'text-red-400'
                }
              >
                {formatSignedINR(daemonState?.day_state?.realized_pnl_inr ?? 0)}
              </strong>
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs">
          {isDiverged ? (
            <span className="inline-flex items-center gap-1.5 text-red-300 font-semibold">
              <AlertTriangle className="w-3.5 h-3.5 text-red-400" />
              Divergence Detected
            </span>
          ) : isUnavailable ? (
            <span className="inline-flex items-center gap-1.5 text-amber-300 font-medium">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
              Broker Feed Unavailable (Showing Local State)
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-emerald-300 font-medium">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              Broker Reconciled
            </span>
          )}
        </div>
      </div>

      {/* Reconciled Open Positions Table (strictly read-only) */}
      <div className="bg-[#0c111c] border border-[#1c2536] rounded-md overflow-x-auto">
        {rows.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm font-medium text-[#cbd5e1]">No open intraday positions</p>
            <p className="text-xs text-[#8b9bb4] mt-1">
              Open positions managed by Auto-Pilot will appear here with live MTM, stop/target distances, and flat-by countdowns.
            </p>
          </div>
        ) : (
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#1c2536] text-[11px] font-medium text-[#8b9bb4] bg-[#090d16]">
                <th className="py-2 px-3">Symbol</th>
                <th className="py-2 px-2">Side</th>
                <th className="py-2 px-2 text-right">Qty</th>
                <th className="py-2 px-2 text-right">Entry</th>
                <th className="py-2 px-2 text-right">LTP</th>
                <th className="py-2 px-2 text-right">MTM (₹)</th>
                <th className="py-2 px-2 text-right">Stop Distance</th>
                <th className="py-2 px-2 text-right">Target Distance</th>
                <th className="py-2 px-2 text-right">Flat-By Countdown</th>
                <th className="py-2 px-3 text-right">Chart</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#151d2b] text-xs tabular-mono">
              {rows.map((row) => {
                const isLong = row.side === 'LONG';
                const stopDistPts =
                  row.currentStop !== null
                    ? isLong
                      ? row.ltp - row.currentStop
                      : row.currentStop - row.ltp
                    : null;
                const stopDistPct =
                  stopDistPts !== null && row.ltp > 0 ? (stopDistPts / row.ltp) * 100 : null;

                const targetDistPts =
                  row.target !== null
                    ? isLong
                      ? row.target - row.ltp
                      : row.ltp - row.target
                    : null;
                const targetDistPct =
                  targetDistPts !== null && row.ltp > 0 ? (targetDistPts / row.ltp) * 100 : null;

                const countdown = computeFlatByCountdown(row.flatBy, nowMs);

                return (
                  <tr
                    key={row.symbol}
                    className={
                      row.diverged
                        ? 'bg-red-500/10 hover:bg-red-500/15'
                        : 'hover:bg-[#111827]'
                    }
                  >
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className="font-semibold text-[#f1f5f9]">{row.symbol}</span>
                      <span className="block text-[10px] text-[#64748b] font-sans">
                        {row.strategy}
                        {row.diverged ? ' · DIVERGED' : ''}
                      </span>
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap font-semibold">
                      <span className={isLong ? 'text-emerald-400' : 'text-red-400'}>
                        {row.side}
                      </span>
                    </td>
                    <td className="py-2.5 px-2 text-right whitespace-nowrap text-[#e8eef7]">
                      {row.qty}
                      {row.brokerQty !== null && (
                        <span className="block text-[10px] text-[#64748b]">
                          Broker {row.brokerQty > 0 ? `+${row.brokerQty}` : row.brokerQty}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-2 text-right whitespace-nowrap text-[#cbd5e1]">
                      {formatINR(row.entry)}
                    </td>
                    <td className="py-2.5 px-2 text-right whitespace-nowrap text-[#f1f5f9] font-medium">
                      {formatINR(row.ltp)}
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right whitespace-nowrap font-semibold ${
                        row.mtmInr >= 0 ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {formatSignedINR(row.mtmInr)}
                    </td>
                    <td className="py-2.5 px-2 text-right whitespace-nowrap">
                      {row.currentStop !== null ? (
                        <div>
                          <span className="inline-flex items-center gap-1 text-red-300">
                            {row.beLocked && <Lock className="w-3 h-3 text-emerald-400" />}
                            {formatINR(row.currentStop)}
                          </span>
                          <span className="block text-[10px] text-[#8b9bb4]">
                            {stopDistPts !== null ? `${formatINR(stopDistPts)} (${formatPct(stopDistPct, 2, false)})` : '—'}
                          </span>
                        </div>
                      ) : (
                        <span className="text-red-400">NO SL</span>
                      )}
                    </td>
                    <td className="py-2.5 px-2 text-right whitespace-nowrap">
                      {row.target !== null ? (
                        <div>
                          <span className="text-emerald-300">{formatINR(row.target)}</span>
                          <span className="block text-[10px] text-[#8b9bb4]">
                            {targetDistPts !== null ? `${formatINR(targetDistPts)} (${formatPct(targetDistPct, 2, false)})` : '—'}
                          </span>
                        </div>
                      ) : (
                        <span className="text-[#64748b]">—</span>
                      )}
                    </td>
                    <td className="py-2.5 px-2 text-right whitespace-nowrap">
                      <span
                        className={`font-semibold ${
                          countdown.past
                            ? 'text-red-400'
                            : countdown.urgent
                              ? 'text-amber-300'
                              : 'text-[#e8eef7]'
                        }`}
                      >
                        {countdown.label}
                      </span>
                      <span className="block text-[10px] text-[#64748b]">
                        Flat by {row.flatBy} IST
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onInspectChart(row.symbol)}
                        className="px-2 py-1 text-[11px] font-sans font-medium text-[#cbd5e1] bg-[#141c2c] hover:bg-[#1d283d] border border-[#243044] rounded transition-colors cursor-pointer"
                      >
                        Chart
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Read-Only Closed Trades Ledger */}
      <section className="bg-[#0c111c] border border-[#1c2536] rounded-md overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[#1c2536] bg-[#090d16]">
          <h2 className="text-xs font-semibold text-[#cbd5e1]">
            Closed Trades Ledger ({closedTrades.length})
          </h2>
          <div className="flex items-center gap-2 text-xs">
            <label htmlFor="trades-date-input" className="text-[#8b9bb4]">
              Session Date
            </label>
            <input
              id="trades-date-input"
              type="date"
              value={tradeDate}
              onChange={(e) => setTradeDate(e.target.value)}
              className="px-2 py-1 text-xs tabular-mono bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
            />
          </div>
        </div>

        {closedTrades.length === 0 ? (
          <div className="p-4 text-xs text-[#64748b]">No closed trades recorded for {tradeDate}.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs tabular-mono">
              <thead>
                <tr className="border-b border-[#1c2536] text-[11px] text-[#8b9bb4]">
                  <th className="py-2 px-3">Time</th>
                  <th className="py-2 px-2">Symbol</th>
                  <th className="py-2 px-2">Side</th>
                  <th className="py-2 px-2">Strategy</th>
                  <th className="py-2 px-2 text-right">Qty</th>
                  <th className="py-2 px-2 text-right">Entry → Exit</th>
                  <th className="py-2 px-2 text-right">Charges</th>
                  <th className="py-2 px-2 text-right">Net P&amp;L</th>
                  <th className="py-2 px-3">Exit Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#151d2b]">
                {closedTrades.map((t, idx) => (
                  <tr key={`${t.symbol}-${t.exit_time}-${idx}`} className="hover:bg-[#111827]">
                    <td className="py-2 px-3 text-[#8b9bb4] whitespace-nowrap">
                      {t.entry_time}–{t.exit_time}
                    </td>
                    <td className="py-2 px-2 font-semibold text-[#f1f5f9]">{t.symbol}</td>
                    <td className={`py-2 px-2 font-semibold ${t.side === 'LONG' ? 'text-emerald-400' : 'text-red-400'}`}>
                      {t.side}
                    </td>
                    <td className="py-2 px-2 font-sans text-[#94a3b8]">{t.strategy}</td>
                    <td className="py-2 px-2 text-right">{t.qty}</td>
                    <td className="py-2 px-2 text-right whitespace-nowrap">
                      {formatINR(t.entry)} → {formatINR(t.exit)}
                    </td>
                    <td className="py-2 px-2 text-right text-[#8b9bb4]">{formatINR(t.charges_inr)}</td>
                    <td
                      className={`py-2 px-2 text-right font-semibold ${
                        t.net_pnl_inr >= 0 ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {formatSignedINR(t.net_pnl_inr)}
                    </td>
                    <td className="py-2 px-3 font-sans text-[#94a3b8]">{t.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
