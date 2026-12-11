import test from 'node:test';
import assert from 'node:assert/strict';
import { runCncMonthlyMomentumBacktest } from '../server/cncSwingEngine.mjs';

function buildSyntheticDailyCandles(totalDays = 290) {
  const alpha = [];
  const beta = [];
  const dates = [];
  // Deterministic weekday calendar starting 2024-01-01
  const cur = new Date('2024-01-01T03:45:00.000Z');
  while (dates.length < totalDays) {
    const dow = cur.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      dates.push(cur.toISOString());
    }
    cur.setUTCDate(cur.getUTCDate() + 1);
  }

  // activeStartIdx = 200, rebalanceDays = 21 -> first rebalance with idx >= 252 is dIdx = 263 (D)
  // next rebalance is dIdx = 284 (D2)
  const D = 263;
  const D2 = 284;

  for (let i = 0; i < totalDays; i += 1) {
    const ist = dates[i];
    const ts = Math.floor(new Date(ist).getTime() / 1000);

    // ALPHA trends steadily up from 100 -> 200 through D, gaps to 215 on D+1 open,
    // then breaks below 200-DMA on D2 (close = 100) and gaps to 92 on D2+1 open.
    let aOpen = 100 + (i * 100) / D;
    let aClose = aOpen;
    if (i === D) {
      aOpen = 199;
      aClose = 200;
    } else if (i === D + 1) {
      aOpen = 215;
      aClose = 216;
    } else if (i > D + 1 && i < D2) {
      aOpen = 216;
      aClose = 217;
    } else if (i === D2) {
      aOpen = 105;
      aClose = 100;
    } else if (i === D2 + 1) {
      aOpen = 92;
      aClose = 91;
    } else if (i > D2 + 1) {
      aOpen = 91;
      aClose = 90;
    }

    alpha.push({
      ts,
      ist,
      open: aOpen,
      high: Math.max(aOpen, aClose) + 1,
      low: Math.min(aOpen, aClose) - 1,
      close: aClose,
      volume: 1000000,
    });

    // BETA trends gently down so it never passes close > sma200 or retLb > 0
    const bPx = Math.max(50, 150 - i * 0.25);
    beta.push({
      ts,
      ist,
      open: bPx,
      high: bPx + 1,
      low: bPx - 1,
      close: bPx,
      volume: 1000000,
    });
  }

  return {
    D,
    D2,
    dates: dates.map((d) => d.slice(0, 10)),
    symbolCandles: { ALPHA: alpha, BETA: beta },
  };
}

test('cncSwingEngine monthly rebalance fills at day D+1 open (not day D close) by default', () => {
  const { D, D2, dates, symbolCandles } = buildSyntheticDailyCandles();

  const resOpen = runCncMonthlyMomentumBacktest({
    capitalInr: 100000,
    topK: 1,
    rebalanceDays: 21,
    lookbackDays: 252,
    rankingMode: 'plain_12m',
    useMarket200DmaCashGate: false,
    costMultiplier: 1.0,
    symbolCandles,
  });

  assert.equal(resOpen.ok, true);
  assert.equal(resOpen.recent_trades.length, 1);

  const trade = resOpen.recent_trades[0];
  assert.equal(trade.symbol, 'ALPHA');
  assert.equal(trade.entry_date, dates[D + 1], 'entry must occur on day D+1, not signal day D');
  assert.equal(trade.entry_price, 215, 'entry must fill at day D+1 open (215), not day D close (200)');
  assert.equal(trade.exit_date, dates[D2 + 1], 'exit must occur on day D2+1, not signal day D2');
  assert.equal(trade.exit_price, 92, 'exit must fill at day D2+1 open (92), not day D2 close (100)');

  // Contrast check: explicit same-bar close mode fills on D (200) and exits on D2 (100)
  const resClose = runCncMonthlyMomentumBacktest({
    capitalInr: 100000,
    topK: 1,
    rebalanceDays: 21,
    lookbackDays: 252,
    rankingMode: 'plain_12m',
    useMarket200DmaCashGate: false,
    executionMode: 'close',
    costMultiplier: 1.0,
    symbolCandles,
  });

  assert.equal(resClose.ok, true);
  assert.equal(resClose.recent_trades.length, 1);
  assert.equal(resClose.recent_trades[0].entry_date, dates[D]);
  assert.equal(resClose.recent_trades[0].entry_price, 200);
  assert.equal(resClose.recent_trades[0].exit_date, dates[D2]);
  assert.equal(resClose.recent_trades[0].exit_price, 100);
});
