# Deploying Framaks Trading (`trading.framaks.online`) on Namecheap

Framaks Trading is packaged with a plain-JavaScript production entry point (`app.js` + `dist/server.cjs`), CloudLinux/RHEL + Debian Prisma binaries (`rhel-openssl-3.0.x`, `rhel-openssl-1.1.x`, `debian-openssl-3.0.x`), and an automatic HTTP live-quote fallback (`/api/deriv/ticks`) if a shared hosting proxy filters WebSocket upgrades.

---

## Option A: Namecheap Shared Hosting (cPanel "Setup Node.js App")

### 1. DNS & Subdomain Setup
1. In **cPanel → Domains**, create the subdomain `trading.framaks.online` (or point its A record to your Namecheap server IP in **Namecheap Dashboard → Domain List → Manage → Advanced DNS**).
2. Enable free SSL in **cPanel → SSL/TLS Status → Run AutoSSL** for `trading.framaks.online`.

### 2. PostgreSQL Database
- **Option 2a (cPanel PostgreSQL):** Open **cPanel → PostgreSQL Databases**, create a database (e.g. `cpaneluser_framaks`) and user with full privileges. Your connection string is:
  ```text
  postgresql://DB_USER:DB_PASSWORD@127.0.0.1:5432/DB_NAME?schema=public
  ```
- **Option 2b (Managed Cloud PostgreSQL — Recommended on Shared Plans):** Create a free/managed PostgreSQL database on [Neon](https://neon.tech) or [Supabase](https://supabase.com) and copy its pooled/direct `DATABASE_URL` (`?sslmode=require`).

### 3. Clone Repository into cPanel
Open **cPanel → Terminal** (or SSH):
```bash
git clone https://github.com/framaks12/framaks-trading.git ~/trading.framaks.online
cd ~/trading.framaks.online
cp .env.example .env
chmod 600 .env
```

Edit `.env` with your real production values:
```env
NODE_ENV=production
APP_URL="https://trading.framaks.online"
NEXT_PUBLIC_APP_URL="https://trading.framaks.online"
DATABASE_URL="postgresql://..."
ENCRYPTION_KEY="<run: openssl rand -hex 32>"
SESSION_SECRET="<run: openssl rand -hex 32>"
DERIV_OAUTH_CLIENT_ID="<your Deriv OAuth Client ID>"
DERIV_OAUTH_REDIRECT_URI="https://trading.framaks.online/api/deriv/oauth/callback"
ADMIN_SEED_EMAIL="admin@trading.framaks.online"
ADMIN_SEED_PASSWORD="<strong-unique-password>"
```

### 4. Configure "Setup Node.js App" in cPanel
1. Go to **cPanel → Software → Setup Node.js App → Create Application**.
2. Fill in:
   - **Node.js version:** `20.x` or `22.x` (latest available)
   - **Application mode:** `Production`
   - **Application root:** `trading.framaks.online`
   - **Application URL:** `trading.framaks.online`
   - **Application startup file:** `app.js`
3. Click **Create**.
4. Copy the virtual environment activation command shown at the top of the cPanel Node.js App page (e.g. `source /home/<user>/nodevenv/trading.framaks.online/20/bin/activate`) and run it in Terminal:
   ```bash
   source /home/<user>/nodevenv/trading.framaks.online/20/bin/activate
   cd ~/trading.framaks.online
   npm install --omit=dev=false
   npx prisma migrate deploy
   npm run db:seed
   NODE_OPTIONS="--max-old-space-size=1536" npm run build
   ```
   > **Low-RAM Shared Hosting Tip:** If `npm run build` hits memory limits on a smaller Stellar plan, build locally on your machine (`npm run build`) and upload `.next/` and `dist/` via SFTP/Git, then run `npx prisma generate && npx prisma migrate deploy` on the server.
5. Return to **cPanel → Setup Node.js App** and click **Restart**.
6. Verify `https://trading.framaks.online/api/health` returns `{"status":"healthy",...}`.

---

## Option B: Namecheap VPS (Ubuntu 24.04 + Nginx + PM2 — Best Performance & Full WebSockets)

Namecheap VPS gives dedicated RAM, native persistent WebSockets (`/ws/stream`), and uninterrupted background Automated Strategy execution.

```bash
# 1. Install Node.js 22, PostgreSQL 16, Nginx, Certbot & PM2
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get update && sudo apt-get install -y nodejs postgresql nginx certbot python3-certbot-nginx
sudo npm install -g pm2

# 2. Create PostgreSQL user & database
sudo -u postgres psql -c "CREATE USER framaks WITH PASSWORD 'CHANGE_ME_STRONG';"
sudo -u postgres createdb -O framaks framaks_trading

# 3. Clone & build
sudo mkdir -p /opt/framaks-trading && sudo chown "$USER:$USER" /opt/framaks-trading
git clone https://github.com/framaks12/framaks-trading.git /opt/framaks-trading
cd /opt/framaks-trading
cp .env.example .env && nano .env   # set DATABASE_URL, ENCRYPTION_KEY, SESSION_SECRET, URLs
npm ci
npx prisma migrate deploy
npm run db:seed
npm run build

# 4. Start with PM2 (or use deploy/framaks-trading.service for systemd)
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup

# 5. Configure Nginx TLS + WebSocket Proxy
sudo cp deploy/nginx-trading.framaks.online.conf /etc/nginx/sites-available/trading.framaks.online
sudo ln -sf /etc/nginx/sites-available/trading.framaks.online /etc/nginx/sites-enabled/
sudo certbot --nginx -d trading.framaks.online
sudo nginx -t && sudo systemctl reload nginx
```

---

## Registering Deriv OAuth 2.0 Callback for `trading.framaks.online`

1. Sign in at [developers.deriv.com](https://developers.deriv.com) → **Dashboard → Register Application**.
2. Choose **OAuth 2.0** application type.
3. Add exact Redirect URL:
   ```text
   https://trading.framaks.online/api/deriv/oauth/callback
   ```
4. Enable scopes: `trade` and `account_manage`.
5. Put the issued Client ID into `DERIV_OAUTH_CLIENT_ID` in `.env` and restart the app.
6. Users can also connect immediately using a scoped Deriv **Personal Access Token (PAT)** + **App ID** under `/accounts`.
