/**
 * Adaptive Multi-Strategy Intraday Engine & Walk-Forward Backtester (Long & Short).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadNiftyMetadata } from './configStore.mjs';
import { computeAtrAndChoppiness, computeRsi, detectSmcStructures } from './quantValidator.mjs';
import {
  computeZerodhaMisCharges,
  mergeRiskProfile,
  nseTickSize,
  roundNum,
  roundToNseTick,
  sizeAndValidateSignal,
} from './riskController.mjs';
import { recordTrial } from './trialRegistry.mjs';

const ROOT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const ALL_STRATEGIES = [
  'ORB_REGIME',
  'VWAP_SMC_PULLBACK',
  'VWAP_BAND_REVERSION',
  'SQUEEZE_CLIMAX',
  'RS_LEADER_EOD',
];

function parseCsvRow(line) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"' && quoted && line[i + 1] === '"') {
      cell += '"';
      i += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === ',' && !quoted) {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += char;
    }
  }
  cells.push(cell.trim());
  return cells;
}

function loadTradeToTradeSymbols() {
  const traderDir = path.resolve(process.env.TRADER_DATA_DIR || path.join(ROOT_DIR, 'trader-in'));
  const contents = fs.readFileSync(path.join(traderDir, 'sec_list.csv'), 'utf8');
  const rows = contents.split(/\r?\n/).filter((line) => line.trim());
  if (!rows.length) return new Set();
  const headers = parseCsvRow(rows[0].replace(/^\uFEFF/, '')).map((header) =>
    header.replace(/^"|"$/g, '').trim().toUpperCase()
  );
  const symbolIndex = headers.indexOf('SYMBOL');
  const seriesIndex = headers.indexOf('SERIES');
  if (symbolIndex < 0 || seriesIndex < 0) {
    throw new Error('trader-in/sec_list.csv must contain SYMBOL and SERIES columns.');
  }

  const excluded = new Set();
  for (const line of rows.slice(1)) {
    const cells = parseCsvRow(line);
    const symbol = cells[symbolIndex]?.toUpperCase();
    const series = cells[seriesIndex]?.toUpperCase();
    if (symbol && (series === 'BE' || series === 'BZ')) excluded.add(symbol);
  }
  return excluded;
}

function calculateAcceptance(netRValues, minimumTrades) {
  const values = netRValues.filter(Number.isFinite);
  const trades = values.length;
  const mean = trades ? values.reduce((sum, value) => sum + value, 0) / trades : 0;
  const expectancyNetR = roundNum(mean, 3);
  const variance = trades > 1
    ? values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (trades - 1)
    : 0;
  const standardDeviation = Math.sqrt(variance);
  const sharpe = standardDeviation > 0
    ? roundNum(mean / standardDeviation, 3)
    : 0;

  return {
    trades,
    expectancy_net_r: expectancyNetR,
    trade_sharpe: sharpe,
    acceptance_passed:
      trades >= minimumTrades && standardDeviation > 0 && mean > 0.05 && mean / standardDeviation > 0.5,
  };
}

export function calculateStrategyAcceptance(netRValues) {
  return calculateAcceptance(netRValues, 30);
}

export function calculateAggregateAcceptance(netRValues) {
  return calculateAcceptance(netRValues, 200);
}

function sessionVwapWithBands(todayBars) {
  let cumPv = 0.0;
  let cumV = 0.0;
  let cumPv2 = 0.0;
  for (const c of todayBars) {
    const tp = (c.high + c.low + c.close) / 3.0;
    const vol = Math.max(Number(c.volume || 0), 1.0);
    cumPv += tp * vol;
    cumV += vol;
    cumPv2 += tp * tp * vol;
  }
  if (cumV <= 0) return [todayBars[todayBars.length - 1].close, 0.0];
  const vwap = cumPv / cumV;
  const variance = Math.max(0.0, cumPv2 / cumV - vwap * vwap);
  return [vwap, Math.sqrt(variance)];
}

function barRvol(candles, lookback = 20) {
  if (candles.length < 4) return 1.0;
  const nonOpenVols = candles
    .slice(0, -1)
    .filter((c) => c.ist.slice(11, 16) !== '09:15' && Number(c.volume || 0) > 0)
    .map((c) => Number(c.volume || 0));
  const base = nonOpenVols.slice(-lookback);
  const curV = Number(candles[candles.length - 1].volume || 0);
  const avgBase = base.length
    ? base.reduce((a, b) => a + b, 0) / base.length
    : Math.max(curV, 1.0);
  return roundNum(curV / Math.max(avgBase, 1.0), 2);
}

export function classifyMarketRegime(symbolSeriesMap) {
  let total = 0;
  let aboveVwap = 0;
  let aboveOrh = 0;
  let belowOrl = 0;
  const chops = [];

  for (const candles of Object.values(symbolSeriesMap)) {
    if (!candles || candles.length < 8) continue;
    const day = candles[candles.length - 1].ist.slice(0, 10);
    const tBars = candles.filter((c) => c.ist.slice(0, 10) === day);
    if (tBars.length < 3) continue;
    total += 1;
    const [vwap] = sessionVwapWithBands(tBars);
    const lastC = tBars[tBars.length - 1].close;
    if (lastC >= vwap) aboveVwap += 1;

    let orBars = tBars.filter((c) => {
      const hm = c.ist.slice(11, 16);
      return hm >= '09:15' && hm < '09:30';
    });
    if (!orBars.length) orBars = tBars.slice(0, 3);
    const orh = Math.max(...orBars.map((c) => c.high));
    const orl = Math.min(...orBars.map((c) => c.low));
    if (lastC > orh) aboveOrh += 1;
    else if (lastC < orl) belowOrl += 1;

    const [, chop] = computeAtrAndChoppiness(candles.slice(-20), 14);
    if (chop !== null) chops.push(chop);
  }

  if (total === 0) {
    return {
      regime: 'RANGE_ROTATION',
      breadth_above_vwap_pct: 50.0,
      avg_choppiness: 50.0,
      favored_sides: ['LONG', 'SHORT'],
      active_strategies: ALL_STRATEGIES,
      summary: 'Neutral market baseline — selective multi-strategy routing.',
    };
  }

  const breadthPct = roundNum((aboveVwap / total) * 100.0, 1);
  const avgChop = chops.length ? roundNum(chops.reduce((a, b) => a + b, 0) / chops.length, 1) : 48.0;

  if (avgChop > 61.5) {
    return {
      regime: 'EXTREME_CHOP_DEFENSIVE',
      breadth_above_vwap_pct: breadthPct,
      avg_choppiness: avgChop,
      favored_sides: ['LONG', 'SHORT'],
      active_strategies: ['VWAP_BAND_REVERSION', 'SQUEEZE_CLIMAX'],
      summary: `High Market Choppiness (${avgChop}) — breakout chasing disabled; high-conviction mean-reversion & climax squeezes only.`,
    };
  }
  if (breadthPct >= 58.0 && aboveOrh >= belowOrl) {
    return {
      regime: 'BULL_TREND',
      breadth_above_vwap_pct: breadthPct,
      avg_choppiness: avgChop,
      favored_sides: ['LONG', 'SHORT'],
      active_strategies: ['ORB_REGIME', 'VWAP_SMC_PULLBACK', 'SQUEEZE_CLIMAX', 'RS_LEADER_EOD'],
      summary: `Bullish Institutional Breadth (${breadthPct}% > VWAP, CHOP ${avgChop}) — favoring Long Breakouts & VWAP/SMC Pullbacks.`,
    };
  }
  if (breadthPct <= 42.0 && belowOrl >= aboveOrh) {
    return {
      regime: 'BEAR_TREND',
      breadth_above_vwap_pct: breadthPct,
      avg_choppiness: avgChop,
      favored_sides: ['SHORT', 'LONG'],
      active_strategies: ['ORB_REGIME', 'VWAP_SMC_PULLBACK', 'SQUEEZE_CLIMAX', 'RS_LEADER_EOD'],
      summary: `Bearish Institutional Pressure (${(100 - breadthPct).toFixed(1)}% < VWAP, CHOP ${avgChop}) — favoring Intraday Short Breakdowns & VWAP Rejections.`,
    };
  }
  return {
    regime: 'RANGE_ROTATION',
    breadth_above_vwap_pct: breadthPct,
    avg_choppiness: avgChop,
    favored_sides: ['LONG', 'SHORT'],
    active_strategies: ['VWAP_SMC_PULLBACK', 'VWAP_BAND_REVERSION', 'SQUEEZE_CLIMAX', 'ORB_REGIME'],
    summary: `Balanced Rotational Tape (${breadthPct}% > VWAP, CHOP ${avgChop}) — trading both Long & Short relative-strength leaders and VWAP fades.`,
  };
}

export function detectSignalsForSymbol(
  symbol,
  candles,
  regimeInfo = null,
  enabledStrategies = null
) {
  if (!candles || candles.length < 15) return [];

  const latestBar = candles[candles.length - 1];
  const prevBar = candles[candles.length - 2];
  const dayStr = latestBar.ist.slice(0, 10);
  const hhmm = latestBar.ist.slice(11, 16);

  if (hhmm < '09:30' || hhmm > '13:30') return [];

  const todayBars = candles.filter((c) => c.ist.slice(0, 10) === dayStr);
  if (todayBars.length < 4) return [];

  let allowed = new Set(enabledStrategies || ALL_STRATEGIES);
  if (regimeInfo?.active_strategies) {
    const activeSet = new Set(regimeInfo.active_strategies);
    allowed = new Set([...allowed].filter((s) => activeSet.has(s)));
  }
  const regime = regimeInfo?.regime || 'RANGE_ROTATION';

  let orBars = todayBars.filter((c) => {
    const hm = c.ist.slice(11, 16);
    return hm >= '09:15' && hm < '09:30';
  });
  if (!orBars.length) orBars = todayBars.slice(0, 3);
  const orHigh = Math.max(...orBars.map((c) => c.high));
  const orLow = Math.min(...orBars.map((c) => c.low));
  const orMid = (orHigh + orLow) / 2.0;

  const [vwap, vwapStd] = sessionVwapWithBands(todayBars);
  const closes = candles.slice(-35).map((c) => c.close);
  const rsi = computeRsi(closes, 14) ?? 50.0;
  const [rawAtr, rawChop] = computeAtrAndChoppiness(candles.slice(-25), 14);
  const price = latestBar.close;
  const atr = rawAtr && rawAtr > 0 ? rawAtr : Math.max(price * 0.004, nseTickSize(price) * 5);
  const chop = rawChop ?? 48.0;
  const rvol = barRvol(candles, 18);
  detectSmcStructures(candles.slice(-40));

  const signals = [];
  const isMiddayLull = hhmm >= '11:30' && hhmm <= '13:30';

  // STRATEGY 1: ORB_REGIME (blocked during midday lull unless low chop & strong institutional RVOL)
  if (
    allowed.has('ORB_REGIME') &&
    chop <= (isMiddayLull ? 46.0 : 52.0) &&
    hhmm >= '09:30' &&
    hhmm <= '11:45' &&
    (!isMiddayLull || rvol >= 1.5)
  ) {
    const orSpan = Math.max(orHigh - orLow, atr * 0.8);
    const pctOverOrh = ((price - orHigh) / orHigh) * 100.0;
    const freshLongCross = prevBar.close <= orHigh * 1.0005 && latestBar.close > latestBar.open;
    if (
      freshLongCross &&
      pctOverOrh >= 0.04 &&
      pctOverOrh <= 0.90 &&
      price > vwap &&
      rvol >= 1.15 &&
      rvol <= 3.2 &&
      rsi >= 54 &&
      rsi <= 74
    ) {
      const stopDist = Math.max(price - orMid, atr * 1.4, price * 0.0072);
      if (stopDist <= price * 0.016) {
        const score = 75 + Math.min(14, Math.trunc((rvol - 1.0) * 10)) + (regime === 'BULL_TREND' ? 7 : 0);
        if (regime !== 'BEAR_TREND' || (score >= 86 && rvol >= 1.6)) {
          signals.push({
            symbol,
            strategy: 'ORB_REGIME',
            side: 'LONG',
            entry: price,
            stop: price - stopDist,
            target: price + stopDist * 2.2,
            score: Math.min(97, score),
            time_ist: latestBar.ist,
            hhmm,
            rationale: `Fresh 15m ORB Long cross above ₹${orHigh.toFixed(2)} (+${pctOverOrh.toFixed(2)}%), RVOL ${rvol.toFixed(2)}x, > VWAP ₹${vwap.toFixed(2)}.`,
          });
        }
      }
    }

    const pctUnderOrl = ((orLow - price) / orLow) * 100.0;
    const freshShortCross = prevBar.close >= orLow * 0.9995 && latestBar.close < latestBar.open;
    if (
      freshShortCross &&
      pctUnderOrl >= 0.04 &&
      pctUnderOrl <= 0.90 &&
      price < vwap &&
      rvol >= 1.15 &&
      rvol <= 3.2 &&
      rsi >= 26 &&
      rsi <= 46 &&
      orSpan >= price * 0.004
    ) {
      const stopDist = Math.max(orMid - price, atr * 1.4, price * 0.0072);
      if (stopDist <= price * 0.016) {
        const score = 75 + Math.min(14, Math.trunc((rvol - 1.0) * 10)) + (regime === 'BEAR_TREND' ? 7 : 0);
        if (regime !== 'BULL_TREND' || (score >= 86 && rvol >= 1.6)) {
          signals.push({
            symbol,
            strategy: 'ORB_REGIME',
            side: 'SHORT',
            entry: price,
            stop: price + stopDist,
            target: price - stopDist * 2.2,
            score: Math.min(97, score),
            time_ist: latestBar.ist,
            hhmm,
            rationale: `Fresh 15m ORB Short breakdown below ₹${orLow.toFixed(2)} (-${pctUnderOrl.toFixed(2)}%), RVOL ${rvol.toFixed(2)}x, < VWAP ₹${vwap.toFixed(2)}.`,
          });
        }
      }
    }
  }

  // STRATEGY 2: VWAP_SMC_PULLBACK (stricter chop & RVOL during midday lull)
  if (
    allowed.has('VWAP_SMC_PULLBACK') &&
    chop <= (isMiddayLull ? 44.0 : 48.0) &&
    todayBars.length >= 8 &&
    hhmm <= '12:45' &&
    (!isMiddayLull || rvol >= 1.4)
  ) {
    const [earlyVwap] = sessionVwapWithBands(todayBars.slice(0, Math.max(3, todayBars.length - 5)));
    const vwapSlopePct = earlyVwap ? ((vwap - earlyVwap) / earlyVwap) * 100.0 : 0.0;
    const dayHigh = Math.max(...todayBars.slice(0, -1).map((c) => c.high));
    const dayLow = Math.min(...todayBars.slice(0, -1).map((c) => c.low));

    const pulledLong =
      Math.min(prevBar.low, latestBar.low) <= vwap * 1.0025 && prevBar.close <= prevBar.open;
    const reclaimedLong =
      price > vwap * 1.0005 &&
      latestBar.close > latestBar.open &&
      price > prevBar.high &&
      rvol >= 1.1;
    if (vwapSlopePct >= 0.07 && dayHigh > orHigh * 1.003 && pulledLong && reclaimedLong && rsi >= 48 && rsi <= 67) {
      const swingLo = Math.min(...todayBars.slice(-4).map((c) => c.low));
      const stopDist = Math.max(price - swingLo + nseTickSize(price) * 2, atr * 1.35, price * 0.007);
      if (stopDist <= price * 0.016) {
        const score = 76 + (regime === 'BULL_TREND' ? 6 : 0);
        signals.push({
          symbol,
          strategy: 'VWAP_SMC_PULLBACK',
          side: 'LONG',
          entry: price,
          stop: price - stopDist,
          target: price + stopDist * 2.0,
          score: Math.min(96, score),
          time_ist: latestBar.ist,
          hhmm,
          rationale: `Trending VWAP+${vwapSlopePct.toFixed(2)}% Pullback reclaim at ₹${vwap.toFixed(2)} (RVOL ${rvol.toFixed(2)}x).`,
        });
      }
    }

    const pulledShort =
      Math.max(prevBar.high, latestBar.high) >= vwap * 0.9975 && prevBar.close >= prevBar.open;
    const rejectedShort =
      price < vwap * 0.9995 &&
      latestBar.close < latestBar.open &&
      price < prevBar.low &&
      rvol >= 1.1;
    if (vwapSlopePct <= -0.07 && dayLow < orLow * 0.997 && pulledShort && rejectedShort && rsi >= 33 && rsi <= 52) {
      const swingHi = Math.max(...todayBars.slice(-4).map((c) => c.high));
      const stopDist = Math.max(swingHi - price + nseTickSize(price) * 2, atr * 1.35, price * 0.007);
      if (stopDist <= price * 0.016) {
        const score = 76 + (regime === 'BEAR_TREND' ? 6 : 0);
        signals.push({
          symbol,
          strategy: 'VWAP_SMC_PULLBACK',
          side: 'SHORT',
          entry: price,
          stop: price + stopDist,
          target: price - stopDist * 2.0,
          score: Math.min(96, score),
          time_ist: latestBar.ist,
          hhmm,
          rationale: `Downtrending VWAP${vwapSlopePct.toFixed(2)}% Rejection at ₹${vwap.toFixed(2)} (RVOL ${rvol.toFixed(2)}x).`,
        });
      }
    }
  }

  // STRATEGY 3: VWAP_BAND_REVERSION
  if (allowed.has('VWAP_BAND_REVERSION') && vwapStd >= price * 0.0035 && todayBars.length >= 10 && hhmm <= '13:15') {
    const lowerBand = vwap - 2.0 * vwapStd;
    const upperBand = vwap + 2.0 * vwapStd;

    if (
      prevBar.low <= lowerBand &&
      price > lowerBand &&
      latestBar.close > latestBar.open &&
      price > prevBar.high &&
      rsi <= 34
    ) {
      const stopDist = Math.max(price - Math.min(latestBar.low, prevBar.low) + atr * 0.5, price * 0.0068);
      if (vwap - price >= stopDist * 1.75) {
        signals.push({
          symbol,
          strategy: 'VWAP_BAND_REVERSION',
          side: 'LONG',
          entry: price,
          stop: price - stopDist,
          target: vwap,
          score: 73 + (['RANGE_ROTATION', 'EXTREME_CHOP_DEFENSIVE'].includes(regime) ? 6 : 0),
          time_ist: latestBar.ist,
          hhmm,
          rationale: `Oversold -2.0σ VWAP Band exhaustion bounce (RSI ${rsi.toFixed(1)}) reverting to VWAP ₹${vwap.toFixed(2)}.`,
        });
      }
    }

    if (
      prevBar.high >= upperBand &&
      price < upperBand &&
      latestBar.close < latestBar.open &&
      price < prevBar.low &&
      rsi >= 66
    ) {
      const stopDist = Math.max(Math.max(latestBar.high, prevBar.high) - price + atr * 0.5, price * 0.0068);
      if (price - vwap >= stopDist * 1.75) {
        signals.push({
          symbol,
          strategy: 'VWAP_BAND_REVERSION',
          side: 'SHORT',
          entry: price,
          stop: price + stopDist,
          target: vwap,
          score: 73 + (['RANGE_ROTATION', 'EXTREME_CHOP_DEFENSIVE'].includes(regime) ? 6 : 0),
          time_ist: latestBar.ist,
          hhmm,
          rationale: `Overbought +2.0σ VWAP Band exhaustion fade (RSI ${rsi.toFixed(1)}) reverting to VWAP ₹${vwap.toFixed(2)}.`,
        });
      }
    }
  }

  // STRATEGY 4: SQUEEZE_CLIMAX
  if (
    allowed.has('SQUEEZE_CLIMAX') &&
    todayBars.length >= 8 &&
    rvol >= 1.35 &&
    rvol <= 2.6 &&
    chop <= 46.0 &&
    hhmm >= '09:50' &&
    hhmm <= '11:45'
  ) {
    const box = todayBars.slice(-7, -1);
    const boxHi = Math.max(...box.map((c) => c.high));
    const boxLo = Math.min(...box.map((c) => c.low));
    const boxSpanPct = ((boxHi - boxLo) / price) * 100.0;
    const barSpanPct = ((latestBar.high - latestBar.low) / price) * 100.0;
    if (boxSpanPct >= 0.2 && boxSpanPct <= 0.55 && barSpanPct <= 0.65) {
      if (
        prevBar.close <= boxHi &&
        price > boxHi &&
        price > orHigh &&
        price > vwap &&
        latestBar.close > latestBar.open
      ) {
        const stopDist = Math.max(price - boxLo, atr * 1.35, price * 0.007);
        signals.push({
          symbol,
          strategy: 'SQUEEZE_CLIMAX',
          side: 'LONG',
          entry: price,
          stop: price - stopDist,
          target: price + stopDist * 2.0,
          score: Math.min(94, 74 + Math.trunc((rvol - 1.3) * 8)),
          time_ist: latestBar.ist,
          hhmm,
          rationale: `Tight 6-bar Coil (${boxSpanPct.toFixed(2)}%) Long expansion > ORH (RVOL ${rvol.toFixed(2)}x).`,
        });
      } else if (
        prevBar.close >= boxLo &&
        price < boxLo &&
        price < orLow &&
        price < vwap &&
        latestBar.close < latestBar.open
      ) {
        const stopDist = Math.max(boxHi - price, atr * 1.35, price * 0.007);
        signals.push({
          symbol,
          strategy: 'SQUEEZE_CLIMAX',
          side: 'SHORT',
          entry: price,
          stop: price + stopDist,
          target: price - stopDist * 2.0,
          score: Math.min(94, 74 + Math.trunc((rvol - 1.3) * 8)),
          time_ist: latestBar.ist,
          hhmm,
          rationale: `Tight 6-bar Coil (${boxSpanPct.toFixed(2)}%) Short expansion < ORL (RVOL ${rvol.toFixed(2)}x).`,
        });
      }
    }
  }

  // STRATEGY 5: RS_LEADER_EOD (Cross-Sectional Morning Relative-Strength Leader held to EOD)
  if (
    allowed.has('RS_LEADER_EOD') &&
    (hhmm === '09:40' || hhmm === '09:45') &&
    todayBars.length >= 5
  ) {
    const sessionOpen = todayBars[0].open;
    const intraPct = sessionOpen > 0 ? ((price - sessionOpen) / sessionOpen) * 100.0 : 0.0;
    const breadth = Number(regimeInfo?.breadth_above_vwap_pct ?? 50.0);

    if (
      regime === 'BULL_TREND' &&
      breadth >= 65.0 &&
      intraPct >= 1.0 &&
      intraPct <= 2.8 &&
      price > orHigh &&
      price > vwap &&
      rvol >= 1.2
    ) {
      const stopDist = roundNum(price * 0.012, 2);
      const score = Math.min(98, 82 + Math.trunc(intraPct * 4) + Math.min(6, Math.trunc((breadth - 65) / 5)));
      signals.push({
        symbol,
        strategy: 'RS_LEADER_EOD',
        side: 'LONG',
        entry: price,
        stop: price - stopDist,
        target: price + stopDist * 4.0,
        score,
        time_ist: latestBar.ist,
        hhmm,
        rationale: `Morning RS Leader (+${intraPct.toFixed(2)}% > ORH & VWAP) with ${breadth.toFixed(0)}% market breadth — EOD trend hold.`,
      });
    } else if (
      regime === 'BEAR_TREND' &&
      breadth <= 35.0 &&
      intraPct <= -1.0 &&
      intraPct >= -2.8 &&
      price < orLow &&
      price < vwap &&
      rvol >= 1.2
    ) {
      const stopDist = roundNum(price * 0.012, 2);
      const score = Math.min(98, 82 + Math.trunc(Math.abs(intraPct) * 4) + Math.min(6, Math.trunc((35 - breadth) / 5)));
      signals.push({
        symbol,
        strategy: 'RS_LEADER_EOD',
        side: 'SHORT',
        entry: price,
        stop: price + stopDist,
        target: price - stopDist * 4.0,
        score,
        time_ist: latestBar.ist,
        hhmm,
        rationale: `Morning RS Laggard (${intraPct.toFixed(2)}% < ORL & VWAP) with ${(100 - breadth).toFixed(0)}% bear breadth — EOD trend hold.`,
      });
    }
  }

  signals.sort((a, b) => b.score - a.score);
  return signals;
}

export function runWalkforwardBacktest({
  symbolCandles,
  riskProfile = null,
  enabledStrategies = null,
  compact = false,
  costMultiplier = 1,
  entryBarSelector = null,
  holdoutSessions = 0,
  allowResearchCapital = false,
}) {
  const prof = mergeRiskProfile(riskProfile, { allowResearchCapital });
  const metaMap = loadNiftyMetadata();
  const tradeToTradeExcluded = loadTradeToTradeSymbols();
  const normalizedCostMultiplier = Number(costMultiplier);
  if (!Number.isFinite(normalizedCostMultiplier) || normalizedCostMultiplier < 0) {
    throw new RangeError('costMultiplier must be a non-negative finite number.');
  }
  if (entryBarSelector !== null && typeof entryBarSelector !== 'function') {
    throw new TypeError('entryBarSelector must be a function when provided.');
  }
  const trialCount = recordTrial({
    riskProfile: prof,
    enabledStrategies: [...(enabledStrategies || ALL_STRATEGIES)].sort(),
    costMultiplier: normalizedCostMultiplier,
  });
  let equity = Number(prof.capital_inr);
  const startEquity = equity;
  let peakEquity = equity;
  let maxDdInr = 0.0;

  const daysSet = new Set();
  for (const candles of Object.values(symbolCandles)) {
    for (const c of candles) {
      const hm = c.ist.slice(11, 16);
      if (hm >= '09:15' && hm <= '15:25') {
        daysSet.add(c.ist.slice(0, 10));
      }
    }
  }
  const sortedDays = Array.from(daysSet).sort();
  const normalizedHoldout =
    Number.isFinite(Number(holdoutSessions)) &&
    Number(holdoutSessions) > 0 &&
    sortedDays.length > Number(holdoutSessions) + 10
      ? Math.floor(Number(holdoutSessions))
      : 0;
  const devDaysList = normalizedHoldout
    ? sortedDays.slice(0, sortedDays.length - normalizedHoldout)
    : sortedDays;
  const holdoutDaysList = normalizedHoldout
    ? sortedDays.slice(sortedDays.length - normalizedHoldout)
    : [];
  const holdoutDays = new Set(holdoutDaysList);
  const splitIndex = Math.floor(devDaysList.length * 0.7);
  const splitOccurred = splitIndex > 0 && splitIndex < devDaysList.length;
  const splitDate = splitOccurred ? devDaysList[splitIndex] : null;
  const outOfSampleDays = new Set(splitOccurred ? devDaysList.slice(splitIndex) : []);

  const closedTrades = [];
  const equityCurve = [];
  const stratStats = {};
  for (const st of ALL_STRATEGIES) {
    stratStats[st] = {
      trades: 0,
      wins: 0,
      gross_pnl: 0.0,
      charges: 0.0,
      net_pnl: 0.0,
      net_r_values: [],
    };
  }

  for (const day of sortedDays) {
    const dayBarsBySym = {};
    const historyPrefixBySym = {};
    const allHhmms = new Set();

    for (const [sym, allC] of Object.entries(symbolCandles)) {
      const dC = allC.filter((c) => c.ist.slice(0, 10) === day);
      if (dC.length >= 6) {
        dayBarsBySym[sym] = dC;
        historyPrefixBySym[sym] = allC.filter((c) => c.ist.slice(0, 10) < day).slice(-40);
        for (const c of dC) allHhmms.add(c.ist.slice(11, 16));
      }
    }
    if (!Object.keys(dayBarsBySym).length) continue;

    const dayState = {
      realized_pnl_inr: 0.0,
      unrealized_pnl_inr: 0.0,
      trades_taken: 0,
      consecutive_losses: 0,
      kill_switch_triggered: false,
      open_positions: {},
      trade_to_trade_excluded: [...tradeToTradeExcluded],
    };

    const scheduledSignalsByTime = new Map();
    for (const hhmm of Array.from(allHhmms).sort()) {
      const scheduledCandidates = scheduledSignalsByTime.get(hhmm) || [];
      scheduledSignalsByTime.delete(hhmm);
      const pitMap = {};
      for (const [sym, dC] of Object.entries(dayBarsBySym)) {
        const upto = dC.filter((c) => c.ist.slice(11, 16) <= hhmm);
        if (upto.length) {
          pitMap[sym] = [...historyPrefixBySym[sym], ...upto];
        }
      }

      // 1. Manage open positions
      for (const sym of Object.keys(dayState.open_positions)) {
        const pos = dayState.open_positions[sym];
        if (!pitMap[sym]) continue;
        const bar = pitMap[sym][pitMap[sym].length - 1];
        if (bar.ist.slice(11, 16) !== hhmm) continue;

        const isLong = pos.side === 'LONG';
        const tick = pos.tick;
        let exitPrice = null;
        let exitReason = '';

        if (isLong) {
          if (bar.low <= pos.current_stop) {
            exitPrice = roundToNseTick(pos.current_stop - tick, 'down');
            exitReason = pos.be_locked ? 'TRAILED_STOP' : 'STOP_LOSS';
          } else if (bar.high >= pos.target) {
            exitPrice = pos.target;
            exitReason = 'TARGET_HIT';
          } else if (hhmm >= pos.flat_by) {
            exitPrice = roundToNseTick(bar.close - tick, 'down');
            exitReason = `EOD_FLAT_${pos.flat_by}`;
          } else {
            if (!pos.be_locked && bar.high >= pos.one_r_trigger) {
              pos.current_stop = Math.max(pos.current_stop, pos.breakeven_plus_stop);
              pos.be_locked = true;
            }
            if (bar.high >= pos.trail_r_trigger) {
              const trailLvl = roundToNseTick(bar.high - pos.gross_risk_ps * 0.85, 'down');
              pos.current_stop = Math.max(pos.current_stop, trailLvl);
            }
          }
        } else if (bar.high >= pos.current_stop) {
          exitPrice = roundToNseTick(pos.current_stop + tick, 'up');
          exitReason = pos.be_locked ? 'TRAILED_STOP' : 'STOP_LOSS';
        } else if (bar.low <= pos.target) {
          exitPrice = pos.target;
          exitReason = 'TARGET_HIT';
        } else if (hhmm >= pos.flat_by) {
          exitPrice = roundToNseTick(bar.close + tick, 'up');
          exitReason = `EOD_FLAT_${pos.flat_by}`;
        } else {
          if (!pos.be_locked && bar.low <= pos.one_r_trigger) {
            pos.current_stop = Math.min(pos.current_stop, pos.breakeven_plus_stop);
            pos.be_locked = true;
          }
          if (bar.low <= pos.trail_r_trigger) {
            const trailLvl = roundToNseTick(bar.low + pos.gross_risk_ps * 0.85, 'up');
            pos.current_stop = Math.min(pos.current_stop, trailLvl);
          }
        }

        if (exitPrice !== null) {
          const qty = pos.qty;
          const grossPnl = (isLong ? exitPrice - pos.entry : pos.entry - exitPrice) * qty;
          const ch = computeZerodhaMisCharges(pos.side, pos.entry, exitPrice, qty, normalizedCostMultiplier);
          const netPnl = roundNum(grossPnl - ch.total, 2);
          const netR = roundNum(netPnl / Math.max(pos.net_max_loss_inr, 1.0), 2);

          equity = roundNum(equity + netPnl, 2);
          peakEquity = Math.max(peakEquity, equity);
          maxDdInr = Math.max(maxDdInr, roundNum(peakEquity - equity, 2));

          dayState.realized_pnl_inr = roundNum(dayState.realized_pnl_inr + netPnl, 2);
          dayState.consecutive_losses = netPnl < 0 ? dayState.consecutive_losses + 1 : 0;

          const maxDayLoss = equity * (prof.daily_loss_limit_pct / 100.0);
          if (dayState.realized_pnl_inr <= -maxDayLoss) {
            dayState.kill_switch_triggered = true;
          }

          const st = pos.strategy;
          closedTrades.push({
            date: day,
            symbol: sym,
            strategy: st,
            side: pos.side,
            qty,
            entry_time: pos.entry_time,
            exit_time: hhmm,
            entry: pos.entry,
            exit: exitPrice,
            gross_pnl_inr: roundNum(grossPnl, 2),
            charges_inr: ch.total,
            net_pnl_inr: netPnl,
            net_r: netR,
            reason: exitReason,
          });
          delete dayState.open_positions[sym];
        }
      }

      // 2. Scan for new entries
      if (dayState.kill_switch_triggered || hhmm < prof.no_entry_before || hhmm > prof.no_entry_after) {
        continue;
      }
      if (dayState.trades_taken >= parseInt(prof.max_trades_per_day, 10)) continue;
      if (Object.keys(dayState.open_positions).length >= parseInt(prof.max_concurrent_positions, 10)) continue;

      const regimeInfo = classifyMarketRegime(pitMap);
      const candidates = scheduledCandidates;
      for (const [sym, pCandles] of Object.entries(pitMap)) {
        if (sym in dayState.open_positions) continue;
        if (pCandles[pCandles.length - 1].ist.slice(11, 16) !== hhmm) continue;
        const sigs = detectSignalsForSymbol(sym, pCandles, regimeInfo, enabledStrategies);
        if (!sigs.length) continue;

        let signal = sigs[0];
        if (entryBarSelector) {
          const selectedBar = entryBarSelector({
            signal,
            sessionBars: dayBarsBySym[sym],
            signalTime: hhmm,
          });
          if (!selectedBar) continue;
          const selectedDate = selectedBar.ist.slice(0, 10);
          const selectedTime = selectedBar.ist.slice(11, 16);
          const randomEntry = Number(selectedBar.close);
          if (selectedDate !== day || selectedTime < hhmm || selectedTime < '09:30' || selectedTime > '13:30' ||
            !Number.isFinite(randomEntry) || randomEntry <= 0) {
            throw new RangeError('entryBarSelector must return a valid same-session bar at or after the signal time.');
          }

          const isLong = signal.side === 'LONG';
          const stopDistance = isLong ? signal.entry - signal.stop : signal.stop - signal.entry;
          const targetDistance = isLong ? signal.target - signal.entry : signal.entry - signal.target;
          signal = {
            ...signal,
            entry: randomEntry,
            stop: isLong ? randomEntry - stopDistance : randomEntry + stopDistance,
            target: isLong ? randomEntry + targetDistance : randomEntry - targetDistance,
          };
          if (selectedTime > hhmm) {
            const pending = scheduledSignalsByTime.get(selectedTime) || [];
            pending.push(signal);
            scheduledSignalsByTime.set(selectedTime, pending);
            continue;
          }
        }
        candidates.push(signal);
      }

      candidates.sort((a, b) => b.score - a.score);
      for (const sig of candidates) {
        if (Object.keys(dayState.open_positions).length >= parseInt(prof.max_concurrent_positions, 10)) break;
        if (dayState.trades_taken >= parseInt(prof.max_trades_per_day, 10)) break;
        if (sig.score < 70) continue;

        const sMeta = metaMap[sig.symbol] || {};
        let circuitBand = null;
        if (sMeta.band != null) {
          const previousClose = historyPrefixBySym[sig.symbol]?.at(-1)?.close;
          const band = Number(sMeta.band);
          if (!Number.isFinite(band) || !Number.isFinite(Number(previousClose)) || Number(previousClose) <= 0) continue;
          circuitBand = {
            lower: Number(previousClose) * (1 - band / 100),
            upper: Number(previousClose) * (1 + band / 100),
          };
        }
        const tSz = nseTickSize(sig.entry);
        const slippedEntry = sig.entry + (sig.side === 'LONG' ? tSz : -tSz);
        const curProf = { ...prof, capital_inr: equity };
        const sized = sizeAndValidateSignal({
          symbol: sig.symbol,
          side: sig.side,
          entryPrice: slippedEntry,
          rawStop: sig.stop,
          rawTarget: sig.target,
          cas: Boolean(sMeta.cas ?? true),
          riskProfile: curProf,
          dayState,
          nowHhmm: hhmm,
          circuitBand,
          allowResearchCapital,
        });
        if (sized.approved) {
          dayState.open_positions[sig.symbol] = {
            ...sized,
            strategy: sig.strategy,
            entry_time: hhmm,
            current_stop: sized.stop,
            be_locked: false,
          };
          dayState.trades_taken += 1;
        }
      }
    }

    equityCurve.push({
      date: day,
      equity_inr: equity,
      day_net_pnl_inr: dayState.realized_pnl_inr,
      trades: dayState.trades_taken,
      kill_switch: dayState.kill_switch_triggered,
    });
  }

  const totalTrades = closedTrades.length;
  const wins = closedTrades.filter((t) => t.net_pnl_inr > 0);
  const losses = closedTrades.filter((t) => t.net_pnl_inr <= 0);
  const grossTotal = roundNum(closedTrades.reduce((a, t) => a + t.gross_pnl_inr, 0), 2);
  const chargesTotal = roundNum(closedTrades.reduce((a, t) => a + t.charges_inr, 0), 2);
  const netTotal = roundNum(closedTrades.reduce((a, t) => a + t.net_pnl_inr, 0), 2);
  const sumWin = wins.reduce((a, t) => a + t.net_pnl_inr, 0);
  const sumLoss = Math.abs(losses.reduce((a, t) => a + t.net_pnl_inr, 0));
  const profitFactor = sumLoss > 0 ? roundNum(sumWin / sumLoss, 2) : sumWin > 0 ? 9.99 : 0.0;
  const avgNetR = totalTrades
    ? roundNum(closedTrades.reduce((a, t) => a + t.net_r, 0) / totalTrades, 3)
    : 0.0;
  const outOfSampleTrades = closedTrades.filter((trade) => outOfSampleDays.has(trade.date));
  for (const trade of outOfSampleTrades) {
    const stats = stratStats[trade.strategy];
    if (!stats) continue;
    stats.trades += 1;
    if (trade.net_pnl_inr > 0) stats.wins += 1;
    stats.gross_pnl = roundNum(stats.gross_pnl + trade.gross_pnl_inr, 2);
    stats.charges = roundNum(stats.charges + trade.charges_inr, 2);
    stats.net_pnl = roundNum(stats.net_pnl + trade.net_pnl_inr, 2);
    stats.net_r_values.push(trade.net_r);
  }
  const aggregateAcceptance = calculateAggregateAcceptance(outOfSampleTrades.map((trade) => trade.net_r));
  for (const stats of Object.values(stratStats)) {
    const acceptance = calculateStrategyAcceptance(stats.net_r_values);
    delete stats.net_r_values;
    Object.assign(stats, acceptance);
  }
  const longTrades = closedTrades.filter((t) => t.side === 'LONG');
  const shortTrades = closedTrades.filter((t) => t.side === 'SHORT');

  const summarizeBucket = (tradesSubset, daysList) => {
    const cnt = tradesSubset.length;
    const w = tradesSubset.filter((t) => t.net_pnl_inr > 0);
    const l = tradesSubset.filter((t) => t.net_pnl_inr <= 0);
    const gross = roundNum(tradesSubset.reduce((a, t) => a + t.gross_pnl_inr, 0), 2);
    const charges = roundNum(tradesSubset.reduce((a, t) => a + t.charges_inr, 0), 2);
    const net = roundNum(tradesSubset.reduce((a, t) => a + t.net_pnl_inr, 0), 2);
    const sWin = w.reduce((a, t) => a + t.net_pnl_inr, 0);
    const sLoss = Math.abs(l.reduce((a, t) => a + t.net_pnl_inr, 0));
    const pf = sLoss > 0 ? roundNum(sWin / sLoss, 2) : sWin > 0 ? 9.99 : 0.0;
    const acc = calculateAggregateAcceptance(tradesSubset.map((t) => t.net_r));
    return {
      sessions: daysList.length,
      start_date: daysList[0] || null,
      end_date: daysList[daysList.length - 1] || null,
      trades: cnt,
      win_rate_pct: cnt ? roundNum((w.length / cnt) * 100.0, 1) : 0.0,
      gross_pnl_inr: gross,
      total_charges_inr: charges,
      net_pnl_inr: net,
      profit_factor: pf,
      expectancy_net_r: acc.expectancy_net_r,
      trade_sharpe: acc.trade_sharpe,
    };
  };

  const holdoutSummary = normalizedHoldout
    ? summarizeBucket(
        closedTrades.filter((t) => holdoutDays.has(t.date)),
        holdoutDaysList
      )
    : null;
  const devSummary = normalizedHoldout
    ? summarizeBucket(
        closedTrades.filter((t) => !holdoutDays.has(t.date)),
        devDaysList
      )
    : null;

  return {
    sessions_tested: equityCurve.length,
    starting_capital_inr: startEquity,
    ending_capital_inr: equity,
    net_return_pct: startEquity ? roundNum(((equity - startEquity) / startEquity) * 100.0, 2) : 0.0,
    total_trades: totalTrades,
    trial_count: trialCount,
    aggregate_acceptance: aggregateAcceptance,
    win_rate_pct: totalTrades ? roundNum((wins.length / totalTrades) * 100.0, 1) : 0.0,
    profit_factor: profitFactor,
    avg_net_r: avgNetR,
    gross_pnl_inr: grossTotal,
    total_charges_inr: chargesTotal,
    net_pnl_inr: netTotal,
    max_drawdown_inr: maxDdInr,
    max_drawdown_pct: startEquity ? roundNum((maxDdInr / startEquity) * 100.0, 2) : 0.0,
    long_count: longTrades.length,
    long_net_pnl_inr: roundNum(longTrades.reduce((a, t) => a + t.net_pnl_inr, 0), 2),
    short_count: shortTrades.length,
    short_net_pnl_inr: roundNum(shortTrades.reduce((a, t) => a + t.net_pnl_inr, 0), 2),
    out_of_sample: splitOccurred,
    split_date: splitDate,
    ...(normalizedHoldout ? { dev_summary: devSummary, holdout_summary: holdoutSummary } : {}),
    by_strategy: stratStats,
    ...(compact ? {} : {
      equity_curve: equityCurve,
      recent_trades: closedTrades.slice(-25),
    }),
  };
}
