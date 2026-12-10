import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { quantApi } from '../api/client';
import type { PaperSimulateEntryResponse, TradeSide } from '../api/types';
import { formatINR, formatNumber, formatPct } from '../utils/format';

interface ValidatorScreenProps {
  initialSymbol: string;
  initialSide?: TradeSide;
  demoMode: boolean;
  onInspectChart: (symbol: string) => void;
}

const IST_OFFSET_MS = 5.5 * 3600 * 1000;

function formatEpochIstHhmm(epochSec: number): string {
  const d = new Date(epochSec * 1000 + IST_OFFSET_MS);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} IST`;
}

export function ValidatorScreen({
  initialSymbol,
  initialSide = 'LONG',
  demoMode,
  onInspectChart,
}: ValidatorScreenProps) {
  const queryClient = useQueryClient();
  const [inputSymbol, setInputSymbol] = useState(initialSymbol);
  const [activeSymbol, setActiveSymbol] = useState(initialSymbol);
  const [side, setSide] = useState<TradeSide>(initialSide);
  const [paperResult, setPaperResult] = useState<PaperSimulateEntryResponse | null>(null);

  const stateQuery = useQuery({
    queryKey: ['state', demoMode],
    queryFn: () => quantApi.getState(demoMode),
    staleTime: 10000,
  });
  const isKiteLive = stateQuery.data?.execution_mode === 'kite_live';

  const validateQuery = useQuery({
    queryKey: ['validate', activeSymbol, side, demoMode],
    queryFn: () => quantApi.getValidation(activeSymbol, side, demoMode),
    enabled: Boolean(activeSymbol),
    staleTime: 15000,
  });

  const paperEntryMutation = useMutation({
    mutationFn: () =>
      quantApi.simulatePaperEntry(
        {
          symbol: activeSymbol,
          side,
          entry_price: validateQuery.data?.snapshot?.last_price,
          strategy: 'MANUAL_VALIDATOR',
          rationale: `Validator ${side} (${validateQuery.data?.score ?? 0}/100)`,
        },
        demoMode
      ),
    onSuccess: (res) => {
      setPaperResult(res);
      if (res.ok) {
        void queryClient.invalidateQueries({ queryKey: ['state'] });
      }
    },
    onError: (err: Error) => {
      setPaperResult({ ok: false, error: err.message });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = inputSymbol.trim().toUpperCase();
    if (!clean) return;
    setPaperResult(null);
    setActiveSymbol(clean);
  };

  const data = validateQuery.data;
  const snap = data?.snapshot;
  const smc = snap?.smc;

  return (
    <div className="flex flex-col gap-3">
      {/* Query Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 bg-[#0c111c] border border-[#1c2536] rounded-md">
        <div>
          <h1 className="text-sm font-semibold text-[#f1f5f9]">Deterministic Setup Validator</h1>
          <p className="text-xs text-[#8b9bb4]">
            Calls /api/validate · Deterministic quantitative &amp; SMC metrics first, narrative context below.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={inputSymbol}
            onChange={(e) => setInputSymbol(e.target.value.toUpperCase())}
            placeholder="NSE Symbol"
            aria-label="Symbol to validate"
            className="w-36 px-2.5 py-1.5 text-xs tabular-mono bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
          />

          <div className="flex items-center p-0.5 bg-[#070a10] border border-[#1c2536] rounded">
            {(['LONG', 'SHORT'] as TradeSide[]).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => {
                  setSide(s);
                  setPaperResult(null);
                }}
                className={`px-2.5 py-1 text-xs tabular-mono rounded transition-colors cursor-pointer ${
                  side === s
                    ? s === 'LONG'
                      ? 'bg-emerald-500/20 text-emerald-300 font-semibold'
                      : 'bg-red-500/20 text-red-300 font-semibold'
                    : 'text-[#8b9bb4] hover:text-[#e8eef7]'
                }`}
              >
                {s}
              </button>
            ))}
          </div>

          <button
            type="submit"
            disabled={validateQuery.isFetching}
            className="px-3 py-1.5 text-xs font-semibold text-[#041018] bg-sky-400 hover:bg-sky-300 disabled:opacity-50 rounded transition-colors cursor-pointer whitespace-nowrap"
          >
            {validateQuery.isFetching ? 'Validating…' : 'Run Validation'}
          </button>

          <button
            type="button"
            disabled={isKiteLive || paperEntryMutation.isPending || !snap}
            onClick={() => paperEntryMutation.mutate()}
            title={
              isKiteLive
                ? 'Blocked in KITE LIVE mode (paper-only)'
                : `Simulate ${side} paper entry through risk controller`
            }
            className={`px-2.5 py-1.5 text-xs font-semibold border rounded transition-colors cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed ${
              side === 'LONG'
                ? 'text-emerald-200 bg-emerald-500/20 hover:bg-emerald-500/30 border-emerald-500/50'
                : 'text-red-200 bg-red-500/20 hover:bg-red-500/30 border-red-500/50'
            }`}
          >
            {paperEntryMutation.isPending
              ? 'Sizing…'
              : isKiteLive
                ? 'Paper Only'
                : `Paper ${side} (Sim)`}
          </button>

          <button
            type="button"
            onClick={() => onInspectChart(activeSymbol)}
            className="px-2.5 py-1.5 text-xs font-medium text-[#cbd5e1] bg-[#141c2c] hover:bg-[#1d283d] border border-[#243044] rounded transition-colors cursor-pointer whitespace-nowrap"
          >
            Open Chart
          </button>
        </form>
      </div>

      {paperResult && (
        <div
          className={`px-3 py-2 rounded-md border text-xs tabular-mono flex flex-wrap items-center justify-between gap-2 ${
            paperResult.ok
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
              : 'bg-amber-500/15 border-amber-500/40 text-amber-200'
          }`}
        >
          {paperResult.ok && paperResult.position ? (
            <span>
              Paper position opened: <strong>{paperResult.position.side}</strong>{' '}
              <strong>{paperResult.position.qty}</strong> {paperResult.position.symbol} @{' '}
              {formatINR(paperResult.position.entry)} · SL {formatINR(paperResult.position.stop)} ·
              TGT {formatINR(paperResult.position.target)}
            </span>
          ) : (
            <span>Paper entry blocked: {paperResult.error || 'Risk controller rejected setup.'}</span>
          )}
          <button
            type="button"
            onClick={() => setPaperResult(null)}
            className="text-[11px] underline opacity-80 hover:opacity-100 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {validateQuery.isLoading ? (
        <div className="p-6 bg-[#0c111c] border border-[#1c2536] rounded-md text-xs text-[#8b9bb4] tabular-mono">
          Computing deterministic indicators for {activeSymbol}…
        </div>
      ) : validateQuery.isError ? (
        <div className="p-6 bg-[#0c111c] border border-red-500/30 rounded-md text-xs text-red-400">
          Validation error for {activeSymbol}: {(validateQuery.error as Error).message}
        </div>
      ) : data && snap ? (
        <>
          {/* 1. DETERMINISTIC METRICS FIRST (Primary Visual Authority) */}
          <section className="bg-[#0c111c] border border-[#1c2536] rounded-md p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2 pb-2.5 mb-3 border-b border-[#1c2536]">
              <div className="flex flex-wrap items-baseline gap-3">
                <span className="text-base font-bold text-[#f1f5f9] tabular-mono">
                  {data.symbol}
                </span>
                <span className="text-sm font-semibold text-[#f1f5f9] tabular-mono">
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
                  {snap.industry} · Side: {data.requested_side || side} · Source: {data.source}
                </span>
              </div>

              <div className="flex items-baseline gap-2 tabular-mono">
                <span className="text-xs text-[#8b9bb4]">Quant Score</span>
                <span
                  className={`text-base font-bold ${
                    data.score >= 70
                      ? 'text-emerald-400'
                      : data.score >= 55
                        ? 'text-amber-300'
                        : 'text-red-400'
                  }`}
                >
                  {data.score}/100
                </span>
                <span className="text-xs font-semibold text-[#cbd5e1]">{data.verdict_label}</span>
              </div>
            </div>

            {/* Core Deterministic Indicator Grid: RSI-14, ATR-14, CHOP-14, RVOL, VWAP, ORH/ORL */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 mb-3">
              <div className="p-2.5 bg-[#080c14] border border-[#1a2334] rounded">
                <div className="text-[11px] text-[#8b9bb4]">RSI-14</div>
                <div
                  className={`text-base font-semibold tabular-mono mt-0.5 ${
                    (snap.rsi_14 ?? 50) > 76
                      ? 'text-amber-300'
                      : (snap.rsi_14 ?? 50) >= 52
                        ? 'text-emerald-400'
                        : (snap.rsi_14 ?? 50) < 45
                          ? 'text-red-400'
                          : 'text-[#f1f5f9]'
                  }`}
                >
                  {formatNumber(snap.rsi_14, 1)}
                </div>
                <div className="text-[10px] text-[#64748b] mt-0.5">
                  {(snap.rsi_14 ?? 50) > 76
                    ? 'Overbought'
                    : (snap.rsi_14 ?? 50) >= 52
                      ? 'Bullish Momentum'
                      : (snap.rsi_14 ?? 50) < 45
                        ? 'Bearish / Weak'
                        : 'Neutral'}
                </div>
              </div>

              <div className="p-2.5 bg-[#080c14] border border-[#1a2334] rounded">
                <div className="text-[11px] text-[#8b9bb4]">ATR-14</div>
                <div className="text-base font-semibold tabular-mono text-[#f1f5f9] mt-0.5">
                  {formatINR(snap.atr_14)}
                </div>
                <div className="text-[10px] text-[#64748b] tabular-mono mt-0.5">
                  {snap.atr_14 && snap.last_price
                    ? `${((snap.atr_14 / snap.last_price) * 100).toFixed(2)}% of LTP`
                    : 'Volatility span'}
                </div>
              </div>

              <div className="p-2.5 bg-[#080c14] border border-[#1a2334] rounded">
                <div className="text-[11px] text-[#8b9bb4]">CHOP-14</div>
                <div
                  className={`text-base font-semibold tabular-mono mt-0.5 ${
                    (snap.choppiness_14 ?? 50) < 42
                      ? 'text-emerald-400'
                      : (snap.choppiness_14 ?? 50) > 58
                        ? 'text-red-400'
                        : 'text-amber-300'
                  }`}
                >
                  {formatNumber(snap.choppiness_14, 1)}
                </div>
                <div className="text-[10px] text-[#8b9bb4] mt-0.5">{snap.chop_regime}</div>
              </div>

              <div className="p-2.5 bg-[#080c14] border border-[#1a2334] rounded">
                <div className="text-[11px] text-[#8b9bb4]">RVOL</div>
                <div
                  className={`text-base font-semibold tabular-mono mt-0.5 ${
                    snap.rvol >= 1.5
                      ? 'text-cyan-300'
                      : snap.rvol >= 1.0
                        ? 'text-[#f1f5f9]'
                        : 'text-red-400'
                  }`}
                >
                  {formatNumber(snap.rvol, 2)}x
                </div>
                <div className="text-[10px] text-[#64748b] tabular-mono mt-0.5">
                  {snap.institutional_bars_count} footprint bar(s)
                </div>
              </div>

              <div className="p-2.5 bg-[#080c14] border border-[#1a2334] rounded">
                <div className="text-[11px] text-[#8b9bb4]">Session VWAP</div>
                <div className="text-base font-semibold tabular-mono text-amber-300 mt-0.5">
                  {formatINR(snap.vwap)}
                </div>
                <div
                  className={`text-[10px] tabular-mono mt-0.5 ${
                    snap.vwap_dist_pct >= 0 ? 'text-emerald-400' : 'text-red-400'
                  }`}
                >
                  {formatPct(snap.vwap_dist_pct)} vs VWAP
                </div>
              </div>

              <div className="p-2.5 bg-[#080c14] border border-[#1a2334] rounded">
                <div className="text-[11px] text-[#8b9bb4]">15m ORH / ORL</div>
                <div className="text-xs font-semibold tabular-mono text-sky-300 mt-1">
                  H {formatINR(snap.levels.or_high)}
                </div>
                <div className="text-xs font-semibold tabular-mono text-slate-300">
                  L {formatINR(snap.levels.or_low)}
                </div>
              </div>
            </div>

            {/* Deterministic SMC Structures: BOS/CHoCH, FVG, Order Blocks */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 pt-2 border-t border-[#151d2b]">
              {/* BOS / CHoCH */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <h2 className="text-xs font-semibold text-[#cbd5e1]">BOS / CHoCH Structure</h2>
                  <span
                    className={`text-[11px] font-semibold tabular-mono ${
                      smc?.bias === 'BULLISH'
                        ? 'text-emerald-400'
                        : smc?.bias === 'BEARISH'
                          ? 'text-red-400'
                          : 'text-[#8b9bb4]'
                    }`}
                  >
                    {smc?.bias || 'NEUTRAL'}
                  </span>
                </div>
                <p className="text-xs text-[#e8eef7] mb-2">{smc?.last_event || 'No structural break'}</p>
                {smc?.markers && smc.markers.length > 0 ? (
                  <ul className="divide-y divide-[#151d2b] text-xs tabular-mono">
                    {smc.markers
                      .slice(-4)
                      .reverse()
                      .map((m, idx) => (
                        <li key={`${m.time}-${idx}`} className="py-1 flex items-center justify-between">
                          <span
                            className={
                              m.text.includes('↑') ? 'text-emerald-400 font-medium' : 'text-red-400 font-medium'
                            }
                          >
                            {m.text}
                          </span>
                          <span className="text-[#8b9bb4]">{formatEpochIstHhmm(m.time)}</span>
                        </li>
                      ))}
                  </ul>
                ) : (
                  <p className="text-xs text-[#64748b]">No recent BOS/CHoCH markers detected.</p>
                )}
              </div>

              {/* Unmitigated FVGs */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <h2 className="text-xs font-semibold text-[#cbd5e1]">Fair Value Gaps (FVG)</h2>
                  <span className="text-[11px] tabular-mono text-[#8b9bb4]">
                    {smc?.fvgs?.length || 0} unmitigated
                  </span>
                </div>
                {smc?.fvgs && smc.fvgs.length > 0 ? (
                  <ul className="divide-y divide-[#151d2b] text-xs tabular-mono">
                    {smc.fvgs.map((fvg, idx) => (
                      <li key={`${fvg.at}-${idx}`} className="py-1.5 flex items-center justify-between gap-2">
                        <span
                          className={
                            fvg.type.includes('BULL') ? 'text-emerald-400 font-medium' : 'text-red-400 font-medium'
                          }
                        >
                          {fvg.type.replace('_FVG', '')}
                        </span>
                        <span className="text-[#e8eef7]">
                          {formatINR(fvg.bottom)} – {formatINR(fvg.top)}
                        </span>
                        <span className="text-[#64748b]">{fvg.at}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-[#64748b]">No unmitigated FVG zones in the recent window.</p>
                )}
              </div>

              {/* Order Blocks */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <h2 className="text-xs font-semibold text-[#cbd5e1]">Order Blocks</h2>
                  <span className="text-[11px] tabular-mono text-[#8b9bb4]">
                    {smc?.order_block ? '1 active' : 'None'}
                  </span>
                </div>
                {smc?.order_block ? (
                  <div className="p-2.5 bg-[#080c14] border border-[#1a2334] rounded text-xs tabular-mono">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-emerald-400">{smc.order_block.type}</span>
                      <span className="text-[#64748b]">{smc.order_block.at} IST</span>
                    </div>
                    <div className="text-[#f1f5f9] mt-1 font-medium">
                      {formatINR(smc.order_block.low)} – {formatINR(smc.order_block.high)}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-[#64748b]">No qualifying institutional order block prior to latest BOS.</p>
                )}
              </div>
            </div>

            {/* Deterministic Checklist */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-3 pt-3 border-t border-[#151d2b] text-xs">
              <div>
                <h3 className="text-[11px] font-semibold text-emerald-400 mb-1">
                  Deterministic Confirmations ({data.reasons_pro.length})
                </h3>
                {data.reasons_pro.length > 0 ? (
                  <ul className="space-y-1 text-[#cbd5e1]">
                    {data.reasons_pro.map((r, i) => (
                      <li key={i}>• {r}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[#64748b]">None.</p>
                )}
              </div>
              <div>
                <h3 className="text-[11px] font-semibold text-amber-300 mb-1">
                  Deterministic Cautions ({data.reasons_con.length})
                </h3>
                {data.reasons_con.length > 0 ? (
                  <ul className="space-y-1 text-[#cbd5e1]">
                    {data.reasons_con.map((r, i) => (
                      <li key={i}>• {r}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[#64748b]">No deterministic cautions flagged.</p>
                )}
              </div>
            </div>
          </section>

          {/* 2. GEMINI NARRATIVE BELOW — VISUALLY SUBORDINATE, EXPLICITLY LABELLED */}
          <section className="bg-[#090c13] border border-[#161e2c] rounded-md px-3.5 py-3 text-[#94a3b8]">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <span className="text-[11px] font-semibold text-[#8b9bb4] tracking-wide">
                Narrative, not signal
              </span>
              <span className="text-[11px] tabular-mono text-[#64748b]">
                Source: {data.ai_source}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-[#94a3b8]">{data.ai_narrative}</p>
          </section>
        </>
      ) : null}
    </div>
  );
}
