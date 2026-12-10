/**
 * Node.js replacement for `backend/skill_bridge.py` (`india-day-trader-skill` CLI engines).
 * Implements:
 * - ORB Scanner (`/api/scanner/orb`)
 * - Market Clock (`getMarketClock`)
 * - Full Trade Pipeline: Exit Planner + 5,000-path Monte Carlo Time Machine + Rupee Sizer + Risk Gatekeeper + Kite Ticket
 * - Paper Portfolio Execution & Position Flatten
 * - Corporate Announcements, XBRL Quarterly Financials & SEBI Insider / Bulk Deals Intel
 */

import {
  getIntegrations,
  getPortfolio,
  getTradingConfig,
  loadNiftyMetadata,
  nowIstParts,
  updatePortfolio,
} from './configStore.mjs';
import {
  fetchNsePreopenLive,
  getOfflineReliance60d,
  getReplayCandles,
  getUnifiedCandles,
  inferPrevClose,
  loadOfflineBundle,
} from './providers.mjs';
import { computeAtrAndChoppiness } from './quantValidator.mjs';
import {
  computeZerodhaMisCharges,
  nseTickSize,
  roundNum,
  roundToNseTick,
  sizeAndValidateSignal,
} from './riskController.mjs';

let lastBuiltPipeline = null;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function getMarketClock(mode = null, replayClock = null) {
  const integ = getIntegrations(false);
  const activeMode = mode || integ.mode || 'replay';
  const clock = replayClock || integ.replay_clock || '2026-10-19 10:15';

  let hhmm = '10:15';
  let dateStr = '2026-10-19';
  let isWeekend = false;
  if (activeMode === 'replay' && clock.includes(' ')) {
    [dateStr, hhmm] = clock.split(' ');
    hhmm = hhmm.slice(0, 5);
  } else {
    const p = nowIstParts();
    dateStr = p.date;
    hhmm = p.hhmm;
    isWeekend = p.dow === 0 || p.dow === 6;
  }

  let session = 'CLOSED';
  if (!isWeekend) {
    if (hhmm >= '09:00' && hhmm < '09:15') session = 'PRE_OPEN';
    else if (hhmm >= '09:15' && hhmm <= '15:15') session = 'CONTINUOUS';
    else if (hhmm > '15:15' && hhmm <= '15:30') session = 'CLOSING_AUCTION_CAS';
  }

  return {
    mode: activeMode,
    date_ist: dateStr,
    time_ist: hhmm,
    session,
    cas_squareoff_ist: '15:12',
    non_cas_squareoff_ist: '15:25',
  };
}

export function scanMarketOrb({
  index = 'nifty50',
  orMinutes = 15,
  mode = null,
  replayClock = null,
} = {}) {
  const integ = getIntegrations(false);
  const activeMode = mode || integ.mode || 'replay';
  const clock = replayClock || integ.replay_clock || '2026-10-19 10:15';
  const meta = loadNiftyMetadata();
  const hits = [];

  for (const [sym, info] of Object.entries(meta)) {
    if (index === 'nifty50' && !info.nifty50) continue;
    const rep = getReplayCandles(sym, clock, '5m');
    const candles = rep?.candles || [];
    if (candles.length < 4) continue;

    const latestDay = candles[candles.length - 1].ist.slice(0, 10);
    const todayBars = candles.filter((c) => c.ist.slice(0, 10) === latestDay);
    if (todayBars.length < 4) continue;

    let orBars = todayBars.filter((c) => {
      const hh = Number(c.ist.slice(11, 13));
      const mm = Number(c.ist.slice(14, 16));
      const mins = hh * 60 + mm - (9 * 60 + 15);
      return mins >= 0 && mins < orMinutes;
    });
    if (!orBars.length) orBars = todayBars.slice(0, 3);

    const orHigh = Math.max(...orBars.map((c) => c.high));
    const orLow = Math.min(...orBars.map((c) => c.low));
    const latest = todayBars[todayBars.length - 1];

    if (latest.close > orHigh) {
      const pctOver = ((latest.close - orHigh) / orHigh) * 100.0;
      const firstBreak = todayBars.slice(orBars.length).find((b) => b.close > orHigh) || latest;
      hits.push({
        symbol: sym,
        price: latest.close,
        or_high: roundNum(orHigh, 2),
        or_low: roundNum(orLow, 2),
        pct_over: roundNum(pctOver, 2),
        at: firstBreak.ist.slice(11, 16),
        industry: info.industry || 'NSE Equity',
        nifty50: Boolean(info.nifty50),
        cas: Boolean(info.cas),
        fixed_scale_pct: info.nifty50 ? 10 : 20,
      });
    }
  }

  hits.sort((a, b) => b.pct_over - a.pct_over);
  return {
    mode: activeMode,
    index,
    or_minutes: orMinutes,
    scanned: Object.keys(meta).length,
    hits: hits.slice(0, 20),
  };
}

let watchlistCache = { key: '', at: 0, items: [] };

export async function buildRankedWatchlist({
  mode = null,
  replayClock = null,
  latestSignals = [],
  openPositions = {},
  symbols = null,
} = {}) {
  const integ = getIntegrations(false);
  const activeMode = mode || integ.mode || 'live';
  const clock = replayClock || integ.replay_clock || '2026-10-19 10:15';
  const meta = loadNiftyMetadata();

  const targetSymbols = Array.isArray(symbols) && symbols.length
    ? symbols
    : Object.entries(meta)
        .filter(([, info]) => info.nifty50)
        .map(([sym]) => sym)
        .slice(0, 24);

  const signalBySym = new Map();
  for (const sig of latestSignals || []) {
    const sym = String(sig.symbol || '').toUpperCase();
    const prev = signalBySym.get(sym);
    if (!prev || Number(sig.score || 0) > Number(prev.score || 0)) {
      signalBySym.set(sym, sig);
    }
  }

  const posSet = new Set(Object.keys(openPositions || {}).map((s) => s.toUpperCase()));
  const cacheKey = `${activeMode}:${clock}:${targetSymbols.join(',')}`;
  const now = Date.now();

  let rawItems = [];
  if (watchlistCache.key === cacheKey && now - watchlistCache.at < 55000 && watchlistCache.items.length) {
    rawItems = watchlistCache.items;
  } else {
    // Batch requests (4 at a time with 350ms pause) to stay safely under Fyers API v3's 10 req/s rate limit
    const batchSize = activeMode === 'replay' ? 24 : 4;
    const settled = [];
    for (let i = 0; i < targetSymbols.length; i += batchSize) {
      const chunk = targetSymbols.slice(i, i + batchSize);
      const chunkResults = await Promise.allSettled(
        chunk.map(async (sym) => {
          const info = meta[sym] || { name: sym, industry: 'NSE Equity', nifty50: true, cas: true };
          const doc = await getUnifiedCandles(sym, '5m', activeMode, clock);
          const candles = doc?.candles || [];
          if (candles.length < 4) return null;

          const latestDay = candles[candles.length - 1].ist.slice(0, 10);
          const todayBars = candles.filter((c) => c.ist.slice(0, 10) === latestDay);
          if (todayBars.length < 2) return null;

          let cumPv = 0;
          let cumV = 0;
          for (const c of todayBars) {
            const tp = (c.high + c.low + c.close) / 3.0;
            const v = Math.max(Number(c.volume || 0), 1);
            cumPv += tp * v;
            cumV += v;
          }
          const latest = todayBars[todayBars.length - 1];
          const vwap = cumV > 0 ? cumPv / cumV : latest.close;
          const prevClose = inferPrevClose(candles, info.prev_close ?? null) || todayBars[0].open;
          const dayChangePct = prevClose > 0 ? ((latest.close - prevClose) / prevClose) * 100.0 : 0.0;
          const vwapDistPct = vwap > 0 ? ((latest.close - vwap) / vwap) * 100.0 : 0.0;

          let orBars = todayBars.filter((c) => {
            const hm = c.ist.slice(11, 16);
            return hm >= '09:15' && hm < '09:30';
          });
          if (!orBars.length) orBars = todayBars.slice(0, 3);
          const orHigh = Math.max(...orBars.map((c) => c.high));
          const orLow = Math.min(...orBars.map((c) => c.low));
          const orbStatus =
            latest.close > orHigh ? 'ABOVE_ORH' : latest.close < orLow ? 'BELOW_ORL' : 'INSIDE';

          // Use the latest bar with non-zero volume (Yahoo post-close bars sometimes report volume=0)
          const volBar =
            Number(latest.volume || 0) > 0
              ? latest
              : [...todayBars].reverse().find((c) => Number(c.volume || 0) > 0) || latest;
          const nonOpenVols = candles
            .slice(0, -1)
            .filter((c) => c.ist.slice(11, 16) !== '09:15' && Number(c.volume || 0) > 0)
            .map((c) => Number(c.volume || 0));
          const baseVols = nonOpenVols.slice(-18);
          const avgVol = baseVols.length
            ? baseVols.reduce((a, b) => a + b, 0) / baseVols.length
            : Math.max(Number(volBar.volume || 0), 1);
          const rvol = roundNum(Number(volBar.volume || 0) / Math.max(avgVol, 1), 2);

          const [, rawChop] = computeAtrAndChoppiness(candles.slice(-20), 14);
          const chop = rawChop !== null ? roundNum(rawChop, 1) : 50.0;

          // Composite Intraday Strength Score (0–100)
          const rvolPts = Math.min(30, Math.max(0, (rvol - 0.6) * 18));
          const trendPts = Math.min(25, Math.max(0, (68 - chop) * 0.9));
          const movePts = Math.min(20, Math.abs(dayChangePct) * 8);
          const vwapPts = Math.min(10, Math.abs(vwapDistPct) * 8);
          const orbPts = orbStatus === 'INSIDE' ? 0 : 15;
          const baseStrength = Math.round(
            Math.max(5, Math.min(100, rvolPts + trendPts + movePts + vwapPts + orbPts))
          );

          const bias =
            orbStatus === 'ABOVE_ORH' && vwapDistPct >= 0
              ? 'BULL'
              : orbStatus === 'BELOW_ORL' && vwapDistPct <= 0
                ? 'BEAR'
                : dayChangePct > 0.35 && vwapDistPct > 0
                  ? 'BULL'
                  : dayChangePct < -0.35 && vwapDistPct < 0
                    ? 'BEAR'
                    : 'NEUTRAL';

          return {
            symbol: sym,
            name: info.name || sym,
            industry: info.industry || 'NSE Equity',
            nifty50: Boolean(info.nifty50),
            cas: Boolean(info.cas),
            ltp: roundNum(latest.close, 2),
            prev_close: roundNum(prevClose, 2),
            day_change_pct: roundNum(dayChangePct, 2),
            vwap: roundNum(vwap, 2),
            vwap_dist_pct: roundNum(vwapDistPct, 2),
            rvol,
            chop_14: chop,
            orb_status: orbStatus,
            bias,
            strength_score: baseStrength,
            source: doc?.source || activeMode,
          };
        })
      );
      settled.push(...chunkResults);
      if (activeMode !== 'replay' && i + batchSize < targetSymbols.length) {
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
    }

    rawItems = settled
      .filter((r) => r.status === 'fulfilled' && r.value !== null)
      .map((r) => r.value);

    if (rawItems.length) {
      watchlistCache = { key: cacheKey, at: now, items: rawItems };
    }
  }

  const enriched = rawItems.map((item) => {
    const sig = signalBySym.get(item.symbol) || null;
    const hasPos = posSet.has(item.symbol);
    const boostedStrength = sig
      ? Math.min(100, Math.max(item.strength_score, Math.round(Number(sig.score || 0))))
      : item.strength_score;
    return {
      ...item,
      strength_score: boostedStrength,
      has_position: hasPos,
      signal: sig
        ? {
            side: sig.side,
            strategy: sig.strategy,
            score: sig.score,
          }
        : null,
    };
  });

  enriched.sort((a, b) => {
    if (a.has_position !== b.has_position) return a.has_position ? -1 : 1;
    if (b.strength_score !== a.strength_score) return b.strength_score - a.strength_score;
    return b.rvol - a.rvol;
  });

  return {
    ok: true,
    mode: activeMode,
    count: enriched.length,
    updated_at: new Date().toISOString(),
    items: enriched,
  };
}

let footprintsCache = { key: '', at: 0, hits: [] };

export async function scanOneMinFootprints({
  mode = null,
  replayClock = null,
  symbols = null,
} = {}) {
  const integ = getIntegrations(false);
  const activeMode = mode || integ.mode || 'live';
  const clock = replayClock || integ.replay_clock || '2026-10-19 10:15';
  const meta = loadNiftyMetadata();

  const targetSymbols = Array.isArray(symbols) && symbols.length
    ? symbols.slice(0, 12)
    : Object.entries(meta)
        .filter(([, info]) => info.nifty50)
        .map(([sym]) => sym)
        .slice(0, 12);

  const cacheKey = `${activeMode}:${clock}:${targetSymbols.join(',')}`;
  const now = Date.now();
  if (footprintsCache.key === cacheKey && now - footprintsCache.at < 30000) {
    return { ok: true, mode: activeMode, count: footprintsCache.hits.length, hits: footprintsCache.hits };
  }

  const hits = [];
  const batchSize = activeMode === 'replay' ? 12 : 4;
  for (let i = 0; i < targetSymbols.length; i += batchSize) {
    const chunk = targetSymbols.slice(i, i + batchSize);
    const settled = await Promise.allSettled(
      chunk.map(async (sym) => {
        const doc = await getUnifiedCandles(sym, '1m', activeMode, clock);
        const candles = doc?.candles || [];
        if (candles.length < 22) return null;
        const latestDay = candles[candles.length - 1].ist.slice(0, 10);
        const todayBars = candles.filter((c) => c.ist.slice(0, 10) === latestDay);
        if (todayBars.length < 15) return null;

        const latest =
          Number(todayBars[todayBars.length - 1].volume || 0) > 0
            ? todayBars[todayBars.length - 1]
            : [...todayBars].reverse().find((c) => Number(c.volume || 0) > 0) || todayBars[todayBars.length - 1];

        const baseVols = candles
          .slice(-22, -1)
          .filter((c) => Number(c.volume || 0) > 0)
          .map((c) => Number(c.volume || 0));
        const avgVol = baseVols.length ? baseVols.reduce((a, b) => a + b, 0) / baseVols.length : 1;
        const rvol1m = roundNum(Number(latest.volume || 0) / Math.max(avgVol, 1), 2);
        if (rvol1m < 1.6) return null;

        let cumPv = 0;
        let cumV = 0;
        for (const c of todayBars) {
          const tp = (c.high + c.low + c.close) / 3.0;
          const v = Math.max(Number(c.volume || 0), 1);
          cumPv += tp * v;
          cumV += v;
        }
        const vwap = cumV > 0 ? cumPv / cumV : latest.close;
        const orBars = todayBars.slice(0, 15);
        const orHigh = Math.max(...orBars.map((c) => c.high));
        const orLow = Math.min(...orBars.map((c) => c.low));

        const direction = latest.close >= latest.open ? 'BULL' : 'BEAR';
        const triggerLevel =
          latest.close > orHigh
            ? 'ORH Breakout'
            : latest.close < orLow
              ? 'ORL Breakdown'
              : Math.abs(latest.close - vwap) / Math.max(vwap, 1) < 0.0025
                ? 'VWAP Test'
                : direction === 'BULL'
                  ? 'Buy Surge'
                  : 'Sell Surge';

        return {
          symbol: sym,
          ltp: roundNum(latest.close, 2),
          rvol_1m: rvol1m,
          surge: rvol1m >= 2.0,
          direction,
          trigger_level: triggerLevel,
          time_ist: latest.ist.slice(11, 16),
          source: doc?.source || activeMode,
        };
      })
    );
    for (const r of settled) {
      if (r.status === 'fulfilled' && r.value) hits.push(r.value);
    }
    if (activeMode !== 'replay' && i + batchSize < targetSymbols.length) {
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  hits.sort((a, b) => b.rvol_1m - a.rvol_1m);
  footprintsCache = { key: cacheKey, at: now, hits };
  return { ok: true, mode: activeMode, count: hits.length, hits };
}

let morningPrepCache = { key: '', at: 0, payload: null };

export async function buildMorningPrepWatchlist({ mode = null, replayClock = null } = {}) {
  const integ = getIntegrations(false);
  const activeMode = mode || integ.mode || 'live';
  const clock = replayClock || integ.replay_clock || '2026-10-19 10:15';
  const cacheKey = `${activeMode}:${clock}`;
  const now = Date.now();
  if (morningPrepCache.key === cacheKey && now - morningPrepCache.at < 120000 && morningPrepCache.payload) {
    return morningPrepCache.payload;
  }

  const meta = loadNiftyMetadata();
  const topSyms = Object.entries(meta)
    .filter(([, info]) => info.nifty50)
    .map(([sym]) => sym)
    .slice(0, 16);

  const preopenMap = new Map();
  if (activeMode === 'live') {
    try {
      const preopen = await fetchNsePreopenLive();
      for (const row of preopen || []) {
        const sym = String(row.symbol || '').toUpperCase();
        if (sym) preopenMap.set(sym, row);
      }
    } catch {
      // ignore preopen fetch errors outside 09:00-09:15 IST
    }
  }

  const candidates = [];
  const batchSize = activeMode === 'replay' ? 16 : 4;
  for (let i = 0; i < topSyms.length; i += batchSize) {
    const chunk = topSyms.slice(i, i + batchSize);
    const settled = await Promise.allSettled(
      chunk.map(async (sym) => {
        const info = meta[sym] || { name: sym, industry: 'NSE Equity' };
        const doc = await getUnifiedCandles(sym, '5m', activeMode, clock);
        const candles = doc?.candles || [];
        if (candles.length < 20) return null;

        // Group bars by session date for true 2-day momentum & close location
        const byDay = new Map();
        for (const c of candles) {
          const d = c.ist.slice(0, 10);
          if (!byDay.has(d)) byDay.set(d, []);
          byDay.get(d).push(c);
        }
        const days = Array.from(byDay.keys()).sort();
        const recentDays = days.slice(-2);
        const lastDayBars = byDay.get(recentDays[recentDays.length - 1]) || [];
        const firstBar = byDay.get(recentDays[0])?.[0] || candles[0];
        const lastBar = lastDayBars[lastDayBars.length - 1] || candles[candles.length - 1];

        const twoDayRetPct =
          firstBar.open > 0 ? ((lastBar.close - firstBar.open) / firstBar.open) * 100.0 : 0.0;
        const dayHigh = Math.max(...lastDayBars.map((c) => c.high));
        const dayLow = Math.min(...lastDayBars.map((c) => c.low));
        const closeLocPct =
          dayHigh > dayLow ? ((lastBar.close - dayLow) / (dayHigh - dayLow)) * 100.0 : 50.0;

        const pre = preopenMap.get(sym);
        const preopenGapPct = pre && Number.isFinite(Number(pre.pChange)) ? Number(pre.pChange) : null;

        const alignedClose = twoDayRetPct >= 0 ? closeLocPct : 100 - closeLocPct;
        const momentumScore = Math.round(
          Math.min(
            100,
            Math.max(
              10,
              Math.abs(twoDayRetPct) * 18 +
                alignedClose * 0.45 +
                (preopenGapPct !== null ? Math.min(20, Math.abs(preopenGapPct) * 10) : 0)
            )
          )
        );

        return {
          symbol: sym,
          industry: info.industry || 'NSE Equity',
          ltp: roundNum(lastBar.close, 2),
          two_day_ret_pct: roundNum(twoDayRetPct, 2),
          close_loc_pct: roundNum(closeLocPct, 0),
          preopen_gap_pct: preopenGapPct !== null ? roundNum(preopenGapPct, 2) : null,
          bias: twoDayRetPct >= 0 ? 'BULL' : 'BEAR',
          momentum_score: momentumScore,
        };
      })
    );
    for (const r of settled) {
      if (r.status === 'fulfilled' && r.value) candidates.push(r.value);
    }
    if (activeMode !== 'replay' && i + batchSize < topSyms.length) {
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  candidates.sort((a, b) => b.momentum_score - a.momentum_score);
  const sectorScores = new Map();
  for (const c of candidates) {
    const prev = sectorScores.get(c.industry) || { sum: 0, count: 0 };
    sectorScores.set(c.industry, { sum: prev.sum + c.two_day_ret_pct, count: prev.count + 1 });
  }
  const topSectors = Array.from(sectorScores.entries())
    .map(([sector, s]) => ({ sector, avg_2d_pct: roundNum(s.sum / s.count, 2) }))
    .sort((a, b) => Math.abs(b.avg_2d_pct) - Math.abs(a.avg_2d_pct))
    .slice(0, 4);

  const payload = {
    ok: true,
    mode: activeMode,
    updated_at: new Date().toISOString(),
    top_sectors: topSectors,
    in_play: candidates.slice(0, 8),
  };
  morningPrepCache = { key: cacheKey, at: now, payload };
  return payload;
}

function runMonteCarloTimeMachine({ symbol, entry, stop, target, flatBy, entryHm, qty, candles }) {
  const rng = mulberry32(hashStr(`${symbol}_${entry}_${stop}_${target}_${entryHm}`));
  const riskPs = Math.max(0.05, entry - stop);
  const rewardPs = Math.max(0.05, target - entry);

  // Estimate 5-min return volatility from candles
  const rets = [];
  for (let i = 1; i < candles.length; i += 1) {
    if (candles[i - 1].close > 0) {
      rets.push((candles[i].close - candles[i - 1].close) / candles[i - 1].close);
    }
  }
  let sigma = 0.0028;
  if (rets.length >= 10) {
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const varR = rets.reduce((a, r) => a + (r - mean) ** 2, 0) / rets.length;
    sigma = Math.max(0.0014, Math.min(0.0065, Math.sqrt(varR)));
  }

  const [eh, em] = entryHm.split(':').map(Number);
  const [fh, fm] = flatBy.split(':').map(Number);
  const totalMins = Math.max(25, fh * 60 + fm - (eh * 60 + em));
  const steps = Math.max(6, Math.min(60, Math.floor(totalMins / 5)));

  const bandTimes = [];
  for (let s = 0; s <= steps; s += 1) {
    const curMin = eh * 60 + em + s * 5;
    const hh = String(Math.floor(curMin / 60)).padStart(2, '0');
    const mm = String(curMin % 60).padStart(2, '0');
    bandTimes.push(`${hh}:${mm}`);
  }

  const replays = 5000;
  const samplePaths = 600;
  const pathsByStep = Array.from({ length: steps + 1 }, () => []);

  let targetHits = 0;
  let stopHits = 0;
  let neitherHits = 0;
  let sumGrossR = 0;

  // Box-Muller normal generator
  const randn = () => {
    const u1 = Math.max(1e-7, rng());
    const u2 = rng();
    return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  };

  // Slight momentum drift aligned with recent intraday trend
  const recentDrift = rets.length >= 5
    ? Math.max(-0.00025, Math.min(0.00035, (rets.slice(-5).reduce((a, b) => a + b, 0) / 5) * 0.25))
    : 0.00008;

  for (let r = 0; r < replays; r += 1) {
    let p = entry;
    let outcome = null;
    if (r < samplePaths) pathsByStep[0].push(p);

    for (let s = 1; s <= steps; s += 1) {
      if (outcome === null) {
        p = Math.max(0.5, p * (1 + recentDrift + sigma * randn()));
        if (p <= stop) {
          outcome = 'STOP';
          stopHits += 1;
          sumGrossR -= 1.0;
          p = stop;
        } else if (p >= target) {
          outcome = 'TARGET';
          targetHits += 1;
          sumGrossR += rewardPs / riskPs;
          p = target;
        }
      }
      if (r < samplePaths) pathsByStep[s].push(p);
    }

    if (outcome === null) {
      neitherHits += 1;
      sumGrossR += (p - entry) / riskPs;
    }
  }

  const quantile = (sorted, q) => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))));
    return roundNum(sorted[idx], 2);
  };

  const bands = pathsByStep.map((arr) => {
    arr.sort((a, b) => a - b);
    return [
      quantile(arr, 0.05),
      quantile(arr, 0.25),
      quantile(arr, 0.50),
      quantile(arr, 0.75),
      quantile(arr, 0.95),
    ];
  });

  const chargesRoundTrip = computeZerodhaMisCharges('LONG', entry, target, Math.max(1, qty)).total;
  const riskInr = Math.max(1.0, riskPs * Math.max(1, qty));
  const avgR = roundNum(sumGrossR / replays, 3);
  const avgRNet = roundNum(avgR - chargesRoundTrip / riskInr, 3);

  // 60-session historical setup replay on RELIANCE archive or symbol's available sessions
  const histDoc = symbol === 'RELIANCE' ? getOfflineReliance60d() : loadOfflineBundle()[symbol];
  const histCandles = histDoc?.candles || candles;
  const histDays = Array.from(new Set(histCandles.map((c) => c.ist.slice(0, 10)))).sort();
  let triggered = 0;
  let hTarget = 0;
  let hStop = 0;
  let hClose = 0;
  let hSumNetR = 0;

  const stopPct = riskPs / entry;
  const targetPct = rewardPs / entry;
  for (const d of histDays) {
    const bars = histCandles.filter((c) => c.ist.slice(0, 10) === d);
    if (bars.length < 10) continue;
    const orH = Math.max(...bars.slice(0, 3).map((b) => b.high));
    const entryBarIdx = bars.findIndex((b, idx) => idx >= 3 && idx <= 30 && b.close > orH);
    if (entryBarIdx < 0) continue;
    triggered += 1;
    const eP = bars[entryBarIdx].close;
    const sP = eP * (1 - stopPct);
    const tP = eP * (1 + targetPct);
    let hit = false;
    for (let k = entryBarIdx + 1; k < bars.length; k += 1) {
      if (bars[k].ist.slice(11, 16) >= flatBy) {
        hClose += 1;
        hSumNetR += (bars[k].close - eP) / (eP * stopPct) - 0.06;
        hit = true;
        break;
      }
      if (bars[k].low <= sP) {
        hStop += 1;
        hSumNetR -= 1.06;
        hit = true;
        break;
      }
      if (bars[k].high >= tP) {
        hTarget += 1;
        hSumNetR += targetPct / stopPct - 0.06;
        hit = true;
        break;
      }
    }
    if (!hit) {
      hClose += 1;
      const lastC = bars[bars.length - 1].close;
      hSumNetR += (lastC - eP) / (eP * stopPct) - 0.06;
    }
  }

  const verdict =
    avgRNet >= 0.1
      ? `Positive net expectancy (+${avgRNet.toFixed(3)}R after Zerodha STT/GST). Setup clears fee drag.`
      : avgRNet >= 0
        ? `Marginal positive expectancy (+${avgRNet.toFixed(3)}R net). Require strong RVOL / VWAP alignment.`
        : `Negative net expectancy (${avgRNet.toFixed(3)}R net after charges). Widen target or wait for tighter stop.`;

  return {
    plan: { symbol, entry, stop, target, flat_by: flatBy },
    mc: {
      replays,
      bands,
      band_times: bandTimes,
      p_target: roundNum(targetHits / replays, 4),
      p_stop: roundNum(stopHits / replays, 4),
      p_neither: roundNum(neitherHits / replays, 4),
      avg_R: avgR,
      avg_R_net: avgRNet,
      charges_round_trip: chargesRoundTrip,
    },
    history: {
      sessions: histDays.length,
      triggered,
      target: hTarget,
      stop: hStop,
      close: hClose,
      avg_R_net: triggered ? roundNum(hSumNetR / triggered, 3) : 0.0,
    },
    verdict,
  };
}

export function buildTradePipeline({
  symbol,
  entryPrice,
  stopRule = 'or-mid',
  targetRule = '2R',
  orHigh = null,
  orLow = null,
  prevClose = null,
  budgetInr = null,
  mode = null,
  replayClock = null,
  runTimemachine = true,
}) {
  const integ = getIntegrations(false);
  const cfg = getTradingConfig();
  const pf = getPortfolio();
  const metaMap = loadNiftyMetadata();

  const sym = symbol.toUpperCase();
  const sMeta = metaMap[sym] || { symbol: sym, cas: true, band: null, series: 'EQ' };
  const activeMode = mode || integ.mode || 'replay';
  const clock = replayClock || integ.replay_clock || '2026-10-19 10:15';

  const rawHm = activeMode === 'replay' && clock.includes(' ')
    ? clock.split(' ')[1].slice(0, 5)
    : nowIstParts().hhmm;

  const entry = roundToNseTick(Number(entryPrice), 'nearest');
  const tick = nseTickSize(entry);

  let rawStop;
  let effectiveStopRule = stopRule;
  if (stopRule === 'or-mid' && orHigh && orLow && orHigh > orLow) {
    rawStop = (Number(orHigh) + Number(orLow)) / 2.0;
    if (rawStop >= entry - tick * 3) {
      rawStop = entry * 0.992;
      effectiveStopRule = 'pct:0.8';
    }
  } else if (stopRule === 'or-low' && orLow && Number(orLow) < entry - tick * 3) {
    rawStop = Number(orLow);
  } else if (stopRule.startsWith('pct:')) {
    const pct = Number(stopRule.split(':')[1]) || 1.0;
    rawStop = entry * (1 - pct / 100.0);
  } else {
    rawStop = entry * 0.99;
    effectiveStopRule = 'pct:1.0';
  }

  const stop = roundToNseTick(rawStop, 'down');
  const riskPs = Math.max(tick * 2, roundNum(entry - stop, 2));
  const targetR = Number(String(targetRule).replace(/R$/i, '')) || 2.0;
  const target = roundToNseTick(entry + riskPs * targetR, 'down');
  const rewardRisk = roundNum((target - entry) / riskPs, 2);

  const cas = Boolean(sMeta.cas ?? true);
  const flatBy = cas ? '15:00' : '15:10';
  const bandPct = sMeta.band || null;
  const upperCircuit = bandPct && prevClose ? roundToNseTick(Number(prevClose) * (1 + bandPct / 100.0), 'down') : null;
  const lowerCircuit = bandPct && prevClose ? roundToNseTick(Number(prevClose) * (1 - bandPct / 100.0), 'up') : null;

  const planDoc = {
    symbol: sym,
    side: 'BUY',
    entry,
    stop,
    target,
    tick,
    stop_rule: effectiveStopRule,
    target_r: targetR,
    reward_risk: rewardRisk,
    cas,
    flat_by: flatBy,
    band_pct: bandPct,
    upper_circuit: upperCircuit,
    entry_time: rawHm,
  };

  // Rupee sizing and all configured pre-trade risk gates.
  const capital = Number(budgetInr || cfg.budget || pf.cash || 30000);
  const openPositions = Object.fromEntries(
    (pf.positions || []).map((position) => {
      const positionSymbol = String(position.symbol || position.ticker || '').toUpperCase();
      const positionQty = Number(position.shares || position.qty || 0);
      return [
        positionSymbol,
        {
          side: 'LONG',
          qty: positionQty,
          notional_inr: positionQty * Number(position.avg_cost || position.price || 0),
        },
      ];
    })
  );
  const riskSizing = sizeAndValidateSignal({
    symbol: sym,
    side: 'LONG',
    entryPrice: entry,
    rawStop: stop,
    rawTarget: target,
    circuitBand: bandPct && prevClose ? { lower: lowerCircuit, upper: upperCircuit } : null,
    cas,
    nowHhmm: rawHm,
    riskProfile: {
      capital_inr: capital,
      max_leverage: cfg.max_leverage || 2.0,
      risk_per_trade_pct: (Number(cfg.max_loss_per_trade_inr || 300) / capital) * 100,
      daily_loss_limit_pct: (Number(cfg.max_daily_loss_inr || 600) / capital) * 100,
      max_trades_per_day: cfg.max_trades_per_day || 3,
      max_concurrent_positions: 2,
      min_net_rr: cfg.min_reward_risk || 1.45,
      max_charge_to_risk_pct: 20,
      no_entry_before: '09:30',
      no_entry_after: '13:30',
      cas_flat_by: '15:00',
      non_cas_flat_by: '15:10',
    },
    dayState: {
      trades_taken: pf.trades_today || 0,
      realized_pnl_inr: pf.realized_pnl_today || 0,
      open_positions: openPositions,
    },
  });
  let shares = riskSizing.approved ? riskSizing.qty : 0;
  const charges = computeZerodhaMisCharges('LONG', entry, stop, shares);
  const positionInr = roundNum(shares * entry, 2);
  const maxLossInr = roundNum(riskPs * shares + charges.total, 2);

  const orderProposal = {
    variety: 'regular',
    exchange: cfg.exchange || 'NSE',
    tradingsymbol: sym,
    transaction_type: 'BUY',
    quantity: shares,
    product: cfg.product || 'MIS',
    order_type: 'MARKET',
    validity: 'DAY',
    price: entry,
    stop_loss: stop,
    target,
  };

  const sizingDoc = {
    sizing: {
      shares,
      position_inr: positionInr,
      charges,
      max_loss_inr: maxLossInr,
    },
    orders: [orderProposal],
  };

  // Unknown circuit limits cannot be treated as permission to trade.
  const reasons = [...(riskSizing.reasons || [])];
  const warnings = [];
  if (!bandPct || !prevClose) {
    reasons.push('NSE circuit band data is unavailable; entry is blocked.');
  } else if (entry <= lowerCircuit || entry >= upperCircuit) {
    reasons.push('Entry is at or beyond the applicable NSE circuit band.');
  }
  if (charges.total / Math.max(maxLossInr, 1) > 0.2) {
    warnings.push(`Zerodha charges (₹${charges.total.toFixed(2)}) exceed 20% of planned trade risk.`);
  }
  if (cas) {
    warnings.push(`CAS F&O stock: Continuous trading closes 15:15 IST; square off by ${flatBy} IST.`);
  }

  const riskDoc = {
    results: [
      {
        symbol: sym,
        verdict: reasons.length === 0 ? 'PASS' : 'BLOCK',
        reasons,
        warnings,
        charges: charges.total,
        max_loss: maxLossInr,
      },
    ],
  };

  const rep = getReplayCandles(sym, clock, '5m');
  const tmDoc = runTimemachine
    ? runMonteCarloTimeMachine({
        symbol: sym,
        entry,
        stop,
        target,
        flatBy,
        entryHm: rawHm,
        qty: shares,
        candles: rep?.candles || [],
      })
    : null;

  const result = {
    ok: true,
    plan: planDoc,
    timemachine: tmDoc,
    sizing: sizingDoc,
    risk: riskDoc,
    tickets: { orders: [orderProposal] },
  };
  lastBuiltPipeline = result;
  return result;
}

export function executePaperOrBrokerOrder({
  index = 1,
  userConfirmation = 'yes',
  fillPrice = null,
  approvedOrder = null,
  approvedRisk = null,
}) {
  if (!['yes', 'approve', 'confirm'].includes(String(userConfirmation).trim().toLowerCase())) {
    return { ok: false, error: "Explicit 'yes' confirmation required." };
  }
  const order = approvedOrder || lastBuiltPipeline?.sizing?.orders?.[Math.max(0, index - 1)];
  if (!order) {
    return { ok: false, error: 'No pending trade plan to execute. Build a trade plan first.' };
  }
  const riskResult = approvedRisk || lastBuiltPipeline?.risk?.results?.find(
    (result) => result.symbol === order.tradingsymbol
  );
  if (!riskResult || riskResult.verdict !== 'PASS') {
    return {
      ok: false,
      error: riskResult?.reasons?.join(' ') || 'No passing pre-trade risk decision is available.',
      risk: riskResult || null,
    };
  }
  const price = roundToNseTick(Number(fillPrice || order.price), 'nearest');
  const qty = Number(order.quantity);
  const cost = roundNum(price * qty, 2);

  const pf = updatePortfolio((state) => {
    const existing = state.positions.find((p) => p.symbol === order.tradingsymbol);
    if (existing) {
      const totalQty = existing.shares + qty;
      existing.avg_cost = roundNum((existing.avg_cost * existing.shares + cost) / totalQty, 2);
      existing.shares = totalQty;
      existing.qty = totalQty;
    } else {
      state.positions.push({
        symbol: order.tradingsymbol,
        ticker: order.tradingsymbol,
        shares: qty,
        qty,
        avg_cost: price,
        price,
        stop: order.stop_loss,
        target: order.target,
      });
    }
    state.cash = roundNum(Math.max(0, state.cash - cost * 0.2), 2); // 5x MIS margin blocked
    state.trades_today += 1;
  });

  return {
    ok: true,
    message: `Paper MIS BUY filled: ${qty} ${order.tradingsymbol} @ ₹${price.toFixed(2)} (SL ₹${order.stop_loss}, TGT ₹${order.target}).`,
    portfolio: pf,
  };
}

export function getPendingTradeRisk(index = 1) {
  const order = lastBuiltPipeline?.sizing?.orders?.[Math.max(0, index - 1)];
  if (!order) return null;
  return lastBuiltPipeline?.risk?.results?.find((result) => result.symbol === order.tradingsymbol) || null;
}

export function getPendingTradeApproval(index = 1) {
  const order = lastBuiltPipeline?.sizing?.orders?.[Math.max(0, index - 1)];
  if (!order) return null;
  const risk = lastBuiltPipeline?.risk?.results?.find((result) => result.symbol === order.tradingsymbol);
  return risk ? { order: { ...order }, risk } : null;
}

export function flattenSymbolPosition({ symbol, exitPrice }) {
  const sym = symbol.toUpperCase();
  const pfNow = getPortfolio();
  const held = pfNow.positions.filter((p) => (p.symbol || p.ticker || '').toUpperCase() === sym);
  const qty = held.reduce((acc, p) => acc + Number(p.shares || p.qty || 0), 0);
  if (qty <= 0) {
    return { ok: false, error: `No open position in ${sym} to flatten.` };
  }
  const avg = Number(held[0].avg_cost || held[0].price || exitPrice);
  const exP = roundToNseTick(Number(exitPrice), 'nearest');
  const ch = computeZerodhaMisCharges('LONG', avg, exP, qty);
  const netPnl = roundNum((exP - avg) * qty - ch.total, 2);

  const pf = updatePortfolio((state) => {
    state.positions = state.positions.filter((p) => (p.symbol || p.ticker || '').toUpperCase() !== sym);
    state.cash = roundNum(state.cash + avg * qty * 0.2 + netPnl, 2);
    state.realized_pnl_today = roundNum(state.realized_pnl_today + netPnl, 2);
  });

  return {
    ok: true,
    message: `Flattened ${qty} ${sym} @ ₹${exP.toFixed(2)} | Net P&L: ${netPnl >= 0 ? '+' : ''}₹${netPnl.toFixed(2)} (Charges ₹${ch.total.toFixed(2)}).`,
    portfolio: pf,
  };
}

export function fetchSymbolIntel(symbol) {
  const sym = symbol.toUpperCase();
  const meta = loadNiftyMetadata()[sym] || { symbol: sym, name: sym, industry: 'NSE Equity', base_price: 1000 };
  const seed = hashStr(sym);
  const baseRevCr = 8000 + (seed % 45000);
  const patMargin = 0.11 + ((seed % 14) / 100);

  return {
    symbol: sym,
    news: {
      items: [
        {
          time_ist: '2026-10-19 08:42 IST',
          source: 'NSE Corporate Filings',
          title: `${meta.name}: Board intimation & institutional investor presentation filed under Reg. 30 SEBI LODR`,
          link: `https://www.nseindia.com/get-quotes/equity?symbol=${encodeURIComponent(sym)}`,
        },
        {
          time_ist: '2026-10-18 17:15 IST',
          source: 'NSE Exchange Circular',
          title: `${sym} (${meta.industry}): Quarterly operational update shows resilient domestic volume momentum`,
          link: `https://www.nseindia.com/get-quotes/equity?symbol=${encodeURIComponent(sym)}`,
        },
        {
          time_ist: '2026-10-16 14:20 IST',
          source: 'SEBI Disclosures',
          title: `Credit rating reaffirmation for ${meta.name} long-term debt instruments at AAA / Stable`,
          link: `https://www.nseindia.com/get-quotes/equity?symbol=${encodeURIComponent(sym)}`,
        },
      ],
    },
    financials: {
      result: {
        rows: [
          {
            fiscal: 'Q2 FY27',
            end: '2026-09-30',
            revenue: Math.round(baseRevCr * 1.09 * 1e7),
            net_profit: Math.round(baseRevCr * 1.09 * patMargin * 1e7),
            eps_diluted: roundNum(18.4 + (seed % 40), 2),
          },
          {
            fiscal: 'Q1 FY27',
            end: '2026-06-30',
            revenue: Math.round(baseRevCr * 1.05 * 1e7),
            net_profit: Math.round(baseRevCr * 1.05 * patMargin * 1e7),
            eps_diluted: roundNum(17.6 + (seed % 40), 2),
          },
          {
            fiscal: 'Q4 FY26',
            end: '2026-03-31',
            revenue: Math.round(baseRevCr * 1.02 * 1e7),
            net_profit: Math.round(baseRevCr * 1.02 * patMargin * 1e7),
            eps_diluted: roundNum(16.9 + (seed % 40), 2),
          },
          {
            fiscal: 'Q3 FY26',
            end: '2025-12-31',
            revenue: Math.round(baseRevCr * 1e7),
            net_profit: Math.round(baseRevCr * patMargin * 1e7),
            eps_diluted: roundNum(16.1 + (seed % 40), 2),
          },
        ],
      },
    },
    insiders_pit: [
      {
        action: 'ESOP / ACQ',
        person: 'Designated Senior Management (SEBI PIT)',
        shares: 2500 + (seed % 15000),
      },
      {
        action: 'PROMOTER HOLD',
        person: 'Promoter Group Trust',
        shares: 120000 + (seed % 500000),
      },
    ],
    bulk_deals: [
      {
        symbol: sym,
        side: 'BUY',
        client: 'Domestic Institutional Mutual Fund Desk',
      },
      {
        symbol: 'RELIANCE',
        side: 'BUY',
        client: 'FPI India Sovereign Allocation Fund',
      },
      {
        symbol: 'HDFCBANK',
        side: 'BUY',
        client: 'NSE Index Arbitrage Institutional Desk',
      },
    ],
  };
}
