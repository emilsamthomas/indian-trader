# Thanvish — NSE Intraday Quant Terminal (Frontend)

React 19 + TypeScript + Vite + Tailwind CSS v4 + TradingView `lightweight-charts` v5 + TanStack Query operator interface for the NSE intraday quant terminal. Binds exclusively to the Express backend at `VITE_API_BASE` (default `http://127.0.0.1:3000`) with automatic fixture-backed Demo Mode fallback whenever the backend is unreachable.

## Architecture & Screens

1. **Terminal** — TradingView `lightweight-charts` v5 chart with a permanently locked fixed-percentage Y-scale around `prev_close` (`10%` NIFTY50, `20%` standard EQ, `30%` high-beta). Auto-scaling is disabled and Y-axis drag/zoom is locked (X-axis zoom/pan only). Overlays include Session VWAP, Prev Close, ORH, ORL, Entry, Stop, Target, SMC BOS/CHoCH markers, institutional footprint volume (`>1.8x` RVOL), and Live P&L. Directly beneath the chart sit the **Flat-By Countdown**, **Mode Badge**, and **Position MTM** panels, followed by the **Strategy Acceptance Gate** panel.
2. **Signals** — Read-only scored candidate list (`GET /api/signals`). Rows with `score >= 70` are highlighted; every row displays Net R:R (after Zerodha MIS brokerage, STT, exchange, SEBI, stamp, and GST) and Charge-to-Risk % with a red badge above `20%`.
3. **Positions** — Read-only reconciled MIS positions (`GET /api/positions` + `GET /api/state`) with rupee MTM, stop/target distance, live ticking `flat_by` IST countdown, and closed trades ledger (`GET /api/trades`).
4. **Validator** — Calls `GET /api/validate`, rendering deterministic quantitative and SMC metrics first (RSI-14, ATR-14, CHOP-14, RVOL, BOS/CHoCH, unmitigated FVGs, Order Blocks) with the Gemini narrative below in a visually subordinate block labelled **"Narrative, not signal"**.
5. **Settings** — Displays the **Strategy Acceptance Gate** panel directly above the risk profile form (`PUT /api/settings` + `POST /api/autopilot/config`), execution mode switch (`live_paper`, `kite_live`, `replay_sim`), and read-only masked integration status.
6. **Audit** — Scrollable execution and risk event log colour-coded by severity level with level filters and search.

## Strategy Acceptance Gate & Persistent Chrome

- **Strategy Acceptance Panel**: Visible on both **Terminal** and **Settings** before anyone attempts to arm `kite_live`. Displays per-strategy OOS trades (`>=30`), expectancy in `R` (`>+0.05R`), trade Sharpe (`>0.50`), and explicit `PASS`/`FAIL` status alongside a prominent red banner whenever the aggregate gate (`>=200` OOS trades, `>+0.05R`, Sharpe `>0.50`) fails or no out-of-sample evidence is recorded.
- **Persistent Egress Panel**: Displays the current exit address, inferred IP family (`IPv4`/`IPv6`), and whitelist match status. Because the Express backend does not expose a dedicated `GET /api/egress` echo endpoint, the **Probe Egress** control is explicitly disabled with an explanatory label rather than shipping a dead control.
- **Unresolvable Reconciliation Banner**: Persistent, non-dismissible red alert banner whenever `GET /api/state` or `GET /api/positions` flags reconciliation divergence between local and broker MIS quantities.
- **Market Hours / Holiday Banner**: Persistent amber banner whenever `GET /api/health` reports market closed or an NSE holiday, or whenever the IST clock is outside `09:15–15:30 IST`.
- **Global Safety Controls**: Read-only UI except **Arm** (`POST /api/autopilot/start`), **Disarm** (`POST /api/autopilot/stop`), **PANIC FLATTEN** (`POST /api/autopilot/panic`, behind a confirmation modal and pinned on mobile), and **Settings**.
- **Polling & Visibility**: Polls `GET /api/state` every `5s` when armed and `30s` when idle. Polling halts automatically whenever the browser tab is hidden (`visibilitychange`).
- **Demo Mode Auto-Fallback**: Automatically activates built-in NSE fixture JSON when `VITE_API_BASE` is unreachable, and can also be toggled manually from the top bar.

## Running the Frontend

### From the repository root (unified Express server on `http://127.0.0.1:3000`)

```bash
npm install
npm run dev
```

### Standalone Vite dev server against Express at `http://127.0.0.1:3000`

```bash
cd frontend
npm install
npm run dev
```

Vite proxies `/api/*` requests to `http://127.0.0.1:3000` by default (configurable via `VITE_API_TARGET`). To point the browser directly at a specific backend origin without the proxy, set `VITE_API_BASE`:

```bash
VITE_API_BASE=http://127.0.0.1:3000 npm run dev
```

### Type-check, lint, and production build

```bash
npx tsc -p frontend/tsconfig.json --noEmit
npm run lint
npm run build
```

## Typed API Client

All HTTP bindings live in `frontend/src/api/client.ts` with strict response types in `frontend/src/api/types.ts`:

- `GET /api/health`
- `GET /api/state`
- `GET /api/signals`
- `GET /api/positions`
- `GET /api/trades`
- `GET /api/validate`
- `GET /api/chart/:symbol`
- `GET /api/universe`
- `GET /api/settings` / `PUT /api/settings`
- `POST /api/autopilot/config`
- `POST /api/autopilot/start` / `POST /api/autopilot/stop` / `POST /api/autopilot/panic`
