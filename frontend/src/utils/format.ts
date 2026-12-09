import type { RiskProfile, SignalCandidate, TradeSide } from '../api/types';

export function formatINR(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '—';
  }
  const num = Number(value);
  const abs = Math.abs(num);
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(abs);
  return `${num < 0 ? '-' : ''}₹${formatted}`;
}

export function formatSignedINR(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '—';
  }
  const num = Number(value);
  const sign = num > 0 ? '+' : num < 0 ? '-' : '';
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(Math.abs(num));
  return `${sign}₹${formatted}`;
}

export function formatPct(value: number | null | undefined, decimals = 2, signed = true): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '—';
  }
  const num = Number(value);
  const sign = signed && num > 0 ? '+' : '';
  return `${sign}${num.toFixed(decimals)}%`;
}

export function formatNumber(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '—';
  }
  return Number(value).toFixed(decimals);
}

export function getCurrentIstParts(nowMs = Date.now()): {
  date: string;
  hhmm: string;
  hhmmss: string;
  totalSeconds: number;
} {
  const istMs = nowMs + 5.5 * 3600 * 1000;
  const d = new Date(istMs);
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
    totalSeconds: d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds(),
  };
}

export function computeFlatByCountdown(flatByHhmm: string, nowMs = Date.now()): {
  label: string;
  urgent: boolean;
  past: boolean;
} {
  const match = String(flatByHhmm || '15:00').match(/^(\d{2}):(\d{2})/);
  if (!match) {
    return { label: flatByHhmm || '15:00', urgent: false, past: false };
  }
  const targetSec = Number(match[1]) * 3600 + Number(match[2]) * 60;
  const { totalSeconds } = getCurrentIstParts(nowMs);
  const diff = targetSec - totalSeconds;

  if (diff <= 0) {
    return { label: `DUE (${flatByHhmm})`, urgent: true, past: true };
  }

  const hrs = Math.floor(diff / 3600);
  const mins = Math.floor((diff % 3600) / 60);
  const secs = diff % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  const label = hrs > 0 ? `${hrs}h ${pad(mins)}m ${pad(secs)}s` : `${pad(mins)}m ${pad(secs)}s`;
  return { label, urgent: diff <= 900, past: false };
}

function roundNum(val: number, decimals = 2): number {
  const f = 10 ** decimals;
  return Math.round((val + Number.EPSILON) * f) / f;
}

/**
 * Exact Zerodha MIS round-trip charge calculation (matches server/riskController.mjs)
 * used to render Net R:R and Charge-to-Risk % on candidate signals when not pre-populated.
 */
export function computeZerodhaMisCharges(
  side: TradeSide,
  entryPrice: number,
  exitPrice: number,
  qty: number
): number {
  if (qty <= 0 || entryPrice <= 0 || exitPrice <= 0) return 0;
  const isLong = side === 'LONG';
  const buyVal = (isLong ? entryPrice : exitPrice) * qty;
  const sellVal = (isLong ? exitPrice : entryPrice) * qty;
  const turnover = buyVal + sellVal;
  const brokerage = Math.min(20, buyVal * 0.0003) + Math.min(20, sellVal * 0.0003);
  const stt = sellVal * 0.00025;
  const exchangeFee = turnover * 0.0000297;
  const sebiFee = turnover * 0.000001;
  const stampDuty = buyVal * 0.00003;
  const gst = 0.18 * (brokerage + exchangeFee + sebiFee);
  return roundNum(brokerage + stt + exchangeFee + sebiFee + stampDuty + gst, 2);
}

export interface SignalEconomics {
  qty: number;
  netRr: number;
  chargeToRiskPct: number;
  estChargesInr: number;
  netMaxLossInr: number;
}

export function evaluateSignalEconomics(
  signal: SignalCandidate,
  riskProfile?: Partial<RiskProfile> | null
): SignalEconomics {
  if (
    typeof signal.net_rr === 'number' &&
    typeof signal.charge_to_risk_pct === 'number' &&
    Number.isFinite(signal.net_rr) &&
    Number.isFinite(signal.charge_to_risk_pct)
  ) {
    return {
      qty: signal.qty ?? 1,
      netRr: signal.net_rr,
      chargeToRiskPct: signal.charge_to_risk_pct,
      estChargesInr: signal.charges_inr ?? 0,
      netMaxLossInr: 0,
    };
  }

  const capital = Number(riskProfile?.capital_inr ?? 30000);
  const leverage = Number(riskProfile?.max_leverage ?? 2);
  const riskPct = Number(riskProfile?.risk_per_trade_pct ?? 1);
  const maxPosPct = Number(riskProfile?.max_position_pct_of_buying_power ?? 55);

  const isLong = signal.side === 'LONG';
  const grossRiskPs = Math.max(
    0.05,
    isLong ? signal.entry - signal.stop : signal.stop - signal.entry
  );
  const grossRewardPs = Math.max(
    0,
    isLong ? signal.target - signal.entry : signal.entry - signal.target
  );

  const allowedRisk = capital * (riskPct / 100);
  const maxPosInr = capital * leverage * (maxPosPct / 100);
  const qtyByRisk = Math.floor(allowedRisk / grossRiskPs);
  const qtyByPower = Math.floor(maxPosInr / Math.max(signal.entry, 1));
  const qty = Math.max(1, Math.min(qtyByRisk || 1, qtyByPower || 1));

  const chStop = computeZerodhaMisCharges(signal.side, signal.entry, signal.stop, qty);
  const chTarget = computeZerodhaMisCharges(signal.side, signal.entry, signal.target, qty);
  const netMaxLossInr = roundNum(grossRiskPs * qty + chStop, 2);
  const netTargetProfitInr = roundNum(grossRewardPs * qty - chTarget, 2);
  const netRr = roundNum(netTargetProfitInr / Math.max(netMaxLossInr, 0.01), 2);
  const chargeToRiskPct = roundNum((chTarget / Math.max(netMaxLossInr, 0.01)) * 100, 1);

  return {
    qty,
    netRr,
    chargeToRiskPct,
    estChargesInr: chTarget,
    netMaxLossInr,
  };
}
