#!/usr/bin/env node
/**
 * Cloud MTM monitor for concurrent paper-v1-k4-3l ledgers (Gate ON vs Gate OFF).
 * Runs in GitHub Actions after NSE close (4:00 PM IST) with zero secrets required.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const cfgPath = path.join(process.cwd(), 'config', 'paper-v1-positions.json');
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));

const engineBytes = fs.readFileSync(path.join(process.cwd(), 'server', 'cncSwingEngine.mjs'));
const actualSha = crypto.createHash('sha256').update(engineBytes).digest('hex');
const engineOk = actualSha === cfg.frozen_engine_sha256;

async function fetchYahooLastClose(yahooSym) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?range=5d&interval=1d`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ThanvishPaperMonitor/1.0)' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${yahooSym}`);
  const data = await res.json();
  const result = data?.chart?.result?.[0];
  const meta = result?.meta || {};
  const closes = result?.indicators?.quote?.[0]?.close || [];
  const timestamps = result?.timestamp || [];
  let lastClose = meta.regularMarketPrice;
  let lastDate = null;
  for (let i = closes.length - 1; i >= 0; i -= 1) {
    if (Number.isFinite(closes[i])) {
      lastClose = closes[i];
      if (timestamps[i]) {
        lastDate = new Date(timestamps[i] * 1000).toISOString().slice(0, 10);
      }
      break;
    }
  }
  return { price: Number(lastClose), asOf: lastDate || new Date().toISOString().slice(0, 10) };
}

const allSymbols = new Set();
for (const arm of Object.values(cfg.arms)) {
  for (const p of arm.positions) allSymbols.add(p.symbol);
}

const quotes = {};
for (const sym of allSymbols) {
  try {
    quotes[sym] = await fetchYahooLastClose(`${sym}.NS`);
  } catch (err) {
    quotes[sym] = { price: null, asOf: null, error: err.message };
  }
}

let nifty = null;
try {
  nifty = await fetchYahooLastClose('^NSEI');
} catch {
  nifty = null;
}

const todayIso = new Date().toISOString().slice(0, 10);
const rebalanceDue = todayIso >= cfg.next_rebalance_target_date;

const lines = [];
lines.push(`## Paper-v1 Concurrent Monitor (${todayIso})`);
lines.push('');
lines.push(`- **Frozen Engine (server/cncSwingEngine.mjs):** ${engineOk ? 'VERIFIED OK' : 'MISMATCH!'} (${actualSha.slice(0, 12)})`);
lines.push(`- **Entry Date:** ${cfg.entry_date} | **Next Rebalance Target:** ${cfg.next_rebalance_target_date} (${rebalanceDue ? '**REBALANCE DUE**' : 'HOLD'})`);
if (nifty?.price) {
  lines.push(`- **NIFTY 50 (^NSEI):** ${nifty.price.toFixed(2)} (as of ${nifty.asOf})`);
}
lines.push('');

for (const arm of Object.values(cfg.arms)) {
  let equity = arm.cash_reserve_inr - arm.entry_charges_2x_inr;
  let costBasis = 0;
  lines.push(`### ${arm.label} (seq=${arm.seq})`);
  lines.push('| Symbol | Qty | Entry (INR) | Last (INR) | P&L (INR) | Return |');
  lines.push('| :--- | ---: | ---: | ---: | ---: | ---: |');
  for (const p of arm.positions) {
    const q = quotes[p.symbol];
    const last = Number.isFinite(q?.price) ? q.price : p.entry_open_inr;
    const cost = p.qty * p.entry_open_inr;
    const val = p.qty * last;
    const pnl = val - cost;
    const pct = cost > 0 ? (pnl / cost) * 100 : 0;
    costBasis += cost;
    equity += val;
    lines.push(
      `| ${p.symbol} | ${p.qty} | ${p.entry_open_inr.toFixed(2)} | ${last.toFixed(2)} | ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} | ${pct >= 0 ? '+' : ''}${pct.toFixed(2)}% |`
    );
  }
  const netPnl = equity - cfg.capital_inr;
  const netPct = (netPnl / cfg.capital_inr) * 100;
  lines.push('');
  lines.push(
    `**Net Equity (after 2x entry charges):** INR ${equity.toFixed(2)} (${netPnl >= 0 ? '+' : ''}${netPnl.toFixed(2)} / ${netPct >= 0 ? '+' : ''}${netPct.toFixed(2)}%) | Cost Basis: INR ${costBasis.toFixed(2)} | Cash: INR ${arm.cash_reserve_inr.toFixed(2)}`
  );
  lines.push('');
}

const report = lines.join('\n');
console.log(report);

if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + '\n', 'utf8');
}

if (!engineOk) {
  console.error('Frozen engine SHA-256 verification failed!');
  process.exit(1);
}
