"""Unattended Zerodha Kite Auto-Pilot Execution Daemon & OAuth Session Manager.

Handles the full lifecycle of autonomous NSE Cash Equity MIS trading (Long & Short):
1. Zerodha Kite OAuth v3 Login & `request_token` -> daily `access_token` checksum exchange.
2. Live & Paper Multi-Strategy Scanning across liquid NIFTY 50 universe.
3. Exchange-Side Protective Stop-Loss (`SL`) placement immediately upon entry fill.
4. Automated +1.0R Breakeven+Charges stop modification (`PUT /orders/regular/{sl_id}`).
5. Automated +1.5R Dynamic Trailing Stop modification on Zerodha Kite.
6. Orphan-Order Prevention: Cancels resting `SL` order before Target / Time / Kill-Switch exit.
7. Mandatory 15:00 IST (CAS) / 15:10 IST (Non-CAS) EOD Auto-Squareoff (saves ₹59 Zerodha penalty).
8. Hard -2% Daily Drawdown Kill-Switch + 1-Click `PANIC FLATTEN ALL` emergency halt.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import hashlib
import json
import urllib.parse
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

from .config_store import TRADER_DIR, get_integrations, load_nifty_metadata, save_integrations
from .providers import (
    IST,
    _kite_headers,
    _load_offline_bundle,
    fetch_fyers_quotes,
    fetch_kite_positions_and_margins,
    get_unified_candles,
)

# Below this usable Zerodha cash, 1%-risk sizing cannot beat the fixed round-trip fees
# (min brokerage + STT + stamp + GST), so the engine refuses to trade live.
MIN_LIVE_CASH_INR = 5000.0
from .risk_controller import (
    DEFAULT_RISK_PROFILE,
    compute_zerodha_mis_charges,
    merge_risk_profile,
    nse_tick_size,
    round_to_nse_tick,
    size_and_validate_signal,
)
from .strategy_engine import ALL_STRATEGIES, classify_market_regime, detect_signals_for_symbol

AUTOPILOT_STATE_FILE = TRADER_DIR / "autopilot_state.json"

# Liquid high-volume NIFTY 50 basket with tight bid-ask spreads (ideal for <₹50k MIS!)
LIQUID_UNIVERSE = [
    "RELIANCE",
    "TCS",
    "HDFCBANK",
    "ICICIBANK",
    "INFY",
    "SBIN",
    "BHARTIARTL",
    "AXISBANK",
    "KOTAKBANK",
    "LT",
    "ITC",
    "HCLTECH",
    "SUNPHARMA",
    "TATACONSUM",
    "TATASTEEL",
    "HINDALCO",
    "NTPC",
    "ONGC",
    "BEL",
    "TECHM",
    "TITAN",
    "M&M",
    "ADANIPORTS",
    "COALINDIA",
]


# ---------------------------------------------------------------------------
# Zerodha Kite OAuth v3 & Order Lifecycle REST Client (Works on ₹0 Kite Personal)
# ---------------------------------------------------------------------------

def get_kite_login_url() -> str:
    cfg = get_integrations(mask_secrets=False)["kite"]
    api_key = (cfg.get("api_key") or "").strip()
    if not api_key:
        raise ValueError("Save your Zerodha Kite API Key in Settings first.")
    return f"https://kite.zerodha.com/connect/login?v=3&api_key={urllib.parse.quote(api_key)}"


async def exchange_kite_request_token(request_token: str) -> Dict[str, Any]:
    cfg = get_integrations(mask_secrets=False)["kite"]
    api_key = (cfg.get("api_key") or "").strip()
    api_secret = (cfg.get("api_secret") or "").strip()
    if not api_key or not api_secret:
        return {"ok": False, "error": "Both Kite API Key and Kite API Secret are required for token exchange."}

    raw = f"{api_key}{request_token.strip()}{api_secret}"
    checksum = hashlib.sha256(raw.encode("utf-8")).hexdigest()
    headers = {"X-Kite-Version": "3"}
    data = {
        "api_key": api_key,
        "request_token": request_token.strip(),
        "checksum": checksum,
    }
    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.post("https://api.kite.trade/session/token", data=data, headers=headers)
            body = resp.json()
        if resp.status_code == 200 and body.get("status") == "success":
            token = (body.get("data") or {}).get("access_token", "")
            user_id = (body.get("data") or {}).get("user_id", "")
            save_integrations({"kite": {"access_token": token}})
            return {"ok": True, "user_id": user_id, "message": f"Zerodha Kite session active for {user_id}!"}
        return {"ok": False, "error": body.get("message") or f"Kite HTTP {resp.status_code}"}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


async def kite_place_mis_order(
    symbol: str,
    transaction_type: str,  # "BUY" | "SELL"
    qty: int,
    order_type: str = "MARKET",  # "MARKET" | "LIMIT" | "SL"
    price: Optional[float] = None,
    trigger_price: Optional[float] = None,
    tag: str = "thanvish_auto",
) -> Dict[str, Any]:
    headers = _kite_headers()
    if not headers:
        return {"ok": False, "error": "Kite API Key / Access Token missing."}
    form: Dict[str, str] = {
        "exchange": "NSE",
        "tradingsymbol": symbol.upper(),
        "transaction_type": transaction_type.upper(),
        "quantity": str(int(qty)),
        "product": "MIS",
        "order_type": order_type.upper(),
        "validity": "DAY",
        "tag": tag[:20],
    }
    if price is not None and order_type.upper() in ("LIMIT", "SL"):
        form["price"] = str(price)
    if trigger_price is not None and order_type.upper() in ("SL", "SL-M"):
        form["trigger_price"] = str(trigger_price)

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post("https://api.kite.trade/orders/regular", data=form, headers=headers)
            body = resp.json()
        if resp.status_code == 200 and body.get("status") == "success":
            return {"ok": True, "order_id": (body.get("data") or {}).get("order_id")}
        return {"ok": False, "error": body.get("message") or f"HTTP {resp.status_code}"}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


async def kite_modify_sl_order(
    order_id: str,
    qty: int,
    new_trigger: float,
    new_limit_price: float,
) -> Dict[str, Any]:
    headers = _kite_headers()
    if not headers:
        return {"ok": False, "error": "Kite headers missing."}
    form = {
        "order_type": "SL",
        "quantity": str(int(qty)),
        "trigger_price": str(new_trigger),
        "price": str(new_limit_price),
        "validity": "DAY",
    }
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.put(f"https://api.kite.trade/orders/regular/{order_id}", data=form, headers=headers)
            body = resp.json()
        if resp.status_code == 200 and body.get("status") == "success":
            return {"ok": True, "order_id": order_id}
        return {"ok": False, "error": body.get("message") or f"HTTP {resp.status_code}"}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


async def kite_cancel_order(order_id: str) -> Dict[str, Any]:
    headers = _kite_headers()
    if not headers or not order_id:
        return {"ok": False, "error": "Missing order_id or Kite headers."}
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.delete(f"https://api.kite.trade/orders/regular/{order_id}", headers=headers)
            body = resp.json()
        return {"ok": resp.status_code == 200 and body.get("status") == "success", "raw": body}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


async def kite_fetch_order_info(order_id: str) -> Optional[Dict[str, Any]]:
    headers = _kite_headers()
    if not headers or not order_id:
        return None
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.get(f"https://api.kite.trade/orders/{order_id}", headers=headers)
            body = resp.json()
        if resp.status_code == 200 and body.get("data"):
            # Kite returns chronological list of order states; last element is latest
            states = body["data"]
            return states[-1] if isinstance(states, list) and states else None
    except Exception:
        pass
    return None


# ---------------------------------------------------------------------------
# Autonomous Background Trading & Risk Daemon
# ---------------------------------------------------------------------------

class AutoPilotDaemon:
    def __init__(self) -> None:
        self._task: Optional[asyncio.Task] = None
        self._lock = asyncio.Lock()
        self.state: Dict[str, Any] = self._load_or_init_state()

    def _default_state(self) -> Dict[str, Any]:
        today = dt.datetime.now(IST).date().isoformat()
        return {
            "running": False,
            "execution_mode": "live_paper",  # "live_paper" | "kite_live" | "replay_sim"
            "poll_seconds": 15,
            "session_date": today,
            "sim_clock": "2026-10-19 09:30",
            "risk_profile": dict(DEFAULT_RISK_PROFILE),
            "enabled_strategies": list(ALL_STRATEGIES),
            "watchlist": list(LIQUID_UNIVERSE),
            "regime": {
                "regime": "SCANNING",
                "breadth_above_vwap_pct": 50.0,
                "avg_choppiness": 50.0,
                "summary": "Waiting for first scan cycle.",
            },
            "day_state": {
                "realized_pnl_inr": 0.0,
                "unrealized_pnl_inr": 0.0,
                "total_charges_inr": 0.0,
                "trades_taken": 0,
                "wins": 0,
                "losses": 0,
                "consecutive_losses": 0,
                "kill_switch_triggered": False,
                "open_positions": {},
            },
            "closed_trades": [],
            "latest_signals": [],
            "audit_log": [],
            "last_heartbeat_ist": None,
        }

    def _load_or_init_state(self) -> Dict[str, Any]:
        st = self._default_state()
        if AUTOPILOT_STATE_FILE.exists():
            try:
                saved = json.loads(AUTOPILOT_STATE_FILE.read_text(encoding="utf-8"))
                st.update({k: v for k, v in saved.items() if k != "running"})
                st["risk_profile"] = merge_risk_profile(saved.get("risk_profile"))
            except Exception:
                pass
        st["running"] = False  # Always start disarmed on fresh process boot for safety
        return st

    def save(self) -> None:
        AUTOPILOT_STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = AUTOPILOT_STATE_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.state, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        tmp.replace(AUTOPILOT_STATE_FILE)

    def log_event(self, level: str, message: str) -> None:
        stamp = dt.datetime.now(IST).strftime("%H:%M:%S")
        entry = {"time": stamp, "level": level, "message": message}
        self.state.setdefault("audit_log", []).insert(0, entry)
        self.state["audit_log"] = self.state["audit_log"][:80]

    def update_config(
        self,
        execution_mode: Optional[str] = None,
        risk_profile: Optional[Dict[str, Any]] = None,
        enabled_strategies: Optional[List[str]] = None,
        poll_seconds: Optional[int] = None,
    ) -> Dict[str, Any]:
        if execution_mode in ("live_paper", "kite_live", "replay_sim"):
            self.state["execution_mode"] = execution_mode
        if risk_profile:
            self.state["risk_profile"] = merge_risk_profile({**self.state["risk_profile"], **risk_profile})
        if enabled_strategies:
            valid = [s for s in enabled_strategies if s in ALL_STRATEGIES]
            if valid:
                self.state["enabled_strategies"] = valid
        if poll_seconds and 5 <= int(poll_seconds) <= 120:
            self.state["poll_seconds"] = int(poll_seconds)
        self.save()
        return self.get_public_state()

    async def start(self, execution_mode: Optional[str] = None) -> Dict[str, Any]:
        if execution_mode:
            self.state["execution_mode"] = execution_mode

        # Hard pre-flight credential verification before allowing live Zerodha Kite orders!
        if self.state["execution_mode"] == "kite_live":
            headers = _kite_headers()
            if not headers:
                return {
                    "ok": False,
                    "error": "Cannot start KITE LIVE Auto-Pilot: Zerodha Kite API Key & Daily Access Token are not connected. Authenticate in Settings first (or run in Live Paper mode).",
                }
            # Verify token is valid right now on Zerodha Kite
            try:
                async with httpx.AsyncClient(timeout=8.0) as client:
                    r = await client.get("https://api.kite.trade/user/margins", headers=headers)
                    doc = r.json()
                if r.status_code != 200 or doc.get("status") != "success":
                    return {
                        "ok": False,
                        "error": f"Zerodha Kite session rejected ({doc.get('message', 'expired token')}). Re-login via Settings -> Login with Zerodha Kite.",
                    }
            except Exception as exc:
                return {"ok": False, "error": f"Could not reach Zerodha Kite API: {exc}"}

            # Funds guard: refuse to arm live trading without real, usable margin
            acct = await fetch_kite_positions_and_margins()
            cash = float((acct or {}).get("available_cash", 0.0))
            if cash < MIN_LIVE_CASH_INR:
                return {
                    "ok": False,
                    "error": (
                        f"Cannot arm KITE LIVE: Zerodha available cash is Rs {cash:,.2f} "
                        f"(minimum Rs {MIN_LIVE_CASH_INR:,.0f} needed for fee-viable sizing). "
                        "Add funds in Zerodha, or run LIVE PAPER mode."
                    ),
                }

        # Reset daily counters automatically if date rolled over in live mode
        today = dt.datetime.now(IST).date().isoformat()
        if self.state["execution_mode"] != "replay_sim" and self.state.get("session_date") != today:
            self.reset_day(new_date=today)

        if self.state["running"] and self._task and not self._task.done():
            return {"ok": True, "state": self.get_public_state()}

        self.state["running"] = True
        self.log_event("INFO", f"Auto-Pilot STARTED in [{self.state['execution_mode'].upper()}] mode.")
        self.save()
        self._task = asyncio.create_task(self._run_loop())
        return {"ok": True, "state": self.get_public_state()}

    async def stop(self) -> Dict[str, Any]:
        self.state["running"] = False
        if self._task and not self._task.done():
            self._task.cancel()
        self.log_event("WARN", "Auto-Pilot PAUSED by user (existing positions remain tracked).")
        self.save()
        return {"ok": True, "state": self.get_public_state()}

    def reset_day(self, new_date: Optional[str] = None) -> Dict[str, Any]:
        d = new_date or dt.datetime.now(IST).date().isoformat()
        self.state["session_date"] = d
        self.state["sim_clock"] = "2026-10-19 09:30"
        self.state["day_state"] = {
            "realized_pnl_inr": 0.0,
            "unrealized_pnl_inr": 0.0,
            "total_charges_inr": 0.0,
            "trades_taken": 0,
            "wins": 0,
            "losses": 0,
            "consecutive_losses": 0,
            "kill_switch_triggered": False,
            "open_positions": {},
        }
        self.state["closed_trades"] = []
        self.log_event("INFO", f"Session counters & Kill-Switch reset for {d}.")
        self.save()
        return self.get_public_state()

    async def panic_flatten_all(self, reason: str = "MANUAL_PANIC_BUTTON") -> Dict[str, Any]:
        """Emergency Kill-Switch: stops daemon, cancels all Kite SL legs, flattens all open MIS positions, and locks day."""
        self.state["running"] = False
        if self._task and not self._task.done():
            self._task.cancel()

        async with self._lock:
            dstate = self.state["day_state"]
            dstate["kill_switch_triggered"] = True
            open_pos = dstate.get("open_positions") or {}
            for sym in list(open_pos.keys()):
                pos = open_pos[sym]
                ltp = float(pos.get("last_price") or pos["entry"])
                await self._close_position(sym, pos, ltp, reason)

            self.log_event("CRITICAL", f"KILL-SWITCH ENGAGED ({reason}): All positions flattened & trading locked.")
            self.save()
        return {"ok": True, "state": self.get_public_state()}

    async def _run_loop(self) -> None:
        while self.state.get("running"):
            try:
                await self.step_cycle()
            except asyncio.CancelledError:
                break
            except Exception as exc:
                self.log_event("ERROR", f"Cycle error: {exc}")
                self.save()

            wait_s = 2 if self.state["execution_mode"] == "replay_sim" else int(self.state.get("poll_seconds", 15))
            await asyncio.sleep(wait_s)

    async def step_cycle(self) -> Dict[str, Any]:
        """Execute a single atomic scan + position-management + risk-check heartbeat."""
        async with self._lock:
            exec_mode = self.state["execution_mode"]
            prof = merge_risk_profile(self.state["risk_profile"])
            dstate = self.state["day_state"]
            meta_map = load_nifty_metadata()

            # Determine active clock & fetch candles for universe
            if exec_mode == "replay_sim":
                cur_clock = self.state.get("sim_clock") or "2026-10-19 09:30"
                now_hhmm = cur_clock.split(" ")[1][:5]
                candle_map = self._fetch_replay_universe(cur_clock)
                # Advance sim clock by 5 minutes for next step
                dt_cur = dt.datetime.strptime(cur_clock, "%Y-%m-%d %H:%M")
                dt_next = dt_cur + dt.timedelta(minutes=5)
                if dt_next.strftime("%H:%M") > "15:15":
                    self.state["running"] = False
                    self.log_event("INFO", "Replay trading day completed at 15:15 IST.")
                else:
                    self.state["sim_clock"] = dt_next.strftime("%Y-%m-%d %H:%M")
            else:
                now_ist = dt.datetime.now(IST)
                now_hhmm = now_ist.strftime("%H:%M")
                candle_map = await self._fetch_live_universe()

            self.state["last_heartbeat_ist"] = f"{now_hhmm} IST ({exec_mode})"

            # 1. Manage all open positions (Live MTM, Breakeven +1R, Trailing Stop +1.5R, Target, 15:00 Flat-By)
            unrealized_sum = 0.0
            open_positions = dstate.get("open_positions") or {}
            for sym in list(open_positions.keys()):
                pos = open_positions[sym]
                candles = candle_map.get(sym) or []
                if not candles:
                    continue
                bar = candles[-1]
                ltp = float(bar["close"])
                pos["last_price"] = ltp
                is_long = pos["side"] == "LONG"
                qty = int(pos["qty"])

                gross_mtm = ((ltp - pos["entry"]) if is_long else (pos["entry"] - ltp)) * qty
                est_ch = compute_zerodha_mis_charges(pos["side"], pos["entry"], ltp, qty)["total"]
                net_mtm = round(gross_mtm - est_ch, 2)
                pos["unrealized_pnl_inr"] = net_mtm

                # In live Kite mode, also check if exchange-side SL order already filled on Kite!
                if exec_mode == "kite_live" and pos.get("kite_sl_order_id"):
                    sl_info = await kite_fetch_order_info(pos["kite_sl_order_id"])
                    if sl_info and sl_info.get("status") == "COMPLETE":
                        fill_p = float(sl_info.get("average_price") or pos["current_stop"])
                        await self._record_closed_position(sym, pos, fill_p, "KITE_EXCHANGE_SL_FILLED")
                        continue

                # Check Stop, Target, or Flat-By Time Cutoff
                hi_check = bar["high"] if exec_mode == "replay_sim" else ltp
                lo_check = bar["low"] if exec_mode == "replay_sim" else ltp

                if is_long and lo_check <= pos["current_stop"]:
                    await self._close_position(sym, pos, pos["current_stop"], "TRAILED_STOP" if pos.get("be_locked") else "STOP_LOSS")
                elif (not is_long) and hi_check >= pos["current_stop"]:
                    await self._close_position(sym, pos, pos["current_stop"], "TRAILED_STOP" if pos.get("be_locked") else "STOP_LOSS")
                elif is_long and hi_check >= pos["target"]:
                    await self._close_position(sym, pos, pos["target"], "TARGET_HIT")
                elif (not is_long) and lo_check <= pos["target"]:
                    await self._close_position(sym, pos, pos["target"], "TARGET_HIT")
                elif now_hhmm >= pos["flat_by"]:
                    await self._close_position(sym, pos, ltp, f"AUTO_SQUAREOFF_{pos['flat_by']}")
                else:
                    unrealized_sum += net_mtm
                    await self._maybe_upgrade_trailing_stop(sym, pos, hi_check, lo_check, exec_mode)

            dstate["unrealized_pnl_inr"] = round(unrealized_sum, 2)

            # 2. Check Daily Loss Circuit Breaker across Realized + Unrealized P&L!
            max_daily_loss = float(prof["capital_inr"]) * (float(prof["daily_loss_limit_pct"]) / 100.0)
            total_day_pnl = float(dstate["realized_pnl_inr"]) + float(dstate["unrealized_pnl_inr"])
            if not dstate["kill_switch_triggered"] and total_day_pnl <= -max_daily_loss:
                dstate["kill_switch_triggered"] = True
                self.log_event(
                    "CRITICAL",
                    f"DAILY LOSS CIRCUIT BREAKER HIT ({total_day_pnl:+.2f} ₹ <= -{max_daily_loss:.2f} ₹). Flattening all!",
                )
                for sym in list(open_positions.keys()):
                    p_obj = open_positions[sym]
                    await self._close_position(sym, p_obj, float(p_obj.get("last_price") or p_obj["entry"]), "DAILY_LOSS_KILL_SWITCH")
                self.save()
                return self.get_public_state()

            # 3. Classify Market Regime & Scan All 4 Strategies (Long & Short)
            regime_info = classify_market_regime(candle_map)
            self.state["regime"] = regime_info

            candidates: List[Dict[str, Any]] = []
            for sym, candles in candle_map.items():
                if sym in open_positions:
                    continue
                sigs = detect_signals_for_symbol(
                    sym,
                    candles,
                    regime_info=regime_info,
                    enabled_strategies=self.state.get("enabled_strategies"),
                )
                if sigs:
                    candidates.append(sigs[0])

            candidates.sort(key=lambda s: s["score"], reverse=True)
            self.state["latest_signals"] = candidates[:8]

            # 3b. Live mode: size against REAL Zerodha cash, never the configured capital alone
            entry_prof = prof
            if exec_mode == "kite_live":
                acct = await fetch_kite_positions_and_margins()
                live_cash = float((acct or {}).get("available_cash", 0.0))
                if live_cash < MIN_LIVE_CASH_INR:
                    if not self.state.get("_low_cash_warned"):
                        self.log_event(
                            "CRITICAL",
                            f"Zerodha cash Rs {live_cash:,.2f} < Rs {MIN_LIVE_CASH_INR:,.0f}: new entries disabled (exits still managed).",
                        )
                        self.state["_low_cash_warned"] = True
                    candidates = []
                else:
                    self.state["_low_cash_warned"] = False
                    entry_prof = dict(prof, capital_inr=min(float(prof["capital_inr"]), live_cash))

            # 4. Execute Top Qualified Signals if within window & risk gates pass
            if (
                not dstate["kill_switch_triggered"]
                and prof["no_entry_before"] <= now_hhmm <= prof["no_entry_after"]
                and dstate["trades_taken"] < int(prof["max_trades_per_day"])
                and len(open_positions) < int(prof["max_concurrent_positions"])
            ):
                for sig in candidates:
                    if len(open_positions) >= int(prof["max_concurrent_positions"]):
                        break
                    if dstate["trades_taken"] >= int(prof["max_trades_per_day"]):
                        break
                    if sig["score"] < 70:
                        continue

                    s_meta = meta_map.get(sig["symbol"], {})
                    sized = size_and_validate_signal(
                        symbol=sig["symbol"],
                        side=sig["side"],
                        entry_price=sig["entry"],
                        raw_stop=sig["stop"],
                        raw_target=sig["target"],
                        cas=bool(s_meta.get("cas", True)),
                        risk_profile=entry_prof,
                        day_state=dstate,
                        now_hhmm=now_hhmm,
                    )
                    if not sized.get("approved"):
                        continue

                    await self._open_position(sig, sized, exec_mode, now_hhmm)

            self.save()
            return self.get_public_state()

    async def _open_position(
        self,
        sig: Dict[str, Any],
        sized: Dict[str, Any],
        exec_mode: str,
        now_hhmm: str,
    ) -> None:
        sym = sized["symbol"]
        qty = sized["qty"]
        fill_price = sized["entry"]
        kite_entry_id = None
        kite_sl_id = None

        if exec_mode == "kite_live":
            # 1. Place Entry Order on Zerodha Kite MIS
            ent_res = await kite_place_mis_order(
                symbol=sym,
                transaction_type=sized["entry_transaction"],
                qty=qty,
                order_type="MARKET",
                tag="thanvish_ent",
            )
            if not ent_res.get("ok"):
                self.log_event("ERROR", f"Kite entry rejected for {sym}: {ent_res.get('error')}")
                return
            kite_entry_id = ent_res["order_id"]

            # Poll briefly for actual average fill price
            await asyncio.sleep(1.0)
            info = await kite_fetch_order_info(kite_entry_id)
            if info and info.get("status") == "REJECTED":
                self.log_event("ERROR", f"Kite rejected {sym} ({info.get('status_message')})")
                return
            if info and float(info.get("average_price") or 0) > 0:
                fill_price = float(info["average_price"])

            # 2. Immediately place Exchange-Side Protective Stop-Loss (`SL`) on Kite!
            sl_res = await kite_place_mis_order(
                symbol=sym,
                transaction_type=sized["exit_transaction"],
                qty=qty,
                order_type="SL",
                trigger_price=sized["stop"],
                price=sized["sl_order_limit_price"],
                tag="thanvish_sl",
            )
            if sl_res.get("ok"):
                kite_sl_id = sl_res["order_id"]
            else:
                self.log_event(
                    "CRITICAL",
                    f"Exchange SL placement failed on {sym} ({sl_res.get('error')}) — emergency flattening entry!",
                )
                await kite_place_mis_order(sym, sized["exit_transaction"], qty, "MARKET", tag="thanvish_emg")
                return
        else:
            # Realistic 1-tick adverse fill slippage in Paper / Sim mode
            t_sz = sized["tick"]
            fill_price = round_to_nse_tick(
                sized["entry"] + (t_sz if sized["side"] == "LONG" else -t_sz)
            )

        pos_record = {
            **sized,
            "entry": fill_price,
            "last_price": fill_price,
            "current_stop": sized["stop"],
            "be_locked": False,
            "strategy": sig["strategy"],
            "score": sig["score"],
            "rationale": sig["rationale"],
            "entry_time": now_hhmm,
            "unrealized_pnl_inr": -sized["charges_inr"],
            "kite_entry_order_id": kite_entry_id,
            "kite_sl_order_id": kite_sl_id,
        }
        self.state["day_state"]["open_positions"][sym] = pos_record
        self.state["day_state"]["trades_taken"] += 1
        self.log_event(
            "TRADE",
            f"ENTERED {sized['side']} {qty} {sym} @ ₹{fill_price:.2f} [{sig['strategy']}] | SL ₹{sized['stop']:.2f} | TGT ₹{sized['target']:.2f} | MaxRisk ₹{sized['net_max_loss_inr']:.0f}",
        )

    async def _maybe_upgrade_trailing_stop(
        self,
        sym: str,
        pos: Dict[str, Any],
        hi_check: float,
        lo_check: float,
        exec_mode: str,
    ) -> None:
        is_long = pos["side"] == "LONG"
        new_stop: Optional[float] = None
        reason_lbl = ""

        if is_long:
            if not pos.get("be_locked") and hi_check >= pos["one_r_trigger"]:
                if pos["breakeven_plus_stop"] > pos["current_stop"]:
                    new_stop = pos["breakeven_plus_stop"]
                    pos["be_locked"] = True
                    reason_lbl = "+1R Breakeven+Charges Lock"
            if hi_check >= pos["trail_r_trigger"]:
                cand = round_to_nse_tick(hi_check - pos["gross_risk_ps"] * 0.85, "down")
                if cand > (new_stop or pos["current_stop"]) + pos["tick"]:
                    new_stop = cand
                    pos["be_locked"] = True
                    reason_lbl = "Dynamic Trailing Stop"
        else:
            if not pos.get("be_locked") and lo_check <= pos["one_r_trigger"]:
                if pos["breakeven_plus_stop"] < pos["current_stop"]:
                    new_stop = pos["breakeven_plus_stop"]
                    pos["be_locked"] = True
                    reason_lbl = "+1R Breakeven+Charges Lock"
            if lo_check <= pos["trail_r_trigger"]:
                cand = round_to_nse_tick(lo_check + pos["gross_risk_ps"] * 0.85, "up")
                if cand < (new_stop or pos["current_stop"]) - pos["tick"]:
                    new_stop = cand
                    pos["be_locked"] = True
                    reason_lbl = "Dynamic Trailing Stop"

        if new_stop is not None and new_stop != pos["current_stop"]:
            old_stop = pos["current_stop"]
            pos["current_stop"] = new_stop
            if exec_mode == "kite_live" and pos.get("kite_sl_order_id"):
                buf = max(pos["tick"] * 3, new_stop * 0.004)
                lim = round_to_nse_tick(new_stop - buf if is_long else new_stop + buf, "down" if is_long else "up")
                await kite_modify_sl_order(pos["kite_sl_order_id"], pos["qty"], new_stop, lim)
            self.log_event("RISK", f"{sym} ({pos['side']}): Stop trailed ₹{old_stop:.2f} -> ₹{new_stop:.2f} ({reason_lbl}).")

    async def _close_position(
        self,
        sym: str,
        pos: Dict[str, Any],
        ref_exit_price: float,
        reason: str,
    ) -> None:
        exec_mode = self.state["execution_mode"]
        exit_fill = ref_exit_price

        if exec_mode == "kite_live":
            # 1. Cancel resting Exchange SL order first so it can NEVER double-fill!
            if pos.get("kite_sl_order_id"):
                await kite_cancel_order(pos["kite_sl_order_id"])
            # 2. Place MARKET flatten exit on Kite
            ex_res = await kite_place_mis_order(
                symbol=sym,
                transaction_type=pos["exit_transaction"],
                qty=pos["qty"],
                order_type="MARKET",
                tag="thanvish_ext",
            )
            if ex_res.get("ok"):
                await asyncio.sleep(0.8)
                info = await kite_fetch_order_info(ex_res["order_id"])
                if info and float(info.get("average_price") or 0) > 0:
                    exit_fill = float(info["average_price"])
        else:
            # 1-tick realistic adverse slippage on market/stop exits
            if reason != "TARGET_HIT":
                t_sz = pos["tick"]
                exit_fill = round_to_nse_tick(
                    ref_exit_price - t_sz if pos["side"] == "LONG" else ref_exit_price + t_sz
                )

        await self._record_closed_position(sym, pos, exit_fill, reason)

    async def _record_closed_position(
        self,
        sym: str,
        pos: Dict[str, Any],
        exit_fill: float,
        reason: str,
    ) -> None:
        is_long = pos["side"] == "LONG"
        qty = int(pos["qty"])
        gross_pnl = ((exit_fill - pos["entry"]) if is_long else (pos["entry"] - exit_fill)) * qty
        ch = compute_zerodha_mis_charges(pos["side"], pos["entry"], exit_fill, qty)
        net_pnl = round(gross_pnl - ch["total"], 2)

        dstate = self.state["day_state"]
        dstate["realized_pnl_inr"] = round(float(dstate["realized_pnl_inr"]) + net_pnl, 2)
        dstate["total_charges_inr"] = round(float(dstate.get("total_charges_inr", 0.0)) + ch["total"], 2)
        if net_pnl >= 0:
            dstate["wins"] = int(dstate.get("wins", 0)) + 1
            dstate["consecutive_losses"] = 0
        else:
            dstate["losses"] = int(dstate.get("losses", 0)) + 1
            dstate["consecutive_losses"] = int(dstate.get("consecutive_losses", 0)) + 1

        now_lbl = (
            self.state.get("sim_clock", "").split(" ")[-1]
            if self.state["execution_mode"] == "replay_sim"
            else dt.datetime.now(IST).strftime("%H:%M")
        )
        trade_rec = {
            "symbol": sym,
            "side": pos["side"],
            "strategy": pos["strategy"],
            "qty": qty,
            "entry": pos["entry"],
            "exit": round(exit_fill, 2),
            "entry_time": pos["entry_time"],
            "exit_time": now_lbl,
            "gross_pnl_inr": round(gross_pnl, 2),
            "charges_inr": ch["total"],
            "net_pnl_inr": net_pnl,
            "reason": reason,
        }
        self.state.setdefault("closed_trades", []).insert(0, trade_rec)
        dstate.get("open_positions", {}).pop(sym, None)
        self.log_event(
            "EXIT",
            f"CLOSED {pos['side']} {qty} {sym} @ ₹{exit_fill:.2f} ({reason}) | Net PnL: {'+' if net_pnl >= 0 else ''}₹{net_pnl:.2f} (Charges ₹{ch['total']:.2f})",
        )

    def _fetch_replay_universe(self, sim_clock: str) -> Dict[str, List[Dict[str, Any]]]:
        bundle = _load_offline_bundle()
        try:
            cutoff_ts = int(dt.datetime.strptime(sim_clock, "%Y-%m-%d %H:%M").replace(tzinfo=IST).timestamp())
        except ValueError:
            cutoff_ts = int(dt.datetime(2026, 10, 19, 10, 15, tzinfo=IST).timestamp())
        out: Dict[str, List[Dict[str, Any]]] = {}
        for sym in self.state.get("watchlist", LIQUID_UNIVERSE):
            doc = bundle.get(sym)
            if doc and doc.get("candles"):
                sliced = [c for c in doc["candles"] if c["time"] <= cutoff_ts]
                if len(sliced) >= 4:
                    out[sym] = sliced
        return out

    async def _fetch_live_universe(self) -> Dict[str, List[Dict[str, Any]]]:
        watch = self.state.get("watchlist", LIQUID_UNIVERSE)[:16]
        await fetch_fyers_quotes(watch)
        sem = asyncio.Semaphore(6)

        async def _one(s: str) -> tuple[str, List[Dict[str, Any]]]:
            async with sem:
                doc = await get_unified_candles(s, interval="5m", mode="live")
                return s, (doc.get("candles") or [])

        results = await asyncio.gather(*[_one(s) for s in watch], return_exceptions=True)
        out: Dict[str, List[Dict[str, Any]]] = {}
        for item in results:
            if isinstance(item, tuple) and len(item[1]) >= 8:
                out[item[0]] = item[1]
        return out

    def get_public_state(self) -> Dict[str, Any]:
        prof = merge_risk_profile(self.state["risk_profile"])
        dstate = self.state["day_state"]
        max_day_loss = round(float(prof["capital_inr"]) * (float(prof["daily_loss_limit_pct"]) / 100.0), 2)
        net_day_pnl = round(float(dstate["realized_pnl_inr"]) + float(dstate["unrealized_pnl_inr"]), 2)
        return {
            **self.state,
            "computed": {
                "max_daily_loss_inr": max_day_loss,
                "max_trade_risk_inr": round(float(prof["capital_inr"]) * (float(prof["risk_per_trade_pct"]) / 100.0), 2),
                "buying_power_inr": round(float(prof["capital_inr"]) * float(prof["max_leverage"]), 2),
                "net_day_pnl_inr": net_day_pnl,
                "open_positions_list": list((dstate.get("open_positions") or {}).values()),
            },
        }


autopilot_daemon = AutoPilotDaemon()
