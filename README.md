# Thanvish × India Day Trader Quant Terminal

> **Standing Empirical Verdict (Route 4 Default @ ₹30,000 + Audited Path 1 NIFTY 500 Exception):**
> - **On Large Caps at ₹30,000 (Standing Default — Route 4):** No active config beats buy-and-hold on large caps at ₹30,000. An unmanaged NIFTY 50 equal-weight index (`15.48%` CAGR, `18.13%` daily MTM max drawdown, ₹0 charges, ₹0 STCG) beats every active rule tested on 49 large caps after real Zerodha charges and tax — 5m intraday MIS (`-₹9,552` dev; negative even at ₹10L), daily CNC swing (`-41.14%`), monthly CNC momentum (`12.79%` post-tax CAGR, `-2.69%/yr` alpha), `QF-M1` residual momentum (`7.96%` post-tax CAGR, `-6.87%/yr` alpha), and annual LTCG rebalance (`10.60%–12.42%` CAGR at `₹0` tax — saving `~1.1%/yr` in STCG while losing `2–4%/yr` to stale-winner decay). **Conclusion for ₹30,000:** index fund for capital, this terminal as a research and paper-trading lab.
> - **Mid/Small-Cap Momentum Exception on NIFTY 500 (`491` stocks, `K = 10`, `₹10,00,000`, `ADV20 ≥ ₹5 Cr`, `2×` cost stress + `20%` STCG — Path 1):** Shifting from same-bar close (`44.18%`) to strict zero-lookahead **next-session open** leaves `Plain 12M` + Market 200-DMA Gate at **`43.35%` post-tax CAGR** (`35.61%` at `ADV20 ≥ ₹25 Cr`, `34.48%` at `ADV20 ≥ ₹15 Cr`) vs **`27.35%`** ungated NIFTY 500 EW (`21.02%` / `14.13%` DD with gate alone on the index), with **`20.61%` daily MTM DD** (`46.30%` gate-off) and `PF 3.49`. `QF-M1` lagged at `14.01%` post-tax (`-11.64%/yr`).
> - **Path 1 Audit Caveats & Capital Ladder:** (1) The 40-session holdout (`PF 7.56` close / `6.96` next-open) is dominated by 10 carried spring/summer winners liquidated on the Oct 23 gate trip (`CUPID` alone = `45.0%`, top 3 = `77.5%`; only 10 trades were newly opened inside the holdout, held 12 days). (2) The 200-DMA gate flipped only **6 times** (3 cash-out episodes: Jan–Apr 2025, Feb–Mar 2026, Oct 2026) — real interaction with momentum crash-risk, but too few flips to prove a general regime mechanism. (3) Selected-name `ADV20` median is `₹117.2 Cr` (`72.1% ≥ ₹50 Cr`), yet excluding the thin `₹5–15 Cr` tail (`~6–13%` of entries) cuts post-tax CAGR by `-8.87%/yr`. (4) All rungs inherit 5-year survivorship bias from current NIFTY 500 membership. (5) On the reachable capital ladder (next-open, `ADV20 ≥ ₹5 Cr`, `assertFullFill: true`), `₹3,00,000` (`K = 3–5`) and even `₹30,000` (`K = 3`) pass full-fill and stay positive (`62.3%–82.3%` post-tax), but concentrating into 3–5 names pushes MTM DD to `24.6%–32.5%` and magnifies survivor/outlier bias — leaving Route 4 intact for ₹30,000 live capital.

A low-latency Indian stock market (NSE/BSE) intraday research, screening, fixed-scale charting, AI setup validation, Monte Carlo simulation, and risk-gated execution dashboard combining:

1. **Thanvish 4-Phase Workflow** ([r/IndiaAlgoTrading](https://www.reddit.com/r/IndiaAlgoTrading/comments/1ye6rrn/my_90day_journey_automating_premarket_research/)):
   - **Phase 1 — Automated 9:15 AM Morning Prep:** Global overnight cues (S&P 500, Nasdaq, Brent Crude, USD/INR, India VIX, Nifty 50) → Automated NSE Sector Mapping → Momentum & Close-Location Filter → NSE Pre-Open IEP Confirmation.
   - **Phase 2 — Institutional Footprint & ORB Screener:** Real-time Opening Range Breakouts (`india-scanner`), Relative Volume (`RVOL`), and institutional footprint volume candles (`>1.8x` baseline highlighted in cyan).
   - **Phase 3 — Anti-FOMO Fixed-Percentage Chart Scaling:** TradingView Lightweight Charts v5 with locked **10% (NIFTY 50)**, **20% (Standard NSE EQ)**, and **30% (High-Beta/F&O)** vertical Y-scales around `Prev Close`, plus on-chart **VWAP**, **ORH/ORL**, **Entry / Stop / Target**, and **Live Open Position P&L** lines.
   - **Phase 4 — Real-Time AI Trade Validator:** Instant quantitative + **Smart Money Concepts (SMC)** evaluation (BOS, CHoCH, unmitigated FVGs, Order Blocks, RSI-14, ATR-14, and **Choppiness Index CHOP-14**) with **Gemini (`gemini-2.5-flash`)** synthesis and zero-key deterministic fallback.

2. **`india-day-trader-skill` Core NSE Engine** (`docs/reference/vendor/india-day-trader-skill`):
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
# Node.js 24+ is required because audit/ledger storage uses `node:sqlite` without experimental flags.
npm install
Copy-Item .env.example .env
# Open .env in a text editor and replace the empty values for the services you use.
npm run dev
```

For Fyers market data, set `FYERS_APP_ID` and `FYERS_ACCESS_TOKEN`. For Zerodha Kite, set `KITE_API_KEY`, `KITE_API_SECRET`, and `KITE_ACCESS_TOKEN`. The template also lists optional Gemini (`GEMINI_API_KEY`), Zero IP (`ZERO_IP_*`), and broker algo onboarding (`SEBI_*`) settings. Leave unused values empty.

The server loads `.env` automatically when started with `npm run dev` or `npm start`; variables already present in the process environment take precedence. `.env.example` is only a template and is not loaded directly. Keep real credentials in `.env` (which is git-ignored), never commit them. For the systemd deployment, configure `/etc/indian-trader/env` instead. The application serves the API and built frontend from `http://127.0.0.1:3000`. For production, run `npm run build` followed by `npm start`.

## Live-trading gate

Live mode stays disarmed unless all of the following are true: the current Kite OAuth session is valid, broker algo onboarding/self-certification is confirmed, a broker-approved Strategy ID is configured, and the Zero IP static IPv6 route is enabled. It also requires a walk-forward out-of-sample backtest for every enabled strategy with at least 200 trades, net expectancy above `+0.05R`, and trade-level (unannualized) Sharpe above `0.5`. Set `SEBI_ALGO_SELF_CERTIFIED=true` and `SEBI_STRATEGY_ID` only after broker approval. Broker order requests fail closed if the Zero IP route is unavailable; market-data requests remain direct.

The dashboard's manual ticket is a read-only risk preview. Entries and routine exits are managed by Auto-Pilot; operators can arm, pause, or panic-flatten the daemon, but cannot place or flatten individual orders from the dashboard.

Provide the operator-maintained NSE holiday calendar at `trader-in/holidays.json`, using either a JSON array of ISO dates or `{ "holidays": ["YYYY-MM-DD"] }`. Live entries halt when the calendar is missing. Position reconciliation, order attempts, closed trades, and audit events are stored under `trader-in/state/`; state snapshots are written atomically.

## VPS deployment

Deployment templates are in `deploy/`. Run the app as the `indian-trader` service user on loopback, use nginx TLS termination, and configure Basic Auth for `/api/autopilot/*`. Keep `/etc/indian-trader/env` root-owned with mode `0600`; never commit live credentials. Install the `sqlite3` CLI for the backup service; it uses SQLite's online backup command and prunes backups older than 14 days under the service-owned state directory. Update the example host name and TLS certificate paths in the nginx template before enabling it.

Run checks with `npm test`, `npm run lint`, and `npm run build`.

## Backtest Disclosures (Survivorship Bias, Real Costs & Sizing)

- **Survivorship Bias**: Local multi-year `5m` and `1d` Fyers archives (`trader-in/history/`) are built from **current** NIFTY 50 constituents (`49` symbols). Historical backtests and the equal-weight NIFTY 50 buy-and-hold benchmark both inherit this survivorship bias and do not include delisted or rotated-out index members.
- **Real-World Zerodha Charges & Tax**: All MIS intraday backtests enforce real Zerodha MIS brokerage (`min(₹20, 0.03%)` per leg) plus NSE statutory levies (sell STT `0.025%`, exchange `0.00297%`, SEBI `0.0001%`, buy stamp `0.003%`, `18%` GST). All CNC delivery backtests enforce real Zerodha CNC charges (`₹0` brokerage, `0.1%` buy + `0.1%` sell STT, exchange/SEBI/stamp/GST, `₹15.34` CDSL DP sell fee) and report post-tax returns net of `20%` STCG on short-term realized gains.
- **Integer-Share Sizing & Drawdown**: CNC portfolio backtests report daily mark-to-market `max_drawdown_pct` (not closed-trade-only drawdown), and live picks log exact slot budget drift (`slot_budget_inr`, `position_value_inr`, `deployed_pct`, and `affordable`) without silently forcing unaffordable single-share allocations.

## Path 1 Pre-Committed Protocol (NIFTY 500 Dispersion Test)

Locked **before** pulling NIFTY 500 data to prevent post-hoc threshold fitting:
- **Universe & Survivorship**: Current NIFTY 500 constituents (5-year daily `1d` Fyers history stored in `trader-in/history_500/`). Survivorship bias is **materially larger** on 500 names than on 49 (delisted and demoted names are absent, inflating absolute CAGR on both strategies and the EW benchmark; relative alpha remains the primary lens).
- **Pre-Committed Liquidity & Price Screen** (independent of strategy): 20-day Average Daily Value (`ADV20`) `>= ₹5,00,00,000` (`₹5 Cr/day`) and `₹20 <= close <= ₹50,000`.
- **Capital, Slots & Full-Fill Assertion**: `₹10,00,000` research capital, **`K = 10`** slots (`₹1,00,000`/slot), with `assertFullFill: true` — any `qty === 0` slot fails the run loudly rather than silently shrinking `K`.
- **Factor & Cadence**: Monthly rebalance (`21` trading days); identical **`QF-M1` (`12-1M` beta-stripped residual momentum)** and **Plain `12M`**, each tested **with** and **without** the **Market 200-DMA Cash Gate** to test whether the `-4` to `-7 pp` MTM DD reduction reproduces outside large caps.
- **Headline Cost & Holdout**: **`2×` cost stress** (real Zerodha CNC charges doubled as a mid/small-cap spread/slippage proxy) + **`20%` STCG** is the headline run, with the final **`40` sessions** reserved as an untouched holdout.
