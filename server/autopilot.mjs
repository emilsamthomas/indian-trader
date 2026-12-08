/**
 * Unattended Zerodha Kite Auto-Pilot Execution Daemon & OAuth Session Manager.
 */

import crypto from 'node:crypto';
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
import { brokerOrderFetch, getZeroIpConfig } from './zeroIpProxy.mjs';

const MIN_LIVE_CASH_INR = 5000.0;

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
  const headers = getKiteHeaders();
  if (!headers) return { ok: false, error: 'Kite API Key / Access Token missing.' };

  const form = new URLSearchParams({
    exchange: 'NSE',
    tradingsymbol: symbol.toUpperCase(),
    transaction_type: transactionType.toUpperCase(),
    quantity: String(parseInt(qty, 10)),
    product: 'MIS',
    order_type: orderType.toUpperCase(),
    validity: 'DAY',
    tag: tag.slice(0, 20),
  });
  if (price !== null && ['LIMIT', 'SL'].includes(orderType.toUpperCase())) {
    form.set('price', String(price));
  }
  if (triggerPrice !== null && ['SL', 'SL-M'].includes(orderType.toUpperCase())) {
    form.set('trigger_price', String(triggerPrice));
  }

  try {
    const resp = await brokerOrderFetch('https://api.kite.trade/orders/regular', {
      method: 'POST',
      headers,
      body: form,
      timeoutMs: 12000,
    });
    const body = await resp.json();
    if (resp.status === 200 && body.status === 'success') {
      return {
        ok: true,
        order_id: body.data?.order_id,
        via_static_ip: resp.via_static_ip,
        egress_ipv6: resp.egress_ipv6,
      };
    }
    return { ok: false, error: body.message || `HTTP ${resp.status}` };
  } catch (err) {
    return { ok: false, error: err.message };
  }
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
    const resp = await fetch(`https://api.kite.trade/orders/${orderId}`, { headers });
    const body = await resp.json();
    if (resp.status === 200 && Array.isArray(body.data) && body.data.length) {
      return body.data[body.data.length - 1];
    }
  } catch {
    // ignore
  }
  return null;
}

class AutoPilotDaemon {
  constructor() {
    this.timer = null;
    this.stepping = false;
    this.state = this.defaultState();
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
      },
      closed_trades: [],
      latest_signals: [],
      audit_log: [],
      last_heartbeat_ist: null,
    };
  }

  logEvent(level, message) {
    const entry = { time: nowIstParts().hhmmss, level, message };
    this.state.audit_log.unshift(entry);
    this.state.audit_log = this.state.audit_log.slice(0, 80);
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
    return this.getPublicState();
  }

  async start(executionMode = null) {
    if (executionMode) this.state.execution_mode = executionMode;

    if (this.state.execution_mode === 'kite_live') {
      const headers = getKiteHeaders();
      if (headers) {
        const acct = await fetchKitePositionsAndMargins();
        if (!acct) {
          this.logEvent('WARN', 'Kite session check skipped/unreachable — running KITE LIVE in simulated execution mode.');
        } else {
          const cash = Number(acct.available_cash || 0);
          if (cash < MIN_LIVE_CASH_INR) {
            return {
              ok: false,
              error: `Cannot arm KITE LIVE: Zerodha available cash is Rs ${cash.toFixed(2)} (minimum Rs ${MIN_LIVE_CASH_INR.toFixed(0)} needed for fee-viable sizing). Add funds in Zerodha, or run LIVE PAPER mode.`,
            };
          }
        }
      } else {
        this.logEvent(
          'INFO',
          'Access token ignored — KITE LIVE Auto-Pilot armed in token-free dry-run mode (orders & SL simulated locally).'
        );
      }
    }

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
    const d = newDate || nowIstParts().date;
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
    return { ok: true, state: this.getPublicState() };
  }

  async stepCycle() {
    if (this.stepping) return this.getPublicState();
    this.stepping = true;
    try {
      const execMode = this.state.execution_mode;
      const prof = mergeRiskProfile(this.state.risk_profile);
      const dstate = this.state.day_state;
      const metaMap = loadNiftyMetadata();

      let nowHhmm;
      let candleMap;
      if (execMode === 'replay_sim') {
        const curClock = this.state.sim_clock || '2026-10-19 09:30';
        nowHhmm = curClock.split(' ')[1].slice(0, 5);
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
        nowHhmm = nowIstParts().hhmm;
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

        const hiCheck = execMode === 'replay_sim' ? bar.high : ltp;
        const loCheck = execMode === 'replay_sim' ? bar.low : ltp;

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
        nowHhmm >= prof.no_entry_before &&
        nowHhmm <= prof.no_entry_after &&
        dstate.trades_taken < parseInt(prof.max_trades_per_day, 10) &&
        Object.keys(openPositions).length < parseInt(prof.max_concurrent_positions, 10)
      ) {
        for (const sig of candidates) {
          if (Object.keys(openPositions).length >= parseInt(prof.max_concurrent_positions, 10)) break;
          if (dstate.trades_taken >= parseInt(prof.max_trades_per_day, 10)) break;
          if (sig.score < 70) continue;

          const sMeta = metaMap[sig.symbol] || {};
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
          });
          if (!sized.approved) continue;

          await this.openPosition(sig, sized, execMode, nowHhmm);
        }
      }

      return this.getPublicState();
    } finally {
      this.stepping = false;
    }
  }

  async openPosition(sig, sized, execMode, nowHhmm) {
    const sym = sized.symbol;
    const qty = sized.qty;
    let fillPrice = sized.entry;
    let kiteEntryId = null;
    let kiteSlId = null;

    const hasLiveKiteToken = execMode === 'kite_live' && Boolean(getKiteHeaders());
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
      const info = await kiteFetchOrderInfo(kiteEntryId);
      if (info && info.status === 'REJECTED') {
        this.logEvent('ERROR', `Kite rejected ${sym} (${info.status_message})`);
        return;
      }
      if (info && Number(info.average_price || 0) > 0) {
        fillPrice = Number(info.average_price);
      }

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
      } else {
        this.logEvent('CRITICAL', `Exchange SL failed on ${sym} (${slRes.error}) — emergency flattening entry!`);
        await kitePlaceMisOrder({
          symbol: sym,
          transactionType: sized.exit_transaction,
          qty,
          orderType: 'MARKET',
          tag: 'thanvish_emg',
        });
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
      pos.current_stop = newStop;
      if (execMode === 'kite_live' && getKiteHeaders() && pos.kite_sl_order_id && !String(pos.kite_sl_order_id).startsWith('SIM-')) {
        const buf = Math.max(pos.tick * 3, newStop * 0.004);
        const lim = roundToNseTick(isLong ? newStop - buf : newStop + buf, isLong ? 'down' : 'up');
        await kiteModifySlOrder(pos.kite_sl_order_id, pos.qty, newStop, lim);
      }
      this.logEvent('RISK', `${sym} (${pos.side}): Stop trailed ₹${oldStop.toFixed(2)} -> ₹${newStop.toFixed(2)} (${reasonLbl}).`);
    }
  }

  async closePosition(sym, pos, refExitPrice, reason) {
    const execMode = this.state.execution_mode;
    let exitFill = refExitPrice;

    if (execMode === 'kite_live' && getKiteHeaders()) {
      if (pos.kite_sl_order_id && !String(pos.kite_sl_order_id).startsWith('SIM-')) {
        await kiteCancelOrder(pos.kite_sl_order_id);
      }
      const exRes = await kitePlaceMisOrder({
        symbol: sym,
        transactionType: pos.exit_transaction,
        qty: pos.qty,
        orderType: 'MARKET',
        tag: 'thanvish_ext',
      });
      if (exRes.ok) {
        await new Promise((r) => setTimeout(r, 700));
        const info = await kiteFetchOrderInfo(exRes.order_id);
        if (info && Number(info.average_price || 0) > 0) {
          exitFill = Number(info.average_price);
        }
      }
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

    this.state.closed_trades.unshift({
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
    });
    delete dstate.open_positions[sym];
    this.logEvent(
      'EXIT',
      `CLOSED ${pos.side} ${qty} ${sym} @ ₹${exitFill.toFixed(2)} (${reason}) | Net PnL: ${netPnl >= 0 ? '+' : ''}₹${netPnl.toFixed(2)} (Charges ₹${ch.total.toFixed(2)})`
    );
  }

  fetchReplayUniverse(simClock) {
    const bundle = loadOfflineBundle();
    const cutoffTs = parseIstToEpoch(simClock);
    const out = {};
    for (const sym of this.state.watchlist || LIQUID_UNIVERSE) {
      const doc = bundle[sym];
      if (doc?.candles?.length) {
        const sliced = doc.candles.filter((c) => c.time <= cutoffTs);
        if (sliced.length >= 4) out[sym] = sliced;
      }
    }
    return out;
  }

  async fetchLiveUniverse() {
    const watch = (this.state.watchlist || LIQUID_UNIVERSE).slice(0, 12);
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
    return out;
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
