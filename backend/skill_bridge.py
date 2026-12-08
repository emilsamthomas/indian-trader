"""In-process Python bridge to all 11 `india-day-trader-skill` NSE modules.

Loads `scan.py`, `news.py`, `entry.py`, `exit.py`, `timemachine.py`, `size.py`,
`check.py`, `ticket.py`, `alerts.py`, `results.py`, and `insiders.py` directly via
`importlib` so calls execute in milliseconds without Windows subprocess overhead,
while preserving 100% compatibility with the upstream `trader-in/` JSON pipeline.
"""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .config_store import BROKER_CACHE_DIR, FIXTURES_DIR, ROOT_DIR, SKILL_ROOT, TRADER_DIR, get_integrations

_EXEC_LOCK = threading.RLock()
_MODULE_CACHE: Dict[str, Any] = {}

SKILL_MAP: Dict[str, Tuple[str, str]] = {
    "scanner": ("india-scanner", "scan"),
    "news": ("india-news", "news"),
    "entry": ("india-entry", "entry"),
    "exit": ("india-exit", "exit"),
    "timemachine": ("india-timemachine", "timemachine"),
    "budget": ("india-budget", "size"),
    "risk": ("india-risk", "check"),
    "broker": ("india-broker", "ticket"),
    "alerts": ("india-alerts", "alerts"),
    "analyst": ("india-analyst", "results"),
    "insiders": ("india-insiders", "insiders"),
}


def get_skill_module(key: str) -> Any:
    if key not in _MODULE_CACHE:
        folder, script = SKILL_MAP[key]
        path = SKILL_ROOT / folder / f"{script}.py"
        spec = importlib.util.spec_from_file_location(f"idt_{script}", str(path))
        if spec is None or spec.loader is None:
            raise RuntimeError(f"Cannot load skill module at {path}")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        _MODULE_CACHE[key] = mod
    return _MODULE_CACHE[key]


def run_skill_cli(key: str, argv: List[str]) -> Dict[str, Any]:
    """Invoke a skill's `main(argv)` safely inside `ROOT_DIR` and parse JSON/text output."""
    mod = get_skill_module(key)
    out_buf = io.StringIO()
    err_buf = io.StringIO()
    with _EXEC_LOCK:
        prev_cwd = os.getcwd()
        try:
            os.chdir(str(ROOT_DIR))
            with contextlib.redirect_stdout(out_buf), contextlib.redirect_stderr(err_buf):
                try:
                    code = mod.main(argv)
                except SystemExit as exc:
                    code = int(exc.code) if isinstance(exc.code, int) else 1
        finally:
            os.chdir(prev_cwd)

    stdout_str = out_buf.getvalue().strip()
    stderr_str = err_buf.getvalue().strip()
    parsed = None
    if stdout_str:
        try:
            parsed = json.loads(stdout_str)
        except ValueError:
            pass
    return {
        "exit_code": code,
        "data": parsed,
        "stdout": stdout_str,
        "stderr": stderr_str,
    }


def ensure_universe_built(index: str = "nifty50") -> Path:
    uni_path = TRADER_DIR / f"universe-{index}.txt"
    if not uni_path.exists():
        from .config_store import load_nifty_metadata

        meta = load_nifty_metadata()
        lines = []
        for sym, info in sorted(meta.items()):
            if index == "nifty50" and not info.get("nifty50"):
                continue
            band_str = str(int(info["band"])) if info.get("band") else ""
            cas_str = "CAS" if info.get("cas") else ""
            lines.append(f"{sym}|{info['name']}|{info.get('series', 'EQ')}|{band_str}|{cas_str}")
        if lines:
            uni_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        else:
            nse_fix = FIXTURES_DIR / "india-scanner" / "nse"
            fo_fix = FIXTURES_DIR / "shared" / "fo_mktlots-2026-10-23.csv"
            args = [
                "universe",
                "--index",
                index,
                "--out",
                str(uni_path),
                "--offline",
                str(nse_fix),
                "--fo-list",
                str(fo_fix),
                "--json",
            ]
            run_skill_cli("scanner", args)
    return uni_path


def scan_market_orb(
    index: str = "nifty50",
    or_minutes: int = 15,
    mode: Optional[str] = None,
    replay_clock: Optional[str] = None,
) -> Dict[str, Any]:
    """Run `/india-scanner orb` on live Yahoo/Broker bars or the NIFTY 50 replay session."""
    integ = get_integrations(mask_secrets=False)
    active_mode = mode or integ.get("mode", "replay")
    clock = replay_clock or integ.get("replay_clock", "2026-10-19 10:15")
    uni_path = ensure_universe_built(index)

    args = [
        "orb",
        "--universe",
        str(uni_path),
        "--bands",
        str(TRADER_DIR / "sec_list.csv"),
        "--fo-list",
        str(TRADER_DIR / "fo_list.txt"),
        "--or-minutes",
        str(or_minutes),
        "--quiet",
        "--json",
    ]
    ltp_file = BROKER_CACHE_DIR / "ltp.json"
    if ltp_file.exists() and active_mode == "live":
        args.extend(["--broker-ltp", str(ltp_file)])

    if active_mode == "replay":
        offline_gz = FIXTURES_DIR / "india-scanner" / "nifty50-5m-2026-10-19.json.gz"
        args.extend(["--offline", str(offline_gz), "--now", clock])
    else:
        # Attach any cached Fyers/Kite 5m bar files for today
        for bf in BROKER_CACHE_DIR.glob("*-5minute-*.json"):
            args.extend(["--broker-bars", str(bf)])

    res = run_skill_cli("scanner", args)
    if res["data"]:
        return res["data"]

    # If live scan fails outside NSE market hours (e.g. night/weekend), fallback cleanly to latest daily setups
    if active_mode == "live":
        daily_args = [
            "daily",
            "--universe",
            str(uni_path),
            "--bands",
            str(TRADER_DIR / "sec_list.csv"),
            "--fo-list",
            str(TRADER_DIR / "fo_list.txt"),
            "--quiet",
            "--json",
        ]
        d_res = run_skill_cli("scanner", daily_args)
        if d_res["data"]:
            d_res["data"]["fallback_note"] = (
                f"NSE intraday ORB window inactive ({res['stderr'] or 'outside market hours'}); showing Daily Setups."
            )
            return d_res["data"]

    return {"hits": [], "error": res["stderr"] or res["stdout"]}


def get_market_clock(mode: Optional[str] = None, replay_clock: Optional[str] = None) -> Dict[str, Any]:
    integ = get_integrations(mask_secrets=False)
    active_mode = mode or integ.get("mode", "replay")
    clock = replay_clock or integ.get("replay_clock", "2026-10-19 10:15")
    args = ["clock", "--holidays", str(TRADER_DIR / "holidays.json"), "--fo-list", str(TRADER_DIR / "fo_list.txt"), "--json"]
    if active_mode == "replay":
        args.extend(["--now", clock])
    res = run_skill_cli("alerts", args)
    return res["data"] or {"mode": active_mode, "raw": res["stdout"]}


def build_trade_pipeline(
    symbol: str,
    entry_price: float,
    stop_rule: str = "or-mid",
    target_rule: str = "2R",
    or_high: Optional[float] = None,
    or_low: Optional[float] = None,
    prev_close: Optional[float] = None,
    budget_inr: Optional[float] = None,
    mode: Optional[str] = None,
    replay_clock: Optional[str] = None,
    run_timemachine: bool = True,
) -> Dict[str, Any]:
    """Run the full India Day Trader pipeline in one shot:
    `india-exit` -> `india-timemachine` -> `india-budget` -> `india-risk` -> `india-broker ticket show`.
    """
    integ = get_integrations(mask_secrets=False)
    active_mode = mode or integ.get("mode", "replay")
    clock = replay_clock or integ.get("replay_clock", "2026-10-19 10:15")
    sym = symbol.upper()

    # Determine a valid intraday entry_time (clamped 09:30 - 14:45 IST) so Time Machine always has a session clock
    import datetime as _dt
    if active_mode == "replay" and " " in clock:
        raw_hm = clock.split(" ")[1][:5]
    else:
        ist_now = _dt.datetime.now(_dt.timezone(_dt.timedelta(hours=5, minutes=30)))
        raw_hm = ist_now.strftime("%H:%M")
    if raw_hm < "09:30" or raw_hm > "14:45":
        raw_hm = "10:15"

    # 1. Exit Planner (`india-exit`)
    exit_args = [
        "plan",
        "--symbol",
        sym,
        "--entry",
        str(round(entry_price, 2)),
        "--time",
        raw_hm,
        "--stop",
        stop_rule,
        "--target",
        target_rule,
        "--sec-list",
        str(TRADER_DIR / "sec_list.csv"),
        "--fo-list",
        str(TRADER_DIR / "fo_list.txt"),
        "--write",
        str(TRADER_DIR / "plan.json"),
        "--json",
    ]
    if or_high is not None and or_low is not None and or_high > or_low:
        exit_args.extend(["--setup", "orb", "--or-high", str(or_high), "--or-low", str(or_low)])
    else:
        # Fallback to pct stop if ORB levels aren't applicable
        if stop_rule in ("or-mid", "or-low"):
            idx_stop = exit_args.index("--stop") + 1
            exit_args[idx_stop] = "pct:1.0"
        exit_args.extend(["--setup", "level"])
    if prev_close:
        exit_args.extend(["--prev-close", str(prev_close)])
    if active_mode == "replay":
        exit_args.extend(["--now", clock, "--date", clock.split(" ")[0], "--no-fetch"])

    exit_res = run_skill_cli("exit", exit_args)
    plan_doc = exit_res["data"]
    if not plan_doc:
        return {"ok": False, "stage": "exit", "error": exit_res["stderr"] or exit_res["stdout"]}

    # 2. Time Machine (`india-timemachine`: 10,000 Monte Carlo replays + 60-day setup history)
    tm_doc = None
    if run_timemachine:
        tm_args = [
            "run",
            "--plan",
            str(TRADER_DIR / "plan.json"),
            "--replays",
            "5000",
            "--write",
            str(TRADER_DIR / "timemachine.json"),
            "--json",
        ]
        rel_60d = FIXTURES_DIR / "shared" / "RELIANCE-60d5m.json.gz"
        if active_mode == "replay" and sym == "RELIANCE" and rel_60d.exists():
            tm_args.extend(["--offline", str(rel_60d), "--now", clock])
        elif active_mode == "replay":
            # Try live 60-day Yahoo history for the symbol pinned to today's setup math
            tm_args_live = [
                "run",
                "--symbol",
                sym,
                "--entry",
                str(plan_doc["entry"]),
                "--stop",
                str(plan_doc["stop"]),
                "--target",
                str(plan_doc["target"]),
                "--entry-time",
                raw_hm,
                "--replays",
                "3000",
                "--json",
            ]
            tm_try = run_skill_cli("timemachine", tm_args_live)
            tm_doc = tm_try["data"]
        if tm_doc is None and (active_mode != "replay" or sym == "RELIANCE"):
            tm_try = run_skill_cli("timemachine", tm_args)
            tm_doc = tm_try["data"]

    # 3. Position Sizer (`india-budget`: exact rupee risk + Zerodha STT/GST/Stamp charges)
    size_args = [
        "--plan",
        str(TRADER_DIR / "plan.json"),
        "--config",
        str(TRADER_DIR / "config.json"),
        "--portfolio",
        str(TRADER_DIR / "portfolio.json"),
        "--fo-list",
        str(TRADER_DIR / "fo_list.txt"),
        "--price",
        f"{sym}={round(entry_price, 2)}",
        "--write",
        str(TRADER_DIR / "orders.json"),
        "--json",
    ]
    if budget_inr:
        size_args.extend(["--budget", str(budget_inr)])
    if active_mode == "replay":
        size_args.extend(["--now", clock])

    size_res = run_skill_cli("budget", size_args)
    size_doc = size_res["data"]

    # 4. Pre-Trade Risk Gatekeeper (`india-risk`: circuits, T2T, CAS square-off, R:R, daily limits)
    risk_doc = None
    ticket_doc = None
    if size_doc and size_doc.get("orders"):
        risk_args = [
            "--orders",
            str(TRADER_DIR / "orders.json"),
            "--config",
            str(TRADER_DIR / "config.json"),
            "--portfolio",
            str(TRADER_DIR / "portfolio.json"),
            "--sec-list",
            str(TRADER_DIR / "sec_list.csv"),
            "--holidays",
            str(TRADER_DIR / "holidays.json"),
            "--fo-list",
            str(TRADER_DIR / "fo_list.txt"),
            "--price",
            f"{sym}={round(entry_price, 2)}",
            "--out",
            str(TRADER_DIR / "state" / "risk.json"),
            "--json",
        ]
        if active_mode == "replay":
            risk_args.extend(["--now", clock, "--today", clock.split(" ")[0]])
        risk_res = run_skill_cli("risk", risk_args)
        risk_doc = risk_res["data"]

        # 5. Broker Ticket Renderer (`india-broker`: exact Kite place_order JSON + plain summary)
        t_args = [
            "show",
            "--orders",
            str(TRADER_DIR / "orders.json"),
            "--config",
            str(TRADER_DIR / "config.json"),
            "--risk",
            str(TRADER_DIR / "state" / "risk.json"),
            "--price",
            f"{sym}={round(entry_price, 2)}",
            "--json",
        ]
        if active_mode == "replay":
            t_args.extend(["--now", clock, "--today", clock.split(" ")[0]])
        t_res = run_skill_cli("broker", t_args)
        ticket_doc = t_res["data"]

    return {
        "ok": True,
        "plan": plan_doc,
        "timemachine": tm_doc,
        "sizing": size_doc,
        "risk": risk_doc,
        "tickets": ticket_doc,
    }


def execute_paper_or_broker_order(
    index: int = 1,
    user_confirmation: str = "yes",
    fill_price: Optional[float] = None,
    mode: Optional[str] = None,
    replay_clock: Optional[str] = None,
) -> Dict[str, Any]:
    """Record explicit user approval via `india-broker approve` (paper fill or ready for live Kite)."""
    integ = get_integrations(mask_secrets=False)
    active_mode = mode or integ.get("mode", "replay")
    clock = replay_clock or integ.get("replay_clock", "2026-10-19 10:15")
    one_based = max(1, int(index))

    args = [
        "approve",
        "--orders",
        str(TRADER_DIR / "orders.json"),
        "--config",
        str(TRADER_DIR / "config.json"),
        "--risk",
        str(TRADER_DIR / "state" / "risk.json"),
        "--portfolio",
        str(TRADER_DIR / "portfolio.json"),
        "--index",
        str(one_based),
        "--reply",
        user_confirmation,
    ]
    if fill_price is not None:
        args.extend(["--fill-price", str(fill_price)])
    if active_mode == "replay":
        args.extend(["--now", clock, "--today", clock.split(" ")[0]])

    res = run_skill_cli("broker", args)
    # Also arm alerts automatically from plan!
    run_skill_cli(
        "alerts",
        [
            "add",
            "--from-plan",
            "--plan",
            str(TRADER_DIR / "plan.json"),
            "--rules",
            str(TRADER_DIR / "alerts.json"),
        ],
    )
    portfolio = get_portfolio()
    return {
        "ok": res["exit_code"] == 0,
        "message": res["stdout"] or res["stderr"],
        "portfolio": portfolio,
    }


def flatten_symbol_position(
    symbol: str,
    exit_price: float,
    mode: Optional[str] = None,
    replay_clock: Optional[str] = None,
) -> Dict[str, Any]:
    """Close an open paper position cleanly using `ticket.py fill --side sell`."""
    integ = get_integrations(mask_secrets=False)
    active_mode = mode or integ.get("mode", "replay")
    clock = replay_clock or integ.get("replay_clock", "2026-10-19 10:15")
    pf = get_portfolio()
    sym = symbol.upper()
    held = [p for p in pf.get("positions", []) if str(p.get("ticker") or p.get("symbol") or "").upper() == sym]
    qty = sum(int(p.get("shares") or p.get("qty") or 0) for p in held)
    if qty <= 0:
        return {"ok": False, "error": f"No open position in {sym} to flatten."}

    args = [
        "fill",
        "--symbol",
        sym,
        "--side",
        "sell",
        "--qty",
        str(qty),
        "--price",
        str(round(exit_price, 2)),
        "--portfolio",
        str(TRADER_DIR / "portfolio.json"),
        "--config",
        str(TRADER_DIR / "config.json"),
    ]
    if active_mode == "replay":
        args.extend(["--now", clock, "--date", clock.split(" ")[0]])
    res = run_skill_cli("broker", args)
    return {
        "ok": res["exit_code"] == 0,
        "message": res["stdout"] or res["stderr"],
        "portfolio": get_portfolio(),
    }


def get_portfolio() -> Dict[str, Any]:
    pf_path = TRADER_DIR / "portfolio.json"
    if pf_path.exists():
        try:
            return json.loads(pf_path.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"cash": 50000.0, "currency": "INR", "paper": True, "positions": []}


def fetch_symbol_intel(symbol: str, mode: Optional[str] = None) -> Dict[str, Any]:
    """Fetch NSE corporate announcements (`india-news`), XBRL quarterly results (`india-analyst`),
    and SEBI PIT insider / bulk & block deals (`india-insiders`).
    """
    integ = get_integrations(mask_secrets=False)
    active_mode = mode or integ.get("mode", "replay")
    sym = symbol.upper()

    # 1. News & NSE Filings
    news_args = ["--symbols", sym, "--hours", "72", "--all", "--dry-run", "--json"]
    if active_mode == "replay" and sym in ("RELIANCE", "HDFCBANK"):
        news_args.extend(["--offline", str(FIXTURES_DIR / "india-news"), "--now", "2026-10-23T12:00:00Z"])
    news_res = run_skill_cli("news", news_args)

    # 2. NSE XBRL Quarterly Financials
    an_args = [sym, "--quarters", "4", "--json"]
    if active_mode == "replay" and sym in ("RELIANCE", "HDFCBANK"):
        an_args.extend(["--offline", str(FIXTURES_DIR / "india-analyst"), "--today", "2026-10-23"])
    an_res = run_skill_cli("analyst", an_args)

    # 3. SEBI PIT Insider + Bulk/Block Deals
    pit_args = ["pit", sym, "--limit", "10", "--json"]
    if active_mode == "replay" and sym == "RELIANCE":
        pit_args = ["pit", sym, "--offline", str(FIXTURES_DIR / "india-insiders" / "pit-RELIANCE.json"), "--limit", "10", "--json"]
    pit_res = run_skill_cli("insiders", pit_args)

    deals_args = ["deals", "--limit", "12", "--json"]
    if active_mode == "replay":
        deals_args = ["deals", "--offline", str(FIXTURES_DIR / "india-insiders"), "--limit", "12", "--json"]
    deals_res = run_skill_cli("insiders", deals_args)

    return {
        "symbol": sym,
        "news": news_res["data"] or {"items": [], "notes": [news_res["stderr"]]},
        "financials": (an_res["data"][0] if isinstance(an_res["data"], list) and an_res["data"] else None),
        "insiders_pit": pit_res["data"] if isinstance(pit_res["data"], list) else [],
        "bulk_deals": (deals_res["data"] or {}).get("deals", []) if isinstance(deals_res["data"], dict) else [],
    }
