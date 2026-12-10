# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in Thanvish NSE Quant Terminal, please report it privately to the maintainers rather than opening a public issue.

Include:
- A clear description of the issue and affected component (`server/`, `frontend/`, or `deploy/`).
- Steps or a minimal proof-of-concept to reproduce the behavior.
- Potential impact on broker order execution, authentication, or state reconciliation.

## Security & Operational Invariants

1. **API Authentication (`APP_PASSWORD`)**: All `/api/*` endpoints (except `/api/health` and the Zerodha/Fyers OAuth callbacks) require `Authorization: Bearer <APP_PASSWORD>` or `Authorization: Basic` matching `APP_PASSWORD` verified with constant-time comparison (`crypto.timingSafeEqual`). Production startup fails closed if `APP_PASSWORD` is unset.
2. **Secret Isolation**: Broker credentials (`KITE_*`, `FYERS_*`), proxy keys (`ZERO_IP_*`), and `GEMINI_API_KEY` are read exclusively on the server from environment variables and are never committed to source control or returned unmasked to the browser.
3. **Fail-Closed Order Routing**: Live orders route exclusively through the static IPv6 proxy (`ZERO_IP_*`), require verified exchange stop-loss protection (`protection === 'EXCHANGE'`), and halt new entries on any reconciliation divergence or ambiguous order recovery.
