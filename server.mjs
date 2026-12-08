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
  exchangeKiteRequestToken,
  getKiteLoginUrl,
} from './server/autopilot.mjs';
import {
  buildFyersAuthUrl,
  exchangeFyersAuthCode,
  fetchFyersQuotes,
  fetchKitePositionsAndMargins,
  getOfflineReliance60d,
  getUnifiedCandles,
  loadOfflineBundle,
  placeKiteOrderLive,
} from './server/providers.mjs';
import { buildPremarketBriefing, validateTradeSetup } from './server/quantValidator.mjs';
import { ALL_STRATEGIES, runWalkforwardBacktest } from './server/strategyEngine.mjs';
import {
  buildTradePipeline,
  executePaperOrBrokerOrder,
  fetchSymbolIntel,
  flattenSymbolPosition,
  getMarketClock,
  scanMarketOrb,
} from './server/tradePipeline.mjs';
import { testZeroIpTunnel } from './server/zeroIpProxy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';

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

app.post('/api/trade/execute', async (req, res) => {
  try {
    const b = req.body || {};
    const conf = String(b.confirmation || '').trim().toLowerCase();
    if (!['yes', 'approve', 'confirm'].includes(conf)) {
      return res.status(400).json({ detail: "Explicit 'yes' confirmation is required." });
    }

    if (b.route_live_kite && b.kite_ticket) {
      const kiteRes = await placeKiteOrderLive(b.kite_ticket);
      if (!kiteRes.ok) return res.json(kiteRes);
      const localRes = executePaperOrBrokerOrder({
        index: b.index || 1,
        userConfirmation: b.confirmation,
        fillPrice: b.fill_price ?? null,
      });
      return res.json({
        ok: true,
        live_kite: true,
        order_id: kiteRes.order_id,
        via_static_ip: Boolean(kiteRes.via_static_ip),
        egress_ipv6: kiteRes.egress_ipv6 || null,
        message: kiteRes.via_static_ip
          ? `Order routed to Zerodha Kite via Static IPv6 ${kiteRes.egress_ipv6} (ID: ${kiteRes.order_id})`
          : `Order routed to Zerodha Kite (ID: ${kiteRes.order_id})`,
        portfolio: localRes.portfolio,
      });
    }

    const result = executePaperOrBrokerOrder({
      index: b.index || 1,
      userConfirmation: b.confirmation,
      fillPrice: b.fill_price ?? null,
    });
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/trade/flatten', (req, res) => {
  try {
    const b = req.body || {};
    const result = flattenSymbolPosition({
      symbol: String(b.symbol || ''),
      exitPrice: Number(b.exit_price || 0),
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/intel/:symbol', (req, res) => {
  const symbol = String(req.params.symbol || 'RELIANCE').trim().toUpperCase();
  res.json(fetchSymbolIntel(symbol));
});

// ---------------------------------------------------------------------------
// Zerodha Kite & Fyers v3 OAuth Endpoints
// ---------------------------------------------------------------------------

app.get('/api/auth/kite/login-url', (_req, res) => {
  try {
    res.json({ ok: true, login_url: getKiteLoginUrl() });
  } catch (err) {
    res.status(400).json({ detail: err.message });
  }
});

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
  const result = await autopilotDaemon.start(req.body?.execution_mode || null);
  res.json(result);
});

app.post('/api/autopilot/stop', async (_req, res) => {
  const result = await autopilotDaemon.stop();
  res.json(result);
});

app.post('/api/autopilot/step', async (_req, res) => {
  const state = await autopilotDaemon.stepCycle();
  res.json({ ok: true, state });
});

app.post('/api/autopilot/panic', async (_req, res) => {
  const result = await autopilotDaemon.panicFlattenAll('USER_EMERGENCY_KILL_SWITCH');
  res.json(result);
});

app.post('/api/autopilot/reset-day', (_req, res) => {
  res.json({ ok: true, state: autopilotDaemon.resetDay() });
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
      enabledStrategies: b.enabled_strategies || ALL_STRATEGIES,
    });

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

await attachFrontend();

app.listen(PORT, HOST, () => {
  console.log(`Thanvish NSE Quant Terminal listening on http://${HOST}:${PORT}`);
});
