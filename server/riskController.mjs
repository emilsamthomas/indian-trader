/**
 * Exact Indian NSE Cash Intraday (MIS) Charge Calculator, Position Sizer,
 * and Multi-Layer Risk Circuit Breaker tailored for <₹50,000 accounts (Long & Short).
 */

export function nseTickSize(price) {
  if (price < 250) return 0.01;
  if (price <= 1000) return 0.05;
  if (price <= 5000) return 0.10;
  if (price <= 10000) return 0.50;
  if (price <= 20000) return 1.00;
  return 5.00;
}

export function roundNum(val, decimals = 2) {
  const f = 10 ** decimals;
  return Math.round((val + Number.EPSILON) * f) / f;
}

export function roundToNseTick(price, mode = 'nearest') {
  const tick = nseTickSize(price);
  const ratio = price / tick;
  let steps;
  if (mode === 'down') {
    steps = Math.floor(ratio + 1e-9);
  } else if (mode === 'up') {
    steps = Math.ceil(ratio - 1e-9);
  } else {
    steps = Math.round(ratio);
  }
  const decimals = tick < 1.0 ? 2 : 0;
  return roundNum(steps * tick, decimals);
}

export function computeZerodhaMisCharges(side, entryPrice, exitPrice, qty, costMultiplier = 1) {
  const multiplier = Number(costMultiplier);
  if (!Number.isFinite(multiplier) || multiplier < 0) {
    throw new RangeError('costMultiplier must be a non-negative finite number.');
  }
  if (qty <= 0 || entryPrice <= 0 || exitPrice <= 0) {
    return { brokerage: 0.0, stt: 0.0, exchange: 0.0, sebi: 0.0, stamp: 0.0, gst: 0.0, total: 0.0 };
  }

  const isLong = ['LONG', 'BUY'].includes(String(side || 'LONG').toUpperCase());
  const buyVal = (isLong ? entryPrice : exitPrice) * qty;
  const sellVal = (isLong ? exitPrice : entryPrice) * qty;
  const turnover = buyVal + sellVal;

  const brokBuy = Math.min(20.0, buyVal * 0.0003);
  const brokSell = Math.min(20.0, sellVal * 0.0003);
  const brokerage = brokBuy + brokSell;

  const stt = sellVal * 0.00025;
  const exchangeFee = turnover * 0.0000297;
  const sebiFee = turnover * 0.000001;
  const stampDuty = buyVal * 0.00003;
  const gst = 0.18 * (brokerage + exchangeFee + sebiFee);
  const total = brokerage + stt + exchangeFee + sebiFee + stampDuty + gst;

  return {
    brokerage: roundNum(brokerage * multiplier, 2),
    stt: roundNum(stt * multiplier, 2),
    exchange: roundNum(exchangeFee * multiplier, 2),
    sebi: roundNum(sebiFee * multiplier, 2),
    stamp: roundNum(stampDuty * multiplier, 2),
    gst: roundNum(gst * multiplier, 2),
    total: roundNum(total * multiplier, 2),
  };
}

export const DEFAULT_RISK_PROFILE = {
  capital_inr: 30000.0,
  max_leverage: 2.0,
  max_position_pct_of_buying_power: 55.0,
  risk_per_trade_pct: 1.0,
  daily_loss_limit_pct: 2.0,
  max_trades_per_day: 3,
  max_concurrent_positions: 2,
  min_net_rr: 1.65,
  max_charge_to_risk_pct: 17.5,
  min_gross_to_cost_ratio: 3.0,
  breakeven_trigger_r: 1.20,
  trail_trigger_r: 1.55,
  no_entry_before: '09:30',
  no_entry_after: '13:30',
  cas_flat_by: '15:00',
  non_cas_flat_by: '15:10',
};

export function mergeRiskProfile(overrides, { allowResearchCapital = false } = {}) {
  const prof = { ...DEFAULT_RISK_PROFILE };
  if (overrides && typeof overrides === 'object') {
    for (const [k, v] of Object.entries(overrides)) {
      if (v !== null && v !== undefined && k in prof) {
        if (typeof prof[k] === 'number') {
          const parsed = Number(v);
          if (Number.isFinite(parsed)) prof[k] = parsed;
        } else {
          prof[k] = String(v);
        }
      }
    }
  }

  const capAt = (key, min, max) => {
    prof[key] = Math.min(max, Math.max(min, Number(prof[key])));
  };
  capAt('capital_inr', 0, allowResearchCapital ? 50000000 : 50000);
  capAt('max_leverage', 1, 2);
  capAt('max_position_pct_of_buying_power', 0, 55);
  capAt('risk_per_trade_pct', 0, 1);
  capAt('daily_loss_limit_pct', 0, 2);
  capAt('max_trades_per_day', 0, 3);
  capAt('max_concurrent_positions', 0, 2);
  capAt('min_net_rr', 1.45, Number.MAX_SAFE_INTEGER);
  capAt('max_charge_to_risk_pct', 0, 20);
  capAt('min_gross_to_cost_ratio', 0, 50);
  prof.max_trades_per_day = Math.floor(prof.max_trades_per_day);
  prof.max_concurrent_positions = Math.floor(prof.max_concurrent_positions);

  const normalizeTime = (key, lowerBound, upperBound, defaultValue) => {
    const time = prof[key];
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      prof[key] = defaultValue;
      return;
    }
    prof[key] = time < lowerBound ? lowerBound : time > upperBound ? upperBound : time;
  };
  normalizeTime('no_entry_before', '09:30', '23:59', DEFAULT_RISK_PROFILE.no_entry_before);
  normalizeTime('no_entry_after', '00:00', '13:30', DEFAULT_RISK_PROFILE.no_entry_after);
  normalizeTime('cas_flat_by', '00:00', '15:00', DEFAULT_RISK_PROFILE.cas_flat_by);
  normalizeTime('non_cas_flat_by', '00:00', '15:10', DEFAULT_RISK_PROFILE.non_cas_flat_by);

  return prof;
}

export function sizeAndValidateSignal({
  symbol,
  side,
  entryPrice,
  rawStop,
  rawTarget,
  cas = true,
  riskProfile = null,
  dayState = null,
  nowHhmm = '10:15',
  circuitBand = null,
  allowResearchCapital = false,
}) {
  const prof = mergeRiskProfile(riskProfile, { allowResearchCapital });
  const dstate = dayState || {};
  const isLong = ['LONG', 'BUY'].includes(String(side).toUpperCase());
  const direction = isLong ? 'LONG' : 'SHORT';

  const reasonsBlocked = [];
  const warnings = [];

  const capital = Number(prof.capital_inr);
  const maxDailyLoss = roundNum(capital * (prof.daily_loss_limit_pct / 100.0), 2);
  const realizedPnl = Number(dstate.realized_pnl_inr || 0.0);
  const unrealizedPnl = Number(dstate.unrealized_pnl_inr || 0.0);
  const netDayPnl = realizedPnl + unrealizedPnl;

  if (dstate.kill_switch_triggered) {
    reasonsBlocked.push('Daily Kill-Switch is LOCKED for today.');
  }
  if (netDayPnl <= -maxDailyLoss) {
    reasonsBlocked.push(
      `Daily loss limit hit (${netDayPnl >= 0 ? '+' : ''}${netDayPnl.toFixed(2)} ₹ <= -${maxDailyLoss.toFixed(2)} ₹).`
    );
  }

  const tradesTaken = parseInt(dstate.trades_taken || 0, 10);
  const openPositions = dstate.open_positions || {};
  const openPosCount = Object.keys(openPositions).length;
  if (tradesTaken >= parseInt(prof.max_trades_per_day, 10)) {
    reasonsBlocked.push(
      `Max trades/day reached (${tradesTaken}/${prof.max_trades_per_day}) — preventing overtrading charge bleed.`
    );
  }
  if (openPosCount >= parseInt(prof.max_concurrent_positions, 10)) {
    reasonsBlocked.push(
      `Max concurrent positions open (${openPosCount}/${prof.max_concurrent_positions}).`
    );
  }
  if (symbol.toUpperCase() in openPositions) {
    reasonsBlocked.push(`Position already open in ${symbol.toUpperCase()}.`);
  }
  const excludedSymbols = new Set((dstate.trade_to_trade_excluded || []).map((value) => String(value).toUpperCase()));

  const flatBy = cas ? prof.cas_flat_by : prof.non_cas_flat_by;
  if (nowHhmm < prof.no_entry_before) {
    reasonsBlocked.push(`Before ${prof.no_entry_before} IST opening range settlement.`);
  }
  if (nowHhmm > prof.no_entry_after) {
    reasonsBlocked.push(`Past ${prof.no_entry_after} IST entry cutoff (flat-by ${flatBy}).`);
  }

  const entry = roundToNseTick(entryPrice, 'nearest');
  const tick = nseTickSize(entry);
  let stop;
  let target;
  let grossRiskPs;
  let grossRewardPs;
  if (isLong) {
    stop = roundToNseTick(rawStop, 'down');
    target = roundToNseTick(rawTarget, 'down');
    grossRiskPs = roundNum(entry - stop, 4);
    grossRewardPs = roundNum(target - entry, 4);
  } else {
    stop = roundToNseTick(rawStop, 'up');
    target = roundToNseTick(rawTarget, 'up');
    grossRiskPs = roundNum(stop - entry, 4);
    grossRewardPs = roundNum(entry - target, 4);
  }

  if (grossRiskPs <= tick * 2) {
    return {
      approved: false,
      reasons: [...reasonsBlocked, `Invalid or ultra-tight stop (${grossRiskPs.toFixed(2)}/sh <= 2 ticks).`],
    };
  }
  if (grossRewardPs <= 0) {
    return {
      approved: false,
      reasons: [...reasonsBlocked, 'Target does not offer positive reward.'],
    };
  }

  const consecLosses = parseInt(dstate.consecutive_losses || 0, 10);
  const throttleMult = consecLosses >= 2 ? 0.5 : 1.0;
  if (consecLosses >= 2) {
    warnings.push(`Consecutive-loss shield active (${consecLosses} losses): position risk halved to 50%.`);
  }

  const baseTradeRisk = capital * (prof.risk_per_trade_pct / 100.0) * throttleMult;
  const remainingDailyBudget = Math.max(0.0, maxDailyLoss + netDayPnl);
  const allowedRiskInr = roundNum(Math.min(baseTradeRisk, remainingDailyBudget), 2);

  const buyingPower = capital * Number(prof.max_leverage);
  const usedNotional = Object.values(openPositions).reduce(
    (acc, p) => acc + Number(p.notional_inr || 0.0),
    0.0
  );
  const availBuyingPower = Math.max(0.0, buyingPower - usedNotional);
  const maxPosInr = Math.min(
    availBuyingPower,
    buyingPower * (prof.max_position_pct_of_buying_power / 100.0)
  );

  const maxQtyByPower = Math.floor(maxPosInr / entry);
  const slippagePs = tick * 2.0;
  const estQtyByRisk = Math.floor(allowedRiskInr / (grossRiskPs + slippagePs));
  let qty = Math.min(maxQtyByPower, estQtyByRisk);

  while (qty > 0) {
    const chStop = computeZerodhaMisCharges(direction, entry, stop, qty);
    const netMaxLoss = roundNum(grossRiskPs * qty + chStop.total, 2);
    if (netMaxLoss <= allowedRiskInr + 1.0) break;
    qty -= 1;
  }

  if (qty <= 0) {
    reasonsBlocked.push(
      `Capital/risk budget (₹${allowedRiskInr.toFixed(0)} max risk, ₹${maxPosInr.toFixed(0)} max notional) cannot afford 1 share at ₹${entry.toFixed(2)}.`
    );
    return { approved: false, reasons: reasonsBlocked };
  }

  const allowed = (capital * Number(prof.risk_per_trade_pct)) / 100.0;
  let actual_risk_inr = roundNum(qty * grossRiskPs, 2);
  while (qty > 0 && actual_risk_inr > allowed * 1.10) {
    qty -= 1;
    actual_risk_inr = roundNum(qty * grossRiskPs, 2);
  }
  if (qty <= 0) {
    return {
      approved: false,
      reason: 'rounded size breaches risk cap',
      reasons: [...reasonsBlocked, 'rounded size breaches risk cap'],
    };
  }
  const risk_drift_pct = allowed > 0
    ? roundNum(((actual_risk_inr - allowed) / allowed) * 100.0, 2)
    : 0.0;

  const chStop = computeZerodhaMisCharges(direction, entry, stop, qty);
  const chTarget = computeZerodhaMisCharges(direction, entry, target, qty);

  const grossLossInr = roundNum(grossRiskPs * qty, 2);
  const grossProfitInr = roundNum(grossRewardPs * qty, 2);
  const netMaxLossInr = roundNum(grossLossInr + chStop.total, 2);
  const netTargetProfitInr = roundNum(grossProfitInr - chTarget.total, 2);

  const netRr = roundNum(netTargetProfitInr / Math.max(netMaxLossInr, 0.01), 2);
  const chargeToRiskPct = roundNum((chTarget.total / Math.max(netMaxLossInr, 0.01)) * 100.0, 1);
  const grossToCostRatio = roundNum(grossProfitInr / Math.max(chTarget.total, 0.01), 2);

  if (netRr < Number(prof.min_net_rr)) {
    reasonsBlocked.push(
      `Net R:R after Zerodha charges is ${netRr.toFixed(2)}R (below ${prof.min_net_rr.toFixed(2)}R minimum).`
    );
  }
  if (chargeToRiskPct > Number(prof.max_charge_to_risk_pct)) {
    reasonsBlocked.push(
      `Charge drag too high (${chargeToRiskPct.toFixed(1)}% of risk > ${prof.max_charge_to_risk_pct}%): move too small for <₹50k fee efficiency.`
    );
  }
  if (
    Number(prof.min_gross_to_cost_ratio) > 0 &&
    grossToCostRatio < Number(prof.min_gross_to_cost_ratio)
  ) {
    reasonsBlocked.push(
      `Expected gross move (₹${grossProfitInr.toFixed(0)}) is ${grossToCostRatio.toFixed(2)}x Zerodha charges (₹${chTarget.total.toFixed(2)}; min ${Number(prof.min_gross_to_cost_ratio).toFixed(1)}x required).`
    );
  }
  if (
    circuitBand &&
    ((Number.isFinite(Number(circuitBand.lower)) && entry <= Number(circuitBand.lower)) ||
      (Number.isFinite(Number(circuitBand.upper)) && entry >= Number(circuitBand.upper)))
  ) {
    reasonsBlocked.push('Entry is at or beyond the applicable NSE circuit band.');
  }
  if (excludedSymbols.has(symbol.toUpperCase())) {
    reasonsBlocked.push(`Trade-to-trade exclusion active for ${symbol.toUpperCase()}.`);
  }

  const chargePerShare = chTarget.total / qty + tick + grossRiskPs * 0.35;
  const beStop = roundToNseTick(
    isLong ? entry + chargePerShare : entry - chargePerShare,
    isLong ? 'up' : 'down'
  );

  const oneRPrice = roundToNseTick(
    isLong
      ? entry + grossRiskPs * prof.breakeven_trigger_r
      : entry - grossRiskPs * prof.breakeven_trigger_r
  );
  const trailRPrice = roundToNseTick(
    isLong
      ? entry + grossRiskPs * prof.trail_trigger_r
      : entry - grossRiskPs * prof.trail_trigger_r
  );

  const slLimitBuffer = Math.max(tick * 3, entry * 0.004);
  const slOrderLimitPrice = roundToNseTick(
    isLong ? stop - slLimitBuffer : stop + slLimitBuffer,
    isLong ? 'down' : 'up'
  );

  const notionalInr = roundNum(entry * qty, 2);
  const marginUsedInr = roundNum(notionalInr / Math.max(1.0, Number(prof.max_leverage)), 2);

  return {
    approved: reasonsBlocked.length === 0,
    symbol: symbol.toUpperCase(),
    side: direction,
    entry_transaction: isLong ? 'BUY' : 'SELL',
    exit_transaction: isLong ? 'SELL' : 'BUY',
    qty,
    entry,
    stop,
    sl_order_limit_price: slOrderLimitPrice,
    breakeven_plus_stop: beStop,
    one_r_trigger: oneRPrice,
    trail_r_trigger: trailRPrice,
    target,
    tick,
    cas,
    flat_by: flatBy,
    notional_inr: notionalInr,
    margin_used_inr: marginUsedInr,
    gross_risk_ps: roundNum(grossRiskPs, 2),
    gross_reward_ps: roundNum(grossRewardPs, 2),
    actual_risk_inr,
    risk_drift_pct,
    charges_inr: chTarget.total,
    charges_detail: chTarget,
    net_max_loss_inr: netMaxLossInr,
    net_target_profit_inr: netTargetProfitInr,
    net_rr: netRr,
    charge_to_risk_pct: chargeToRiskPct,
    gross_to_cost_ratio: grossToCostRatio,
    reasons: reasonsBlocked,
    warnings,
  };
}
