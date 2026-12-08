"""Multi-Broker & Market Data Adapter Layer.

Supports the exact hybrid Indian algo-trading setup:
1. Fyers API v3 (₹0/month): Free live quotes + 1m/5m intraday historical candles,
   automatically cached into `trader-in/broker/<SYM>-5minute-<date>.json` so all
   11 `india-day-trader-skill` engines consume them natively.
2. Zerodha Kite Connect / Kite Personal + Kite MCP:
   - Kite Personal (₹0/month): Live order execution (`place_order`), positions,
     and margins, or exact Kite MCP (`mcp.kite.trade`) payloads.
   - Kite Connect (₹500/month optional): Live quotes & historical candles.
3. Free Public Feeds (₹0/month Zero-Key Fallback):
   - Yahoo Finance v8 chart API (`.NS` / `.BO` + global overnight cues)
   - NSE India Pre-Open (`09:00-09:10 IST`) with session cookie handshake
   - Offline Real-Session Replay (`2026-10-19` NIFTY 50 5m fixture + 60d RELIANCE)
"""

from __future__ import annotations

import datetime as dt
import gzip
import hashlib
import json
import urllib.parse
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx

from .config_store import BROKER_CACHE_DIR, FIXTURES_DIR, TRADER_DIR, get_integrations

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

# Cached offline replay bundle in memory for instant <5ms chart switching
_OFFLINE_NIFTY50_CACHE: Optional[Dict[str, Any]] = None
_OFFLINE_RELIANCE_60D: Optional[Dict[str, Any]] = None


def _load_offline_bundle() -> Dict[str, Any]:
    global _OFFLINE_NIFTY50_CACHE, _OFFLINE_RELIANCE_60D
    if _OFFLINE_NIFTY50_CACHE is None:
        gz_path = FIXTURES_DIR / "india-scanner" / "nifty50-5m-2026-10-19.json.gz"
        if gz_path.exists():
            with gzip.open(gz_path, "rt", encoding="utf-8") as fh:
                raw = json.load(fh)
            # raw is a spark or bundle dict; normalize via chart/spark structure
            _OFFLINE_NIFTY50_CACHE = _extract_bundle_series(raw)
        else:
            _OFFLINE_NIFTY50_CACHE = {}

    if _OFFLINE_RELIANCE_60D is None:
        rel_gz = FIXTURES_DIR / "shared" / "RELIANCE-60d5m.json.gz"
        if rel_gz.exists():
            with gzip.open(rel_gz, "rt", encoding="utf-8") as fh:
                raw_rel = json.load(fh)
            _OFFLINE_RELIANCE_60D = _extract_single_yahoo_chart(raw_rel)
    return _OFFLINE_NIFTY50_CACHE


def _extract_single_yahoo_chart(doc: Dict[str, Any]) -> Dict[str, Any]:
    res_list = ((doc.get("chart") or {}).get("result")) or []
    if not res_list:
        return {"candles": [], "meta": {}}
    r0 = res_list[0]
    ts = r0.get("timestamp") or []
    q = ((r0.get("indicators") or {}).get("quote") or [{}])[0] or {}
    opens = q.get("open") or []
    highs = q.get("high") or []
    lows = q.get("low") or []
    closes = q.get("close") or []
    vols = q.get("volume") or []
    candles = []
    for i, t in enumerate(ts):
        c = closes[i] if i < len(closes) else None
        if c is None:
            continue
        o = opens[i] if i < len(opens) and opens[i] is not None else c
        h = highs[i] if i < len(highs) and highs[i] is not None else max(o, c)
        l = lows[i] if i < len(lows) and lows[i] is not None else min(o, c)
        v = vols[i] if i < len(vols) and vols[i] is not None else 0
        candles.append(
            {
                "time": int(t),
                "ist": dt.datetime.fromtimestamp(int(t), IST).strftime("%Y-%m-%d %H:%M"),
                "open": round(float(o), 2),
                "high": round(float(h), 2),
                "low": round(float(l), 2),
                "close": round(float(c), 2),
                "volume": int(v),
            }
        )
    return {"candles": candles, "meta": r0.get("meta") or {}}


def _extract_bundle_series(raw: Any) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    if isinstance(raw, dict) and "spark" in raw:
        for item in (raw["spark"].get("result") or []):
            ysym = urllib.parse.unquote(item.get("symbol") or "")
            sym = ysym.replace(".NS", "").replace(".BO", "").upper()
            resp = item.get("response") or []
            if sym and resp:
                out[sym] = _extract_single_yahoo_chart({"chart": {"result": [resp[0]]}})
    elif isinstance(raw, dict):
        for k, v in raw.items():
            sym = urllib.parse.unquote(k).replace(".NS", "").replace(".BO", "").upper()
            if isinstance(v, dict) and "chart" in v:
                out[sym] = _extract_single_yahoo_chart(v)
            elif isinstance(v, dict) and "timestamp" in v:
                out[sym] = _extract_single_yahoo_chart({"chart": {"result": [v]}})
    return out


# ---------------------------------------------------------------------------
# 1. Fyers API v3 Adapter (Free real-time quotes + 1m/5m historical candles)
# ---------------------------------------------------------------------------

def build_fyers_auth_url(app_id: str, redirect_uri: str) -> str:
    params = urllib.parse.urlencode(
        {
            "client_id": app_id.strip(),
            "redirect_uri": redirect_uri.strip(),
            "response_type": "code",
            "state": "thanvish_india_trader",
        }
    )
    return f"https://api-t1.fyers.in/api/v3/generate-authcode?{params}"


async def exchange_fyers_auth_code(app_id: str, secret_id: str, auth_code: str) -> Dict[str, Any]:
    app_hash = hashlib.sha256(f"{app_id.strip()}:{secret_id.strip()}".encode("utf-8")).hexdigest()
    payload = {
        "grant_type": "authorization_code",
        "appIdHash": app_hash,
        "code": auth_code.strip(),
    }
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.post("https://api-t1.fyers.in/api/v3/validate-authcode", json=payload)
        return resp.json()


async def fetch_fyers_candles(
    symbol: str,
    interval: str = "5m",
    days_back: int = 5,
    exchange: str = "NSE",
) -> Optional[Dict[str, Any]]:
    cfg = get_integrations(mask_secrets=False)["fyers"]
    app_id = (cfg.get("app_id") or "").strip()
    token = (cfg.get("access_token") or "").strip()
    if not app_id or not token:
        return None

    res_map = {"1m": "1", "5m": "5", "15m": "15", "1d": "D"}
    resolution = res_map.get(interval, "5")
    fyers_sym = f"{exchange.upper()}:{symbol.upper()}-EQ"
    today = dt.datetime.now(IST).date()
    range_from = (today - dt.timedelta(days=days_back)).isoformat()
    range_to = today.isoformat()

    headers = {"Authorization": f"{app_id}:{token}"}
    params = {
        "symbol": fyers_sym,
        "resolution": resolution,
        "date_format": "1",
        "range_from": range_from,
        "range_to": range_to,
        "cont_flag": "1",
    }
    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            r = await client.get("https://api-t1.fyers.in/data/history", params=params, headers=headers)
            doc = r.json()
        if doc.get("s") != "ok" or not doc.get("candles"):
            return None
        candles = []
        broker_dump = []
        for row in doc["candles"]:
            # row: [epoch, open, high, low, close, volume]
            t_sec = int(row[0])
            dt_ist = dt.datetime.fromtimestamp(t_sec, IST)
            c_obj = {
                "time": t_sec,
                "ist": dt_ist.strftime("%Y-%m-%d %H:%M"),
                "open": float(row[1]),
                "high": float(row[2]),
                "low": float(row[3]),
                "close": float(row[4]),
                "volume": int(row[5]),
            }
            candles.append(c_obj)
            if interval == "5m":
                broker_dump.append(
                    {
                        "date": dt_ist.isoformat(),
                        "open": float(row[1]),
                        "high": float(row[2]),
                        "low": float(row[3]),
                        "close": float(row[4]),
                        "volume": int(row[5]),
                        "oi": 0,
                    }
                )
        # Save in Kite-compatible broker-bars format so india-day-trader-skill tools consume Fyers bars natively!
        if broker_dump:
            BROKER_CACHE_DIR.mkdir(parents=True, exist_ok=True)
            out_file = BROKER_CACHE_DIR / f"{symbol.upper()}-5minute-{today.isoformat()}.json"
            out_file.write_text(json.dumps(broker_dump), encoding="utf-8")

        prev_close = _infer_prev_close(candles)
        return {
            "symbol": symbol.upper(),
            "exchange": exchange.upper(),
            "interval": interval,
            "source": "fyers_v3",
            "prev_close": prev_close,
            "candles": candles,
        }
    except Exception:
        return None


async def fetch_fyers_quotes(symbols: List[str], exchange: str = "NSE") -> Dict[str, float]:
    cfg = get_integrations(mask_secrets=False)["fyers"]
    app_id = (cfg.get("app_id") or "").strip()
    token = (cfg.get("access_token") or "").strip()
    if not app_id or not token or not symbols:
        return {}
    f_syms = ",".join(f"{exchange.upper()}:{s.upper()}-EQ" for s in symbols[:50])
    headers = {"Authorization": f"{app_id}:{token}"}
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            r = await client.get("https://api-t1.fyers.in/data/quotes", params={"symbols": f_syms}, headers=headers)
            doc = r.json()
        out: Dict[str, float] = {}
        ltp_cache: Dict[str, Dict[str, Any]] = {}
        for item in doc.get("d") or []:
            v = item.get("v") or {}
            n = item.get("n") or ""  # e.g. NSE:RELIANCE-EQ
            lp = v.get("lp")
            if ":" in n and lp is not None:
                clean_sym = n.split(":", 1)[1].replace("-EQ", "").upper()
                out[clean_sym] = float(lp)
                ltp_cache[f"{exchange.upper()}:{clean_sym}"] = {
                    "last_price": float(lp),
                    "prev_close": float(v.get("prev_close_price") or 0) or None,
                }
        if ltp_cache:
            BROKER_CACHE_DIR.mkdir(parents=True, exist_ok=True)
            (BROKER_CACHE_DIR / "ltp.json").write_text(json.dumps(ltp_cache, indent=2), encoding="utf-8")
        return out
    except Exception:
        return {}


# ---------------------------------------------------------------------------
# 2. Zerodha Kite Connect / Kite Personal Adapter (Orders + Portfolio + Optional Data)
# ---------------------------------------------------------------------------

def _kite_headers() -> Optional[Dict[str, str]]:
    cfg = get_integrations(mask_secrets=False)["kite"]
    api_key = (cfg.get("api_key") or "").strip()
    access_token = (cfg.get("access_token") or "").strip()
    if not api_key or not access_token:
        return None
    return {
        "X-Kite-Version": "3",
        "Authorization": f"token {api_key}:{access_token}",
    }


async def place_kite_order_live(order_ticket: Dict[str, Any]) -> Dict[str, Any]:
    """Execute a risk-approved order on Zerodha Kite Connect (works on ₹0 Kite Personal!)."""
    headers = _kite_headers()
    if not headers:
        return {
            "ok": False,
            "error": "Zerodha Kite API Key & Access Token are not configured in Settings.",
        }
    variety = order_ticket.get("variety", "regular")
    form_data = {
        "exchange": order_ticket.get("exchange", "NSE"),
        "tradingsymbol": order_ticket["tradingsymbol"],
        "transaction_type": order_ticket["transaction_type"],
        "quantity": str(int(order_ticket["quantity"])),
        "product": order_ticket.get("product", "MIS"),
        "order_type": order_ticket.get("order_type", "MARKET"),
        "validity": order_ticket.get("validity", "DAY"),
    }
    if order_ticket.get("price") is not None:
        form_data["price"] = str(order_ticket["price"])
    if order_ticket.get("trigger_price") is not None:
        form_data["trigger_price"] = str(order_ticket["trigger_price"])
    if order_ticket.get("tag"):
        form_data["tag"] = str(order_ticket["tag"])[:20]

    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.post(
                f"https://api.kite.trade/orders/{variety}",
                data=form_data,
                headers=headers,
            )
            body = resp.json()
        if resp.status_code == 200 and body.get("status") == "success":
            return {
                "ok": True,
                "order_id": (body.get("data") or {}).get("order_id"),
                "raw": body,
            }
        return {
            "ok": False,
            "error": body.get("message") or f"Kite HTTP {resp.status_code}",
            "error_type": body.get("error_type"),
        }
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


async def fetch_kite_positions_and_margins() -> Optional[Dict[str, Any]]:
    """Works on Free Kite Personal (₹0/month): fetches live Zerodha margins & net positions."""
    headers = _kite_headers()
    if not headers:
        return None
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            m_resp, p_resp = await client.get("https://api.kite.trade/user/margins", headers=headers), await client.get(
                "https://api.kite.trade/portfolio/positions", headers=headers
            )
            margins = m_resp.json()
            positions = p_resp.json()
        if margins.get("status") == "success":
            eq = (margins.get("data") or {}).get("equity") or {}
            avail_cash = float((eq.get("available") or {}).get("live_balance") or eq.get("net") or 0)
            net_pos = (positions.get("data") or {}).get("net") or []
            return {"available_cash": avail_cash, "positions": net_pos, "source": "kite_live"}
    except Exception:
        pass
    return None


# ---------------------------------------------------------------------------
# 3. Yahoo Finance + Replay Unified Candle Provider
# ---------------------------------------------------------------------------

def _infer_prev_close(candles: List[Dict[str, Any]], meta_prev: Optional[float] = None) -> Optional[float]:
    if not candles:
        return meta_prev
    latest_day = candles[-1]["ist"][:10]
    earlier = [c for c in candles if c["ist"][:10] < latest_day]
    if earlier:
        return float(earlier[-1]["close"])
    if meta_prev and meta_prev > 0:
        return float(meta_prev)
    return float(candles[0]["open"])


async def fetch_yahoo_candles(
    symbol: str,
    interval: str = "5m",
    range_str: str = "5d",
    exchange: str = "NSE",
) -> Optional[Dict[str, Any]]:
    suffix = ".BO" if exchange.upper() == "BSE" else ".NS"
    ysym = symbol if symbol.startswith("^") or "=" in symbol else f"{symbol.upper()}{suffix}"
    encoded = urllib.parse.quote(ysym, safe="")
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{encoded}"
    params = {"interval": interval, "range": range_str, "includePrePost": "false"}
    headers = {"User-Agent": USER_AGENT}
    try:
        async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as client:
            resp = await client.get(url, params=params, headers=headers)
            if resp.status_code != 200:
                return None
            doc = resp.json()
        parsed = _extract_single_yahoo_chart(doc)
        candles = parsed["candles"]
        if not candles:
            return None
        meta = parsed["meta"]
        prev_close = _infer_prev_close(
            candles, meta.get("chartPreviousClose") or meta.get("previousClose")
        )
        return {
            "symbol": symbol.upper(),
            "exchange": exchange.upper(),
            "interval": interval,
            "source": "yahoo_finance",
            "prev_close": prev_close,
            "candles": candles,
            "meta": meta,
        }
    except Exception:
        return None


def get_replay_candles(
    symbol: str,
    replay_clock: str = "2026-10-19 10:15",
    interval: str = "5m",
) -> Optional[Dict[str, Any]]:
    """Return realistic bar-by-bar sliced candles up to `replay_clock` from real NSE fixtures."""
    bundle = _load_offline_bundle()
    sym = symbol.upper()

    # For RELIANCE we even have 60 full 5-min sessions in RELIANCE-60d5m.json.gz!
    source_doc = None
    if sym == "RELIANCE" and _OFFLINE_RELIANCE_60D and _OFFLINE_RELIANCE_60D.get("candles"):
        source_doc = _OFFLINE_RELIANCE_60D
    elif sym in bundle:
        source_doc = bundle[sym]

    if not source_doc or not source_doc.get("candles"):
        return None

    try:
        cutoff_dt = dt.datetime.strptime(replay_clock.strip(), "%Y-%m-%d %H:%M").replace(tzinfo=IST)
    except ValueError:
        cutoff_dt = dt.datetime(2026, 10, 19, 10, 15, tzinfo=IST)
    cutoff_ts = int(cutoff_dt.timestamp())

    # Keep bars whose bar close (time + 300s for 5m) <= cutoff_ts, or up to cutoff_ts
    sliced = [c for c in source_doc["candles"] if c["time"] <= cutoff_ts]
    if not sliced:
        sliced = source_doc["candles"][:20]

    # Compute previous session close if available, else meta chartPreviousClose
    meta = source_doc.get("meta") or {}
    prev_close = _infer_prev_close(
        sliced, meta.get("chartPreviousClose") or meta.get("previousClose")
    )

    # Resample to 15m if requested
    if interval == "15m":
        sliced = _resample_candles(sliced, 900)

    return {
        "symbol": sym,
        "exchange": "NSE",
        "interval": interval,
        "source": f"replay_fixture ({replay_clock} IST)",
        "prev_close": prev_close,
        "candles": sliced[-240:],  # Keep chart snappy with recent sessions + full current day
        "meta": meta,
    }


def _resample_candles(candles: List[Dict[str, Any]], bucket_sec: int) -> List[Dict[str, Any]]:
    buckets: Dict[int, Dict[str, Any]] = {}
    for c in candles:
        # Align to IST 09:15 session start (09:15 IST = 33300s offset)
        dt_ist = dt.datetime.fromtimestamp(c["time"], IST)
        mins_since_915 = (dt_ist.hour * 60 + dt_ist.minute) - (9 * 60 + 15)
        slot_mins = (mins_since_915 // (bucket_sec // 60)) * (bucket_sec // 60)
        slot_dt = dt_ist.replace(hour=9, minute=15, second=0, microsecond=0) + dt.timedelta(minutes=slot_mins)
        b_ts = int(slot_dt.timestamp())
        if b_ts not in buckets:
            buckets[b_ts] = {
                "time": b_ts,
                "ist": slot_dt.strftime("%Y-%m-%d %H:%M"),
                "open": c["open"],
                "high": c["high"],
                "low": c["low"],
                "close": c["close"],
                "volume": c["volume"],
            }
        else:
            b = buckets[b_ts]
            b["high"] = max(b["high"], c["high"])
            b["low"] = min(b["low"], c["low"])
            b["close"] = c["close"]
            b["volume"] += c["volume"]
    return [buckets[k] for k in sorted(buckets)]


async def get_unified_candles(
    symbol: str,
    interval: str = "5m",
    mode: Optional[str] = None,
    replay_clock: Optional[str] = None,
) -> Dict[str, Any]:
    """Smart router: Replay mode -> Fyers v3 (if configured) -> Yahoo Finance -> Replay fallback."""
    integ = get_integrations(mask_secrets=False)
    active_mode = mode or integ.get("mode", "replay")
    clock = replay_clock or integ.get("replay_clock", "2026-10-19 10:15")

    if active_mode == "replay":
        rep = get_replay_candles(symbol, replay_clock=clock, interval=interval)
        if rep:
            return rep

    provider_pref = integ.get("data_provider", "auto")
    if provider_pref in ("auto", "fyers"):
        fyers_res = await fetch_fyers_candles(symbol, interval=interval)
        if fyers_res:
            return fyers_res

    range_map = {"1m": "2d", "5m": "5d", "15m": "10d", "1d": "3mo"}
    yahoo_res = await fetch_yahoo_candles(
        symbol, interval=interval, range_str=range_map.get(interval, "5d")
    )
    if yahoo_res:
        return yahoo_res

    # Final resilient fallback to offline fixture so UI never breaks offline
    rep = get_replay_candles(symbol, replay_clock=clock, interval=interval)
    if rep:
        rep["source"] = "offline_fallback"
        return rep

    return {
        "symbol": symbol.upper(),
        "exchange": "NSE",
        "interval": interval,
        "source": "unavailable",
        "prev_close": None,
        "candles": [],
    }


async def fetch_nse_preopen_live() -> Optional[List[Dict[str, Any]]]:
    """Fetch live NSE Pre-Open NIFTY market data (09:00-09:10 IST) with cookie warm-up."""
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9",
        "Referer": "https://www.nseindia.com/market-data/pre-open-market-cm-and-emerge-market",
    }
    try:
        async with httpx.AsyncClient(timeout=8.0, follow_redirects=True, headers=headers) as client:
            await client.get("https://www.nseindia.com")
            resp = await client.get("https://www.nseindia.com/api/market-data-pre-open?key=NIFTY")
            if resp.status_code != 200:
                return None
            doc = resp.json()
        rows = []
        for item in doc.get("data") or []:
            m = item.get("metadata") or {}
            sym = (m.get("symbol") or "").upper()
            if sym:
                rows.append(
                    {
                        "symbol": sym,
                        "iep": float(m.get("iep") or m.get("lastPrice") or 0),
                        "pChange": float(m.get("pChange") or 0),
                        "finalQuantity": int(m.get("finalQuantity") or 0),
                        "totalTurnover": float(m.get("totalTurnover") or 0),
                    }
                )
        return rows if rows else None
    except Exception:
        return None
