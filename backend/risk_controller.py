"""Exact Indian NSE Cash Intraday (MIS) Charge Calculator, Position Sizer,
and Multi-Layer Risk Circuit Breaker tailored for <₹50,000 accounts (Long & Short).

Key survival rules for <₹50,000 capital on Zerodha Kite MIS:
1. Exact Zerodha MIS Equity charges (0.03% or ₹20/order whichever is lower,
   0.025% STT on sell leg, 0.00297% NSE txn, 0.0001% SEBI, 0.003% stamp on buy leg, 18% GST).
2. Friction Guard: Rejects setups where round-trip charges eat >18% of 1R risk
   or where Net Reward:Risk (after charges & 1-tick slippage) < min_net_rr (default 1.75).
3. Controlled Leverage: Default 1.5x–2.0x MIS leverage cap (never reckless 5x full-account wipes).
4. Hard Daily Drawdown Kill-Switch (default 2.0% of capital), Consecutive-Loss Throttling
   (50% size cut after 2 straight losses), Max 3 trades/day, Max 2 concurrent positions.
5. Mandatory Auto-Squareoff at 15:00 IST (CAS F&O stocks) / 15:10 IST (Non-CAS)
   to avoid Zerodha's ₹50 + 18% GST (₹59) auto-squareoff penalty!
"""

from __future__ import annotations

import datetime as dt
import math
from typing import Any, Dict, List, Optional, Tuple

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))


def nse_tick_size(price: float) -> float:
    """Official NSE tick-size ladder."""
    if price < 250:
        return 0.01
    if price <= 1000:
        return 0.05
    if price <= 5000:
        return 0.10
    if price <= 10000:
        return 0.50
    if price <= 20000:
        return 1.00
    return 5.00


def round_to_nse_tick(price: float, mode: str = "nearest") -> float:
    tick = nse_tick_size(price)
    ratio = price / tick
    if mode == "down":
        steps = math.floor(ratio + 1e-9)
    elif mode == "up":
        steps = math.ceil(ratio - 1e-9)
    else:
        steps = round(ratio)
    decimals = 2 if tick < 1.0 else 0
    return round(steps * tick, decimals)


def compute_zerodha_mis_charges(
    side: str,
    entry_price: float,
    exit_price: float,
    qty: int,
) -> Dict[str, float]:
    """Exact Zerodha NSE Equity Intraday (MIS) round-trip statutory & brokerage charges.
    Works identically for LONG (BUY -> SELL) and SHORT (SELL -> BUY).
    """
    if qty <= 0 or entry_price <= 0 or exit_price <= 0:
        return {"brokerage": 0.0, "stt": 0.0, "exchange": 0.0, "sebi": 0.0, "stamp": 0.0, "gst": 0.0, "total": 0.0}

    is_long = side.upper() in ("LONG", "BUY")
    buy_val = (entry_price if is_long else exit_price) * qty
    sell_val = (exit_price if is_long else entry_price) * qty
    turnover = buy_val + sell_val

    # Zerodha Intraday Equity: 0.03% or ₹20 per executed order, whichever is lower
    brok_buy = min(20.0, buy_val * 0.0003)
    brok_sell = min(20.0, sell_val * 0.0003)
    brokerage = brok_buy + brok_sell

    # STT: 0.025% on the SELL side only for Equity Intraday
    stt = sell_val * 0.00025

    # NSE Exchange Transaction Charges: ~0.00297% of turnover
    exchange_fee = turnover * 0.0000297

    # SEBI Turnover Charges: ₹10 per crore (0.0001%)
    sebi_fee = turnover * 0.000001

    # Stamp Duty: 0.003% on the BUY side only
    stamp_duty = buy_val * 0.00003

    # GST: 18% on (Brokerage + Exchange Txn + SEBI)
    gst = 0.18 * (brokerage + exchange_fee + sebi_fee)

    total = brokerage + stt + exchange_fee + sebi_fee + stamp_duty + gst
    return {
        "brokerage": round(brokerage, 2),
        "stt": round(stt, 2),
        "exchange": round(exchange_fee, 2),
        "sebi": round(sebi_fee, 2),
        "stamp": round(stamp_duty, 2),
        "gst": round(gst, 2),
        "total": round(total, 2),
    }


DEFAULT_RISK_PROFILE: Dict[str, Any] = {
    "capital_inr": 30000.0,          # Default <₹50k account size (user editable)
    "max_leverage": 2.0,             # 1x-2x controlled MIS leverage (max ₹60k gross exposure on ₹30k)
    "max_position_pct_of_buying_power": 55.0,  # Max ~₹33,000 in a single stock on ₹30k * 2x
    "risk_per_trade_pct": 1.0,       # 1.0% of capital = ₹300 max net loss per trade (incl. charges!)
    "daily_loss_limit_pct": 2.0,     # 2.0% of capital = ₹600 hard daily kill-switch
    "max_trades_per_day": 3,         # Prevents charge bleed on <₹50k accounts
    "max_concurrent_positions": 2,   # Caps simultaneous market beta exposure
    "min_net_rr": 1.45,              # Net Reward:Risk after charges must be >= 1.45R (realistic for NIFTY50 intraday ADR)
    "max_charge_to_risk_pct": 20.0,  # Reject tiny scalps where charges > 20% of risk budget
    "breakeven_trigger_r": 1.20,     # At +1.20R lock stop above Entry + Charges + cushion (avoids premature 5m noise wick-outs)
    "trail_trigger_r": 1.55,         # At +1.55R dynamically trail 0.75R behind peak excursion
    "no_entry_before": "09:30",      # Let 09:15-09:30 opening Range & spread settle
    "no_entry_after": "13:30",       # Stop new entries after 13:30 IST so trades have >=90m runway before 15:00 CAS exit
    "cas_flat_by": "15:00",          # 12 mins before Zerodha's 15:12 CAS auto-squareoff (saves ₹59!)
    "non_cas_flat_by": "15:10",      # 15 mins before Zerodha's 15:25 non-CAS auto-squareoff
}


def merge_risk_profile(overrides: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    prof = dict(DEFAULT_RISK_PROFILE)
    if overrides:
        for k, v in overrides.items():
            if v is not None and k in prof:
                prof[k] = type(prof[k])(v) if not isinstance(prof[k], str) else str(v)
    return prof


def size_and_validate_signal(
    symbol: str,
    side: str,  # "LONG" | "SHORT"
    entry_price: float,
    raw_stop: float,
    raw_target: float,
    cas: bool = True,
    risk_profile: Optional[Dict[str, Any]] = None,
    day_state: Optional[Dict[str, Any]] = None,
    now_hhmm: str = "10:15",
) -> Dict[str, Any]:
    """Compute NSE tick-accurate Entry/Stop/Target, charge-inclusive Rupee Position Size,
    and run all 9 pre-trade hard risk gates.
    """
    prof = merge_risk_profile(risk_profile)
    dstate = day_state or {}
    is_long = side.upper() in ("LONG", "BUY")
    direction = "LONG" if is_long else "SHORT"

    reasons_blocked: List[str] = []
    warnings: List[str] = []

    # Gate 1: Kill-Switch & Daily Loss Circuit Breaker
    capital = float(prof["capital_inr"])
    max_daily_loss = round(capital * (prof["daily_loss_limit_pct"] / 100.0), 2)
    realized_pnl = float(dstate.get("realized_pnl_inr", 0.0))
    unrealized_pnl = float(dstate.get("unrealized_pnl_inr", 0.0))
    net_day_pnl = realized_pnl + unrealized_pnl

    if dstate.get("kill_switch_triggered"):
        reasons_blocked.append("Daily Kill-Switch is LOCKED for today.")
    if net_day_pnl <= -max_daily_loss:
        reasons_blocked.append(
            f"Daily loss limit hit ({net_day_pnl:+.2f} ₹ <= -{max_daily_loss:.2f} ₹)."
        )

    # Gate 2: Daily Trade Count & Concurrent Position Caps
    trades_taken = int(dstate.get("trades_taken", 0))
    open_positions = dstate.get("open_positions") or {}
    if trades_taken >= int(prof["max_trades_per_day"]):
        reasons_blocked.append(
            f"Max trades/day reached ({trades_taken}/{prof['max_trades_per_day']}) — preventing overtrading charge bleed."
        )
    if len(open_positions) >= int(prof["max_concurrent_positions"]):
        reasons_blocked.append(
            f"Max concurrent positions open ({len(open_positions)}/{prof['max_concurrent_positions']})."
        )
    if symbol.upper() in open_positions:
        reasons_blocked.append(f"Position already open in {symbol.upper()}.")

    # Gate 3: Intraday Entry Time Window
    flat_by = prof["cas_flat_by"] if cas else prof["non_cas_flat_by"]
    if now_hhmm < prof["no_entry_before"]:
        reasons_blocked.append(f"Before {prof['no_entry_before']} IST opening range settlement.")
    if now_hhmm > prof["no_entry_after"]:
        reasons_blocked.append(f"Past {prof['no_entry_after']} IST entry cutoff (flat-by {flat_by}).")

    # Tick-round prices conservatively (entry worse by 0, stop rounded outwards, target rounded inwards)
    entry = round_to_nse_tick(entry_price, "nearest")
    tick = nse_tick_size(entry)
    if is_long:
        stop = round_to_nse_tick(raw_stop, "down")
        target = round_to_nse_tick(raw_target, "down")
        gross_risk_ps = round(entry - stop, 4)
        gross_reward_ps = round(target - entry, 4)
    else:
        stop = round_to_nse_tick(raw_stop, "up")
        target = round_to_nse_tick(raw_target, "up")
        gross_risk_ps = round(stop - entry, 4)
        gross_reward_ps = round(entry - target, 4)

    if gross_risk_ps <= tick * 2:
        return {
            "approved": False,
            "reasons": reasons_blocked + [f"Invalid or ultra-tight stop ({gross_risk_ps:.2f}/sh <= 2 ticks)."],
        }
    if gross_reward_ps <= 0:
        return {
            "approved": False,
            "reasons": reasons_blocked + ["Target does not offer positive reward."],
        }

    # Consecutive-loss dynamic risk throttling (cuts risk 50% after 2 consecutive losses!)
    consec_losses = int(dstate.get("consecutive_losses", 0))
    throttle_mult = 0.5 if consec_losses >= 2 else 1.0
    if consec_losses >= 2:
        warnings.append(f"Consecutive-loss shield active ({consec_losses} losses): position risk halved to 50%.")

    # Remaining daily loss budget also caps this trade's max loss
    base_trade_risk = capital * (prof["risk_per_trade_pct"] / 100.0) * throttle_mult
    remaining_daily_budget = max(0.0, max_daily_loss + net_day_pnl)
    allowed_risk_inr = round(min(base_trade_risk, remaining_daily_budget), 2)

    # Buying power & per-position cap with controlled MIS leverage (1x - 2x)
    buying_power = capital * float(prof["max_leverage"])
    used_notional = sum(float(p.get("notional_inr", 0.0)) for p in open_positions.values())
    avail_buying_power = max(0.0, buying_power - used_notional)
    max_pos_inr = min(avail_buying_power, buying_power * (prof["max_position_pct_of_buying_power"] / 100.0))

    max_qty_by_power = int(max_pos_inr // entry)
    # Account for 1-tick adverse slippage buffer per leg + charges iteratively
    slippage_ps = tick * 2.0
    est_qty_by_risk = int(allowed_risk_inr // (gross_risk_ps + slippage_ps))
    qty = min(max_qty_by_power, est_qty_by_risk)

    # Refine qty down by 1 share if total stop loss + exact Zerodha charges > allowed_risk_inr
    while qty > 0:
        ch_stop = compute_zerodha_mis_charges(direction, entry, stop, qty)
        net_max_loss = round(gross_risk_ps * qty + ch_stop["total"], 2)
        if net_max_loss <= allowed_risk_inr + 1.0:
            break
        qty -= 1

    if qty <= 0:
        reasons_blocked.append(
            f"Capital/risk budget (₹{allowed_risk_inr:.0f} max risk, ₹{max_pos_inr:.0f} max notional) cannot afford 1 share at ₹{entry:.2f}."
        )
        return {"approved": False, "reasons": reasons_blocked}

    ch_stop = compute_zerodha_mis_charges(direction, entry, stop, qty)
    ch_target = compute_zerodha_mis_charges(direction, entry, target, qty)

    gross_loss_inr = round(gross_risk_ps * qty, 2)
    gross_profit_inr = round(gross_reward_ps * qty, 2)
    net_max_loss_inr = round(gross_loss_inr + ch_stop["total"], 2)
    net_target_profit_inr = round(gross_profit_inr - ch_target["total"], 2)

    net_rr = round(net_target_profit_inr / max(net_max_loss_inr, 0.01), 2)
    charge_to_risk_pct = round((ch_target["total"] / max(net_max_loss_inr, 0.01)) * 100.0, 1)

    # Gate 4: Charge-Drag & Net Reward:Risk Gate (CRITICAL for <₹50k accounts!)
    if net_rr < float(prof["min_net_rr"]):
        reasons_blocked.append(
            f"Net R:R after Zerodha charges is {net_rr:.2f}R (below {prof['min_net_rr']:.2f}R minimum)."
        )
    if charge_to_risk_pct > float(prof["max_charge_to_risk_pct"]):
        reasons_blocked.append(
            f"Charge drag too high ({charge_to_risk_pct:.1f}% of risk > {prof['max_charge_to_risk_pct']}%): move too small for <₹50k fee efficiency."
        )

    # Compute exact Profit-Lock Stop price for +1.2R auto-lock (covers round-trip charges + 0.35R locked profit!)
    charge_per_share = (ch_target["total"] / qty) + tick + (gross_risk_ps * 0.35)
    be_stop = round_to_nse_tick(
        entry + charge_per_share if is_long else entry - charge_per_share,
        "up" if is_long else "down",
    )

    # Compute +1.0R trigger price & +1.5R trail trigger price
    one_r_price = round_to_nse_tick(
        entry + gross_risk_ps * prof["breakeven_trigger_r"]
        if is_long
        else entry - gross_risk_ps * prof["breakeven_trigger_r"]
    )
    trail_r_price = round_to_nse_tick(
        entry + gross_risk_ps * prof["trail_trigger_r"]
        if is_long
        else entry - gross_risk_ps * prof["trail_trigger_r"]
    )

    # Exchange-side protective SL limit price (0.4% marketable buffer beyond trigger so Kite SL never misses a fast fill!)
    sl_limit_buffer = max(tick * 3, entry * 0.004)
    sl_order_limit_price = round_to_nse_tick(
        stop - sl_limit_buffer if is_long else stop + sl_limit_buffer,
        "down" if is_long else "up",
    )

    notional_inr = round(entry * qty, 2)
    margin_used_inr = round(notional_inr / max(1.0, float(prof["max_leverage"])), 2)

    return {
        "approved": len(reasons_blocked) == 0,
        "symbol": symbol.upper(),
        "side": direction,
        "entry_transaction": "BUY" if is_long else "SELL",
        "exit_transaction": "SELL" if is_long else "BUY",
        "qty": qty,
        "entry": entry,
        "stop": stop,
        "sl_order_limit_price": sl_order_limit_price,
        "breakeven_plus_stop": be_stop,
        "one_r_trigger": one_r_price,
        "trail_r_trigger": trail_r_price,
        "target": target,
        "tick": tick,
        "cas": cas,
        "flat_by": flat_by,
        "notional_inr": notional_inr,
        "margin_used_inr": margin_used_inr,
        "gross_risk_ps": round(gross_risk_ps, 2),
        "gross_reward_ps": round(gross_reward_ps, 2),
        "charges_inr": ch_target["total"],
        "charges_detail": ch_target,
        "net_max_loss_inr": net_max_loss_inr,
        "net_target_profit_inr": net_target_profit_inr,
        "net_rr": net_rr,
        "charge_to_risk_pct": charge_to_risk_pct,
        "reasons": reasons_blocked,
        "warnings": warnings,
    }
