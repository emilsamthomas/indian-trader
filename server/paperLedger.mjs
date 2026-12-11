/**
 * Concurrent Dual-Ledger Forward Paper Engine (Gate ON vs. Gate OFF)
 * Spec: INR 3,00,000 | K=4 (INR 75,000/slot) | Plain 12M | ADV20 >= INR 25 Cr
 *       Next-Session Open Fills | 2x Zerodha CNC Cost + 20% STCG
 *
 * Writes strictly with O_APPEND to:
 *   - Gate ON : <stateDir>/paper-v1/ledger.jsonl
 *   - Gate OFF: <stateDir>/paper-v1-gate-off/ledger.jsonl
 *
 * Does NOT modify frozen server/cncSwingEngine.mjs (tag paper-v1-k4-3l).
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import { computeZerodhaCncCharges } from './cncSwingEngine.mjs';

export const FROZEN_TAG = 'paper-v1-k4-3l';
export const FROZEN_ENGINE_SHA256 = 'acaf5030c382ed6ebf605cb97de88861c04afe3ca88144b4d69f4d37fce4860d';

export const BASE_SPEC = {
  capital_inr: 300000,
  top_k: 4,
  slot_budget_inr: 75000,
  ranking_mode: 'plain_12m',
  rebalance_days: 21,
  lookback_days: 252,
  min_adv20_cr: 25,
  min_price_inr: 20,
  max_price_inr: 50000,
  execution_mode: 'next_open',
  cost_multiplier: 2.0,
  stcg_rate_pct: 20,
};

export function getStateRoot(stateDirOverride = null) {
  if (stateDirOverride) return stateDirOverride;
  const dataDir = process.env.TRADER_DATA_DIR || path.join(process.cwd(), 'trader-in');
  return path.join(dataDir, 'state');
}

export function getLedgerPaths(stateDirOverride = null) {
  const root = getStateRoot(stateDirOverride);
  return {
    gate_on: path.join(root, 'paper-v1', 'ledger.jsonl'),
    gate_off: path.join(root, 'paper-v1-gate-off', 'ledger.jsonl'),
  };
}

export function assertFrozenEngine() {
  const enginePath = path.join(process.cwd(), 'server', 'cncSwingEngine.mjs');
  const actual = crypto.createHash('sha256').update(fs.readFileSync(enginePath)).digest('hex');
  if (actual !== FROZEN_ENGINE_SHA256) {
    throw new Error(
      `ENGINE_FREEZE_VIOLATION: server/cncSwingEngine.mjs SHA-256 (${actual}) !== frozen ${FROZEN_TAG} (${FROZEN_ENGINE_SHA256}). Refusing to write ledger.`
    );
  }
  return actual;
}

export function readAndVerifyLedger(ledgerPath) {
  if (!fs.existsSync(ledgerPath)) return [];
  const raw = fs.readFileSync(ledgerPath, 'utf8').split(/\r?\n/).filter(Boolean);
  const rows = [];
  for (let i = 0; i < raw.length; i += 1) {
    let parsed;
    try {
      parsed = JSON.parse(raw[i]);
    } catch (e) {
      throw new Error(`LEDGER_CORRUPT at ${ledgerPath} line ${i + 1}: ${e.message}`);
    }
    const expectedSeq = i + 1;
    if (parsed.seq !== expectedSeq) {
      throw new Error(`LEDGER_SEQ_GAP at ${ledgerPath} line ${i + 1}: expected seq=${expectedSeq}, got seq=${parsed.seq}`);
    }
    rows.push(parsed);
  }
  return rows;
}

export function appendLedgerEvent(ledgerPath, eventObj) {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  const existing = readAndVerifyLedger(ledgerPath);
  const nextSeq = existing.length + 1;
  const line =
    JSON.stringify({
      seq: nextSeq,
      recorded_at: new Date().toISOString(),
      tag: FROZEN_TAG,
      ...eventObj,
    }) + '\n';
  const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT;
  const fd = fs.openSync(ledgerPath, flags, 0o600);
  try {
    fs.writeSync(fd, line, null, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return nextSeq;
}

export function loadNifty500Candles(historyDir = path.join(process.cwd(), 'trader-in', 'history_500')) {
  const files = fs.readdirSync(historyDir).filter((f) => f.endsWith('_1d.json.gz'));
  const candlesMap = {};
  for (const f of files) {
    const sym = f.replace('_1d.json.gz', '');
    const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(historyDir, f))).toString('utf8'));
    const rawBars = Array.isArray(raw) ? raw : raw.candles || raw.bars || [];
    const bars = rawBars
      .map((b) => {
        const ts = Array.isArray(b) ? b[0] : (b.ts ?? b.timestamp ?? b.t);
        const ms = Number(ts) > 1e11 ? Number(ts) : Number(ts) * 1000;
        const date = new Date(ms + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
        return Array.isArray(b)
          ? { ts, date, open: Number(b[1]), high: Number(b[2]), low: Number(b[3]), close: Number(b[4]), volume: Number(b[5] || 0) }
          : { ts, date: b.date || date, open: Number(b.open), high: Number(b.high), low: Number(b.low), close: Number(b.close), volume: Number(b.volume || 0) };
      })
      .filter((b) => Number.isFinite(b.close) && b.close > 0);
    if (bars.length >= 220) candlesMap[sym] = bars;
  }
  return candlesMap;
}

export function computeMarketGate(candlesMap) {
  const dateIndexBySym = {};
  const allDatesSet = new Set();
  for (const [sym, bars] of Object.entries(candlesMap)) {
    const m = new Map();
    bars.forEach((b, i) => {
      m.set(b.date, i);
      allDatesSet.add(b.date);
    });
    dateIndexBySym[sym] = m;
  }
  const dates = [...allDatesSet].sort();
  const n = dates.length;
  const mktLevel = Array.from({ length: n }, () => 100);
  for (let dIdx = 1; dIdx < n; dIdx += 1) {
    const today = dates[dIdx];
    let sumR = 0;
    let cnt = 0;
    for (const [sym, bars] of Object.entries(candlesMap)) {
      const idx = dateIndexBySym[sym]?.get(today);
      if (idx !== undefined && idx >= 1 && bars[idx - 1].close > 0) {
        sumR += (bars[idx].close - bars[idx - 1].close) / bars[idx - 1].close;
        cnt += 1;
      }
    }
    mktLevel[dIdx] = mktLevel[dIdx - 1] * (1 + (cnt > 0 ? sumR / cnt : 0));
  }
  const winStart = Math.max(0, n - 200);
  let sum200 = 0;
  for (let dIdx = winStart; dIdx < n; dIdx += 1) sum200 += mktLevel[dIdx];
  const sma200 = sum200 / Math.max(1, n - winStart);
  const lastLevel = mktLevel[n - 1] || 100;
  const distPct = sma200 > 0 ? (lastLevel / sma200 - 1) * 100 : 0;
  return {
    as_of_date: dates[n - 1] || null,
    universe_count: Object.keys(candlesMap).length,
    on: lastLevel >= sma200,
    ew_500_level: +lastLevel.toFixed(4),
    ew_500_sma200: +sma200.toFixed(4),
    distance_pct: +distPct.toFixed(2),
  };
}

function corr(a, b) {
  const m = Math.min(a.length, b.length);
  if (m === 0) return 0;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < m; i += 1) {
    ma += a[i];
    mb += b[i];
  }
  ma /= m;
  mb /= m;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < m; i += 1) {
    const xa = a[i] - ma;
    const xb = b[i] - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

export function evaluatePaperSnapshot(candlesMap, { useMarket200DmaCashGate = true, specOverrides = {} } = {}) {
  const spec = { ...BASE_SPEC, ...specOverrides, market_200dma_cash_gate: useMarket200DmaCashGate };
  const gate = computeMarketGate(candlesMap);
  const eligible = [];
  const rejectedAdvFloor = [];
  const rejectedPriceBound = [];

  for (const [sym, bars] of Object.entries(candlesMap)) {
    const n = bars.length;
    if (n < spec.lookback_days + 1) continue;
    const close = bars[n - 1].close;
    let s200 = 0;
    for (let i = n - 200; i < n; i += 1) s200 += bars[i].close;
    const sma200 = s200 / 200;
    if (close <= sma200) continue;

    const pastClose = bars[n - 1 - spec.lookback_days].close;
    if (!pastClose || pastClose <= 0) continue;
    const retLb = (close - pastClose) / pastClose;
    if (retLb <= 0) continue;

    let sumSq = 0;
    const rets60 = [];
    for (let i = n - 60; i < n; i += 1) {
      const r = (bars[i].close - bars[i - 1].close) / bars[i - 1].close;
      sumSq += r * r;
      rets60.push(r);
    }
    const vol = Math.sqrt(sumSq / 60) || 0.015;
    const score = +(retLb / vol).toFixed(2);

    let sAdv = 0;
    for (let i = n - 20; i < n; i += 1) sAdv += bars[i].close * bars[i].volume;
    const adv20Cr = +(sAdv / 20 / 1e7).toFixed(2);
    const qty = Math.floor(spec.slot_budget_inr / close);

    const row = {
      symbol: sym,
      signal_close_inr: +close.toFixed(2),
      adv20_cr: adv20Cr,
      score,
      ret_12m_pct: +(retLb * 100).toFixed(1),
      est_qty_at_signal: qty,
      affordable: qty >= 1,
      rets60,
    };

    if (close < spec.min_price_inr || close > spec.max_price_inr) {
      rejectedPriceBound.push({ ...row, reason: 'PRICE_BOUND', rets60: undefined });
      continue;
    }
    if (adv20Cr < spec.min_adv20_cr) {
      rejectedAdvFloor.push({ ...row, reason: 'ADV20_BELOW_25CR', rets60: undefined });
      continue;
    }
    eligible.push(row);
  }

  eligible.sort((a, b) => b.score - a.score);
  rejectedAdvFloor.sort((a, b) => b.score - a.score);
  rejectedPriceBound.sort((a, b) => b.score - a.score);

  const gateAllowsEntries = !useMarket200DmaCashGate || gate.on;
  const topKRaw = gateAllowsEntries ? eligible.slice(0, spec.top_k) : [];
  const selected = topKRaw
    .filter((r) => r.affordable)
    .map(({ rets60: _unused, ...rest }) => ({
      ...rest,
      fill_status: 'PENDING_NEXT_OPEN',
    }));
  const rejectedUnaffordable = topKRaw
    .filter((r) => !r.affordable)
    .map(({ rets60: _unused, ...rest }) => ({
      ...rest,
      reason: 'UNAFFORDABLE_SLOT_BUDGET',
    }));
  const runnerUpRanked = eligible.slice(spec.top_k, spec.top_k + 6).map(({ rets60: _unused, ...rest }, idx) => ({
    rank: spec.top_k + idx + 1,
    ...rest,
    reason: 'RANK_OUTSIDE_TOP_K',
  }));

  const pairs = [];
  for (let i = 0; i < topKRaw.length; i += 1) {
    for (let j = i + 1; j < topKRaw.length; j += 1) {
      pairs.push({
        pair: `${topKRaw[i].symbol}-${topKRaw[j].symbol}`,
        corr: +corr(topKRaw[i].rets60, topKRaw[j].rets60).toFixed(3),
      });
    }
  }
  const avgCorr = pairs.length ? pairs.reduce((a, p) => a + p.corr, 0) / pairs.length : null;
  const effBets =
    avgCorr !== null ? +(topKRaw.length / (1 + (topKRaw.length - 1) * Math.max(0, avgCorr))).toFixed(2) : 0;

  return {
    spec,
    gate,
    gate_allows_entries: gateAllowsEntries,
    eligible_count: eligible.length,
    selected,
    rejected_candidates: {
      unaffordable: rejectedUnaffordable,
      adv_below_25cr_top10: rejectedAdvFloor.slice(0, 10),
      price_bound_top5: rejectedPriceBound.slice(0, 5),
      runner_up_ranked: runnerUpRanked,
    },
    diversification_60d: {
      pairwise: pairs,
      avg_pairwise_corr: avgCorr !== null ? +avgCorr.toFixed(3) : null,
      effective_independent_bets: effBets,
    },
  };
}

export function emitDualPaperSignals(
  candlesMap,
  { arms = ['gate_on', 'gate_off'], stateDir = null, specOverrides = {} } = {}
) {
  const engineSha = assertFrozenEngine();
  const paths = getLedgerPaths(stateDir);
  const out = {};

  for (const arm of arms) {
    const useGate = arm === 'gate_on';
    const snap = evaluatePaperSnapshot(candlesMap, { useMarket200DmaCashGate: useGate, specOverrides });
    const eventType = snap.gate_allows_entries ? 'SIGNAL_PENDING_NEXT_OPEN' : 'GATE_OFF_CASH_SIGNAL';
    const seq = appendLedgerEvent(paths[arm], {
      arm,
      event_type: eventType,
      engine_sha256: engineSha,
      spec: snap.spec,
      gate: snap.gate,
      eligible_count: snap.eligible_count,
      selected: snap.selected,
      rejected_candidates: snap.rejected_candidates,
      diversification_60d: snap.diversification_60d,
      fill_note: 'Awaiting actual next-session OPEN prices; entries are NOT marked to signal-bar close.',
    });
    out[arm] = { seq, event_type: eventType, ledger_path: paths[arm], snapshot: snap };
  }
  return out;
}

export function recordDualPaperFills(
  candlesMap,
  fillsMap,
  { arms = ['gate_on', 'gate_off'], stateDir = null, specOverrides = {} } = {}
) {
  const engineSha = assertFrozenEngine();
  const paths = getLedgerPaths(stateDir);
  const out = {};

  for (const arm of arms) {
    const useGate = arm === 'gate_on';
    const snap = evaluatePaperSnapshot(candlesMap, { useMarket200DmaCashGate: useGate, specOverrides });
    const existing = readAndVerifyLedger(paths[arm]);
    const lastSignal = [...existing].reverse().find((r) => r.event_type === 'SIGNAL_PENDING_NEXT_OPEN');
    const signalCloseBySym = Object.fromEntries((lastSignal?.selected || []).map((s) => [s.symbol, s.signal_close_inr]));
    const allowedSyms = lastSignal ? new Set((lastSignal.selected || []).map((s) => s.symbol)) : null;

    const fills = Object.entries(fillsMap)
      .filter(([sym]) => !allowedSyms || allowedSyms.has(sym))
      .map(([sym, openPx]) => {
        const px = Number(openPx);
        const sigClose = signalCloseBySym[sym] ?? null;
        const openGapPct = sigClose ? +(((px - sigClose) / sigClose) * 100).toFixed(2) : null;
        const qty = Math.floor(snap.spec.slot_budget_inr / px);
        const notional = +(qty * px).toFixed(2);
        const slotDriftPct = +(((notional - snap.spec.slot_budget_inr) / snap.spec.slot_budget_inr) * 100).toFixed(2);
        const estRoundTrip2x = qty > 0 ? computeZerodhaCncCharges(px, px, qty, snap.spec.cost_multiplier) : { total: 0 };
        return {
          symbol: sym,
          signal_close_inr: sigClose,
          actual_open_fill_inr: px,
          open_gap_pct: openGapPct,
          qty,
          notional_inr: notional,
          slot_drift_pct: slotDriftPct,
          gap_exceeded_slot: qty === 0,
          modeled_2x_charges_inr: estRoundTrip2x.total,
        };
      });

    const seq = appendLedgerEvent(paths[arm], {
      arm,
      event_type: 'NEXT_OPEN_FILL_RECORDED',
      engine_sha256: engineSha,
      spec: snap.spec,
      gate: snap.gate,
      fills,
    });
    out[arm] = { seq, event_type: 'NEXT_OPEN_FILL_RECORDED', ledger_path: paths[arm], fills };
  }
  return out;
}

function summarizeArm(arm, ledgerPath) {
  let rows = [];
  let integrityOk = true;
  let integrityError = null;
  try {
    rows = readAndVerifyLedger(ledgerPath);
  } catch (err) {
    integrityOk = false;
    integrityError = err.message;
  }

  const latest = rows[rows.length - 1] || null;
  const latestSignal = [...rows].reverse().find((r) => r.event_type === 'SIGNAL_PENDING_NEXT_OPEN' || r.event_type === 'GATE_OFF_CASH_SIGNAL') || null;
  const latestFill = [...rows].reverse().find((r) => r.event_type === 'NEXT_OPEN_FILL_RECORDED') || null;
  const spec = latest?.spec || { ...BASE_SPEC, market_200dma_cash_gate: arm === 'gate_on' };

  const activePositions = latestFill?.fills?.length
    ? latestFill.fills.map((f) => ({
        symbol: f.symbol,
        status: 'FILLED_NEXT_OPEN',
        price_inr: f.actual_open_fill_inr,
        qty: f.qty,
        notional_inr: f.notional_inr,
        open_gap_pct: f.open_gap_pct,
        slot_drift_pct: f.slot_drift_pct,
        modeled_2x_charges_inr: f.modeled_2x_charges_inr,
      }))
    : (latestSignal?.selected || []).map((s) => ({
        symbol: s.symbol,
        status: 'PENDING_NEXT_OPEN',
        price_inr: s.signal_close_inr,
        qty: s.est_qty_at_signal,
        notional_inr: +(s.est_qty_at_signal * s.signal_close_inr).toFixed(2),
        open_gap_pct: null,
        slot_drift_pct: +(((s.est_qty_at_signal * s.signal_close_inr - spec.slot_budget_inr) / spec.slot_budget_inr) * 100).toFixed(2),
        modeled_2x_charges_inr: null,
      }));

  const deployedInr = +activePositions.reduce((a, p) => a + (p.notional_inr || 0), 0).toFixed(2);
  const cashReserveInr = +Math.max(0, spec.capital_inr - deployedInr).toFixed(2);

  return {
    arm,
    label: arm === 'gate_on' ? 'Gate ON (200-DMA Cash Gate)' : 'Gate OFF (Always Invested)',
    market_200dma_cash_gate: arm === 'gate_on',
    ledger_exists: fs.existsSync(ledgerPath),
    integrity_ok: integrityOk,
    integrity_error: integrityError,
    event_count: rows.length,
    last_seq: latest?.seq ?? 0,
    last_recorded_at: latest?.recorded_at ?? null,
    last_event_type: latest?.event_type ?? null,
    as_of_date: latest?.gate?.as_of_date ?? null,
    capital_inr: spec.capital_inr,
    deployed_inr: deployedInr,
    cash_reserve_inr: cashReserveInr,
    cash_pct: spec.capital_inr > 0 ? +((cashReserveInr / spec.capital_inr) * 100).toFixed(1) : 100,
    effective_independent_bets: latestSignal?.diversification_60d?.effective_independent_bets ?? 0,
    avg_pairwise_corr: latestSignal?.diversification_60d?.avg_pairwise_corr ?? null,
    eligible_count: latestSignal?.eligible_count ?? 0,
    positions: activePositions,
    recent_events: rows.slice(-6).reverse().map((r) => ({
      seq: r.seq,
      recorded_at: r.recorded_at,
      event_type: r.event_type,
      as_of_date: r.gate?.as_of_date ?? null,
      symbols: (r.fills || r.selected || []).map((x) => x.symbol),
    })),
    _signalByDate: Object.fromEntries(
      rows
        .filter((r) => r.event_type === 'SIGNAL_PENDING_NEXT_OPEN' || r.event_type === 'GATE_OFF_CASH_SIGNAL')
        .map((r) => [r.gate?.as_of_date || String(r.seq), (r.selected || []).map((s) => s.symbol).sort().join(',')])
    ),
  };
}

export function getPaperComparisonSummary({ stateDir = null } = {}) {
  let frozenEngineOk = true;
  let engineSha = FROZEN_ENGINE_SHA256;
  try {
    engineSha = assertFrozenEngine();
  } catch {
    frozenEngineOk = false;
  }

  const paths = getLedgerPaths(stateDir);
  const on = summarizeArm('gate_on', paths.gate_on);
  const off = summarizeArm('gate_off', paths.gate_off);

  const sharedDates = Object.keys(on._signalByDate).filter((d) => d in off._signalByDate);
  let divergentSignals = 0;
  for (const d of sharedDates) {
    if (on._signalByDate[d] !== off._signalByDate[d]) divergentSignals += 1;
  }

  let latestGate = null;
  try {
    const onRows = readAndVerifyLedger(paths.gate_on);
    const offRows = readAndVerifyLedger(paths.gate_off);
    latestGate = onRows[onRows.length - 1]?.gate || offRows[offRows.length - 1]?.gate || null;
  } catch {
    latestGate = null;
  }

  const { _signalByDate: _onMap, ...gateOnClean } = on;
  const { _signalByDate: _offMap, ...gateOffClean } = off;

  return {
    ok: frozenEngineOk && gateOnClean.integrity_ok && gateOffClean.integrity_ok,
    tag: FROZEN_TAG,
    frozen_engine_ok: frozenEngineOk,
    engine_sha256: engineSha,
    notional_inr: BASE_SPEC.capital_inr,
    top_k: BASE_SPEC.top_k,
    min_adv20_cr: BASE_SPEC.min_adv20_cr,
    market_gate: latestGate,
    shared_signal_dates: sharedDates.length,
    divergent_signals: divergentSignals,
    gate_on: gateOnClean,
    gate_off: gateOffClean,
  };
}
