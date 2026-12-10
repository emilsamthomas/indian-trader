import type {
  AutopilotActionResponse,
  AutopilotConfigPayload,
  CandleInterval,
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

export function getStoredAppPassword(): string {
  try {
    const fromStorage = typeof window !== 'undefined' ? window.localStorage.getItem('thanvish_app_password') : null;
    if (fromStorage && fromStorage.trim()) return fromStorage.trim();
  } catch {
    // ignore storage errors
  }
  return ((import.meta.env.VITE_APP_PASSWORD as string | undefined) || '').trim();
}

export function buildAuthHeaders(): Record<string, string> {
  const token = getStoredAppPassword();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function isBackendUnreachableError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof ApiError) {
    return (
      err.unreachable ||
      err.status === 0 ||
      err.status === 401 ||
      err.status === 502 ||
      err.status === 504
    );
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
        ...buildAuthHeaders(),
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
      headers: { 'Content-Type': 'application/json', ...buildAuthHeaders() },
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
};
