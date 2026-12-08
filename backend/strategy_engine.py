"""Adaptive Multi-Strategy Intraday Engine & Walk-Forward Backtester (Long & Short).

Combines 4 orthogonal institutional NSE intraday playbooks routed by live Market Regime:
1. `ORB_REGIME`         — 15m Opening Range Breakout (LONG) & Breakdown (SHORT)
2. `VWAP_SMC_PULLBACK`  — Trend BOS + Pullback into Session VWAP / FVG / Order Block (LONG & SHORT)
3. `VWAP_BAND_REVERSION`— ±1.8σ Overextension + RSI Exhaustion Reversal back to VWAP (LONG & SHORT)
4. `SQUEEZE_CLIMAX`     — 6-bar Volatility Compression + >1.8x Institutional RVOL Expansion (LONG & SHORT)

Includes a realistic bar-by-bar Intraday Backtester enforcing:
- Exact `<₹50,000` rupee position sizing (`risk_controller.py`)
- 1-tick adverse slippage + full Zerodha MIS statutory charges (STT, Stamp, Exchange, SEBI, GST)
- Auto-Breakeven+Charges stop move at +1.0R and dynamic trailing stop at +1.5R
- Mandatory 15:00 IST (CAS) / 15:10 IST (Non-CAS) flat-by exit (zero ₹59 auto-squareoff penalties)
- Hard 2% daily loss kill-switch and max 3 trades/day cap
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

from .config_store import load_nifty_metadata
from .quant_validator import (
    compute_atr_and_choppiness,
    compute_rsi,
    detect_smc_structures,
)
from .risk_controller import (
    compute_zerodha_mis_charges,
    merge_risk_profile,
    nse_tick_size,
    round_to_nse_tick,
    size_and_validate_signal,
)

ALL_STRATEGIES = [
    "ORB_REGIME",
    "VWAP_SMC_PULLBACK",
    "VWAP_BAND_REVERSION",
    "SQUEEZE_CLIMAX",
]


def _session_vwap_with_bands(today_bars: List[Dict[str, Any]]) -> Tuple[float, float]:
    """Return `(vwap, std_dev)` across today's session bars up to current bar."""
    cum_pv = 0.0
    cum_v = 0.0
    cum_pv2 = 0.0
    for c in today_bars:
        tp = (c["high"] + c["low"] + c["close"]) / 3.0
        vol = max(float(c.get("volume") or 0), 1.0)
        cum_pv += tp * vol
        cum_v += vol
        cum_pv2 += (tp * tp) * vol
    if cum_v <= 0:
        return today_bars[-1]["close"], 0.0
    vwap = cum_pv / cum_v
    var = max(0.0, (cum_pv2 / cum_v) - (vwap * vwap))
    return vwap, math.sqrt(var)


def _bar_rvol(candles: List[Dict[str, Any]], lookback: int = 20) -> float:
    """Compute Relative Volume excluding the 09:15 opening-bell auction spike outlier."""
    if len(candles) < 4:
        return 1.0
    non_open_vols = [
        float(c.get("volume") or 0)
        for c in candles[:-1]
        if c["ist"][11:16] != "09:15" and float(c.get("volume") or 0) > 0
    ]
    base = non_open_vols[-lookback:]
    cur_v = float(candles[-1].get("volume") or 0)
    avg_base = (sum(base) / len(base)) if base else max(cur_v, 1.0)
    return round(cur_v / max(avg_base, 1.0), 2)


def classify_market_regime(symbol_series_map: Dict[str, List[Dict[str, Any]]]) -> Dict[str, Any]:
    """Classify overall NSE market breadth & volatility regime across liquid universe."""
    total = 0
    above_vwap = 0
    above_orh = 0
    below_orl = 0
    chops: List[float] = []

    for sym, candles in symbol_series_map.items():
        if len(candles) < 8:
            continue
        day = candles[-1]["ist"][:10]
        t_bars = [c for c in candles if c["ist"][:10] == day]
        if len(t_bars) < 3:
            continue
        total += 1
        vwap, _ = _session_vwap_with_bands(t_bars)
        last_c = t_bars[-1]["close"]
        if last_c >= vwap:
            above_vwap += 1
        or_bars = [c for c in t_bars if "09:15" <= c["ist"][11:16] < "09:30"] or t_bars[:3]
        orh = max(c["high"] for c in or_bars)
        orl = min(c["low"] for c in or_bars)
        if last_c > orh:
            above_orh += 1
        elif last_c < orl:
            below_orl += 1
        _, chop = compute_atr_and_choppiness(candles[-20:], 14)
        if chop is not None:
            chops.append(chop)

    if total == 0:
        return {
            "regime": "RANGE_ROTATION",
            "breadth_above_vwap_pct": 50.0,
            "avg_choppiness": 50.0,
            "favored_sides": ["LONG", "SHORT"],
            "active_strategies": ALL_STRATEGIES,
            "summary": "Neutral market baseline — selective multi-strategy routing.",
        }

    breadth_pct = round((above_vwap / total) * 100.0, 1)
    avg_chop = round(sum(chops) / len(chops), 1) if chops else 48.0

    if avg_chop > 61.5:
        return {
            "regime": "EXTREME_CHOP_DEFENSIVE",
            "breadth_above_vwap_pct": breadth_pct,
            "avg_choppiness": avg_chop,
            "favored_sides": ["LONG", "SHORT"],
            "active_strategies": ["VWAP_BAND_REVERSION", "SQUEEZE_CLIMAX"],
            "summary": f"High Market Choppiness ({avg_chop}) — breakout chasing disabled; high-conviction mean-reversion & climax squeezes only.",
        }
    if breadth_pct >= 58.0 and above_orh >= below_orl:
        return {
            "regime": "BULL_TREND",
            "breadth_above_vwap_pct": breadth_pct,
            "avg_choppiness": avg_chop,
            "favored_sides": ["LONG", "SHORT"],
            "active_strategies": ["ORB_REGIME", "VWAP_SMC_PULLBACK", "SQUEEZE_CLIMAX"],
            "summary": f"Bullish Institutional Breadth ({breadth_pct}% > VWAP, CHOP {avg_chop}) — favoring Long Breakouts & VWAP/SMC Pullbacks.",
        }
    if breadth_pct <= 42.0 and below_orl >= above_orh:
        return {
            "regime": "BEAR_TREND",
            "breadth_above_vwap_pct": breadth_pct,
            "avg_choppiness": avg_chop,
            "favored_sides": ["SHORT", "LONG"],
            "active_strategies": ["ORB_REGIME", "VWAP_SMC_PULLBACK", "SQUEEZE_CLIMAX"],
            "summary": f"Bearish Institutional Pressure ({100 - breadth_pct:.1f}% < VWAP, CHOP {avg_chop}) — favoring Intraday Short Breakdowns & VWAP Rejections.",
        }
    return {
        "regime": "RANGE_ROTATION",
        "breadth_above_vwap_pct": breadth_pct,
        "avg_choppiness": avg_chop,
        "favored_sides": ["LONG", "SHORT"],
        "active_strategies": ["VWAP_SMC_PULLBACK", "VWAP_BAND_REVERSION", "SQUEEZE_CLIMAX", "ORB_REGIME"],
        "summary": f"Balanced Rotational Tape ({breadth_pct}% > VWAP, CHOP {avg_chop}) — trading both Long & Short relative-strength leaders and VWAP fades.",
    }


def detect_signals_for_symbol(
    symbol: str,
    candles: List[Dict[str, Any]],
    regime_info: Optional[Dict[str, Any]] = None,
    enabled_strategies: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    """Evaluate all 4 strategies (both LONG & SHORT) on `candles` up to `candles[-1]`.
    Returns candidate signals sorted by conviction score (`0-100`).
    """
    if len(candles) < 15:
        return []

    latest_bar = candles[-1]
    prev_bar = candles[-2]
    day_str = latest_bar["ist"][:10]
    hhmm = latest_bar["ist"][11:16]

    if hhmm < "09:30" or hhmm > "13:30":
        return []

    today_bars = [c for c in candles if c["ist"][:10] == day_str]
    if len(today_bars) < 4:
        return []

    allowed = set(enabled_strategies or ALL_STRATEGIES)
    if regime_info and regime_info.get("active_strategies"):
        allowed = allowed & set(regime_info["active_strategies"])
    regime = (regime_info or {}).get("regime", "RANGE_ROTATION")

    # Core indicators
    or_bars = [c for c in today_bars if "09:15" <= c["ist"][11:16] < "09:30"] or today_bars[:3]
    or_high = max(c["high"] for c in or_bars)
    or_low = min(c["low"] for c in or_bars)
    or_mid = (or_high + or_low) / 2.0

    vwap, vwap_std = _session_vwap_with_bands(today_bars)
    closes = [c["close"] for c in candles[-35:]]
    rsi = compute_rsi(closes, 14) or 50.0
    atr, chop = compute_atr_and_choppiness(candles[-25:], 14)
    price = latest_bar["close"]
    atr = atr if (atr and atr > 0) else max(price * 0.004, nse_tick_size(price) * 5)
    chop = chop if chop is not None else 48.0
    rvol = _bar_rvol(candles, 18)
    smc = detect_smc_structures(candles[-40:])

    signals: List[Dict[str, Any]] = []

    # ------------------------------------------------------------------
    # STRATEGY 1: ORB_REGIME (Fresh 15m Opening Range Breakout Long & Short)
    # ------------------------------------------------------------------
    if "ORB_REGIME" in allowed and chop <= 52.0 and "09:30" <= hhmm <= "11:45":
        or_span = max(or_high - or_low, atr * 0.8)
        # Fresh breakout bar: prior close was inside/below ORH, current bar closed decisively above ORH
        pct_over_orh = ((price - or_high) / or_high) * 100.0
        fresh_long_cross = prev_bar["close"] <= or_high * 1.0005 and latest_bar["close"] > latest_bar["open"]
        if fresh_long_cross and 0.04 <= pct_over_orh <= 0.90 and price > vwap and 1.15 <= rvol <= 3.2 and 54 <= rsi <= 74:
            stop_dist = max(price - or_mid, atr * 1.4, price * 0.0072)
            if stop_dist <= price * 0.016:
                rr_target = 2.0
                score = 75 + min(14, int((rvol - 1.0) * 10)) + (7 if regime == "BULL_TREND" else 0)
                if regime != "BEAR_TREND" or score >= 84:
                    signals.append(
                        {
                            "symbol": symbol,
                            "strategy": "ORB_REGIME",
                            "side": "LONG",
                            "entry": price,
                            "stop": price - stop_dist,
                            "target": price + stop_dist * rr_target,
                            "score": min(97, score),
                            "time_ist": latest_bar["ist"],
                            "hhmm": hhmm,
                            "rationale": f"Fresh 15m ORB Long cross above ₹{or_high:.2f} (+{pct_over_orh:.2f}%), RVOL {rvol:.2f}x, > VWAP ₹{vwap:.2f}.",
                        }
                    )

        # Fresh SHORT ORB breakdown: prior close was inside/above ORL, current bar closed decisively below ORL
        pct_under_orl = ((or_low - price) / or_low) * 100.0
        fresh_short_cross = prev_bar["close"] >= or_low * 0.9995 and latest_bar["close"] < latest_bar["open"]
        if fresh_short_cross and 0.04 <= pct_under_orl <= 0.90 and price < vwap and 1.15 <= rvol <= 3.2 and 26 <= rsi <= 46 and or_span >= price * 0.004:
            stop_dist = max(or_mid - price, atr * 1.4, price * 0.0072)
            if stop_dist <= price * 0.016:
                rr_target = 2.0
                score = 75 + min(14, int((rvol - 1.0) * 10)) + (7 if regime == "BEAR_TREND" else 0)
                if regime != "BULL_TREND" or score >= 84:
                    signals.append(
                        {
                            "symbol": symbol,
                            "strategy": "ORB_REGIME",
                            "side": "SHORT",
                            "entry": price,
                            "stop": price + stop_dist,
                            "target": price - stop_dist * rr_target,
                            "score": min(97, score),
                            "time_ist": latest_bar["ist"],
                            "hhmm": hhmm,
                            "rationale": f"Fresh 15m ORB Short breakdown below ₹{or_low:.2f} (-{pct_under_orl:.2f}%), RVOL {rvol:.2f}x, < VWAP ₹{vwap:.2f}.",
                        }
                    )

    # ------------------------------------------------------------------
    # STRATEGY 2: VWAP_SMC_PULLBACK (Trending Sloping-VWAP Retest Long & Short)
    # ------------------------------------------------------------------
    if "VWAP_SMC_PULLBACK" in allowed and chop <= 48.0 and len(today_bars) >= 8 and hhmm <= "12:45":
        early_vwap, _ = _session_vwap_with_bands(today_bars[:max(3, len(today_bars) - 5)])
        vwap_slope_pct = ((vwap - early_vwap) / early_vwap) * 100.0 if early_vwap else 0.0
        day_high = max(c["high"] for c in today_bars[:-1])
        day_low = min(c["low"] for c in today_bars[:-1])

        # LONG Pullback: Upward-sloping VWAP + prior breakout > ORH + dip to VWAP & strong green reclaim
        pulled_to_vwap_long = min(prev_bar["low"], latest_bar["low"]) <= vwap * 1.0025 and prev_bar["close"] <= prev_bar["open"]
        reclaimed_long = (
            price > vwap * 1.0005
            and latest_bar["close"] > latest_bar["open"]
            and price > prev_bar["high"]
            and rvol >= 1.10
        )
        if vwap_slope_pct >= 0.07 and day_high > or_high * 1.003 and pulled_to_vwap_long and reclaimed_long and 48 <= rsi <= 67:
            swing_lo = min(c["low"] for c in today_bars[-4:])
            stop_dist = max(price - swing_lo + nse_tick_size(price) * 2, atr * 1.35, price * 0.0070)
            if stop_dist <= price * 0.016:
                score = 76 + (6 if regime == "BULL_TREND" else 0)
                signals.append(
                    {
                        "symbol": symbol,
                        "strategy": "VWAP_SMC_PULLBACK",
                        "side": "LONG",
                        "entry": price,
                        "stop": price - stop_dist,
                        "target": price + stop_dist * 2.0,
                        "score": min(96, score),
                        "time_ist": latest_bar["ist"],
                        "hhmm": hhmm,
                        "rationale": f"Trending VWAP+{vwap_slope_pct:.2f}% Pullback reclaim at ₹{vwap:.2f} (RVOL {rvol:.2f}x).",
                    }
                )

        # SHORT Pullback: Downward-sloping VWAP + prior breakdown < ORL + bounce rejection
        pulled_to_vwap_short = max(prev_bar["high"], latest_bar["high"]) >= vwap * 0.9975 and prev_bar["close"] >= prev_bar["open"]
        rejected_short = (
            price < vwap * 0.9995
            and latest_bar["close"] < latest_bar["open"]
            and price < prev_bar["low"]
            and rvol >= 1.10
        )
        if vwap_slope_pct <= -0.07 and day_low < or_low * 0.997 and pulled_to_vwap_short and rejected_short and 33 <= rsi <= 52:
            swing_hi = max(c["high"] for c in today_bars[-4:])
            stop_dist = max(swing_hi - price + nse_tick_size(price) * 2, atr * 1.35, price * 0.0070)
            if stop_dist <= price * 0.016:
                score = 76 + (6 if regime == "BEAR_TREND" else 0)
                signals.append(
                    {
                        "symbol": symbol,
                        "strategy": "VWAP_SMC_PULLBACK",
                        "side": "SHORT",
                        "entry": price,
                        "stop": price + stop_dist,
                        "target": price - stop_dist * 2.0,
                        "score": min(96, score),
                        "time_ist": latest_bar["ist"],
                        "hhmm": hhmm,
                        "rationale": f"Downtrending VWAP{vwap_slope_pct:.2f}% Rejection at ₹{vwap:.2f} (RVOL {rvol:.2f}x).",
                    }
                )

    # ------------------------------------------------------------------
    # STRATEGY 3: VWAP_BAND_REVERSION (±2.0σ Exhaustion Fade Long & Short)
    # ------------------------------------------------------------------
    if "VWAP_BAND_REVERSION" in allowed and vwap_std >= price * 0.0035 and len(today_bars) >= 10 and hhmm <= "13:15":
        lower_band = vwap - 2.0 * vwap_std
        upper_band = vwap + 2.0 * vwap_std

        # Oversold Long Reversal back inside -2σ band toward VWAP
        if prev_bar["low"] <= lower_band and price > lower_band and latest_bar["close"] > latest_bar["open"] and price > prev_bar["high"] and rsi <= 34:
            stop_dist = max(price - min(latest_bar["low"], prev_bar["low"]) + atr * 0.5, price * 0.0068)
            reward_to_vwap = vwap - price
            if reward_to_vwap >= stop_dist * 1.75:
                signals.append(
                    {
                        "symbol": symbol,
                        "strategy": "VWAP_BAND_REVERSION",
                        "side": "LONG",
                        "entry": price,
                        "stop": price - stop_dist,
                        "target": vwap,
                        "score": 73 + (6 if regime in ("RANGE_ROTATION", "EXTREME_CHOP_DEFENSIVE") else 0),
                        "time_ist": latest_bar["ist"],
                        "hhmm": hhmm,
                        "rationale": f"Oversold -2.0σ VWAP Band exhaustion bounce (RSI {rsi:.1f}) reverting to VWAP ₹{vwap:.2f}.",
                    }
                )

        # Overbought Short Fade back inside +2σ band toward VWAP
        if prev_bar["high"] >= upper_band and price < upper_band and latest_bar["close"] < latest_bar["open"] and price < prev_bar["low"] and rsi >= 66:
            stop_dist = max(max(latest_bar["high"], prev_bar["high"]) - price + atr * 0.5, price * 0.0068)
            reward_to_vwap = price - vwap
            if reward_to_vwap >= stop_dist * 1.75:
                signals.append(
                    {
                        "symbol": symbol,
                        "strategy": "VWAP_BAND_REVERSION",
                        "side": "SHORT",
                        "entry": price,
                        "stop": price + stop_dist,
                        "target": vwap,
                        "score": 73 + (6 if regime in ("RANGE_ROTATION", "EXTREME_CHOP_DEFENSIVE") else 0),
                        "time_ist": latest_bar["ist"],
                        "hhmm": hhmm,
                        "rationale": f"Overbought +2.0σ VWAP Band exhaustion fade (RSI {rsi:.1f}) reverting to VWAP ₹{vwap:.2f}.",
                    }
                )

    # ------------------------------------------------------------------
    # STRATEGY 4: SQUEEZE_CLIMAX (Tight Morning Coil + Non-Exhaustion Expansion)
    # ------------------------------------------------------------------
    if "SQUEEZE_CLIMAX" in allowed and len(today_bars) >= 8 and 1.35 <= rvol <= 2.6 and chop <= 46.0 and "09:50" <= hhmm <= "11:45":
        box = today_bars[-7:-1]
        box_hi = max(c["high"] for c in box)
        box_lo = min(c["low"] for c in box)
        box_span_pct = ((box_hi - box_lo) / price) * 100.0
        bar_span_pct = ((latest_bar["high"] - latest_bar["low"]) / price) * 100.0
        # Require tight pre-breakout coil (<=0.55%) AND non-blowoff trigger candle (<=0.65%)
        if 0.20 <= box_span_pct <= 0.55 and bar_span_pct <= 0.65:
            if prev_bar["close"] <= box_hi and price > box_hi and price > or_high and price > vwap and latest_bar["close"] > latest_bar["open"]:
                stop_dist = max(price - box_lo, atr * 1.35, price * 0.0070)
                signals.append(
                    {
                        "symbol": symbol,
                        "strategy": "SQUEEZE_CLIMAX",
                        "side": "LONG",
                        "entry": price,
                        "stop": price - stop_dist,
                        "target": price + stop_dist * 2.0,
                        "score": min(94, 74 + int((rvol - 1.3) * 8)),
                        "time_ist": latest_bar["ist"],
                        "hhmm": hhmm,
                        "rationale": f"Tight 6-bar Coil ({box_span_pct:.2f}%) Long expansion > ORH (RVOL {rvol:.2f}x).",
                    }
                )
            elif prev_bar["close"] >= box_lo and price < box_lo and price < or_low and price < vwap and latest_bar["close"] < latest_bar["open"]:
                stop_dist = max(box_hi - price, atr * 1.35, price * 0.0070)
                signals.append(
                    {
                        "symbol": symbol,
                        "strategy": "SQUEEZE_CLIMAX",
                        "side": "SHORT",
                        "entry": price,
                        "stop": price + stop_dist,
                        "target": price - stop_dist * 2.0,
                        "score": min(94, 74 + int((rvol - 1.3) * 8)),
                        "time_ist": latest_bar["ist"],
                        "hhmm": hhmm,
                        "rationale": f"Tight 6-bar Coil ({box_span_pct:.2f}%) Short expansion < ORL (RVOL {rvol:.2f}x).",
                    }
                )

    signals.sort(key=lambda s: s["score"], reverse=True)
    return signals


# ---------------------------------------------------------------------------
# Walk-Forward Intraday Backtester (Charge-Adjusted + Trailing Stop + Kill-Switch)
# ---------------------------------------------------------------------------

def run_walkforward_backtest(
    symbol_candles: Dict[str, List[Dict[str, Any]]],
    risk_profile: Optional[Dict[str, Any]] = None,
    enabled_strategies: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Simulate the exact automated engine bar-by-bar across historical intraday sessions.
    Includes 1-tick entry/exit slippage, full Zerodha MIS charges, +1R Breakeven lock,
    +1.5R trailing stop, 15:00 IST CAS flat-by square-off, and 2% daily loss kill-switch.
    """
    prof = merge_risk_profile(risk_profile)
    meta_map = load_nifty_metadata()
    equity = float(prof["capital_inr"])
    start_equity = equity
    peak_equity = equity
    max_dd_inr = 0.0

    # Group bars by IST trading date across all supplied symbols
    days_set = sorted(
        {
            c["ist"][:10]
            for candles in symbol_candles.values()
            for c in candles
            if "09:15" <= c["ist"][11:16] <= "15:25"
        }
    )

    closed_trades: List[Dict[str, Any]] = []
    equity_curve: List[Dict[str, Any]] = []
    strat_stats: Dict[str, Dict[str, Any]] = {
        st: {"trades": 0, "wins": 0, "gross_pnl": 0.0, "charges": 0.0, "net_pnl": 0.0}
        for st in ALL_STRATEGIES
    }

    for day in days_set:
        # Collect all timestamps on this day across symbols
        day_bars_by_sym: Dict[str, List[Dict[str, Any]]] = {}
        history_prefix_by_sym: Dict[str, List[Dict[str, Any]]] = {}
        all_hhmms = set()

        for sym, all_c in symbol_candles.items():
            d_c = [c for c in all_c if c["ist"][:10] == day]
            if len(d_c) >= 6:
                day_bars_by_sym[sym] = d_c
                history_prefix_by_sym[sym] = [c for c in all_c if c["ist"][:10] < day][-40:]
                for c in d_c:
                    all_hhmms.add(c["ist"][11:16])

        if not day_bars_by_sym:
            continue

        day_state: Dict[str, Any] = {
            "realized_pnl_inr": 0.0,
            "unrealized_pnl_inr": 0.0,
            "trades_taken": 0,
            "consecutive_losses": 0,
            "kill_switch_triggered": False,
            "open_positions": {},
        }

        for hhmm in sorted(all_hhmms):
            # Build point-in-time slice up to `hhmm`
            pit_map: Dict[str, List[Dict[str, Any]]] = {}
            for sym, d_c in day_bars_by_sym.items():
                upto = [c for c in d_c if c["ist"][11:16] <= hhmm]
                if upto:
                    pit_map[sym] = history_prefix_by_sym[sym] + upto

            # 1. Manage existing open positions first (Stop, Breakeven +1R, Trail +1.5R, Target, 15:00 Flat-By)
            for sym in list(day_state["open_positions"].keys()):
                pos = day_state["open_positions"][sym]
                if sym not in pit_map:
                    continue
                bar = pit_map[sym][-1]
                if bar["ist"][11:16] != hhmm:
                    continue

                is_long = pos["side"] == "LONG"
                tick = pos["tick"]
                exit_price: Optional[float] = None
                exit_reason = ""

                # Check intrabar Stop vs Target conservatively (Stop checked first if both hit same bar)
                if is_long:
                    if bar["low"] <= pos["current_stop"]:
                        exit_price = round_to_nse_tick(pos["current_stop"] - tick, "down")
                        exit_reason = "TRAILED_STOP" if pos["be_locked"] else "STOP_LOSS"
                    elif bar["high"] >= pos["target"]:
                        exit_price = pos["target"]
                        exit_reason = "TARGET_HIT"
                    elif hhmm >= pos["flat_by"]:
                        exit_price = round_to_nse_tick(bar["close"] - tick, "down")
                        exit_reason = f"EOD_FLAT_{pos['flat_by']}"
                    else:
                        # Dynamic Breakeven & Trailing Stop upgrades!
                        if not pos["be_locked"] and bar["high"] >= pos["one_r_trigger"]:
                            pos["current_stop"] = max(pos["current_stop"], pos["breakeven_plus_stop"])
                            pos["be_locked"] = True
                        if bar["high"] >= pos["trail_r_trigger"]:
                            trail_lvl = round_to_nse_tick(bar["high"] - pos["gross_risk_ps"] * 0.85, "down")
                            pos["current_stop"] = max(pos["current_stop"], trail_lvl)
                else:
                    if bar["high"] >= pos["current_stop"]:
                        exit_price = round_to_nse_tick(pos["current_stop"] + tick, "up")
                        exit_reason = "TRAILED_STOP" if pos["be_locked"] else "STOP_LOSS"
                    elif bar["low"] <= pos["target"]:
                        exit_price = pos["target"]
                        exit_reason = "TARGET_HIT"
                    elif hhmm >= pos["flat_by"]:
                        exit_price = round_to_nse_tick(bar["close"] + tick, "up")
                        exit_reason = f"EOD_FLAT_{pos['flat_by']}"
                    else:
                        if not pos["be_locked"] and bar["low"] <= pos["one_r_trigger"]:
                            pos["current_stop"] = min(pos["current_stop"], pos["breakeven_plus_stop"])
                            pos["be_locked"] = True
                        if bar["low"] <= pos["trail_r_trigger"]:
                            trail_lvl = round_to_nse_tick(bar["low"] + pos["gross_risk_ps"] * 0.85, "up")
                            pos["current_stop"] = min(pos["current_stop"], trail_lvl)

                if exit_price is not None:
                    qty = pos["qty"]
                    gross_pnl = ((exit_price - pos["entry"]) if is_long else (pos["entry"] - exit_price)) * qty
                    ch = compute_zerodha_mis_charges(pos["side"], pos["entry"], exit_price, qty)
                    net_pnl = round(gross_pnl - ch["total"], 2)
                    net_r = round(net_pnl / max(pos["net_max_loss_inr"], 1.0), 2)

                    equity = round(equity + net_pnl, 2)
                    peak_equity = max(peak_equity, equity)
                    max_dd_inr = max(max_dd_inr, round(peak_equity - equity, 2))

                    day_state["realized_pnl_inr"] = round(day_state["realized_pnl_inr"] + net_pnl, 2)
                    if net_pnl < 0:
                        day_state["consecutive_losses"] += 1
                    else:
                        day_state["consecutive_losses"] = 0

                    max_day_loss = equity * (prof["daily_loss_limit_pct"] / 100.0)
                    if day_state["realized_pnl_inr"] <= -max_day_loss:
                        day_state["kill_switch_triggered"] = True

                    st = pos["strategy"]
                    if st in strat_stats:
                        strat_stats[st]["trades"] += 1
                        if net_pnl > 0:
                            strat_stats[st]["wins"] += 1
                        strat_stats[st]["gross_pnl"] = round(strat_stats[st]["gross_pnl"] + gross_pnl, 2)
                        strat_stats[st]["charges"] = round(strat_stats[st]["charges"] + ch["total"], 2)
                        strat_stats[st]["net_pnl"] = round(strat_stats[st]["net_pnl"] + net_pnl, 2)

                    closed_trades.append(
                        {
                            "date": day,
                            "symbol": sym,
                            "strategy": st,
                            "side": pos["side"],
                            "qty": qty,
                            "entry_time": pos["entry_time"],
                            "exit_time": hhmm,
                            "entry": pos["entry"],
                            "exit": exit_price,
                            "gross_pnl_inr": round(gross_pnl, 2),
                            "charges_inr": ch["total"],
                            "net_pnl_inr": net_pnl,
                            "net_r": net_r,
                            "reason": exit_reason,
                        }
                    )
                    del day_state["open_positions"][sym]

            # 2. Check Daily Kill-Switch or Scan for New Entries
            if day_state["kill_switch_triggered"] or hhmm < prof["no_entry_before"] or hhmm > prof["no_entry_after"]:
                continue
            if day_state["trades_taken"] >= int(prof["max_trades_per_day"]):
                continue
            if len(day_state["open_positions"]) >= int(prof["max_concurrent_positions"]):
                continue

            regime_info = classify_market_regime(pit_map)
            candidates: List[Dict[str, Any]] = []
            for sym, p_candles in pit_map.items():
                if sym in day_state["open_positions"] or p_candles[-1]["ist"][11:16] != hhmm:
                    continue
                sigs = detect_signals_for_symbol(sym, p_candles, regime_info, enabled_strategies)
                if sigs:
                    candidates.append(sigs[0])

            candidates.sort(key=lambda x: x["score"], reverse=True)
            for sig in candidates:
                if len(day_state["open_positions"]) >= int(prof["max_concurrent_positions"]):
                    break
                if day_state["trades_taken"] >= int(prof["max_trades_per_day"]):
                    break
                if sig["score"] < 70:
                    continue

                s_meta = meta_map.get(sig["symbol"], {})
                # Apply 1-tick adverse entry slippage for realistic execution
                t_sz = nse_tick_size(sig["entry"])
                slipped_entry = sig["entry"] + (t_sz if sig["side"] == "LONG" else -t_sz)
                cur_prof = dict(prof, capital_inr=equity)
                sized = size_and_validate_signal(
                    symbol=sig["symbol"],
                    side=sig["side"],
                    entry_price=slipped_entry,
                    raw_stop=sig["stop"],
                    raw_target=sig["target"],
                    cas=bool(s_meta.get("cas", True)),
                    risk_profile=cur_prof,
                    day_state=day_state,
                    now_hhmm=hhmm,
                )
                if sized.get("approved"):
                    day_state["open_positions"][sig["symbol"]] = {
                        **sized,
                        "strategy": sig["strategy"],
                        "entry_time": hhmm,
                        "current_stop": sized["stop"],
                        "be_locked": False,
                    }
                    day_state["trades_taken"] += 1

        equity_curve.append(
            {
                "date": day,
                "equity_inr": equity,
                "day_net_pnl_inr": day_state["realized_pnl_inr"],
                "trades": day_state["trades_taken"],
                "kill_switch": day_state["kill_switch_triggered"],
            }
        )

    total_trades = len(closed_trades)
    wins = [t for t in closed_trades if t["net_pnl_inr"] > 0]
    losses = [t for t in closed_trades if t["net_pnl_inr"] <= 0]
    gross_total = round(sum(t["gross_pnl_inr"] for t in closed_trades), 2)
    charges_total = round(sum(t["charges_inr"] for t in closed_trades), 2)
    net_total = round(sum(t["net_pnl_inr"] for t in closed_trades), 2)
    sum_win = sum(t["net_pnl_inr"] for t in wins)
    sum_loss = abs(sum(t["net_pnl_inr"] for t in losses))
    profit_factor = round(sum_win / sum_loss, 2) if sum_loss > 0 else (9.99 if sum_win > 0 else 0.0)
    avg_net_r = round(sum(t["net_r"] for t in closed_trades) / total_trades, 3) if total_trades else 0.0
    long_trades = [t for t in closed_trades if t["side"] == "LONG"]
    short_trades = [t for t in closed_trades if t["side"] == "SHORT"]

    return {
        "sessions_tested": len(equity_curve),
        "starting_capital_inr": start_equity,
        "ending_capital_inr": equity,
        "net_return_pct": round(((equity - start_equity) / start_equity) * 100.0, 2) if start_equity else 0.0,
        "total_trades": total_trades,
        "win_rate_pct": round((len(wins) / total_trades) * 100.0, 1) if total_trades else 0.0,
        "profit_factor": profit_factor,
        "avg_net_r": avg_net_r,
        "gross_pnl_inr": gross_total,
        "total_charges_inr": charges_total,
        "net_pnl_inr": net_total,
        "max_drawdown_inr": max_dd_inr,
        "max_drawdown_pct": round((max_dd_inr / start_equity) * 100.0, 2) if start_equity else 0.0,
        "long_count": len(long_trades),
        "long_net_pnl_inr": round(sum(t["net_pnl_inr"] for t in long_trades), 2),
        "short_count": len(short_trades),
        "short_net_pnl_inr": round(sum(t["net_pnl_inr"] for t in short_trades), 2),
        "expectancy_gate_passed": avg_net_r > 0 and profit_factor >= 1.15,
        "by_strategy": strat_stats,
        "equity_curve": equity_curve,
        "recent_trades": closed_trades[-25:],
    }
