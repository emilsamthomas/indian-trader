import { useEffect, useMemo, useRef } from 'react';
import {
  CandlestickSeries,
  ColorType,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type Time,
} from 'lightweight-charts';
import { Lock } from 'lucide-react';
import type {
  CandleBar,
  CandleInterval,
  FixedScalePct,
  KeyLevels,
  OpenPosition,
  SignalCandidate,
  SmcStructure,
  VwapPoint,
} from '../api/types';
import { formatINR, formatPct, formatSignedINR } from '../utils/format';

export interface FixedScaleChartProps {
  symbol: string;
  candles: CandleBar[];
  vwapSeries: VwapPoint[];
  instBarTimes: number[];
  levels?: KeyLevels;
  smc?: SmcStructure;
  prevClose: number | null;
  scalePct: FixedScalePct;
  onScalePctChange: (pct: FixedScalePct) => void;
  interval: CandleInterval;
  onIntervalChange: (tf: CandleInterval) => void;
  openPosition?: OpenPosition | null;
  candidateSignal?: SignalCandidate | null;
}

const IST_OFFSET_SEC = 5.5 * 3600;

const SCALE_PRESETS: Array<{ value: FixedScalePct; label: string; hint: string }> = [
  { value: 10, label: '10% NIFTY50', hint: '±5% locked around Prev Close' },
  { value: 20, label: '20% STD EQ', hint: '±10% locked around Prev Close' },
  { value: 30, label: '30% HIGH-BETA', hint: '±15% locked around Prev Close' },
];

export function FixedScaleChart({
  symbol,
  candles,
  vwapSeries,
  instBarTimes,
  levels,
  smc,
  prevClose,
  scalePct,
  onScalePctChange,
  interval,
  onIntervalChange,
  openPosition,
  candidateSignal,
}: FixedScaleChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  const anchorPrice = useMemo(() => {
    if (prevClose && prevClose > 0) return prevClose;
    if (candles.length > 0) return candles[0].open;
    return null;
  }, [prevClose, candles]);

  // Strict fixed-percentage vertical bounds locked to prev_close. Never auto-scales.
  const lockedBounds = useMemo(() => {
    if (!anchorPrice || anchorPrice <= 0) return null;
    const halfSpan = scalePct / 100 / 2;
    return {
      minValue: Number((anchorPrice * (1 - halfSpan)).toFixed(2)),
      maxValue: Number((anchorPrice * (1 + halfSpan)).toFixed(2)),
    };
  }, [anchorPrice, scalePct]);

  const activePlanOverlay = useMemo(() => {
    if (openPosition) {
      return {
        source: 'POSITION' as const,
        side: openPosition.side,
        entry: openPosition.entry,
        stop: openPosition.current_stop || openPosition.stop,
        target: openPosition.target,
        qty: openPosition.qty,
        pnlInr: openPosition.unrealized_pnl_inr,
      };
    }
    if (candidateSignal) {
      return {
        source: 'SIGNAL' as const,
        side: candidateSignal.side,
        entry: candidateSignal.entry,
        stop: candidateSignal.stop,
        target: candidateSignal.target,
        qty: candidateSignal.qty ?? null,
        pnlInr: null,
      };
    }
    return null;
  }, [openPosition, candidateSignal]);

  const lastBar = candles.length > 0 ? candles[candles.length - 1] : null;
  const livePnl = useMemo(() => {
    if (!openPosition) return null;
    const ltp = lastBar ? lastBar.close : openPosition.last_price;
    const isLong = openPosition.side === 'LONG';
    const rawMtm = (isLong ? ltp - openPosition.entry : openPosition.entry - ltp) * openPosition.qty;
    const pnlInr = Number.isFinite(openPosition.unrealized_pnl_inr)
      ? openPosition.unrealized_pnl_inr
      : rawMtm;
    const notional = openPosition.entry * openPosition.qty;
    const pnlPct = notional > 0 ? (pnlInr / notional) * 100 : 0;
    return { pnlInr, pnlPct, ltp };
  }, [openPosition, lastBar]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;

    const toIstTime = (epochSec: number): Time => (Number(epochSec) + IST_OFFSET_SEC) as Time;

    const chart = createChart(el, {
      width: el.clientWidth,
      height: el.clientHeight || 440,
      layout: {
        background: { type: ColorType.Solid, color: '#090d16' },
        textColor: '#94a3b8',
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(28, 37, 54, 0.65)' },
        horzLines: { color: 'rgba(28, 37, 54, 0.65)' },
      },
      crosshair: {
        mode: 0,
        vertLine: { color: '#475569', width: 1, style: LineStyle.Dashed },
        horzLine: { color: '#475569', width: 1, style: LineStyle.Dashed },
      },
      rightPriceScale: {
        borderColor: '#1c2536',
        autoScale: false,
        scaleMargins: { top: 0.04, bottom: 0.16 },
      },
      timeScale: {
        borderColor: '#1c2536',
        timeVisible: true,
        secondsVisible: false,
      },
      // X-axis zoom & pan ONLY; Y-axis scale and vertical pan are permanently locked.
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: {
          time: true,
          price: false,
        },
        axisDoubleClickReset: {
          time: true,
          price: false,
        },
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
    });
    chartRef.current = chart;

    const fixedAutoscale = lockedBounds
      ? () => ({
          priceRange: {
            minValue: lockedBounds.minValue,
            maxValue: lockedBounds.maxValue,
          },
        })
      : undefined;

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#10b981',
      downColor: '#ef4444',
      borderUpColor: '#10b981',
      borderDownColor: '#ef4444',
      wickUpColor: '#10b981',
      wickDownColor: '#ef4444',
      autoscaleInfoProvider: fixedAutoscale,
    });

    const dedupedCandles = Array.from(
      new Map(
        candles
          .filter(
            (c) =>
              Number.isFinite(Number(c.time)) &&
              Number.isFinite(Number(c.open)) &&
              Number.isFinite(Number(c.high)) &&
              Number.isFinite(Number(c.low)) &&
              Number.isFinite(Number(c.close))
          )
          .map((c) => [Number(c.time), c])
      ).values()
    ).sort((a, b) => Number(a.time) - Number(b.time));

    const formattedCandles = dedupedCandles.map((c) => ({
      time: toIstTime(c.time),
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
    }));
    candleSeries.setData(formattedCandles);

    // Volume histogram isolated on its own scale at the bottom 15%
    const instSet = new Set(instBarTimes);
    const volSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'vol_scale',
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale('vol_scale').applyOptions({
      scaleMargins: { top: 0.85, bottom: 0 },
    });
    volSeries.setData(
      dedupedCandles.map((c) => ({
        time: toIstTime(c.time),
        value: c.volume || 0,
        color: instSet.has(c.time)
          ? '#22d3ee'
          : c.close >= c.open
            ? 'rgba(16, 185, 129, 0.28)'
            : 'rgba(239, 68, 68, 0.28)',
      }))
    );

    // Session VWAP overlay (inherits same fixed bounds so it never triggers autoscale)
    const dedupedVwap = Array.from(
      new Map(
        vwapSeries
          .filter((v) => Number.isFinite(Number(v.time)) && Number.isFinite(Number(v.vwap)))
          .map((v) => [Number(v.time), v])
      ).values()
    ).sort((a, b) => Number(a.time) - Number(b.time));

    if (dedupedVwap.length > 0) {
      const vwapLine = chart.addSeries(LineSeries, {
        color: '#f59e0b',
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
        title: 'VWAP',
        autoscaleInfoProvider: fixedAutoscale,
      });
      vwapLine.setData(
        dedupedVwap.map((v) => ({
          time: toIstTime(v.time),
          value: v.vwap,
        }))
      );
    }

    // SMC BOS / CHoCH structural markers
    if (smc?.markers && smc.markers.length > 0) {
      const sortedMarkers = [...smc.markers]
        .map((m) => ({
          time: toIstTime(m.time),
          position: m.position,
          color: m.color,
          shape: m.shape,
          text: m.text,
        }))
        .sort((a, b) => Number(a.time) - Number(b.time));
      createSeriesMarkers(candleSeries, sortedMarkers);
    }

    // Reference price lines: Prev Close, ORH, ORL
    if (anchorPrice) {
      candleSeries.createPriceLine({
        price: anchorPrice,
        color: '#64748b',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: 'PREV CLOSE',
      });
    }
    if (levels?.or_high) {
      candleSeries.createPriceLine({
        price: levels.or_high,
        color: '#38bdf8',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'ORH',
      });
    }
    if (levels?.or_low) {
      candleSeries.createPriceLine({
        price: levels.or_low,
        color: '#94a3b8',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'ORL',
      });
    }

    // Entry, Stop, Target & Live P&L overlays
    if (activePlanOverlay) {
      const entryTitle =
        activePlanOverlay.source === 'POSITION' && livePnl
          ? `ENTRY ${activePlanOverlay.side} ×${activePlanOverlay.qty} (${formatSignedINR(livePnl.pnlInr)})`
          : `ENTRY (${activePlanOverlay.side})`;

      candleSeries.createPriceLine({
        price: activePlanOverlay.entry,
        color:
          activePlanOverlay.source === 'POSITION' && livePnl
            ? livePnl.pnlInr >= 0
              ? '#10b981'
              : '#ef4444'
            : '#38bdf8',
        lineWidth: 2,
        lineStyle:
          activePlanOverlay.source === 'POSITION' ? LineStyle.Solid : LineStyle.LargeDashed,
        axisLabelVisible: true,
        title: entryTitle,
      });

      candleSeries.createPriceLine({
        price: activePlanOverlay.stop,
        color: '#ef4444',
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: openPosition?.be_locked ? 'STOP (BE LOCK)' : 'STOP',
      });

      candleSeries.createPriceLine({
        price: activePlanOverlay.target,
        color: '#10b981',
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: 'TARGET',
      });
    }

    const enforceLockedYScale = () => {
      if (!lockedBounds) return;
      const rightScale = chart.priceScale('right');
      rightScale.applyOptions({ autoScale: false });
      rightScale.setVisibleRange({
        from: lockedBounds.minValue,
        to: lockedBounds.maxValue,
      });
    };

    const fitAndLock = () => {
      chart.timeScale().fitContent();
      enforceLockedYScale();
    };
    fitAndLock();
    const rafId = window.requestAnimationFrame(fitAndLock);

    // Re-assert fixed Y-bounds whenever X-axis zoom or pan changes
    const onLogicalRangeChange = () => {
      enforceLockedYScale();
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onLogicalRangeChange);

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          chart.applyOptions({ width: Math.floor(width), height: Math.floor(height) });
          enforceLockedYScale();
        }
      }
    });
    resizeObserver.observe(el);

    return () => {
      window.cancelAnimationFrame(rafId);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onLogicalRangeChange);
      resizeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [
    symbol,
    interval,
    candles,
    vwapSeries,
    instBarTimes,
    levels,
    smc,
    anchorPrice,
    lockedBounds,
    activePlanOverlay,
    livePnl,
    openPosition?.be_locked,
  ]);

  return (
    <div className="flex h-full flex-col bg-[#090d16] border border-[#1c2536] rounded-md overflow-hidden">
      {/* Dense single-row chart toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[#1c2536] bg-[#0c111c]">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1" role="group" aria-label="Candle timeframe">
            {(['1m', '5m', '15m'] as CandleInterval[]).map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => onIntervalChange(tf)}
                className={`px-2 py-1 text-xs tabular-mono rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  interval === tf
                    ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40 font-semibold'
                    : 'text-[#8b9bb4] hover:text-[#e8eef7] border border-transparent'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          <span className="text-[#2c3a52] select-none" aria-hidden="true">
            |
          </span>

          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Fixed percentage Y-scale">
            <span className="inline-flex items-center gap-1 text-[11px] text-[#8b9bb4] mr-1 whitespace-nowrap">
              <Lock className="w-3 h-3 text-emerald-400" />
              Fixed Y-Scale
            </span>
            {SCALE_PRESETS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                title={preset.hint}
                onClick={() => onScalePctChange(preset.value)}
                className={`px-2 py-1 text-[11px] tabular-mono rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  scalePct === preset.value
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-semibold'
                    : 'text-[#8b9bb4] hover:text-[#e8eef7] border border-transparent'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-3 text-[11px] tabular-mono">
          {lockedBounds && (
            <span className="text-[#8b9bb4] whitespace-nowrap">
              Y Locked: {formatINR(lockedBounds.minValue, 1)} – {formatINR(lockedBounds.maxValue, 1)} (X Zoom Only)
            </span>
          )}
          {livePnl && (
            <span
              className={`font-semibold whitespace-nowrap ${
                livePnl.pnlInr >= 0 ? 'text-emerald-400' : 'text-red-400'
              }`}
            >
              Live P&amp;L: {formatSignedINR(livePnl.pnlInr)} ({formatPct(livePnl.pnlPct)})
            </span>
          )}
        </div>
      </div>

      {/* Chart viewport */}
      <div className="relative flex-1 min-h-[340px] sm:min-h-[420px]">
        <div ref={containerRef} className="absolute inset-0" />
        {candles.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-[#8b9bb4]">
            No intraday candles returned for {symbol}.
          </div>
        )}
      </div>

      {/* Clean unboxed legend strip */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-1.5 border-t border-[#1c2536] bg-[#0c111c] text-[11px] text-[#8b9bb4] tabular-mono">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            <span className="text-amber-400 font-semibold">VWAP</span> Amber
          </span>
          <span aria-hidden="true">·</span>
          <span>
            <span className="text-sky-400 font-semibold">ORH</span> / <span className="text-slate-300">ORL</span> Dashed
          </span>
          <span aria-hidden="true">·</span>
          <span>
            <span className="text-cyan-400 font-semibold">Cyan Vol</span> &gt;1.8x RVOL
          </span>
          {activePlanOverlay && (
            <>
              <span aria-hidden="true">·</span>
              <span>
                {activePlanOverlay.source === 'POSITION' ? 'Position' : 'Signal'}{' '}
                <strong className="text-[#e8eef7]">{formatINR(activePlanOverlay.entry)}</strong> / SL{' '}
                <strong className="text-red-400">{formatINR(activePlanOverlay.stop)}</strong> / TGT{' '}
                <strong className="text-emerald-400">{formatINR(activePlanOverlay.target)}</strong>
              </span>
            </>
          )}
        </div>
        {anchorPrice && (
          <span className="whitespace-nowrap">
            Prev Close: <strong className="text-[#e8eef7]">{formatINR(anchorPrice)}</strong>
          </span>
        )}
      </div>
    </div>
  );
}
