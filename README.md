# Thanvish × India Day Trader Quant Terminal

> **Standing Empirical Verdict (Route 4 Default @ ₹30,000 + Survivorship-Honest `point_in_time` NIFTY 500 Audit):**
> - **On Large Caps at ₹30,000 (Standing Default — Route 4):** No active config beats buy-and-hold on large caps at ₹30,000. An unmanaged NIFTY 50 equal-weight index (`15.48%` CAGR, `18.13%` daily MTM max drawdown, ₹0 charges, ₹0 STCG) beats every active rule tested on 49 large caps after real Zerodha charges and tax — 5m intraday MIS (`-₹9,552` dev; negative even at ₹10L), daily CNC swing (`-41.14%`), monthly CNC momentum (`12.79%` post-tax CAGR, `-2.69%/yr` alpha), `QF-M1` residual momentum (`7.96%` post-tax CAGR, `-6.87%/yr` alpha), and annual LTCG rebalance (`10.60%–12.42%` CAGR at `₹0` tax — saving `~1.1%/yr` in STCG while losing `2–4%/yr` to stale-winner decay). **Capital mismatch & standing rule:** the only surviving NIFTY 500 edge (`K = 4`) requires **₹3,00,000**; forcing `K = 3` at `₹30,000` pushes MTM DD to `24.6%–32.5%`. **Route 4 (index fund for ₹30,000 live capital) remains the standing rule** — this terminal is a research and paper-trading lab until capital arrives.
> - **Mid/Small-Cap Momentum on NIFTY 500 (`point_in_time` Universe Only — Next-Session Open, `2×` Cost Stress + `20%` STCG):** Survivorship bias inflated headline current-constituent returns; all prior survivor-biased figures are retired. Under point-in-time NIFTY 500 membership (`ADV20 ≥ ₹25 Cr`, `Plain 12M` + Market 200-DMA Cash Gate), **the edge is `K = 4`-only** — `K = 10` alpha collapses to **`-0.03%/yr`** (`16.60%` post-tax CAGR vs. `16.63%` PIT EW, `24.38%` DD, `PF 1.77`).
>   - **`K = 4 / ₹3L / ₹25 Cr` / Gate ON (PIT Full Window, `2022-09-29` → `2026-12-11`):** **`22.81%` post-tax CAGR**, **`+6.18%/yr` alpha** over the `16.63%` PIT EW benchmark, **`25.72%` max DD**, **`PF 2.08`**.
>   - **`K = 4 / ₹3L / ₹25 Cr` / Gate ON (Strict Covered PIT Window, `2023-09-29` → `2026-12-11`):** **`18.11%` post-tax CAGR**, **`+5.96%/yr` alpha** (vs. `12.15%` PIT EW), **`26.27%` max DD** (`PF 2.30`).
> - **200-DMA Market Gate (Gate ON vs. Gate OFF):** The monthly 200-DMA cash gate is a **slow-unwind hedge**, not crash insurance.
>   - **Where it works:** Cut `2018–19` drawdown by **`16.2 pp`** and `2024–25` drawdown by **`13.2 pp`**.
>   - **Two documented failure modes:** (1) **2020 vertical crash** — `-37.2%` vs. `-37.3%` gate-off (no protection; tripped on the `2020-03-24` trough, then sat `70.8%` in cash through the bounce); (2) **2022 whipsaw** — `-37.5%` vs. `-4.3%` gate-off (**`55.5%` DD vs. `46.5%` gate-off**).
> - **Data Caveats & Frozen Forward Paper Test (`paper-v1-k4-3l`):** (1) PIT membership is reconstructed from **7 official NSE Indices semi-annual reconstitutions** from `2023-09-29` onward (`2023-09-29` → `2026-09-30`); pre-`2023-09` dates hold the `2023-09-29` pool backward. (2) **`6` of `174` excluded symbols (`3.4%`)** are unrecoverable on Yahoo Finance (`GUJGASLTD`, `GLS`, `INFIBEAM`, `LAXMIMACH`, `IBREALEST`, `TCNSBRANDS`). (3) The sample spans **one bull-heavy regime**, and strict holdout entries (`2026-11-23`, 12 trading days MTM) are **`n = 1` rebalance cohort**, not `n = 10`. (4) **`server/cncSwingEngine.mjs` is frozen at tag `paper-v1-k4-3l` (`93823dc`)** for a 3-month single-book paper run on `₹3,00,000 / K = 4 / ADV20 ≥ ₹25 Cr` (append-only `O_APPEND` ledger in `trader-in/state/paper-v1/ledger.jsonl`, next-open fills, `2×` cost). Full-window PIT Gate-OFF arm (`2022-09-29` → `2026-12-11`, `ADV20 >= ₹25 Cr`, PIT EW `16.63%`): `K = 4 / ₹3L` posts **`21.85%` CAGR** (`+5.22%/yr` alpha, **`43.37%` max DD**, `PF 1.74`, Calmar `0.50` vs. Gate-ON `22.81%` / `25.72%` DD / `PF 2.08` / Calmar `0.89` — Gate ON cuts DD `-17.65 pp`); `K = 4 / ₹10L` mirrors at `22.07%` / `43.38%` DD / Calmar `0.51` (ON: `22.86%` / `25.66%` DD / Calmar `0.89`); `K = 10` Gate OFF collapses to `11.47%` (`₹3L`, `-5.17%/yr` alpha, `42.39%` DD, Calmar `0.27`) and `11.88%` (`₹10L`, `-4.75%/yr` alpha, `42.11%` DD, Calmar `0.28`). Across the 10-year PIT-pooled history (`2017-09-29` → `2026-12-11`, pre-2023 pool held at `2023-09-29`), Gate ON beat Gate OFF only in `2024–25` (`-20.08 pp` DD, `+14.71%` return) and trailed in `2018–19`, `2020`, `2021–22`, and `2026` (`13.69%` / `62.88%` DD vs. `24.91%` / `52.58%` DD Gate OFF). Crash-brake evaluation (`K = 4 / ₹3L / ADV20 >= ₹25 Cr`, next-open, 2x cost + 20% STCG, outside frozen engine): testing `daily_200dma`, `daily_band_3d` (3-day 3% hysteresis), and `crash_brake_dd10` (20-day `-10%` EW drop + 3-day `SMA20` re-entry) shows **daily 200-DMA** (`23.81%` 5Y CAGR, `21.44%` DD, Calmar `1.11`) and **`-10%` crash brake** (`24.06%` 5Y / `27.29%` 10Y CAGR, Calmar `0.48`) both fix the **2020 vertical crash** (`12.4%` / `15.9%` DD vs. `37.9%` gate-off) and improve `2018–19` and `2024–25`, **but no tested gate beats gate-off in the `2021–22` whipsaw** (`+1.3 pp` to `+8.9 pp` worse DD, `-21%` to `-62%` worse episode return). Honest headline: **any trend/crash gate here is a slow-unwind / vertical-crash filter that structurally pays a whipsaw tax in choppy regimes** (queued for post-paper-run evaluation only; `paper-v1-k4-3l` stays frozen). Extended PIT coverage (17 official NSE semi-annual reconstitutions, `2018-04-02` → `2026-09-30`, `2020-09-25` omitted pending layout parse; `317/365` = `86.8%` excluded tickers recovered, `48` = `13.2%` delisted/merged unrecoverable, `760` stocks loaded): on the **10-year true-PIT cycle** (`2017-09-29` → `2026-12-11`, PIT EW `14.46%`), `K = 4 / ₹3L` Gate ON delivers **`17.28%` CAGR** (`+2.82%/yr` alpha, `54.65%` DD, `PF 1.98`, Calmar `0.32`, vs. `25.41%` current-survivors — `-8.13%/yr` 10Y survivorship inflation) while Gate OFF delivers **`23.68%` CAGR** (`+9.22%/yr` alpha, `49.08%` DD, `PF 1.83`, Calmar `0.48`), and `K = 10 / ₹10L` still fails (`8.98%` / `-5.48%/yr` ON; `14.83%` / `+0.37%/yr` OFF). Per-episode true-PIT (`K = 4 / ₹3L`): Gate ON hedges **both slow unwinds** (`2018–19`: `-11.1 pp` DD, `+4.5%` ret; `2024–25`: `-20.1 pp` DD, `+14.7%` ret) and loses **both non-slow regimes** (`2020`: `-36.0%` ret, `+0.6 pp` DD; `2021–22`: `-47.0%` ret, `+6.2 pp` DD). On the **fully-covered 5Y PIT window** (`2022-09-29` → `2026-12-11`, PIT EW `16.24%`), `K = 4 / ₹3L` posts `20.25%` ON (`+4.01%` alpha, `27.94%` DD, Calmar `0.72`) vs. `15.23%` OFF (`51.48%` DD, Calmar `0.30`). All pre-paper-run audit items are now complete; `paper-v1-k4-3l` stays frozen for the 3-month forward test.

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
