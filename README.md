# Thanvish × India Day Trader Quant Terminal

A low-latency Indian stock market (NSE/BSE) intraday research, screening, fixed-scale charting, AI setup validation, Monte Carlo simulation, and risk-gated execution dashboard combining:

1. **Thanvish 4-Phase Workflow** ([r/IndiaAlgoTrading](https://www.reddit.com/r/IndiaAlgoTrading/comments/1ye6rrn/my_90day_journey_automating_premarket_research/)):
   - **Phase 1 — Automated 9:15 AM Morning Prep:** Global overnight cues (S&P 500, Nasdaq, Brent Crude, USD/INR, India VIX, Nifty 50) → Automated NSE Sector Mapping → Momentum & Close-Location Filter → NSE Pre-Open IEP Confirmation.
   - **Phase 2 — Institutional Footprint & ORB Screener:** Real-time Opening Range Breakouts (`india-scanner`), Relative Volume (`RVOL`), and institutional footprint volume candles (`>1.8x` baseline highlighted in cyan).
   - **Phase 3 — Anti-FOMO Fixed-Percentage Chart Scaling:** TradingView Lightweight Charts v5 with locked **10% (NIFTY 50)**, **20% (Standard NSE EQ)**, and **30% (High-Beta/F&O)** vertical Y-scales around `Prev Close`, plus on-chart **VWAP**, **ORH/ORL**, **Entry / Stop / Target**, and **Live Open Position P&L** lines.
   - **Phase 4 — Real-Time AI Trade Validator:** Instant quantitative + **Smart Money Concepts (SMC)** evaluation (BOS, CHoCH, unmitigated FVGs, Order Blocks, RSI-14, ATR-14, and **Choppiness Index CHOP-14**) with **Gemini (`gemini-2.5-flash`)** synthesis and zero-key deterministic fallback.

2. **`india-day-trader-skill` Core NSE Engine** (`vendor/india-day-trader-skill`):
   - **India Microstructure:** NSE tick-size rounding (`₹0.01`–`₹5`), circuit bands (`sec_list.csv`), Trade-to-Trade (`BE`/`BZ`) blocks, NSE holiday calendar, and **Closing Auction Session (CAS)** rules (`15:15` close / `15:12` Zerodha MIS square-off for F&O stocks).
   - **Time Machine (`india-timemachine`):** 5,000+ Monte Carlo session path replays + 60-session historical backtest **net of Zerodha brokerage, STT, exchange fees, SEBI turnover fees, stamp duty, and GST**.
   - **Rupee Sizer & Risk Gate (`india-budget` + `india-risk` + `india-broker`):** Exact share sizing to rupee risk cap, `PASS`/`BLOCK` pre-trade gatekeeper, paper-first execution, and live Zerodha Kite routing.
   - **Corporate & Insider Intelligence (`india-news` + `india-analyst` + `india-insiders`):** NSE announcements, direct XBRL quarterly financial parsing, SEBI PIT promoter disclosures, and NSE bulk/block deals.

## Hybrid ₹0/Month Broker Setup

| Layer | Recommended Provider | Cost | Role |
| :--- | :--- | :--- | :--- |
| **Default Zero-Key** | Yahoo Finance + NSE Public + Replay | **₹0/mo** | Works immediately out of the box (24/7 Replay + Live Yahoo/NSE) |
| **Live & 1m/5m Data** | **Fyers API v3** | **₹0/mo** | Free real-time quotes & historical intraday candles (cached natively into `trader-in/broker/`) |
| **Order Execution** | **Zerodha Kite Personal / Kite MCP** | **₹0/mo** | Live order routing (`place_order`), margins, positions & `https://mcp.kite.trade/mcp` |

## Quick Start

```powershell
# Launch both Backend (port 8000) and Frontend (port 5173):
.\start_dashboard.ps1
```

Or manually in two terminals:
```powershell
# Terminal 1 — FastAPI Backend
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000

# Terminal 2 — React Vite Frontend
cd frontend
npm run dev
```
