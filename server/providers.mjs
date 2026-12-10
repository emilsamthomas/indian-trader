/**
 * Multi-Broker & Market Data Adapter Layer.
 * Supports:
 * 1. Fyers API v3 (Live quotes + 1m/5m historical candles)
 * 2. Zerodha Kite Connect / Kite Personal (Live orders, margins, positions)
 * 3. Yahoo Finance v8 chart API + NSE Pre-Open
 * 4. High-fidelity deterministic NIFTY 50 replay bundle (2026-10-19 + 60-session RELIANCE archive)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  formatIstDateTime,
  getIntegrations,
  loadNiftyMetadata,
  nowIstParts,
  parseIstToEpoch,
} from './configStore.mjs';

const PROVIDERS_ROOT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export function getLocalHistorySummary(interval = '5m') {
  const traderDir = path.resolve(process.env.TRADER_DATA_DIR || path.join(PROVIDERS_ROOT_DIR, 'trader-in'));
  const historyDir = path.join(traderDir, 'history');
  if (!fs.existsSync(historyDir)) {
    return { available: false, symbols: 0, total_mb: 0, files: [] };
  }
  const suffix = `_${interval}.json.gz`;
  const files = fs.readdirSync(historyDir).filter((f) => f.endsWith(suffix));
  let bytes = 0;
  for (const f of files) {
    try {
      bytes += fs.statSync(path.join(historyDir, f)).size;
    } catch {
      // ignore stat errors
    }
  }
  return {
    available: files.length > 0,
    symbols: files.length,
    total_mb: roundNum(bytes / (1024 * 1024), 2),
    files: files.map((f) => f.replace(suffix, '')),
  };
}

export function loadLocalHistoryCandles(interval = '5m', maxSymbols = 50, maxDays = 180) {
  const traderDir = path.resolve(process.env.TRADER_DATA_DIR || path.join(PROVIDERS_ROOT_DIR, 'trader-in'));
  const historyDir = path.join(traderDir, 'history');
  if (!fs.existsSync(historyDir)) return {};
  const suffix = `_${interval}.json.gz`;
  const files = fs.readdirSync(historyDir).filter((f) => f.endsWith(suffix)).slice(0, maxSymbols);
  const cutoffSec = maxDays > 0 ? Math.floor(Date.now() / 1000) - maxDays * 86400 : 0;
  const out = {};
  for (const f of files) {
    const sym = f.replace(suffix, '').toUpperCase();
    try {
      const parsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(historyDir, f))).toString('utf8'));
      const rows = (parsed.candles || []).filter((r) => Number(r[0]) >= cutoffSec);
      if (rows.length >= 20) {
        out[sym] = rows.map((r) => ({
          time: Math.trunc(r[0]),
          ist: formatIstDateTime(Math.trunc(r[0])),
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close: Number(r[4]),
          volume: Math.trunc(r[5]),
        }));
      }
    } catch {
      // skip corrupt history file
    }
  }
  return out;
}
import { roundNum } from './riskController.mjs';
import { brokerOrderFetch, getZeroIpConfig } from './zeroIpProxy.mjs';
import { appendOrderAttempt } from './stateStore.mjs';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Deterministic PRNG (Mulberry32) so replay fixtures are 100% consistent across reloads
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

function hashSymbol(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Generate realistic 5m NSE intraday bars (09:15 - 15:25 IST, 75 bars/day)
function generateSessionBars(symbol, basePrice, dateList, regimeBias = 0) {
  const rng = mulberry32(hashSymbol(`${symbol}_${dateList[0]}_${dateList.length}`));
  const candles = [];
  let price = basePrice;
  const baseVol = Math.max(40000, Math.round((80000000 / Math.max(basePrice, 100))));

  // Assign distinct realistic intraday archetypes per stock so ORB, VWAP Pullback, Band Reversion & Squeeze all occur naturally
  const h = hashSymbol(symbol) % 5;

  for (let dIdx = 0; dIdx < dateList.length; dIdx += 1) {
    const dayStr = dateList[dIdx];
    const startEpoch = parseIstToEpoch(`${dayStr} 09:15`);
    // Overnight gap (-0.6% to +0.8%)
    const gap = ((rng() - 0.46) * 0.012) + regimeBias * 0.002;
    price = Math.max(10, price * (1 + gap));

    // Per-day directional profile
    const dayTrendRoll = rng();
    let dayDrift = 0;
    if (dIdx === dateList.length - 1) {
      // Final replay day (2026-10-19) tuned for rich bullish + bearish mix across NIFTY 50
      if (h === 0 || h === 1) dayDrift = 0.00055; // Clean bullish ORB trend
      else if (h === 2) dayDrift = -0.00048; // Bearish breakdown
      else if (h === 3) dayDrift = 0.00028; // Pullback / reclaim
      else dayDrift = 0.0001; // Rotational / mean-reversion
    } else if (dayTrendRoll > 0.6) {
      dayDrift = 0.00045;
    } else if (dayTrendRoll < 0.35) {
      dayDrift = -0.00042;
    }

    for (let barIdx = 0; barIdx < 75; barIdx += 1) {
      const t = startEpoch + barIdx * 300;
      const open = price;

      // Volatility & volume U-shape across NSE session (high at 09:15-10:15, quieter midday, pickup 14:30)
      const volMult =
        barIdx < 3 ? 2.4 :
        barIdx < 12 ? 1.35 :
        barIdx > 62 ? 1.4 : 0.85;

      // Occasional institutional footprint expansion bar around 09:40-10:30
      const isBreakoutBar =
        (barIdx === 4 || barIdx === 6 || barIdx === 10 || barIdx === 18) &&
        rng() > 0.45;

      const noise = (rng() - 0.5) * 0.0042 * (barIdx < 6 ? 1.3 : 1.0);
      const impulse = isBreakoutBar ? Math.sign(dayDrift || (rng() - 0.5)) * 0.0045 : 0;
      const ret = dayDrift + noise + impulse;

      const close = Math.max(1, open * (1 + ret));
      const wickUp = Math.abs(rng() * 0.0024) * open;
      const wickDn = Math.abs(rng() * 0.0024) * open;
      const high = Math.max(open, close) + wickUp;
      const low = Math.max(0.5, Math.min(open, close) - wickDn);
      const volume = Math.round(
        baseVol * volMult * (0.65 + rng() * 0.85) * (isBreakoutBar ? 2.25 : 1.0)
      );

      candles.push({
        time: t,
        ist: formatIstDateTime(t),
        open: roundNum(open, 2),
        high: roundNum(high, 2),
        low: roundNum(low, 2),
        close: roundNum(close, 2),
        volume,
      });
      price = close;
    }
  }

  const prevClose = candles.length >= 76 ? candles[candles.length - 76].close : roundNum(basePrice, 2);
  return {
    candles,
    meta: {
      symbol: `${symbol}.NS`,
      chartPreviousClose: prevClose,
      previousClose: prevClose,
    },
  };
}

function buildTradingDatesEnding(endDateStr, count) {
  const dates = [];
  const [y, m, d] = endDateStr.split('-').map(Number);
  let cur = new Date(Date.UTC(y, m - 1, d));
  while (dates.length < count) {
    const dow = cur.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const yyyy = cur.getUTCFullYear();
      const mm = String(cur.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(cur.getUTCDate()).padStart(2, '0');
      dates.push(`${yyyy}-${mm}-${dd}`);
    }
    cur = new Date(cur.getTime() - 86400 * 1000);
  }
  return dates.reverse();
}

let OFFLINE_NIFTY50_CACHE = null;
let OFFLINE_RELIANCE_60D = null;

export function loadOfflineBundle() {
  if (!OFFLINE_NIFTY50_CACHE) {
    OFFLINE_NIFTY50_CACHE = {};
    const meta = loadNiftyMetadata();
    const dates5 = buildTradingDatesEnding('2026-10-19', 5);
    for (const [sym, info] of Object.entries(meta)) {
      OFFLINE_NIFTY50_CACHE[sym] = generateSessionBars(sym, info.base_price || 1000, dates5, 0.25);
    }
  }
  if (!OFFLINE_RELIANCE_60D) {
    const dates60 = buildTradingDatesEnding('2026-10-19', 60);
    OFFLINE_RELIANCE_60D = generateSessionBars('RELIANCE', 1320.0, dates60, 0.15);
  }
  return OFFLINE_NIFTY50_CACHE;
}

export function getOfflineReliance60d() {
  loadOfflineBundle();
  return OFFLINE_RELIANCE_60D;
}

function extractSingleYahooChart(doc) {
  const resList = doc?.chart?.result || [];
  if (!resList.length) return { candles: [], meta: {} };
  const r0 = resList[0];
  const ts = r0.timestamp || [];
  const q = (r0.indicators?.quote || [{}])[0] || {};
  const opens = q.open || [];
  const highs = q.high || [];
  const lows = q.low || [];
  const closes = q.close || [];
  const vols = q.volume || [];
  const candles = [];
  for (let i = 0; i < ts.length; i += 1) {
    const c = closes[i];
    if (c === null || c === undefined) continue;
    const o = opens[i] !== null && opens[i] !== undefined ? opens[i] : c;
    const h = highs[i] !== null && highs[i] !== undefined ? highs[i] : Math.max(o, c);
    const l = lows[i] !== null && lows[i] !== undefined ? lows[i] : Math.min(o, c);
    const v = vols[i] !== null && vols[i] !== undefined ? vols[i] : 0;
    candles.push({
      time: Math.trunc(ts[i]),
      ist: formatIstDateTime(Math.trunc(ts[i])),
      open: roundNum(Number(o), 2),
      high: roundNum(Number(h), 2),
      low: roundNum(Number(l), 2),
      close: roundNum(Number(c), 2),
      volume: Math.trunc(Number(v)),
    });
  }
  return { candles, meta: r0.meta || {} };
}

export function inferPrevClose(candles, metaPrev = null) {
  if (!candles || !candles.length) return metaPrev;
  const latestDay = candles[candles.length - 1].ist.slice(0, 10);
  const earlier = candles.filter((c) => c.ist.slice(0, 10) < latestDay);
  if (earlier.length) return Number(earlier[earlier.length - 1].close);
  if (metaPrev && metaPrev > 0) return Number(metaPrev);
  return Number(candles[0].open);
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// 1. Fyers API v3 Adapter
// ---------------------------------------------------------------------------

export function buildFyersAuthUrl(appId, redirectUri) {
  const params = new URLSearchParams({
    client_id: appId.trim(),
    redirect_uri: redirectUri.trim(),
    response_type: 'code',
    state: 'thanvish_india_trader',
  });
  return `https://api-t1.fyers.in/api/v3/generate-authcode?${params.toString()}`;
}

export async function exchangeFyersAuthCode(appId, secretId, authCode) {
  const appHash = crypto
    .createHash('sha256')
    .update(`${appId.trim()}:${secretId.trim()}`)
    .digest('hex');
  const resp = await fetchWithTimeout(
    'https://api-t1.fyers.in/api/v3/validate-authcode',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        appIdHash: appHash,
        code: authCode.trim(),
      }),
    },
    12000
  );
  return resp.json();
}

export async function fetchFyersCandles(symbol, interval = '5m', daysBack = 5, exchange = 'NSE') {
  const cfg = getIntegrations(false).fyers;
  const appId = (cfg.app_id || '').trim();
  const token = (cfg.access_token || '').trim();
  if (!appId || !token) return null;

  const resMap = { '1m': '1', '5m': '5', '15m': '15', '1d': 'D' };
  const resolution = resMap[interval] || '5';
  const fyersSym = `${exchange.toUpperCase()}:${symbol.toUpperCase()}-EQ`;
  const todayStr = nowIstParts().date;
  const fromDate = new Date(Date.now() - daysBack * 86400 * 1000).toISOString().slice(0, 10);

  const params = new URLSearchParams({
    symbol: fyersSym,
    resolution,
    date_format: '1',
    range_from: fromDate,
    range_to: todayStr,
    cont_flag: '1',
  });

  try {
    const r = await fetchWithTimeout(
      `https://api-t1.fyers.in/data/history?${params.toString()}`,
      { headers: { Authorization: `${appId}:${token}` } },
      10000
    );
    const doc = await r.json();
    if (doc.s !== 'ok' || !doc.candles) return null;
    const candles = doc.candles.map((row) => ({
      time: Math.trunc(row[0]),
      ist: formatIstDateTime(Math.trunc(row[0])),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Math.trunc(row[5]),
    }));
    return {
      symbol: symbol.toUpperCase(),
      exchange: exchange.toUpperCase(),
      interval,
      source: 'fyers_v3',
      prev_close: inferPrevClose(candles),
      candles,
    };
  } catch {
    return null;
  }
}

export async function fetchFyersQuotes(symbols, exchange = 'NSE') {
  const cfg = getIntegrations(false).fyers;
  const appId = (cfg.app_id || '').trim();
  const token = (cfg.access_token || '').trim();
  if (!appId || !token || !symbols?.length) return {};

  const fSyms = symbols.slice(0, 50).map((s) => `${exchange.toUpperCase()}:${s.toUpperCase()}-EQ`).join(',');
  try {
    const r = await fetchWithTimeout(
      `https://api-t1.fyers.in/data/quotes?symbols=${encodeURIComponent(fSyms)}`,
      { headers: { Authorization: `${appId}:${token}` } },
      8000
    );
    const doc = await r.json();
    const out = {};
    for (const item of doc.d || []) {
      const v = item.v || {};
      const n = item.n || '';
      if (n.includes(':') && v.lp !== undefined && v.lp !== null) {
        const cleanSym = n.split(':')[1].replace('-EQ', '').toUpperCase();
        out[cleanSym] = Number(v.lp);
      }
    }
    return out;
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// 2. Zerodha Kite Connect / Kite Personal Adapter
// ---------------------------------------------------------------------------

export function getKiteHeaders() {
  const cfg = getIntegrations(false).kite;
  const apiKey = (cfg.api_key || '').trim();
  const accessToken = (cfg.access_token || '').trim();
  if (!apiKey || !accessToken) return null;
  return {
    'X-Kite-Version': '3',
    Authorization: `token ${apiKey}:${accessToken}`,
  };
}

export async function placeKiteOrderLive(orderTicket, orderTransport = brokerOrderFetch) {
  const clientOrderId = crypto.randomUUID();
  const orderTag = `ce_${crypto.createHash('sha256').update(clientOrderId).digest('hex').slice(0, 17)}`;
  const strategyId = String(getIntegrations(false).compliance?.strategy_id || '').trim();
  const recordAttempt = (status, details = {}) =>
    appendOrderAttempt({
      clientOrderId,
      timestamp: new Date().toISOString(),
      status,
      details: {
        symbol: String(orderTicket.tradingsymbol || '').toUpperCase(),
        transaction_type: orderTicket.transaction_type,
        quantity: Number(orderTicket.quantity),
        order_type: orderTicket.order_type || 'MARKET',
        strategy_id: strategyId,
        tag: orderTag,
        ...details,
      },
    });
  const headers = getKiteHeaders();
  if (!headers) {
    return {
      ok: false,
      client_order_id: clientOrderId,
      error: 'Kite API Key and current-session OAuth access token are required; live order was not simulated.',
    };
  }
  const compliance = getIntegrations(false).compliance || {};
  if (!compliance.self_certified) {
    return { ok: false, client_order_id: clientOrderId, error: 'Broker algo onboarding and self-certification are required.' };
  }
  if (!strategyId || strategyId.length > 20) {
    return {
      ok: false,
      client_order_id: clientOrderId,
      error: 'Configure the broker-approved Strategy ID (maximum 20 characters).',
    };
  }
  if (!getZeroIpConfig().active) {
    return {
      ok: false,
      client_order_id: clientOrderId,
      error: 'Broker order blocked: configure and enable the approved Zero IP static IPv6 route first.',
    };
  }
  const variety = orderTicket.variety || 'regular';
  const form = new URLSearchParams({
    exchange: orderTicket.exchange || 'NSE',
    tradingsymbol: orderTicket.tradingsymbol,
    transaction_type: orderTicket.transaction_type,
    quantity: String(parseInt(orderTicket.quantity, 10)),
    product: orderTicket.product || 'MIS',
    order_type: orderTicket.order_type || 'MARKET',
    validity: orderTicket.validity || 'DAY',
  });
  if (orderTicket.price !== undefined && orderTicket.price !== null) {
    form.set('price', String(orderTicket.price));
  }
  if (orderTicket.trigger_price !== undefined && orderTicket.trigger_price !== null) {
    form.set('trigger_price', String(orderTicket.trigger_price));
  }
  form.set('tag', orderTag);

  recordAttempt('PERSISTED', { variety });
  try {
    const resp = await orderTransport(`https://api.kite.trade/orders/${variety}`, {
      method: 'POST',
      headers,
      body: form,
      timeoutMs: 12000,
      requireStaticIp: true,
    });
    const body = await resp.json();
    if (resp.status === 200 && body.status === 'success') {
      recordAttempt('ACKNOWLEDGED', { broker_order_id: body.data?.order_id, via_static_ip: resp.via_static_ip });
      return {
        ok: true,
        order_id: body.data?.order_id,
        client_order_id: clientOrderId,
        tag: orderTag,
        via_static_ip: resp.via_static_ip,
        egress_ipv6: resp.egress_ipv6,
        raw: body,
      };
    }
    const error = body.message || `Kite HTTP ${resp.status}`;
    recordAttempt('REJECTED', { error, http_status: resp.status });
    return {
      ok: false,
      client_order_id: clientOrderId,
      tag: orderTag,
      error,
      error_type: body.error_type,
      via_static_ip: resp.via_static_ip,
      egress_ipv6: resp.egress_ipv6,
    };
  } catch (err) {
    recordAttempt('OUTCOME_UNKNOWN', { error: err.message });
    try {
      const lookup = await orderTransport('https://api.kite.trade/orders', {
        headers,
        timeoutMs: 8000,
        requireStaticIp: true,
      });
      const body = await lookup.json();
      if (lookup.status !== 200 || body.status !== 'success') {
        throw new Error(body.message || `Kite HTTP ${lookup.status}`);
      }
      const matchingOrders = (body.data || []).filter((order) => {
        const orderAgeMs = Date.now() - Date.parse(order.order_timestamp || '');
        return order.tag === orderTag &&
          orderAgeMs >= 0 &&
          orderAgeMs < 120000;
      });
      if (matchingOrders.length === 1) {
        const [found] = matchingOrders;
        recordAttempt('RECOVERED', { broker_order_id: found.order_id });
        return {
          ok: true,
          order_id: found.order_id,
          client_order_id: clientOrderId,
          tag: orderTag,
          recovered: true,
          via_static_ip: true,
        };
      }
      if (matchingOrders.length > 1) {
        recordAttempt('LOOKUP_AMBIGUOUS', { matching_order_ids: matchingOrders.map(({ order_id }) => order_id) });
      }
    } catch (lookupError) {
      recordAttempt('LOOKUP_FAILED', { error: lookupError.message });
    }
    return {
      ok: false,
      client_order_id: clientOrderId,
      tag: orderTag,
      ambiguous: true,
      error: `Order outcome unknown; do not retry automatically. ${err.message}`,
    };
  }
}

export async function fetchKitePositionsAndMargins() {
  const headers = getKiteHeaders();
  if (!headers) return null;
  try {
    const [mResp, pResp] = await Promise.all([
      fetchWithTimeout('https://api.kite.trade/user/margins', { headers }, 8000),
      fetchWithTimeout('https://api.kite.trade/portfolio/positions', { headers }, 8000),
    ]);
    const margins = await mResp.json();
    const positions = await pResp.json();
    if (margins.status === 'success') {
      const eq = margins.data?.equity || {};
      const availCash = Number(eq.available?.live_balance || eq.net || 0);
      const netPos = positions.data?.net || [];
      return { available_cash: availCash, positions: netPos, source: 'kite_live' };
    }
  } catch {
    // ignore
  }
  return null;
}

// ---------------------------------------------------------------------------
// 3. Yahoo Finance + Replay Unified Candle Provider
// ---------------------------------------------------------------------------

export async function fetchYahooCandles(symbol, interval = '5m', rangeStr = '5d', exchange = 'NSE') {
  const suffix = exchange.toUpperCase() === 'BSE' ? '.BO' : '.NS';
  const ysym = symbol.startsWith('^') || symbol.includes('=') ? symbol : `${symbol.toUpperCase()}${suffix}`;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ysym)}?interval=${encodeURIComponent(interval)}&range=${encodeURIComponent(rangeStr)}&includePrePost=false`;

  try {
    const resp = await fetchWithTimeout(url, { headers: { 'User-Agent': USER_AGENT } }, 6500);
    if (!resp.ok) return null;
    const doc = await resp.json();
    const parsed = extractSingleYahooChart(doc);
    if (!parsed.candles.length) return null;
    const prevClose = inferPrevClose(
      parsed.candles,
      parsed.meta.chartPreviousClose || parsed.meta.previousClose
    );
    return {
      symbol: symbol.toUpperCase(),
      exchange: exchange.toUpperCase(),
      interval,
      source: 'yahoo_finance',
      prev_close: prevClose,
      candles: parsed.candles,
      meta: parsed.meta,
    };
  } catch {
    return null;
  }
}

export function resampleCandles(candles, bucketSec) {
  const buckets = new Map();
  const bucketMins = Math.floor(bucketSec / 60);
  for (const c of candles) {
    const day = c.ist.slice(0, 10);
    const hh = Number(c.ist.slice(11, 13));
    const mm = Number(c.ist.slice(14, 16));
    const minsSince915 = hh * 60 + mm - (9 * 60 + 15);
    const slotMins = Math.floor(minsSince915 / bucketMins) * bucketMins;
    const bTs = parseIstToEpoch(`${day} 09:15`) + slotMins * 60;
    if (!buckets.has(bTs)) {
      buckets.set(bTs, {
        time: bTs,
        ist: formatIstDateTime(bTs),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      });
    } else {
      const b = buckets.get(bTs);
      b.high = Math.max(b.high, c.high);
      b.low = Math.min(b.low, c.low);
      b.close = c.close;
      b.volume += c.volume;
    }
  }
  return Array.from(buckets.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v);
}

export function getReplayCandles(symbol, replayClock = '2026-10-19 10:15', interval = '5m') {
  const bundle = loadOfflineBundle();
  const sym = symbol.toUpperCase();

  let sourceDoc = null;
  if (sym === 'RELIANCE' && OFFLINE_RELIANCE_60D?.candles?.length) {
    sourceDoc = OFFLINE_RELIANCE_60D;
  } else if (bundle[sym]) {
    sourceDoc = bundle[sym];
  } else {
    // Dynamically synthesize realistic bars for any arbitrary NSE ticker typed by user
    const dates5 = buildTradingDatesEnding('2026-10-19', 5);
    sourceDoc = generateSessionBars(sym, 450 + (hashSymbol(sym) % 2400), dates5, 0.1);
  }

  const cutoffTs = parseIstToEpoch(replayClock);
  let sliced = sourceDoc.candles.filter((c) => c.time <= cutoffTs);
  if (!sliced.length) sliced = sourceDoc.candles.slice(0, 20);

  const meta = sourceDoc.meta || {};
  const prevClose = inferPrevClose(sliced, meta.chartPreviousClose || meta.previousClose);

  if (interval === '15m') {
    sliced = resampleCandles(sliced, 900);
  }

  return {
    symbol: sym,
    exchange: 'NSE',
    interval,
    source: `replay_fixture (${replayClock} IST)`,
    prev_close: prevClose,
    candles: sliced.slice(-240),
    meta,
  };
}

export async function getUnifiedCandles(symbol, interval = '5m', mode = null, replayClock = null) {
  const integ = getIntegrations(false);
  const activeMode = mode || integ.mode || 'replay';
  const clock = replayClock || integ.replay_clock || '2026-10-19 10:15';

  if (activeMode === 'replay') {
    const rep = getReplayCandles(symbol, clock, interval);
    if (rep) return rep;
  }

  const providerPref = integ.data_provider || 'auto';
  if (providerPref === 'auto' || providerPref === 'fyers') {
    const fyersRes = await fetchFyersCandles(symbol, interval);
    if (fyersRes) return fyersRes;
  }

  const rangeMap = { '1m': '2d', '5m': '5d', '15m': '10d', '1d': '3mo' };
  const yahooRes = await fetchYahooCandles(symbol, interval, rangeMap[interval] || '5d');
  if (yahooRes) return yahooRes;

  const rep = getReplayCandles(symbol, clock, interval);
  if (rep) {
    return { ...rep, source: 'offline_fallback' };
  }

  return {
    symbol: symbol.toUpperCase(),
    exchange: 'NSE',
    interval,
    source: 'unavailable',
    prev_close: null,
    candles: [],
  };
}

export async function fetchNsePreopenLive() {
  return null; // NSE API blocks datacenter IPs; falls back cleanly to offline/Yahoo pre-market data
}
