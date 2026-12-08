"""Workspace initialization, configuration, and secrets management.

Seeds `trader-in/` on first startup from `vendor/india-day-trader-skill` fixtures
so offline replay, NIFTY 50/500 universe metadata, NSE holidays, F&O CAS lists,
and circuit price bands work immediately out of the box.
"""

from __future__ import annotations

import csv
import json
import os
import shutil
from pathlib import Path
from typing import Any, Dict, List

ROOT_DIR = Path(__file__).resolve().parent.parent
SKILL_ROOT = ROOT_DIR / "vendor" / "india-day-trader-skill"
FIXTURES_DIR = SKILL_ROOT / "tests" / "fixtures"
TRADER_DIR = ROOT_DIR / "trader-in"
BROKER_CACHE_DIR = TRADER_DIR / "broker"
STATE_DIR = TRADER_DIR / "state"
SECRETS_FILE = TRADER_DIR / "integrations.local.json"

DEFAULT_INTEGRATIONS: Dict[str, Any] = {
    "data_provider": "auto",  # "auto" | "fyers" | "kite" | "yahoo"
    "execution_broker": "zerodha_paper",  # "zerodha_paper" | "kite_live" | "kite_mcp"
    "mode": "replay",  # "live" | "replay" (defaults to replay outside NSE hours if desired, toggleable in UI)
    "replay_clock": "2026-10-19 10:15",
    "kite": {
        "api_key": "",
        "api_secret": "",
        "access_token": "",
        "has_connect_data": False,  # False = Free Kite Personal (orders/portfolio only); True = ₹500/mo Connect data
    },
    "fyers": {
        "app_id": "",  # e.g. "ABCD12345-100"
        "secret_id": "",
        "access_token": "",
        "redirect_uri": "http://127.0.0.1:8000/api/auth/fyers/callback",
    },
    "gemini": {
        "api_key": "",
        "model": "gemini-2.5-flash",
    },
}


def ensure_workspace() -> None:
    """Ensure `trader-in/` is seeded with safe defaults and NSE reference caches."""
    TRADER_DIR.mkdir(parents=True, exist_ok=True)
    BROKER_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    STATE_DIR.mkdir(parents=True, exist_ok=True)

    cfg_path = TRADER_DIR / "config.json"
    if not cfg_path.exists():
        example_cfg = SKILL_ROOT / "india-budget" / "config.example.json"
        if example_cfg.exists():
            shutil.copyfile(example_cfg, cfg_path)

    # Seed NSE holidays, F&O CAS list, and circuit band list from offline fixtures if missing
    holidays_dst = TRADER_DIR / "holidays.json"
    holidays_src = FIXTURES_DIR / "india-scanner" / "holiday-master-2026-10-23.json"
    if not holidays_dst.exists() and holidays_src.exists():
        shutil.copyfile(holidays_src, holidays_dst)

    sec_dst = TRADER_DIR / "sec_list.csv"
    sec_src = FIXTURES_DIR / "india-scanner" / "nse" / "sec_list.csv"
    if not sec_dst.exists() and sec_src.exists():
        shutil.copyfile(sec_src, sec_dst)

    fo_dst = TRADER_DIR / "fo_list.txt"
    fo_src = FIXTURES_DIR / "shared" / "fo_mktlots-2026-10-23.csv"
    if not fo_dst.exists() and fo_src.exists():
        shutil.copyfile(fo_src, fo_dst)

    # Seed default portfolio if missing
    pf_dst = TRADER_DIR / "portfolio.json"
    if not pf_dst.exists():
        cfg = get_trading_config()
        pf_dst.write_text(
            json.dumps(
                {
                    "cash": float(cfg.get("budget", 50000)),
                    "currency": "INR",
                    "paper": True,
                    "positions": [],
                },
                indent=2,
            ),
            encoding="utf-8",
        )

    # Ensure integrations file exists
    if not SECRETS_FILE.exists():
        save_integrations(DEFAULT_INTEGRATIONS)


def get_trading_config() -> Dict[str, Any]:
    cfg_path = TRADER_DIR / "config.json"
    if cfg_path.exists():
        try:
            return json.loads(cfg_path.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {
        "budget": 50000,
        "max_loss_per_trade_inr": 500,
        "max_daily_loss_inr": 1500,
        "max_trades_per_day": 3,
        "min_reward_risk": 1.0,
        "paper": True,
        "product": "MIS",
        "exchange": "NSE",
    }


def save_trading_config(updates: Dict[str, Any]) -> Dict[str, Any]:
    cfg = get_trading_config()
    cfg.update(updates)
    # Keep paper flag synced with execution_broker unless explicitly set
    cfg_path = TRADER_DIR / "config.json"
    cfg_path.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return cfg


def get_integrations(mask_secrets: bool = False) -> Dict[str, Any]:
    data = json.loads(json.dumps(DEFAULT_INTEGRATIONS))
    if SECRETS_FILE.exists():
        try:
            stored = json.loads(SECRETS_FILE.read_text(encoding="utf-8"))
            for k, v in stored.items():
                if isinstance(v, dict) and isinstance(data.get(k), dict):
                    data[k].update(v)
                else:
                    data[k] = v
        except Exception:
            pass

    # Fallback to environment variables if unset in local JSON
    if not data["gemini"]["api_key"] and os.environ.get("GEMINI_API_KEY"):
        data["gemini"]["api_key"] = os.environ["GEMINI_API_KEY"]
    if not data["kite"]["api_key"] and os.environ.get("KITE_API_KEY"):
        data["kite"]["api_key"] = os.environ["KITE_API_KEY"]
    if not data["kite"].get("api_secret") and os.environ.get("KITE_API_SECRET"):
        data["kite"]["api_secret"] = os.environ["KITE_API_SECRET"]
    if not data["kite"]["access_token"] and os.environ.get("KITE_ACCESS_TOKEN"):
        data["kite"]["access_token"] = os.environ["KITE_ACCESS_TOKEN"]
    if not data["fyers"]["app_id"] and os.environ.get("FYERS_APP_ID"):
        data["fyers"]["app_id"] = os.environ["FYERS_APP_ID"]
    if not data["fyers"]["access_token"] and os.environ.get("FYERS_ACCESS_TOKEN"):
        data["fyers"]["access_token"] = os.environ["FYERS_ACCESS_TOKEN"]

    if mask_secrets:
        out = json.loads(json.dumps(data))
        out["kite"]["configured"] = bool(data["kite"]["api_key"] and data["kite"]["access_token"])
        out["fyers"]["configured"] = bool(data["fyers"]["app_id"] and data["fyers"]["access_token"])
        out["gemini"]["configured"] = bool(data["gemini"]["api_key"])
        for sec_group, keys in [
            ("kite", ["api_key", "api_secret", "access_token"]),
            ("fyers", ["secret_id", "access_token"]),
            ("gemini", ["api_key"]),
        ]:
            for k in keys:
                val = out[sec_group].get(k, "")
                if val and len(val) > 6:
                    out[sec_group][k] = val[:4] + "..." + val[-3:]
                elif val:
                    out[sec_group][k] = "***"
        return out
    return data


def save_integrations(updates: Dict[str, Any]) -> Dict[str, Any]:
    current = get_integrations(mask_secrets=False)
    for k, v in updates.items():
        if isinstance(v, dict) and isinstance(current.get(k), dict):
            for sk, sv in v.items():
                # Ignore masked placeholder values sent back from UI
                if isinstance(sv, str) and ("..." in sv or sv == "***"):
                    continue
                # Never let a blank form field wipe a saved credential
                if isinstance(sv, str) and not sv.strip() and current[k].get(sk):
                    continue
                current[k][sk] = sv.strip() if isinstance(sv, str) else sv
        else:
            current[k] = v
    SECRETS_FILE.parent.mkdir(parents=True, exist_ok=True)
    SECRETS_FILE.write_text(json.dumps(current, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    # Sync paper flag into config.json
    exec_mode = current.get("execution_broker", "zerodha_paper")
    save_trading_config({"paper": exec_mode == "zerodha_paper"})
    return get_integrations(mask_secrets=True)


def load_nifty_metadata() -> Dict[str, Dict[str, Any]]:
    """Return {SYMBOL: {name, industry, nifty50, nifty500, band, series, cas}}."""
    meta: Dict[str, Dict[str, Any]] = {}
    n50_path = FIXTURES_DIR / "india-scanner" / "nse" / "ind_nifty50list.csv"
    n500_path = FIXTURES_DIR / "india-scanner" / "nse" / "ind_nifty500list.csv"
    sec_path = TRADER_DIR / "sec_list.csv"
    fo_path = TRADER_DIR / "fo_list.txt"

    fo_syms = set()
    if fo_path.exists():
        for line in fo_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            parts = [p.strip() for p in line.split(",")]
            if len(parts) >= 2 and parts[1] and parts[1].upper() != "SYMBOL" and not parts[0].upper().startswith("NIFTY"):
                fo_syms.add(parts[1].upper())
            elif len(parts) == 1 and parts[0]:
                fo_syms.add(parts[0].upper())

    bands: Dict[str, Any] = {}
    if sec_path.exists():
        with open(sec_path, encoding="utf-8", errors="ignore") as fh:
            rd = csv.reader(fh)
            hdr = [h.strip() for h in next(rd, [])]
            for row in rd:
                d = {k: v.strip() for k, v in zip(hdr, row)}
                sym = d.get("Symbol", "").upper()
                ser = d.get("Series", "").upper()
                b_raw = d.get("Band", "")
                if sym and ser == "EQ":
                    try:
                        bands[sym] = float(b_raw)
                    except ValueError:
                        bands[sym] = None  # "No Band" (F&O stocks)

    for is_n50, p in [(False, n500_path), (True, n50_path)]:
        if not p.exists():
            continue
        with open(p, encoding="utf-8", errors="ignore") as fh:
            rd = csv.DictReader(fh)
            for row in rd:
                sym = (row.get("Symbol") or "").strip().upper()
                if not sym:
                    continue
                entry = meta.setdefault(
                    sym,
                    {
                        "symbol": sym,
                        "name": (row.get("Company Name") or sym).strip(),
                        "industry": (row.get("Industry") or "Diversified").strip(),
                        "series": (row.get("Series") or "EQ").strip().upper(),
                        "nifty50": False,
                        "nifty500": True,
                        "band": bands.get(sym),
                        "cas": sym in fo_syms,
                    },
                )
                if is_n50:
                    entry["nifty50"] = True
                    entry["name"] = (row.get("Company Name") or entry["name"]).strip()
                    entry["industry"] = (row.get("Industry") or entry["industry"]).strip()

    return meta
