/**
 * Unattended Zerodha Kite Auto-Pilot Execution Daemon & OAuth Session Manager.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { isIP } from 'node:net';
import {
  getIntegrations,
  loadNiftyMetadata,
  nowIstParts,
  parseIstToEpoch,
  saveIntegrations,
} from './configStore.mjs';
import {
  fetchFyersQuotes,
  fetchKitePositionsAndMargins,
  getKiteHeaders,
  getUnifiedCandles,
  loadOfflineBundle,
} from './providers.mjs';
import {
  DEFAULT_RISK_PROFILE,
  computeZerodhaMisCharges,
  mergeRiskProfile,
  roundNum,
  roundToNseTick,
  sizeAndValidateSignal,
} from './riskController.mjs';
import { ALL_STRATEGIES, classifyMarketRegime, detectSignalsForSymbol } from './strategyEngine.mjs';
import { assertEgressFamily } from './egressGuard.mjs';
import { brokerOrderFetch, getZeroIpConfig } from './zeroIpProxy.mjs';
import {
  appendAuditEvent,
  appendClosedTrade,
  appendOrderAttempt,
  getClosedTrades,
  loadDaemonState,
  saveDaemonState,
  TRADER_DIR,
} from './stateStore.mjs';

const MIN_LIVE_CASH_INR = 5000.0;
const HOLIDAYS_FILE = `${TRADER_DIR}/holidays.json`;
const configuredMarketProtectionPct = process.env.MARKET_PROTECTION_PCT;
export const MARKET_PROTECTION_PCT = configuredMarketProtectionPct === undefined
  ? 1
  : Number(configuredMarketProtectionPct);

if (!Number.isFinite(MARKET_PROTECTION_PCT) || MARKET_PROTECTION_PCT <= 0) {
  throw new Error('MARKET_PROTECTION_PCT must be a positive number.');
}

export function buildKiteOrderForm({
  symbol,
  transactionType,
  qty,
  orderType = 'MARKET',
  price = null,
  triggerPrice = null,
  strategyId,
}) {
  const normalizedOrderType = orderType.toUpperCase();
  const form = new URLSearchParams({
    exchange: 'NSE',
    tradingsymbol: symbol.toUpperCase(),
    transaction_type: transactionType.toUpperCase(),
    quantity: String(parseInt(qty, 10)),
    product: 'MIS',
    order_type: normalizedOrderType,
    validity: 'DAY',
    tag: strategyId,
  });
  if (normalizedOrderType === 'MARKET') {
    form.set('market_protection', String(MARKET_PROTECTION_PCT));
  }
  if (price !== null && ['LIMIT', 'SL'].includes(normalizedOrderType)) {
    form.set('price', String(price));
  }
  if (triggerPrice !== null && ['SL', 'SL-M'].includes(normalizedOrderType)) {
    form.set('trigger_price', String(triggerPrice));
  }
  return form;
}

export function reconcilePositions(localPositions, brokerPositions) {
  const local = {};
  for (const [symbol, position] of Object.entries(localPositions || {})) {
    const quantity = Number(position.qty || 0);
    if (quantity) local[symbol.toUpperCase()] = (position.side === 'LONG' ? 1 : -1) * quantity;
  }

  const broker = {};
  for (const position of brokerPositions || []) {
    if (String(position.product || 'MIS').toUpperCase() !== 'MIS') continue;
    const symbol = String(position.tradingsymbol || '').toUpperCase();
    const quantity = Number(position.quantity ?? position.qty ?? 0);
    if (symbol && quantity) broker[symbol] = (broker[symbol] || 0) + quantity;
  }

  const differences = {};
  for (const symbol of [...new Set([...Object.keys(local), ...Object.keys(broker)])].sort()) {
    if ((local[symbol] || 0) !== (broker[symbol] || 0)) {
      differences[symbol] = { local: local[symbol] || 0, broker: broker[symbol] || 0 };
    }
  }
  return { ok: Object.keys(differences).length === 0, local_positions: local, broker_positions: broker, differences };
}

function holidayDates() {
  try {
    const data = JSON.parse(fs.readFileSync(HOLIDAYS_FILE, 'utf8'));
    const dates = Array.isArray(data) ? data : data.holidays || data.dates || [];
    return new Set(dates.map((item) => (typeof item === 'string' ? item : item.date)).filter(Boolean));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`Could not read NSE holiday calendar: ${error.message}`);
  }
}

export function hasNseHolidayCalendar() {
  return holidayDates() !== null;
}

export function isNseHoliday(date) {
  return Boolean(holidayDates()?.has(date));
}

export function checkMarketSession(date, hhmm, { requireHolidayCalendar = false, holidays: holidayOverride } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(hhmm)) {
    return { ok: false, reason: 'Invalid NSE session date/time.' };
  }
  const parsedDate = new Date(`${date}T00:00:00Z`);
  if (
    Number.isNaN(parsedDate.getTime()) ||
    parsedDate.toISOString().slice(0, 10) !== date
  ) {
    return { ok: false, reason: 'Invalid NSE session date.' };
  }
  const weekday = parsedDate.getUTCDay();
  if (weekday === 0 || weekday === 6) return { ok: false, reason: 'NSE market is closed on weekends.' };
  if (hhmm < '09:15' || hhmm > '15:30') return { ok: false, reason: 'Outside NSE market hours (09:15–15:30 IST).' };

  const dates = holidayOverride === undefined ? holidayDates() : new Set(holidayOverride);
  if (dates?.has(date)) return { ok: false, reason: `NSE market holiday on ${date}.` };
  if (requireHolidayCalendar && !dates) {
    return { ok: false, reason: 'NSE holiday calendar is missing; live entries are disabled.' };
  }
  return { ok: true, reason: null };
}

export const LIQUID_UNIVERSE = [
  'RELIANCE',
  'TCS',
  'HDFCBANK',
  'ICICIBANK',
  'INFY',
  'SBIN',
  'BHARTIARTL',
  'AXISBANK',
  'KOTAKBANK',
  'LT',
  'ITC',
  'HCLTECH',
  'SUNPHARMA',
  'TATACONSUM',
  'TATASTEEL',
  'HINDALCO',
  'NTPC',
  'ONGC',
  'BEL',
  'TECHM',
  'TITAN',
  'M&M',
  'ADANIPORTS',
  'COALINDIA',
];

export function getKiteLoginUrl() {
  const cfg = getIntegrations(false).kite;
  const apiKey = (cfg.api_key || '').trim();
  if (!apiKey) {
    throw new Error('Save your Zerodha Kite API Key in Settings first.');
  }
  return `https://kite.zerodha.com/connect/login?v=3&api_key=${encodeURIComponent(apiKey)}`;
}

export async function exchangeKiteRequestToken(requestToken) {
  const cfg = getIntegrations(false).kite;
  const apiKey = (cfg.api_key || '').trim();
  const apiSecret = (cfg.api_secret || '').trim();
  if (!apiKey || !apiSecret) {
    return { ok: false, error: 'Both Kite API Key and Kite API Secret are required for token exchange.' };
  }
  const checksum = crypto
    .createHash('sha256')
    .update(`${apiKey}${requestToken.trim()}${apiSecret}`)
    .digest('hex');

  const form = new URLSearchParams({
    api_key: apiKey,
    request_token: requestToken.trim(),
    checksum,
  });

  try {
    const resp = await fetch('https://api.kite.trade/session/token', {
      method: 'POST',
      headers: { 'X-Kite-Version': '3' },
      body: form,
    });
    const body = await resp.json();
    if (resp.status === 200 && body.status === 'success') {
      const token = body.data?.access_token || '';
      const userId = body.data?.user_id || '';
      saveIntegrations({ kite: { access_token: token } });
      return { ok: true, user_id: userId, message: `Zerodha Kite session active for ${userId}!` };
    }
    return { ok: false, error: body.message || `Kite HTTP ${resp.status}` };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function kitePlaceMisOrder({
  symbol,
  transactionType,
  qty,
  orderType = 'MARKET',
  price = null,
  triggerPrice = null,
  tag = 'thanvish_auto',
}) {
  const clientOrderId = crypto.randomUUID();
  const strategyId = String(getIntegrations(false).compliance?.strategy_id || '').trim();
  const recordAttempt = (status, details = {}) =>
    appendOrderAttempt({
      clientOrderId,
      timestamp: new Date().toISOString(),
      status,
      details: { symbol: symbol.toUpperCase(), transactionType, qty, orderType, tag, strategyId, ...details },
    });
  const headers = getKiteHeaders();
  if (!headers) {
    recordAttempt('BLOCKED', { error: 'Kite API Key / Access Token missing.' });
    return { ok: false, client_order_id: clientOrderId, error: 'Kite API Key / Access Token missing.' };
  }
  if (!strategyId || strategyId.length > 20) {
    recordAttempt('BLOCKED', { error: 'Broker-approved Strategy ID must be configured and at most 20 characters.' });
    return {
      ok: false,
      client_order_id: clientOrderId,
      error: 'Broker-approved Strategy ID must be configured and at most 20 characters.',
    };
  }

  const form = buildKiteOrderForm({
    symbol,
    transactionType,
    qty,
    orderType,
    price,
    triggerPrice,
    strategyId,
  });

  recordAttempt('PERSISTED');
  try {
    const resp = await brokerOrderFetch('https://api.kite.trade/orders/regular', {
      method: 'POST',
      headers,
      body: form,
      timeoutMs: 12000,
      requireStaticIp: true,
    });
    const body = await resp.json();
    if (resp.status === 200 && body.status === 'success') {
      recordAttempt('ACKNOWLEDGED', { broker_order_id: body.data?.order_id });
      return {
        ok: true,
        order_id: body.data?.order_id,
        client_order_id: clientOrderId,
        via_static_ip: resp.via_static_ip,
        egress_ipv6: resp.egress_ipv6,
      };
    }
    const error = body.message || `HTTP ${resp.status}`;
    recordAttempt('REJECTED', { error, http_status: resp.status });
    return { ok: false, client_order_id: clientOrderId, error };
  } catch (err) {
    recordAttempt('OUTCOME_UNKNOWN', { error: err.message });
    try {
      const orders = await kiteFetchOpenOrders();
      const matchingOrders = orders.filter((order) => {
        const orderAgeMs = Date.now() - Date.parse(order.order_timestamp || '');
        return order.tag === strategyId &&
          String(order.tradingsymbol).toUpperCase() === symbol.toUpperCase() &&
          String(order.transaction_type).toUpperCase() === transactionType.toUpperCase() &&
          Number(order.quantity) === Number(qty) &&
          String(order.order_type).toUpperCase() === orderType.toUpperCase() &&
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
      ambiguous: true,
      error: `Order outcome unknown; open orders were checked and no matching order was found. Do not retry automatically. ${err.message}`,
    };
  }
}

async function kiteFetchOpenOrders() {
  const headers = getKiteHeaders();
  if (!headers) throw new Error('Kite API Key / Access Token missing.');
  const resp = await brokerOrderFetch('https://api.kite.trade/orders', {
    headers,
    timeoutMs: 8000,
    requireStaticIp: true,
  });
  const body = await resp.json();
  if (resp.status !== 200 || body.status !== 'success') {
    throw new Error(body.message || `Kite HTTP ${resp.status}`);
  }
  return body.data || [];
}

async function kiteModifySlOrder(orderId, qty, newTrigger, newLimitPrice) {
  const headers = getKiteHeaders();
  if (!headers) return { ok: false, error: 'Kite headers missing.' };
  const form = new URLSearchParams({
    order_type: 'SL',
    quantity: String(parseInt(qty, 10)),
    trigger_price: String(newTrigger),
    price: String(newLimitPrice),
    validity: 'DAY',
  });
  try {
    const resp = await brokerOrderFetch(`https://api.kite.trade/orders/regular/${orderId}`, {
      method: 'PUT',
      headers,
      body: form,
      timeoutMs: 12000,
      requireStaticIp: true,
    });
    const body = await resp.json();
    if (resp.status === 200 && body.status === 'success') {
      return { ok: true, order_id: orderId, via_static_ip: resp.via_static_ip };
    }
    return { ok: false, error: body.message || `HTTP ${resp.status}` };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function kiteCancelOrder(orderId) {
  const headers = getKiteHeaders();
  if (!headers || !orderId) return { ok: false, error: 'Missing order_id or Kite headers.' };
  try {
    const resp = await brokerOrderFetch(`https://api.kite.trade/orders/regular/${orderId}`, {
      method: 'DELETE',
      headers,
      timeoutMs: 12000,
      requireStaticIp: true,
    });
    const body = await resp.json();
    return {
      ok: resp.status === 200 && body.status === 'success',
      via_static_ip: resp.via_static_ip,
      raw: body,
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function kiteFetchOrderInfo(orderId) {
  const headers = getKiteHeaders();
  if (!headers || !orderId) return null;
  try {
    const resp = await brokerOrderFetch(`https://api.kite.trade/orders/${orderId}`, {
      headers,
      timeoutMs: 8000,
      requireStaticIp: true,
    });
    const body = await resp.json();
    if (resp.status === 200 && Array.isArray(body.data) && body.data.length) {
      return body.data[body.data.length - 1];
    }
  } catch {
    // ignore
  }
  return null;
}

export async function cancelKiteOrderAndVerify(
  orderId,
  cancelOrder = kiteCancelOrder,
  fetchOrderInfo = kiteFetchOrderInfo,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
) {
  let cancel = await cancelOrder(orderId);
  for (let retry = 0; !cancel.ok && retry < 2; retry += 1) {
    await wait(300);
    cancel = await cancelOrder(orderId);
  }

  const orderInfo = await fetchOrderInfo(orderId);
  const status = String(orderInfo?.status || 'UNKNOWN').toUpperCase();
  return { ok: status === 'CANCELLED', status, orderInfo };
}

class AutoPilotDaemon {
  constructor() {
    this.timer = null;
    this.stepping = false;
    const defaults = this.defaultState();
    this.state = loadDaemonState(defaults);
    this.state.closed_trades = getClosedTrades();
  }

  defaultState() {
    return {
      running: false,
      execution_mode: 'live_paper',
      poll_seconds: 15,
      session_date: nowIstParts().date,
      sim_clock: '2026-10-19 09:30',
      risk_profile: { ...DEFAULT_RISK_PROFILE },
      enabled_strategies: [...ALL_STRATEGIES],
      strategy_acceptance: null,
      watchlist: [...LIQUID_UNIVERSE],
      regime: {
        regime: 'SCANNING',
        breadth_above_vwap_pct: 50.0,
        avg_choppiness: 50.0,
        summary: 'Waiting for first scan cycle.',
      },
      day_state: {
        realized_pnl_inr: 0.0,
        unrealized_pnl_inr: 0.0,
        total_charges_inr: 0.0,
        trades_taken: 0,
        wins: 0,
        losses: 0,
        consecutive_losses: 0,
        kill_switch_triggered: false,
        open_positions: {},
        trade_to_trade_excluded: [],
      },
      reconciliation: { ok: true, differences: {}, checked_at: null },
      closed_trades: [],
      latest_signals: [],
      audit_log: [],
      last_heartbeat_ist: null,
    };
  }

  logEvent(level, message) {
    const now = nowIstParts();
    const entry = { time: now.hhmmss, level, message };
    this.state.audit_log.unshift(entry);
    this.state.audit_log = this.state.audit_log.slice(0, 80);
    appendAuditEvent({ timestamp: `${now.date} ${now.hhmmss}`, level, message });
    this.save();
  }

  save() {
    saveDaemonState(this.state);
  }

  updateConfig({ executionMode, riskProfile, enabledStrategies, pollSeconds }) {
    if (['live_paper', 'kite_live', 'replay_sim'].includes(executionMode)) {
      this.state.execution_mode = executionMode;
    }
    if (riskProfile) {
      this.state.risk_profile = mergeRiskProfile({ ...this.state.risk_profile, ...riskProfile });
    }
    if (Array.isArray(enabledStrategies)) {
      const valid = enabledStrategies.filter((s) => ALL_STRATEGIES.includes(s));
      if (valid.length) this.state.enabled_strategies = valid;
    }
    if (pollSeconds && Number(pollSeconds) >= 5 && Number(pollSeconds) <= 120) {
      this.state.poll_seconds = parseInt(pollSeconds, 10);
    }
    this.save();
    return this.getPublicState();
  }

  recordStrategyAcceptance(dataset, report) {
    this.state.strategy_acceptance = {
      dataset,
      assessed_at: new Date().toISOString(),
      out_of_sample: report.out_of_sample === true,
      aggregate_acceptance: {
        trades: Number(report.aggregate_acceptance?.trades || 0),
        expectancy_net_r: Number(report.aggregate_acceptance?.expectancy_net_r || 0),
        trade_sharpe: Number(report.aggregate_acceptance?.trade_sharpe || 0),
        acceptance_passed: Boolean(report.aggregate_acceptance?.acceptance_passed),
      },
      by_strategy: Object.fromEntries(
        ALL_STRATEGIES.map((strategy) => {
          const stats = report.by_strategy?.[strategy] || {};
          return [
            strategy,
            {
              trades: Number(stats.trades || 0),
              expectancy_net_r: Number(stats.expectancy_net_r || 0),
              trade_sharpe: Number(stats.trade_sharpe || 0),
              acceptance_passed: Boolean(stats.acceptance_passed),
            },
          ];
        })
      ),
    };
    this.save();
    return this.state.strategy_acceptance;
  }

  async start(executionMode = null) {
    const requestedMode = executionMode || this.state.execution_mode;
    if (!['live_paper', 'kite_live', 'replay_sim'].includes(requestedMode)) {
      return { ok: false, error: `Unsupported execution mode: ${requestedMode}` };
    }

    if (requestedMode === 'kite_live') {
      const compliance = getIntegrations(false).compliance || {};
      if (!compliance.self_certified) {
        return { ok: false, error: 'KITE LIVE is disabled until broker algo onboarding and self-certification are completed.' };
      }
      if (!compliance.strategy_id || compliance.strategy_id.length > 20) {
        return { ok: false, error: 'Configure the broker-approved Strategy ID (maximum 20 characters) before arming live trading.' };
      }
      if (!getZeroIpConfig().active) {
        return { ok: false, error: 'KITE LIVE is disabled until the approved Zero IP static IPv6 route is configured and enabled.' };
      }
      const whitelistIp = String(process.env.KITE_WHITELIST_IP || '').trim();
      const expectedFamily = isIP(whitelistIp);
      if (!expectedFamily) {
        return { ok: false, error: 'KITE LIVE requires a valid KITE_WHITELIST_IP address before arming.' };
      }
      const egress = await assertEgressFamily(expectedFamily);
      if (!egress.ok) {
        this.logEvent(
          'ERROR',
          `KITE LIVE egress family mismatch: whitelisted ${whitelistIp} (IPv${expectedFamily}); observed ${egress.address || 'unavailable'} (IPv${egress.family || 'unknown'}).`
        );
        return { ok: false, error: 'KITE LIVE is disabled because Zero IP egress does not match KITE_WHITELIST_IP.' };
      }
      const headers = getKiteHeaders();
      if (!headers) {
        return { ok: false, error: 'Kite API Key and current-session OAuth access token are required for live trading.' };
      }
      const acct = await fetchKitePositionsAndMargins();
      if (!acct) {
        return { ok: false, error: 'Could not verify the current Kite session and broker positions; live trading remains disarmed.' };
      }
      const cash = Number(acct.available_cash || 0);
      if (cash < MIN_LIVE_CASH_INR) {
        return {
          ok: false,
          error: `Cannot arm KITE LIVE: Zerodha available cash is Rs ${cash.toFixed(2)} (minimum Rs ${MIN_LIVE_CASH_INR.toFixed(0)} needed for fee-viable sizing).`,
        };
      }
      const evidence = this.state.strategy_acceptance;
      const failedStrategies = (this.state.enabled_strategies || ALL_STRATEGIES).filter((strategy) => {
        const stats = evidence?.by_strategy?.[strategy];
        return (
          evidence?.out_of_sample !== true ||
          stats?.acceptance_passed !== true ||
          Number(stats?.trades || 0) < 30
        );
      });
      const aggregate = evidence?.aggregate_acceptance;
      const aggregateFailed = (
        evidence?.out_of_sample !== true ||
        aggregate?.acceptance_passed !== true ||
        Number(aggregate?.trades || 0) < 200
      );
      if (failedStrategies.length || aggregateFailed) {
        return {
          ok: false,
          error: `Live trading requires out-of-sample results with at least 30 trades per enabled strategy and 200 aggregate trades (expectancy > 0.05R net and trade Sharpe > 0.5). Failed strategies: ${failedStrategies.join(', ') || 'none'}; aggregate: ${aggregateFailed ? 'failed' : 'passed'}.`,
        };
      }
    }

    this.state.execution_mode = requestedMode;
    const today = nowIstParts().date;
    if (this.state.execution_mode !== 'replay_sim' && this.state.session_date !== today) {
      this.resetDay(today);
    }

    if (this.state.running && this.timer) {
      return { ok: true, state: this.getPublicState() };
    }

    this.state.running = true;
    const zip = getZeroIpConfig();
    if (zip.active) {
      this.logEvent('INFO', `Static IPv6 Order Egress ACTIVE via ${zip.ipv6} (Snipy Zero IP — orders only).`);
    } else if (this.state.execution_mode === 'kite_live') {
      this.logEvent('INFO', 'Order Egress: Direct (enable Snipy Zero IP in Settings for SEBI static IPv6 whitelisting).');
    }
    this.logEvent('INFO', `Auto-Pilot STARTED in [${this.state.execution_mode.toUpperCase()}] mode.`);
    this.save();
    this.scheduleNextTick(100);
    return { ok: true, state: this.getPublicState() };
  }

  scheduleNextTick(delayMs) {
    if (this.timer) clearTimeout(this.timer);
    if (!this.state.running) return;
    this.timer = setTimeout(async () => {
      if (!this.state.running) return;
      try {
        await this.stepCycle();
      } catch (err) {
        this.logEvent('ERROR', `Cycle error: ${err.message}`);
      }
      if (this.state.running) {
        const waitMs =
          (this.state.execution_mode === 'replay_sim' ? 2 : Number(this.state.poll_seconds || 15)) * 1000;
        this.scheduleNextTick(waitMs);
      }
    }, delayMs);
  }

  async stop() {
    this.state.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.logEvent('WARN', 'Auto-Pilot PAUSED by user (existing positions remain tracked).');
    return { ok: true, state: this.getPublicState() };
  }

  resetDay(newDate = null) {
    if (Object.keys(this.state.day_state.open_positions || {}).length > 0) {
      throw new Error('Cannot reset the trading day while positions remain open.');
    }
    const d = newDate || nowIstParts().date;
    if (d === this.state.session_date) {
      throw new Error('Daily counters and the kill switch can only reset on a new trading date.');
    }
    this.state.session_date = d;
    this.state.sim_clock = '2026-10-19 09:30';
    this.state.day_state = {
      realized_pnl_inr: 0.0,
      unrealized_pnl_inr: 0.0,
      total_charges_inr: 0.0,
      trades_taken: 0,
      wins: 0,
      losses: 0,
      consecutive_losses: 0,
      kill_switch_triggered: false,
      open_positions: {},
      trade_to_trade_excluded: [],
    };
    this.state.closed_trades = [];
    this.logEvent('INFO', `Session counters & Kill-Switch reset for ${d}.`);
    return this.getPublicState();
  }

  async panicFlattenAll(reason = 'MANUAL_PANIC_BUTTON') {
    this.state.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const dstate = this.state.day_state;
    dstate.kill_switch_triggered = true;
    const openPos = dstate.open_positions || {};
    for (const sym of Object.keys(openPos)) {
      const pos = openPos[sym];
      const ltp = Number(pos.last_price || pos.entry);
      await this.closePosition(sym, pos, ltp, reason);
    }
    this.logEvent('CRITICAL', `KILL-SWITCH ENGAGED (${reason}): All positions flattened & trading locked.`);
    const remaining = Object.keys(dstate.open_positions || {});
    return {
      ok: remaining.length === 0,
      error: remaining.length ? `Could not confirm exits for: ${remaining.join(', ')}` : undefined,
      state: this.getPublicState(),
    };
  }

  async stepCycle() {
    if (this.stepping) return this.getPublicState();
    this.stepping = true;
    try {
      const execMode = this.state.execution_mode;
      const prof = mergeRiskProfile(this.state.risk_profile);
      const dstate = this.state.day_state;
      const metaMap = loadNiftyMetadata();
      let entriesHalted = false;

      if (execMode === 'kite_live') {
        const account = await fetchKitePositionsAndMargins();
        let reconciliation;
        if (!account || !Array.isArray(account.positions)) {
          reconciliation = {
            ok: false,
            differences: { broker: 'Broker positions unavailable' },
            checked_at: new Date().toISOString(),
          };
          if (JSON.stringify(this.state.reconciliation?.differences) !== JSON.stringify(reconciliation.differences)) {
            this.logEvent('CRITICAL', 'Broker reconciliation unavailable; new entries halted.');
          }
        } else {
          reconciliation = reconcilePositions(dstate.open_positions, account.positions);
          reconciliation.checked_at = new Date().toISOString();
          if (!reconciliation.ok && JSON.stringify(this.state.reconciliation?.differences) !== JSON.stringify(reconciliation.differences)) {
            this.logEvent(
              'CRITICAL',
              `Broker/local position mismatch; new entries halted: ${JSON.stringify(reconciliation.differences)}`
            );
          }
        }
        this.state.reconciliation = reconciliation;
        entriesHalted = !reconciliation.ok;
      } else {
        this.state.reconciliation = { ok: true, differences: {}, checked_at: new Date().toISOString() };
      }

      let nowHhmm;
      let sessionDate;
      let candleMap;
      if (execMode === 'replay_sim') {
        const curClock = this.state.sim_clock || '2026-10-19 09:30';
        [sessionDate] = curClock.split(' ');
        nowHhmm = curClock.split(' ')[1].slice(0, 5);
        const sessionCheck = checkMarketSession(sessionDate, nowHhmm);
        if (!sessionCheck.ok) {
          this.logEvent('WARN', `Cycle skipped: ${sessionCheck.reason}`);
          return this.getPublicState();
        }
        candleMap = this.fetchReplayUniverse(curClock);

        const [datePart, timePart] = curClock.split(' ');
        const [hh, mm] = timePart.split(':').map(Number);
        const nextTotal = hh * 60 + mm + 5;
        const nh = String(Math.floor(nextTotal / 60)).padStart(2, '0');
        const nm = String(nextTotal % 60).padStart(2, '0');
        const nextHm = `${nh}:${nm}`;
        if (nextHm > '15:15') {
          this.state.running = false;
          this.logEvent('INFO', 'Replay trading day completed at 15:15 IST.');
        } else {
          this.state.sim_clock = `${datePart} ${nextHm}`;
        }
      } else {
        const now = nowIstParts();
        sessionDate = now.date;
        nowHhmm = now.hhmm;
        const sessionCheck = checkMarketSession(sessionDate, nowHhmm);
        if (!sessionCheck.ok) {
          if (this.state._last_session_warning !== sessionCheck.reason) {
            this.logEvent('WARN', `Cycle skipped: ${sessionCheck.reason}`);
            this.state._last_session_warning = sessionCheck.reason;
          }
          return this.getPublicState();
        }
        this.state._last_session_warning = null;
        if (execMode === 'kite_live' && !hasNseHolidayCalendar()) {
          if (!this.state._holiday_calendar_warning) {
            this.logEvent('CRITICAL', 'NSE holiday calendar is missing; existing positions remain managed, new entries are halted.');
            this.state._holiday_calendar_warning = true;
          }
          entriesHalted = true;
        } else {
          this.state._holiday_calendar_warning = false;
        }
        candleMap = await this.fetchLiveUniverse();
      }

      this.state.last_heartbeat_ist = `${nowHhmm} IST (${execMode})`;

      // 1. Manage open positions
      let unrealizedSum = 0.0;
      const openPositions = dstate.open_positions || {};
      for (const sym of Object.keys(openPositions)) {
        const pos = openPositions[sym];
        const candles = candleMap[sym] || [];
        if (!candles.length) continue;
        const bar = candles[candles.length - 1];
        const ltp = Number(bar.close);
        pos.last_price = ltp;
        const isLong = pos.side === 'LONG';
        const qty = parseInt(pos.qty, 10);

        const grossMtm = (isLong ? ltp - pos.entry : pos.entry - ltp) * qty;
        const estCh = computeZerodhaMisCharges(pos.side, pos.entry, ltp, qty).total;
        const netMtm = roundNum(grossMtm - estCh, 2);
        pos.unrealized_pnl_inr = netMtm;

        if (execMode === 'kite_live' && getKiteHeaders() && pos.kite_sl_order_id && !String(pos.kite_sl_order_id).startsWith('SIM-')) {
          const slInfo = await kiteFetchOrderInfo(pos.kite_sl_order_id);
          if (slInfo && slInfo.status === 'COMPLETE') {
            const fillP = Number(slInfo.average_price || pos.current_stop);
            await this.recordClosedPosition(sym, pos, fillP, 'KITE_EXCHANGE_SL_FILLED');
            continue;
          }
        }

        const hiCheck = Number(bar.high);
        const loCheck = Number(bar.low);
        if (!Number.isFinite(hiCheck) || !Number.isFinite(loCheck)) {
          this.logEvent('CRITICAL', `${sym} has invalid live/replay bar high-low; position management skipped.`);
          unrealizedSum += netMtm;
          continue;
        }

        if (isLong && loCheck <= pos.current_stop) {
          await this.closePosition(sym, pos, pos.current_stop, pos.be_locked ? 'TRAILED_STOP' : 'STOP_LOSS');
        } else if (!isLong && hiCheck >= pos.current_stop) {
          await this.closePosition(sym, pos, pos.current_stop, pos.be_locked ? 'TRAILED_STOP' : 'STOP_LOSS');
        } else if (isLong && hiCheck >= pos.target) {
          await this.closePosition(sym, pos, pos.target, 'TARGET_HIT');
        } else if (!isLong && loCheck <= pos.target) {
          await this.closePosition(sym, pos, pos.target, 'TARGET_HIT');
        } else if (nowHhmm >= pos.flat_by) {
          await this.closePosition(sym, pos, ltp, `AUTO_SQUAREOFF_${pos.flat_by}`);
        } else {
          unrealizedSum += netMtm;
          await this.maybeUpgradeTrailingStop(sym, pos, hiCheck, loCheck, execMode);
        }
      }

      dstate.unrealized_pnl_inr = roundNum(unrealizedSum, 2);

      // 2. Daily Loss Circuit Breaker
      const maxDailyLoss = Number(prof.capital_inr) * (Number(prof.daily_loss_limit_pct) / 100.0);
      const totalDayPnl = Number(dstate.realized_pnl_inr) + Number(dstate.unrealized_pnl_inr);
      if (!dstate.kill_switch_triggered && totalDayPnl <= -maxDailyLoss) {
        dstate.kill_switch_triggered = true;
        this.logEvent(
          'CRITICAL',
          `DAILY LOSS CIRCUIT BREAKER HIT (${totalDayPnl >= 0 ? '+' : ''}${totalDayPnl.toFixed(2)} ₹ <= -${maxDailyLoss.toFixed(2)} ₹). Flattening all!`
        );
        for (const sym of Object.keys(openPositions)) {
          const pObj = openPositions[sym];
          await this.closePosition(sym, pObj, Number(pObj.last_price || pObj.entry), 'DAILY_LOSS_KILL_SWITCH');
        }
        return this.getPublicState();
      }

      // 3. Classify Regime & Scan All 4 Strategies
      const regimeInfo = classifyMarketRegime(candleMap);
      this.state.regime = regimeInfo;

      let candidates = [];
      for (const [sym, candles] of Object.entries(candleMap)) {
        if (sym in openPositions) continue;
        const sigs = detectSignalsForSymbol(sym, candles, regimeInfo, this.state.enabled_strategies);
        if (sigs.length) candidates.push(sigs[0]);
      }
      candidates.sort((a, b) => b.score - a.score);
      this.state.latest_signals = candidates.slice(0, 8);

      let entryProf = prof;
      if (execMode === 'kite_live' && getKiteHeaders()) {
        const acct = await fetchKitePositionsAndMargins();
        if (acct) {
          const liveCash = Number(acct.available_cash || 0);
          if (liveCash < MIN_LIVE_CASH_INR) {
            if (!this.state._low_cash_warned) {
              this.logEvent(
                'CRITICAL',
                `Zerodha cash Rs ${liveCash.toFixed(2)} < Rs ${MIN_LIVE_CASH_INR.toFixed(0)}: new entries disabled (exits still managed).`
              );
              this.state._low_cash_warned = true;
            }
            candidates = [];
          } else {
            this.state._low_cash_warned = false;
            entryProf = { ...prof, capital_inr: Math.min(Number(prof.capital_inr), liveCash) };
          }
        }
      }

      // 4. Execute Top Qualified Signals
      if (
        !dstate.kill_switch_triggered &&
        !entriesHalted &&
        this.state.reconciliation.ok &&
        nowHhmm >= prof.no_entry_before &&
        nowHhmm <= prof.no_entry_after &&
        dstate.trades_taken < parseInt(prof.max_trades_per_day, 10) &&
        Object.keys(openPositions).length < parseInt(prof.max_concurrent_positions, 10)
      ) {
        for (const sig of candidates) {
          if (!this.state.running || dstate.kill_switch_triggered) break;
          if (Object.keys(openPositions).length >= parseInt(prof.max_concurrent_positions, 10)) break;
          if (dstate.trades_taken >= parseInt(prof.max_trades_per_day, 10)) break;
          if (sig.score < 70) continue;

          const sMeta = metaMap[sig.symbol] || {};
          const symbolCandles = candleMap[sig.symbol] || [];
          const previousDay = symbolCandles.filter((bar) => String(bar.ist || '').slice(0, 10) < sessionDate).at(-1);
          const circuitBandPct = Number(sMeta.band);
          const previousClose = Number(previousDay?.close || 0);
          const circuitBand =
            circuitBandPct > 0 && previousClose > 0
              ? {
                  lower: previousClose * (1 - circuitBandPct / 100),
                  upper: previousClose * (1 + circuitBandPct / 100),
                }
              : null;
          if (execMode === 'kite_live' && !circuitBand) {
            entriesHalted = true;
            this.state._circuit_band_warnings ||= {};
            if (!this.state._circuit_band_warnings[sig.symbol]) {
              this.logEvent('CRITICAL', `${sig.symbol} circuit-band data is unavailable; live entry blocked.`);
              this.state._circuit_band_warnings[sig.symbol] = true;
            }
            continue;
          }
          if (circuitBand) {
            this.state._circuit_band_warnings ||= {};
            this.state._circuit_band_warnings[sig.symbol] = false;
          }
          const sized = sizeAndValidateSignal({
            symbol: sig.symbol,
            side: sig.side,
            entryPrice: sig.entry,
            rawStop: sig.stop,
            rawTarget: sig.target,
            cas: Boolean(sMeta.cas ?? true),
            riskProfile: entryProf,
            dayState: dstate,
            nowHhmm,
            circuitBand,
          });
          if (!sized.approved) continue;

          await this.openPosition(sig, sized, execMode, nowHhmm);
        }
      }

      return this.getPublicState();
    } finally {
      this.stepping = false;
      this.save();
    }
  }

  async openPosition(sig, sized, execMode, nowHhmm) {
    const sym = sized.symbol;
    let qty = sized.qty;
    let fillPrice = sized.entry;
    let kiteEntryId = null;
    let kiteSlId = null;

    const hasLiveKiteToken = execMode === 'kite_live' && Boolean(getKiteHeaders());
    if (execMode === 'kite_live' && !hasLiveKiteToken) {
      this.logEvent('CRITICAL', `Live entry blocked for ${sym}: Kite session is unavailable.`);
      this.state.reconciliation = {
        ok: false,
        differences: { [sym]: 'Kite session unavailable' },
        checked_at: new Date().toISOString(),
      };
      return;
    }
    if (hasLiveKiteToken) {
      const entRes = await kitePlaceMisOrder({
        symbol: sym,
        transactionType: sized.entry_transaction,
        qty,
        orderType: 'MARKET',
        tag: 'thanvish_ent',
      });
      if (!entRes.ok) {
        this.logEvent('ERROR', `Kite entry rejected for ${sym}: ${entRes.error}`);
        return;
      }
      kiteEntryId = entRes.order_id;
      await new Promise((r) => setTimeout(r, 900));
      let info = await kiteFetchOrderInfo(kiteEntryId);
      if (info?.status === 'REJECTED') {
        this.logEvent('ERROR', `Kite rejected ${sym} (${info.status_message})`);
        return;
      }
      if (info?.status !== 'COMPLETE') {
        const cancel = await this.cancelOrderAndVerify(kiteEntryId);
        if (cancel.status === 'COMPLETE') {
          info = cancel.orderInfo;
        } else if (cancel.status === 'CANCELLED' && Number(info?.filled_quantity || 0) > 0) {
          qty = Number(info.filled_quantity);
        } else {
          this.state.reconciliation = {
            ok: false,
            differences: { [sym]: `Entry order outcome unconfirmed (${cancel.status})` },
            checked_at: new Date().toISOString(),
          };
          this.logEvent('CRITICAL', `${sym} entry order could not be confirmed or cancelled; new entries halted.`);
          return;
        }
      }
      if (!info || Number(info.average_price || 0) <= 0) {
        this.state.reconciliation = {
          ok: false,
          differences: { [sym]: 'Entry fill price unavailable' },
          checked_at: new Date().toISOString(),
        };
        this.logEvent('CRITICAL', `${sym} entry fill price is unavailable; new entries halted.`);
        return;
      }
      fillPrice = Number(info.average_price);

      const position = {
        ...sized,
        qty,
        notional_inr: roundNum(fillPrice * qty, 2),
        entry: fillPrice,
        last_price: fillPrice,
        current_stop: sized.stop,
        be_locked: false,
        strategy: sig.strategy,
        score: sig.score,
        rationale: sig.rationale,
        entry_time: nowHhmm,
        unrealized_pnl_inr: -sized.charges_inr,
        kite_entry_order_id: kiteEntryId,
        kite_entry_client_order_id: entRes.client_order_id,
        kite_sl_order_id: null,
      };
      this.state.day_state.open_positions[sym] = position;
      this.state.day_state.trades_taken += 1;
      this.save();

      const slRes = await kitePlaceMisOrder({
        symbol: sym,
        transactionType: sized.exit_transaction,
        qty,
        orderType: 'SL',
        triggerPrice: sized.stop,
        price: sized.sl_order_limit_price,
        tag: 'thanvish_sl',
      });
      if (slRes.ok) {
        kiteSlId = slRes.order_id;
        await new Promise((resolve) => setTimeout(resolve, 200));
        const slInfo = await kiteFetchOrderInfo(kiteSlId);
        if (!slInfo || !['OPEN', 'TRIGGER PENDING'].includes(String(slInfo.status).toUpperCase())) {
          const cancel = await this.cancelOrderAndVerify(kiteSlId);
          if (cancel.status === 'COMPLETE') {
            await this.recordClosedPosition(
              sym,
              position,
              Number(cancel.orderInfo?.average_price || sized.stop),
              'KITE_EXCHANGE_SL_FILLED'
            );
            return;
          }
          if (!cancel.ok) {
            this.state.reconciliation = {
              ok: false,
              differences: { [sym]: `Protective stop status and cancellation unconfirmed (${cancel.status})` },
              checked_at: new Date().toISOString(),
            };
            this.logEvent('CRITICAL', `${sym} stop status/cancellation unconfirmed; no exit sent to avoid double fill.`);
            return;
          }
          this.logEvent('CRITICAL', `Exchange SL status for ${sym} is invalid; stop cancellation verified, emergency flattening.`);
          const emergency = await this.flattenUnprotectedPosition(sym, position, sized.exit_transaction);
          if (!emergency.ok) {
            this.state.reconciliation = {
              ok: false,
              differences: { [sym]: `Unprotected entry; emergency flatten failed: ${emergency.error}` },
              checked_at: new Date().toISOString(),
            };
            this.logEvent('CRITICAL', `${sym} may remain open without a verified stop; new entries halted.`);
          }
          return;
        }
        position.kite_sl_order_id = kiteSlId;
        position.kite_sl_client_order_id = slRes.client_order_id;
        this.logEvent(
          'TRADE',
          `ENTERED ${sized.side} ${qty} ${sym} @ ₹${fillPrice.toFixed(2)} [${sig.strategy}] with verified exchange stop.`
        );
        return;
      } else {
        this.logEvent('CRITICAL', `Exchange SL failed on ${sym} (${slRes.error}) — emergency flattening entry!`);
        const emergency = await this.flattenUnprotectedPosition(sym, position, sized.exit_transaction);
        if (!emergency.ok) {
          this.state.reconciliation = {
            ok: false,
            differences: { [sym]: `Protective stop placement and emergency flatten failed: ${emergency.error}` },
            checked_at: new Date().toISOString(),
          };
          this.logEvent('CRITICAL', `${sym} may remain open without a protective stop; new entries halted.`);
        }
        return;
      }
    } else {
      const tSz = sized.tick;
      fillPrice = roundToNseTick(sized.entry + (sized.side === 'LONG' ? tSz : -tSz));
      if (execMode === 'kite_live') {
        const ts = Date.now().toString().slice(-6);
        kiteEntryId = `SIM-ENT-${ts}`;
        kiteSlId = `SIM-SL-${ts}`;
      }
    }

    this.state.day_state.open_positions[sym] = {
      ...sized,
      entry: fillPrice,
      last_price: fillPrice,
      current_stop: sized.stop,
      be_locked: false,
      strategy: sig.strategy,
      score: sig.score,
      rationale: sig.rationale,
      entry_time: nowHhmm,
      unrealized_pnl_inr: -sized.charges_inr,
      kite_entry_order_id: kiteEntryId,
      kite_sl_order_id: kiteSlId,
    };
    this.state.day_state.trades_taken += 1;
    this.logEvent(
      'TRADE',
      `ENTERED ${sized.side} ${qty} ${sym} @ ₹${fillPrice.toFixed(2)} [${sig.strategy}] | SL ₹${sized.stop.toFixed(2)} | TGT ₹${sized.target.toFixed(2)} | MaxRisk ₹${sized.net_max_loss_inr.toFixed(0)}`
    );
  }

  async flattenUnprotectedPosition(sym, position, transactionType) {
    const flattenRes = await kitePlaceMisOrder({
      symbol: sym,
      transactionType,
      qty: position.qty,
      orderType: 'MARKET',
      tag: 'thanvish_emg',
    });
    if (!flattenRes.ok) return { ok: false, error: flattenRes.error };
    await new Promise((resolve) => setTimeout(resolve, 700));
    const info = await kiteFetchOrderInfo(flattenRes.order_id);
    if (!info || info.status !== 'COMPLETE' || Number(info.average_price || 0) <= 0) {
      return { ok: false, error: 'Emergency flatten fill could not be confirmed.' };
    }
    await this.recordClosedPosition(sym, position, Number(info.average_price), 'EMERGENCY_UNPROTECTED_ENTRY');
    return { ok: true };
  }

  async maybeUpgradeTrailingStop(sym, pos, hiCheck, loCheck, execMode) {
    const isLong = pos.side === 'LONG';
    let newStop = null;
    let reasonLbl = '';

    if (isLong) {
      if (!pos.be_locked && hiCheck >= pos.one_r_trigger && pos.breakeven_plus_stop > pos.current_stop) {
        newStop = pos.breakeven_plus_stop;
        pos.be_locked = true;
        reasonLbl = '+1R Breakeven+Charges Lock';
      }
      if (hiCheck >= pos.trail_r_trigger) {
        const cand = roundToNseTick(hiCheck - pos.gross_risk_ps * 0.85, 'down');
        if (cand > (newStop || pos.current_stop) + pos.tick) {
          newStop = cand;
          pos.be_locked = true;
          reasonLbl = 'Dynamic Trailing Stop';
        }
      }
    } else {
      if (!pos.be_locked && loCheck <= pos.one_r_trigger && pos.breakeven_plus_stop < pos.current_stop) {
        newStop = pos.breakeven_plus_stop;
        pos.be_locked = true;
        reasonLbl = '+1R Breakeven+Charges Lock';
      }
      if (loCheck <= pos.trail_r_trigger) {
        const cand = roundToNseTick(loCheck + pos.gross_risk_ps * 0.85, 'up');
        if (cand < (newStop || pos.current_stop) - pos.tick) {
          newStop = cand;
          pos.be_locked = true;
          reasonLbl = 'Dynamic Trailing Stop';
        }
      }
    }

    if (newStop !== null && newStop !== pos.current_stop) {
      const oldStop = pos.current_stop;
      if (execMode === 'kite_live' && getKiteHeaders() && pos.kite_sl_order_id && !String(pos.kite_sl_order_id).startsWith('SIM-')) {
        const buf = Math.max(pos.tick * 3, newStop * 0.004);
        const lim = roundToNseTick(isLong ? newStop - buf : newStop + buf, isLong ? 'down' : 'up');
        const modified = await kiteModifySlOrder(pos.kite_sl_order_id, pos.qty, newStop, lim);
        if (!modified.ok) {
          this.state.reconciliation = {
            ok: false,
            differences: { [sym]: `Protective stop modification failed: ${modified.error}` },
            checked_at: new Date().toISOString(),
          };
          this.logEvent('CRITICAL', `${sym} protective stop modification failed; new entries halted.`);
          return;
        }
      }
      pos.current_stop = newStop;
      this.logEvent('RISK', `${sym} (${pos.side}): Stop trailed ₹${oldStop.toFixed(2)} -> ₹${newStop.toFixed(2)} (${reasonLbl}).`);
    }
  }

  async cancelOrderAndVerify(orderId) {
    return cancelKiteOrderAndVerify(orderId);
  }

  async closePosition(sym, pos, refExitPrice, reason) {
    const execMode = this.state.execution_mode;
    let exitFill = refExitPrice;

    if (execMode === 'kite_live' && getKiteHeaders()) {
      if (pos.kite_sl_order_id && !String(pos.kite_sl_order_id).startsWith('SIM-')) {
        const cancel = await this.cancelOrderAndVerify(pos.kite_sl_order_id);
        if (!cancel.ok) {
          if (cancel.status === 'COMPLETE') {
            const fill = Number(cancel.orderInfo?.average_price || pos.current_stop);
            await this.recordClosedPosition(sym, pos, fill, 'KITE_EXCHANGE_SL_FILLED');
            return;
          }
          this.state.reconciliation = {
            ok: false,
            differences: { [sym]: `Protective stop cancellation unverified (${cancel.status})` },
            checked_at: new Date().toISOString(),
          };
          this.state.day_state.kill_switch_triggered = true;
          this.logEvent(
            'CRITICAL',
            `${sym} stop status is ${cancel.status}; cancellation was not confirmed, exit halted and kill switch triggered.`
          );
          return;
        }
      }
      const exRes = await kitePlaceMisOrder({
        symbol: sym,
        transactionType: pos.exit_transaction,
        qty: pos.qty,
        orderType: 'MARKET',
        tag: 'thanvish_ext',
      });
      if (!exRes.ok) {
        this.state.reconciliation = {
          ok: false,
          differences: { [sym]: `Exit order outcome uncertain: ${exRes.error}` },
          checked_at: new Date().toISOString(),
        };
        this.logEvent('CRITICAL', `${sym} live exit was not confirmed; local position remains open.`);
        return;
      }
      await new Promise((r) => setTimeout(r, 700));
      const info = await kiteFetchOrderInfo(exRes.order_id);
      if (!info || info.status !== 'COMPLETE' || Number(info.average_price || 0) <= 0) {
        this.state.reconciliation = {
          ok: false,
          differences: { [sym]: 'Exit order fill could not be confirmed' },
          checked_at: new Date().toISOString(),
        };
        this.logEvent('CRITICAL', `${sym} live exit fill could not be confirmed; local position remains open.`);
        return;
      }
      exitFill = Number(info.average_price);
    } else if (reason !== 'TARGET_HIT') {
      const tSz = pos.tick;
      exitFill = roundToNseTick(pos.side === 'LONG' ? refExitPrice - tSz : refExitPrice + tSz);
    }

    await this.recordClosedPosition(sym, pos, exitFill, reason);
  }

  async recordClosedPosition(sym, pos, exitFill, reason) {
    const isLong = pos.side === 'LONG';
    const qty = parseInt(pos.qty, 10);
    const grossPnl = (isLong ? exitFill - pos.entry : pos.entry - exitFill) * qty;
    const ch = computeZerodhaMisCharges(pos.side, pos.entry, exitFill, qty);
    const netPnl = roundNum(grossPnl - ch.total, 2);

    const dstate = this.state.day_state;
    dstate.realized_pnl_inr = roundNum(Number(dstate.realized_pnl_inr) + netPnl, 2);
    dstate.total_charges_inr = roundNum(Number(dstate.total_charges_inr || 0) + ch.total, 2);
    if (netPnl >= 0) {
      dstate.wins = parseInt(dstate.wins || 0, 10) + 1;
      dstate.consecutive_losses = 0;
    } else {
      dstate.losses = parseInt(dstate.losses || 0, 10) + 1;
      dstate.consecutive_losses = parseInt(dstate.consecutive_losses || 0, 10) + 1;
    }

    const nowLbl =
      this.state.execution_mode === 'replay_sim'
        ? (this.state.sim_clock || '').split(' ').pop()
        : nowIstParts().hhmm;

    const tradeDate =
      this.state.execution_mode === 'replay_sim'
        ? (this.state.sim_clock || '').split(' ')[0]
        : nowIstParts().date;
    const trade = {
      date: tradeDate,
      symbol: sym,
      side: pos.side,
      strategy: pos.strategy,
      qty,
      entry: pos.entry,
      exit: roundNum(exitFill, 2),
      entry_time: pos.entry_time,
      exit_time: nowLbl,
      gross_pnl_inr: roundNum(grossPnl, 2),
      charges_inr: ch.total,
      net_pnl_inr: netPnl,
      reason,
    };
    appendClosedTrade({
      tradeDate,
      timestamp: new Date().toISOString(),
      details: trade,
    });
    this.state.closed_trades.unshift(trade);
    delete dstate.open_positions[sym];
    const exclusions = dstate.trade_to_trade_excluded || (dstate.trade_to_trade_excluded = []);
    if (!exclusions.includes(sym.toUpperCase())) exclusions.push(sym.toUpperCase());
    this.logEvent(
      'EXIT',
      `CLOSED ${pos.side} ${qty} ${sym} @ ₹${exitFill.toFixed(2)} (${reason}) | Net PnL: ${netPnl >= 0 ? '+' : ''}₹${netPnl.toFixed(2)} (Charges ₹${ch.total.toFixed(2)})`
    );
  }

  fetchReplayUniverse(simClock) {
    const bundle = loadOfflineBundle();
    const cutoffTs = parseIstToEpoch(simClock);
    const out = {};
    const watch = [...new Set(this.state.watchlist || LIQUID_UNIVERSE)];
    this.checkWatchlistLength(watch);
    for (const sym of watch) {
      const doc = bundle[sym];
      if (doc?.candles?.length) {
        const sliced = doc.candles.filter((c) => c.time <= cutoffTs);
        if (sliced.length >= 4) out[sym] = sliced;
      }
    }
    return out;
  }

  async fetchLiveUniverse() {
    const watch = [...new Set(this.state.watchlist || LIQUID_UNIVERSE)];
    this.checkWatchlistLength(watch);
    await fetchFyersQuotes(watch);
    const results = await Promise.allSettled(
      watch.map(async (s) => {
        const doc = await getUnifiedCandles(s, '5m', 'live');
        return [s, doc.candles || []];
      })
    );
    const out = {};
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value[1].length >= 8) {
        out[r.value[0]] = r.value[1];
      }
    }
    const missing = watch.filter((symbol) => !out[symbol]);
    if (missing.length) {
      this.logEvent('WARN', `Live candles unavailable for ${missing.length} symbols: ${missing.join(', ')}.`);
    }
    return out;
  }

  checkWatchlistLength(watch) {
    if (watch.length !== LIQUID_UNIVERSE.length) {
      if (!this.state._watchlist_length_warning) {
        this.logEvent(
          'WARN',
          `Watchlist length ${watch.length} differs from fixed universe length ${LIQUID_UNIVERSE.length}.`
        );
        this.state._watchlist_length_warning = true;
      }
      return;
    }
    this.state._watchlist_length_warning = false;
  }

  getPublicState() {
    const prof = mergeRiskProfile(this.state.risk_profile);
    const dstate = this.state.day_state;
    const zip = getZeroIpConfig();
    const maxDayLoss = roundNum(Number(prof.capital_inr) * (Number(prof.daily_loss_limit_pct) / 100.0), 2);
    const netDayPnl = roundNum(Number(dstate.realized_pnl_inr) + Number(dstate.unrealized_pnl_inr), 2);
    return {
      ...this.state,
      static_ip: {
        enabled: zip.enabled,
        configured: zip.configured,
        active: zip.active,
        ipv6: zip.ipv6 || '',
        proxy_url: zip.proxy_url,
      },
      computed: {
        max_daily_loss_inr: maxDayLoss,
        max_trade_risk_inr: roundNum(Number(prof.capital_inr) * (Number(prof.risk_per_trade_pct) / 100.0), 2),
        buying_power_inr: roundNum(Number(prof.capital_inr) * Number(prof.max_leverage), 2),
        net_day_pnl_inr: netDayPnl,
        open_positions_list: Object.values(dstate.open_positions || {}),
      },
    };
  }
}

export const autopilotDaemon = new AutoPilotDaemon();
