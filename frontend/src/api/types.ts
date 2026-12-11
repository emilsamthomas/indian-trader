export type ExecutionMode = 'live_paper' | 'kite_live' | 'replay_sim';
export type TradeSide = 'LONG' | 'SHORT';
export type FixedScalePct = 10 | 20 | 30;
export type CandleInterval = '1m' | '5m' | '15m';
export type AuditLevel = 'INFO' | 'TRADE' | 'RISK' | 'EXIT' | 'WARN' | 'ERROR' | 'CRITICAL';

export interface HealthResponse {
  ok: boolean;
  ist_time: string;
  market_open: boolean;
  holiday: boolean;
}

export interface RiskProfile {
  capital_inr: number;
  max_leverage: number;
  max_position_pct_of_buying_power: number;
  risk_per_trade_pct: number;
  daily_loss_limit_pct: number;
  max_trades_per_day: number;
  max_concurrent_positions: number;
  min_net_rr: number;
  max_charge_to_risk_pct: number;
  breakeven_trigger_r: number;
  trail_trigger_r: number;
  no_entry_before: string;
  no_entry_after: string;
  cas_flat_by: string;
  non_cas_flat_by: string;
}

export interface RegimeInfo {
  regime: string;
  breadth_above_vwap_pct: number;
  avg_choppiness: number;
  favored_sides?: TradeSide[];
  active_strategies?: string[];
  summary: string;
}

export interface OpenPosition {
  symbol: string;
  side: TradeSide;
  qty: number;
  entry: number;
  last_price: number;
  stop: number;
  current_stop: number;
  target: number;
  be_locked: boolean;
  strategy: string;
  score: number;
  rationale?: string;
  entry_time: string;
  flat_by: string;
  cas?: boolean;
  tick?: number;
  notional_inr?: number;
  charges_inr?: number;
  net_max_loss_inr?: number;
  unrealized_pnl_inr: number;
  kite_entry_order_id?: string | null;
  kite_sl_order_id?: string | null;
}

export interface SignalCandidate {
  symbol: string;
  strategy: string;
  side: TradeSide;
  entry: number;
  stop: number;
  target: number;
  score: number;
  time_ist?: string;
  hhmm?: string;
  rationale?: string;
  net_rr?: number;
  charge_to_risk_pct?: number;
  charges_inr?: number;
  qty?: number;
}

export interface AuditLogEntry {
  time: string;
  level: AuditLevel | string;
  message: string;
}

export interface ReconciliationDiffEntry {
  local: number;
  broker: number;
}

export interface ReconciliationState {
  ok: boolean;
  differences?: Record<string, ReconciliationDiffEntry | string>;
  local_positions?: Record<string, number>;
  broker_positions?: Record<string, number>;
  checked_at?: string | null;
}

export interface StaticIpState {
  enabled: boolean;
  configured: boolean;
  active: boolean;
  ipv6: string;
  proxy_url: string;
}

export interface StrategyAcceptanceMetrics {
  trades: number;
  expectancy_net_r: number;
  trade_sharpe: number;
  acceptance_passed: boolean;
}

export interface StrategyAcceptance {
  dataset: string;
  assessed_at: string;
  out_of_sample: boolean;
  aggregate_acceptance: StrategyAcceptanceMetrics;
  by_strategy: Record<string, StrategyAcceptanceMetrics>;
}

export interface EgressStatus {
  address: string | null;
  family: 4 | 6 | null;
  whitelist_ip: string | null;
  matches_whitelist: boolean | null;
  checked_at?: string | null;
  source?: string;
}

export interface ClosedTrade {
  date?: string;
  symbol: string;
  side: TradeSide;
  strategy: string;
  qty: number;
  entry: number;
  exit: number;
  entry_time: string;
  exit_time: string;
  gross_pnl_inr: number;
  charges_inr: number;
  net_pnl_inr: number;
  reason: string;
}

export interface DayState {
  realized_pnl_inr: number;
  unrealized_pnl_inr: number;
  total_charges_inr: number;
  trades_taken: number;
  wins: number;
  losses: number;
  consecutive_losses: number;
  kill_switch_triggered: boolean;
  open_positions: Record<string, OpenPosition>;
  trade_to_trade_excluded?: string[];
}

export interface DaemonState {
  running: boolean;
  execution_mode: ExecutionMode;
  poll_seconds: number;
  session_date: string;
  sim_clock?: string;
  risk_profile: RiskProfile;
  enabled_strategies: string[];
  watchlist: string[];
  regime: RegimeInfo;
  day_state: DayState;
  closed_trades: ClosedTrade[];
  latest_signals: SignalCandidate[];
  audit_log: AuditLogEntry[];
  last_heartbeat_ist: string | null;
  reconciliation?: ReconciliationState;
  static_ip?: StaticIpState;
  strategy_acceptance?: StrategyAcceptance | null;
  egress?: EgressStatus | null;
  computed?: {
    max_daily_loss_inr: number;
    max_trade_risk_inr: number;
    buying_power_inr: number;
    net_day_pnl_inr: number;
    open_positions_list: OpenPosition[];
  };
}

export interface SignalsResponse {
  ok: boolean;
  signals: SignalCandidate[];
}

export interface BrokerPosition {
  tradingsymbol: string;
  product?: string;
  quantity?: number;
  qty?: number;
  average_price?: number;
  last_price?: number;
  pnl?: number;
  m2m?: number;
}

export interface PositionsResponse {
  ok: boolean;
  positions: BrokerPosition[];
  reconciliation?: ReconciliationState;
  error?: string;
  unavailable?: boolean;
}

export interface TradesResponse {
  ok: boolean;
  trades: ClosedTrade[];
}

export interface CandleBar {
  time: number;
  ist: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface VwapPoint {
  time: number;
  vwap: number;
  upper_1sd?: number;
  lower_1sd?: number;
}

export interface SmcMarker {
  time: number;
  position: 'aboveBar' | 'belowBar';
  color: string;
  shape: 'arrowUp' | 'arrowDown' | 'circle' | 'square';
  text: string;
}

export interface FvgZone {
  type: 'BULLISH_FVG' | 'BEARISH_FVG' | string;
  bottom: number;
  top: number;
  at: string;
}

export interface OrderBlockZone {
  type: string;
  low: number;
  high: number;
  at: string;
}

export interface SmcStructure {
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | string;
  last_event: string;
  fvgs: FvgZone[];
  order_block: OrderBlockZone | null;
  markers: SmcMarker[];
}

export interface KeyLevels {
  pdh: number | null;
  pdl: number | null;
  pdc: number | null;
  or_high: number | null;
  or_low: number | null;
  day_high: number | null;
  day_low: number | null;
}

export interface QuantSnapshot {
  last_price: number;
  prev_close: number;
  day_change_pct: number;
  vwap: number;
  vwap_dist_pct: number;
  rvol: number;
  institutional_bars_count: number;
  rsi_14: number | null;
  atr_14: number | null;
  choppiness_14: number | null;
  chop_regime: 'TRENDING' | 'TRANSITIONAL' | 'CHOPPY' | string;
  levels: KeyLevels;
  smc: SmcStructure;
  nifty50: boolean;
  industry: string;
  recommended_fixed_scale_pct: FixedScalePct;
}

export interface ValidateResponse {
  ok: boolean;
  symbol: string;
  source: string;
  score: number;
  verdict: string;
  verdict_label: string;
  ai_source: string;
  ai_narrative: string;
  reasons_pro: string[];
  reasons_con: string[];
  snapshot: QuantSnapshot;
  candles: CandleBar[];
  vwap_series: VwapPoint[];
  institutional_bar_times: number[];
  requested_side?: TradeSide | null;
}

export interface MaskedIntegrations {
  data_provider: string;
  execution_broker: string;
  mode: string;
  replay_clock?: string;
  kite: {
    api_key: string;
    api_secret: string;
    access_token: string;
    configured?: boolean;
  };
  fyers: {
    app_id: string;
    secret_id: string;
    access_token: string;
    redirect_uri: string;
    configured?: boolean;
  };
  gemini: {
    api_key: string;
    model: string;
    configured?: boolean;
  };
  zero_ip: {
    enabled: boolean;
    proxy_url: string;
    api_key: string;
    ipv6: string;
    configured?: boolean;
    active?: boolean;
  };
  compliance?: {
    strategy_id: string;
    self_certified: boolean;
  };
}

export interface TradingConfig {
  budget: number;
  max_loss_per_trade_inr: number;
  max_daily_loss_inr: number;
  max_trades_per_day: number;
  min_reward_risk: number;
  max_leverage?: number;
  paper: boolean;
  product: string;
  exchange: string;
}

export interface SettingsResponse {
  ok?: boolean;
  integrations: MaskedIntegrations;
  trading_config: TradingConfig;
}

export interface SettingsUpdatePayload {
  integrations?: Partial<{
    data_provider: string;
    execution_broker: string;
    mode: string;
    zero_ip: Partial<{
      enabled: boolean;
      proxy_url: string;
      ipv6: string;
      api_key: string;
    }>;
  }>;
  trading_config?: Partial<TradingConfig>;
}

export interface AutopilotConfigPayload {
  execution_mode?: ExecutionMode;
  risk_profile?: Partial<RiskProfile>;
  enabled_strategies?: string[];
  poll_seconds?: number;
}

export interface AutopilotActionResponse {
  ok: boolean;
  state?: DaemonState;
  error?: string;
}

export interface UniverseSymbol {
  symbol: string;
  name: string;
  industry: string;
  nifty50: boolean;
  cas: boolean;
  band: number | null;
  base_price?: number;
}

export interface UniverseResponse {
  count: number;
  nifty50: UniverseSymbol[];
}

export interface WatchlistItem {
  symbol: string;
  name: string;
  industry: string;
  nifty50: boolean;
  cas: boolean;
  ltp: number;
  prev_close: number;
  day_change_pct: number;
  vwap: number;
  vwap_dist_pct: number;
  rvol: number;
  chop_14: number;
  orb_status: 'ABOVE_ORH' | 'BELOW_ORL' | 'INSIDE' | string;
  bias: 'BULL' | 'BEAR' | 'NEUTRAL' | string;
  strength_score: number;
  has_position: boolean;
  signal: {
    side: TradeSide;
    strategy: string;
    score: number;
  } | null;
  source?: string;
}

export interface WatchlistResponse {
  ok: boolean;
  mode?: string;
  count: number;
  updated_at?: string;
  items: WatchlistItem[];
}

export interface BacktestRunPayload {
  dataset?: 'live_recent' | 'nifty50_oct19' | 'reliance_60d' | 'fyers_history';
  capital_inr?: number;
  max_days?: number;
  enabled_strategies?: string[];
}

export interface BacktestRunResponse {
  ok: boolean;
  dataset: string;
  symbols_count: number;
  error?: string;
  report?: {
    sessions_tested: number;
    starting_capital_inr: number;
    ending_capital_inr: number;
    net_return_pct: number;
    total_trades: number;
    win_rate_pct: number;
    profit_factor: number;
    gross_pnl_inr: number;
    total_charges_inr: number;
    net_pnl_inr: number;
    max_drawdown_pct: number;
    out_of_sample: boolean;
    split_date?: string;
  };
}

export interface HistoryStatusResponse {
  ok: boolean;
  interval: string;
  dir: string;
  symbols_count: number;
  total_bytes: number;
  total_mb: number;
  total_candles: number;
  earliest_ts?: number | null;
  latest_ts?: number | null;
  symbols?: Array<{
    symbol: string;
    candles: number;
    bytes: number;
    earliest_ts?: number | null;
    latest_ts?: number | null;
  }>;
  error?: string;
}

export interface MorningPrepItem {
  symbol: string;
  name?: string;
  industry: string;
  ltp: number;
  prev_close?: number;
  two_day_return_pct: number;
  close_loc_pct: number;
  iep_gap_pct: number;
  rvol: number;
  direction: 'LONG' | 'SHORT' | string;
  prep_score: number;
  catalyst?: string;
}

export interface MorningPrepSector {
  sector: string;
  avg_return_pct: number;
  count: number;
  top_symbol?: string;
}

export interface MorningPrepResponse {
  ok: boolean;
  mode?: string;
  updated_at?: string;
  preopen_live?: boolean;
  sectors: MorningPrepSector[];
  in_play: MorningPrepItem[];
  error?: string;
}

export interface OneMinFootprintHit {
  symbol: string;
  industry?: string;
  ltp: number;
  rvol_1m: number;
  surge: boolean;
  direction: 'BULL' | 'BEAR' | string;
  trigger: string;
  vwap_dist_pct?: number;
  bar_change_pct?: number;
  time_ist?: string;
}

export interface OneMinFootprintResponse {
  ok: boolean;
  mode?: string;
  updated_at?: string;
  scanned: number;
  hits: OneMinFootprintHit[];
  error?: string;
}

export interface PaperSimulateEntryPayload {
  symbol: string;
  side: TradeSide;
  entry_price?: number;
  stop_loss?: number;
  target?: number;
  strategy?: string;
  rationale?: string;
  ignore_session_window?: boolean;
}

export interface PaperSimulateEntryResponse {
  ok: boolean;
  position?: OpenPosition;
  state?: DaemonState;
  error?: string;
}

export interface BacktestTunePayload {
  dataset?: 'live_recent' | 'nifty50_oct19' | 'reliance_60d' | 'fyers_history';
  rule_prompt?: string;
  capital_inr?: number;
  risk_per_trade_pct?: number;
  min_net_rr?: number;
  max_charge_to_risk_pct?: number;
  enabled_strategies?: string[];
  trials?: number;
}

export interface BacktestTuneResponse {
  ok: boolean;
  dataset: string;
  symbols_count: number;
  parsed_overrides?: Record<string, unknown>;
  applied_profile?: {
    capital_inr: number;
    risk_per_trade_pct: number;
    min_net_rr: number;
    max_charge_to_risk_pct: number;
    enabled_strategies: string[];
  };
  baseline_oos?: {
    trades: number;
    win_rate_pct?: number;
    expectancy_r?: number;
    sharpe?: number;
    net_pnl_inr?: number;
  };
  stress_2x_oos?: {
    trades: number;
    win_rate_pct?: number;
    expectancy_r?: number;
    sharpe?: number;
    net_pnl_inr?: number;
  };
  dsr?: {
    dsr: number;
    expected_max_sr: number;
    trials: number;
    trades: number;
    pass: boolean;
  };
  error?: string;
}

export interface CncMetricsBlock {
  trades: number;
  win_rate_pct: number;
  profit_factor: number;
  gross_pnl_inr: number;
  total_charges_inr: number;
  net_pnl_inr: number;
  net_return_pct: number;
  cagr_pct: number;
  max_drawdown_pct: number;
  expectancy_r: number;
  trade_sharpe: number;
  dsr: number;
  avg_hold_days: number;
}

export interface CncMonthlyPick {
  symbol: string;
  ltp: number;
  sma200: number;
  ret_6m_pct: number;
  score: number;
  suggested_qty: number;
}

export interface CncSwingSignal {
  symbol: string;
  strategy: string;
  entry_ref: number;
  stop: number;
  target: number;
  atr: number;
  score: number;
  rsi2: number;
  rsi14: number;
  ret60: number;
  rationale: string;
  industry: string;
  suggested_qty: number;
  position_value_inr: number;
  est_cnc_charges_inr: number;
  date: string;
}

export interface CncBacktestPayload {
  mode?: 'monthly_momentum' | 'qf_m1' | 'swing';
  capital_inr?: number;
  top_k?: number;
  lookback_days?: number;
  rebalance_days?: number;
  enabled_strategies?: string[];
}

export interface CncBacktestResponse {
  ok: boolean;
  mode?: 'monthly_momentum' | 'qf_m1' | 'swing';
  strategy?: string;
  ranking_mode?: string;
  market_200dma_cash_gate?: boolean;
  cash_days_pct?: number;
  symbols_count?: number;
  sessions_tested?: number;
  date_range?: string;
  split_date?: string;
  capital_inr?: number;
  ending_equity_inr?: number;
  total_charges_inr?: number;
  max_drawdown_pct?: number;
  overall?: CncMetricsBlock;
  post_tax?: {
    stcg_rate_pct: number;
    stcg_tax_inr: number;
    net_pnl_inr: number;
    cagr_pct: number;
    alpha_vs_benchmark_cagr_pct: number;
  };
  benchmark_nifty50_ew?: {
    name: string;
    total_return_pct: number;
    cagr_pct: number;
    max_drawdown_pct: number;
    current_above_200dma: boolean;
  };
  in_sample?: CncMetricsBlock;
  out_of_sample?: CncMetricsBlock;
  stress_2x?: {
    overall?: CncMetricsBlock;
    out_of_sample?: CncMetricsBlock;
  };
  current_top_picks?: CncMonthlyPick[];
  error?: string;
}

export interface CncSignalsResponse {
  ok: boolean;
  date: string | null;
  scanned: number;
  monthly_top_picks: CncMonthlyPick[];
  swing_signals: CncSwingSignal[];
  error?: string;
}

export interface PaperLedgerPosition {
  symbol: string;
  status: 'PENDING_NEXT_OPEN' | 'FILLED_NEXT_OPEN';
  price_inr: number;
  qty: number;
  notional_inr: number;
  open_gap_pct: number | null;
  slot_drift_pct: number | null;
  modeled_2x_charges_inr: number | null;
}

export interface PaperLedgerEventPreview {
  seq: number;
  recorded_at: string;
  event_type: string;
  as_of_date: string | null;
  symbols: string[];
}

export interface PaperLedgerArmSummary {
  arm: 'gate_on' | 'gate_off';
  label: string;
  market_200dma_cash_gate: boolean;
  ledger_exists: boolean;
  integrity_ok: boolean;
  integrity_error: string | null;
  event_count: number;
  last_seq: number;
  last_recorded_at: string | null;
  last_event_type: string | null;
  as_of_date: string | null;
  capital_inr: number;
  deployed_inr: number;
  cash_reserve_inr: number;
  cash_pct: number;
  effective_independent_bets: number;
  avg_pairwise_corr: number | null;
  eligible_count: number;
  positions: PaperLedgerPosition[];
  recent_events: PaperLedgerEventPreview[];
}

export interface PaperComparisonResponse {
  ok: boolean;
  tag: string;
  frozen_engine_ok: boolean;
  engine_sha256: string;
  notional_inr: number;
  top_k: number;
  min_adv20_cr: number;
  market_gate: {
    as_of_date: string | null;
    universe_count: number;
    on: boolean;
    ew_500_level: number;
    ew_500_sma200: number;
    distance_pct: number;
  } | null;
  shared_signal_dates: number;
  divergent_signals: number;
  gate_on: PaperLedgerArmSummary;
  gate_off: PaperLedgerArmSummary;
}
