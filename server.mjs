/**
 * Unified Express + Vite Server for Thanvish NSE Intraday Quant Terminal & Kite Auto-Pilot.
 * Listens on 0.0.0.0:3000 for AI Studio compatibility.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

import {
  getIntegrations,
  getPortfolio,
  getTradingConfig,
  loadNiftyMetadata,
  saveIntegrations,
  saveTradingConfig,
} from './server/configStore.mjs';
import {
  LIQUID_UNIVERSE,
  autopilotDaemon,
  checkMarketSession,
  exchangeKiteRequestToken,
  getKiteLoginUrl,
  isNseHoliday,
  reconcilePositions,
} from './server/autopilot.mjs';
import {
  buildFyersAuthUrl,
  exchangeFyersAuthCode,
  fetchFyersQuotes,
  fetchKitePositionsAndMargins,
  getLocalHistorySummary,
  getOfflineReliance60d,
  getUnifiedCandles,
  loadLocalHistoryCandles,
  loadOfflineBundle,
} from './server/providers.mjs';
import { buildPremarketBriefing, validateTradeSetup } from './server/quantValidator.mjs';
import { getPaperComparisonSummary } from './server/paperLedger.mjs';
import { sizeAndValidateSignal } from './server/riskController.mjs';
import { ALL_STRATEGIES, runWalkforwardBacktest } from './server/strategyEngine.mjs';
import {
  buildMorningPrepWatchlist,
  buildRankedWatchlist,
  buildTradePipeline,
  fetchSymbolIntel,
  getMarketClock,
  scanMarketOrb,
  scanOneMinFootprints,
} from './server/tradePipeline.mjs';
import { deflatedSharpeRatio } from './server/validationStats.mjs';
import { testZeroIpTunnel } from './server/zeroIpProxy.mjs';
import { getClosedTrades } from './server/stateStore.mjs';
import { nowIstParts } from './server/configStore.mjs';
import {
  CNC_STRATEGIES,
  runCncMonthlyMomentumBacktest,
  runCncSwingBacktest,
  scanCncSwingSignals,
} from './server/cncSwingEngine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const app = express();
app.use(express.json({ limit: '2mb' }));

// Warm offline replay bundle at startup
loadOfflineBundle();

// ---------------------------------------------------------------------------
// Core Quant Terminal API Routes
// ---------------------------------------------------------------------------

app.get('/api/health', (_req, res) => {
  const now = nowIstParts();
  const check = checkMarketSession(now.date, now.hhmm);
  res.json({
    ok: true,
    ist_time: now.full,
    market_open: check.ok && !isNseHoliday(now.date),
    holiday: isNseHoliday(now.date),
  });
});

app.get('/api/state', (_req, res) => {
  res.json(autopilotDaemon.getPublicState());
});

app.get('/api/signals', (_req, res) => {
  res.json({ ok: true, signals: autopilotDaemon.getPublicState().latest_signals || [] });
});

app.get('/api/positions', async (_req, res) => {
  const account = await fetchKitePositionsAndMargins();
  if (!account) {
    return res.status(503).json({
      ok: false,
      error: 'Broker positions are unavailable; reconciliation cannot be confirmed.',
      reconciliation: autopilotDaemon.getPublicState().reconciliation,
    });
  }
  const reconciliation = reconcilePositions(
    autopilotDaemon.state.day_state.open_positions,
    account.positions
  );
  return res.json({
    ok: reconciliation.ok,
    positions: account.positions,
    reconciliation,
  });
});

app.get('/api/trades', (req, res) => {
  const date = req.query.date ? String(req.query.date) : null;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ ok: false, error: 'date must use YYYY-MM-DD format.' });
  }
  return res.json({ ok: true, trades: getClosedTrades(date) });
});

app.get('/api/validate', async (req, res) => {
  const symbol = String(req.query.symbol || '').trim().toUpperCase();
  if (!symbol) return res.status(400).json({ ok: false, error: 'symbol is required.' });
  const result = await validateTradeSetup({ symbol });
  if (!result.ok) return res.status(404).json({ ok: false, error: result.error || 'No validation data.' });
  return res.json({ ...result, requested_side: req.query.side ? String(req.query.side).toUpperCase() : null });
});

app.get('/api/status', async (req, res) => {
  try {
    const mode = req.query.mode ? String(req.query.mode) : null;
    const replayClock = req.query.replay_clock ? String(req.query.replay_clock) : null;
    const integ = getIntegrations(true);
    const cfg = getTradingConfig();
    const clock = getMarketClock(mode, replayClock);
    const pf = getPortfolio();
    const kiteLive = await fetchKitePositionsAndMargins();
    res.json({
      ok: true,
      clock,
      integrations: integ,
      trading_config: cfg,
      portfolio: pf,
      kite_account: kiteLive,
      autopilot: autopilotDaemon.getPublicState(),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/settings', (_req, res) => {
  res.json({
    integrations: getIntegrations(true),
    trading_config: getTradingConfig(),
  });
});

app.put('/api/settings', (req, res) => {
  try {
    const body = req.body || {};
    let integ = getIntegrations(true);
    let cfg = getTradingConfig();
    if (body.integrations) integ = saveIntegrations(body.integrations);
    if (body.trading_config) cfg = saveTradingConfig(body.trading_config);
    res.json({ ok: true, integrations: integ, trading_config: cfg });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/settings', (req, res) => {
  try {
    const body = req.body || {};
    let integ = getIntegrations(true);
    let cfg = getTradingConfig();
    if (body.integrations) integ = saveIntegrations(body.integrations);
    if (body.trading_config) cfg = saveTradingConfig(body.trading_config);
    res.json({ ok: true, integrations: integ, trading_config: cfg });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/zero-ip/test', async (req, res) => {
  try {
    const b = req.body || {};
    const overrides = {};
    if (b.proxy_url) overrides.proxy_url = String(b.proxy_url).trim();
    if (b.api_key && !String(b.api_key).includes('...') && b.api_key !== '***') {
      overrides.api_key = String(b.api_key).trim();
    }
    if (b.ipv6) overrides.ipv6 = String(b.ipv6).trim();
    if (b.target_host) overrides.target_host = String(b.target_host).trim();
    const result = await testZeroIpTunnel(overrides);
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/universe', (_req, res) => {
  const meta = loadNiftyMetadata();
  const n50 = Object.values(meta)
    .filter((v) => v.nifty50)
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
  res.json({ count: Object.keys(meta).length, nifty50: n50 });
});

app.get('/api/premarket', async (req, res) => {
  try {
    const mode = req.query.mode ? String(req.query.mode) : null;
    const result = await buildPremarketBriefing(mode);
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/scanner/orb', async (req, res) => {
  try {
    const index = req.query.index ? String(req.query.index) : 'nifty50';
    const orMinutes = req.query.or_minutes ? parseInt(String(req.query.or_minutes), 10) : 15;
    const mode = req.query.mode ? String(req.query.mode) : null;
    const replayClock = req.query.replay_clock ? String(req.query.replay_clock) : null;
    const meta = loadNiftyMetadata();

    if ((mode || getIntegrations(false).mode) === 'live') {
      const syms = Object.entries(meta)
        .filter(([, v]) => v.nifty50)
        .map(([s]) => s);
      await fetchFyersQuotes(syms);
    }

    const result = scanMarketOrb({ index, orMinutes, mode, replayClock });
    res.json(result);
  } catch (err) {
    res.status(500).json({ hits: [], error: err.message });
  }
});

app.get('/api/watchlist/ranked', async (req, res) => {
  try {
    const mode = req.query.mode ? String(req.query.mode) : null;
    const replayClock = req.query.replay_clock ? String(req.query.replay_clock) : null;
    const result = await buildRankedWatchlist({
      mode,
      replayClock,
      latestSignals: autopilotDaemon.state.latest_signals || [],
      openPositions: autopilotDaemon.state.day_state?.open_positions || {},
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, items: [], error: err.message });
  }
});

app.get('/api/history/status', (req, res) => {
  try {
    const interval = req.query.interval ? String(req.query.interval) : '5m';
    const summary = getLocalHistorySummary(interval);
    res.json({
      ok: true,
      interval,
      symbols_count: Number(summary.symbols || 0),
      ...summary,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/premarket/morning-prep', async (req, res) => {
  try {
    const mode = req.query.mode ? String(req.query.mode) : null;
    const force = String(req.query.force || 'false').toLowerCase() === 'true';
    const raw = await buildMorningPrepWatchlist({ mode, force });
    const sectors = (raw.top_sectors || raw.sectors || []).map((s) => ({
      sector: s.sector,
      avg_return_pct: Number(s.avg_2d_pct ?? s.avg_return_pct ?? 0),
      count: Number(s.count ?? 0),
    }));
    const inPlay = (raw.in_play || []).map((item) => ({
      ...item,
      two_day_return_pct: Number(item.two_day_ret_pct ?? item.two_day_return_pct ?? 0),
      iep_gap_pct: Number(item.preopen_gap_pct ?? item.iep_gap_pct ?? 0),
      direction:
        item.direction ||
        (item.bias === 'BEAR' ? 'SHORT' : item.bias === 'BULL' ? 'LONG' : 'LONG'),
      prep_score: Number(item.momentum_score ?? item.prep_score ?? 0),
    }));
    res.json({
      ...raw,
      sectors,
      in_play: inPlay,
    });
  } catch (err) {
    res.status(500).json({ ok: false, in_play: [], sectors: [], error: err.message });
  }
});

app.get('/api/scanner/footprints', async (req, res) => {
  try {
    const mode = req.query.mode ? String(req.query.mode) : null;
    const force = String(req.query.force || 'false').toLowerCase() === 'true';
    const result = await scanOneMinFootprints({ mode, force });
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, hits: [], error: err.message });
  }
});

app.post('/api/paper/simulate-entry', async (req, res) => {
  try {
    const execMode = autopilotDaemon.state.execution_mode;
    if (execMode === 'kite_live') {
      return res.status(403).json({
        ok: false,
        error: 'Manual one-click entry is strictly paper-only and blocked in KITE LIVE mode.',
      });
    }

    const b = req.body || {};
    const sym = String(b.symbol || '').trim().toUpperCase();
    if (!sym) {
      return res.status(400).json({ ok: false, error: 'symbol is required.' });
    }

    const side = String(b.side || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
    const validation = await validateTradeSetup({ symbol: sym, interval: '5m' });
    if (!validation.ok) {
      return res.status(404).json({ ok: false, error: validation.error || 'Could not load symbol levels.' });
    }

    const ltp = Number(b.entry_price ?? validation.last_price ?? 0);
    if (!Number.isFinite(ltp) || ltp <= 0) {
      return res.status(400).json({ ok: false, error: 'Invalid entry price.' });
    }

    const orh = Number(validation.levels?.or_high ?? 0);
    const orl = Number(validation.levels?.or_low ?? 0);
    const atr = Math.max(ltp * 0.004, Math.abs(orh - orl) * 0.5 || ltp * 0.006);

    const rawStop = Number.isFinite(Number(b.stop_loss)) && Number(b.stop_loss) > 0
      ? Number(b.stop_loss)
      : side === 'LONG'
        ? Math.min(orl > 0 && orl < ltp ? orl : ltp - atr, ltp - ltp * 0.003)
        : Math.max(orh > 0 && orh > ltp ? orh : ltp + atr, ltp + ltp * 0.003);

    const riskDist = Math.abs(ltp - rawStop);
    const rawTarget = Number.isFinite(Number(b.target)) && Number(b.target) > 0
      ? Number(b.target)
      : side === 'LONG'
        ? ltp + riskDist * 2.2
        : ltp - riskDist * 2.2;

    const now = nowIstParts();
    // Allow paper simulation during or after hours by using a valid trading-window clock if user opts in
    const effectiveClock =
      b.ignore_session_window !== false && (now.hhmm < '09:30' || now.hhmm > '13:30')
        ? '10:15'
        : now.hhmm;

    const sized = sizeAndValidateSignal({
      symbol: sym,
      side,
      entryPrice: ltp,
      rawStop,
      rawTarget,
      cas: true,
      riskProfile: autopilotDaemon.state.risk_profile,
      dayState: autopilotDaemon.state.day_state,
      nowHhmm: effectiveClock,
    });

    if (!sized.approved) {
      return res.status(409).json({
        ok: false,
        error: sized.reasons_blocked?.join(' ') || 'Blocked by risk controller.',
        sizing: sized,
      });
    }

    const position = {
      ...sized,
      opened_in_mode: execMode || 'live_paper',
      protection: 'PAPER_SIM',
      entry: sized.entry,
      last_price: sized.entry,
      current_stop: sized.stop,
      be_locked: false,
      strategy: String(b.strategy || 'MANUAL_VALIDATOR'),
      score: Number(validation.score ?? 80),
      rationale: String(b.rationale || `One-click Validator paper ${side} entry`),
      entry_time: now.hhmm,
      unrealized_pnl_inr: -sized.charges_inr,
      kite_entry_order_id: null,
      kite_sl_order_id: null,
    };

    autopilotDaemon.state.day_state.open_positions[sym] = position;
    autopilotDaemon.state.day_state.trades_taken =
      Number(autopilotDaemon.state.day_state.trades_taken || 0) + 1;
    if (typeof autopilotDaemon.logEvent === 'function') {
      autopilotDaemon.logEvent(
        'ENTRY',
        `PAPER SIM ${side} ${sized.qty} ${sym} @ ₹${sized.entry.toFixed(2)} | SL ₹${sized.stop.toFixed(2)} | TGT ₹${sized.target.toFixed(2)} | Net R:R ${sized.net_rr.toFixed(2)}`
      );
    }
    autopilotDaemon.save();

    return res.json({
      ok: true,
      position,
      state: autopilotDaemon.getPublicState(),
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/chart/:symbol', async (req, res) => {
  try {
    const symbol = String(req.params.symbol || 'RELIANCE').trim().toUpperCase();
    const interval = req.query.interval ? String(req.query.interval) : '5m';
    const mode = req.query.mode ? String(req.query.mode) : null;
    const replayClock = req.query.replay_clock ? String(req.query.replay_clock) : null;
    const askLlm = String(req.query.ask_llm || 'false').toLowerCase() === 'true';

    const result = await validateTradeSetup({
      symbol,
      interval,
      mode,
      replayClock,
      askLlm,
    });
    if (!result.ok) {
      return res.status(404).json({ detail: result.error || 'No chart data' });
    }
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ detail: err.message });
  }
});

app.post('/api/trade/plan', (req, res) => {
  try {
    const b = req.body || {};
    if (!b.symbol || !b.entry_price) {
      return res.status(400).json({ ok: false, error: 'symbol and entry_price are required.' });
    }
    const result = buildTradePipeline({
      symbol: String(b.symbol),
      entryPrice: Number(b.entry_price),
      stopRule: b.stop_rule || 'or-mid',
      targetRule: b.target_rule || '2R',
      orHigh: b.or_high ?? null,
      orLow: b.or_low ?? null,
      prevClose: b.prev_close ?? null,
      budgetInr: b.budget_inr ?? null,
      mode: b.mode ?? null,
      replayClock: b.replay_clock ?? null,
      runTimemachine: b.run_timemachine !== false,
    });
    return res.json(result);
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/intel/:symbol', (req, res) => {
  const symbol = String(req.params.symbol || 'RELIANCE').trim().toUpperCase();
  res.json(fetchSymbolIntel(symbol));
});

// ---------------------------------------------------------------------------
// Zerodha Kite & Fyers v3 OAuth Endpoints
// ---------------------------------------------------------------------------

const kiteLoginUrlHandler = (_req, res) => {
  try {
    res.json({ ok: true, login_url: getKiteLoginUrl() });
  } catch (err) {
    res.status(400).json({ detail: err.message });
  }
};
app.get('/api/auth/kite/login-url', kiteLoginUrlHandler);
app.post('/api/auth/kite/login-url', kiteLoginUrlHandler);

app.get('/api/auth/kite/callback', async (req, res) => {
  const requestToken = String(req.query.request_token || '');
  const status = String(req.query.status || '');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (status !== 'success' || !requestToken) {
    return res.send(
      "<html><body style='background:#060911;color:#f43f5e;font-family:sans-serif;padding:40px'><h2>Zerodha Login Cancelled or Missing request_token.</h2></body></html>"
    );
  }
  const result = await exchangeKiteRequestToken(requestToken);
  if (result.ok) {
    return res.send(
      `<html><body style='background:#060911;color:#10b981;font-family:sans-serif;padding:40px'><h2>${escapeHtml(result.message)}</h2><p style='color:#94a3b8'>Your daily access_token is saved. Return to the Thanvish Auto-Pilot tab.</p></body></html>`
    );
  }
  return res.send(
    `<html><body style='background:#060911;color:#f43f5e;font-family:sans-serif;padding:40px'><h2>Kite Token Exchange Failed: ${escapeHtml(result.error)}</h2></body></html>`
  );
});

app.post('/api/auth/kite/exchange', async (req, res) => {
  const requestToken = String(req.body?.request_token || '');
  const result = await exchangeKiteRequestToken(requestToken);
  res.json(result);
});

app.post('/api/auth/kite/callback', async (req, res) => {
  const requestToken = String(req.body?.request_token || '');
  if (!requestToken) return res.status(400).json({ ok: false, error: 'request_token is required.' });
  return res.json(await exchangeKiteRequestToken(requestToken));
});

app.get('/api/auth/fyers/url', (_req, res) => {
  const fyersCfg = getIntegrations(false).fyers;
  const appId = (fyersCfg.app_id || '').trim();
  const redirectUri = (fyersCfg.redirect_uri || 'http://localhost:3000/api/auth/fyers/callback').trim();
  if (!appId) {
    return res.status(400).json({ detail: 'Save your Fyers App ID in Settings first.' });
  }
  return res.json({ ok: true, auth_url: buildFyersAuthUrl(appId, redirectUri) });
});

app.get('/api/auth/fyers/callback', async (req, res) => {
  const authCode = String(req.query.auth_code || '');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (!authCode) {
    return res.send(
      "<html><body style='background:#060911;color:#f43f5e;font-family:sans-serif;padding:40px'><h2>Fyers callback did not include auth_code.</h2></body></html>"
    );
  }
  const fyersCfg = getIntegrations(false).fyers;
  const result = await exchangeFyersAuthCode(fyersCfg.app_id || '', fyersCfg.secret_id || '', authCode);
  if (result.s === 'ok' && result.access_token) {
    saveIntegrations({ fyers: { access_token: result.access_token } });
    return res.send(
      "<html><body style='background:#060911;color:#10b981;font-family:sans-serif;padding:40px'><h2>Fyers API v3 Connected & Access Token Saved!</h2><p style='color:#94a3b8'>You can close this tab and return to Thanvish.</p></body></html>"
    );
  }
  return res.send(
    `<html><body style='background:#060911;color:#f43f5e;font-family:sans-serif;padding:40px'><h2>Fyers Token Exchange Failed: ${escapeHtml(result.message || JSON.stringify(result))}</h2></body></html>`
  );
});

app.post('/api/auth/fyers/callback', async (req, res) => {
  const authCode = String(req.body?.auth_code || '');
  if (!authCode) return res.status(400).json({ ok: false, error: 'auth_code is required.' });
  const fyersCfg = getIntegrations(false).fyers;
  try {
    const result = await exchangeFyersAuthCode(fyersCfg.app_id || '', fyersCfg.secret_id || '', authCode);
    if (result.s === 'ok' && result.access_token) {
      saveIntegrations({ fyers: { access_token: result.access_token } });
      return res.json({ ok: true, message: 'Fyers API v3 access token saved!' });
    }
    return res.status(400).json({ ok: false, error: result.message || JSON.stringify(result) });
  } catch (err) {
    return res.status(502).json({ ok: false, error: err.message });
  }
});

app.post('/api/auth/fyers/exchange', async (req, res) => {
  const authCode = String(req.body?.auth_code || '');
  const fyersCfg = getIntegrations(false).fyers;
  try {
    const result = await exchangeFyersAuthCode(fyersCfg.app_id || '', fyersCfg.secret_id || '', authCode);
    if (result.s === 'ok' && result.access_token) {
      saveIntegrations({ fyers: { access_token: result.access_token } });
      return res.json({ ok: true, message: 'Fyers API v3 access token saved!' });
    }
    return res.json({ ok: false, error: result.message || JSON.stringify(result) });
  } catch (err) {
    return res.json({ ok: false, error: err.message });
  }
});

app.get('/api/kite/mcp-config', (_req, res) => {
  res.json({
    mcp_url: 'https://mcp.kite.trade/mcp',
    antigravity_or_claude_snippet: {
      mcpServers: { kite: { url: 'https://mcp.kite.trade/mcp' } },
    },
  });
});

// ---------------------------------------------------------------------------
// Unattended Auto-Pilot & Walk-Forward Backtester Endpoints
// ---------------------------------------------------------------------------

app.get('/api/autopilot/status', (_req, res) => {
  res.json({ ok: true, state: autopilotDaemon.getPublicState() });
});

app.post('/api/autopilot/config', (req, res) => {
  const b = req.body || {};
  const state = autopilotDaemon.updateConfig({
    executionMode: b.execution_mode,
    riskProfile: b.risk_profile,
    enabledStrategies: b.enabled_strategies,
    pollSeconds: b.poll_seconds,
  });
  res.json({ ok: true, state });
});

app.post('/api/autopilot/start', async (req, res) => {
  try {
    const result = await autopilotDaemon.start(req.body?.mode || req.body?.execution_mode || null);
    res.status(result.ok ? 200 : 409).json(result);
  } catch (err) {
    res.status(409).json({ ok: false, error: err.message });
  }
});

app.post('/api/autopilot/stop', async (_req, res) => {
  const result = await autopilotDaemon.stop();
  res.json(result);
});

app.post('/api/autopilot/panic', async (_req, res) => {
  const result = await autopilotDaemon.panicFlattenAll('USER_EMERGENCY_KILL_SWITCH');
  res.json(result);
});

app.post('/api/autopilot/reset-day', (_req, res) => {
  try {
    res.json({ ok: true, state: autopilotDaemon.resetDay() });
  } catch (err) {
    res.status(409).json({ ok: false, error: err.message });
  }
});

async function loadDatasetCandles(dataset, maxDays = 1095) {
  const bundle = loadOfflineBundle();
  const symbolCandles = {};

  if (dataset === 'fyers_history') {
    const local = loadLocalHistoryCandles('5m', 50, maxDays);
    for (const [sym, candles] of Object.entries(local)) {
      if (candles.length >= 20) symbolCandles[sym] = candles;
    }
  } else if (dataset === 'reliance_60d') {
    const rel = getOfflineReliance60d();
    if (rel?.candles?.length) symbolCandles.RELIANCE = rel.candles;
  } else if (dataset === 'nifty50_oct19') {
    for (const sym of LIQUID_UNIVERSE) {
      if (bundle[sym]?.candles?.length) symbolCandles[sym] = bundle[sym].candles;
    }
  } else {
    const topSyms = LIQUID_UNIVERSE.slice(0, 12);
    const settled = await Promise.allSettled(
      topSyms.map(async (s) => {
        const doc = await getUnifiedCandles(s, '5m', 'live');
        return [s, doc.candles || []];
      })
    );
    for (const item of settled) {
      if (item.status === 'fulfilled' && item.value[1].length >= 20) {
        symbolCandles[item.value[0]] = item.value[1];
      }
    }
    if (!Object.keys(symbolCandles).length) {
      for (const sym of LIQUID_UNIVERSE.slice(0, 12)) {
        if (bundle[sym]?.candles?.length) symbolCandles[sym] = bundle[sym].candles;
      }
    }
  }
  return symbolCandles;
}

function parseRulePrompt(promptText = '') {
  const text = String(promptText || '').toLowerCase();
  const parsed = {};
  const rrMatch = text.match(/(?:rr|r:r|risk[\s-]?reward|min[\s_-]?rr)\s*(?:>=|=|:|to|of)?\s*(\d+(?:\.\d+)?)/i);
  if (rrMatch) parsed.min_net_rr = Math.min(3.5, Math.max(1.45, Number(rrMatch[1])));

  const chargeMatch = text.match(/(?:charge|fee|cost)[\s\w-]{0,16}(?:<=|<|=|:|cap|max)?\s*(\d+(?:\.\d+)?)\s*%/i);
  if (chargeMatch) parsed.max_charge_to_risk_pct = Math.min(20, Math.max(5, Number(chargeMatch[1])));

  const riskMatch = text.match(/risk\s*(?:per\s*trade)?\s*(?:=|to|of)?\s*(\d+(?:\.\d+)?)\s*%/i);
  if (riskMatch) parsed.risk_per_trade_pct = Math.min(2.0, Math.max(0.25, Number(riskMatch[1])));

  const capMatch = text.match(/(?:capital|account|budget)\s*(?:=|of|is)?\s*₹?\s*(\d{4,7})/i);
  if (capMatch) parsed.capital_inr = Number(capMatch[1]);
  const grossCostMatch = text.match(/(?:gross|move)\s*(?:>=|>=|to cost|\/cost)?\s*(\d+(?:\.\d+)?)\s*x/i);
  if (grossCostMatch) parsed.min_gross_to_cost_ratio = Number(grossCostMatch[1]);
  const holdoutMatch = text.match(/holdout\s*(\d+)/i);
  if (holdoutMatch) parsed.holdout_sessions = Number(holdoutMatch[1]);

  const strategies = [];
  if (/\borb\b/i.test(text)) strategies.push('ORB_REGIME');
  if (/\bpullback\b|\bsmc\b/i.test(text)) strategies.push('VWAP_SMC_PULLBACK');
  if (/\breversion\b|\bband\b/i.test(text)) strategies.push('VWAP_BAND_REVERSION');
  if (/\bsqueeze\b|\bclimax\b/i.test(text)) strategies.push('SQUEEZE_CLIMAX');
  if (/\brs[_\s-]?leader\b|\beod\b|\bleader\b/i.test(text)) strategies.push('RS_LEADER_EOD');
  if (strategies.length) parsed.enabled_strategies = strategies;

  return parsed;
}

app.post('/api/backtest/run', async (req, res) => {
  try {
    const b = req.body || {};
    const dataset = b.dataset || 'live_recent';
    const maxDays = Number(b.max_days ?? 1095);
    const symbolCandles = await loadDatasetCandles(dataset, maxDays);

    if (!Object.keys(symbolCandles).length) {
      return res.status(404).json({
        ok: false,
        error:
          dataset === 'fyers_history'
            ? 'No local Fyers multi-year history downloaded yet. Run scripts/fetch-history.mjs first.'
            : `No candles available for dataset '${dataset}'.`,
      });
    }

    const activeProfile = autopilotDaemon.state.risk_profile || {};
    const enabledForRun =
      Array.isArray(b.enabled_strategies) && b.enabled_strategies.length
        ? b.enabled_strategies
        : autopilotDaemon.state.enabled_strategies?.length
          ? autopilotDaemon.state.enabled_strategies
          : ALL_STRATEGIES;

    const holdoutSessions = Number(b.holdout_sessions ?? 0);
    const report = runWalkforwardBacktest({
      symbolCandles,
      riskProfile: {
        ...activeProfile,
        capital_inr: Number(b.capital_inr ?? activeProfile.capital_inr ?? 30000),
        max_leverage: Number(b.max_leverage ?? activeProfile.max_leverage ?? 2.0),
        risk_per_trade_pct: Number(b.risk_per_trade_pct ?? activeProfile.risk_per_trade_pct ?? 1.0),
        daily_loss_limit_pct: Number(b.daily_loss_limit_pct ?? activeProfile.daily_loss_limit_pct ?? 2.0),
        min_net_rr: Number(b.min_net_rr ?? activeProfile.min_net_rr ?? 1.65),
        min_gross_to_cost_ratio: Number(
          b.min_gross_to_cost_ratio ?? activeProfile.min_gross_to_cost_ratio ?? 3.0
        ),
      },
      enabledStrategies: enabledForRun,
      compact: true,
      holdoutSessions,
      allowResearchCapital: true,
    });
    autopilotDaemon.recordStrategyAcceptance(dataset, report);

    res.json({
      ok: true,
      dataset,
      symbols_count: Object.keys(symbolCandles).length,
      report,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/backtest/tune', async (req, res) => {
  try {
    const b = req.body || {};
    const dataset = b.dataset || 'nifty50_oct19';
    const maxDays = Number(b.max_days ?? 1095);
    const symbolCandles = await loadDatasetCandles(dataset, maxDays);

    if (!Object.keys(symbolCandles).length) {
      return res.status(404).json({
        ok: false,
        error:
          dataset === 'fyers_history'
            ? 'No local Fyers history found. Download history first or choose nifty50_oct19.'
            : `No candles available for dataset '${dataset}'.`,
      });
    }

    const nlParsed = parseRulePrompt(b.rule_prompt || '');
    const activeProfile = autopilotDaemon.state.risk_profile || {};
    const riskProfile = {
      ...activeProfile,
      capital_inr: Number(b.capital_inr ?? nlParsed.capital_inr ?? activeProfile.capital_inr ?? 30000),
      max_leverage: Number(b.max_leverage ?? activeProfile.max_leverage ?? 2.0),
      risk_per_trade_pct: Number(
        b.risk_per_trade_pct ?? nlParsed.risk_per_trade_pct ?? activeProfile.risk_per_trade_pct ?? 1.0
      ),
      daily_loss_limit_pct: Number(b.daily_loss_limit_pct ?? activeProfile.daily_loss_limit_pct ?? 2.0),
      min_net_rr: Number(b.min_net_rr ?? nlParsed.min_net_rr ?? activeProfile.min_net_rr ?? 1.65),
      max_charge_to_risk_pct: Number(
        b.max_charge_to_risk_pct ??
          nlParsed.max_charge_to_risk_pct ??
          activeProfile.max_charge_to_risk_pct ??
          17.5
      ),
      min_gross_to_cost_ratio: Number(
        b.min_gross_to_cost_ratio ??
          nlParsed.min_gross_to_cost_ratio ??
          activeProfile.min_gross_to_cost_ratio ??
          3.0
      ),
    };

    const holdoutSessions = Number(b.holdout_sessions ?? nlParsed.holdout_sessions ?? 40);
    const enabledForRun =
      Array.isArray(b.enabled_strategies) && b.enabled_strategies.length
        ? b.enabled_strategies
        : nlParsed.enabled_strategies?.length
          ? nlParsed.enabled_strategies
          : autopilotDaemon.state.enabled_strategies?.length
            ? autopilotDaemon.state.enabled_strategies
            : ALL_STRATEGIES;

    const baseline = runWalkforwardBacktest({
      symbolCandles,
      riskProfile,
      enabledStrategies: enabledForRun,
      costMultiplier: 1.0,
      compact: true,
      holdoutSessions,
      allowResearchCapital: true,
    });

    const stressed2x = runWalkforwardBacktest({
      symbolCandles,
      riskProfile,
      enabledStrategies: enabledForRun,
      costMultiplier: 2.0,
      compact: true,
      holdoutSessions,
      allowResearchCapital: true,
    });

    const baseAgg = baseline.aggregate_acceptance || {};
    const stressAgg = stressed2x.aggregate_acceptance || {};
    const oosTrades = Number(baseAgg.trades || 0);
    const oosSharpe = Number(baseAgg.trade_sharpe || 0);
    const trials = Math.max(4, Number(b.trials ?? 12));
    const dsr = deflatedSharpeRatio({
      sr: oosSharpe,
      trades: oosTrades,
      trials,
      skew: 0,
      kurtosis: 3,
    });

    res.json({
      ok: true,
      dataset,
      symbols_count: Object.keys(symbolCandles).length,
      parsed_overrides: nlParsed,
      applied_profile: {
        capital_inr: riskProfile.capital_inr,
        risk_per_trade_pct: riskProfile.risk_per_trade_pct,
        min_net_rr: riskProfile.min_net_rr,
        max_charge_to_risk_pct: riskProfile.max_charge_to_risk_pct,
        enabled_strategies: enabledForRun,
      },
      baseline_oos: {
        trades: oosTrades,
        win_rate_pct: Number(baseline.win_rate_pct || 0),
        expectancy_r: Number(baseAgg.expectancy_net_r || 0),
        sharpe: oosSharpe,
        net_pnl_inr: Number(baseline.net_pnl_inr || 0),
      },
      stress_2x_oos: {
        trades: Number(stressAgg.trades || 0),
        win_rate_pct: Number(stressed2x.win_rate_pct || 0),
        expectancy_r: Number(stressAgg.expectancy_net_r || 0),
        sharpe: Number(stressAgg.trade_sharpe || 0),
        net_pnl_inr: Number(stressed2x.net_pnl_inr || 0),
      },
      dsr: {
        ...dsr,
        pass: dsr.dsr >= 0.95 && Number(stressAgg.expectancy_net_r ?? -1) > 0,
      },
      acceptance: baseline.aggregate_acceptance,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/cnc/backtest', (req, res) => {
  try {
    const b = req.body || {};
    const mode =
      b.mode === 'swing'
        ? 'swing'
        : b.mode === 'qf_m1'
          ? 'qf_m1'
          : 'monthly_momentum';
    const capitalInr = Math.max(5000, Number(b.capital_inr ?? 30000));
    const topK = Math.max(1, Math.min(10, Number(b.top_k ?? 3)));
    const lookbackDays = Math.max(60, Math.min(365, Number(b.lookback_days ?? 252)));
    const rebalanceDays = Math.max(5, Math.min(63, Number(b.rebalance_days ?? 21)));
    const enabledStrategies =
      Array.isArray(b.enabled_strategies) && b.enabled_strategies.length
        ? b.enabled_strategies
        : CNC_STRATEGIES;

    if (mode === 'swing') {
      const base = runCncSwingBacktest({
        capitalInr,
        maxPositions: topK,
        enabledStrategies,
        costMultiplier: 1.0,
      });
      if (!base.ok) return res.status(404).json(base);
      const stress2x = runCncSwingBacktest({
        capitalInr,
        maxPositions: topK,
        enabledStrategies,
        costMultiplier: 2.0,
      });
      return res.json({
        ...base,
        mode: 'swing',
        stress_2x: {
          overall: stress2x.overall,
          out_of_sample: stress2x.out_of_sample,
        },
        current_top_picks: [],
      });
    }

    const rankingMode = mode === 'qf_m1' ? 'residual_12_1' : 'plain_12m';
    const useMarket200DmaCashGate = mode === 'qf_m1';

    const base = runCncMonthlyMomentumBacktest({
      capitalInr,
      topK,
      rebalanceDays,
      lookbackDays,
      rankingMode,
      useMarket200DmaCashGate,
      costMultiplier: 1.0,
    });
    if (!base.ok) return res.status(404).json(base);
    const stress2x = runCncMonthlyMomentumBacktest({
      capitalInr,
      topK,
      rebalanceDays,
      lookbackDays,
      rankingMode,
      useMarket200DmaCashGate,
      costMultiplier: 2.0,
    });
    return res.json({
      ...base,
      mode,
      stress_2x: {
        overall: stress2x.overall,
        out_of_sample: stress2x.out_of_sample,
      },
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/paper/comparison', (_req, res) => {
  try {
    return res.json(getPaperComparisonSummary());
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/cnc/signals', (req, res) => {
  try {
    const capitalInr = Math.max(5000, Number(req.query.capital_inr ?? 30000));
    const maxPositions = Math.max(1, Math.min(10, Number(req.query.top_k ?? 3)));
    const swing = scanCncSwingSignals({ capitalInr, maxPositions });
    const mom = runCncMonthlyMomentumBacktest({
      capitalInr,
      topK: maxPositions,
      costMultiplier: 1.0,
    });
    return res.json({
      ok: Boolean(swing.ok || mom.ok),
      date: swing.date || mom.date_range?.end || null,
      scanned: swing.scanned || mom.symbols_count || 0,
      monthly_top_picks: mom.ok ? mom.current_top_picks || [] : [],
      swing_signals: swing.ok ? swing.signals || [] : [],
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Frontend Serving (Vite dev middleware in dev, static dist in production)
// ---------------------------------------------------------------------------

async function attachFrontend() {
  const distDir = path.resolve(__dirname, 'frontend', 'dist');

  if (fs.existsSync(path.join(distDir, 'index.html'))) {
    app.use(express.static(distDir));
    app.use((req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      return res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      configFile: path.resolve(__dirname, 'frontend', 'vite.config.js'),
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }
}

export { app };

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  await attachFrontend();

  app.listen(PORT, HOST, () => {
    console.log(`Thanvish NSE Quant Terminal listening on http://${HOST}:${PORT}`);
  });
}
