/**
 * Workspace configuration, NIFTY 50 universe metadata, portfolio & secrets store.
 * Pure in-memory store with env-var fallbacks (ephemeral-safe for AI Studio).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TRADER_DIR = path.resolve(process.env.TRADER_DATA_DIR || path.join(ROOT_DIR, 'trader-in'));
const INTEGRATIONS_FILE = path.join(TRADER_DIR, 'state', 'integrations.json');

export const IST_OFFSET_MS = 5.5 * 3600 * 1000;

export function formatIstDateTime(epochSec) {
  const d = new Date(epochSec * 1000 + IST_OFFSET_MS);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}

export function nowIstParts() {
  const d = new Date(Date.now() + IST_OFFSET_MS);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return {
    date: `${yyyy}-${mm}-${dd}`,
    hhmm: `${hh}:${mi}`,
    hhmmss: `${hh}:${mi}:${ss}`,
    full: `${yyyy}-${mm}-${dd} ${hh}:${mi}`,
    dow: d.getUTCDay(), // 0 Sun .. 6 Sat
  };
}

export function parseIstToEpoch(str) {
  const clean = (str || '2026-10-19 10:15').trim();
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
  if (!m) {
    return parseIstToEpoch('2026-10-19 10:15');
  }
  const utcMs = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    0
  ) - IST_OFFSET_MS;
  return Math.floor(utcMs / 1000);
}

const NIFTY50_SEED = [
  ['RELIANCE', 'Reliance Industries Ltd.', 'Oil Gas & Consumable Fuels', 1392.4, true, null],
  ['TCS', 'Tata Consultancy Services Ltd.', 'Information Technology', 4118.5, true, null],
  ['HDFCBANK', 'HDFC Bank Ltd.', 'Financial Services', 1712.8, true, null],
  ['ICICIBANK', 'ICICI Bank Ltd.', 'Financial Services', 1296.4, true, null],
  ['INFY', 'Infosys Ltd.', 'Information Technology', 1884.2, true, null],
  ['SBIN', 'State Bank of India', 'Financial Services', 824.6, true, null],
  ['BHARTIARTL', 'Bharti Airtel Ltd.', 'Telecommunication', 1682.3, true, null],
  ['AXISBANK', 'Axis Bank Ltd.', 'Financial Services', 1188.5, true, null],
  ['KOTAKBANK', 'Kotak Mahindra Bank Ltd.', 'Financial Services', 1846.0, true, null],
  ['LT', 'Larsen & Toubro Ltd.', 'Capital Goods', 3592.7, true, null],
  ['ITC', 'ITC Ltd.', 'Fast Moving Consumer Goods', 488.9, true, null],
  ['HCLTECH', 'HCL Technologies Ltd.', 'Information Technology', 1842.6, true, null],
  ['SUNPHARMA', 'Sun Pharmaceutical Industries Ltd.', 'Healthcare', 1894.1, true, null],
  ['TATACONSUM', 'Tata Consumer Products Ltd.', 'Fast Moving Consumer Goods', 1096.5, true, null],
  ['TATASTEEL', 'Tata Steel Ltd.', 'Metals & Mining', 156.8, true, null],
  ['HINDALCO', 'Hindalco Industries Ltd.', 'Metals & Mining', 718.4, true, null],
  ['NTPC', 'NTPC Ltd.', 'Power', 418.2, true, null],
  ['ONGC', 'Oil & Natural Gas Corporation Ltd.', 'Oil Gas & Consumable Fuels', 284.7, true, null],
  ['BEL', 'Bharat Electronics Ltd.', 'Capital Goods', 292.4, true, null],
  ['TECHM', 'Tech Mahindra Ltd.', 'Information Technology', 1698.0, true, null],
  ['TITAN', 'Titan Company Ltd.', 'Consumer Durables', 3412.5, true, null],
  ['M&M', 'Mahindra & Mahindra Ltd.', 'Automobile and Auto Components', 3024.8, true, null],
  ['MARUTI', 'Maruti Suzuki India Ltd.', 'Automobile and Auto Components', 12485.0, true, null],
  ['ADANIPORTS', 'Adani Ports and Special Economic Zone Ltd.', 'Services', 1396.2, true, null],
  ['COALINDIA', 'Coal India Ltd.', 'Oil Gas & Consumable Fuels', 486.3, true, null],
  ['BAJFINANCE', 'Bajaj Finance Ltd.', 'Financial Services', 7142.0, true, null],
  ['BAJAJFINSV', 'Bajaj Finserv Ltd.', 'Financial Services', 1824.5, true, null],
  ['ASIANPAINT', 'Asian Paints Ltd.', 'Consumer Durables', 2998.4, true, null],
  ['WIPRO', 'Wipro Ltd.', 'Information Technology', 542.6, true, null],
  ['ULTRACEMCO', 'UltraTech Cement Ltd.', 'Construction Materials', 11240.0, true, null],
  ['POWERGRID', 'Power Grid Corporation of India Ltd.', 'Power', 328.9, true, null],
  ['JSWSTEEL', 'JSW Steel Ltd.', 'Metals & Mining', 984.2, true, null],
  ['NESTLEIND', 'Nestle India Ltd.', 'Fast Moving Consumer Goods', 2468.5, true, null],
  ['HINDUNILVR', 'Hindustan Unilever Ltd.', 'Fast Moving Consumer Goods', 2694.0, true, null],
  ['TATAMOTORS', 'Tata Motors Ltd.', 'Automobile and Auto Components', 918.4, true, null],
  ['DRREDDY', 'Dr. Reddys Laboratories Ltd.', 'Healthcare', 1342.6, true, null],
  ['CIPLA', 'Cipla Ltd.', 'Healthcare', 1598.2, true, null],
  ['APOLLOHOSP', 'Apollo Hospitals Enterprise Ltd.', 'Healthcare', 6948.0, true, null],
  ['EICHERMOT', 'Eicher Motors Ltd.', 'Automobile and Auto Components', 4812.5, true, null],
  ['BAJAJ-AUTO', 'Bajaj Auto Ltd.', 'Automobile and Auto Components', 10240.0, true, null],
  ['HEROMOTOCO', 'Hero MotoCorp Ltd.', 'Automobile and Auto Components', 5342.0, true, null],
  ['GRASIM', 'Grasim Industries Ltd.', 'Construction Materials', 2684.5, true, null],
  ['INDUSINDBK', 'IndusInd Bank Ltd.', 'Financial Services', 1348.2, true, null],
  ['SBILIFE', 'SBI Life Insurance Company Ltd.', 'Financial Services', 1732.0, true, null],
  ['HDFCLIFE', 'HDFC Life Insurance Company Ltd.', 'Financial Services', 718.6, true, null],
  ['ADANIENT', 'Adani Enterprises Ltd.', 'Metals & Mining', 3014.5, true, null],
  ['TRENT', 'Trent Ltd.', 'Consumer Services', 7482.0, true, null],
  ['SHRIRAMFIN', 'Shriram Finance Ltd.', 'Financial Services', 3186.4, true, null],
  ['BPCL', 'Bharat Petroleum Corporation Ltd.', 'Oil Gas & Consumable Fuels', 338.2, true, null],
  ['BRITANNIA', 'Britannia Industries Ltd.', 'Fast Moving Consumer Goods', 5842.0, true, null],
];

const NIFTY_META_MAP = {};
for (const [symbol, name, industry, basePrice, cas, band] of NIFTY50_SEED) {
  NIFTY_META_MAP[symbol] = {
    symbol,
    name,
    industry,
    series: 'EQ',
    nifty50: true,
    nifty500: true,
    band,
    cas,
    base_price: basePrice,
  };
}

export function loadNiftyMetadata() {
  return NIFTY_META_MAP;
}

const integrationsState = {
  data_provider: 'auto',
  execution_broker: 'zerodha_paper',
  mode: 'live',
  replay_clock: '2026-10-19 10:15',
  kite: {
    api_key: '',
    api_secret: '',
    access_token: '',
    has_connect_data: false,
  },
  fyers: {
    app_id: '',
    secret_id: '',
    access_token: '',
    redirect_uri: 'http://localhost:3000/api/auth/fyers/callback',
  },
  gemini: {
    api_key: '',
    model: 'gemini-2.5-flash',
  },
  zero_ip: {
    enabled: null,
    proxy_url: 'https://zeroip.snipy.in:8443',
    api_key: '',
    ipv6: '',
  },
  compliance: {
    strategy_id: '',
    self_certified: false,
  },
};

function loadPersistedIntegrations() {
  try {
    if (!fs.existsSync(INTEGRATIONS_FILE)) return;
    const saved = JSON.parse(fs.readFileSync(INTEGRATIONS_FILE, 'utf8'));
    if (!saved || typeof saved !== 'object') return;
    for (const [k, v] of Object.entries(saved)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && integrationsState[k] && typeof integrationsState[k] === 'object') {
        Object.assign(integrationsState[k], v);
      } else if (v !== undefined) {
        integrationsState[k] = v;
      }
    }
  } catch {
    // ignore corrupt/missing persisted integrations
  }
}

function persistIntegrations() {
  try {
    fs.mkdirSync(path.dirname(INTEGRATIONS_FILE), { recursive: true });
    const tmp = `${INTEGRATIONS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(integrationsState, null, 2), 'utf8');
    fs.renameSync(tmp, INTEGRATIONS_FILE);
  } catch {
    // ignore disk persistence errors in read-only environments
  }
}

loadPersistedIntegrations();

const tradingConfigState = {
  budget: 30000,
  max_loss_per_trade_inr: 300,
  max_daily_loss_inr: 600,
  max_trades_per_day: 3,
  min_reward_risk: 1.45,
  max_leverage: 2.0,
  paper: true,
  product: 'MIS',
  exchange: 'NSE',
};

const portfolioState = {
  cash: 50000.0,
  currency: 'INR',
  paper: true,
  positions: [],
  trades_today: 0,
  realized_pnl_today: 0.0,
};

export function getTradingConfig() {
  return { ...tradingConfigState };
}

export function saveTradingConfig(updates) {
  if (updates && typeof updates === 'object') {
    Object.assign(tradingConfigState, updates);
  }
  return getTradingConfig();
}

export function getPortfolio() {
  return {
    ...portfolioState,
    positions: portfolioState.positions.map((p) => ({ ...p })),
  };
}

export function updatePortfolio(fn) {
  fn(portfolioState);
  return getPortfolio();
}

export function getIntegrations(maskSecrets = false) {
  const data = structuredClone(integrationsState);

  if (!data.gemini.api_key && process.env.GEMINI_API_KEY) {
    data.gemini.api_key = process.env.GEMINI_API_KEY;
  }
  if (!data.kite.api_key && process.env.KITE_API_KEY) {
    data.kite.api_key = process.env.KITE_API_KEY;
  }
  if (!data.kite.api_secret && process.env.KITE_API_SECRET) {
    data.kite.api_secret = process.env.KITE_API_SECRET;
  }
  if (!data.kite.access_token && process.env.KITE_ACCESS_TOKEN) {
    data.kite.access_token = process.env.KITE_ACCESS_TOKEN;
  }
  if (!data.fyers.app_id && process.env.FYERS_APP_ID) {
    data.fyers.app_id = process.env.FYERS_APP_ID;
  }
  if (!data.fyers.secret_id && process.env.FYERS_SECRET_ID) {
    data.fyers.secret_id = process.env.FYERS_SECRET_ID;
  }
  if (!data.fyers.access_token && process.env.FYERS_ACCESS_TOKEN) {
    data.fyers.access_token = process.env.FYERS_ACCESS_TOKEN;
  }
  if (process.env.FYERS_REDIRECT_URI) {
    data.fyers.redirect_uri = process.env.FYERS_REDIRECT_URI.trim();
  }
  if (!data.compliance.strategy_id && process.env.SEBI_STRATEGY_ID) {
    data.compliance.strategy_id = process.env.SEBI_STRATEGY_ID.trim();
  }
  if (process.env.SEBI_ALGO_SELF_CERTIFIED) {
    data.compliance.self_certified = process.env.SEBI_ALGO_SELF_CERTIFIED.trim().toLowerCase() === 'true';
  }
  if (
    (!data.zero_ip.proxy_url || data.zero_ip.proxy_url === 'https://zeroip.snipy.in:8443') &&
    process.env.ZERO_IP_PROXY_URL
  ) {
    data.zero_ip.proxy_url = process.env.ZERO_IP_PROXY_URL.trim();
  }
  if (!data.zero_ip.api_key && process.env.ZERO_IP_API_KEY) {
    data.zero_ip.api_key = process.env.ZERO_IP_API_KEY.trim();
  }
  if (!data.zero_ip.ipv6 && process.env.ZERO_IP_IPV6) {
    data.zero_ip.ipv6 = process.env.ZERO_IP_IPV6.trim();
  }
  if (data.zero_ip.enabled === null || data.zero_ip.enabled === undefined) {
    const envFlag = String(process.env.ZERO_IP_ENABLED || '').trim().toLowerCase();
    if (envFlag === 'false') {
      data.zero_ip.enabled = false;
    } else if (envFlag === 'true' || (data.zero_ip.api_key && data.zero_ip.ipv6)) {
      data.zero_ip.enabled = true;
    } else {
      data.zero_ip.enabled = false;
    }
  }

  if (maskSecrets) {
    const out = structuredClone(data);
    out.kite.configured = Boolean(data.kite.api_key && data.kite.access_token);
    out.fyers.configured = Boolean(data.fyers.app_id && data.fyers.access_token);
    out.gemini.configured = Boolean(data.gemini.api_key);
    out.zero_ip.configured = Boolean(data.zero_ip.api_key && data.zero_ip.ipv6);
    out.zero_ip.active = Boolean(data.zero_ip.enabled && out.zero_ip.configured);

    const groups = [
      ['kite', ['api_key', 'api_secret', 'access_token']],
      ['fyers', ['secret_id', 'access_token']],
      ['gemini', ['api_key']],
      ['zero_ip', ['api_key']],
    ];
    for (const [secGroup, keys] of groups) {
      for (const k of keys) {
        const val = out[secGroup][k] || '';
        if (val && val.length > 6) {
          out[secGroup][k] = `${val.slice(0, 4)}...${val.slice(-3)}`;
        } else if (val) {
          out[secGroup][k] = '***';
        }
      }
    }
    return out;
  }
  return data;
}

export function saveIntegrations(updates) {
  if (updates && typeof updates === 'object') {
    for (const [k, v] of Object.entries(updates)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && integrationsState[k] && typeof integrationsState[k] === 'object') {
        for (const [sk, sv] of Object.entries(v)) {
          if (k === 'compliance' && sk === 'self_certified') continue;
          if (typeof sv === 'string' && (sv.includes('...') || sv === '***')) continue;
          const isClearableField = k === 'zero_ip' && (sk === 'ipv6' || sk === 'proxy_url');
          if (typeof sv === 'string' && !sv.trim() && !isClearableField && integrationsState[k][sk]) continue;
          if (k === 'zero_ip' && sk === 'proxy_url' && typeof sv === 'string' && !sv.trim()) {
            integrationsState[k][sk] = 'https://zeroip.snipy.in:8443';
          } else {
            integrationsState[k][sk] = typeof sv === 'string' ? sv.trim() : sv;
          }
        }
      } else if (v !== undefined) {
        integrationsState[k] = v;
      }
    }
  }
  const execMode = integrationsState.execution_broker || 'zerodha_paper';
  saveTradingConfig({ paper: execMode === 'zerodha_paper' });
  portfolioState.paper = execMode === 'zerodha_paper';
  persistIntegrations();
  return getIntegrations(true);
}
