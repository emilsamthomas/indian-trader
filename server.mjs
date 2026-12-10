/**
 * Unified Express + Vite Server for Thanvish NSE Intraday Quant Terminal & Kite Auto-Pilot.
 * Listens on 0.0.0.0:3000 for AI Studio compatibility.
 */

import crypto from 'node:crypto';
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
  getOfflineReliance60d,
  getUnifiedCandles,
  loadOfflineBundle,
} from './server/providers.mjs';
import { buildPremarketBriefing, validateTradeSetup } from './server/quantValidator.mjs';
import { ALL_STRATEGIES, runWalkforwardBacktest } from './server/strategyEngine.mjs';
import {
  buildTradePipeline,
  fetchSymbolIntel,
  getMarketClock,
  scanMarketOrb,
} from './server/tradePipeline.mjs';
import { testZeroIpTunnel } from './server/zeroIpProxy.mjs';
import { getClosedTrades } from './server/stateStore.mjs';
import { nowIstParts } from './server/configStore.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const bootHasAppPassword = Boolean(String(process.env.APP_PASSWORD || '').trim());
if (process.env.NODE_ENV === 'production' && !bootHasAppPassword) {
  console.error(
    '[SECURITY] CRITICAL: APP_PASSWORD is unset when NODE_ENV === "production". Server is starting in fail-closed mode (all protected /api routes will return 401).'
  );
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeComparePassword(candidate, expected) {
  if (typeof candidate !== 'string' || typeof expected !== 'string' || !expected) return false;
  const candidateBuf = Buffer.from(candidate, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (candidateBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(candidateBuf, expectedBuf);
}

function extractAuthCandidate(authHeader) {
  const raw = String(authHeader || '').trim();
  if (!raw) return null;
  if (/^Bearer\s+/i.test(raw)) {
    return raw.replace(/^Bearer\s+/i, '').trim();
  }
  if (/^Basic\s+/i.test(raw)) {
    const b64 = raw.replace(/^Basic\s+/i, '').trim();
    try {
      const decoded = Buffer.from(b64, 'base64').toString('utf8');
      const colonIdx = decoded.indexOf(':');
      return colonIdx >= 0 ? decoded.slice(colonIdx + 1) : decoded;
    } catch {
      return null;
    }
  }
  return null;
}

export function createApiAuthMiddleware(getPassword = () => process.env.APP_PASSWORD) {
  const exemptPaths = new Set([
    '/api/health',
    '/api/auth/kite/callback',
    '/api/auth/fyers/callback',
  ]);
  return (req, res, next) => {
    const reqPath = req.path || req.url.split('?')[0];
    if (!reqPath.startsWith('/api')) return next();
    if (exemptPaths.has(reqPath)) return next();

    const expectedPassword = String(getPassword() || '');
    const candidate = extractAuthCandidate(req.headers?.authorization);
    if (!expectedPassword || candidate === null || !safeComparePassword(candidate, expectedPassword)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="Thanvish Quant Terminal", Bearer');
      return res.status(401).json({ ok: false, error: 'Authentication required.' });
    }
    return next();
  };
}

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(createApiAuthMiddleware());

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

app.post('/api/backtest/run', async (req, res) => {
  try {
    const b = req.body || {};
    const dataset = b.dataset || 'live_recent';
    const bundle = loadOfflineBundle();
    const symbolCandles = {};

    if (dataset === 'reliance_60d') {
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

    const report = runWalkforwardBacktest({
      symbolCandles,
      riskProfile: {
        capital_inr: Number(b.capital_inr ?? 30000),
        max_leverage: Number(b.max_leverage ?? 2.0),
        risk_per_trade_pct: Number(b.risk_per_trade_pct ?? 1.0),
        daily_loss_limit_pct: Number(b.daily_loss_limit_pct ?? 2.0),
      },
      enabledStrategies: ALL_STRATEGIES,
      compact: true,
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
