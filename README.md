# Thanvish × India Day Trader Quant Terminal

> **Standing Empirical Verdict (Route 4 Default @ ₹30,000 + 10-Year True-PIT NIFTY 500 Audit):**
> - **On Large Caps at ₹30,000 (Standing Default — Route 4):** No active config beats buy-and-hold on large caps at ₹30,000. An unmanaged NIFTY 50 equal-weight index (`15.48%` CAGR, `18.13%` daily MTM max drawdown, ₹0 charges, ₹0 STCG) beats every active rule tested on 49 large caps after real Zerodha charges and tax — 5m intraday MIS (`-₹9,552` dev; negative even at ₹10L), daily CNC swing (`-41.14%`), monthly CNC momentum (`12.79%` post-tax CAGR, `-2.69%/yr` alpha), `QF-M1` residual momentum (`7.96%` post-tax CAGR, `-6.87%/yr` alpha), and annual LTCG rebalance (`10.60%–12.42%` CAGR at `₹0` tax). **Capital mismatch & standing rule:** the only surviving NIFTY 500 edge (`K = 4`) requires **₹3,00,000**; forcing `K = 3` at `₹30,000` pushes MTM DD to `24.6%–32.5%`. **Route 4 (index fund for ₹30,000 live capital) remains the standing rule** — this terminal is a research and paper-trading lab until capital arrives.
> - **10-Year True-PIT NIFTY 500 Result (`2017-09-29` → `2026-12-11`, 18/18 NSE Semi-Annual Reconstitutions, `766` Stocks, Next-Session Open, `2×` Cost + `20%` STCG, `ADV20 ≥ ₹25 Cr`, PIT EW = `13.95%`):**
>   - **At `K = 4 / ₹3L`, Gate OFF beats Gate ON on CAGR, alpha, DD, and Calmar:** Gate OFF delivers **`25.11%` post-tax CAGR**, **`+11.16%/yr` alpha**, **`47.90%` max DD**, and **`0.52` Calmar** (`PF 1.85`, `211` trades) vs. Gate ON **`17.04%` CAGR**, **`+3.09%/yr` alpha**, **`54.53%` max DD**, and **`0.31` Calmar** (`PF 1.97`, `156` trades).
>   - **Why the 200-DMA gate fails over a full cycle:** The gate's drawdown reduction in slow unwinds — **`2018–19`** (`-11.1 pp` DD, `+4.5%` ret) and **`2024–25`** (`-20.1 pp` DD, `+14.7%` ret) — **does not repay** its losses in the **`2020` vertical crash** (`-36.0%` ret, `+0.6 pp` DD; exited on the trough and sat in cash through the bounce) and the **`2021–22` whipsaw** (`-47.0%` ret, `+6.2 pp` DD). Testing intra-rebalance variants (`daily_200dma`, `daily_band_3d`, and a 20d `-10%` crash brake) fixes `2020` (`12.4%` / `15.9%` DD vs. `37.9%`), but **no tested gate beats Gate OFF in `2021–22`**.
>   - **`K = 10` fails over 10 years in both arms:** `K = 10 / ₹10L` delivers **`9.46%` CAGR** (`-4.49%/yr` alpha, `42.56%` DD, Calmar `0.22`) Gate ON and **`15.93%` CAGR** (`+1.99%/yr` alpha, `43.14%` DD, Calmar `0.37`) Gate OFF — the edge is **`K = 4`-only**.
>   - **Why the 5-year window favours the gate:** On the fully-covered 5-year PIT window (`2022-09-29` → `2026-12-11`, PIT EW `16.24%`), `K = 4 / ₹3L` Gate ON posts **`20.25%` CAGR** (`+4.01%/yr` alpha, `27.94%` DD, Calmar `0.72`) vs. Gate OFF **`15.23%` CAGR** (`-1.01%/yr` alpha, `51.48%` DD, Calmar `0.30`) **because the 5-year slice captures the `2024–25` slow unwind while excluding both `2020` and `2021–22`**. (Strict covered `2023-09-29` → `2026-12-11` Gate ON: `18.11%` CAGR, `+5.96%/yr` alpha, `26.27%` DD.)
> - **Residual Bias, Documented Fallback & Frozen Forward Paper Test (`paper-v1-k4-3l`):** (1) **`14.0%` unrecoverable residual survivorship bias priced via `equal_weight_proxy` fallback:** All `18 / 18` semi-annual NSE NIFTY 500 reconstitutions (`2018-04-02` → `2026-09-30`, including `2020-09-25`) are parsed; `326 / 379` (`86.0%`) excluded tickers have 10-year OHLCV and `53 / 379` (`14.0%`, plus `9` current-list tickers lacking 10Y bars = `62` missing PIT symbols, averaging `15.43` members/day = `3.25%` daily index weight) are unrecoverable on Yahoo Finance `.NS` (e.g., `DHFL`, `LAKSHVILAS`, `BHUSANSTL`, `CORPBANK`, `GRUH`, `GSKCONS`, `MINDTREE`, `MANPASAND`). Rather than silently dropping absent members, `server/survivorshipUniverse.mjs` prices their missing daily weight via `missingMemberPolicy: 'equal_weight_proxy'` (`0%/yr` neutral drag → PIT EW `13.95%`; `-15%/yr` distress drag → PIT EW `13.35%` [`-0.60%/yr`], Gate ON `15.73%`; `-30%/yr` severe distress drag → PIT EW `12.64%` [`-1.31%/yr`], Gate ON `15.23%`, while Gate OFF remains `25.11%`). (2) Strict holdout entries (`2026-11-23`, 12 trading days MTM) are `n = 1` rebalance cohort. (3) **`server/cncSwingEngine.mjs` remains frozen at tag `paper-v1-k4-3l` (`93823dc`)** for the 3-month concurrent dual-ledger forward paper run (`₹3,00,000 / K = 4 / ADV20 ≥ ₹25 Cr`, append-only `O_APPEND` ledgers in `trader-in/state/paper-v1/ledger.jsonl` [Gate ON] and `trader-in/state/paper-v1-gate-off/ledger.jsonl` [Gate OFF], next-open fills, `2×` cost); any gate revision is deferred until after the 3-month paper run reports.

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
