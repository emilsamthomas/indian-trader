import React, { useEffect, useRef, useMemo } from 'react';
import {
  createChart,
  CandlestickSeries,
  LineSeries,
  HistogramSeries,
  createSeriesMarkers,
  ColorType,
  LineStyle,
} from 'lightweight-charts';
import { Lock, Maximize2 } from 'lucide-react';
import { formatINR } from '../utils/indianFormat';

/**
 * Fixed-Percentage Scaling Chart (Anti-FOMO UI from r/IndiaAlgoTrading).
 *
 * Modes:
 * - 'smart': Auto-picks 10% for NIFTY 50, 20% for standard NSE EQ, 30% for high-volatility
 * - '10': Fixed 10% total vertical span around prev_close (±5%)
 * - '20': Fixed 20% total vertical span around prev_close (±10%)
 * - '30': Fixed 30% total vertical span around prev_close (±15%)
 * - 'auto': Standard broker auto-scaling (stretches 0.4% micro-noise across screen)
 */
export default function FixedScaleChart({
  symbol,
  candles = [],
  vwapSeries = [],
  instBarTimes = [],
  smc = {},
  levels = {},
  prevClose,
  recommendedScalePct = 10,
  scaleMode = 'smart',
  onScaleModeChange,
  interval = '5m',
  onIntervalChange,
  tradePlan = null,
  openPosition = null,
  showVwap = true,
  showSmc = true,
}) {
  const containerRef = useRef(null);
  const chartRef = useRef(null);

  const activePct = useMemo(() => {
    if (scaleMode === 'auto') return null;
    if (scaleMode === 'smart') return recommendedScalePct || 10;
    return Number(scaleMode);
  }, [scaleMode, recommendedScalePct]);

  const anchorPrice = useMemo(() => {
    if (prevClose && prevClose > 0) return Number(prevClose);
    if (candles.length > 0) return Number(candles[0].open);
    return null;
  }, [prevClose, candles]);

  const lockedBounds = useMemo(() => {
    if (!activePct || !anchorPrice) return null;
    const halfSpan = (activePct / 100) / 2;
    let minVal = anchorPrice * (1 - halfSpan);
    let maxVal = anchorPrice * (1 + halfSpan);
    // Ensure all candles & stops/targets still remain visible if stock moved past halfSpan
    for (const c of candles.slice(-75)) {
      if (c.low < minVal) minVal = c.low * 0.995;
      if (c.high > maxVal) maxVal = c.high * 1.005;
    }
    if (tradePlan?.plan) {
      if (tradePlan.plan.stop && tradePlan.plan.stop < minVal) minVal = tradePlan.plan.stop * 0.995;
      if (tradePlan.plan.target && tradePlan.plan.target > maxVal) maxVal = tradePlan.plan.target * 1.005;
    }
    return { minValue: minVal, maxValue: maxVal };
  }, [activePct, anchorPrice, candles, tradePlan]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const IST_OFFSET_SEC = 5.5 * 3600;
    const toIstTime = (t) => Number(t) + IST_OFFSET_SEC;

    const chart = createChart(el, {
      width: el.clientWidth,
      height: el.clientHeight || 430,
      layout: {
        background: { type: ColorType.Solid, color: '#0b0f19' },
        textColor: '#94a3b8',
        fontFamily: "'JetBrains Mono', 'Inter', monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(30, 41, 59, 0.45)' },
        horzLines: { color: 'rgba(30, 41, 59, 0.45)' },
      },
      crosshair: {
        mode: 0,
        vertLine: { color: '#475569', width: 1, style: LineStyle.Dashed },
        horzLine: { color: '#475569', width: 1, style: LineStyle.Dashed },
      },
      rightPriceScale: {
        borderColor: '#1e293b',
        scaleMargins: { top: 0.06, bottom: 0.18 },
      },
      timeScale: {
        borderColor: '#1e293b',
        timeVisible: true,
        secondsVisible: false,
      },
    });
    chartRef.current = chart;

    const instSet = new Set(instBarTimes);

    const candleOptions = {
      upColor: '#10b981',
      downColor: '#f43f5e',
      borderUpColor: '#10b981',
      borderDownColor: '#f43f5e',
      wickUpColor: '#10b981',
      wickDownColor: '#f43f5e',
    };

    if (lockedBounds) {
      candleOptions.autoscaleInfoProvider = () => ({
        priceRange: {
          minValue: lockedBounds.minValue,
          maxValue: lockedBounds.maxValue,
        },
      });
    }

    const candleSeries = chart.addSeries(CandlestickSeries, candleOptions);
    const formattedCandles = candles.map((c) => ({
      time: toIstTime(c.time),
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
    }));
    candleSeries.setData(formattedCandles);

    // Volume histogram at bottom 16% of chart (institutional footprint bars highlighted in cyan!)
    const volSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'vol_scale',
    });
    chart.priceScale('vol_scale').applyOptions({
      scaleMargins: { top: 0.84, bottom: 0 },
    });
    volSeries.setData(
      candles.map((c) => {
        const isInst = instSet.has(c.time);
        const up = c.close >= c.open;
        return {
          time: toIstTime(c.time),
          value: c.volume || 0,
          color: isInst
            ? '#06b6d4'
            : up
              ? 'rgba(16, 185, 129, 0.32)'
              : 'rgba(244, 63, 94, 0.32)',
        };
      })
    );

    // Session VWAP overlay
    if (showVwap && vwapSeries.length > 0) {
      const vwapLine = chart.addSeries(LineSeries, {
        color: '#f59e0b',
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
        title: 'VWAP',
      });
      vwapLine.setData(
        vwapSeries.map((v) => ({
          time: toIstTime(v.time),
          value: v.vwap,
        }))
      );
    }

    // SMC BOS / CHoCH markers
    if (showSmc && smc?.markers?.length > 0) {
      const sortedMarkers = [...smc.markers]
        .map((m) => ({ ...m, time: toIstTime(m.time) }))
        .sort((a, b) => a.time - b.time);
      createSeriesMarkers(candleSeries, sortedMarkers);
    }

    // Key Reference & Trade Plan Price Lines directly on chart (eliminates tab-switching!)
    if (anchorPrice) {
      candleSeries.createPriceLine({
        price: anchorPrice,
        color: '#64748b',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: 'Prev Close',
      });
    }
    if (levels?.or_high) {
      candleSeries.createPriceLine({
        price: levels.or_high,
        color: 'rgba(56, 189, 248, 0.65)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'OR High',
      });
    }
    if (levels?.or_low) {
      candleSeries.createPriceLine({
        price: levels.or_low,
        color: 'rgba(148, 163, 184, 0.5)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'OR Low',
      });
    }

    // Active Trade Plan overlays (Entry, Tick-Rounded Stop, Target, Upper Circuit)
    const p = tradePlan?.plan;
    if (p && p.symbol === symbol) {
      candleSeries.createPriceLine({
        price: p.entry,
        color: '#38bdf8',
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: `PLAN ENTRY`,
      });
      candleSeries.createPriceLine({
        price: p.stop,
        color: '#f43f5e',
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: `STOP (${p.stop_rule})`,
      });
      candleSeries.createPriceLine({
        price: p.target,
        color: '#10b981',
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: `TARGET (${p.target_r}R)`,
      });
      if (p.upper_circuit) {
        candleSeries.createPriceLine({
          price: p.upper_circuit,
          color: '#eab308',
          lineWidth: 1,
          lineStyle: LineStyle.SparseDotted,
          axisLabelVisible: true,
          title: 'UPPER CIRCUIT',
        });
      }
    }

    // Open Live/Paper Position overlay directly on chart!
    if (openPosition && openPosition.avgPrice > 0) {
      const lastClose = candles.length ? candles[candles.length - 1].close : openPosition.avgPrice;
      const pnl = (lastClose - openPosition.avgPrice) * openPosition.qty;
      candleSeries.createPriceLine({
        price: openPosition.avgPrice,
        color: pnl >= 0 ? '#22c55e' : '#ef4444',
        lineWidth: 2,
        lineStyle: LineStyle.LargeDashed,
        axisLabelVisible: true,
        title: `POS +${openPosition.qty} (${pnl >= 0 ? '+' : ''}${formatINR(pnl)})`,
      });
    }

    chart.timeScale().fitContent();

    const handleResize = () => {
      if (containerRef.current && chartRef.current) {
        chartRef.current.applyOptions({
          width: containerRef.current.clientWidth,
          height: containerRef.current.clientHeight || 430,
        });
      }
    };
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      chart.remove();
      chartRef.current = null;
    };
  }, [
    symbol,
    candles,
    vwapSeries,
    instBarTimes,
    smc,
    levels,
    anchorPrice,
    lockedBounds,
    tradePlan,
    openPosition,
    showVwap,
    showSmc,
  ]);

  return (
    <div className="chart-shell">
      <div className="chart-toolbar">
        <div className="toolbar-group">
          <span className="toolbar-label">TF</span>
          {['1m', '5m', '15m'].map((tf) => (
            <button
              key={tf}
              className={`pill-btn ${interval === tf ? 'active' : ''}`}
              onClick={() => onIntervalChange(tf)}
            >
              {tf}
            </button>
          ))}
        </div>

        <div className="toolbar-group scale-selector">
          <span className="toolbar-label">
            {activePct ? <Lock size={12} className="icon-emerald" /> : <Maximize2 size={12} className="icon-amber" />}
            ANTI-FOMO Y-SCALE:
          </span>
          {[
            { id: 'smart', label: `SMART (${recommendedScalePct}%)` },
            { id: '10', label: '10% NIFTY50' },
            { id: '20', label: '20% STD EQ' },
            { id: '30', label: '30% HIGH-VOL' },
            { id: 'auto', label: 'AUTO (STRETCH)' },
          ].map((opt) => (
            <button
              key={opt.id}
              className={`pill-btn ${scaleMode === opt.id ? (opt.id === 'auto' ? 'active-warn' : 'active-emerald') : ''}`}
              onClick={() => onScaleModeChange(opt.id)}
              title={
                opt.id === 'auto'
                  ? 'Standard broker auto-scale: stretches tiny 0.4% noise across the screen'
                  : 'Locks vertical Y-axis to true percentage proportion around Prev Close so micro-wiggles never trigger FOMO'
              }
            >
              {opt.label}
            </button>
          ))}
        </div>

        {lockedBounds && (
          <div className="scale-readout">
            Locked Span: {formatINR(lockedBounds.minValue, 0)} – {formatINR(lockedBounds.maxValue, 0)}
          </div>
        )}
      </div>

      <div ref={containerRef} className="chart-canvas" />

      <div className="chart-legend-footer">
        <span><i className="dot dot-vwap" /> Session VWAP</span>
        <span><i className="dot dot-inst" /> Cyan Vol = Institutional Footprint (&gt;1.8x RVOL)</span>
        <span><i className="dot dot-or" /> 15m Opening Range</span>
        {smc?.order_block && (
          <span className="ob-chip">
            Bullish OB: {formatINR(smc.order_block.low)} – {formatINR(smc.order_block.high)} ({smc.order_block.at})
          </span>
        )}
        {smc?.fvgs?.length > 0 && (
          <span className="fvg-chip">
            Unmitigated FVG: {formatINR(smc.fvgs[smc.fvgs.length - 1].bottom)} – {formatINR(smc.fvgs[smc.fvgs.length - 1].top)}
          </span>
        )}
      </div>
    </div>
  );
}
