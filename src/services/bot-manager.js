'use strict';

const crypto = require('crypto');
const {
    STRATEGY_CATALOG,
    HARD_MIN_STAKE,
    HARD_MAX_STAKE,
    isBotTradingEnabled
} = require('../config');
const { withAccountLock } = require('../db');
const { resolveVerifiedDemoAccount } = require('../deriv/rest');
const { logEvent, loadActiveSessionToken } = require('../security');
const { evaluateStrategy } = require('./bot-strategies');

function normalizeBotRow(row, dailyMetrics = null) {
    const meta = STRATEGY_CATALOG[row.strategy_key] || {};
    return {
        id: Number(row.id),
        demoAccountId: row.demo_account_id,
        strategyKey: row.strategy_key,
        displayName: row.display_name || meta.displayName || row.strategy_key,
        status: row.status,
        market: row.market,
        contractType: row.contract_type,
        durationTicks: Number(row.duration_ticks),
        stake: Number(row.stake),
        maxDailyLoss: Number(row.max_daily_loss),
        maxDailyTrades: Number(row.max_daily_trades),
        cooldownSeconds: Number(row.cooldown_seconds),
        config: { ...(meta.defaultConfig || {}), ...(row.config_json || {}) },
        lastSignalKey: row.last_signal_key || null,
        lastSignalAt: row.last_signal_at || null,
        lastTradeRequestId: row.last_trade_request_id || null,
        lastError: row.last_error || null,
        lastErrorAt: row.last_error_at || null,
        startedAt: row.started_at || null,
        stoppedAt: row.stopped_at || null,
        stopReason: row.stop_reason || null,
        workerHeartbeatAt: row.worker_heartbeat_at || null,
        updatedAt: row.updated_at,
        dailyStats: dailyMetrics
    };
}

class BotManager {
    constructor({ pool, ledger, riskService, tradeService, marketEngine, restClient = null, patAppId = null }) {
        this.pool = pool;
        this.ledger = ledger;
        this.riskService = riskService;
        this.tradeService = tradeService;
        this.marketEngine = marketEngine;
        this.restClient = restClient || { resolveVerifiedDemoAccount };
        this.patAppId = patAppId;

        this.inFlightEvaluations = new Set(); // `${demoAccountId}:${strategyKey}`
        this.inFlightPromises = new Set();
        this.shuttingDown = false;
        this.lastEvaluatedReason = new Map();

        this._boundTickHandler = snapshot => {
            this.handleTickSnapshot(snapshot).catch(err => {
                logEvent('error', 'bot_manager.tick_handler_error', { message: err.message });
            });
        };
        this.marketEngine.on('tickSnapshot', this._boundTickHandler);
    }

    async seedDefaultBots(demoAccountId, client = this.pool) {
        for (const meta of Object.values(STRATEGY_CATALOG)) {
            await client.query(
                `INSERT INTO public.demo_bot_configs (
                    demo_account_id, strategy_key, display_name, status,
                    market, contract_type, duration_ticks, stake,
                    max_daily_loss, max_daily_trades, cooldown_seconds, config_json
                 ) VALUES ($1, $2, $3, 'stopped', $4, $5, $6, $7, 15.0, 15, $8, $9::jsonb)
                 ON CONFLICT (demo_account_id, strategy_key) DO NOTHING`,
                [
                    demoAccountId,
                    meta.strategyKey,
                    meta.displayName,
                    meta.market,
                    meta.contractType,
                    meta.durationTicks,
                    meta.defaultStake,
                    meta.defaultCooldownSeconds,
                    JSON.stringify(meta.defaultConfig)
                ]
            );
        }
    }

    async listBots(demoAccountId) {
        await this.seedDefaultBots(demoAccountId);
        const res = await this.pool.query(
            `SELECT * FROM public.demo_bot_configs
             WHERE demo_account_id = $1
             ORDER BY id ASC`,
            [demoAccountId]
        );

        const bots = [];
        for (const row of res.rows) {
            const metrics = await this.ledger.getAccountMetrics(demoAccountId, {
                strategyKey: row.strategy_key
            });
            const normalized = normalizeBotRow(row, metrics);
            normalized.lastEvaluation = this.lastEvaluatedReason.get(`${demoAccountId}:${row.strategy_key}`) || null;
            bots.push(normalized);
        }
        return bots;
    }

    async updateBotConfig(demoAccountId, strategyKey, input, { sessionId = null } = {}) {
        const meta = STRATEGY_CATALOG[strategyKey];
        if (!meta) {
            const err = new Error(`Unknown strategy "${strategyKey}".`);
            err.statusCode = 404;
            throw err;
        }

        return withAccountLock(this.pool, demoAccountId, async client => {
            await this.seedDefaultBots(demoAccountId, client);
            const riskSettings = await this.riskService.getOrCreateSettings(demoAccountId, client);

            const curRes = await client.query(
                `SELECT * FROM public.demo_bot_configs
                 WHERE demo_account_id = $1 AND strategy_key = $2`,
                [demoAccountId, strategyKey]
            );
            const cur = curRes.rows[0];

            const stake = input.stake !== undefined ? Number(input.stake) : Number(cur.stake);
            const durationTicks = input.durationTicks !== undefined
                ? Number(input.durationTicks)
                : Number(cur.duration_ticks);
            const maxDailyLoss = input.maxDailyLoss !== undefined
                ? Number(input.maxDailyLoss)
                : Number(cur.max_daily_loss);
            const maxDailyTrades = input.maxDailyTrades !== undefined
                ? Number(input.maxDailyTrades)
                : Number(cur.max_daily_trades);
            const cooldownSeconds = input.cooldownSeconds !== undefined
                ? Number(input.cooldownSeconds)
                : Number(cur.cooldown_seconds);

            if (!Number.isFinite(stake) || stake < HARD_MIN_STAKE || stake > HARD_MAX_STAKE) {
                const err = new Error(`Stake must be between ${HARD_MIN_STAKE} and ${HARD_MAX_STAKE}.`);
                err.statusCode = 422;
                throw err;
            }
            if (stake > riskSettings.maxStake) {
                const err = new Error(`Bot stake (${stake}) cannot exceed account max stake (${riskSettings.maxStake}).`);
                err.statusCode = 422;
                throw err;
            }
            if (!Number.isInteger(durationTicks) || durationTicks < 1 || durationTicks > 10) {
                const err = new Error('Duration must be an integer between 1 and 10 ticks.');
                err.statusCode = 422;
                throw err;
            }
            if (!Number.isFinite(maxDailyLoss) || maxDailyLoss < HARD_MIN_STAKE || maxDailyLoss > 10000) {
                const err = new Error('Strategy maxDailyLoss must be between 0.35 and 10000.');
                err.statusCode = 422;
                throw err;
            }
            if (!Number.isInteger(maxDailyTrades) || maxDailyTrades < 1 || maxDailyTrades > 500) {
                const err = new Error('Strategy maxDailyTrades must be an integer between 1 and 500.');
                err.statusCode = 422;
                throw err;
            }
            if (!Number.isInteger(cooldownSeconds) || cooldownSeconds < 5 || cooldownSeconds > 3600) {
                const err = new Error('cooldownSeconds must be an integer between 5 and 3600.');
                err.statusCode = 422;
                throw err;
            }

            // Merge only allow-listed keys from defaultConfig
            const mergedConfig = { ...meta.defaultConfig, ...(cur.config_json || {}) };
            if (input.config && typeof input.config === 'object') {
                for (const key of Object.keys(meta.defaultConfig)) {
                    if (input.config[key] !== undefined) {
                        const defaultVal = meta.defaultConfig[key];
                        if (typeof defaultVal === 'boolean') {
                            mergedConfig[key] = Boolean(input.config[key]);
                        } else if (typeof defaultVal === 'number') {
                            const n = Number(input.config[key]);
                            if (!Number.isFinite(n)) {
                                const err = new Error(`Invalid numeric strategy parameter "${key}".`);
                                err.statusCode = 422;
                                throw err;
                            }
                            mergedConfig[key] = n;
                        } else if (typeof defaultVal === 'string') {
                            mergedConfig[key] = String(input.config[key]).slice(0, 64);
                        }
                    }
                }
            }

            const upd = await client.query(
                `UPDATE public.demo_bot_configs
                 SET stake = $3,
                     duration_ticks = $4,
                     max_daily_loss = $5,
                     max_daily_trades = $6,
                     cooldown_seconds = $7,
                     config_json = $8::jsonb,
                     updated_at = NOW()
                 WHERE demo_account_id = $1 AND strategy_key = $2
                 RETURNING *`,
                [
                    demoAccountId,
                    strategyKey,
                    Number(stake.toFixed(4)),
                    durationTicks,
                    Number(maxDailyLoss.toFixed(4)),
                    maxDailyTrades,
                    cooldownSeconds,
                    JSON.stringify(mergedConfig)
                ]
            );

            await this.riskService.logAuditEvent(client, {
                demoAccountId,
                sessionId,
                strategyKey,
                eventType: 'bot_config_updated',
                severity: 'info',
                message: `Updated configuration for ${meta.displayName}.`,
                details: { stake, durationTicks, maxDailyLoss, maxDailyTrades, cooldownSeconds }
            });

            const metrics = await this.ledger.getAccountMetrics(demoAccountId, { strategyKey }, client);
            return normalizeBotRow(upd.rows[0], metrics);
        });
    }

    async startBot(demoAccountId, strategyKey, { sessionId, accessToken }) {
        if (!isBotTradingEnabled()) {
            const err = new Error('Automated bot trading is disabled by server configuration.');
            err.statusCode = 403;
            err.code = 'BOT_TRADING_DISABLED';
            throw err;
        }

        const meta = STRATEGY_CATALOG[strategyKey];
        if (!meta) {
            const err = new Error(`Unknown strategy "${strategyKey}".`);
            err.statusCode = 404;
            throw err;
        }

        // Verify Demo account ownership & current balance before starting
        const { demoAccount } = await this.restClient.resolveVerifiedDemoAccount(
            accessToken,
            {
                expectedDemoAccountId: demoAccountId,
                ...(this.patAppId ? { patAppId: this.patAppId } : {})
            }
        );

        const bot = await withAccountLock(this.pool, demoAccount.accountId, async client => {
            await this.seedDefaultBots(demoAccount.accountId, client);
            const curRes = await client.query(
                `SELECT * FROM public.demo_bot_configs
                 WHERE demo_account_id = $1 AND strategy_key = $2`,
                [demoAccount.accountId, strategyKey]
            );
            const cur = curRes.rows[0];

            // Pre-flight risk verification (blocks start if emergency stop or daily limits breached)
            const riskCheck = await this.riskService.evaluateRiskLimits(client, {
                demoAccountId: demoAccount.accountId,
                stake: Number(cur.stake),
                strategyKey,
                balance: demoAccount.balance,
                executionSource: 'bot'
            });

            // Note: starting a bot while another contract is open is allowed; only hard breaches block start
            if (!riskCheck.allowed && riskCheck.code !== 'MAX_CONCURRENT_OPEN_REACHED') {
                const err = new Error(riskCheck.reason);
                err.statusCode = 409;
                err.code = riskCheck.code;
                throw err;
            }

            const res = await client.query(
                `UPDATE public.demo_bot_configs
                 SET status = 'running',
                     active_session_id = $3,
                     started_at = NOW(),
                     stopped_at = NULL,
                     stop_reason = NULL,
                     last_error = NULL,
                     last_error_at = NULL,
                     worker_heartbeat_at = NOW(),
                     updated_at = NOW()
                 WHERE demo_account_id = $1 AND strategy_key = $2
                 RETURNING *`,
                [demoAccount.accountId, strategyKey, sessionId]
            );

            await this.riskService.logAuditEvent(client, {
                demoAccountId: demoAccount.accountId,
                sessionId,
                strategyKey,
                eventType: 'bot_started',
                severity: 'info',
                message: `Started ${meta.displayName} on Demo account ${demoAccount.accountId}.`
            });

            const metrics = await this.ledger.getAccountMetrics(demoAccount.accountId, { strategyKey }, client);
            return normalizeBotRow(res.rows[0], metrics);
        });

        this.marketEngine.ensureRunning();
        logEvent('info', 'bot.started', { demoAccountId: demoAccount.accountId, strategyKey });
        return bot;
    }

    async stopBot(demoAccountId, strategyKey, { sessionId = null, reason = 'Stopped by user.' } = {}) {
        const meta = STRATEGY_CATALOG[strategyKey];
        if (!meta) {
            const err = new Error(`Unknown strategy "${strategyKey}".`);
            err.statusCode = 404;
            throw err;
        }

        const bot = await withAccountLock(this.pool, demoAccountId, async client => {
            await this.seedDefaultBots(demoAccountId, client);
            const res = await client.query(
                `UPDATE public.demo_bot_configs
                 SET status = 'stopped',
                     stopped_at = NOW(),
                     stop_reason = $3,
                     updated_at = NOW()
                 WHERE demo_account_id = $1 AND strategy_key = $2
                 RETURNING *`,
                [demoAccountId, strategyKey, String(reason).slice(0, 500)]
            );

            await this.riskService.logAuditEvent(client, {
                demoAccountId,
                sessionId,
                strategyKey,
                eventType: 'bot_stopped',
                severity: 'info',
                message: `Stopped ${meta.displayName}: ${reason}`
            });

            const metrics = await this.ledger.getAccountMetrics(demoAccountId, { strategyKey }, client);
            return normalizeBotRow(res.rows[0], metrics);
        });

        await this._maybeStopMarketEngine();
        logEvent('info', 'bot.stopped', { demoAccountId, strategyKey, reason });
        return bot;
    }

    async stopAllBotsForSession(sessionId, reason = 'User logged out.') {
        if (!sessionId) return [];
        const res = await this.pool.query(
            `UPDATE public.demo_bot_configs
             SET status = 'stopped',
                 stopped_at = NOW(),
                 stop_reason = $2,
                 updated_at = NOW()
             WHERE active_session_id = $1
               AND status = 'running'
             RETURNING demo_account_id, strategy_key`,
            [sessionId, reason]
        );
        for (const row of res.rows) {
            await this.riskService.logAuditEvent(this.pool, {
                demoAccountId: row.demo_account_id,
                sessionId,
                strategyKey: row.strategy_key,
                eventType: 'bot_stopped_on_logout',
                severity: 'info',
                message: reason
            });
        }
        await this._maybeStopMarketEngine();
        return res.rows;
    }

    async _maybeStopMarketEngine() {
        const res = await this.pool.query(
            `SELECT COUNT(*) AS cnt FROM public.demo_bot_configs WHERE status = 'running'`
        );
        if (Number(res.rows[0].cnt) === 0) {
            this.marketEngine.stop();
        }
    }

    async handleTickSnapshot(snapshot) {
        if (this.shuttingDown || !isBotTradingEnabled()) return;

        const runningRes = await this.pool.query(
            `SELECT b.*, r.emergency_stop
             FROM public.demo_bot_configs b
             LEFT JOIN public.demo_risk_settings r ON r.demo_account_id = b.demo_account_id
             WHERE b.status = 'running'`
        );

        if (this.shuttingDown) return;

        if (!runningRes.rows.length) {
            this.marketEngine.stop();
            return;
        }

        for (const botRow of runningRes.rows) {
            if (this.shuttingDown) break;
            const key = `${botRow.demo_account_id}:${botRow.strategy_key}`;
            if (this.inFlightEvaluations.has(key)) continue;

            this.inFlightEvaluations.add(key);
            const task = this._evaluateAndMaybeExecuteBot(botRow, snapshot)
                .catch(err => {
                    if (!this.shuttingDown) {
                        logEvent('error', 'bot.cycle_error', {
                            demoAccountId: botRow.demo_account_id,
                            strategyKey: botRow.strategy_key,
                            message: err.message
                        });
                    }
                })
                .finally(() => {
                    this.inFlightEvaluations.delete(key);
                    this.inFlightPromises.delete(task);
                });
            this.inFlightPromises.add(task);
        }
    }

    async _evaluateAndMaybeExecuteBot(botRow, snapshot) {
        const demoAccountId = botRow.demo_account_id;
        const strategyKey = botRow.strategy_key;
        const cacheKey = `${demoAccountId}:${strategyKey}`;

        // 1. Respect persisted emergency stop immediately
        if (botRow.emergency_stop) {
            await this.stopBot(demoAccountId, strategyKey, {
                sessionId: botRow.active_session_id,
                reason: 'Halted because emergency stop is active.'
            });
            return;
        }

        // 2. Verify session token is still valid (never run bots without valid auth!)
        const activeSession = await loadActiveSessionToken(this.pool, botRow.active_session_id);
        if (!activeSession) {
            await this.stopBot(demoAccountId, strategyKey, {
                sessionId: botRow.active_session_id,
                reason: 'Deriv session expired. Reconnect your Demo account to restart.'
            });
            return;
        }

        // 3. Enforce cooldown between automated entries
        if (botRow.last_signal_at) {
            const elapsedMs = Date.now() - new Date(botRow.last_signal_at).getTime();
            const cooldownMs = Number(botRow.cooldown_seconds || 15) * 1000;
            if (elapsedMs < cooldownMs) {
                this.lastEvaluatedReason.set(cacheKey, `Cooldown active (${Math.ceil((cooldownMs - elapsedMs) / 1000)}s remaining).`);
                return;
            }
        }

        // 4. Evaluate strategy rules + freshness + deduplication
        const evaluation = evaluateStrategy(
            strategyKey,
            snapshot,
            botRow.config_json || {},
            botRow.last_signal_key || null
        );

        this.lastEvaluatedReason.set(cacheKey, evaluation.reason);

        // Update heartbeat periodically
        await this.pool.query(
            `UPDATE public.demo_bot_configs
             SET worker_heartbeat_at = NOW()
             WHERE demo_account_id = $1 AND strategy_key = $2 AND status = 'running'`,
            [demoAccountId, strategyKey]
        );

        if (!evaluation.shouldTrade || !evaluation.direction) {
            return;
        }

        // 5. Claim signal atomically in DB so concurrent workers cannot fire the same signal twice
        const claimed = await withAccountLock(this.pool, demoAccountId, async client => {
            const freshBotRes = await client.query(
                `SELECT status, last_signal_key, last_signal_at, cooldown_seconds
                 FROM public.demo_bot_configs
                 WHERE demo_account_id = $1 AND strategy_key = $2
                 FOR UPDATE`,
                [demoAccountId, strategyKey]
            );
            const fb = freshBotRes.rows[0];
            if (!fb || fb.status !== 'running') return false;
            if (fb.last_signal_key && fb.last_signal_key === evaluation.signalKey) return false;

            const requestId = `bot_${strategyKey.slice(0, 6)}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

            await client.query(
                `UPDATE public.demo_bot_configs
                 SET last_signal_key = $3,
                     last_signal_at = NOW(),
                     last_trade_request_id = $4,
                     updated_at = NOW()
                 WHERE demo_account_id = $1 AND strategy_key = $2`,
                [demoAccountId, strategyKey, evaluation.signalKey, requestId]
            );
            return requestId;
        });

        if (!claimed) return;

        // 6. Execute Demo trade through full TradeService (enforces Demo ownership, risk limits, idempotency, monitoring)
        try {
            const result = await this.tradeService.executeDemoTrade({
                sessionId: activeSession.sessionId,
                accessToken: activeSession.accessToken,
                params: {
                    requestId: claimed,
                    market: botRow.market || 'R_100',
                    contractType: botRow.contract_type || 'rise_fall',
                    direction: evaluation.direction,
                    stake: Number(botRow.stake),
                    durationTicks: Number(botRow.duration_ticks || 5)
                },
                executionSource: 'bot',
                strategyKey,
                signalId: evaluation.signalKey,
                signalGeneratedAt: new Date(snapshot.receivedAtMs)
            });

            await this.pool.query(
                `UPDATE public.demo_bot_configs
                 SET last_error = NULL, last_error_at = NULL, updated_at = NOW()
                 WHERE demo_account_id = $1 AND strategy_key = $2`,
                [demoAccountId, strategyKey]
            );

            logEvent('info', 'bot.trade_executed', {
                demoAccountId,
                strategyKey,
                direction: evaluation.direction,
                requestId: claimed,
                contractId: result.trade && result.trade.contractId
            });
        } catch (execErr) {
            await this.pool.query(
                `UPDATE public.demo_bot_configs
                 SET last_error = $3, last_error_at = NOW(), updated_at = NOW()
                 WHERE demo_account_id = $1 AND strategy_key = $2`,
                [demoAccountId, strategyKey, String(execErr.message || 'Execution failed.').slice(0, 500)]
            );

            if (execErr.statusCode === 401 || execErr.code === 'SESSION_EXPIRED') {
                await this.stopBot(demoAccountId, strategyKey, {
                    sessionId: activeSession.sessionId,
                    reason: 'Deriv authorization expired during trade execution.'
                });
            }

            logEvent('warn', 'bot.trade_blocked_or_failed', {
                demoAccountId,
                strategyKey,
                code: execErr.code || null,
                message: execErr.message
            });
        }
    }

    async recoverOnBoot() {
        const res = await this.pool.query(
            `SELECT b.*, r.emergency_stop
             FROM public.demo_bot_configs b
             LEFT JOIN public.demo_risk_settings r ON r.demo_account_id = b.demo_account_id
             WHERE b.status = 'running'`
        );

        let activeCount = 0;
        for (const row of res.rows) {
            if (row.emergency_stop) {
                await this.stopBot(row.demo_account_id, row.strategy_key, {
                    reason: 'Stopped on boot recovery: emergency stop is active.'
                });
                continue;
            }
            const session = await loadActiveSessionToken(this.pool, row.active_session_id);
            if (!session) {
                await this.stopBot(row.demo_account_id, row.strategy_key, {
                    reason: 'Stopped on boot recovery: Deriv session expired.'
                });
                continue;
            }
            activeCount += 1;
        }

        if (activeCount > 0 && isBotTradingEnabled()) {
            this.marketEngine.ensureRunning();
            logEvent('info', 'bot_manager.boot_recovered', { activeBots: activeCount });
        }
        return { activeBots: activeCount };
    }

    async shutdown() {
        this.shuttingDown = true;
        this.marketEngine.off('tickSnapshot', this._boundTickHandler);
        this.marketEngine.stop();
        if (this.inFlightPromises.size > 0) {
            await Promise.allSettled([...this.inFlightPromises]);
        }
    }
}

module.exports = {
    BotManager
};
