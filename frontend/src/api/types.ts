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
