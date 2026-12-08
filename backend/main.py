"""FastAPI Application Server for Thanvish x India Day Trader Terminal + Unattended Kite Auto-Pilot."""

from __future__ import annotations

import asyncio
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

from .config_store import (
    ensure_workspace,
    get_integrations,
    get_trading_config,
    load_nifty_metadata,
    save_integrations,
    save_trading_config,
)
from .kite_autopilot import (
    LIQUID_UNIVERSE,
    autopilot_daemon,
    exchange_kite_request_token,
    get_kite_login_url,
)
from .providers import (
    _OFFLINE_RELIANCE_60D,
    _load_offline_bundle,
    build_fyers_auth_url,
    exchange_fyers_auth_code,
    fetch_fyers_quotes,
    fetch_kite_positions_and_margins,
    get_unified_candles,
    place_kite_order_live,
)
from .quant_validator import build_premarket_briefing, validate_trade_setup
from .skill_bridge import (
    build_trade_pipeline,
    execute_paper_or_broker_order,
    fetch_symbol_intel,
    flatten_symbol_position,
    get_market_clock,
    get_portfolio,
    scan_market_orb,
)
from .strategy_engine import ALL_STRATEGIES, run_walkforward_backtest

ensure_workspace()

app = FastAPI(
    title="Thanvish x India Day Trader Terminal & Kite Auto-Pilot API",
    version="2.0.0",
    description="Automated NSE Pre-Market Funnel, Fixed-Scale Charts, SMC AI Validator, Multi-Strategy Long/Short Auto-Pilot & Risk Engine",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class SettingsPayload(BaseModel):
    integrations: Optional[Dict[str, Any]] = None
    trading_config: Optional[Dict[str, Any]] = None


class TradePlanRequest(BaseModel):
    symbol: str
    entry_price: float
    stop_rule: str = "or-mid"
    target_rule: str = "2R"
    or_high: Optional[float] = None
    or_low: Optional[float] = None
    prev_close: Optional[float] = None
    budget_inr: Optional[float] = None
    mode: Optional[str] = None
    replay_clock: Optional[str] = None
    run_timemachine: bool = True


class ExecuteOrderRequest(BaseModel):
    index: int = 1
    confirmation: str
    fill_price: Optional[float] = None
    route_live_kite: bool = False
    kite_ticket: Optional[Dict[str, Any]] = None
    mode: Optional[str] = None
    replay_clock: Optional[str] = None


class FlattenRequest(BaseModel):
    symbol: str
    exit_price: float
    mode: Optional[str] = None
    replay_clock: Optional[str] = None


class FyersTokenExchangeRequest(BaseModel):
    auth_code: str


class KiteTokenExchangeRequest(BaseModel):
    request_token: str


class AutoPilotConfigRequest(BaseModel):
    execution_mode: Optional[str] = None
    risk_profile: Optional[Dict[str, Any]] = None
    enabled_strategies: Optional[List[str]] = None
    poll_seconds: Optional[int] = None


class AutoPilotStartRequest(BaseModel):
    execution_mode: Optional[str] = None


class BacktestRequest(BaseModel):
    dataset: str = "live_recent"  # "live_recent" | "reliance_60d" | "nifty50_oct19"
    capital_inr: float = 30000.0
    max_leverage: float = 2.0
    risk_per_trade_pct: float = 1.0
    daily_loss_limit_pct: float = 2.0
    enabled_strategies: Optional[List[str]] = None


@app.get("/api/status")
async def api_status(
    mode: Optional[str] = Query(None),
    replay_clock: Optional[str] = Query(None),
) -> Dict[str, Any]:
    integ = get_integrations(mask_secrets=True)
    cfg = get_trading_config()
    clock = get_market_clock(mode=mode, replay_clock=replay_clock)
    pf = get_portfolio()
    kite_live = await fetch_kite_positions_and_margins()
    return {
        "ok": True,
        "clock": clock,
        "integrations": integ,
        "trading_config": cfg,
        "portfolio": pf,
        "kite_account": kite_live,
        "autopilot": autopilot_daemon.get_public_state(),
    }


@app.post("/api/settings")
async def api_update_settings(payload: SettingsPayload) -> Dict[str, Any]:
    integ = get_integrations(mask_secrets=True)
    cfg = get_trading_config()
    if payload.integrations:
        integ = save_integrations(payload.integrations)
    if payload.trading_config:
        cfg = save_trading_config(payload.trading_config)
    return {"ok": True, "integrations": integ, "trading_config": cfg}


@app.get("/api/universe")
async def api_universe() -> Dict[str, Any]:
    meta = load_nifty_metadata()
    n50 = sorted([v for v in meta.values() if v.get("nifty50")], key=lambda x: x["symbol"])
    return {"count": len(meta), "nifty50": n50}


@app.get("/api/premarket")
async def api_premarket(
    mode: Optional[str] = Query(None),
    replay_clock: Optional[str] = Query(None),
) -> Dict[str, Any]:
    return await build_premarket_briefing(mode=mode, replay_clock=replay_clock)


@app.get("/api/scanner/orb")
async def api_scanner_orb(
    index: str = Query("nifty50"),
    or_minutes: int = Query(15),
    mode: Optional[str] = Query(None),
    replay_clock: Optional[str] = Query(None),
) -> Dict[str, Any]:
    meta = load_nifty_metadata()
    if (mode or get_integrations().get("mode")) == "live":
        syms = [s for s, v in meta.items() if v.get("nifty50")]
        await fetch_fyers_quotes(syms)
    res = scan_market_orb(index=index, or_minutes=or_minutes, mode=mode, replay_clock=replay_clock)
    for h in res.get("hits") or []:
        sym = h.get("symbol", "").upper()
        info = meta.get(sym, {})
        h["industry"] = info.get("industry", "NSE Equity")
        h["nifty50"] = bool(info.get("nifty50", True))
        h["cas"] = info.get("cas", h.get("cas", True))
        h["fixed_scale_pct"] = 10 if h["nifty50"] else 20
    return res


@app.get("/api/chart/{symbol}")
async def api_chart_and_validation(
    symbol: str,
    interval: str = Query("5m"),
    mode: Optional[str] = Query(None),
    replay_clock: Optional[str] = Query(None),
    ask_llm: bool = Query(False),
) -> Dict[str, Any]:
    res = await validate_trade_setup(
        symbol=symbol,
        interval=interval,
        mode=mode,
        replay_clock=replay_clock,
        ask_llm=ask_llm,
    )
    if not res.get("ok"):
        raise HTTPException(status_code=404, detail=res.get("error", "No chart data"))
    return res


@app.post("/api/trade/plan")
async def api_trade_plan(req: TradePlanRequest) -> Dict[str, Any]:
    return build_trade_pipeline(
        symbol=req.symbol,
        entry_price=req.entry_price,
        stop_rule=req.stop_rule,
        target_rule=req.target_rule,
        or_high=req.or_high,
        or_low=req.or_low,
        prev_close=req.prev_close,
        budget_inr=req.budget_inr,
        mode=req.mode,
        replay_clock=req.replay_clock,
        run_timemachine=req.run_timemachine,
    )


@app.post("/api/trade/execute")
async def api_trade_execute(req: ExecuteOrderRequest) -> Dict[str, Any]:
    if req.confirmation.strip().lower() not in ("yes", "approve", "confirm"):
        raise HTTPException(status_code=400, detail="Explicit 'yes' confirmation is required.")

    if req.route_live_kite and req.kite_ticket:
        kite_res = await place_kite_order_live(req.kite_ticket)
        if not kite_res.get("ok"):
            return kite_res
        local_res = execute_paper_or_broker_order(
            index=req.index,
            user_confirmation=req.confirmation,
            fill_price=req.fill_price,
            mode=req.mode,
            replay_clock=req.replay_clock,
        )
        return {
            "ok": True,
            "live_kite": True,
            "order_id": kite_res.get("order_id"),
            "message": f"Order routed to Zerodha Kite (ID: {kite_res.get('order_id')})",
            "portfolio": local_res.get("portfolio"),
        }

    return execute_paper_or_broker_order(
        index=req.index,
        user_confirmation=req.confirmation,
        fill_price=req.fill_price,
        mode=req.mode,
        replay_clock=req.replay_clock,
    )


@app.post("/api/trade/flatten")
async def api_trade_flatten(req: FlattenRequest) -> Dict[str, Any]:
    return flatten_symbol_position(
        symbol=req.symbol,
        exit_price=req.exit_price,
        mode=req.mode,
        replay_clock=req.replay_clock,
    )


@app.get("/api/intel/{symbol}")
async def api_symbol_intel(
    symbol: str,
    mode: Optional[str] = Query(None),
) -> Dict[str, Any]:
    return fetch_symbol_intel(symbol=symbol, mode=mode)


# ---------------------------------------------------------------------------
# Zerodha Kite & Fyers v3 OAuth Endpoints
# ---------------------------------------------------------------------------

@app.get("/api/auth/kite/login-url")
async def api_kite_login_url() -> Dict[str, Any]:
    try:
        return {"ok": True, "login_url": get_kite_login_url()}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/api/auth/kite/callback", response_class=HTMLResponse)
async def api_kite_oauth_callback(request_token: str = Query(""), status: str = Query("")) -> str:
    if status != "success" or not request_token:
        return "<html><body style='background:#060911;color:#f43f5e;font-family:sans-serif;padding:40px'><h2>Zerodha Login Cancelled or Missing request_token.</h2></body></html>"
    res = await exchange_kite_request_token(request_token)
    if res.get("ok"):
        return (
            "<html><body style='background:#060911;color:#10b981;font-family:sans-serif;padding:40px'>"
            f"<h2>✅ {res['message']}</h2>"
            "<p style='color:#94a3b8'>Your daily access_token is saved. Return to the Thanvish Auto-Pilot tab and start KITE LIVE.</p>"
            "</body></html>"
        )
    return (
        "<html><body style='background:#060911;color:#f43f5e;font-family:sans-serif;padding:40px'>"
        f"<h2>❌ Kite Token Exchange Failed: {res.get('error')}</h2></body></html>"
    )


@app.post("/api/auth/kite/exchange")
async def api_kite_exchange_manual(req: KiteTokenExchangeRequest) -> Dict[str, Any]:
    return await exchange_kite_request_token(req.request_token)


@app.get("/api/auth/fyers/url")
async def api_fyers_auth_url() -> Dict[str, Any]:
    fyers_cfg = get_integrations(mask_secrets=False)["fyers"]
    app_id = (fyers_cfg.get("app_id") or "").strip()
    redirect_uri = (fyers_cfg.get("redirect_uri") or "http://127.0.0.1:8000/api/auth/fyers/callback").strip()
    if not app_id:
        raise HTTPException(status_code=400, detail="Save your Fyers App ID in Settings first.")
    return {"ok": True, "auth_url": build_fyers_auth_url(app_id, redirect_uri)}


@app.get("/api/auth/fyers/callback", response_class=HTMLResponse)
async def api_fyers_oauth_callback(
    auth_code: str = Query(""),
    s: str = Query(""),
) -> str:
    if not auth_code:
        return (
            "<html><body style='background:#060911;color:#f43f5e;font-family:sans-serif;padding:40px'>"
            "<h2>❌ Fyers callback did not include auth_code.</h2></body></html>"
        )
    fyers_cfg = get_integrations(mask_secrets=False)["fyers"]
    res = await exchange_fyers_auth_code(
        fyers_cfg.get("app_id", ""),
        fyers_cfg.get("secret_id", ""),
        auth_code,
    )
    if res.get("s") == "ok" and res.get("access_token"):
        save_integrations({"fyers": {"access_token": res["access_token"]}})
        return (
            "<html><body style='background:#060911;color:#10b981;font-family:sans-serif;padding:40px'>"
            "<h2>✅ Fyers API v3 Connected & Access Token Saved!</h2>"
            "<p style='color:#94a3b8'>Live quotes and 1m/5m historical NSE candles are now active. You can close this tab and return to Thanvish.</p>"
            "</body></html>"
        )
    return (
        "<html><body style='background:#060911;color:#f43f5e;font-family:sans-serif;padding:40px'>"
        f"<h2>❌ Fyers Token Exchange Failed: {res.get('message') or res}</h2>"
        "<p style='color:#94a3b8'>Make sure both your Fyers App ID (e.g. ABCD12345-100) and Secret ID are saved in Settings before logging in.</p>"
        "</body></html>"
    )


@app.post("/api/auth/fyers/exchange")
async def api_fyers_exchange(req: FyersTokenExchangeRequest) -> Dict[str, Any]:
    fyers_cfg = get_integrations(mask_secrets=False)["fyers"]
    res = await exchange_fyers_auth_code(
        fyers_cfg.get("app_id", ""),
        fyers_cfg.get("secret_id", ""),
        req.auth_code,
    )
    if res.get("s") == "ok" and res.get("access_token"):
        save_integrations({"fyers": {"access_token": res["access_token"]}})
        return {"ok": True, "message": "Fyers API v3 access token saved!"}
    return {"ok": False, "error": res.get("message") or str(res)}


@app.get("/api/kite/mcp-config")
async def api_kite_mcp_config() -> Dict[str, Any]:
    return {
        "mcp_url": "https://mcp.kite.trade/mcp",
        "antigravity_or_claude_snippet": {"mcpServers": {"kite": {"url": "https://mcp.kite.trade/mcp"}}},
    }


# ---------------------------------------------------------------------------
# Unattended Auto-Pilot & Walk-Forward Backtester Endpoints
# ---------------------------------------------------------------------------

@app.get("/api/autopilot/status")
async def api_autopilot_status() -> Dict[str, Any]:
    return {"ok": True, "state": autopilot_daemon.get_public_state()}


@app.post("/api/autopilot/config")
async def api_autopilot_config(req: AutoPilotConfigRequest) -> Dict[str, Any]:
    state = autopilot_daemon.update_config(
        execution_mode=req.execution_mode,
        risk_profile=req.risk_profile,
        enabled_strategies=req.enabled_strategies,
        poll_seconds=req.poll_seconds,
    )
    return {"ok": True, "state": state}


@app.post("/api/autopilot/start")
async def api_autopilot_start(req: AutoPilotStartRequest) -> Dict[str, Any]:
    return await autopilot_daemon.start(execution_mode=req.execution_mode)


@app.post("/api/autopilot/stop")
async def api_autopilot_stop() -> Dict[str, Any]:
    return await autopilot_daemon.stop()


@app.post("/api/autopilot/step")
async def api_autopilot_step() -> Dict[str, Any]:
    state = await autopilot_daemon.step_cycle()
    return {"ok": True, "state": state}


@app.post("/api/autopilot/panic")
async def api_autopilot_panic() -> Dict[str, Any]:
    return await autopilot_daemon.panic_flatten_all(reason="USER_EMERGENCY_KILL_SWITCH")


@app.post("/api/autopilot/reset-day")
async def api_autopilot_reset_day() -> Dict[str, Any]:
    return {"ok": True, "state": autopilot_daemon.reset_day()}


@app.post("/api/backtest/run")
async def api_run_backtest(req: BacktestRequest) -> Dict[str, Any]:
    bundle = _load_offline_bundle()
    symbol_candles: Dict[str, List[Dict[str, Any]]] = {}

    if req.dataset == "reliance_60d":
        from . import providers as _prov

        _prov._load_offline_bundle()
        if _prov._OFFLINE_RELIANCE_60D and _prov._OFFLINE_RELIANCE_60D.get("candles"):
            symbol_candles["RELIANCE"] = _prov._OFFLINE_RELIANCE_60D["candles"]
    elif req.dataset == "nifty50_oct19":
        for sym in LIQUID_UNIVERSE:
            if sym in bundle and bundle[sym].get("candles"):
                symbol_candles[sym] = bundle[sym]["candles"]
    else:
        # "live_recent": Fetch recent multi-session 5m candles from Fyers/Yahoo across top 12 liquid stocks!
        top_syms = LIQUID_UNIVERSE[:12]
        sem = asyncio.Semaphore(6)

        async def _fetch_one(s: str):
            async with sem:
                doc = await get_unified_candles(s, interval="5m", mode="live")
                return s, (doc.get("candles") or [])

        fetched = await asyncio.gather(*[_fetch_one(s) for s in top_syms], return_exceptions=True)
        for item in fetched:
            if isinstance(item, tuple) and len(item[1]) >= 20:
                symbol_candles[item[0]] = item[1]
        # Fallback cleanly if offline
        if not symbol_candles:
            from . import providers as _prov

            if _prov._OFFLINE_RELIANCE_60D and _prov._OFFLINE_RELIANCE_60D.get("candles"):
                symbol_candles["RELIANCE"] = _prov._OFFLINE_RELIANCE_60D["candles"]

    prof = {
        "capital_inr": req.capital_inr,
        "max_leverage": req.max_leverage,
        "risk_per_trade_pct": req.risk_per_trade_pct,
        "daily_loss_limit_pct": req.daily_loss_limit_pct,
    }
    res = run_walkforward_backtest(
        symbol_candles=symbol_candles,
        risk_profile=prof,
        enabled_strategies=req.enabled_strategies or ALL_STRATEGIES,
    )
    return {"ok": True, "dataset": req.dataset, "symbols_count": len(symbol_candles), "report": res}
