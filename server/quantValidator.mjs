/**
 * Thanvish Phase 1 (Pre-Market Funnel) & Phase 4 (SMC + Institutional AI Trade Validator).
 */

import { getIntegrations, loadNiftyMetadata, nowIstParts } from './configStore.mjs';
import {
  fetchNsePreopenLive,
  fetchYahooCandles,
  getUnifiedCandles,
  loadOfflineBundle,
} from './providers.mjs';
import { roundNum } from './riskController.mjs';

const MACRO_TICKERS = [
  { id: 'sp500', symbol: '^GSPC', label: 'S&P 500 (US)' },
  { id: 'nasdaq', symbol: '^IXIC', label: 'Nasdaq 100' },
  { id: 'crude', symbol: 'BZ=F', label: 'Brent Crude ($/bbl)' },
  { id: 'usdinr', symbol: 'INR=X', label: 'USD / INR' },
  { id: 'vix', symbol: '^INDIAVIX', label: 'India VIX' },
  { id: 'nifty', symbol: '^NSEI', label: 'NIFTY 50' },
];

export function computeIntradayVwap(candles) {
  const out = [];
  let curDay = null;
  let cumPv = 0.0;
  let cumV = 0.0;
  let cumPv2 = 0.0;

  for (const c of candles) {
    const day = c.ist.slice(0, 10);
    if (day !== curDay) {
      curDay = day;
      cumPv = 0.0;
      cumV = 0.0;
      cumPv2 = 0.0;
    }
    const tp = (c.high + c.low + c.close) / 3.0;
    const vol = Math.max(Number(c.volume || 0), 1.0);
    cumPv += tp * vol;
    cumV += vol;
    cumPv2 += tp * tp * vol;
    const vwap = cumPv / cumV;
    const variance = Math.max(cumPv2 / cumV - vwap * vwap, 0.0);
    const std = Math.sqrt(variance);
    out.push({
      time: c.time,
      vwap: roundNum(vwap, 2),
      upper_1sd: roundNum(vwap + std, 2),
      lower_1sd: roundNum(vwap - std, 2),
    });
  }
  return out;
}

export function computeRsi(closes, period = 14) {
  if (closes.length < period + 1) return null;
  const gains = [];
  const losses = [];
  for (let i = 1; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1];
    gains.push(Math.max(diff, 0.0));
    losses.push(Math.max(-diff, 0.0));
  }
  let avgGain = gains.slice(0, period).reduce((a, b) => a + b, 0) / period;
  let avgLoss = losses.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < gains.length; i += 1) {
    avgGain = (avgGain * (period - 1) + gains[i]) / period;
    avgLoss = (avgLoss * (period - 1) + losses[i]) / period;
  }
  if (avgLoss === 0) return 100.0;
  const rs = avgGain / avgLoss;
  return roundNum(100.0 - 100.0 / (1.0 + rs), 2);
}

export function computeAtrAndChoppiness(candles, period = 14) {
  if (candles.length < period + 1) return [null, null];
  const trs = [];
  for (let i = 1; i < candles.length; i += 1) {
    const h = candles[i].high;
    const l = candles[i].low;
    const pc = candles[i - 1].close;
    const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    trs.push(tr);
  }
  const recentTrs = trs.slice(-period);
  const sumTr = recentTrs.reduce((a, b) => a + b, 0);
  const atr = sumTr / period;
  const win = candles.slice(-period);
  const maxH = Math.max(...win.map((c) => c.high));
  const minL = Math.min(...win.map((c) => c.low));
  const hlRange = maxH - minL;
  if (hlRange <= 1e-6 || sumTr <= 1e-6) return [roundNum(atr, 2), 50.0];
  const chop = (100.0 * Math.log10(sumTr / hlRange)) / Math.log10(period);
  return [roundNum(atr, 2), roundNum(Math.max(0.0, Math.min(100.0, chop)), 2)];
}

export function computeRvol(candles, lookback = 20) {
  if (candles.length < 3) return [1.0, []];
  const vols = candles.map((c) => Number(c.volume || 0));
  const instBars = [];

  for (let i = 0; i < candles.length; i += 1) {
    const start = Math.max(0, i - lookback);
    const baseSlice = vols.slice(start, i).filter((v) => v > 0);
    const avgV = baseSlice.length
      ? baseSlice.reduce((a, b) => a + b, 0) / baseSlice.length
      : Math.max(vols[i], 1.0);
    const ratio = vols[i] / Math.max(avgV, 1.0);
    const body = candles[i].close - candles[i].open;
    if (ratio >= 1.8 && body > 0) {
      instBars.push(candles[i].time);
    }
  }

  const recentBase = vols.slice(Math.max(0, vols.length - lookback - 1), -1).filter((v) => v > 0);
  const lastTwo = vols.slice(-2);
  const activeV = lastTwo.reduce((a, b) => a + b, 0) / Math.min(2, vols.length);
  const baselineV = recentBase.length
    ? recentBase.reduce((a, b) => a + b, 0) / recentBase.length
    : Math.max(activeV, 1.0);
  const rvol = roundNum(activeV / Math.max(baselineV, 1.0), 2);
  return [rvol, instBars.slice(-8)];
}

export function detectKeyLevelsAndOrb(candles, orMinutes = 15) {
  if (!candles.length) {
    return { pdh: null, pdl: null, pdc: null, or_high: null, or_low: null, day_high: null, day_low: null };
  }
  const latestDay = candles[candles.length - 1].ist.slice(0, 10);
  const todayBars = candles.filter((c) => c.ist.slice(0, 10) === latestDay);
  const prevBars = candles.filter((c) => c.ist.slice(0, 10) < latestDay);

  const prevSlice = prevBars.slice(-78);
  const pdh = prevSlice.length ? roundNum(Math.max(...prevSlice.map((c) => c.high)), 2) : null;
  const pdl = prevSlice.length ? roundNum(Math.min(...prevSlice.map((c) => c.low)), 2) : null;
  const pdc = prevBars.length ? roundNum(prevBars[prevBars.length - 1].close, 2) : null;

  let orBars = todayBars.filter((c) => {
    const hh = Number(c.ist.slice(11, 13));
    const mm = Number(c.ist.slice(14, 16));
    const mins = hh * 60 + mm - (9 * 60 + 15);
    return mins >= 0 && mins < orMinutes;
  });
  if (!orBars.length && todayBars.length) {
    orBars = todayBars.slice(0, Math.max(1, Math.floor(orMinutes / 5)));
  }

  return {
    pdh,
    pdl,
    pdc,
    or_high: orBars.length ? roundNum(Math.max(...orBars.map((c) => c.high)), 2) : null,
    or_low: orBars.length ? roundNum(Math.min(...orBars.map((c) => c.low)), 2) : null,
    day_high: todayBars.length ? roundNum(Math.max(...todayBars.map((c) => c.high)), 2) : null,
    day_low: todayBars.length ? roundNum(Math.min(...todayBars.map((c) => c.low)), 2) : null,
  };
}

export function detectSmcStructures(candles) {
  const n = candles.length;
  if (n < 10) {
    return { bias: 'NEUTRAL', last_event: 'Insufficient bars', fvgs: [], order_block: null, markers: [] };
  }

  const swingHighs = [];
  const swingLows = [];
  for (let i = 2; i < n - 2; i += 1) {
    const h = candles[i].high;
    const l = candles[i].low;
    if (h >= Math.max(candles[i - 2].high, candles[i - 1].high, candles[i + 1].high, candles[i + 2].high)) {
      swingHighs.push([i, h]);
    }
    if (l <= Math.min(candles[i - 2].low, candles[i - 1].low, candles[i + 1].low, candles[i + 2].low)) {
      swingLows.push([i, l]);
    }
  }

  const markers = [];
  let trend = 0;
  let lastEvent = 'Consolidating inside structure';
  let lastBosIdx = null;

  let shPtr = 0;
  let slPtr = 0;
  let activeSh = null;
  let activeSl = null;

  for (let i = 4; i < n; i += 1) {
    while (shPtr < swingHighs.length && swingHighs[shPtr][0] <= i - 2) {
      activeSh = swingHighs[shPtr][1];
      shPtr += 1;
    }
    while (slPtr < swingLows.length && swingLows[slPtr][0] <= i - 2) {
      activeSl = swingLows[slPtr][1];
      slPtr += 1;
    }

    const c = candles[i];
    if (activeSh && c.close > activeSh) {
      const tag = trend === -1 ? 'CHoCH ↑' : 'BOS ↑';
      lastEvent = `Bullish ${tag} above ₹${activeSh.toFixed(2)} at ${c.ist.slice(11, 16)}`;
      markers.push({
        time: c.time,
        position: 'belowBar',
        color: '#10b981',
        shape: 'arrowUp',
        text: tag,
      });
      trend = 1;
      lastBosIdx = i;
      activeSh = null;
    } else if (activeSl && c.close < activeSl) {
      const tag = trend === 1 ? 'CHoCH ↓' : 'BOS ↓';
      lastEvent = `Bearish ${tag} below ₹${activeSl.toFixed(2)} at ${c.ist.slice(11, 16)}`;
      markers.push({
        time: c.time,
        position: 'aboveBar',
        color: '#ef4444',
        shape: 'arrowDown',
        text: tag,
      });
      trend = -1;
      activeSl = null;
    }
  }

  const fvgs = [];
  for (let i = Math.max(2, n - 35); i < n; i += 1) {
    const c0 = candles[i - 2];
    const c1 = candles[i - 1];
    const c2 = candles[i];
    if (c2.low > c0.high * 1.0005) {
      const mitigated = candles.slice(i + 1).some((ck) => ck.low <= c0.high);
      if (!mitigated) {
        fvgs.push({
          type: 'BULLISH_FVG',
          bottom: roundNum(c0.high, 2),
          top: roundNum(c2.low, 2),
          at: c1.ist.slice(11, 16),
        });
      }
    } else if (c2.high < c0.low * 0.9995) {
      const mitigated = candles.slice(i + 1).some((ck) => ck.high >= c0.low);
      if (!mitigated) {
        fvgs.push({
          type: 'BEARISH_FVG',
          bottom: roundNum(c2.high, 2),
          top: roundNum(c0.low, 2),
          at: c1.ist.slice(11, 16),
        });
      }
    }
  }

  let orderBlock = null;
  if (lastBosIdx !== null) {
    for (let k = lastBosIdx - 1; k >= Math.max(0, lastBosIdx - 7); k -= 1) {
      if (candles[k].close < candles[k].open) {
        orderBlock = {
          type: 'BULLISH_OB',
          low: roundNum(candles[k].low, 2),
          high: roundNum(candles[k].open, 2),
          at: candles[k].ist.slice(11, 16),
        };
        break;
      }
    }
  }

  const bias = trend === 1 ? 'BULLISH' : trend === -1 ? 'BEARISH' : 'NEUTRAL';
  return {
    bias,
    last_event: lastEvent,
    fvgs: fvgs.slice(-3),
    order_block: orderBlock,
    markers: markers.slice(-8),
  };
}

function recommendFixedScale(sMeta, dayChangePct) {
  if (Math.abs(dayChangePct) >= 8.5) return 30;
  if (sMeta?.nifty50) return 10;
  return 20;
}

async function callGeminiValidator(apiKey, model, symbol, snapshot, quantScore, verdictLabel) {
  const prompt = [
    'You are Thanvish, an institutional Indian NSE intraday trading risk & setup validator.',
    `Evaluate ${symbol} (${snapshot.industry}) objectively in 3-4 concise sentences.`,
    `Quantitative Snapshot: Price ₹${snapshot.last_price} (${snapshot.day_change_pct >= 0 ? '+' : ''}${snapshot.day_change_pct.toFixed(2)}%), VWAP ₹${snapshot.vwap} (${snapshot.vwap_dist_pct >= 0 ? '+' : ''}${snapshot.vwap_dist_pct.toFixed(2)}%), RVOL ${snapshot.rvol}x, RSI(14) ${snapshot.rsi_14}, Choppiness(14) ${snapshot.choppiness_14} (${snapshot.chop_regime}), OR High ₹${snapshot.levels.or_high} / OR Low ₹${snapshot.levels.or_low}, PDH ₹${snapshot.levels.pdh} / PDL ₹${snapshot.levels.pdl}, SMC Structure: ${snapshot.smc.bias} (${snapshot.smc.last_event}).`,
    `Baseline Quant Score: ${quantScore}/100 (${verdictLabel}).`,
    'State clearly: (1) whether institutional footprint & VWAP/SMC back the entry or if it is retail FOMO/chop, and (2) exact invalidation level to respect. Plain text, no markdown headers.',
  ].join('\n');

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 260 },
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const doc = await resp.json();
    const parts = doc?.candidates?.[0]?.content?.parts || [];
    const text = parts.map((p) => p.text || '').join('').trim();
    return text || null;
  } catch {
    return null;
  }
}

export async function validateTradeSetup({
  symbol,
  interval = '5m',
  mode = null,
  replayClock = null,
  askLlm = true,
}) {
  const chart = await getUnifiedCandles(symbol, interval, mode, replayClock);
  const candles = chart.candles || [];
  if (candles.length < 5) {
    return { ok: false, error: `Insufficient intraday candles for ${symbol}.` };
  }

  const vwapSeries = computeIntradayVwap(candles);
  const closes = candles.map((c) => c.close);
  const lastPrice = closes[closes.length - 1];
  const lastVwap = vwapSeries[vwapSeries.length - 1].vwap;
  const vwapDistPct = lastVwap ? roundNum(((lastPrice - lastVwap) / lastVwap) * 100.0, 2) : 0.0;

  const rsi = computeRsi(closes, 14) ?? 50.0;
  const [atr, rawChop] = computeAtrAndChoppiness(candles, 14);
  const chop = rawChop ?? 50.0;
  const [rvol, instBars] = computeRvol(candles, 20);
  const levels = detectKeyLevelsAndOrb(candles, 15);
  const smc = detectSmcStructures(candles);

  const metaMap = loadNiftyMetadata();
  const sMeta = metaMap[symbol.toUpperCase()] || {};
  const prevClose = chart.prev_close || levels.pdc || candles[0].open;
  const dayChangePct = prevClose ? roundNum(((lastPrice - prevClose) / prevClose) * 100.0, 2) : 0.0;

  let score = 50;
  const reasonsPro = [];
  const reasonsCon = [];

  if (lastPrice > lastVwap) {
    if (vwapDistPct <= 2.2) {
      score += 14;
      reasonsPro.push(`Trading +${vwapDistPct.toFixed(2)}% above session VWAP (₹${lastVwap.toFixed(2)}) — buyers in control without overextension.`);
    } else {
      score += 4;
      reasonsCon.push(`Extended +${vwapDistPct.toFixed(2)}% above VWAP (₹${lastVwap.toFixed(2)}) — mean-reversion pullback risk.`);
    }
  } else {
    score -= 15;
    reasonsCon.push(`Below session VWAP (₹${lastVwap.toFixed(2)} by ${vwapDistPct.toFixed(2)}%) — institutional sellers defending VWAP.`);
  }

  if (rvol >= 1.5) {
    score += 16;
    reasonsPro.push(`Strong institutional participation: RVOL ${rvol.toFixed(2)}x baseline (${instBars.length} footprint bars).`);
  } else if (rvol >= 1.0) {
    score += 6;
    reasonsPro.push(`Healthy volume participation (RVOL ${rvol.toFixed(2)}x).`);
  } else {
    score -= 10;
    reasonsCon.push(`Sub-average relative volume (RVOL ${rvol.toFixed(2)}x) — breakout lacks institutional sponsorship.`);
  }

  if (chop < 42.0) {
    score += 14;
    reasonsPro.push(`Clean directional trend regime (Choppiness Index ${chop.toFixed(1)} < 42).`);
  } else if (chop > 58.0) {
    score -= 18;
    reasonsCon.push(`High market choppiness (CHOP ${chop.toFixed(1)} > 58) — elevated stop-hunt risk.`);
  } else {
    reasonsPro.push(`Transitional volatility regime (Choppiness Index ${chop.toFixed(1)}).`);
  }

  const orHigh = levels.or_high;
  const orLow = levels.or_low;
  if (orHigh && lastPrice > orHigh) {
    score += 12;
    reasonsPro.push(`Confirmed 15m Opening Range Breakout above ₹${orHigh.toFixed(2)}.`);
  } else if (orLow && lastPrice < orLow) {
    score -= 12;
    reasonsCon.push(`Trading below 15m Opening Range Low (₹${orLow.toFixed(2)}).`);
  }

  if (rsi >= 52 && rsi <= 72) {
    score += 8;
    reasonsPro.push(`Bullish momentum zone (RSI ${rsi.toFixed(1)}).`);
  } else if (rsi > 76) {
    score -= 6;
    reasonsCon.push(`Intraday RSI overbought (${rsi.toFixed(1)}) — wait for VWAP/FVG retest.`);
  } else if (rsi < 45) {
    score -= 8;
    reasonsCon.push(`Weak momentum (RSI ${rsi.toFixed(1)}).`);
  }

  if (smc.bias === 'BULLISH') {
    score += 10;
    reasonsPro.push(`SMC Bullish Structure: ${smc.last_event}.`);
  } else if (smc.bias === 'BEARISH') {
    score -= 12;
    reasonsCon.push(`SMC Bearish Structure: ${smc.last_event}.`);
  }

  score = Math.max(5, Math.min(98, score));
  let verdict;
  let verdictLabel;
  if (score >= 72 && chop <= 58) {
    verdict = 'INSTITUTIONAL_LONG';
    verdictLabel = 'HIGH-CONVICTION LONG';
  } else if (score >= 55) {
    verdict = 'SELECTIVE_WAIT_RETEST';
    verdictLabel = 'WAIT FOR PULLBACK / SELECTIVE';
  } else {
    verdict = 'AVOID_CHOP_OR_WEAK';
    verdictLabel = 'AVOID / CHOPPY REGIME';
  }

  const snapshot = {
    last_price: lastPrice,
    prev_close: roundNum(prevClose, 2),
    day_change_pct: dayChangePct,
    vwap: lastVwap,
    vwap_dist_pct: vwapDistPct,
    rvol,
    institutional_bars_count: instBars.length,
    rsi_14: rsi,
    atr_14: atr,
    choppiness_14: chop,
    chop_regime: chop < 42 ? 'TRENDING' : chop > 58 ? 'CHOPPY' : 'TRANSITIONAL',
    levels,
    smc,
    nifty50: Boolean(sMeta.nifty50 ?? true),
    industry: sMeta.industry || 'NSE Equity',
    recommended_fixed_scale_pct: recommendFixedScale(sMeta, dayChangePct),
  };

  let aiNarrative = null;
  let aiSource = 'deterministic_quant';
  const integ = getIntegrations(false);
  const geminiKey = (integ.gemini?.api_key || '').trim();
  const geminiModel = (integ.gemini?.model || 'gemini-2.5-flash').trim();

  if (askLlm && geminiKey) {
    aiNarrative = await callGeminiValidator(geminiKey, geminiModel, symbol.toUpperCase(), snapshot, score, verdictLabel);
    if (aiNarrative) aiSource = `gemini (${geminiModel})`;
  }

  if (!aiNarrative) {
    const obNote = smc.order_block
      ? ` Watch Bullish Order Block ₹${smc.order_block.low}–₹${smc.order_block.high} for dip entries.`
      : '';
    aiNarrative = `${symbol.toUpperCase()} scores ${score}/100 (${verdictLabel}). Price is ₹${lastPrice.toFixed(2)} (${dayChangePct >= 0 ? '+' : ''}${dayChangePct.toFixed(2)}% vs prev close ₹${prevClose.toFixed(2)}), RVOL is ${rvol.toFixed(2)}x with Choppiness Index at ${chop.toFixed(1)} (${snapshot.chop_regime}). ${reasonsPro[0] || ''} ${reasonsCon[0] || ''}${obNote}`.trim();
  }

  return {
    ok: true,
    symbol: symbol.toUpperCase(),
    source: chart.source,
    score,
    verdict,
    verdict_label: verdictLabel,
    ai_source: aiSource,
    ai_narrative: aiNarrative,
    reasons_pro: reasonsPro,
    reasons_con: reasonsCon,
    snapshot,
    candles,
    vwap_series: vwapSeries,
    institutional_bar_times: instBars,
  };
}

export async function buildPremarketBriefing(mode = null) {
  const integ = getIntegrations(false);
  const activeMode = mode || integ.mode || 'replay';
  const metaMap = loadNiftyMetadata();

  const macroResults = await Promise.allSettled(
    MACRO_TICKERS.map((m) => fetchYahooCandles(m.symbol, '1d', '5d'))
  );

  const fallbackMap = {
    sp500: [5864.67, 0.40],
    nasdaq: [18489.55, 0.63],
    crude: [73.06, -1.87],
    usdinr: [84.07, 0.08],
    vix: [13.04, -2.10],
    nifty: [24854.05, 0.35],
  };

  const cues = [];
  const cueLookup = {};
  for (let i = 0; i < MACRO_TICKERS.length; i += 1) {
    const mInfo = MACRO_TICKERS[i];
    const settled = macroResults[i];
    const res = settled.status === 'fulfilled' ? settled.value : null;
    if (res && res.candles?.length >= 2) {
      const cLast = res.candles[res.candles.length - 1].close;
      const cPrev = res.candles[res.candles.length - 2].close;
      const chg = cPrev ? roundNum(((cLast - cPrev) / cPrev) * 100.0, 2) : 0.0;
      cues.push({
        id: mInfo.id,
        label: mInfo.label,
        last: roundNum(cLast, 2),
        change_pct: chg,
        source: 'live_yahoo',
      });
      cueLookup[mInfo.id] = chg;
    } else {
      const [val, chg] = fallbackMap[mInfo.id] || [100.0, 0.0];
      cues.push({
        id: mInfo.id,
        label: mInfo.label,
        last: val,
        change_pct: chg,
        source: 'replay_macro',
      });
      cueLookup[mInfo.id] = chg;
    }
  }

  const sectorTheses = [];
  const favoredIndustries = {};
  const nasdaqChg = cueLookup.nasdaq || 0.0;
  const crudeChg = cueLookup.crude || 0.0;
  const vixChg = cueLookup.vix || 0.0;
  const spChg = cueLookup.sp500 || 0.0;

  if (nasdaqChg >= 0.25) {
    const reason = `Nasdaq ${nasdaqChg >= 0 ? '+' : ''}${nasdaqChg.toFixed(2)}% overnight + firm USD/INR supports large-cap Indian IT export demand.`;
    sectorTheses.push({ sector: 'Information Technology', bias: 'BULLISH', catalyst: reason });
    favoredIndustries['Information Technology'] = reason;
  } else if (nasdaqChg <= -0.5) {
    const reason = `Nasdaq ${nasdaqChg.toFixed(2)}% tech selloff creates headwinds for IT; rotate to domestic defensives.`;
    sectorTheses.push({ sector: 'Healthcare', bias: 'DEFENSIVE_LONG', catalyst: reason });
    favoredIndustries.Healthcare = reason;
  }

  if (crudeChg <= -0.8) {
    const reason = `Brent Crude ${crudeChg.toFixed(2)}% drop lowers input cost for Aviation, Paints, Autos & downstream Oil.`;
    sectorTheses.push({ sector: 'Automobile & Consumer', bias: 'BULLISH', catalyst: reason });
    favoredIndustries['Automobile and Auto Components'] = reason;
    favoredIndustries['Consumer Durables'] = reason;
    favoredIndustries['Oil Gas & Consumable Fuels'] = reason;
  } else if (crudeChg >= 1.2) {
    const reason = `Brent Crude +${crudeChg.toFixed(2)}% surge benefits upstream producers (ONGC/Coal/Energy).`;
    sectorTheses.push({ sector: 'Upstream Oil & Energy', bias: 'BULLISH', catalyst: reason });
    favoredIndustries['Oil Gas & Consumable Fuels'] = reason;
    favoredIndustries.Power = reason;
  }

  if (vixChg <= 0.5 && spChg >= -0.2) {
    const reason = `Subdued India VIX (${vixChg >= 0 ? '+' : ''}${vixChg.toFixed(2)}%) & constructive global risk appetite favor Financials & CapGoods.`;
    sectorTheses.push({ sector: 'Financials & Infra', bias: 'BULLISH', catalyst: reason });
    favoredIndustries['Financial Services'] = reason;
    favoredIndustries['Construction Materials'] = reason;
    favoredIndustries['Capital Goods'] = reason;
  }

  if (!Object.keys(favoredIndustries).length) {
    favoredIndustries['Financial Services'] = 'Domestic institutional liquidity leadership';
    favoredIndustries['Information Technology'] = 'Relative strength rotation';
  }

  const preopenLive = activeMode === 'live' ? await fetchNsePreopenLive() : null;
  const preopenMap = Object.fromEntries((preopenLive || []).map((r) => [r.symbol, r]));
  const bundle = loadOfflineBundle();
  const candidates = [];

  for (const [sym, info] of Object.entries(metaMap)) {
    if (!info.nifty50) continue;
    const ind = info.industry || '';
    const inActiveSector = ind in favoredIndustries;
    const pre = preopenMap[sym];
    const candles = bundle[sym]?.candles || [];

    if (pre) {
      const gapPct = pre.pChange;
      const volScore = Math.min(3.0, Math.max(0.8, pre.finalQuantity / 50000.0));
      const momentumScore = roundNum(gapPct * 12 + (inActiveSector ? 25 : 8) + volScore * 10, 1);
      candidates.push({
        symbol: sym,
        name: info.name,
        industry: ind,
        price: roundNum(pre.iep, 2),
        gap_or_move_pct: roundNum(gapPct, 2),
        rvol_est: roundNum(volScore, 2),
        in_favored_sector: inActiveSector,
        sector_catalyst: favoredIndustries[ind] || 'Stock-specific pre-open demand',
        confirmation: 'NSE Live Pre-Open IEP',
        cas: info.cas,
        score: Math.max(10.0, Math.min(99.0, 50.0 + momentumScore)),
      });
    } else if (candles.length) {
      const latestDay = candles[candles.length - 1].ist.slice(0, 10);
      const dayBars = candles.filter((c) => c.ist.slice(0, 10) === latestDay);
      const earlyBars = dayBars.slice(0, 6);
      if (!earlyBars.length) continue;
      const openP = earlyBars[0].open;
      const curP = earlyBars[earlyBars.length - 1].close;
      const hiP = Math.max(...earlyBars.map((c) => c.high));
      const loP = Math.min(...earlyBars.map((c) => c.low));
      const clv = (curP - loP) / Math.max(hiP - loP, 0.01);
      const movePct = openP ? ((curP - openP) / openP) * 100.0 : 0.0;
      const rawScore = 50.0 + movePct * 14.0 + clv * 18.0 + (inActiveSector ? 14.0 : 0.0);
      if (movePct > 0.1 || inActiveSector) {
        candidates.push({
          symbol: sym,
          name: info.name,
          industry: ind,
          price: roundNum(curP, 2),
          gap_or_move_pct: roundNum(movePct, 2),
          rvol_est: roundNum(1.1 + clv * 1.2, 2),
          in_favored_sector: inActiveSector,
          sector_catalyst: favoredIndustries[ind] || 'Relative strength breakout',
          confirmation: `Close-Location ${Math.trunc(clv * 100)}% + Sector Alignment`,
          cas: info.cas,
          score: roundNum(Math.max(10.0, Math.min(98.0, rawScore)), 1),
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return {
    generated_at_ist: `${nowIstParts().full} IST`,
    mode: activeMode,
    macro_cues: cues,
    sector_mapping: sectorTheses,
    shortlist: candidates.slice(0, 12),
  };
}
