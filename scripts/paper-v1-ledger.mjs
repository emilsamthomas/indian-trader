#!/usr/bin/env node
/**
 * Append-Only Forward Paper-Test Ledger for paper-v1-k4-3l
 * Spec: ₹3,00,000 | K=4 (₹75,000/slot) | Plain 12M | Market 200-DMA Cash Gate ON
 *       ADV20 >= ₹25 Cr | ₹20-₹50,000 | Next-Session Open Fills | 2x Zerodha CNC Cost + 20% STCG
 *
 * Writes strictly with O_APPEND to trader-in/state/paper-v1/ledger.jsonl (1 JSONL line per event,
 * monotonic seq). Verifies server/cncSwingEngine.mjs SHA-256 matches frozen tag paper-v1-k4-3l.
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import { computeZerodhaCncCharges } from '../server/cncSwingEngine.mjs';

const FROZEN_TAG = 'paper-v1-k4-3l';
const FROZEN_ENGINE_SHA256 = 'acaf5030c382ed6ebf605cb97de88861c04afe3ca88144b4d69f4d37fce4860d';
const LEDGER_DIR = path.join(process.cwd(), 'trader-in', 'state', 'paper-v1');
const LEDGER_PATH = path.join(LEDGER_DIR, 'ledger.jsonl');
const HISTORY_DIR = path.join(process.cwd(), 'trader-in', 'history_500');

const SPEC = {
  capital_inr: 300000,
  top_k: 4,
  slot_budget_inr: 75000,
  ranking_mode: 'plain_12m',
  rebalance_days: 21,
  lookback_days: 252,
  min_adv20_cr: 25,
  min_price_inr: 20,
  max_price_inr: 50000,
  market_200dma_cash_gate: true,
  execution_mode: 'next_open',
  cost_multiplier: 2.0,
  stcg_rate_pct: 20,
};

function assertFrozenEngine() {
  const enginePath = path.join(process.cwd(), 'server', 'cncSwingEngine.mjs');
  const actual = crypto.createHash('sha256').update(fs.readFileSync(enginePath)).digest('hex');
  if (actual !== FROZEN_ENGINE_SHA256) {
    throw new Error(
      `ENGINE_FREEZE_VIOLATION: server/cncSwingEngine.mjs SHA-256 (${actual}) !== frozen ${FROZEN_TAG} (${FROZEN_ENGINE_SHA256}). Refusing to write ledger.`
    );
  }
  return actual;
}

function readAndVerifyLedger() {
  if (!fs.existsSync(LEDGER_PATH)) return [];
  const raw = fs.readFileSync(LEDGER_PATH, 'utf8').split(/\r?\n/).filter(Boolean);
  const rows = [];
  for (let i = 0; i < raw.length; i++) {
    let parsed;
    try {
      parsed = JSON.parse(raw[i]);
    } catch (e) {
      throw new Error(`LEDGER_CORRUPT at line ${i + 1}: ${e.message}`);
    }
    const expectedSeq = i + 1;
    if (parsed.seq !== expectedSeq) {
      throw new Error(`LEDGER_SEQ_GAP at line ${i + 1}: expected seq=${expectedSeq}, got seq=${parsed.seq}`);
    }
    rows.push(parsed);
  }
  return rows;
}

function appendLedgerEvent(eventObj) {
  fs.mkdirSync(LEDGER_DIR, { recursive: true });
  const existing = readAndVerifyLedger();
  const nextSeq = existing.length + 1;
  const line = JSON.stringify({ seq: nextSeq, recorded_at: new Date().toISOString(), tag: FROZEN_TAG, ...eventObj }) + '\n';
  const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT;
  const fd = fs.openSync(LEDGER_PATH, flags, 0o600);
  try {
    fs.writeSync(fd, line, null, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return nextSeq;
}

function loadNifty500() {
  const files = fs.readdirSync(HISTORY_DIR).filter((f) => f.endsWith('_1d.json.gz'));
  const candlesMap = {};
  for (const f of files) {
    const sym = f.replace('_1d.json.gz', '');
    const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(HISTORY_DIR, f))).toString('utf8'));
    const rawBars = Array.isArray(raw) ? raw : (raw.candles || raw.bars || []);
    const bars = rawBars.map((b) => {
      const ts = Array.isArray(b) ? b[0] : (b.ts ?? b.timestamp ?? b.t);
      const ms = Number(ts) > 1e11 ? Number(ts) : Number(ts) * 1000;
      const date = new Date(ms + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
      return Array.isArray(b)
        ? { ts, date, open: Number(b[1]), high: Number(b[2]), low: Number(b[3]), close: Number(b[4]), volume: Number(b[5] || 0) }
        : { ts, date: b.date || date, open: Number(b.open), high: Number(b.high), low: Number(b.low), close: Number(b.close), volume: Number(b.volume || 0) };
    }).filter((b) => Number.isFinite(b.close) && b.close > 0);
    if (bars.length >= 220) candlesMap[sym] = bars;
  }
  return candlesMap;
}

function computeMarketGate(candlesMap) {
  const dateIndexBySym = {};
  const allDatesSet = new Set();
  for (const [sym, bars] of Object.entries(candlesMap)) {
    const m = new Map();
    bars.forEach((b, i) => { m.set(b.date, i); allDatesSet.add(b.date); });
    dateIndexBySym[sym] = m;
  }
  const dates = [...allDatesSet].sort();
  const n = dates.length;
  const mktLevel = Array(n).fill(100);
  for (let dIdx = 1; dIdx < n; dIdx++) {
    const today = dates[dIdx];
    let sumR = 0, cnt = 0;
    for (const [sym, bars] of Object.entries(candlesMap)) {
      const idx = dateIndexBySym[sym]?.get(today);
      if (idx !== undefined && idx >= 1 && bars[idx - 1].close > 0) {
        sumR += (bars[idx].close - bars[idx - 1].close) / bars[idx - 1].close;
        cnt++;
      }
    }
    mktLevel[dIdx] = mktLevel[dIdx - 1] * (1 + (cnt > 0 ? sumR / cnt : 0));
  }
  let sum200 = 0;
  for (let dIdx = n - 200; dIdx < n; dIdx++) sum200 += mktLevel[dIdx];
  const sma200 = sum200 / 200;
  const lastLevel = mktLevel[n - 1];
  const distPct = ((lastLevel / sma200) - 1) * 100;
  return {
    as_of_date: dates[n - 1],
    universe_count: Object.keys(candlesMap).length,
    on: lastLevel >= sma200,
    ew_500_level: +lastLevel.toFixed(4),
    ew_500_sma200: +sma200.toFixed(4),
    distance_pct: +distPct.toFixed(2),
  };
}

function corr(a, b) {
  const m = Math.min(a.length, b.length);
  let ma = 0, mb = 0;
  for (let i = 0; i < m; i++) { ma += a[i]; mb += b[i]; }
  ma /= m; mb /= m;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < m; i++) {
    const xa = a[i] - ma, xb = b[i] - mb;
    num += xa * xb; da += xa * xa; db += xb * xb;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

function evaluateSnapshot(candlesMap) {
  const gate = computeMarketGate(candlesMap);
  const eligible = [];
  const rejectedAdvFloor = [];
  const rejectedPriceBound = [];

  for (const [sym, bars] of Object.entries(candlesMap)) {
    const n = bars.length;
    if (n < 253) continue;
    const close = bars[n - 1].close;
    let s200 = 0;
    for (let i = n - 200; i < n; i++) s200 += bars[i].close;
    const sma200 = s200 / 200;
    if (close <= sma200) continue;

    const retLb = (close - bars[n - 1 - 252].close) / bars[n - 1 - 252].close;
    if (retLb <= 0) continue;

    let sumSq = 0;
    const rets60 = [];
    for (let i = n - 60; i < n; i++) {
      const r = (bars[i].close - bars[i - 1].close) / bars[i - 1].close;
      sumSq += r * r;
      rets60.push(r);
    }
    const vol = Math.sqrt(sumSq / 60) || 0.015;
    const score = +(retLb / vol).toFixed(2);

    let sAdv = 0;
    for (let i = n - 20; i < n; i++) sAdv += bars[i].close * bars[i].volume;
    const adv20Cr = +(sAdv / 20 / 1e7).toFixed(2);
    const qty = Math.floor(SPEC.slot_budget_inr / close);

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

    if (close < SPEC.min_price_inr || close > SPEC.max_price_inr) {
      rejectedPriceBound.push({ ...row, reason: 'PRICE_BOUND', rets60: undefined });
      continue;
    }
    if (adv20Cr < SPEC.min_adv20_cr) {
      rejectedAdvFloor.push({ ...row, reason: 'ADV20_BELOW_25CR', rets60: undefined });
      continue;
    }
    eligible.push(row);
  }

  eligible.sort((a, b) => b.score - a.score);
  rejectedAdvFloor.sort((a, b) => b.score - a.score);
  rejectedPriceBound.sort((a, b) => b.score - a.score);

  const topKRaw = gate.on ? eligible.slice(0, SPEC.top_k) : [];
  const selected = topKRaw.filter((r) => r.affordable).map(({ rets60, ...rest }) => ({
    ...rest,
    fill_status: 'PENDING_NEXT_OPEN',
  }));
  const rejectedUnaffordable = topKRaw.filter((r) => !r.affordable).map(({ rets60, ...rest }) => ({
    ...rest,
    reason: 'UNAFFORDABLE_SLOT_BUDGET',
  }));
  const runnerUpRanked = eligible.slice(SPEC.top_k, SPEC.top_k + 6).map(({ rets60, ...rest }, idx) => ({
    rank: SPEC.top_k + idx + 1,
    ...rest,
    reason: 'RANK_OUTSIDE_TOP_K',
  }));

  const pairs = [];
  for (let i = 0; i < topKRaw.length; i++) {
    for (let j = i + 1; j < topKRaw.length; j++) {
      pairs.push({
        pair: `${topKRaw[i].symbol}-${topKRaw[j].symbol}`,
        corr: +corr(topKRaw[i].rets60, topKRaw[j].rets60).toFixed(3),
      });
    }
  }
  const avgCorr = pairs.length ? pairs.reduce((a, p) => a + p.corr, 0) / pairs.length : null;
  const effBets = avgCorr !== null ? +(topKRaw.length / (1 + (topKRaw.length - 1) * Math.max(0, avgCorr))).toFixed(2) : 0;

  return {
    gate,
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

const args = process.argv.slice(2);
const engineSha = assertFrozenEngine();
const candlesMap = loadNifty500();

if (args.includes('--emit-signal')) {
  const snap = evaluateSnapshot(candlesMap);
  const seq = appendLedgerEvent({
    event_type: snap.gate.on ? 'SIGNAL_PENDING_NEXT_OPEN' : 'GATE_OFF_CASH_SIGNAL',
    engine_sha256: engineSha,
    spec: SPEC,
    gate: snap.gate,
    eligible_count: snap.eligible_count,
    selected: snap.selected,
    rejected_candidates: snap.rejected_candidates,
    diversification_60d: snap.diversification_60d,
    fill_note: 'Awaiting actual next-session OPEN prices; entries are NOT marked to signal-bar close.',
  });
  console.log(`Appended seq=${seq} (${snap.gate.on ? 'SIGNAL_PENDING_NEXT_OPEN' : 'GATE_OFF_CASH_SIGNAL'}) to ${LEDGER_PATH}`);
  console.log('Gate:', JSON.stringify(snap.gate));
  console.log('Selected:', snap.selected.map((s) => `${s.symbol}@~${s.signal_close_inr} (ADV ${s.adv20_cr}Cr)`).join(', '));
  console.log('Rejected (unaffordable):', snap.rejected_candidates.unaffordable.length, '| Rejected (ADV<25Cr top):', snap.rejected_candidates.adv_below_25cr_top10.slice(0, 3).map((r) => `${r.symbol}(${r.adv20_cr}Cr,score=${r.score})`).join(', '));
} else if (args.some((a) => a.startsWith('--record-fill='))) {
  const rawJson = args.find((a) => a.startsWith('--record-fill=')).slice('--record-fill='.length);
  const fillsMap = JSON.parse(rawJson); // { SYMBOL: actualOpenPrice }
  const snap = evaluateSnapshot(candlesMap);
  const lastSignal = [...readAndVerifyLedger()].reverse().find((r) => r.event_type === 'SIGNAL_PENDING_NEXT_OPEN');
  const signalCloseBySym = Object.fromEntries((lastSignal?.selected || []).map((s) => [s.symbol, s.signal_close_inr]));
  const fills = Object.entries(fillsMap).map(([sym, openPx]) => {
    const px = Number(openPx);
    const sigClose = signalCloseBySym[sym] ?? null;
    const openGapPct = sigClose ? +(((px - sigClose) / sigClose) * 100).toFixed(2) : null;
    const qty = Math.floor(SPEC.slot_budget_inr / px);
    const notional = +(qty * px).toFixed(2);
    const slotDriftPct = +(((notional - SPEC.slot_budget_inr) / SPEC.slot_budget_inr) * 100).toFixed(2);
    const estRoundTrip2x = qty > 0 ? computeZerodhaCncCharges(px, px, qty, SPEC.cost_multiplier) : { total: 0 };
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
  const seq = appendLedgerEvent({
    event_type: 'NEXT_OPEN_FILL_RECORDED',
    engine_sha256: engineSha,
    spec: SPEC,
    gate: snap.gate,
    fills,
  });
  console.log(`Appended seq=${seq} (NEXT_OPEN_FILL_RECORDED) to ${LEDGER_PATH}`);
  for (const f of fills) {
    console.log(
      `  ${f.symbol.padEnd(12)} open=₹${f.actual_open_fill_inr} (gap=${f.open_gap_pct ?? 'n/a'}%) qty=${f.qty} notional=₹${f.notional_inr} drift=${f.slot_drift_pct}%${f.gap_exceeded_slot ? ' [GAP_EXCEEDED_SLOT]' : ''}`
    );
  }
} else {
  const rows = readAndVerifyLedger();
  console.log(`Ledger verified (${rows.length} events, monotonic seq OK, frozen engine SHA OK): ${LEDGER_PATH}`);
}
