# Thanvish — NSE Intraday Quant Terminal (Frontend)

TypeScript + React + Vite + Tailwind CSS + TradingView `lightweight-charts` v5 + TanStack React Query operator interface for the NSE intraday quant terminal.

## Architecture & Screens

1. **Terminal** — TradingView `lightweight-charts` v5 chart with a permanently locked fixed-percentage Y-scale around `prev_close` (`10%` NIFTY50, `20%` standard EQ, `30%` high-beta). Auto-scaling is disabled and Y-axis drag/zoom is locked (X-axis zoom/pan only). Overlays include Session VWAP, Prev Close, ORH, ORL, Entry, Stop, Target, SMC BOS/CHoCH markers, institutional footprint volume (`>1.8x` RVOL), and Live P&L.
2. **Signals** — Read-only scored candidate list (`GET /api/signals`). Rows with `score >= 70` are highlighted; every row displays Net R:R (after Zerodha MIS brokerage, STT, exchange, SEBI, stamp, and GST) and Charge-to-Risk % with a red badge above `20%`.
3. **Positions** — Read-only reconciled MIS positions (`GET /api/positions` + `GET /api/state`) with rupee MTM, stop/target distance, live ticking `flat_by` IST countdown, and closed trades ledger (`GET /api/trades`).
4. **Validator** — Calls `GET /api/validate`, rendering deterministic quantitative and SMC metrics first (RSI-14, ATR-14, CHOP-14, RVOL, BOS/CHoCH, unmitigated FVGs, Order Blocks) with the Gemini narrative below in a visually subordinate block labelled **"Narrative, not signal"**.
5. **Settings** — Risk profile form (`PUT /api/settings` + `POST /api/autopilot/config`), execution mode switch (`live_paper`, `kite_live`, `replay_sim`), and read-only masked integration status.
6. **Audit** — Scrollable execution and risk event log colour-coded by severity level with level filters and search.

## Global Controls & Safety Rules

- **Read-only UI**: No manual order placement or individual position flattening. The only mutating controls are **Arm** (`POST /api/autopilot/start`), **Disarm** (`POST /api/autopilot/stop`), **PANIC FLATTEN** (`POST /api/autopilot/panic`, behind a confirmation modal), and **Settings** (`PUT /api/settings` / `POST /api/autopilot/config`).
- **Polling**: Polls `GET /api/state` every `5s` when armed and `30s` when disarmed. Polling halts automatically whenever the browser tab is hidden (`visibilitychange`).
- **Persistent Banners**: Shows an amber banner whenever `GET /api/health` reports market closed or an NSE holiday, and a red banner whenever reconciliation flags divergence.
- **Demo Mode**: Disabled by default. Toggle **Demo** in the top bar to inspect all 6 screens with built-in NSE fixtures when the backend is offline.

## Running the Frontend

### Against FastAPI at `http://127.0.0.1:8000` (standalone Vite dev server)

```bash
cd frontend
npm install
npm run dev
```

By default, Vite proxies `/api/*` requests to `http://127.0.0.1:8000`. To point directly at another backend origin without the proxy, set `VITE_API_BASE`:

```bash
VITE_API_BASE=http://127.0.0.1:8000 npm run dev
```

### From the repository root (unified server on port 3000)

```bash
npm install
npm run dev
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
