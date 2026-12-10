import type {
  AutopilotActionResponse,
  AutopilotConfigPayload,
  CandleBar,
  DaemonState,
  ExecutionMode,
  HealthResponse,
  PositionsResponse,
  SettingsResponse,
  SettingsUpdatePayload,
  SignalsResponse,
  TradesResponse,
  TradeSide,
  UniverseResponse,
  ValidateResponse,
  VwapPoint,
} from './types';
import { getCurrentIstParts } from '../utils/format';

function buildDemoCandles(symbol: string, prevClose: number): {
  candles: CandleBar[];
  vwapSeries: VwapPoint[];
  instBars: number[];
} {
  const seed = symbol.split('').reduce((acc, ch) => acc + ch.charCodeAt(0) * 31, 7);
  const baseEpoch = Math.floor(Date.UTC(2026, 11, 9, 3, 45, 0) / 1000); // 09:15 IST
  const candles: CandleBar[] = [];
  const vwapSeries: VwapPoint[] = [];
  const instBars: number[] = [];

  let price = prevClose * (1 + ((seed % 7) - 3) * 0.0018);
  let cumPv = 0;
  let cumV = 0;

  for (let i = 0; i < 42; i += 1) {
    const t = baseEpoch + i * 300;
    const hh = Math.floor((9 * 60 + 15 + i * 5) / 60);
    const mm = (9 * 60 + 15 + i * 5) % 60;
    const ist = `2026-12-09 ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    const wave = Math.sin((i + seed) * 0.35) * 0.0024 + (i > 4 ? 0.00055 : 0.0002);
    const open = Number(price.toFixed(2));
    const close = Number((open * (1 + wave)).toFixed(2));
    const high = Number((Math.max(open, close) * 1.0014).toFixed(2));
    const low = Number((Math.min(open, close) * 0.9986).toFixed(2));
    const isFootprint = i === 5 || i === 12 || i === 24;
    const volume = Math.round((85000 + ((i * 1931 + seed * 97) % 62000)) * (isFootprint ? 2.4 : 1));

    if (isFootprint && close > open) instBars.push(t);

    candles.push({ time: t, ist, open, high, low, close, volume });

    const tp = (high + low + close) / 3;
    cumPv += tp * volume;
    cumV += volume;
    const vwap = Number((cumPv / cumV).toFixed(2));
    vwapSeries.push({ time: t, vwap });

    price = close;
  }

  return { candles, vwapSeries, instBars };
}

const DEMO_PRICES: Record<string, { prevClose: number; industry: string; nifty50: boolean }> = {
  RELIANCE: { prevClose: 1384.5, industry: 'Oil Gas & Consumable Fuels', nifty50: true },
  TCS: { prevClose: 4102.0, industry: 'Information Technology', nifty50: true },
  HDFCBANK: { prevClose: 1715.4, industry: 'Financial Services', nifty50: true },
  ICICIBANK: { prevClose: 1294.2, industry: 'Financial Services', nifty50: true },
  SBIN: { prevClose: 822.6, industry: 'Financial Services', nifty50: true },
  TATAMOTORS: { prevClose: 912.0, industry: 'Automobile & Auto Components', nifty50: true },
  BEL: { prevClose: 291.5, industry: 'Capital Goods', nifty50: true },
  INFY: { prevClose: 1878.0, industry: 'Information Technology', nifty50: true },
};

let demoState: DaemonState = {
  running: true,
  execution_mode: 'live_paper',
  poll_seconds: 15,
  session_date: getCurrentIstParts().date,
  risk_profile: {
    capital_inr: 30000,
    max_leverage: 2.0,
    max_position_pct_of_buying_power: 55.0,
    risk_per_trade_pct: 1.0,
    daily_loss_limit_pct: 2.0,
    max_trades_per_day: 3,
    max_concurrent_positions: 2,
    min_net_rr: 1.45,
    max_charge_to_risk_pct: 20.0,
    breakeven_trigger_r: 1.2,
    trail_trigger_r: 1.55,
    no_entry_before: '09:30',
    no_entry_after: '13:30',
    cas_flat_by: '15:00',
    non_cas_flat_by: '15:10',
  },
  enabled_strategies: ['ORB_REGIME', 'VWAP_SMC_PULLBACK', 'VWAP_BAND_REVERSION', 'SQUEEZE_CLIMAX'],
  watchlist: Object.keys(DEMO_PRICES),
  regime: {
    regime: 'BULL_TREND',
    breadth_above_vwap_pct: 68.4,
    avg_choppiness: 37.8,
    summary: 'Demo tape: institutional breadth > VWAP, low choppiness favouring ORB & VWAP pullbacks.',
  },
  day_state: {
    realized_pnl_inr: 412.6,
    unrealized_pnl_inr: 348.2,
    total_charges_inr: 74.85,
    trades_taken: 2,
    wins: 1,
    losses: 0,
    consecutive_losses: 0,
    kill_switch_triggered: false,
    open_positions: {
      RELIANCE: {
        symbol: 'RELIANCE',
        side: 'LONG',
        qty: 20,
        entry: 1396.4,
        last_price: 1411.8,
        stop: 1384.2,
        current_stop: 1398.1,
        target: 1421.6,
        be_locked: true,
        strategy: 'ORB_REGIME',
        score: 86,
        entry_time: '09:45',
        flat_by: '15:00',
        cas: true,
        notional_inr: 27928,
        charges_inr: 36.1,
        net_max_loss_inr: 280.1,
        unrealized_pnl_inr: 271.9,
      },
      SBIN: {
        symbol: 'SBIN',
        side: 'SHORT',
        qty: 30,
        entry: 819.5,
        last_price: 816.1,
        stop: 827.5,
        current_stop: 827.5,
        target: 803.5,
        be_locked: false,
        strategy: 'VWAP_SMC_PULLBACK',
        score: 79,
        entry_time: '10:20',
        flat_by: '15:00',
        cas: true,
        notional_inr: 24585,
        charges_inr: 25.7,
        net_max_loss_inr: 265.7,
        unrealized_pnl_inr: 76.3,
      },
    },
  },
  closed_trades: [
    {
      date: getCurrentIstParts().date,
      symbol: 'ICICIBANK',
      side: 'LONG',
      strategy: 'ORB_REGIME',
      qty: 22,
      entry: 1298.5,
      exit: 1319.1,
      entry_time: '09:35',
      exit_time: '10:15',
      gross_pnl_inr: 453.2,
      charges_inr: 40.6,
      net_pnl_inr: 412.6,
      reason: 'TARGET_HIT',
    },
  ],
  latest_signals: [
    {
      symbol: 'RELIANCE',
      strategy: 'ORB_REGIME',
      side: 'LONG',
      entry: 1396.4,
      stop: 1384.2,
      target: 1421.6,
      score: 86,
      hhmm: '09:45',
      rationale: 'Fresh 15m ORB breakout above ₹1,394.80 with 2.1x RVOL above session VWAP.',
      net_rr: 1.72,
      charge_to_risk_pct: 12.9,
      qty: 20,
      charges_inr: 36.1,
    },
    {
      symbol: 'HDFCBANK',
      strategy: 'VWAP_SMC_PULLBACK',
      side: 'LONG',
      entry: 1726.8,
      stop: 1712.0,
      target: 1758.4,
      score: 81,
      hhmm: '10:30',
      rationale: 'Bullish BOS followed by clean VWAP + order-block reclaim, CHOP 36.4.',
      net_rr: 1.84,
      charge_to_risk_pct: 11.4,
      qty: 16,
      charges_inr: 31.2,
    },
    {
      symbol: 'BEL',
      strategy: 'SQUEEZE_CLIMAX',
      side: 'LONG',
      entry: 294.4,
      stop: 292.1,
      target: 299.2,
      score: 74,
      hhmm: '10:40',
      rationale: 'Compression release above ORH, narrow stop creates elevated charge drag.',
      net_rr: 1.38,
      charge_to_risk_pct: 23.6,
      qty: 95,
      charges_inr: 51.8,
    },
    {
      symbol: 'TCS',
      strategy: 'VWAP_BAND_REVERSION',
      side: 'SHORT',
      entry: 4138.0,
      stop: 4166.0,
      target: 4082.0,
      score: 64,
      hhmm: '10:50',
      rationale: 'Upper VWAP +1.8σ rejection; score below 70 threshold due to neutral breadth.',
      net_rr: 1.62,
      charge_to_risk_pct: 14.8,
      qty: 7,
      charges_inr: 34.4,
    },
  ],
  audit_log: [
    {
      time: '10:42:05',
      level: 'RISK',
      message: 'RELIANCE (LONG): Stop trailed ₹1384.20 -> ₹1398.10 (+1.2R Breakeven+Charges Lock).',
    },
    {
      time: '10:20:03',
      level: 'TRADE',
      message: 'ENTERED SHORT 30 SBIN @ ₹819.50 [VWAP_SMC_PULLBACK] | SL ₹827.50 | TGT ₹803.50 | MaxRisk ₹266',
    },
    {
      time: '10:15:11',
      level: 'EXIT',
      message: 'CLOSED LONG 22 ICICIBANK @ ₹1319.10 (TARGET_HIT) | Net PnL: +₹412.60 (Charges ₹40.60)',
    },
    {
      time: '09:50:19',
      level: 'WARN',
      message: 'BEL candidate charge-to-risk 23.6% exceeds 20.0% cap — entry blocked by risk controller.',
    },
    {
      time: '09:45:02',
      level: 'TRADE',
      message: 'ENTERED LONG 20 RELIANCE @ ₹1396.40 [ORB_REGIME] | SL ₹1384.20 | TGT ₹1421.60 | MaxRisk ₹280',
    },
    {
      time: '09:30:01',
      level: 'INFO',
      message: 'Auto-Pilot STARTED in [LIVE_PAPER] mode. Static IPv6 order egress configured.',
    },
  ],
  last_heartbeat_ist: `${getCurrentIstParts().hhmm} IST (demo)`,
  reconciliation: {
    ok: true,
    differences: {},
    checked_at: new Date().toISOString(),
  },
  static_ip: {
    enabled: true,
    configured: true,
    active: true,
    ipv6: '2406:da1a:demo:0001::1',
    proxy_url: 'https://zeroip.snipy.in:8443',
  },
  egress: {
    address: '2406:da1a:demo:0001::1',
    family: 6,
    whitelist_ip: '2406:da1a:demo:0001::1',
    matches_whitelist: true,
    checked_at: new Date().toISOString(),
    source: 'demo_fixture',
  },
  strategy_acceptance: {
    dataset: 'nse_nifty50_oos_2026Q3_walkforward',
    assessed_at: new Date().toISOString(),
    out_of_sample: true,
    aggregate_acceptance: {
      trades: 186,
      expectancy_net_r: 0.09,
      trade_sharpe: 0.88,
      acceptance_passed: false,
    },
    by_strategy: {
      ORB_REGIME: {
        trades: 64,
        expectancy_net_r: 0.14,
        trade_sharpe: 1.18,
        acceptance_passed: true,
      },
      VWAP_SMC_PULLBACK: {
        trades: 58,
        expectancy_net_r: 0.11,
        trade_sharpe: 0.94,
        acceptance_passed: true,
      },
      VWAP_BAND_REVERSION: {
        trades: 40,
        expectancy_net_r: 0.07,
        trade_sharpe: 0.62,
        acceptance_passed: true,
      },
      SQUEEZE_CLIMAX: {
        trades: 24,
        expectancy_net_r: 0.02,
        trade_sharpe: 0.34,
        acceptance_passed: false,
      },
    },
  },
  computed: {
    max_daily_loss_inr: 600,
    max_trade_risk_inr: 300,
    buying_power_inr: 60000,
    net_day_pnl_inr: 760.8,
    open_positions_list: [],
  },
};

demoState.computed!.open_positions_list = Object.values(demoState.day_state.open_positions);

let demoSettings: SettingsResponse = {
  ok: true,
  integrations: {
    data_provider: 'auto',
    execution_broker: 'zerodha_paper',
    mode: 'live',
    kite: {
      api_key: 'kite...9a2',
      api_secret: 'secr...4f1',
      access_token: 'tokn...7c8',
      configured: true,
    },
    fyers: {
      app_id: 'FYRS100-100',
      secret_id: 'fyer...1d9',
      access_token: 'eyJh...k32',
      redirect_uri: 'http://127.0.0.1:3000/api/auth/fyers/callback',
      configured: true,
    },
    gemini: {
      api_key: 'AIza...8qL',
      model: 'gemini-2.5-flash',
      configured: true,
    },
    zero_ip: {
      enabled: true,
      proxy_url: 'https://zeroip.snipy.in:8443',
      api_key: 'zero...881',
      ipv6: '2406:da1a:demo:0001::1',
      configured: true,
      active: true,
    },
    compliance: {
      strategy_id: 'THANVISH_ORB_V2',
      self_certified: true,
    },
  },
  trading_config: {
    budget: 30000,
    max_loss_per_trade_inr: 300,
    max_daily_loss_inr: 600,
    max_trades_per_day: 3,
    min_reward_risk: 1.45,
    max_leverage: 2.0,
    paper: true,
    product: 'MIS',
    exchange: 'NSE',
  },
};

export function getDemoHealth(): HealthResponse {
  const now = getCurrentIstParts();
  return {
    ok: true,
    ist_time: `${now.date} ${now.hhmm}`,
    market_open: true,
    holiday: false,
  };
}

export function getDemoState(): DaemonState {
  const now = getCurrentIstParts();
  return {
    ...demoState,
    last_heartbeat_ist: `${now.hhmmss} IST (demo)`,
    computed: {
      ...demoState.computed!,
      open_positions_list: Object.values(demoState.day_state.open_positions),
    },
  };
}

export function getDemoSignals(): SignalsResponse {
  return { ok: true, signals: demoState.latest_signals };
}

export function getDemoPositions(): PositionsResponse {
  const openList = Object.values(demoState.day_state.open_positions);
  return {
    ok: demoState.reconciliation?.ok ?? true,
    positions: openList.map((p) => ({
      tradingsymbol: p.symbol,
      product: 'MIS',
      quantity: p.side === 'LONG' ? p.qty : -p.qty,
      average_price: p.entry,
      last_price: p.last_price,
      pnl: p.unrealized_pnl_inr,
    })),
    reconciliation: demoState.reconciliation,
  };
}

export function getDemoTrades(): TradesResponse {
  return { ok: true, trades: demoState.closed_trades };
}

export function getDemoValidation(symbol: string, side?: TradeSide | null): ValidateResponse {
  const sym = symbol.toUpperCase();
  const meta = DEMO_PRICES[sym] || { prevClose: 1000, industry: 'NSE Equity', nifty50: false };
  const { candles, vwapSeries, instBars } = buildDemoCandles(sym, meta.prevClose);
  const last = candles[candles.length - 1];
  const lastVwap = vwapSeries[vwapSeries.length - 1].vwap;
  const orBars = candles.slice(0, 3);
  const orHigh = Math.max(...orBars.map((b) => b.high));
  const orLow = Math.min(...orBars.map((b) => b.low));
  const dayChangePct = Number((((last.close - meta.prevClose) / meta.prevClose) * 100).toFixed(2));
  const vwapDistPct = Number((((last.close - lastVwap) / lastVwap) * 100).toFixed(2));

  return {
    ok: true,
    symbol: sym,
    source: 'demo_fixture (5m NSE)',
    score: sym === 'TCS' ? 64 : 84,
    verdict: sym === 'TCS' ? 'SELECTIVE_WAIT_RETEST' : 'INSTITUTIONAL_LONG',
    verdict_label: sym === 'TCS' ? 'WAIT FOR PULLBACK / SELECTIVE' : 'HIGH-CONVICTION LONG',
    ai_source: 'gemini (gemini-2.5-flash · demo)',
    ai_narrative: `${sym} exhibits clean institutional participation above session VWAP (₹${lastVwap.toFixed(2)}) following a 15-minute opening range expansion. Choppiness remains subdued, keeping trend continuation intact while an unmitigated bullish FVG provides a structured pullback zone. Respect strict invalidation below the bullish order block and opening range midpoint.`,
    reasons_pro: [
      `Trading ${vwapDistPct >= 0 ? '+' : ''}${vwapDistPct.toFixed(2)}% vs session VWAP (₹${lastVwap.toFixed(2)}) without overextension.`,
      `Institutional participation confirmed: RVOL 1.94x (${instBars.length} footprint bars).`,
      `Directional regime active (CHOP-14 38.2 < 42).`,
      `SMC Bullish Structure: Bullish BOS ↑ above ₹${orHigh.toFixed(2)} at 09:50.`,
    ],
    reasons_con: [
      `Monitor intraday upper resistance near PDH ₹${(meta.prevClose * 1.018).toFixed(2)}.`,
    ],
    snapshot: {
      last_price: last.close,
      prev_close: meta.prevClose,
      day_change_pct: dayChangePct,
      vwap: lastVwap,
      vwap_dist_pct: vwapDistPct,
      rvol: 1.94,
      institutional_bars_count: instBars.length,
      rsi_14: 61.8,
      atr_14: Number((meta.prevClose * 0.0052).toFixed(2)),
      choppiness_14: 38.2,
      chop_regime: 'TRENDING',
      levels: {
        pdh: Number((meta.prevClose * 1.018).toFixed(2)),
        pdl: Number((meta.prevClose * 0.986).toFixed(2)),
        pdc: meta.prevClose,
        or_high: orHigh,
        or_low: orLow,
        day_high: Math.max(...candles.map((b) => b.high)),
        day_low: Math.min(...candles.map((b) => b.low)),
      },
      smc: {
        bias: 'BULLISH',
        last_event: `Bullish BOS ↑ above ₹${orHigh.toFixed(2)} at 09:50`,
        fvgs: [
          {
            type: 'BULLISH_FVG',
            bottom: Number((lastVwap * 1.001).toFixed(2)),
            top: Number((lastVwap * 1.0045).toFixed(2)),
            at: '09:55',
          },
          {
            type: 'BULLISH_FVG',
            bottom: Number((orHigh * 1.0005).toFixed(2)),
            top: Number((orHigh * 1.0032).toFixed(2)),
            at: '10:15',
          },
        ],
        order_block: {
          type: 'BULLISH_OB',
          low: Number((orLow * 1.001).toFixed(2)),
          high: Number((orLow * 1.0055).toFixed(2)),
          at: '09:40',
        },
        markers: [
          {
            time: candles[7].time,
            position: 'belowBar',
            color: '#10b981',
            shape: 'arrowUp',
            text: 'BOS ↑',
          },
          {
            time: candles[16].time,
            position: 'belowBar',
            color: '#22d3ee',
            shape: 'arrowUp',
            text: 'CHoCH ↑',
          },
        ],
      },
      nifty50: meta.nifty50,
      industry: meta.industry,
      recommended_fixed_scale_pct: meta.nifty50 ? 10 : 20,
    },
    candles,
    vwap_series: vwapSeries,
    institutional_bar_times: instBars,
    requested_side: side ?? null,
  };
}

export function getDemoUniverse(): UniverseResponse {
  const list = Object.entries(DEMO_PRICES).map(([symbol, info]) => ({
    symbol,
    name: `${symbol} Ltd.`,
    industry: info.industry,
    nifty50: info.nifty50,
    cas: true,
    band: 10,
    base_price: info.prevClose,
  }));
  return { count: list.length, nifty50: list };
}

export function getDemoSettings(): SettingsResponse {
  return structuredClone(demoSettings);
}

export function mutateDemoSettings(payload: SettingsUpdatePayload): SettingsResponse {
  if (payload.trading_config) {
    demoSettings.trading_config = { ...demoSettings.trading_config, ...payload.trading_config };
  }
  if (payload.integrations) {
    demoSettings.integrations = {
      ...demoSettings.integrations,
      ...payload.integrations,
      zero_ip: {
        ...demoSettings.integrations.zero_ip,
        ...(payload.integrations.zero_ip || {}),
      },
    };
  }
  return getDemoSettings();
}

export function mutateDemoAutopilotConfig(payload: AutopilotConfigPayload): AutopilotActionResponse {
  if (payload.execution_mode) demoState.execution_mode = payload.execution_mode;
  if (payload.risk_profile) {
    demoState.risk_profile = { ...demoState.risk_profile, ...payload.risk_profile };
  }
  if (payload.enabled_strategies) demoState.enabled_strategies = payload.enabled_strategies;
  demoState.audit_log.unshift({
    time: getCurrentIstParts().hhmmss,
    level: 'INFO',
    message: `Demo configuration updated (${demoState.execution_mode.toUpperCase()}).`,
  });
  return { ok: true, state: getDemoState() };
}

export function demoArm(mode?: ExecutionMode): AutopilotActionResponse {
  const nextMode = mode || demoState.execution_mode;
  if (nextMode === 'kite_live') {
    const acc = demoState.strategy_acceptance;
    const agg = acc?.aggregate_acceptance;
    if (!acc || !acc.out_of_sample || !agg?.acceptance_passed || (agg?.trades ?? 0) < 200) {
      return {
        ok: false,
        error:
          'Refusing KITE LIVE arming: aggregate out-of-sample acceptance gate failed (186/200 trades, SQUEEZE_CLIMAX failed).',
        state: getDemoState(),
      };
    }
  }
  demoState.execution_mode = nextMode;
  demoState.running = true;
  demoState.day_state.kill_switch_triggered = false;
  demoState.audit_log.unshift({
    time: getCurrentIstParts().hhmmss,
    level: 'INFO',
    message: `Auto-Pilot ARMED in [${demoState.execution_mode.toUpperCase()}] mode (Demo).`,
  });
  return { ok: true, state: getDemoState() };
}

export function demoDisarm(): AutopilotActionResponse {
  demoState.running = false;
  demoState.audit_log.unshift({
    time: getCurrentIstParts().hhmmss,
    level: 'WARN',
    message: 'Auto-Pilot DISARMED by operator (Demo).',
  });
  return { ok: true, state: getDemoState() };
}

export function demoPanicFlatten(): AutopilotActionResponse {
  demoState.running = false;
  demoState.day_state.kill_switch_triggered = true;
  const openCount = Object.keys(demoState.day_state.open_positions).length;
  demoState.day_state.open_positions = {};
  demoState.day_state.unrealized_pnl_inr = 0;
  demoState.audit_log.unshift({
    time: getCurrentIstParts().hhmmss,
    level: 'CRITICAL',
    message: `PANIC FLATTEN EXECUTED (Demo): ${openCount} open position(s) flattened & kill-switch locked.`,
  });
  return { ok: true, state: getDemoState() };
}
