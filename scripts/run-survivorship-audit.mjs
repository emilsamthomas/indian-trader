import fs from 'fs';
import path from 'path';
import { loadPitCandles, runUniverseModeBacktest } from '../server/survivorshipUniverse.mjs';

const rawList = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'trader-in', 'nifty500_symbols.json'), 'utf8'));
const currentSymbols = (Array.isArray(rawList) ? rawList : rawList.symbols || [])
  .map((s) => (typeof s === 'string' ? s : s.symbol))
  .filter(Boolean);
const pitJson = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'trader-in', 'nifty500_pit_changes.json'), 'utf8'));
const candles5y = loadPitCandles();

console.log('Loaded 5Y candles (current + demoted PIT):', Object.keys(candles5y).length, '| Reconstitutions:', pitJson.reconstitutions.length);

const grid = [
  { label: 'K=4  INR 3L',  k: 4,  cap: 300000 },
  { label: 'K=4  INR 10L', k: 4,  cap: 1000000 },
  { label: 'K=10 INR 3L',  k: 10, cap: 300000 },
  { label: 'K=10 INR 10L', k: 10, cap: 1000000 },
];

console.log('\n=== FULL-WINDOW PIT (2022-09-29 -> 2026-12-11, ADV20 >= 25 Cr): GATE ON vs GATE OFF ===');
for (const g of grid) {
  const on = runUniverseModeBacktest({ candlesMap: candles5y, currentSymbols, reconstitutions: pitJson.reconstitutions, universeMode: 'point_in_time', startDate: null, capitalInr: g.cap, topK: g.k, minAdv20Inr: 25e7, useMarket200DmaCashGate: true });
  const off = runUniverseModeBacktest({ candlesMap: candles5y, currentSymbols, reconstitutions: pitJson.reconstitutions, universeMode: 'point_in_time', startDate: null, capitalInr: g.cap, topK: g.k, minAdv20Inr: 25e7, useMarket200DmaCashGate: false });
  console.log(g.label, '| ON:', { cagr: on.post_tax_cagr_pct, alpha: on.alpha_post_tax_pct, dd: on.max_dd_pct, pf: on.pf, calmar: on.calmar, trades: on.trades }, '| OFF:', { cagr: off.post_tax_cagr_pct, alpha: off.alpha_post_tax_pct, dd: off.max_dd_pct, pf: off.pf, calmar: off.calmar, trades: off.trades });
}
