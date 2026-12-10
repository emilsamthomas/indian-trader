/**
 * Multi-Year NSE Equity Delivery (CNC) Swing & Momentum Engine
 * Models exact Zerodha Equity Delivery charges: ₹0 brokerage, 0.1% buy+sell STT,
 * 0.00297% NSE exchange, 0.0001% SEBI, 0.015% stamp duty, 18% GST, ₹15.34 CDSL DP sell fee.
 */

import { loadLocalHistoryCandles } from './providers.mjs';
import { loadNiftyMetadata } from './configStore.mjs';
import { roundNum } from './riskController.mjs';
import { deflatedSharpeRatio } from './validationStats.mjs';

export const CNC_STRATEGIES = [
  'CNC_RSI2_PULLBACK',
  'CNC_RS_BREAKOUT',
  'CNC_50DMA_BOUNCE',
];

export function computeZerodhaCncCharges(entryPrice, exitPrice, qty, costMultiplier = 1.0) {
  const mult = Number(costMultiplier);
  if (!Number.isFinite(mult) || mult < 0 || qty <= 0 || entryPrice <= 0 || exitPrice <= 0) {
    return { brokerage: 0, stt: 0, exchange: 0, sebi: 0, stamp: 0, gst: 0, dp: 0, total: 0 };
  }
  const buyVal = entryPrice * qty;
  const sellVal = exitPrice * qty;
  const turnover = buyVal + sellVal;

  const brokerage = 0.0; // Zerodha Equity Delivery = ₹0 brokerage
  const stt = buyVal * 0.001 + sellVal * 0.001; // 0.1% on both buy & sell
  const exchange = turnover * 0.0000297;
  const sebi = turnover * 0.000001;
  const stamp = buyVal * 0.00015; // 0.015% on buy side
  const gst = 0.18 * (brokerage + exchange + sebi);
  const dp = 15.34; // CDSL ₹13 + 18% GST per sell delivery order
  const total = brokerage + stt + exchange + sebi + stamp + gst + dp;

  return {
    brokerage: 0,
    stt: roundNum(stt * mult, 2),
    exchange: roundNum(exchange * mult, 2),
    sebi: roundNum(sebi * mult, 2),
    stamp: roundNum(stamp * mult, 2),
    gst: roundNum(gst * mult, 2),
    dp: roundNum(dp * mult, 2),
    total: roundNum(total * mult, 2),
  };
}

function smaAt(bars, idx, period) {
  if (idx < period - 1) return null;
  let sum = 0;
  for (let i = idx - period + 1; i <= idx; i += 1) sum += bars[i].close;
  return sum / period;
}

function avgVolAt(bars, idx, period = 20) {
  if (idx < period) return 1;
  let sum = 0;
  for (let i = idx - period; i < idx; i += 1) sum += Number(bars[i].volume || 0);
  return Math.max(sum / period, 1);
}

function atrAt(bars, idx, period = 14) {
  if (idx < period) return null;
  let sum = 0;
  for (let i = idx - period + 1; i <= idx; i += 1) {
    const cur = bars[i];
    const prev = bars[i - 1];
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close)
    );
    sum += tr;
  }
  return sum / period;
}

function rsiAt(bars, idx, period = 14) {
  if (idx < period) return null;
  let gains = 0;
  let losses = 0;
  for (let i = idx - period + 1; i <= idx; i += 1) {
    const diff = bars[i].close - bars[i - 1].close;
    if (diff > 0) gains += diff;
    else losses -= diff;
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function precomputeSeries(bars) {
  const n = bars.length;
  const out = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const sma5 = smaAt(bars, i, 5);
    const sma20 = smaAt(bars, i, 20);
    const sma50 = smaAt(bars, i, 50);
    const sma200 = smaAt(bars, i, 200);
    const atr14 = atrAt(bars, i, 14);
    const rsi2 = rsiAt(bars, i, 2);
    const rsi14 = rsiAt(bars, i, 14);
    const ret60 = i >= 60 && bars[i - 60].close > 0
      ? ((bars[i].close - bars[i - 60].close) / bars[i - 60].close) * 100
      : null;
    let high20 = null;
    if (i >= 20) {
      let mx = -Infinity;
      for (let j = i - 20; j < i; j += 1) mx = Math.max(mx, bars[j].high);
      high20 = mx;
    }
    const rvol = Number(bars[i].volume || 0) / avgVolAt(bars, i, 20);
    out[i] = {
      bar: bars[i],
      date: bars[i].ist.slice(0, 10),
      sma5,
      sma20,
      sma50,
      sma200,
      atr14,
      rsi2,
      rsi14,
      ret60,
      high20,
      rvol,
    };
  }
  return out;
}

function detectDailySignal(sym, series, idx, enabledSet) {
  if (idx < 200) return null;
  const cur = series[idx];
  const prev = series[idx - 1];
  const { bar, sma20, sma50, sma200, atr14, rsi2, rsi14, ret60, high20, rvol } = cur;
  if (!sma50 || !sma200 || !atr14 || atr14 <= 0) return null;

  const price = bar.close;

  // 1. CNC_RSI2_PULLBACK (Connors 2-period RSI flush in strong 200-DMA uptrend)
  if (
    enabledSet.has('CNC_RSI2_PULLBACK') &&
    price > sma200 * 1.01 &&
    rsi2 !== null &&
    rsi2 < 10.0 &&
    bar.close < prev.bar.close
  ) {
    const stop = roundNum(price - atr14 * 2.5, 2);
    return {
      symbol: sym,
      strategy: 'CNC_RSI2_PULLBACK',
      entry_ref: price,
      stop,
      target: roundNum(cur.sma5 || price * 1.03, 2),
      atr: atr14,
      score: roundNum(85 + Math.min(14, (10 - rsi2) * 1.5), 1),
      rsi2: roundNum(rsi2, 1),
      rsi14: roundNum(rsi14 ?? 50, 1),
      ret60: roundNum(ret60 ?? 0, 1),
      rationale: `RSI(2) ${rsi2.toFixed(1)} flush above 200-DMA (₹${sma200.toFixed(0)}) — exit on >5-DMA snapback.`,
    };
  }

  // 2. CNC_RS_BREAKOUT (20-day Donchian breakout in institutional RS leader)
  if (
    enabledSet.has('CNC_RS_BREAKOUT') &&
    price > sma50 &&
    sma50 > sma200 &&
    ret60 !== null &&
    ret60 >= 8.0 &&
    high20 !== null &&
    price > high20 &&
    rvol >= 1.25
  ) {
    const stop = roundNum(price - atr14 * 2.5, 2);
    return {
      symbol: sym,
      strategy: 'CNC_RS_BREAKOUT',
      entry_ref: price,
      stop,
      target: roundNum(price + atr14 * 6.0, 2),
      atr: atr14,
      score: roundNum(80 + Math.min(15, ret60 * 0.4) + Math.min(5, (rvol - 1) * 4), 1),
      rsi2: roundNum(rsi2 ?? 50, 1),
      rsi14: roundNum(rsi14 ?? 50, 1),
      ret60: roundNum(ret60, 1),
      rationale: `20D Breakout (+${ret60.toFixed(1)}% 60D RS, RVOL ${rvol.toFixed(1)}x) above 50/200-DMA — 2.5x ATR trail.`,
    };
  }

  // 3. CNC_50DMA_BOUNCE (Pullback reclaim off 20/50-DMA in uptrend)
  if (
    enabledSet.has('CNC_50DMA_BOUNCE') &&
    price > sma200 &&
    sma50 > sma200 &&
    ret60 !== null &&
    ret60 >= 5.0 &&
    sma20 !== null &&
    (prev.bar.low <= sma20 * 1.005 || prev.bar.low <= sma50 * 1.015) &&
    (prev.rsi14 ?? 50) <= 50 &&
    bar.close > bar.open &&
    bar.close > prev.bar.high
  ) {
    const swingLow = Math.min(prev.bar.low, bar.low);
    const stop = roundNum(swingLow - atr14 * 0.5, 2);
    const risk = Math.max(price - stop, atr14 * 0.8);
    return {
      symbol: sym,
      strategy: 'CNC_50DMA_BOUNCE',
      entry_ref: price,
      stop,
      target: roundNum(price + risk * 2.5, 2),
      atr: atr14,
      score: roundNum(78 + Math.min(12, ret60 * 0.4), 1),
      rsi2: roundNum(rsi2 ?? 50, 1),
      rsi14: roundNum(rsi14 ?? 50, 1),
      ret60: roundNum(ret60, 1),
      rationale: `Bullish 20/50-DMA reclaim (+${ret60.toFixed(1)}% 60D trend) — 2.5R swing target.`,
    };
  }

  return null;
}

function summarizeTrades(trades, startCapital, yearsSpan, trials = 3) {
  const n = trades.length;
  if (!n) {
    return {
      trades: 0,
      win_rate_pct: 0,
      profit_factor: 0,
      gross_pnl_inr: 0,
      total_charges_inr: 0,
      net_pnl_inr: 0,
      net_return_pct: 0,
      cagr_pct: 0,
      max_drawdown_pct: 0,
      expectancy_r: 0,
      trade_sharpe: 0,
      dsr: 0,
      avg_hold_days: 0,
    };
  }
  let eq = startCapital;
  let peak = startCapital;
  let maxDdPct = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let grossTotal = 0;
  let chargesTotal = 0;
  let netTotal = 0;
  let wins = 0;
  let sumR = 0;
  let sumHold = 0;

  for (const t of trades) {
    grossTotal += t.gross_pnl_inr;
    chargesTotal += t.charges_inr;
    netTotal += t.net_pnl_inr;
    sumR += t.net_r;
    sumHold += t.hold_days;
    if (t.net_pnl_inr > 0) {
      wins += 1;
      grossWin += t.net_pnl_inr;
    } else {
      grossLoss += Math.abs(t.net_pnl_inr);
    }
    eq += t.net_pnl_inr;
    if (eq > peak) peak = eq;
    const ddPct = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
    if (ddPct > maxDdPct) maxDdPct = ddPct;
  }

  const meanR = sumR / n;
  const variance = n > 1
    ? trades.reduce((acc, t) => acc + (t.net_r - meanR) ** 2, 0) / (n - 1)
    : 0;
  const sd = Math.sqrt(variance);
  const sharpe = sd > 0 ? meanR / sd : 0;
  const dsrRes = deflatedSharpeRatio({ sr: sharpe, trades: n, trials: Math.max(3, trials), skew: 0, kurtosis: 3 });
  const endEq = startCapital + netTotal;
  const cagr = yearsSpan > 0.25 && endEq > 0
    ? (Math.pow(endEq / startCapital, 1 / yearsSpan) - 1) * 100
    : (netTotal / startCapital) * 100;

  return {
    trades: n,
    win_rate_pct: roundNum((wins / n) * 100, 1),
    profit_factor: grossLoss > 0 ? roundNum(grossWin / grossLoss, 2) : grossWin > 0 ? 99 : 0,
    gross_pnl_inr: roundNum(grossTotal, 2),
    total_charges_inr: roundNum(chargesTotal, 2),
    net_pnl_inr: roundNum(netTotal, 2),
    net_return_pct: roundNum((netTotal / startCapital) * 100, 2),
    cagr_pct: roundNum(cagr, 2),
    max_drawdown_pct: roundNum(maxDdPct, 2),
    expectancy_r: roundNum(meanR, 3),
    trade_sharpe: roundNum(sharpe, 3),
    dsr: roundNum(dsrRes.dsr, 4),
    avg_hold_days: roundNum(sumHold / n, 1),
  };
}

export function runCncSwingBacktest({
  capitalInr = 30000,
  maxPositions = 3,
  enabledStrategies = CNC_STRATEGIES,
  costMultiplier = 1.0,
  symbolCandles = null,
} = {}) {
  const candlesMap = symbolCandles || loadLocalHistoryCandles('1d', 50, 2000);
  const syms = Object.keys(candlesMap);
  if (!syms.length) {
    return {
      ok: false,
      error: 'No local 1d Fyers history downloaded. Run scripts/fetch-history.mjs --years=5 --interval=1d --symbols=50.',
    };
  }

  const enabledSet = new Set(enabledStrategies?.length ? enabledStrategies : CNC_STRATEGIES);
  const seriesBySym = {};
  const dateIndexBySym = {};
  const allDatesSet = new Set();

  for (const sym of syms) {
    const bars = candlesMap[sym];
    if (!bars || bars.length < 220) continue;
    const s = precomputeSeries(bars);
    seriesBySym[sym] = s;
    const map = new Map();
    s.forEach((row, i) => {
      map.set(row.date, i);
      allDatesSet.add(row.date);
    });
    dateIndexBySym[sym] = map;
  }

  const dates = [...allDatesSet].sort();
  if (dates.length < 250) {
    return { ok: false, error: 'Insufficient daily history (need >= 250 trading days).' };
  }

  // First 200 days are warm-up for 200-DMA; split remaining active window 70% IS / 30% OOS
  const activeDates = dates.slice(200);
  const splitIdx = Math.floor(activeDates.length * 0.7);
  const splitDate = activeDates[splitIdx];

  const openPositions = new Map(); // sym -> pos
  let pendingEntries = []; // filled on NEXT trading day's OPEN (zero lookahead)
  const closedTrades = [];
  let cash = Number(capitalInr);

  for (let dIdx = 200; dIdx < dates.length; dIdx += 1) {
    const today = dates[dIdx];

    // 1. Fill pending entries at today's OPEN
    for (const pend of pendingEntries) {
      if (openPositions.size >= maxPositions || openPositions.has(pend.symbol)) continue;
      const idx = dateIndexBySym[pend.symbol]?.get(today);
      if (idx === undefined) continue;
      const openPx = seriesBySym[pend.symbol][idx].bar.open;
      if (!Number.isFinite(openPx) || openPx <= 0) continue;

      const slotsLeft = Math.max(1, maxPositions - openPositions.size);
      const alloc = Math.min(cash * 0.98, (cash / slotsLeft));
      const qty = Math.floor(alloc / openPx);
      if (qty <= 0) continue;

      const stopDist = Math.max(openPx - pend.stop, pend.atr * 1.2, openPx * 0.02);
      const stop = roundNum(openPx - stopDist, 2);
      const cost = qty * openPx;
      cash -= cost;
      openPositions.set(pend.symbol, {
        symbol: pend.symbol,
        strategy: pend.strategy,
        entry_date: today,
        entry_price: openPx,
        qty,
        stop,
        initial_risk_inr: stopDist * qty,
        highest_close: openPx,
        atr: pend.atr,
        target: pend.target,
        hold_days: 0,
      });
    }
    pendingEntries = [];

    // 2. Manage open positions on today's bar
    for (const [sym, pos] of [...openPositions.entries()]) {
      const idx = dateIndexBySym[sym]?.get(today);
      if (idx === undefined) continue;
      const row = seriesBySym[sym][idx];
      const b = row.bar;
      pos.hold_days += 1;

      let exitPx = null;
      let reason = null;

      if (b.low <= pos.stop) {
        exitPx = Math.min(b.open, pos.stop);
        reason = 'STOP_LOSS';
      } else if (pos.strategy === 'CNC_RSI2_PULLBACK') {
        if (row.sma5 && b.close > row.sma5) {
          exitPx = b.close;
          reason = 'SMA5_EXIT';
        } else if (pos.hold_days >= 10) {
          exitPx = b.close;
          reason = 'TIME_EXIT_10D';
        }
      } else if (pos.strategy === 'CNC_RS_BREAKOUT') {
        if (b.close > pos.highest_close) {
          pos.highest_close = b.close;
          const trail = roundNum(pos.highest_close - pos.atr * 2.5, 2);
          if (trail > pos.stop) pos.stop = trail;
        }
        if (pos.hold_days >= 45) {
          exitPx = b.close;
          reason = 'TIME_EXIT_45D';
        }
      } else if (pos.strategy === 'CNC_50DMA_BOUNCE') {
        if (b.high >= pos.target) {
          exitPx = Math.max(b.open, pos.target);
          reason = 'TARGET_2.5R';
        } else if (pos.hold_days >= 20) {
          exitPx = b.close;
          reason = 'TIME_EXIT_20D';
        }
      }

      if (exitPx !== null) {
        const gross = (exitPx - pos.entry_price) * pos.qty;
        const ch = computeZerodhaCncCharges(pos.entry_price, exitPx, pos.qty, costMultiplier);
        const net = gross - ch.total;
        const netR = net / Math.max(pos.initial_risk_inr, 1);
        cash += pos.qty * exitPx - ch.total;
        closedTrades.push({
          symbol: sym,
          strategy: pos.strategy,
          entry_date: pos.entry_date,
          exit_date: today,
          qty: pos.qty,
          entry_price: roundNum(pos.entry_price, 2),
          exit_price: roundNum(exitPx, 2),
          gross_pnl_inr: roundNum(gross, 2),
          charges_inr: ch.total,
          net_pnl_inr: roundNum(net, 2),
          net_r: roundNum(netR, 3),
          hold_days: pos.hold_days,
          reason,
        });
        openPositions.delete(sym);
      }
    }

    // 3. Scan for new signals at today's CLOSE (to fill next day's OPEN)
    if (openPositions.size < maxPositions) {
      const candidates = [];
      for (const sym of Object.keys(seriesBySym)) {
        if (openPositions.has(sym)) continue;
        const idx = dateIndexBySym[sym]?.get(today);
        if (idx === undefined) continue;
        const sig = detectDailySignal(sym, seriesBySym[sym], idx, enabledSet);
        if (sig) candidates.push(sig);
      }
      candidates.sort((a, b) => b.score - a.score);
      pendingEntries = candidates.slice(0, maxPositions - openPositions.size);
    }
  }

  const isTrades = closedTrades.filter((t) => t.entry_date < splitDate);
  const oosTrades = closedTrades.filter((t) => t.entry_date >= splitDate);
  const totalYears = activeDates.length / 252;
  const isYears = splitIdx / 252;
  const oosYears = (activeDates.length - splitIdx) / 252;

  const byStrategy = {};
  for (const st of CNC_STRATEGIES) {
    byStrategy[st] = {
      is: summarizeTrades(isTrades.filter((t) => t.strategy === st), capitalInr, isYears, 3),
      oos: summarizeTrades(oosTrades.filter((t) => t.strategy === st), capitalInr, oosYears, 3),
    };
  }

  return {
    ok: true,
    symbols_count: Object.keys(seriesBySym).length,
    sessions_tested: activeDates.length,
    date_range: `${activeDates[0]} → ${activeDates[activeDates.length - 1]}`,
    split_date: splitDate,
    capital_inr: capitalInr,
    max_positions: maxPositions,
    cost_multiplier: costMultiplier,
    overall: summarizeTrades(closedTrades, capitalInr, totalYears, 3),
    in_sample: summarizeTrades(isTrades, capitalInr, isYears, 3),
    out_of_sample: summarizeTrades(oosTrades, capitalInr, oosYears, 3),
    by_strategy: byStrategy,
    recent_trades: closedTrades.slice(-15).reverse(),
  };
}

export function scanCncSwingSignals({ capitalInr = 30000, maxPositions = 3 } = {}) {
  const candlesMap = loadLocalHistoryCandles('1d', 50, 450);
  const meta = loadNiftyMetadata();
  const enabledSet = new Set(CNC_STRATEGIES);
  const hits = [];
  let latestDate = null;

  for (const [sym, bars] of Object.entries(candlesMap)) {
    if (!bars || bars.length < 205) continue;
    const series = precomputeSeries(bars);
    const lastIdx = series.length - 1;
    latestDate = series[lastIdx].date;
    const sig = detectDailySignal(sym, series, lastIdx, enabledSet);
    if (sig) {
      const slot = capitalInr / Math.max(1, maxPositions);
      const qty = Math.max(1, Math.floor(slot / sig.entry_ref));
      const estCh = computeZerodhaCncCharges(sig.entry_ref, sig.target, qty, 1.0);
      hits.push({
        ...sig,
        industry: meta[sym]?.industry || '',
        suggested_qty: qty,
        position_value_inr: roundNum(qty * sig.entry_ref, 2),
        est_cnc_charges_inr: estCh.total,
        date: series[lastIdx].date,
      });
    }
  }

  hits.sort((a, b) => b.score - a.score);
  return {
    ok: true,
    date: latestDate,
    scanned: Object.keys(candlesMap).length,
    signals: hits,
  };
}

/**
 * Monthly-Rebalanced Cross-Sectional Momentum (Top-K NIFTY 50 by 6M Risk-Adjusted Momentum > 200-DMA)
 * Low-turnover (rebalances once every ~21 trading days) so Zerodha CNC STT (0.2%) + DP (₹15.34) stays minimal.
 */
export function runCncMonthlyMomentumBacktest({
  capitalInr = 30000,
  topK = 3,
  rebalanceDays = 21,
  lookbackDays = 252,
  minBreadthPct = 0,
  costMultiplier = 1.0,
  symbolCandles = null,
} = {}) {
  const candlesMap = symbolCandles || loadLocalHistoryCandles('1d', 50, 2000);
  const syms = Object.keys(candlesMap);
  if (!syms.length) {
    return { ok: false, error: 'No local 1d Fyers history available.' };
  }

  const seriesBySym = {};
  const dateIndexBySym = {};
  const allDatesSet = new Set();

  for (const sym of syms) {
    const bars = candlesMap[sym];
    if (!bars || bars.length < 220) continue;
    const s = precomputeSeries(bars);
    seriesBySym[sym] = s;
    const map = new Map();
    s.forEach((row, i) => {
      map.set(row.date, i);
      allDatesSet.add(row.date);
    });
    dateIndexBySym[sym] = map;
  }

  const dates = [...allDatesSet].sort();
  if (dates.length < 250) {
    return { ok: false, error: 'Insufficient daily history.' };
  }

  const activeDates = dates.slice(200);
  const splitIdx = Math.floor(activeDates.length * 0.7);
  const splitDate = activeDates[splitIdx];

  const holdings = new Map(); // sym -> { qty, entry_price, entry_date, hold_days }
  let cash = Number(capitalInr);
  const closedTrades = [];
  let totalCharges = 0;
  let peakEq = Number(capitalInr);
  let maxDdPct = 0;
  const isEqCurve = [];
  const oosEqCurve = [];

  for (let dIdx = 200; dIdx < dates.length; dIdx += 1) {
    const today = dates[dIdx];
    const step = dIdx - 200;

    // Mark-to-market portfolio equity
    let portVal = cash;
    for (const [sym, pos] of holdings.entries()) {
      pos.hold_days += 1;
      const idx = dateIndexBySym[sym]?.get(today);
      if (idx !== undefined) {
        portVal += pos.qty * seriesBySym[sym][idx].bar.close;
      } else {
        portVal += pos.qty * pos.entry_price;
      }
    }
    if (portVal > peakEq) peakEq = portVal;
    const dd = peakEq > 0 ? ((peakEq - portVal) / peakEq) * 100 : 0;
    if (dd > maxDdPct) maxDdPct = dd;
    if (today < splitDate) isEqCurve.push(portVal);
    else oosEqCurve.push(portVal);

    if (step % rebalanceDays !== 0) continue;

    // Rank eligible symbols: close > 200-DMA, lookback return > 0, ranked by return / 60D volatility
    const ranked = [];
    let breadthTotal = 0;
    let breadthAbove200 = 0;
    for (const [sym, series] of Object.entries(seriesBySym)) {
      const idx = dateIndexBySym[sym]?.get(today);
      if (idx === undefined || idx < lookbackDays || !series[idx].sma200) continue;
      const cur = series[idx];
      breadthTotal += 1;
      if (cur.bar.close > cur.sma200) breadthAbove200 += 1;
      const past = series[idx - lookbackDays];
      if (!past || past.bar.close <= 0) continue;
      if (cur.bar.close <= cur.sma200) continue;
      const retLb = (cur.bar.close - past.bar.close) / past.bar.close;
      if (retLb <= 0) continue;
      // 60-day volatility proxy
      let sumSq = 0;
      let cnt = 0;
      for (let k = Math.max(1, idx - 60); k <= idx; k += 1) {
        const r = (series[k].bar.close - series[k - 1].bar.close) / series[k - 1].bar.close;
        sumSq += r * r;
        cnt += 1;
      }
      const vol = Math.sqrt(sumSq / Math.max(1, cnt)) || 0.015;
      ranked.push({
        sym,
        price: cur.bar.close,
        ret_pct: roundNum(retLb * 100, 1),
        score: retLb / vol,
      });
    }
    const marketBreadthPct = breadthTotal > 0 ? (breadthAbove200 / breadthTotal) * 100 : 100;
    ranked.sort((a, b) => b.score - a.score);
    // Cash protection: if market breadth < minBreadthPct, hold cash instead of forcing entries
    const activeTargetList = marketBreadthPct >= minBreadthPct ? ranked.slice(0, topK) : [];
    const targetSyms = new Set(activeTargetList.map((r) => r.sym));

    // Sell holdings that fell out of Top-K (or dropped below 200-DMA)
    for (const [sym, pos] of [...holdings.entries()]) {
      if (targetSyms.has(sym)) continue;
      const idx = dateIndexBySym[sym]?.get(today);
      const exitPx = idx !== undefined ? seriesBySym[sym][idx].bar.close : pos.entry_price;
      const gross = (exitPx - pos.entry_price) * pos.qty;
      const ch = computeZerodhaCncCharges(pos.entry_price, exitPx, pos.qty, costMultiplier);
      const net = gross - ch.total;
      const riskBase = Math.max(pos.entry_price * pos.qty * 0.08, 1);
      cash += pos.qty * exitPx - ch.total;
      totalCharges += ch.total;
      closedTrades.push({
        symbol: sym,
        strategy: 'CNC_MONTHLY_MOMENTUM',
        entry_date: pos.entry_date,
        exit_date: today,
        qty: pos.qty,
        entry_price: roundNum(pos.entry_price, 2),
        exit_price: roundNum(exitPx, 2),
        gross_pnl_inr: roundNum(gross, 2),
        charges_inr: ch.total,
        net_pnl_inr: roundNum(net, 2),
        net_r: roundNum(net / riskBase, 3),
        hold_days: pos.hold_days,
        reason: 'REBALANCE_OUT',
      });
      holdings.delete(sym);
    }

    // Buy new Top-K entrants with available cash
    const toBuy = activeTargetList.filter((r) => !holdings.has(r.sym));
    for (let i = 0; i < toBuy.length; i += 1) {
      const item = toBuy[i];
      const slotsLeft = Math.max(1, toBuy.length - i);
      const alloc = (cash * 0.98) / slotsLeft;
      const qty = Math.floor(alloc / item.price);
      if (qty <= 0) continue;
      cash -= qty * item.price;
      holdings.set(item.sym, {
        qty,
        entry_price: item.price,
        entry_date: today,
        hold_days: 0,
      });
    }
  }

  // Close remaining positions at final date for accurate total accounting
  const finalDate = dates[dates.length - 1];
  for (const [sym, pos] of [...holdings.entries()]) {
    const idx = dateIndexBySym[sym]?.get(finalDate);
    const exitPx = idx !== undefined ? seriesBySym[sym][idx].bar.close : pos.entry_price;
    const gross = (exitPx - pos.entry_price) * pos.qty;
    const ch = computeZerodhaCncCharges(pos.entry_price, exitPx, pos.qty, costMultiplier);
    const net = gross - ch.total;
    const riskBase = Math.max(pos.entry_price * pos.qty * 0.08, 1);
    cash += pos.qty * exitPx - ch.total;
    totalCharges += ch.total;
    closedTrades.push({
      symbol: sym,
      strategy: 'CNC_MONTHLY_MOMENTUM',
      entry_date: pos.entry_date,
      exit_date: finalDate,
      qty: pos.qty,
      entry_price: roundNum(pos.entry_price, 2),
      exit_price: roundNum(exitPx, 2),
      gross_pnl_inr: roundNum(gross, 2),
      charges_inr: ch.total,
      net_pnl_inr: roundNum(net, 2),
      net_r: roundNum(net / riskBase, 3),
      hold_days: pos.hold_days,
      reason: 'MARK_TO_MARKET_END',
    });
  }

  const isTrades = closedTrades.filter((t) => t.entry_date < splitDate);
  const oosTrades = closedTrades.filter((t) => t.entry_date >= splitDate);
  const totalYears = activeDates.length / 252;
  const isYears = splitIdx / 252;
  const oosYears = (activeDates.length - splitIdx) / 252;

  // Compute current top-K portfolio for today
  const latestRanked = [];
  for (const [sym, series] of Object.entries(seriesBySym)) {
    const idx = series.length - 1;
    if (idx < lookbackDays || !series[idx].sma200) continue;
    const cur = series[idx];
    const past = series[idx - lookbackDays];
    if (!past || past.bar.close <= 0 || cur.bar.close <= cur.sma200) continue;
    const retLb = (cur.bar.close - past.bar.close) / past.bar.close;
    if (retLb <= 0) continue;
    let sumSq = 0;
    let cnt = 0;
    for (let k = Math.max(1, idx - 60); k <= idx; k += 1) {
      const r = (series[k].bar.close - series[k - 1].bar.close) / series[k - 1].bar.close;
      sumSq += r * r;
      cnt += 1;
    }
    const vol = Math.sqrt(sumSq / Math.max(1, cnt)) || 0.015;
    latestRanked.push({
      symbol: sym,
      ltp: roundNum(cur.bar.close, 2),
      sma200: roundNum(cur.sma200, 2),
      ret_6m_pct: roundNum(retLb * 100, 1),
      score: roundNum(retLb / vol, 2),
      suggested_qty: Math.max(1, Math.floor((capitalInr / topK) / cur.bar.close)),
    });
  }
  latestRanked.sort((a, b) => b.score - a.score);

  return {
    ok: true,
    strategy: 'CNC_MONTHLY_MOMENTUM',
    symbols_count: Object.keys(seriesBySym).length,
    sessions_tested: activeDates.length,
    date_range: `${activeDates[0]} → ${activeDates[activeDates.length - 1]}`,
    split_date: splitDate,
    capital_inr: capitalInr,
    ending_equity_inr: roundNum(cash, 2),
    total_charges_inr: roundNum(totalCharges, 2),
    max_drawdown_pct: roundNum(maxDdPct, 2),
    cost_multiplier: costMultiplier,
    overall: summarizeTrades(closedTrades, capitalInr, totalYears, 3),
    in_sample: summarizeTrades(isTrades, capitalInr, isYears, 3),
    out_of_sample: summarizeTrades(oosTrades, capitalInr, oosYears, 3),
    current_top_picks: latestRanked.slice(0, topK),
    recent_trades: closedTrades.slice(-10).reverse(),
  };
}
