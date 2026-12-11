import type {
  AutopilotActionResponse,
  AutopilotConfigPayload,
  BacktestRunPayload,
  BacktestRunResponse,
  BacktestTunePayload,
  BacktestTuneResponse,
  CandleInterval,
  CncBacktestPayload,
  CncBacktestResponse,
  CncSignalsResponse,
  PaperComparisonResponse,
  DaemonState,
  ExecutionMode,
  HealthResponse,
  HistoryStatusResponse,
  MorningPrepResponse,
  OneMinFootprintResponse,
  PaperSimulateEntryPayload,
  PaperSimulateEntryResponse,
  PositionsResponse,
  SettingsResponse,
  SettingsUpdatePayload,
  SignalsResponse,
  TradesResponse,
  TradeSide,
  UniverseResponse,
  ValidateResponse,
  WatchlistResponse,
} from './types';
import {
  demoArm,
  demoDisarm,
  demoPanicFlatten,
  getDemoHealth,
  getDemoPositions,
  getDemoSettings,
  getDemoSignals,
  getDemoState,
  getDemoTrades,
  getDemoUniverse,
  getDemoValidation,
  mutateDemoAutopilotConfig,
  mutateDemoSettings,
} from './demoData';

export const API_BASE =
  (import.meta.env.VITE_API_BASE as string | undefined)?.trim().replace(/\/+$/, '') || '';

export const DISPLAY_API_BASE = API_BASE || 'http://127.0.0.1:3000 (same-origin / proxy)';

export class ApiError extends Error {
  status: number;
  payload: unknown;
  unreachable: boolean;

  constructor(message: string, status: number, payload?: unknown, unreachable = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
    this.unreachable = unreachable;
  }
}

export function isBackendUnreachableError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof ApiError) {
    return err.unreachable || err.status === 0 || err.status === 502 || err.status === 504;
  }
  if (err instanceof TypeError) return true;
  if (err instanceof Error) {
    return /failed to fetch|networkerror|load failed|econnrefused|aborted/i.test(err.message);
  }
  return false;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${API_BASE}${path}`;
  let resp: Response;
  try {
    resp = await fetch(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers || {}),
      },
    });
  } catch (err) {
    throw new ApiError(
      err instanceof Error ? err.message : 'Backend unreachable',
      0,
      null,
      true
    );
  }

  const text = await resp.text();
  let data: unknown = null;
  let parsedJson = false;
  if (text) {
    try {
      data = JSON.parse(text);
      parsedJson = true;
    } catch {
      data = { raw: text };
    }
  }

  if (!resp.ok) {
    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const msg =
      (typeof obj.error === 'string' && obj.error) ||
      (typeof obj.detail === 'string' && obj.detail) ||
      `HTTP ${resp.status}`;
    const isProxyDown = resp.status === 502 || resp.status === 504;
    throw new ApiError(msg, resp.status, data, isProxyDown);
  }

  if (text && !parsedJson) {
    throw new ApiError('Unexpected non-JSON response from API endpoint', resp.status, data, true);
  }

  return data as T;
}

export const quantApi = {
  /** GET /api/health — IST clock, market_open, holiday */
  async getHealth(demoMode = false): Promise<HealthResponse> {
    if (demoMode) return getDemoHealth();
    return requestJson<HealthResponse>('/api/health');
  },

  /** GET /api/state — daemon state, regime, open positions, signals, audit log, reconciliation */
  async getState(demoMode = false): Promise<DaemonState> {
    if (demoMode) return getDemoState();
    return requestJson<DaemonState>('/api/state');
  },

  /** GET /api/signals — scored candidate list */
  async getSignals(demoMode = false): Promise<SignalsResponse> {
    if (demoMode) return getDemoSignals();
    return requestJson<SignalsResponse>('/api/signals');
  },

  /** GET /api/positions — broker-reconciled positions (handles 503 reconciliation unavailable cleanly) */
  async getPositions(demoMode = false): Promise<PositionsResponse> {
    if (demoMode) return getDemoPositions();
    const url = `${API_BASE}/api/positions`;
    const resp = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
    });
    const data = (await resp.json().catch(() => ({}))) as Partial<PositionsResponse>;
    if (resp.status === 503) {
      return {
        ok: false,
        positions: [],
        reconciliation: data.reconciliation,
        error: data.error || 'Broker positions unavailable; reconciliation cannot be confirmed.',
        unavailable: true,
      };
    }
    if (!resp.ok) {
      throw new ApiError(data.error || `HTTP ${resp.status}`, resp.status, data);
    }
    return {
      ok: Boolean(data.ok),
      positions: data.positions || [],
      reconciliation: data.reconciliation,
    };
  },

  /** GET /api/trades — closed trades ledger */
  async getTrades(date?: string, demoMode = false): Promise<TradesResponse> {
    if (demoMode) return getDemoTrades();
    const qs = date ? `?date=${encodeURIComponent(date)}` : '';
    return requestJson<TradesResponse>(`/api/trades${qs}`);
  },

  /** GET /api/validate — deterministic indicators + SMC + Gemini narrative */
  async getValidation(
    symbol: string,
    side?: TradeSide,
    demoMode = false
  ): Promise<ValidateResponse> {
    if (demoMode) return getDemoValidation(symbol, side);
    const params = new URLSearchParams({ symbol: symbol.trim().toUpperCase() });
    if (side) params.set('side', side);
    return requestJson<ValidateResponse>(`/api/validate?${params.toString()}`);
  },

  /** GET /api/chart/:symbol — intraday candles, VWAP, ORH/ORL, SMC & prev_close */
  async getChart(
    symbol: string,
    interval: CandleInterval = '5m',
    demoMode = false
  ): Promise<ValidateResponse> {
    if (demoMode) return getDemoValidation(symbol, null);
    const params = new URLSearchParams({ interval, ask_llm: 'false' });
    return requestJson<ValidateResponse>(
      `/api/chart/${encodeURIComponent(symbol.trim().toUpperCase())}?${params.toString()}`
    );
  },

  /** GET /api/universe — NIFTY50 symbols metadata */
  async getUniverse(demoMode = false): Promise<UniverseResponse> {
    if (demoMode) return getDemoUniverse();
    return requestJson<UniverseResponse>('/api/universe');
  },

  /** GET /api/watchlist/ranked — live strength-ranked NSE watchlist */
  async getRankedWatchlist(demoMode = false): Promise<WatchlistResponse> {
    if (demoMode) {
      const uni = getDemoUniverse();
      return {
        ok: true,
        mode: 'demo',
        count: uni.nifty50.length,
        items: uni.nifty50.slice(0, 16).map((u, idx) => ({
          symbol: u.symbol,
          name: u.name,
          industry: u.industry,
          nifty50: u.nifty50,
          cas: u.cas,
          ltp: u.base_price ?? 1200,
          prev_close: u.base_price ?? 1200,
          day_change_pct: Number((((idx % 5) - 2) * 0.65).toFixed(2)),
          vwap: u.base_price ?? 1200,
          vwap_dist_pct: Number((((idx % 5) - 2) * 0.3).toFixed(2)),
          rvol: Number((0.9 + (idx % 4) * 0.45).toFixed(2)),
          chop_14: 44 + (idx % 5) * 4,
          orb_status: idx % 3 === 0 ? 'ABOVE_ORH' : idx % 3 === 1 ? 'BELOW_ORL' : 'INSIDE',
          bias: idx % 3 === 0 ? 'BULL' : idx % 3 === 1 ? 'BEAR' : 'NEUTRAL',
          strength_score: Math.max(25, 86 - idx * 3),
          has_position: false,
          signal: null,
        })),
      };
    }
    return requestJson<WatchlistResponse>('/api/watchlist/ranked');
  },

  /** POST /api/backtest/run — run walk-forward out-of-sample backtest and record acceptance */
  async runBacktest(
    payload: BacktestRunPayload,
    demoMode = false
  ): Promise<BacktestRunResponse> {
    if (demoMode) {
      return {
        ok: false,
        dataset: payload.dataset || 'nifty50_oct19',
        symbols_count: 0,
        error: 'Exit Demo Mode to run a live walk-forward backtest against the backend.',
      };
    }
    return requestJson<BacktestRunResponse>('/api/backtest/run', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /** GET /api/history/status — inspect local multi-year Fyers candle store */
  async getHistoryStatus(interval = '5m', demoMode = false): Promise<HistoryStatusResponse> {
    if (demoMode) {
      return {
        ok: true,
        interval,
        dir: 'trader-in/history',
        symbols_count: 0,
        total_bytes: 0,
        total_mb: 0,
        total_candles: 0,
      };
    }
    return requestJson<HistoryStatusResponse>(
      `/api/history/status?interval=${encodeURIComponent(interval)}`
    );
  },

  /** GET /api/premarket/morning-prep — 9:15 AM top sectors + top 8 in-play momentum stocks */
  async getMorningPrep(force = false, demoMode = false): Promise<MorningPrepResponse> {
    if (demoMode) {
      return { ok: true, mode: 'demo', sectors: [], in_play: [] };
    }
    return requestJson<MorningPrepResponse>(
      `/api/premarket/morning-prep${force ? '?force=true' : ''}`
    );
  },

  /** GET /api/scanner/footprints — 1-minute institutional volume surge detector */
  async getOneMinFootprints(force = false, demoMode = false): Promise<OneMinFootprintResponse> {
    if (demoMode) {
      return { ok: true, mode: 'demo', scanned: 0, hits: [] };
    }
    return requestJson<OneMinFootprintResponse>(
      `/api/scanner/footprints${force ? '?force=true' : ''}`
    );
  },

  /** POST /api/paper/simulate-entry — one-click paper entry from Validator (blocked in kite_live) */
  async simulatePaperEntry(
    payload: PaperSimulateEntryPayload,
    demoMode = false
  ): Promise<PaperSimulateEntryResponse> {
    if (demoMode) {
      return {
        ok: false,
        error: 'Exit Demo Mode to submit a simulated paper entry to the backend.',
      };
    }
    return requestJson<PaperSimulateEntryResponse>('/api/paper/simulate-entry', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /** POST /api/backtest/tune — natural-language / structured rule lab + DSR & 2x cost stress */
  async tuneBacktest(
    payload: BacktestTunePayload,
    demoMode = false
  ): Promise<BacktestTuneResponse> {
    if (demoMode) {
      return {
        ok: false,
        dataset: payload.dataset || 'nifty50_oct19',
        symbols_count: 0,
        error: 'Exit Demo Mode to run the Rule Lab against the backend.',
      };
    }
    return requestJson<BacktestTuneResponse>('/api/backtest/tune', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /** GET /api/settings — masked integrations & trading config */
  async getSettings(demoMode = false): Promise<SettingsResponse> {
    if (demoMode) return getDemoSettings();
    return requestJson<SettingsResponse>('/api/settings');
  },

  /** PUT /api/settings — update settings & mode */
  async updateSettings(
    payload: SettingsUpdatePayload,
    demoMode = false
  ): Promise<SettingsResponse> {
    if (demoMode) return mutateDemoSettings(payload);
    return requestJson<SettingsResponse>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  /** POST /api/autopilot/config — update daemon risk profile & execution mode */
  async updateAutopilotConfig(
    payload: AutopilotConfigPayload,
    demoMode = false
  ): Promise<AutopilotActionResponse> {
    if (demoMode) return mutateDemoAutopilotConfig(payload);
    return requestJson<AutopilotActionResponse>('/api/autopilot/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /** POST /api/autopilot/start — arm daemon */
  async arm(mode?: ExecutionMode, demoMode = false): Promise<AutopilotActionResponse> {
    if (demoMode) return demoArm(mode);
    return requestJson<AutopilotActionResponse>('/api/autopilot/start', {
      method: 'POST',
      body: JSON.stringify(mode ? { mode, execution_mode: mode } : {}),
    });
  },

  /** POST /api/autopilot/stop — disarm daemon */
  async disarm(demoMode = false): Promise<AutopilotActionResponse> {
    if (demoMode) return demoDisarm();
    return requestJson<AutopilotActionResponse>('/api/autopilot/stop', {
      method: 'POST',
    });
  },

  /** POST /api/autopilot/panic — emergency flatten all & lock */
  async panicFlatten(demoMode = false): Promise<AutopilotActionResponse> {
    if (demoMode) return demoPanicFlatten();
    return requestJson<AutopilotActionResponse>('/api/autopilot/panic', {
      method: 'POST',
    });
  },

  /** POST /api/cnc/backtest — 5-year Daily Equity Delivery (CNC) backtest with real Zerodha CNC charges */
  async runCncBacktest(payload: CncBacktestPayload): Promise<CncBacktestResponse> {
    return requestJson<CncBacktestResponse>('/api/cnc/backtest', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /** GET /api/cnc/signals — Daily CNC monthly momentum top picks + daily swing signals */
  async getCncSignals(capitalInr = 30000, topK = 3): Promise<CncSignalsResponse> {
    const qs = new URLSearchParams({
      capital_inr: String(capitalInr),
      top_k: String(topK),
    });
    return requestJson<CncSignalsResponse>(`/api/cnc/signals?${qs.toString()}`);
  },

  /** GET /api/paper/comparison - Concurrent Gate ON vs. Gate OFF paper ledgers */
  async getPaperComparison(): Promise<PaperComparisonResponse> {
    return requestJson<PaperComparisonResponse>('/api/paper/comparison');
  },
};
