import fs from 'fs';
import path from 'path';
import { loadPitCandles, runUniverseModeBacktest } from '../server/survivorshipUniverse.mjs';

const rawList = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'trader-in', 'nifty500_symbols.json'), 'utf8'));
const currentSymbols = (Array.isArray(rawList) ? rawList : rawList.symbols || []).map(s => typeof s === 'string' ? s : s.symbol).filter(Boolean);
const pitJson = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'trader-in', 'nifty500_pit_changes.json'), 'utf8'));
const candlesMap = loadPitCandles();
console.log('Loaded total candles (current + demoted PIT):', Object.keys(candlesMap).length, '| Reconstitutions:', pitJson.reconstitutions.length);

const configs = [
  { name: 'K=4  3L ADV>=25Cr Gate ON  (PIT window 2023-09-29..)', startDate: '2023-09-29', cap: 300000, k: 4, adv: 25e7, gate: true },
  { name: 'K=4  3L ADV>=25Cr Gate OFF (PIT window 2023-09-29..)', startDate: '2023-09-29', cap: 300000, k: 4, adv: 25e7, gate: false },
  { name: 'K=10 10L ADV>=25Cr Gate ON (PIT window 2023-09-29..)', startDate: '2023-09-29', cap: 1000000, k: 10, adv: 25e7, gate: true },
  { name: 'K=10 10L ADV>=5Cr  Gate ON (PIT window 2023-09-29..)', startDate: '2023-09-29', cap: 1000000, k: 10, adv: 5e7, gate: true },
  { name: 'K=4  3L ADV>=25Cr Gate ON  (Full 5Y 2022-09-30..)',    startDate: null,         cap: 300000, k: 4, adv: 25e7, gate: true },
  { name: 'K=10 10L ADV>=25Cr Gate ON (Full 5Y 2022-09-30..)',   startDate: null,         cap: 1000000, k: 10, adv: 25e7, gate: true },
];

for (const c of configs) {
  const curr = runUniverseModeBacktest({ candlesMap, currentSymbols, reconstitutions: pitJson.reconstitutions, universeMode: 'current_survivors', startDate: c.startDate, capitalInr: c.cap, topK: c.k, minAdv20Inr: c.adv, useMarket200DmaCashGate: c.gate });
  const pit  = runUniverseModeBacktest({ candlesMap, currentSymbols, reconstitutions: pitJson.reconstitutions, universeMode: 'point_in_time',     startDate: c.startDate, capitalInr: c.cap, topK: c.k, minAdv20Inr: c.adv, useMarket200DmaCashGate: c.gate });
  console.log('\n--- ' + c.name + ' ---');
  console.log('  CURRENT:', { range: curr.date_range, trades: curr.trades, postTaxCagr: curr.post_tax_cagr_pct, ewCagr: curr.ew_cagr_pct, alpha: curr.alpha_post_tax_pct, dd: curr.max_dd_pct, pf: curr.pf });
  console.log('  PIT    :', { range: pit.date_range,  trades: pit.trades,  postTaxCagr: pit.post_tax_cagr_pct,  ewCagr: pit.ew_cagr_pct,  alpha: pit.alpha_post_tax_pct,  dd: pit.max_dd_pct,  pf: pit.pf, nonCurrentPicks: pit.non_current_picks });
  console.log('  DELTA (PIT - CURR):', {
    cagrDelta: +(pit.post_tax_cagr_pct - curr.post_tax_cagr_pct).toFixed(2),
    ewDelta: +(pit.ew_cagr_pct - curr.ew_cagr_pct).toFixed(2),
    alphaDelta: +(pit.alpha_post_tax_pct - curr.alpha_post_tax_pct).toFixed(2),
    ddDelta: +(pit.max_dd_pct - curr.max_dd_pct).toFixed(2),
  });
}
