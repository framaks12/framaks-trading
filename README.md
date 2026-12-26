# Framaks Trading (`trading.framaks.online`)

Independent third-party online trading platform integrated with the official **Deriv API** ecosystem (REST v1, OAuth 2.0 PKCE, and OTP-authenticated WebSocket services).

> **Independence & Risk Disclosure:** Framaks Trading (`trading.framaks.online`) is an independent third-party platform and is not owned, operated, or endorsed by Deriv. Trading derivatives and options involves substantial risk and may result in the loss of all invested funds. Never trade with capital you cannot afford to lose.

---

## Architecture Overview

| Layer | Technology |
| --- | --- |
| Frontend | Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS v4 |
| Charting | TradingView Lightweight Charts v5 (Candlestick, Line, Area, Tick + SMA, EMA, Bollinger Bands, RSI, MACD, Drawings & Alerts) |
| Backend & Real-Time Hub | Custom Node.js HTTP + WebSocket Server (`server.ts`, `/ws/stream`), Next.js Route Handlers |
| Database | PostgreSQL 16 + Prisma ORM (`prisma/schema.prisma`) |
| Deriv Integration | Official Deriv v1 REST (`https://api.derivws.com`), OAuth 2.0 PKCE (`https://auth.deriv.com/oauth2/auth`), Public WS (`wss://api.derivws.com/trading/v1/options/ws/public`), OTP Demo/Real WS |
| Security | AES-256-GCM encrypted Deriv tokens at rest, `scrypt` per-user salted passwords, HttpOnly SameSite cookies, CSRF Origin checks, sliding-window rate limits, duplicate-trade idempotency locks, strict Demo/Real isolation, RBAC Admin isolation |

---

## Quick Local Installation

### 1. Prerequisites
- Node.js 22+
- PostgreSQL 16+

### 2. Configure Environment Variables
```bash
cp .env.example .env
# Generate strong 32-byte hex secrets:
openssl rand -hex 32 # -> ENCRYPTION_KEY
openssl rand -hex 32 # -> SESSION_SECRET
```
Update `DATABASE_URL` in `.env`.

### 3. Install Dependencies, Migrate & Seed
```bash
npm install
npx prisma migrate deploy
npm run db:seed
```

### 4. Run in Development or Production
```bash
# Development
npm run dev

# Production Build & Start
npm run build
npm run start
```

---

## Official Deriv API Setup

1. Sign in to [developers.deriv.com](https://developers.deriv.com).
2. **Option A — OAuth 2.0 App (Recommended for end users on `trading.framaks.online`):**
   - Register an OAuth 2.0 application with redirect URI:
     `https://trading.framaks.online/api/deriv/oauth/callback`
   - Select scopes: `trade` and `account_manage`.
   - Set `DERIV_OAUTH_CLIENT_ID` and `DERIV_OAUTH_REDIRECT_URI` in `.env`.
3. **Option B — Scoped Personal Access Token (PAT):**
   - Register a PAT application to obtain a `Deriv-App-ID` and create a scoped PAT (`trade`, `account_manage`).
   - Users connect directly inside **Accounts & Settings**; credentials are verified live against `GET https://api.derivws.com/trading/v1/options/accounts` and immediately encrypted at rest using AES-256-GCM.

---

## Administrator Setup

- `npm run db:seed` creates an initial `SUPER_ADMIN` using `ADMIN_SEED_EMAIL` and `ADMIN_SEED_PASSWORD` from `.env`.
- Sign in at `/login` and rotate the admin password immediately under `/accounts`.
- Access `/admin` to monitor registered users, Deriv API connectivity, system health, audit logs, failed login security events, announcements, support tickets, and platform safety switches (`maintenance_mode`, `real_trading_enabled`, `automated_trading_enabled`).
- **Security Guarantee:** Administrators cannot access, decrypt, or inspect users' Deriv tokens or execute trades on users' accounts.

---

## Testing & Verification

```bash
# TypeScript static analysis
npm run typecheck

# Unit, Cryptography, Indicator & Strategy Signal Tests
npm test

# Full End-to-End Live Deriv DEMO Trading Workflow (requires server running + DERIV_API_TOKEN & DERIV_APP_ID)
npm run test:e2e
```

---

## Production Deployment (`trading.framaks.online`)

> **Namecheap Shared Hosting (cPanel) & Namecheap VPS:** See the dedicated step-by-step guide in [NAMECHEAP_DEPLOY.md](./NAMECHEAP_DEPLOY.md) (uses `app.js` + `dist/server.cjs`, CloudLinux/RHEL Prisma binaries, and automatic HTTP live-tick fallback).

### Option 1: Systemd + Nginx (Standard Linux VPS)
1. Provision Ubuntu 24.04 with Node.js 22, PostgreSQL 16, Nginx, and Certbot.
2. Deploy code to `/opt/framaks-trading`, configure `/opt/framaks-trading/.env` (`chmod 600`), run `npm ci && npx prisma migrate deploy && npm run build`.
3. Install systemd unit:
   ```bash
   sudo cp deploy/framaks-trading.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now framaks-trading
   ```
4. Configure Nginx TLS + WebSocket proxy:
   ```bash
   sudo cp deploy/nginx-trading.framaks.online.conf /etc/nginx/sites-available/trading.framaks.online
   sudo ln -s /etc/nginx/sites-available/trading.framaks.online /etc/nginx/sites-enabled/
   sudo certbot --nginx -d trading.framaks.online
   sudo nginx -t && sudo systemctl reload nginx
   ```

### Option 2: Docker Compose
```bash
docker compose up -d --build
docker compose exec app npx prisma migrate deploy
docker compose exec app npm run db:seed
```

---

## Monitoring, Backup & Recovery

- **Health Check Endpoint:** `GET /api/health` returns database status, Deriv public WebSocket connectivity & ping latency, active session counts, and process uptime. Wire into Uptime Kuma / Prometheus / systemd watchdog.
- **Error & Audit Logging:** Structured server logs go to `journald` (`journalctl -u framaks-trading -f`), and security/trade/admin events persist in PostgreSQL `AuditLog` and `LoginActivity`.
- **Automated Backups:** Schedule `deploy/backup-postgres.sh` daily via cron (`0 2 * * *`).
- **Restore Procedure:**
  ```bash
  gunzip -c /var/backups/framaks-trading/framaks_trading_TIMESTAMP.sql.gz | psql "$DATABASE_URL"
  ```
