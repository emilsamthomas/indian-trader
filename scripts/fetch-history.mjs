/**
 * Multi-Year Fyers API v3 Historical Candle Downloader
 * Downloads chunked 90-day windows of 5m/1m/15m NSE candles into trader-in/history/<SYMBOL>_<INTERVAL>.json.gz
 * Usage: node --env-file-if-exists=.env scripts/fetch-history.mjs --years=3 --interval=5m --symbols=50
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { getIntegrations, loadNiftyMetadata, nowIstParts } from '../server/configStore.mjs';

const ROOT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TRADER_DIR = path.resolve(process.env.TRADER_DATA_DIR || path.join(ROOT_DIR, 'trader-in'));
const HISTORY_DIR = path.join(TRADER_DIR, 'history');

function parseArgs(argv) {
  const args = { years: 3, interval: '5m', symbols: '50', delayMs: 220 };
  for (const raw of argv.slice(2)) {
    const [k, v] = raw.replace(/^--/, '').split('=');
    if (k === 'years' && Number.isFinite(Number(v))) args.years = Math.max(0.25, Math.min(10, Number(v)));
    else if (k === 'interval' && ['1m', '5m', '15m', '1d'].includes(v)) args.interval = v;
    else if (k === 'symbols' && v) args.symbols = v;
    else if (k === 'delay' && Number.isFinite(Number(v))) args.delayMs = Math.max(100, Number(v));
  }
  return args;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function formatDate(d) {
  return d.toISOString().slice(0, 10);
}

async function fetchFyersChunk(appId, token, symbol, resolution, fromStr, toStr) {
  const params = new URLSearchParams({
    symbol: `NSE:${symbol}-EQ`,
    resolution,
    date_format: '1',
    range_from: fromStr,
    range_to: toStr,
    cont_flag: '1',
  });
  const resp = await fetch(`https://api-t1.fyers.in/data/history?${params.toString()}`, {
    headers: { Authorization: `${appId}:${token}` },
  });
  if (!resp.ok) return { ok: false, status: resp.status, candles: [] };
  const doc = await resp.json();
  if (doc.s === 'no_data') return { ok: true, candles: [] };
  if (doc.s !== 'ok' || !Array.isArray(doc.candles)) {
    return { ok: false, message: doc.message || doc.s || 'unknown', candles: [] };
  }
  return { ok: true, candles: doc.candles };
}

async function main() {
  const args = parseArgs(process.argv);
  const fyers = getIntegrations(false).fyers;
  const appId = (fyers.app_id || '').trim();
  const token = (fyers.access_token || '').trim();
  if (!appId || !token) {
    console.error('Missing Fyers app_id or access_token. Authenticate via /api/auth/fyers/url first.');
    process.exit(1);
  }

  fs.mkdirSync(HISTORY_DIR, { recursive: true });
  const meta = loadNiftyMetadata();
  const allNifty = Object.entries(meta)
    .filter(([, info]) => info.nifty50)
    .map(([sym]) => sym);

  let targetSymbols;
  if (/^\d+$/.test(args.symbols)) {
    targetSymbols = allNifty.slice(0, Number(args.symbols));
  } else {
    targetSymbols = args.symbols
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
  }

  const resMap = { '1m': '1', '5m': '5', '15m': '15', '1d': 'D' };
  const resolution = resMap[args.interval] || '5';
  const chunkDays = args.interval === '1d' ? 360 : args.interval === '1m' ? 85 : 95;
  const totalDays = Math.round(args.years * 365);
  const endDate = new Date(`${nowIstParts().date}T00:00:00Z`);
  const startDate = new Date(endDate.getTime() - totalDays * 86400 * 1000);

  console.log(
    `Fetching ${args.years}y (${formatDate(startDate)} -> ${formatDate(endDate)}) of ${args.interval} candles for ${targetSymbols.length} symbols...`
  );

  let totalBytes = 0;
  let totalCandles = 0;

  for (let sIdx = 0; sIdx < targetSymbols.length; sIdx += 1) {
    const sym = targetSymbols[sIdx];
    const outPath = path.join(HISTORY_DIR, `${sym}_${args.interval}.json.gz`);
    const merged = new Map();

    if (fs.existsSync(outPath)) {
      try {
        const existing = JSON.parse(zlib.gunzipSync(fs.readFileSync(outPath)).toString('utf8'));
        for (const row of existing.candles || []) {
          merged.set(Math.trunc(row[0]), row);
        }
      } catch {
        // overwrite corrupt cache
      }
    }

    let cursorEnd = new Date(endDate.getTime());
    let consecutiveEmpty = 0;
    while (cursorEnd > startDate) {
      const cursorStart = new Date(Math.max(startDate.getTime(), cursorEnd.getTime() - chunkDays * 86400 * 1000));
      const res = await fetchFyersChunk(
        appId,
        token,
        sym,
        resolution,
        formatDate(cursorStart),
        formatDate(cursorEnd)
      );
      if (res.ok && res.candles.length) {
        consecutiveEmpty = 0;
        for (const row of res.candles) {
          merged.set(Math.trunc(row[0]), [
            Math.trunc(row[0]),
            Number(row[1]),
            Number(row[2]),
            Number(row[3]),
            Number(row[4]),
            Math.trunc(row[5]),
          ]);
        }
      } else if (res.ok) {
        consecutiveEmpty += 1;
        if (consecutiveEmpty >= 3) break;
      } else if (res.status === 429) {
        await sleep(1500);
        continue;
      } else {
        break;
      }
      cursorEnd = new Date(cursorStart.getTime() - 86400 * 1000);
      await sleep(args.delayMs);
    }

    const sorted = Array.from(merged.values()).sort((a, b) => a[0] - b[0]);
    if (sorted.length) {
      const payload = JSON.stringify({
        symbol: sym,
        interval: args.interval,
        source: 'fyers_v3',
        updated_at: new Date().toISOString(),
        candles: sorted,
      });
      const gz = zlib.gzipSync(payload, { level: 6 });
      fs.writeFileSync(outPath, gz);
      totalBytes += gz.length;
      totalCandles += sorted.length;
      console.log(
        `[${sIdx + 1}/${targetSymbols.length}] ${sym}: ${sorted.length.toLocaleString()} candles (${(gz.length / 1024).toFixed(1)} KB)`
      );
    } else {
      console.log(`[${sIdx + 1}/${targetSymbols.length}] ${sym}: 0 candles`);
    }
  }

  console.log(
    `Done! Saved ${totalCandles.toLocaleString()} total candles across ${targetSymbols.length} symbols (${(totalBytes / (1024 * 1024)).toFixed(2)} MB gzipped in trader-in/history).`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
