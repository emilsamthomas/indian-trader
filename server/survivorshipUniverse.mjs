/**
 * Survivorship-Honest Point-in-Time (PIT) Universe Module
 * Reconstructs historical NIFTY 500 membership backward from current constituents
 * using official NSE Indices semi-annual reconstitution circulars (trader-in/nifty500_pit_changes.json).
 *
 * Kept strictly separate from frozen server/cncSwingEngine.mjs (tag paper-v1-k4-3l).
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { computeZerodhaCncCharges } from './cncSwingEngine.mjs';

/**
 * Build a point-in-time membership resolver walking backward from currentSymbols.
 * For any date D < effective_date:
 *   remove `included` symbols (they were not yet in the index),
 *   add back `excluded` symbols (they were still in the index before that reconstitution).
 */
export function buildPointInTimeMembership(currentSymbols, reconstitutions = []) {
  const sortedDesc = [...reconstitutions].sort((a, b) =>
    String(b.effective_date).localeCompare(String(a.effective_date))
  );

  // Precompute snapshots: snapshot[i] applies to dates >= effective_date (or earliest)
  const snapshots = [];
  const working = new Set(currentSymbols);
  snapshots.push({ from_date: sortedDesc[0]?.effective_date || '1900-01-01', members: new Set(working) });

  for (let i = 0; i < sortedDesc.length; i += 1) {
    const rev = sortedDesc[i];
    for (const sym of rev.included || []) working.delete(sym);
    for (const sym of rev.excluded || []) working.add(sym);
    const prevEffective = sortedDesc[i + 1]?.effective_date || '1900-01-01';
    snapshots.push({
      from_date: prevEffective,
      before_date: rev.effective_date,
      members: new Set(working),
    });
  }

  return function membershipAsOf(dateStr) {
    for (const snap of snapshots) {
      if (dateStr >= snap.from_date && (!snap.before_date || dateStr < snap.before_date)) {
        return snap.members;
      }
    }
    return snapshots[snapshots.length - 1].members;
  };
}

export function loadPitCandles({
  baseDir = path.join(process.cwd(), 'trader-in', 'history_500'),
  pitDir = path.join(process.cwd(), 'trader-in', 'history_500_pit'),
} = {}) {
  const candlesMap = {};
  for (const dir of [baseDir, pitDir]) {
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('_1d.json.gz'));
    for (const f of files) {
      const sym = f.replace('_1d.json.gz', '');
      if (candlesMap[sym]) continue;
      const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, f))).toString('utf8'));
      const rawBars = Array.isArray(raw) ? raw : (raw.candles || raw.bars || []);
      const bars = rawBars
        .map((b) => {
          const ts = Array.isArray(b) ? b[0] : b.ts;
          const ms = Number(ts) > 1e11 ? Number(ts) : Number(ts) * 1000;
          const date = new Date(ms + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
          return Array.isArray(b)
            ? { ts, date, open: Number(b[1]), high: Number(b[2]), low: Number(b[3]), close: Number(b[4]), volume: Number(b[5] || 0) }
            : { ts, date: b.date || date, open: Number(b.open), high: Number(b.high), low: Number(b.low), close: Number(b.close), volume: Number(b.volume || 0) };
        })
        .filter((b) => Number.isFinite(b.close) && b.close > 0);
      if (bars.length >= 220) candlesMap[sym] = bars;
    }
  }
  return candlesMap;
}

/**
 * Run the exact frozen paper-v1-k4-3l next-open Plain 12M + 200-DMA strategy
 * in either 'current_survivors' or 'point_in_time' universe mode.
 */
export function runUniverseModeBacktest({
  candlesMap,
  currentSymbols,
  reconstitutions = [],
  universeMode = 'point_in_time', // 'point_in_time' | 'current_survivors'
  startDate = null,
  capitalInr = 300000,
  topK = 4,
  rebalanceDays = 21,
  lookbackDays = 252,
  minAdv20Inr = 25e7,
  minPriceInr = 20,
  maxPriceInr = 50000,
  useMarket200DmaCashGate = true,
  costMultiplier = 2.0,
  missingMemberPolicy = 'equal_weight_proxy', // 'equal_weight_proxy' | 'drop'
  unrecoverableAnnualDragPct = 0,
} = {}) {
  const currentSet = new Set(currentSymbols);
  const membershipAsOf =
    universeMode === 'point_in_time'
      ? buildPointInTimeMembership(currentSymbols, reconstitutions)
      : () => currentSet;

  const seriesBySym = {};
  const dateIndexBySym = {};
  const allDatesSet = new Set();
  for (const [sym, bars] of Object.entries(candlesMap)) {
    let sum200 = 0;
    const s = [];
    for (let i = 0; i < bars.length; i += 1) {
      sum200 += bars[i].close;
      if (i >= 200) sum200 -= bars[i - 200].close;
      s.push({ date: bars[i].date, bar: bars[i], sma200: i >= 199 ? sum200 / 200 : null });
    }
    seriesBySym[sym] = s;
    const m = new Map();
    s.forEach((r, i) => { m.set(r.date, i); allDatesSet.add(r.date); });
    dateIndexBySym[sym] = m;
  }

  const dates = [...allDatesSet].sort();
  const n = dates.length;
  let activeStartIdx = 200;
  if (startDate) {
    const found = dates.findIndex((d) => d >= startDate);
    if (found > activeStartIdx) activeStartIdx = found;
  }

  // Build EW benchmark using ONLY members as-of each day in the selected universeMode.
  // Documented equal-weight fallback: unrecoverable members lacking OHLCV bars are priced
  // at the same-day PIT equal-weight return plus optional annualized distress drag
  // (preserving 1/N weighting rather than silently dropping absent constituents).
  const mktLevel = Array.from({ length: n }, () => 100);
  const mktSma200 = Array.from({ length: n }, () => null);
  const dailyDrag =
    unrecoverableAnnualDragPct !== 0
      ? Math.pow(Math.max(0.01, 1 + unrecoverableAnnualDragPct / 100), 1 / 252) - 1
      : 0;
  const missingSymbolsSeen = new Set();
  let missingMemberDays = 0;
  let missingWeightPctSum = 0;

  for (let dIdx = 1; dIdx < n; dIdx += 1) {
    const today = dates[dIdx];
    const allowed = membershipAsOf(today);
    let sumR = 0;
    let cnt = 0;
    let missingCnt = 0;
    for (const sym of allowed) {
      const s = seriesBySym[sym];
      if (!s) {
        missingCnt += 1;
        if (dIdx >= activeStartIdx) missingSymbolsSeen.add(sym);
        continue;
      }
      const idx = dateIndexBySym[sym]?.get(today);
      if (idx !== undefined && idx >= 1 && s[idx - 1].bar.close > 0) {
        sumR += (s[idx].bar.close - s[idx - 1].bar.close) / s[idx - 1].bar.close;
        cnt += 1;
      }
    }
    if (dIdx >= activeStartIdx) {
      missingMemberDays += missingCnt;
      const denom = cnt + missingCnt;
      missingWeightPctSum += denom > 0 ? (missingCnt / denom) * 100 : 0;
    }
    const meanObservedR = cnt > 0 ? sumR / cnt : 0;
    let dayR = meanObservedR;
    if (missingMemberPolicy === 'equal_weight_proxy' && missingCnt > 0 && cnt + missingCnt > 0) {
      const proxyR = meanObservedR + dailyDrag;
      dayR = (sumR + missingCnt * proxyR) / (cnt + missingCnt);
    }
    mktLevel[dIdx] = mktLevel[dIdx - 1] * (1 + dayR);
  }
  let rSum = 0;
  for (let dIdx = 0; dIdx < n; dIdx += 1) {
    rSum += mktLevel[dIdx];
    if (dIdx >= 200) rSum -= mktLevel[dIdx - 200];
    if (dIdx >= 199) mktSma200[dIdx] = rSum / 200;
  }

  const holdings = new Map();
  let cash = capitalInr;
  let peakEq = capitalInr;
  let maxDdPct = 0;
  let cashDays = 0;
  let pending = null;
  const closedTrades = [];
  const equityCurve = [];
  let nonCurrentPicks = 0;

  for (let dIdx = activeStartIdx; dIdx < n; dIdx += 1) {
    const today = dates[dIdx];
    const step = dIdx - activeStartIdx;

    if (pending !== null) {
      const targetSyms = new Set(pending.targets.map((r) => r.sym));
      for (const [sym, pos] of holdings.entries()) {
        if (targetSyms.has(sym)) continue;
        const idx = dateIndexBySym[sym]?.get(today);
        const exitPx = idx !== undefined ? seriesBySym[sym][idx].bar.open : pos.entry_price;
        const gross = (exitPx - pos.entry_price) * pos.qty;
        const ch = computeZerodhaCncCharges(pos.entry_price, exitPx, pos.qty, costMultiplier);
        const net = gross - ch.total;
        cash += pos.qty * exitPx - ch.total;
        closedTrades.push({ symbol: sym, entry_date: pos.entry_date, exit_date: today, net_pnl_inr: net, hold_days: pos.hold_days });
        holdings.delete(sym);
      }
      const toBuy = pending.targets.filter((r) => !holdings.has(r.sym));
      for (let i = 0; i < toBuy.length; i += 1) {
        const item = toBuy[i];
        const idx = dateIndexBySym[item.sym]?.get(today);
        const fillPx = idx !== undefined ? seriesBySym[item.sym][idx].bar.open : item.price;
        const slotsLeft = Math.max(1, toBuy.length - i);
        const alloc = (cash * 0.98) / slotsLeft;
        const qty = Math.floor(alloc / fillPx);
        if (qty <= 0) continue;
        cash -= qty * fillPx;
        if (!currentSet.has(item.sym)) nonCurrentPicks += 1;
        holdings.set(item.sym, { qty, entry_price: fillPx, entry_date: today, hold_days: 0 });
      }
      pending = null;
    }

    let portVal = cash;
    for (const [sym, pos] of holdings.entries()) {
      pos.hold_days += 1;
      const idx = dateIndexBySym[sym]?.get(today);
      portVal += pos.qty * (idx !== undefined ? seriesBySym[sym][idx].bar.close : pos.entry_price);
    }
    if (holdings.size === 0) cashDays += 1;
    equityCurve.push({ date: today, equity: +portVal.toFixed(2), in_cash: holdings.size === 0 });
    if (portVal > peakEq) peakEq = portVal;
    const dd = peakEq > 0 ? ((peakEq - portVal) / peakEq) * 100 : 0;
    if (dd > maxDdPct) maxDdPct = dd;

    if (step % rebalanceDays !== 0) continue;

    const allowed = membershipAsOf(today);
    const gateNow = mktSma200[dIdx] != null ? mktLevel[dIdx] >= mktSma200[dIdx] : true;
    const ranked = [];
    for (const sym of allowed) {
      const s = seriesBySym[sym];
      if (!s) continue;
      const idx = dateIndexBySym[sym]?.get(today);
      if (idx === undefined || idx < lookbackDays || !s[idx].sma200) continue;
      const cur = s[idx];
      if (cur.bar.close <= cur.sma200) continue;
      if (cur.bar.close < minPriceInr || cur.bar.close > maxPriceInr) continue;
      let sumVal = 0;
      let vCnt = 0;
      for (let k = Math.max(0, idx - 19); k <= idx; k += 1) {
        sumVal += (s[k].bar.close || 0) * (s[k].bar.volume || 0);
        vCnt += 1;
      }
      if (sumVal / vCnt < minAdv20Inr) continue;
      const past = s[idx - lookbackDays];
      if (!past || past.bar.close <= 0) continue;
      const retLb = (cur.bar.close - past.bar.close) / past.bar.close;
      if (retLb <= 0) continue;
      let sumSq = 0;
      let cnt = 0;
      for (let k = Math.max(1, idx - 60); k <= idx; k += 1) {
        const r = (s[k].bar.close - s[k - 1].bar.close) / s[k - 1].bar.close;
        sumSq += r * r;
        cnt += 1;
      }
      const vol = Math.sqrt(sumSq / Math.max(1, cnt)) || 0.015;
      ranked.push({ sym, price: cur.bar.close, score: retLb / vol });
    }
    ranked.sort((a, b) => b.score - a.score);
    const gatePass = !useMarket200DmaCashGate || gateNow;
    pending = { targets: gatePass ? ranked.slice(0, topK) : [], gatePass };
  }

  // Mark remaining holdings to final date
  const finalDate = dates[n - 1];
  for (const [sym, pos] of holdings.entries()) {
    const idx = dateIndexBySym[sym]?.get(finalDate);
    const exitPx = idx !== undefined ? seriesBySym[sym][idx].bar.close : pos.entry_price;
    const gross = (exitPx - pos.entry_price) * pos.qty;
    const ch = computeZerodhaCncCharges(pos.entry_price, exitPx, pos.qty, costMultiplier);
    const net = gross - ch.total;
    cash += pos.qty * exitPx - ch.total;
    closedTrades.push({ symbol: sym, entry_date: pos.entry_date, exit_date: finalDate, net_pnl_inr: net, hold_days: pos.hold_days });
  }

  const activeSessions = n - activeStartIdx;
  const years = Math.max(activeSessions / 252, 0.1);
  const netTotal = closedTrades.reduce((a, t) => a + t.net_pnl_inr, 0);
  const stcgPnl = closedTrades.filter((t) => t.hold_days < 252).reduce((a, t) => a + t.net_pnl_inr, 0);
  const stcgTax = Math.max(0, stcgPnl) * 0.2;
  const preTaxCagr = (Math.pow(Math.max(1, capitalInr + netTotal) / capitalInr, 1 / years) - 1) * 100;
  const postTaxCagr = (Math.pow(Math.max(1, capitalInr + netTotal - stcgTax) / capitalInr, 1 / years) - 1) * 100;

  let ewPeak = mktLevel[activeStartIdx];
  let ewDd = 0;
  for (let dIdx = activeStartIdx; dIdx < n; dIdx += 1) {
    if (mktLevel[dIdx] > ewPeak) ewPeak = mktLevel[dIdx];
    const dd = ((ewPeak - mktLevel[dIdx]) / ewPeak) * 100;
    if (dd > ewDd) ewDd = dd;
  }
  const ewCagr = (Math.pow(mktLevel[n - 1] / mktLevel[activeStartIdx], 1 / years) - 1) * 100;

  const grossWin = closedTrades.filter((t) => t.net_pnl_inr > 0).reduce((a, t) => a + t.net_pnl_inr, 0);
  const grossLoss = closedTrades.filter((t) => t.net_pnl_inr <= 0).reduce((a, t) => a + Math.abs(t.net_pnl_inr), 0);
  const pf = grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? 99 : 0);
  const calmar = maxDdPct > 0 ? +(postTaxCagr / maxDdPct).toFixed(2) : 0;

  return {
    universe_mode: universeMode,
    date_range: `${dates[activeStartIdx]} → ${finalDate}`,
    sessions: activeSessions,
    trades: closedTrades.length,
    non_current_picks: nonCurrentPicks,
    cash_days_pct: +((cashDays / activeSessions) * 100).toFixed(1),
    pre_tax_cagr_pct: +preTaxCagr.toFixed(2),
    post_tax_cagr_pct: +postTaxCagr.toFixed(2),
    max_dd_pct: +maxDdPct.toFixed(2),
    pf: +pf.toFixed(2),
    calmar,
    ew_cagr_pct: +ewCagr.toFixed(2),
    ew_dd_pct: +ewDd.toFixed(2),
    alpha_post_tax_pct: +(postTaxCagr - ewCagr).toFixed(2),
    unrecoverable_fallback: {
      policy: missingMemberPolicy,
      annual_drag_pct: unrecoverableAnnualDragPct,
      missing_symbols_count: missingSymbolsSeen.size,
      avg_missing_members_per_day: +(missingMemberDays / Math.max(1, activeSessions)).toFixed(2),
      avg_missing_weight_pct: +(missingWeightPctSum / Math.max(1, activeSessions)).toFixed(2),
    },
    closed_trades: closedTrades,
    equity_curve: equityCurve,
  };
}
