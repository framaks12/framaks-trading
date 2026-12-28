'use strict';

const express = require('express');
const path = require('path');
const crypto = require('crypto');
const helmet = require('helmet');
const cors = require('cors');

const config = require('./config');
const { createPool } = require('./db');
const security = require('./security');
const derivRest = require('./deriv/rest');
const { DerivDemoClientPool } = require('./deriv/ws-client');
const { TradeLedgerAdapter } = require('./services/trade-ledger-adapter');
const { RiskService } = require('./services/risk-service');
const { ContractMonitor } = require('./services/contract-monitor');
const { TradeService } = require('./services/trade-service');
const { MarketEngine } = require('./services/market-engine');
const { BotManager } = require('./services/bot-manager');

const ACCOUNT_CACHE_TTL_MS = 15 * 1000;

function createApp(options = {}) {
    const app = express();
    app.set('trust proxy', 1);

    const pool = options.pool || createPool();
    const patAppId = options.patAppId || process.env.DERIV_PAT_APP_ID || null;
    const restClient = options.restClient || derivRest;
    const clientPool = options.clientPool || new DerivDemoClientPool({
        restClient,
        WebSocketImpl: options.WebSocketImpl || globalThis.WebSocket
    });
    const ledger = options.ledger || new TradeLedgerAdapter(pool);
    const marketEngine = options.marketEngine || new MarketEngine({
        WebSocketImpl: options.WebSocketImpl || globalThis.WebSocket
    });

    let botManager;
    const riskService = options.riskService || new RiskService({
        pool,
        ledger,
        onBotsHalted: () => {
            if (botManager) {
                botManager._maybeStopMarketEngine().catch(() => {});
            }
        }
    });

    const contractMonitor = options.contractMonitor || new ContractMonitor({
        pool,
        ledger,
        riskService,
        clientPool,
        patAppId
    });

    const tradeService = options.tradeService || new TradeService({
        pool,
        ledger,
        riskService,
        contractMonitor,
        clientPool,
        restClient,
        patAppId
    });

    botManager = options.botManager || new BotManager({
        pool,
        ledger,
        riskService,
        tradeService,
        marketEngine,
        restClient,
        patAppId
    });

    // Short-lived per-session cache ONLY for read-only dashboard/list polling
    const demoAccountReadCache = new Map(); // sessionId -> { demoAccount, accounts, expiresAt }

    async function getAuthenticatedDemoContext(req, { fresh = false } = {}) {
        const sessionId = security.getSessionId(req);
        if (!sessionId) {
            const err = new Error('Deriv session not found. Please reconnect.');
            err.statusCode = 401;
            throw err;
        }

        const session = await security.loadActiveSessionToken(pool, sessionId);
        if (!session) {
            demoAccountReadCache.delete(sessionId);
            const err = new Error('Deriv session expired. Please reconnect.');
            err.statusCode = 401;
            throw err;
        }

        if (!fresh) {
            const cached = demoAccountReadCache.get(sessionId);
            if (cached && cached.expiresAt > Date.now()) {
                return {
                    sessionId,
                    accessToken: session.accessToken,
                    expiresAt: session.expiresAt,
                    demoAccount: cached.demoAccount,
                    accounts: cached.accounts
                };
            }
        }

        const { demoAccount, accounts } = await restClient.resolveVerifiedDemoAccount(
            session.accessToken,
            patAppId ? { patAppId } : {}
        );

        demoAccountReadCache.set(sessionId, {
            demoAccount,
            accounts,
            expiresAt: Date.now() + ACCOUNT_CACHE_TTL_MS
        });

        return {
            sessionId,
            accessToken: session.accessToken,
            expiresAt: session.expiresAt,
            demoAccount,
            accounts
        };
    }

    // Security middleware (preserving existing Helmet CSP + CORS)
    app.use(helmet({
        contentSecurityPolicy: {
            directives: {
                connectSrc: ["'self'", 'wss://api.derivws.com']
            }
        }
    }));
    app.use(cors({ origin: config.APP_ORIGIN }));
    app.use(express.json({ limit: '1mb' }));

    // Rate limiters
    const loginLimiter = security.createRateLimiter({
        windowMs: 60 * 1000,
        maxRequests: 20,
        keyPrefix: 'login',
        keyFn: req => req.ip || 'unknown'
    });
    const otpLimiter = security.createRateLimiter({
        windowMs: 60 * 1000,
        maxRequests: 20,
        keyPrefix: 'otp'
    });
    const tradeLimiter = security.createRateLimiter({
        windowMs: 60 * 1000,
        maxRequests: 30,
        keyPrefix: 'trade'
    });
    const mutateLimiter = security.createRateLimiter({
        windowMs: 60 * 1000,
        maxRequests: 60,
        keyPrefix: 'mutate'
    });

    function sendError(res, err, fallbackMessage = 'Request failed.') {
        const status = Number(err && err.statusCode) || 500;
        const message = status < 500
            ? (err.message || fallbackMessage)
            : fallbackMessage;
        return res.status(status).json({
            ok: false,
            code: (err && err.code) || undefined,
            error: message
        });
    }

    // =========================================================================
    // EXISTING VERIFIED ROUTES (Preserved)
    // =========================================================================

    app.get('/api/health', async (req, res) => {
        try {
            const result = await pool.query(
                'SELECT current_database() AS database, NOW() AS server_time'
            );

            res.json({
                ok: true,
                service: 'framaks-trading',
                database: 'connected',
                timestamp: result.rows[0].server_time
            });
        } catch (error) {
            security.logEvent('error', 'health.db_failed', { message: error.message });

            res.status(503).json({
                ok: false,
                service: 'framaks-trading',
                database: 'disconnected'
            });
        }
    });

    // Start Deriv OAuth login
    app.get('/api/deriv/login', loginLimiter, async (req, res) => {
        try {
            if (!process.env.DERIV_APP_ID) {
                return res.status(500).send('Deriv application is not configured.');
            }

            security.getKeys();

            const sessionId = crypto.randomBytes(32).toString('hex');
            const state = security.randomValue(32);
            const verifier = security.randomValue(32);

            const challenge = crypto
                .createHash('sha256')
                .update(verifier)
                .digest('base64url');

            await pool.query(
                `DELETE FROM deriv_sessions
                 WHERE created_at < NOW() - INTERVAL '30 days'`
            );

            await pool.query(
                `INSERT INTO deriv_sessions
                 (session_id, oauth_state, code_verifier, oauth_expires_at)
                 VALUES ($1, $2, $3, NOW() + INTERVAL '10 minutes')
                 ON CONFLICT (session_id) DO UPDATE SET
                 oauth_state = EXCLUDED.oauth_state,
                 code_verifier = EXCLUDED.code_verifier,
                 oauth_expires_at = EXCLUDED.oauth_expires_at,
                 access_token_ciphertext = NULL,
                 access_token_iv = NULL,
                 access_token_auth_tag = NULL,
                 token_expires_at = NULL,
                 updated_at = NOW()`,
                [sessionId, state, verifier]
            );

            security.setSessionCookie(res, sessionId, 600);

            const authorizationUrl = new URL(config.AUTH_URL);

            authorizationUrl.search = new URLSearchParams({
                response_type: 'code',
                client_id: process.env.DERIV_APP_ID,
                redirect_uri: config.REDIRECT_URI,
                scope: 'trade',
                state,
                code_challenge: challenge,
                code_challenge_method: 'S256'
            }).toString();

            res.setHeader('Cache-Control', 'no-store');
            return res.redirect(302, authorizationUrl.toString());
        } catch (error) {
            security.logEvent('error', 'oauth.login_init_failed', { message: error.message });
            return res.status(500).send('Unable to start Deriv authorization.');
        }
    });

    // Deriv OAuth callback
    app.get('/api/deriv/callback', async (req, res) => {
        const code = req.query.code;
        const returnedState = req.query.state;

        if (req.query.error) {
            security.clearSessionCookie(res);
            return res.status(400).send(
                'Deriv authorization was not completed. You can try connecting again.'
            );
        }

        if (typeof code !== 'string' ||
            typeof returnedState !== 'string' ||
            code.length > 4096 ||
            returnedState.length > 128) {
            security.clearSessionCookie(res);
            return res.status(400).send('Invalid authorization response.');
        }

        const sessionId = security.getSessionId(req);

        if (!sessionId) {
            security.clearSessionCookie(res);
            return res.status(400).send('Authorization session is invalid. Please try again.');
        }

        let client;
        let verifier;

        try {
            client = await pool.connect();
            await client.query('BEGIN');

            const result = await client.query(
                `SELECT oauth_state, code_verifier, oauth_expires_at
                 FROM deriv_sessions
                 WHERE session_id = $1
                 FOR UPDATE`,
                [sessionId]
            );

            if (result.rows.length !== 1) {
                throw new Error('Invalid authorization session.');
            }

            const session = result.rows[0];

            const expected = Buffer.from(session.oauth_state || '');
            const supplied = Buffer.from(returnedState);

            if (!session.oauth_state ||
                expected.length !== supplied.length ||
                !crypto.timingSafeEqual(expected, supplied) ||
                !session.code_verifier ||
                !session.oauth_expires_at ||
                new Date(session.oauth_expires_at).getTime() <= Date.now()) {
                throw new Error('Authorization state validation failed.');
            }

            verifier = session.code_verifier;

            await client.query(
                `UPDATE deriv_sessions
                 SET oauth_state = NULL,
                     code_verifier = NULL,
                     oauth_expires_at = NULL,
                     updated_at = NOW()
                 WHERE session_id = $1`,
                [sessionId]
            );

            await client.query('COMMIT');
        } catch (error) {
            if (client) {
                try { await client.query('ROLLBACK'); } catch { /* ignore */ }
            }

            security.logEvent('warn', 'oauth.callback_validation_failed', { message: error.message });
            security.clearSessionCookie(res);

            return res.status(400).send(
                'Authorization could not be verified. Please try connecting again.'
            );
        } finally {
            if (client) client.release();
        }

        try {
            const body = new URLSearchParams({
                grant_type: 'authorization_code',
                client_id: process.env.DERIV_APP_ID,
                code,
                code_verifier: verifier,
                redirect_uri: config.REDIRECT_URI
            });

            const fetchImpl = options.fetchImpl || fetch;
            const tokenResponse = await fetchImpl(config.TOKEN_URL, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                body,
                signal: AbortSignal.timeout(15000)
            });

            if (!tokenResponse.ok) {
                security.logEvent('error', 'oauth.token_exchange_failed', {
                    httpStatus: tokenResponse.status
                });
                throw new Error('Deriv token exchange was unsuccessful.');
            }

            const tokenData = await tokenResponse.json();

            if (typeof tokenData.access_token !== 'string' ||
                !Number.isFinite(Number(tokenData.expires_in)) ||
                Number(tokenData.expires_in) <= 0) {
                throw new Error('Invalid token response from Deriv.');
            }

            const encrypted = security.encryptToken(tokenData.access_token);
            const expiresAt = new Date(Date.now() + Number(tokenData.expires_in) * 1000);

            await pool.query(
                `UPDATE deriv_sessions
                 SET access_token_ciphertext = $2,
                     access_token_iv = $3,
                     access_token_auth_tag = $4,
                     token_expires_at = $5,
                     updated_at = NOW()
                 WHERE session_id = $1`,
                [
                    sessionId,
                    encrypted.ciphertext,
                    encrypted.iv,
                    encrypted.authTag,
                    expiresAt
                ]
            );

            security.setSessionCookie(
                res,
                sessionId,
                Math.floor(Number(tokenData.expires_in))
            );

            res.setHeader('Cache-Control', 'no-store');
            return res.redirect(303, '/?deriv=connected');
        } catch (error) {
            security.logEvent('error', 'oauth.token_processing_failed', { message: error.message });

            await pool.query(
                'DELETE FROM deriv_sessions WHERE session_id = $1',
                [sessionId]
            ).catch(() => {});

            security.clearSessionCookie(res);

            return res.status(502).send(
                'Deriv connection could not be completed. Please try again.'
            );
        }
    });

    // Check connection status without exposing the access token
    app.get('/api/deriv/status', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');

        const sessionId = security.getSessionId(req);

        if (!sessionId) {
            return res.json({ ok: true, connected: false });
        }

        try {
            const result = await pool.query(
                `SELECT token_expires_at
                 FROM deriv_sessions
                 WHERE session_id = $1
                   AND access_token_ciphertext IS NOT NULL
                   AND token_expires_at > NOW()`,
                [sessionId]
            );

            if (result.rows.length === 0) {
                return res.json({ ok: true, connected: false });
            }

            return res.json({
                ok: true,
                connected: true,
                expiresAt: result.rows[0].token_expires_at
            });
        } catch (error) {
            security.logEvent('error', 'deriv.status_check_failed', { message: error.message });
            return res.status(503).json({ ok: false, connected: false });
        }
    });

    // Read-only Deriv account verification. Never returns the access token.
    app.get('/api/deriv/accounts', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');

        const sessionId = security.getSessionId(req);
        if (!sessionId) {
            return res.status(401).json({
                ok: false,
                error: 'Deriv session not found. Please reconnect.'
            });
        }

        try {
            const session = await security.loadActiveSessionToken(pool, sessionId);
            if (!session) {
                return res.status(401).json({
                    ok: false,
                    error: 'Deriv session expired. Please reconnect.'
                });
            }

            const accounts = await restClient.fetchDerivAccounts(
                session.accessToken,
                patAppId ? { patAppId } : {}
            );

            const sanitized = accounts.map(account => ({
                accountId: account.accountId,
                accountType: account.accountType,
                currency: account.currency,
                balance: account.rawBalance !== undefined ? account.rawBalance : account.balance,
                status: account.status,
                group: account.group
            }));

            const demoAccount = accounts.find(a =>
                String(a.accountType || '').toLowerCase() === 'demo' && a.accountId
            );
            if (demoAccount) {
                demoAccountReadCache.set(sessionId, {
                    demoAccount,
                    accounts,
                    expiresAt: Date.now() + ACCOUNT_CACHE_TTL_MS
                });
            }

            return res.json({
                ok: true,
                accounts: sanitized
            });
        } catch (error) {
            security.logEvent('error', 'deriv.account_verification_failed', { message: error.message });
            return sendError(res, error, 'Account verification failed.');
        }
    });

    // Demo-only authenticated WebSocket authorization (preserved for browser quote preview)
    app.post('/api/deriv/demo/otp', otpLimiter, security.requireSameOrigin, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');

        try {
            const ctx = await getAuthenticatedDemoContext(req, { fresh: true });
            const otp = await restClient.requestDemoOtpUrl(
                ctx.accessToken,
                ctx.demoAccount.accountId,
                patAppId ? { patAppId } : {}
            );

            return res.json({
                ok: true,
                url: otp.url,
                expiresIn: otp.expiresIn,
                accountType: 'demo'
            });
        } catch (error) {
            security.logEvent('error', 'deriv.demo_otp_failed', { message: error.message });
            return sendError(res, error, 'Demo authorization failed.');
        }
    });

    // Logout: stops active session bots cleanly, removes stored session token, preserves trade ledger
    app.post('/api/deriv/logout', mutateLimiter, security.requireSameOrigin, async (req, res) => {
        const sessionId = security.getSessionId(req);

        try {
            if (sessionId) {
                const cached = demoAccountReadCache.get(sessionId);
                demoAccountReadCache.delete(sessionId);

                await botManager.stopAllBotsForSession(sessionId, 'User logged out.');
                if (cached && cached.demoAccount) {
                    clientPool.closeAccount(cached.demoAccount.accountId);
                }

                await pool.query(
                    'DELETE FROM deriv_sessions WHERE session_id = $1',
                    [sessionId]
                );
            }

            security.clearSessionCookie(res);
            return res.json({ ok: true, connected: false });
        } catch (error) {
            security.logEvent('error', 'deriv.logout_failed', { message: error.message });
            return res.status(500).json({ ok: false });
        }
    });

    // =========================================================================
    // PHASE 1 — SERVER-SIDE MANUAL DEMO EXECUTION & LEDGER
    // =========================================================================

    app.post('/api/demo/trades/quote', tradeLimiter, security.requireSameOrigin, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const ctx = await getAuthenticatedDemoContext(req, { fresh: false });
            const quote = await tradeService.requestServerDemoQuote({
                accessToken: ctx.accessToken,
                params: req.body || {}
            });
            return res.json({ ok: true, quote });
        } catch (error) {
            security.logEvent('warn', 'trade.quote_failed', { message: error.message, code: error.code });
            return sendError(res, error, 'Could not obtain Demo price quote.');
        }
    });

    app.post('/api/demo/trades/execute', tradeLimiter, security.requireSameOrigin, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const ctx = await getAuthenticatedDemoContext(req, { fresh: true });
            const result = await tradeService.executeDemoTrade({
                sessionId: ctx.sessionId,
                accessToken: ctx.accessToken,
                params: req.body || {},
                executionSource: 'manual'
            });
            // Invalidate read cache so next balance fetch sees updated Demo balance
            demoAccountReadCache.delete(ctx.sessionId);
            return res.status(result.ambiguous ? 202 : 200).json(result);
        } catch (error) {
            security.logEvent('warn', 'trade.execute_failed', { message: error.message, code: error.code });
            return sendError(res, error, 'Demo trade execution failed.');
        }
    });

    app.get('/api/demo/trades', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const ctx = await getAuthenticatedDemoContext(req, { fresh: false });
            const trades = await ledger.listTradesForAccount(ctx.demoAccount.accountId, {
                limit: Number(req.query.limit || 50),
                offset: Number(req.query.offset || 0)
            });
            const metrics = await ledger.getAccountMetrics(ctx.demoAccount.accountId);
            return res.json({
                ok: true,
                demoAccountId: ctx.demoAccount.accountId,
                metrics,
                trades
            });
        } catch (error) {
            return sendError(res, error, 'Could not load Demo trade history.');
        }
    });

    app.post('/api/demo/trades/:requestId/reconcile', mutateLimiter, security.requireSameOrigin, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const ctx = await getAuthenticatedDemoContext(req, { fresh: false });
            const existing = await ledger.findByRequestId(req.params.requestId);
            if (!existing || existing.demoAccountId !== ctx.demoAccount.accountId) {
                return res.status(404).json({ ok: false, error: 'Trade record not found.' });
            }
            const trade = await contractMonitor.reconcileTrade(existing, {
                accessToken: ctx.accessToken
            });
            demoAccountReadCache.delete(ctx.sessionId);
            return res.json({ ok: true, trade });
        } catch (error) {
            return sendError(res, error, 'Trade reconciliation failed.');
        }
    });

    // =========================================================================
    // PHASE 3 — SERVER-SIDE RISK MANAGEMENT & EMERGENCY STOP
    // =========================================================================

    app.get('/api/demo/risk', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const ctx = await getAuthenticatedDemoContext(req, { fresh: false });
            const risk = await riskService.getRiskStatus(ctx.demoAccount.accountId, ctx.demoAccount.balance);
            return res.json({ ok: true, risk });
        } catch (error) {
            return sendError(res, error, 'Could not load risk settings.');
        }
    });

    app.put('/api/demo/risk', mutateLimiter, security.requireSameOrigin, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const ctx = await getAuthenticatedDemoContext(req, { fresh: false });
            const settings = await riskService.updateSettings(
                ctx.demoAccount.accountId,
                req.body || {},
                { sessionId: ctx.sessionId }
            );
            const risk = await riskService.getRiskStatus(ctx.demoAccount.accountId, ctx.demoAccount.balance);
            return res.json({ ok: true, settings, risk });
        } catch (error) {
            return sendError(res, error, 'Could not update risk settings.');
        }
    });

    app.post('/api/demo/emergency-stop', mutateLimiter, security.requireSameOrigin, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const ctx = await getAuthenticatedDemoContext(req, { fresh: false });
            const reason = (req.body && typeof req.body.reason === 'string' && req.body.reason.trim())
                ? req.body.reason.trim()
                : 'Emergency stop triggered by user.';
            const result = await riskService.triggerEmergencyStop(ctx.demoAccount.accountId, {
                sessionId: ctx.sessionId,
                reason
            });
            return res.json({ ok: true, ...result });
        } catch (error) {
            return sendError(res, error, 'Emergency stop failed.');
        }
    });

    app.post('/api/demo/emergency-stop/reset', mutateLimiter, security.requireSameOrigin, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const ctx = await getAuthenticatedDemoContext(req, { fresh: false });
            const settings = await riskService.resetEmergencyStop(ctx.demoAccount.accountId, {
                sessionId: ctx.sessionId
            });
            return res.json({ ok: true, settings });
        } catch (error) {
            return sendError(res, error, 'Could not reset emergency stop.');
        }
    });

    // =========================================================================
    // PHASE 2 — AUTOMATED TRADING BOTS (DEMO ONLY)
    // =========================================================================

    app.get('/api/demo/bots', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const ctx = await getAuthenticatedDemoContext(req, { fresh: false });
            const bots = await botManager.listBots(ctx.demoAccount.accountId);
            return res.json({
                ok: true,
                botTradingEnabled: config.isBotTradingEnabled(),
                bots
            });
        } catch (error) {
            return sendError(res, error, 'Could not load bot configurations.');
        }
    });

    app.put('/api/demo/bots/:strategyKey/config', mutateLimiter, security.requireSameOrigin, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const ctx = await getAuthenticatedDemoContext(req, { fresh: false });
            const bot = await botManager.updateBotConfig(
                ctx.demoAccount.accountId,
                req.params.strategyKey,
                req.body || {},
                { sessionId: ctx.sessionId }
            );
            return res.json({ ok: true, bot });
        } catch (error) {
            return sendError(res, error, 'Could not update bot configuration.');
        }
    });

    app.post('/api/demo/bots/:strategyKey/start', mutateLimiter, security.requireSameOrigin, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const ctx = await getAuthenticatedDemoContext(req, { fresh: true });
            const bot = await botManager.startBot(
                ctx.demoAccount.accountId,
                req.params.strategyKey,
                { sessionId: ctx.sessionId, accessToken: ctx.accessToken }
            );
            return res.json({ ok: true, bot });
        } catch (error) {
            return sendError(res, error, 'Could not start automated strategy.');
        }
    });

    app.post('/api/demo/bots/:strategyKey/stop', mutateLimiter, security.requireSameOrigin, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const ctx = await getAuthenticatedDemoContext(req, { fresh: false });
            const bot = await botManager.stopBot(
                ctx.demoAccount.accountId,
                req.params.strategyKey,
                { sessionId: ctx.sessionId, reason: 'Stopped by user.' }
            );
            return res.json({ ok: true, bot });
        } catch (error) {
            return sendError(res, error, 'Could not stop automated strategy.');
        }
    });

    // =========================================================================
    // PHASE 5 — VERIFIED BACKEND DASHBOARD & AUDIT EVENTS
    // =========================================================================

    app.get('/api/demo/dashboard', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const ctx = await getAuthenticatedDemoContext(req, { fresh: Boolean(req.query.refresh === '1') });
            const demoAccountId = ctx.demoAccount.accountId;

            const [metrics, risk, bots, trades, eventsRes] = await Promise.all([
                ledger.getAccountMetrics(demoAccountId),
                riskService.getRiskStatus(demoAccountId, ctx.demoAccount.balance),
                botManager.listBots(demoAccountId),
                ledger.listTradesForAccount(demoAccountId, { limit: 30 }),
                pool.query(
                    `SELECT id, strategy_key, event_type, severity, message, created_at
                     FROM public.demo_bot_events
                     WHERE demo_account_id = $1
                     ORDER BY created_at DESC
                     LIMIT 20`,
                    [demoAccountId]
                )
            ]);

            const openTrades = trades.filter(t =>
                !t.isSold && ['pending', 'open', 'ambiguous'].includes(t.outcome)
            );

            // Trigger background reconciliation if any stale open/ambiguous trades exist (>15s old)
            const nowMs = Date.now();
            const staleOpen = openTrades.filter(t => nowMs - new Date(t.createdAt).getTime() > 15000);
            if (staleOpen.length > 0) {
                for (const t of staleOpen.slice(0, 3)) {
                    contractMonitor.reconcileTrade(t, { accessToken: ctx.accessToken }).catch(() => {});
                }
            }

            const marketSnapshot = marketEngine.getLatestSnapshot();

            return res.json({
                ok: true,
                account: {
                    accountId: ctx.demoAccount.accountId,
                    accountType: 'demo',
                    currency: ctx.demoAccount.currency,
                    balance: ctx.demoAccount.balance,
                    status: ctx.demoAccount.status,
                    sessionExpiresAt: ctx.expiresAt
                },
                metrics,
                risk,
                botTradingEnabled: config.isBotTradingEnabled(),
                bots,
                openTrades,
                recentTrades: trades,
                recentEvents: eventsRes.rows,
                serverMarketSnapshot: marketSnapshot
                    ? {
                        symbol: marketSnapshot.symbol,
                        price: marketSnapshot.price,
                        epoch: marketSnapshot.epoch,
                        bias: marketSnapshot.bias,
                        ema9: marketSnapshot.ema9,
                        ema21: marketSnapshot.ema21,
                        ema50: marketSnapshot.ema50,
                        rsi14: marketSnapshot.rsi14,
                        qualityDecision: marketSnapshot.qualityFilter ? marketSnapshot.qualityFilter.decision : 'WAIT'
                    }
                    : null
            });
        } catch (error) {
            return sendError(res, error, 'Could not load trading dashboard data.');
        }
    });

    // Optional Namecheap cPanel cron endpoint (protected by CRON_SECRET header)
    app.post('/api/internal/reconcile', async (req, res) => {
        const expectedSecret = process.env.CRON_SECRET || '';
        const suppliedSecret = String(req.get('x-cron-secret') || '');
        if (!expectedSecret ||
            expectedSecret.length < 16 ||
            suppliedSecret.length !== expectedSecret.length ||
            !crypto.timingSafeEqual(Buffer.from(expectedSecret), Buffer.from(suppliedSecret))) {
            return res.status(403).json({ ok: false, error: 'Forbidden.' });
        }

        try {
            const [reconciled, recovered] = await Promise.all([
                contractMonitor.reconcileAllUnsettled(),
                botManager.recoverOnBoot()
            ]);
            return res.json({ ok: true, reconciled, recovered });
        } catch (error) {
            security.logEvent('error', 'internal.reconcile_failed', { message: error.message });
            return res.status(500).json({ ok: false, error: 'Reconciliation failed.' });
        }
    });

    // Static assets (clean public/ with no .bak files)
    app.use(express.static(path.join(__dirname, '..', 'public')));

    app.get('/', (req, res) => {
        res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
    });

    // Final JSON error fallback
    app.use((err, req, res, next) => {
        if (err && err.type === 'entity.parse.failed') {
            return res.status(400).json({ ok: false, error: 'Invalid JSON request body.' });
        }
        security.logEvent('error', 'http.unhandled_error', { message: err ? err.message : 'Unknown error' });
        if (res.headersSent) return next(err);
        return res.status(500).json({ ok: false, error: 'Internal server error.' });
    });

    async function recoverOnBoot() {
        try {
            await ledger.getSchemaMeta();
            const [reconciled, botsRecovered] = await Promise.all([
                contractMonitor.reconcileAllUnsettled(),
                botManager.recoverOnBoot()
            ]);
            security.logEvent('info', 'app.boot_recovery_complete', {
                reconciledCount: reconciled.length,
                activeBots: botsRecovered.activeBots
            });
            return { reconciled, botsRecovered };
        } catch (error) {
            security.logEvent('warn', 'app.boot_recovery_skipped', { message: error.message });
            return null;
        }
    }

    async function shutdown() {
        contractMonitor.stopAll();
        await botManager.shutdown();
        clientPool.closeAll();
        if (!options.externalPool) {
            await pool.end().catch(() => {});
        }
    }

    return {
        app,
        pool,
        ledger,
        riskService,
        contractMonitor,
        tradeService,
        marketEngine,
        botManager,
        clientPool,
        recoverOnBoot,
        shutdown
    };
}

module.exports = {
    createApp
};
