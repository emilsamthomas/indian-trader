"""Thanvish Phase 1 (Pre-Market Funnel) & Phase 4 (SMC + Institutional AI Trade Validator).

Implements the exact quantitative edge described in the r/IndiaAlgoTrading post:
1. Automated Pre-Market Research (Ready by 09:15 IST):
   - Overnight Macro & Global Cues (S&P 500, Nasdaq, Brent Crude, USD/INR, India VIX, Nifty 50)
   - Automated Sector Mapping -> Impacted Indian NSE Sectors
   - Two-Day Momentum & Volume Expansion Filter
   - NSE Pre-Open / Opening Drive Confirmation
2. Real-Time Institutional Footprint & AI Trade Validator:
   - Session VWAP + StdDev Bands
   - Relative Volume (RVOL) & Institutional Footprint Candles
   - RSI (14), ATR (14), and Choppiness Index (CHOP 14: <38.2 Trending, >61.8 Choppy)
   - Key Support & Resistance (PDH, PDL, PDC, ORH, ORL)
   - Smart Money Concepts (SMC): Swing Pivots, Break of Structure (BOS),
     Change of Character (CHoCH), Fair Value Gaps (FVG), and Order Blocks (OB)
   - Gemini API Synthesis (`gemini-2.5-flash`) with deterministic quantitative fallback!
"""

from __future__ import annotations

import asyncio
import datetime as dt
import json
import math
from typing import Any, Dict, List, Optional, Tuple

import httpx

from .config_store import get_integrations, load_nifty_metadata
from .providers import (
    IST,
    _load_offline_bundle,
    fetch_nse_preopen_live,
    fetch_yahoo_candles,
    get_unified_candles,
)

# Macro tickers on Yahoo Finance
MACRO_TICKERS = [
    {"id": "sp500", "symbol": "^GSPC", "label": "S&P 500 (US)"},
    {"id": "nasdaq", "symbol": "^IXIC", "label": "Nasdaq 100"},
    {"id": "crude", "symbol": "BZ=F", "label": "Brent Crude ($/bbl)"},
    {"id": "usdinr", "symbol": "INR=X", "label": "USD / INR"},
    {"id": "vix", "symbol": "^INDIAVIX", "label": "India VIX"},
    {"id": "nifty", "symbol": "^NSEI", "label": "NIFTY 50"},
]


# ---------------------------------------------------------------------------
# Quantitative Technical & SMC Math
# ---------------------------------------------------------------------------

def compute_intraday_vwap(candles: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Compute session-anchored VWAP + ±1σ bands (resets each IST trading day)."""
    out = []
    cur_day = None
    cum_pv = 0.0
    cum_v = 0.0
    cum_pv2 = 0.0
    for c in candles:
        day = c["ist"][:10]
        if day != cur_day:
            cur_day = day
            cum_pv = 0.0
            cum_v = 0.0
            cum_pv2 = 0.0
        tp = (c["high"] + c["low"] + c["close"]) / 3.0
        vol = max(float(c.get("volume") or 0), 1.0)
        cum_pv += tp * vol
        cum_v += vol
        cum_pv2 += (tp * tp) * vol
        vwap = cum_pv / cum_v
        variance = max((cum_pv2 / cum_v) - (vwap * vwap), 0.0)
        std = math.sqrt(variance)
        out.append(
            {
                "time": c["time"],
                "vwap": round(vwap, 2),
                "upper_1sd": round(vwap + std, 2),
                "lower_1sd": round(vwap - std, 2),
            }
        )
    return out


def compute_rsi(closes: List[float], period: int = 14) -> Optional[float]:
    if len(closes) < period + 1:
        return None
    gains, losses = [], []
    for i in range(1, len(closes)):
        diff = closes[i] - closes[i - 1]
        gains.append(max(diff, 0.0))
        losses.append(max(-diff, 0.0))
    avg_gain = sum(gains[:period]) / period
    avg_loss = sum(losses[:period]) / period
    for i in range(period, len(gains)):
        avg_gain = (avg_gain * (period - 1) + gains[i]) / period
        avg_loss = (avg_loss * (period - 1) + losses[i]) / period
    if avg_loss == 0:
        return 100.0
    rs = avg_gain / avg_loss
    return round(100.0 - (100.0 / (1.0 + rs)), 2)


def compute_atr_and_choppiness(candles: List[Dict[str, Any]], period: int = 14) -> Tuple[Optional[float], Optional[float]]:
    """Compute ATR(14) and Choppiness Index CHOP(14).
    CHOP = 100 * log10( sum(TR, n) / (MaxHigh_n - MinLow_n) ) / log10(n)
    < 38.2: Strong Directional Trend | 38.2 - 61.8: Transitional | > 61.8: Sideways Chop (Avoid!)
    """
    if len(candles) < period + 1:
        return None, None
    trs: List[float] = []
    for i in range(1, len(candles)):
        h = candles[i]["high"]
        l = candles[i]["low"]
        pc = candles[i - 1]["close"]
        tr = max(h - l, abs(h - pc), abs(l - pc))
        trs.append(tr)

    recent_trs = trs[-period:]
    atr = sum(recent_trs) / period
    window = candles[-period:]
    max_h = max(c["high"] for c in window)
    min_l = min(c["low"] for c in window)
    hl_range = max_h - min_l
    if hl_range <= 1e-6 or sum(recent_trs) <= 1e-6:
        return round(atr, 2), 50.0
    chop = 100.0 * math.log10(sum(recent_trs) / hl_range) / math.log10(period)
    return round(atr, 2), round(max(0.0, min(100.0, chop)), 2)


def compute_rvol(candles: List[Dict[str, Any]], lookback: int = 20) -> Tuple[float, List[int]]:
    """Compute current Relative Volume (RVOL) and timestamps of institutional footprint bars (>1.8x avg vol)."""
    if len(candles) < 3:
        return 1.0, []
    vols = [float(c.get("volume") or 0) for c in candles]
    inst_bars: List[int] = []
    for i in range(len(candles)):
        start = max(0, i - lookback)
        base_slice = [v for v in vols[start:i] if v > 0]
        avg_v = (sum(base_slice) / len(base_slice)) if base_slice else max(vols[i], 1.0)
        ratio = vols[i] / max(avg_v, 1.0)
        body = candles[i]["close"] - candles[i]["open"]
        if ratio >= 1.8 and body > 0:
            inst_bars.append(candles[i]["time"])

    recent_base = [v for v in vols[max(0, len(vols) - lookback - 1) : -1] if v > 0]
    # Use recent 3-bar active volume average vs 20-bar baseline so mid-bar ticks don't under-report
    active_v = sum(vols[-2:]) / min(2, len(vols))
    baseline_v = (sum(recent_base) / len(recent_base)) if recent_base else max(active_v, 1.0)
    rvol = round(active_v / max(baseline_v, 1.0), 2)
    return rvol, inst_bars[-8:]


def detect_key_levels_and_orb(candles: List[Dict[str, Any]], or_minutes: int = 15) -> Dict[str, Optional[float]]:
    if not candles:
        return {"pdh": None, "pdl": None, "pdc": None, "or_high": None, "or_low": None, "day_high": None, "day_low": None}
    latest_day = candles[-1]["ist"][:10]
    today_bars = [c for c in candles if c["ist"][:10] == latest_day]
    prev_bars = [c for c in candles if c["ist"][:10] < latest_day]

    pdh = round(max(c["high"] for c in prev_bars[-78:]), 2) if prev_bars else None
    pdl = round(min(c["low"] for c in prev_bars[-78:]), 2) if prev_bars else None
    pdc = round(prev_bars[-1]["close"], 2) if prev_bars else None

    # Opening range: 09:15 up to 09:15 + or_minutes
    or_bars = []
    for c in today_bars:
        hhmm = c["ist"][11:16]
        try:
            h, m = int(hhmm[:2]), int(hhmm[3:5])
            mins = (h * 60 + m) - (9 * 60 + 15)
            if 0 <= mins < or_minutes:
                or_bars.append(c)
        except ValueError:
            pass
    if not or_bars and today_bars:
        or_bars = today_bars[: max(1, or_minutes // 5)]

    or_high = round(max(c["high"] for c in or_bars), 2) if or_bars else None
    or_low = round(min(c["low"] for c in or_bars), 2) if or_bars else None
    day_high = round(max(c["high"] for c in today_bars), 2) if today_bars else None
    day_low = round(min(c["low"] for c in today_bars), 2) if today_bars else None
    return {
        "pdh": pdh,
        "pdl": pdl,
        "pdc": pdc,
        "or_high": or_high,
        "or_low": or_low,
        "day_high": day_high,
        "day_low": day_low,
    }


def detect_smc_structures(candles: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Detect Smart Money Concepts (SMC) on intraday candles:
    - Swing Highs & Swing Lows (fractal 2-left, 2-right)
    - Break of Structure (BOS) & Change of Character (CHoCH)
    - Unmitigated Bullish & Bearish Fair Value Gaps (FVGs)
    - Bullish Institutional Order Block (last down-candle prior to impulsive BOS/FVG)
    """
    n = len(candles)
    if n < 10:
        return {"bias": "NEUTRAL", "last_event": "Insufficient bars", "fvgs": [], "order_block": None, "markers": []}

    swing_highs: List[Tuple[int, float]] = []
    swing_lows: List[Tuple[int, float]] = []
    for i in range(2, n - 2):
        h = candles[i]["high"]
        l = candles[i]["low"]
        if h >= max(candles[i - 2]["high"], candles[i - 1]["high"], candles[i + 1]["high"], candles[i + 2]["high"]):
            swing_highs.append((i, h))
        if l <= min(candles[i - 2]["low"], candles[i - 1]["low"], candles[i + 1]["low"], candles[i + 2]["low"]):
            swing_lows.append((i, l))

    markers: List[Dict[str, Any]] = []
    trend = 0  # 1 bullish, -1 bearish
    last_event = "Consolidating inside structure"
    last_bos_idx = None

    sh_ptr, sl_ptr = 0, 0
    active_sh: Optional[float] = None
    active_sl: Optional[float] = None

    for i in range(4, n):
        while sh_ptr < len(swing_highs) and swing_highs[sh_ptr][0] <= i - 2:
            active_sh = swing_highs[sh_ptr][1]
            sh_ptr += 1
        while sl_ptr < len(swing_lows) and swing_lows[sl_ptr][0] <= i - 2:
            active_sl = swing_lows[sl_ptr][1]
            sl_ptr += 1

        c = candles[i]
        if active_sh and c["close"] > active_sh:
            tag = "CHoCH ↑" if trend == -1 else "BOS ↑"
            last_event = f"Bullish {tag} above ₹{active_sh:.2f} at {c['ist'][11:16]}"
            markers.append(
                {
                    "time": c["time"],
                    "position": "belowBar",
                    "color": "#10b981",
                    "shape": "arrowUp",
                    "text": tag,
                }
            )
            trend = 1
            last_bos_idx = i
            active_sh = None
        elif active_sl and c["close"] < active_sl:
            tag = "CHoCH ↓" if trend == 1 else "BOS ↓"
            last_event = f"Bearish {tag} below ₹{active_sl:.2f} at {c['ist'][11:16]}"
            markers.append(
                {
                    "time": c["time"],
                    "position": "aboveBar",
                    "color": "#ef4444",
                    "shape": "arrowDown",
                    "text": tag,
                }
            )
            trend = -1
            active_sl = None

    # Detect recent unmitigated Fair Value Gaps (3-candle imbalance)
    fvgs: List[Dict[str, Any]] = []
    for i in range(max(2, n - 35), n):
        c0, c1, c2 = candles[i - 2], candles[i - 1], candles[i]
        # Bullish FVG: c2.low > c0.high
        if c2["low"] > c0["high"] * 1.0005:
            mitigated = any(candles[k]["low"] <= c0["high"] for k in range(i + 1, n))
            if not mitigated:
                fvgs.append(
                    {
                        "type": "BULLISH_FVG",
                        "bottom": round(c0["high"], 2),
                        "top": round(c2["low"], 2),
                        "at": c1["ist"][11:16],
                    }
                )
        # Bearish FVG: c2.high < c0.low
        elif c2["high"] < c0["low"] * 0.9995:
            mitigated = any(candles[k]["high"] >= c0["low"] for k in range(i + 1, n))
            if not mitigated:
                fvgs.append(
                    {
                        "type": "BEARISH_FVG",
                        "bottom": round(c2["high"], 2),
                        "top": round(c0["low"], 2),
                        "at": c1["ist"][11:16],
                    }
                )

    # Identify nearest Bullish Order Block (last bearish candle before impulsive bullish displacement)
    order_block = None
    if last_bos_idx is not None:
        for k in range(last_bos_idx - 1, max(0, last_bos_idx - 8), -1):
            if candles[k]["close"] < candles[k]["open"]:
                order_block = {
                    "type": "BULLISH_OB",
                    "low": round(candles[k]["low"], 2),
                    "high": round(candles[k]["open"], 2),
                    "at": candles[k]["ist"][11:16],
                }
                break

    bias = "BULLISH" if trend == 1 else ("BEARISH" if trend == -1 else "NEUTRAL")
    return {
        "bias": bias,
        "last_event": last_event,
        "fvgs": fvgs[-3:],
        "order_block": order_block,
        "markers": markers[-8:],
    }


# ---------------------------------------------------------------------------
# Phase 4: AI + Quantitative Trade Validator
# ---------------------------------------------------------------------------

async def validate_trade_setup(
    symbol: str,
    interval: str = "5m",
    mode: Optional[str] = None,
    replay_clock: Optional[str] = None,
    ask_llm: bool = True,
) -> Dict[str, Any]:
    """Compute complete technical + SMC snapshot and evaluate setup quality (Deterministic + optional Gemini API)."""
    chart = await get_unified_candles(symbol, interval=interval, mode=mode, replay_clock=replay_clock)
    candles = chart.get("candles") or []
    if len(candles) < 5:
        return {"ok": False, "error": f"Insufficient intraday candles for {symbol}."}

    vwap_series = compute_intraday_vwap(candles)
    closes = [c["close"] for c in candles]
    last_price = closes[-1]
    last_vwap = vwap_series[-1]["vwap"]
    vwap_dist_pct = round(((last_price - last_vwap) / last_vwap) * 100.0, 2) if last_vwap else 0.0

    rsi = compute_rsi(closes, 14) or 50.0
    atr, chop = compute_atr_and_choppiness(candles, 14)
    chop = chop if chop is not None else 50.0
    rvol, inst_bars = compute_rvol(candles, 20)
    levels = detect_key_levels_and_orb(candles, 15)
    smc = detect_smc_structures(candles)

    meta_map = load_nifty_metadata()
    s_meta = meta_map.get(symbol.upper(), {})
    prev_close = chart.get("prev_close") or levels.get("pdc") or candles[0]["open"]
    day_change_pct = round(((last_price - prev_close) / prev_close) * 100.0, 2) if prev_close else 0.0

    # Deterministic Institutional Conviction Score (0 - 100)
    score = 50
    reasons_pro: List[str] = []
    reasons_con: List[str] = []

    # 1. Price vs VWAP
    if last_price > last_vwap:
        if vwap_dist_pct <= 2.2:
            score += 14
            reasons_pro.append(f"Trading +{vwap_dist_pct:.2f}% above session VWAP (₹{last_vwap:.2f}) — buyers in control without overextension.")
        else:
            score += 4
            reasons_con.append(f"Extended +{vwap_dist_pct:.2f}% above VWAP (₹{last_vwap:.2f}) — mean-reversion pullback risk.")
    else:
        score -= 15
        reasons_con.append(f"Below session VWAP (₹{last_vwap:.2f} by {vwap_dist_pct:.2f}%) — institutional sellers defending VWAP.")

    # 2. Relative Volume (RVOL) & Institutional Footprints
    if rvol >= 1.5:
        score += 16
        reasons_pro.append(f"Strong institutional participation: RVOL {rvol:.2f}x baseline ({len(inst_bars)} footprint bars).")
    elif rvol >= 1.0:
        score += 6
        reasons_pro.append(f"Healthy volume participation (RVOL {rvol:.2f}x).")
    else:
        score -= 10
        reasons_con.append(f"Sub-average relative volume (RVOL {rvol:.2f}x) — breakout lacks institutional sponsorship.")

    # 3. Choppiness Index (CHOP 14)
    if chop < 42.0:
        score += 14
        reasons_pro.append(f"Clean directional trend regime (Choppiness Index {chop:.1f} < 42).")
    elif chop > 58.0:
        score -= 18
        reasons_con.append(f"High market choppiness (CHOP {chop:.1f} > 58) — elevated stop-hunt risk.")
    else:
        reasons_pro.append(f"Transitional volatility regime (Choppiness Index {chop:.1f}).")

    # 4. Opening Range & Key Levels
    or_high = levels.get("or_high")
    or_low = levels.get("or_low")
    if or_high and last_price > or_high:
        score += 12
        reasons_pro.append(f"Confirmed 15m Opening Range Breakout above ₹{or_high:.2f}.")
    elif or_low and last_price < or_low:
        score -= 12
        reasons_con.append(f"Trading below 15m Opening Range Low (₹{or_low:.2f}).")

    # 5. RSI & SMC Structure
    if 52 <= rsi <= 72:
        score += 8
        reasons_pro.append(f"Bullish momentum zone (RSI {rsi:.1f}).")
    elif rsi > 76:
        score -= 6
        reasons_con.append(f"Intraday RSI overbought ({rsi:.1f}) — wait for VWAP/FVG retest.")
    elif rsi < 45:
        score -= 8
        reasons_con.append(f"Weak momentum (RSI {rsi:.1f}).")

    if smc["bias"] == "BULLISH":
        score += 10
        reasons_pro.append(f"SMC Bullish Structure: {smc['last_event']}.")
    elif smc["bias"] == "BEARISH":
        score -= 12
        reasons_con.append(f"SMC Bearish Structure: {smc['last_event']}.")

    score = max(5, min(98, score))
    if score >= 72 and chop <= 58:
        verdict = "INSTITUTIONAL_LONG"
        verdict_label = "HIGH-CONVICTION LONG"
    elif score >= 55:
        verdict = "SELECTIVE_WAIT_RETEST"
        verdict_label = "WAIT FOR PULLBACK / SELECTIVE"
    else:
        verdict = "AVOID_CHOP_OR_WEAK"
        verdict_label = "AVOID / CHOPPY REGIME"

    snapshot = {
        "last_price": last_price,
        "prev_close": round(prev_close, 2),
        "day_change_pct": day_change_pct,
        "vwap": last_vwap,
        "vwap_dist_pct": vwap_dist_pct,
        "rvol": rvol,
        "institutional_bars_count": len(inst_bars),
        "rsi_14": rsi,
        "atr_14": atr,
        "choppiness_14": chop,
        "chop_regime": "TRENDING" if chop < 42 else ("CHOPPY" if chop > 58 else "TRANSITIONAL"),
        "levels": levels,
        "smc": smc,
        "nifty50": bool(s_meta.get("nifty50", True)),
        "industry": s_meta.get("industry", "NSE Equity"),
        "recommended_fixed_scale_pct": _recommend_fixed_scale(s_meta, day_change_pct),
    }

    ai_narrative = None
    ai_source = "deterministic_quant"
    integ = get_integrations(mask_secrets=False)
    gemini_key = (integ.get("gemini", {}).get("api_key") or "").strip()
    gemini_model = (integ.get("gemini", {}).get("model") or "gemini-2.5-flash").strip()

    if ask_llm and gemini_key:
        ai_narrative = await _call_gemini_validator(gemini_key, gemini_model, symbol.upper(), snapshot, score, verdict_label)
        if ai_narrative:
            ai_source = f"gemini ({gemini_model})"

    if not ai_narrative:
        # Crisp deterministic synthesis
        ob_note = (
            f" Watch Bullish Order Block ₹{smc['order_block']['low']}–₹{smc['order_block']['high']} for dip entries."
            if smc.get("order_block")
            else ""
        )
        ai_narrative = (
            f"{symbol.upper()} scores {score}/100 ({verdict_label}). "
            f"Price is ₹{last_price:.2f} ({day_change_pct:+.2f}% vs prev close ₹{prev_close:.2f}), "
            f"RVOL is {rvol:.2f}x with Choppiness Index at {chop:.1f} ({snapshot['chop_regime']}). "
            f"{reasons_pro[0] if reasons_pro else ''} {reasons_con[0] if reasons_con else ''}{ob_note}"
        ).strip()

    return {
        "ok": True,
        "symbol": symbol.upper(),
        "source": chart.get("source"),
        "score": score,
        "verdict": verdict,
        "verdict_label": verdict_label,
        "ai_source": ai_source,
        "ai_narrative": ai_narrative,
        "reasons_pro": reasons_pro,
        "reasons_con": reasons_con,
        "snapshot": snapshot,
        "candles": candles,
        "vwap_series": vwap_series,
        "institutional_bar_times": inst_bars,
    }


def _recommend_fixed_scale(s_meta: Dict[str, Any], day_change_pct: float) -> int:
    """Reddit post's Fixed-Percentage Chart Scaling rule:
    - 10% scale for NIFTY 50 bluechips
    - 20% scale for standard NSE equities
    - 30% scale for high-volatility / falling / F&O outsized movers
    """
    if abs(day_change_pct) >= 8.5:
        return 30
    if s_meta.get("nifty50"):
        return 10
    if s_meta.get("band") == 20 or s_meta.get("band") is None:
        return 20
    return 20


async def _call_gemini_validator(
    api_key: str,
    model: str,
    symbol: str,
    snapshot: Dict[str, Any],
    quant_score: int,
    verdict_label: str,
) -> Optional[str]:
    prompt = (
        f"You are Thanvish, an institutional Indian NSE intraday trading risk & setup validator.\n"
        f"Evaluate {symbol} ({snapshot['industry']}) objectively in 3-4 concise sentences.\n"
        f"Quantitative Snapshot: Price ₹{snapshot['last_price']} ({snapshot['day_change_pct']:+.2f}%), "
        f"VWAP ₹{snapshot['vwap']} ({snapshot['vwap_dist_pct']:+.2f}%), RVOL {snapshot['rvol']}x, "
        f"RSI(14) {snapshot['rsi_14']}, Choppiness(14) {snapshot['choppiness_14']} ({snapshot['chop_regime']}), "
        f"OR High ₹{snapshot['levels']['or_high']} / OR Low ₹{snapshot['levels']['or_low']}, "
        f"PDH ₹{snapshot['levels']['pdh']} / PDL ₹{snapshot['levels']['pdl']}, "
        f"SMC Structure: {snapshot['smc']['bias']} ({snapshot['smc']['last_event']}), "
        f"FVGs: {json.dumps(snapshot['smc']['fvgs'])}, OB: {json.dumps(snapshot['smc']['order_block'])}.\n"
        f"Baseline Quant Score: {quant_score}/100 ({verdict_label}).\n"
        f"State clearly: (1) whether institutional footprint & VWAP/SMC back the entry or if it's retail FOMO/chop, "
        f"and (2) exact invalidation level to respect. Plain text, no markdown headers."
    )
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {"temperature": 0.2, "maxOutputTokens": 260},
    }
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(url, json=payload)
            if resp.status_code != 200:
                return None
            doc = resp.json()
        parts = (((doc.get("candidates") or [{}])[0].get("content") or {}).get("parts")) or []
        text = "".join(p.get("text", "") for p in parts).strip()
        return text or None
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Phase 1: Automated Morning Prep Funnel (Ready by 09:15 AM IST)
# ---------------------------------------------------------------------------

async def build_premarket_briefing(mode: Optional[str] = None, replay_clock: Optional[str] = None) -> Dict[str, Any]:
    """Execute the 4-stage Thanvish Morning Prep Funnel:
    1. Macro & Global Cues (US S&P/Nasdaq, Brent Crude, USD/INR, India VIX, Nifty)
    2. Sector Mapping -> Active NSE Sectors
    3. Two-Day / Opening Momentum Filter inside Active Sectors
    4. NSE Pre-Open / Opening Bell Confirmation -> Final Ranked 9:15 Watchlist
    """
    integ = get_integrations(mask_secrets=False)
    active_mode = mode or integ.get("mode", "replay")
    meta_map = load_nifty_metadata()

    # Stage 1: Fetch Global Macro Cues concurrently (works 24/7 via Yahoo Finance, with deterministic fallback)
    tasks = [fetch_yahoo_candles(m["symbol"], interval="1d", range_str="5d") for m in MACRO_TICKERS]
    macro_results = await asyncio.gather(*tasks, return_exceptions=True)

    cues: List[Dict[str, Any]] = []
    cue_Lookup: Dict[str, float] = {}
    for m_info, res in zip(MACRO_TICKERS, macro_results):
        if isinstance(res, dict) and res.get("candles") and len(res["candles"]) >= 2:
            c_last = res["candles"][-1]["close"]
            c_prev = res["candles"][-2]["close"]
            chg = round(((c_last - c_prev) / c_prev) * 100.0, 2) if c_prev else 0.0
            cues.append(
                {
                    "id": m_info["id"],
                    "label": m_info["label"],
                    "last": round(c_last, 2),
                    "change_pct": chg,
                    "source": "live_yahoo",
                }
            )
            cue_Lookup[m_info["id"]] = chg
        else:
            # Offline replay macro snapshot (Monday 2026-10-19 morning cues)
            fallback_map = {
                "sp500": (5864.67, 0.40),
                "nasdaq": (18489.55, 0.63),
                "crude": (73.06, -1.87),
                "usdinr": (84.07, 0.08),
                "vix": (13.04, -2.10),
                "nifty": (24854.05, 0.35),
            }
            val, chg = fallback_map.get(m_info["id"], (100.0, 0.0))
            cues.append(
                {
                    "id": m_info["id"],
                    "label": m_info["label"],
                    "last": val,
                    "change_pct": chg,
                    "source": "replay_macro",
                }
            )
            cue_Lookup[m_info["id"]] = chg

    # Stage 2: Map Global Macro Cues -> Impacted Indian Market Sectors
    sector_theses: List[Dict[str, Any]] = []
    favored_industries: Dict[str, str] = {}

    nasdaq_chg = cue_Lookup.get("nasdaq", 0.0)
    crude_chg = cue_Lookup.get("crude", 0.0)
    vix_chg = cue_Lookup.get("vix", 0.0)
    sp_chg = cue_Lookup.get("sp500", 0.0)

    if nasdaq_chg >= 0.25:
        reason = f"Nasdaq {nasdaq_chg:+.2f}% overnight + firm USD/INR supports large-cap Indian IT export demand."
        sector_theses.append({"sector": "Information Technology", "bias": "BULLISH", "catalyst": reason})
        favored_industries["Information Technology"] = reason
    elif nasdaq_chg <= -0.5:
        reason = f"Nasdaq {nasdaq_chg:+.2f}% tech selloff creates headwinds for IT; rotate to domestic defensives."
        sector_theses.append({"sector": "Healthcare", "bias": "DEFENSIVE_LONG", "catalyst": reason})
        favored_industries["Healthcare"] = reason

    if crude_chg <= -0.8:
        reason = f"Brent Crude {crude_chg:+.2f}% drop lowers input cost for Aviation, Paints, Autos & downstream Oil."
        sector_theses.append({"sector": "Automobile & Consumer", "bias": "BULLISH", "catalyst": reason})
        favored_industries["Automobile and Auto Components"] = reason
        favored_industries["Consumer Durables"] = reason
        favored_industries["Oil Gas & Consumable Fuels"] = reason
    elif crude_chg >= 1.2:
        reason = f"Brent Crude {crude_chg:+.2f}% surge benefits upstream producers (ONGC/Coal/Energy)."
        sector_theses.append({"sector": "Upstream Oil & Energy", "bias": "BULLISH", "catalyst": reason})
        favored_industries["Oil Gas & Consumable Fuels"] = reason
        favored_industries["Power"] = reason

    if vix_chg <= 0.5 and sp_chg >= -0.2:
        reason = f"Subdued India VIX ({vix_chg:+.2f}%) & constructive global risk appetite favor Financials & CapGoods."
        sector_theses.append({"sector": "Financials & Infra", "bias": "BULLISH", "catalyst": reason})
        favored_industries["Financial Services"] = reason
        favored_industries["Construction Materials"] = reason
        favored_industries["Capital Goods"] = reason

    if not favored_industries:
        favored_industries["Financial Services"] = "Domestic institutional liquidity leadership"
        favored_industries["Information Technology"] = "Relative strength rotation"

    # Stage 3 & 4: Momentum + Pre-Open / Opening Drive Confirmation
    preopen_live = await fetch_nse_preopen_live() if active_mode == "live" else None
    preopen_map = {r["symbol"]: r for r in (preopen_live or [])}

    bundle = _load_offline_bundle()
    candidates: List[Dict[str, Any]] = []

    for sym, info in meta_map.items():
        if not info.get("nifty50"):
            continue
        ind = info.get("industry", "")
        in_active_sector = ind in favored_industries

        # Compute momentum from offline session or live pre-open
        pre = preopen_map.get(sym)
        series_doc = bundle.get(sym)
        candles = (series_doc or {}).get("candles") or []
        if pre:
            gap_pct = pre["pChange"]
            price = pre["iep"]
            vol_score = min(3.0, max(0.8, pre["finalQuantity"] / 50000.0))
            momentum_score = round(gap_pct * 12 + (25 if in_active_sector else 8) + vol_score * 10, 1)
            candidates.append(
                {
                    "symbol": sym,
                    "name": info["name"],
                    "industry": ind,
                    "price": round(price, 2),
                    "gap_or_move_pct": round(gap_pct, 2),
                    "rvol_est": round(vol_score, 2),
                    "in_favored_sector": in_active_sector,
                    "sector_catalyst": favored_industries.get(ind, "Stock-specific pre-open demand"),
                    "confirmation": "NSE Live Pre-Open IEP",
                    "cas": info["cas"],
                    "score": max(10.0, min(99.0, 50.0 + momentum_score)),
                }
            )
        elif candles:
            # Slice up to 09:30 / replay_clock to simulate morning prep + opening confirmation
            open_p = candles[0]["open"]
            early_bars = candles[:6]  # First 30m drive
            cur_p = early_bars[-1]["close"]
            hi_p = max(c["high"] for c in early_bars)
            lo_p = min(c["low"] for c in early_bars)
            clv = ((cur_p - lo_p) / max(hi_p - lo_p, 0.01))
            move_pct = ((cur_p - open_p) / open_p) * 100.0 if open_p else 0.0
            raw_score = 50.0 + (move_pct * 14.0) + (clv * 18.0) + (14.0 if in_active_sector else 0.0)
            if move_pct > 0.15 and clv >= 0.55:
                candidates.append(
                    {
                        "symbol": sym,
                        "name": info["name"],
                        "industry": ind,
                        "price": round(cur_p, 2),
                        "gap_or_move_pct": round(move_pct, 2),
                        "rvol_est": round(1.1 + clv * 1.2, 2),
                        "in_favored_sector": in_active_sector,
                        "sector_catalyst": favored_industries.get(ind, "Relative strength breakout"),
                        "confirmation": f"Close-Location {int(clv * 100)}% + Sector Alignment",
                        "cas": info["cas"],
                        "score": round(max(10.0, min(98.0, raw_score)), 1),
                    }
                )

    candidates.sort(key=lambda r: r["score"], reverse=True)
    return {
        "generated_at_ist": dt.datetime.now(IST).strftime("%Y-%m-%d %H:%M IST"),
        "mode": active_mode,
        "macro_cues": cues,
        "sector_mapping": sector_theses,
        "shortlist": candidates[:12],
    }
