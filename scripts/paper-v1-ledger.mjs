#!/usr/bin/env node
/**
 * Append-Only Concurrent Dual-Ledger CLI for paper-v1-k4-3l
 * Runs Gate ON (paper-v1/ledger.jsonl) and Gate OFF (paper-v1-gate-off/ledger.jsonl)
 * concurrently at INR 3,00,000 notional on identical NIFTY 500 data.
 *
 * Usage:
 *   node scripts/paper-v1-ledger.mjs                              # verify both ledgers
 *   node scripts/paper-v1-ledger.mjs --emit-signal                # emit signal to both arms
 *   node scripts/paper-v1-ledger.mjs --arm=gate_off --emit-signal # emit to single arm
 *   node scripts/paper-v1-ledger.mjs --record-fill='{"CUPID":472}'# record fills to both arms
 */

import {
  emitDualPaperSignals,
  getPaperComparisonSummary,
  loadNifty500Candles,
  recordDualPaperFills,
} from '../server/paperLedger.mjs';

const args = process.argv.slice(2);
const armArg = args.find((a) => a.startsWith('--arm='))?.slice('--arm='.length) || 'both';
const arms = armArg === 'both' ? ['gate_on', 'gate_off'] : [armArg];

if (args.includes('--emit-signal')) {
  const candlesMap = loadNifty500Candles();
  const res = emitDualPaperSignals(candlesMap, { arms });
  for (const [arm, info] of Object.entries(res)) {
    console.log(`[${arm}] Appended seq=${info.seq} (${info.event_type}) -> ${info.ledger_path}`);
    console.log(`  Selected: ${info.snapshot.selected.map((s) => `${s.symbol}@~${s.signal_close_inr}`).join(', ') || '(CASH)'}`);
  }
} else if (args.some((a) => a.startsWith('--record-fill='))) {
  const rawJson = args.find((a) => a.startsWith('--record-fill=')).slice('--record-fill='.length);
  const fillsMap = JSON.parse(rawJson);
  const candlesMap = loadNifty500Candles();
  const res = recordDualPaperFills(candlesMap, fillsMap, { arms });
  for (const [arm, info] of Object.entries(res)) {
    console.log(`[${arm}] Appended seq=${info.seq} (NEXT_OPEN_FILL_RECORDED) -> ${info.ledger_path} (${info.fills.length} fills)`);
  }
} else {
  const summary = getPaperComparisonSummary();
  console.log(`Paper comparison OK=${summary.ok} | engine=${summary.frozen_engine_ok} | shared_dates=${summary.shared_signal_dates} | divergent=${summary.divergent_signals}`);
  console.log(`  gate_on : events=${summary.gate_on.event_count} latest=${summary.gate_on.last_event_type} deployed=${summary.gate_on.deployed_inr}`);
  console.log(`  gate_off: events=${summary.gate_off.event_count} latest=${summary.gate_off.last_event_type} deployed=${summary.gate_off.deployed_inr}`);
}
