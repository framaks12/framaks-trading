# FRAMAKS Trading — Namecheap Deployment & Operations Guide

## 1. Environment Variables (Configure in cPanel -> Setup Node.js App)

Required (preserve your existing production values; never commit secrets):
- `PGHOST` (e.g. `127.0.0.1`)
- `PGPORT` (e.g. `5432`)
- `PGDATABASE`
- `PGUSER`
- `PGPASSWORD`
- `DERIV_APP_ID` (your Deriv OAuth2 client ID)
- `SESSION_SIGNING_SECRET` (64 hex chars)
- `DERIV_TOKEN_ENCRYPTION_KEY` (64 hex chars)

Optional (safe defaults built in):
- `APP_ORIGIN` — default: `https://trading.framaks.online`
- `DERIV_REDIRECT_URI` — default: `https://trading.framaks.online/api/deriv/callback`
- `BOT_TRADING_ENABLED` — default: `true` (set `false` to disable all automated bot starts server-wide)
- `CRON_SECRET` — random >=32-char secret if calling `POST /api/internal/reconcile` from cPanel Cron
- `PGPOOL_MAX` — default: `5`

## 2. Database Migration (PostgreSQL 10.23 Compatible)

Take a backup first (outside `public/` and outside web root):
```bash
pg_dump -Fc -U "$PGUSER" -d "$PGDATABASE" > ~/db-backups/pre-release-$(date +%Y%m%d%H%M%S).dump
```

Apply the additive migration (safe and idempotent; does NOT alter or drop `deriv_sessions` or `demo_trade_records`):
```bash
psql -h 127.0.0.1 -U "$PGUSER" -d "$PGDATABASE" -v ON_ERROR_STOP=1 -f sql/002_trading_risk_and_bots.sql
```
*(Use `sql/001_baseline_schema.sql` only on a fresh staging database where `deriv_sessions` / `demo_trade_records` do not yet exist.)*

## 3. Uploading Files to Namecheap

Zero new npm dependencies were added (`express`, `pg`, `helmet`, `cors`, `dotenv` remain unchanged).

1. Move any existing `public/*.bak` files and `backups/*.dump` OUT of `~/trading.framaks.online/` so they are not publicly accessible.
2. Upload and extract the clean release archive into `~/trading.framaks.online/` (keeping your existing `node_modules` symlink/directory managed by CloudLinux Node.js Selector).
3. Restart the application in cPanel Node.js Selector or via:
   ```bash
   touch ~/trading.framaks.online/tmp/restart.txt
   ```

## 4. Recommended cPanel Cron Job (LiteSpeed `lsnode` 300s Idle Resilience)

Because LiteSpeed terminates idle Node.js processes after 300 seconds of HTTP inactivity, configure a cPanel Cron Job every 2 minutes:
```bash
*/2 * * * * ~/nodevenv/trading.framaks.online/22/bin/node /home/rehecpit/trading.framaks.online/scripts/reconcile-cron.js >> /home/rehecpit/logs/framaks-reconcile.log 2>&1
```
This reconciles any unsettled/ambiguous Demo contracts, stops bots whose Deriv OAuth token expired, and wakes the web process when active bots are running (when `CRON_SECRET` is configured).

## 5. Post-Deploy Verification Checklist
1. `curl -fsS https://trading.framaks.online/api/health` -> `{"ok":true,"service":"framaks-trading","database":"connected",...}`
2. Confirm old `.bak` URLs return HTTP 404.
3. Open `https://trading.framaks.online`, connect your Deriv Demo account, verify Demo balance & live `R_100` chart/candles.
4. Execute one small Demo trade (`$1.00`), verify settlement appears in Demo Trade Ledger and updates KPIs.
5. Save Server Risk Limits, test Emergency Stop + Reset, and verify bot Start/Stop controls on Demo only.
