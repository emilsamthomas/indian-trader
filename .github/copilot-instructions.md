# Working rules for this repo

## Architecture
- Node 22+, ES modules, Express. Backend in server/, frontend in frontend/.
- `docs/reference/vendor/india-day-trader-skill` is Python reference material. Do not import it.

## Editing
- Prefer NEW files over edits to existing ones.
- Never remove or weaken an existing risk gate. Add alongside it.
- One task per run. Commit after each with a conventional-commit message.
- Do not reformat untouched code. Do not bump dependencies unless asked.

## Correctness
- Prices are rupees. Round only via `roundToNseTick`. Never raw `toFixed`.
- Money arithmetic uses `roundNum`. Never compare floats without it.
- Every order call must carry `market_protection` when `order_type` is MARKET.
- Order calls route through `zeroIpProxy`. Everything else stays direct.

## Before reporting done
- `npm test` must pass. Add a test for anything new.
- `npm run lint` must pass.
- State what you changed and what you did not.

## Never
- Never commit `trader-in/`, `.env`, or `*.local.json`.
- Never add a strategy, a broker, or an option leg without being asked.
- Never mark `out_of_sample` true unless a real split backs it.
