'use strict';

const {
    DEFAULT_RISK_SETTINGS,
    HARD_MIN_STAKE,
    HARD_MAX_STAKE
} = require('../config');
const { withAccountLock } = require('../db');
const { logEvent } = require('../security');

function normalizeRiskRow(row) {
    return {
        demoAccountId: row.demo_account_id,
        maxStake: Number(row.max_stake),
        maxDailyLoss: Number(row.max_daily_loss),
        maxDailyTrades: Number(row.max_daily_trades),
        maxConcurrentOpen: Number(row.max_concurrent_open),
        maxConsecutiveLosses: Number(row.max_consecutive_losses),
        minAccountBalance: Number(row.min_account_balance),
        perStrategyMaxDailyLoss: Number(row.per_strategy_max_daily_loss),
        perStrategyMaxDailyTrades: Number(row.per_strategy_max_daily_trades),
        emergencyStop: Boolean(row.emergency_stop),
        emergencyStopReason: row.emergency_stop_reason || null,
        emergencyStoppedAt: row.emergency_stopped_at || null,
        updatedAt: row.updated_at
    };
}

class RiskService {
    constructor({ pool, ledger, onBotsHalted = null }) {
        this.pool = pool;
        this.ledger = ledger;
        this.onBotsHalted = onBotsHalted;
    }

    async logAuditEvent(client, { demoAccountId, sessionId = null, strategyKey = null, eventType, severity = 'info', message, details = {} }) {
        await client.query(
            `INSERT INTO public.demo_bot_events
             (demo_account_id, session_id, strategy_key, event_type, severity, message, details)
             VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
            [
                demoAccountId,
                sessionId,
                strategyKey,
                eventType,
                severity,
                String(message).slice(0, 500),
                JSON.stringify(details || {})
            ]
        );
    }

    async getOrCreateSettings(demoAccountId, client = this.pool) {
        await client.query(
            `INSERT INTO public.demo_risk_settings (
                demo_account_id,
                max_stake,
                max_daily_loss,
                max_daily_trades,
                max_concurrent_open,
                max_consecutive_losses,
                min_account_balance,
                per_strategy_max_daily_loss,
                per_strategy_max_daily_trades
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (demo_account_id) DO NOTHING`,
            [
                demoAccountId,
                DEFAULT_RISK_SETTINGS.maxStake,
                DEFAULT_RISK_SETTINGS.maxDailyLoss,
                DEFAULT_RISK_SETTINGS.maxDailyTrades,
                DEFAULT_RISK_SETTINGS.maxConcurrentOpen,
                DEFAULT_RISK_SETTINGS.maxConsecutiveLosses,
                DEFAULT_RISK_SETTINGS.minAccountBalance,
                DEFAULT_RISK_SETTINGS.perStrategyMaxDailyLoss,
                DEFAULT_RISK_SETTINGS.perStrategyMaxDailyTrades
            ]
        );

        const res = await client.query(
            `SELECT * FROM public.demo_risk_settings WHERE demo_account_id = $1`,
            [demoAccountId]
        );
        return normalizeRiskRow(res.rows[0]);
    }

    validateRiskUpdate(input) {
        const errors = [];
        const num = (v, field, min, max, integer = false) => {
            if (v === undefined || v === null || v === '') return undefined;
            const parsed = Number(v);
            if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
                errors.push(`${field} must be between ${min} and ${max}.`);
                return undefined;
            }
            if (integer && !Number.isInteger(parsed)) {
                errors.push(`${field} must be a whole number.`);
                return undefined;
            }
            return parsed;
        };

        const cleaned = {
            maxStake: num(input.maxStake, 'maxStake', HARD_MIN_STAKE, HARD_MAX_STAKE),
            maxDailyLoss: num(input.maxDailyLoss, 'maxDailyLoss', 0.35, 10000),
            maxDailyTrades: num(input.maxDailyTrades, 'maxDailyTrades', 1, 500, true),
            maxConcurrentOpen: num(input.maxConcurrentOpen, 'maxConcurrentOpen', 1, 10, true),
            maxConsecutiveLosses: num(input.maxConsecutiveLosses, 'maxConsecutiveLosses', 1, 50, true),
            minAccountBalance: num(input.minAccountBalance, 'minAccountBalance', 0, 1000000),
            perStrategyMaxDailyLoss: num(input.perStrategyMaxDailyLoss, 'perStrategyMaxDailyLoss', 0.35, 10000),
            perStrategyMaxDailyTrades: num(input.perStrategyMaxDailyTrades, 'perStrategyMaxDailyTrades', 1, 500, true)
        };

        if (errors.length) {
            const err = new Error(errors.join(' '));
            err.statusCode = 422;
            err.code = 'INVALID_RISK_SETTINGS';
            throw err;
        }
        return cleaned;
    }

    async updateSettings(demoAccountId, input, { sessionId = null } = {}) {
        const cleaned = this.validateRiskUpdate(input);

        return withAccountLock(this.pool, demoAccountId, async client => {
            const current = await this.getOrCreateSettings(demoAccountId, client);
            const next = {
                maxStake: cleaned.maxStake ?? current.maxStake,
                maxDailyLoss: cleaned.maxDailyLoss ?? current.maxDailyLoss,
                maxDailyTrades: cleaned.maxDailyTrades ?? current.maxDailyTrades,
                maxConcurrentOpen: cleaned.maxConcurrentOpen ?? current.maxConcurrentOpen,
                maxConsecutiveLosses: cleaned.maxConsecutiveLosses ?? current.maxConsecutiveLosses,
                minAccountBalance: cleaned.minAccountBalance ?? current.minAccountBalance,
                perStrategyMaxDailyLoss: cleaned.perStrategyMaxDailyLoss ?? current.perStrategyMaxDailyLoss,
                perStrategyMaxDailyTrades: cleaned.perStrategyMaxDailyTrades ?? current.perStrategyMaxDailyTrades
            };

            const res = await client.query(
                `UPDATE public.demo_risk_settings
                 SET max_stake = $2,
                     max_daily_loss = $3,
                     max_daily_trades = $4,
                     max_concurrent_open = $5,
                     max_consecutive_losses = $6,
                     min_account_balance = $7,
                     per_strategy_max_daily_loss = $8,
                     per_strategy_max_daily_trades = $9,
                     updated_at = NOW()
                 WHERE demo_account_id = $1
                 RETURNING *`,
                [
                    demoAccountId,
                    next.maxStake,
                    next.maxDailyLoss,
                    next.maxDailyTrades,
                    next.maxConcurrentOpen,
                    next.maxConsecutiveLosses,
                    next.minAccountBalance,
                    next.perStrategyMaxDailyLoss,
                    next.perStrategyMaxDailyTrades
                ]
            );

            await this.logAuditEvent(client, {
                demoAccountId,
                sessionId,
                eventType: 'risk_settings_updated',
                severity: 'info',
                message: 'Server-side Demo risk limits updated.',
                details: next
            });

            return normalizeRiskRow(res.rows[0]);
        });
    }

    /**
     * Evaluates ALL server-side risk controls inside an active locked transaction.
     * Returns { allowed, reason, code, settings, accountMetrics, strategyMetrics }.
     */
    async evaluateRiskLimits(client, { demoAccountId, stake, strategyKey = null, balance = null, executionSource = 'manual' }) {
        const settings = await this.getOrCreateSettings(demoAccountId, client);
        const accountMetrics = await this.ledger.getAccountMetrics(demoAccountId, {}, client);

        let strategyMetrics = null;
        let botConfig = null;
        if (strategyKey) {
            strategyMetrics = await this.ledger.getAccountMetrics(demoAccountId, { strategyKey }, client);
            const botRes = await client.query(
                `SELECT max_daily_loss, max_daily_trades, stake
                 FROM public.demo_bot_configs
                 WHERE demo_account_id = $1 AND strategy_key = $2`,
                [demoAccountId, strategyKey]
            );
            botConfig = botRes.rows[0] || null;
        }

        const deny = (code, reason, shouldAutoStopBots = false) => ({
            allowed: false,
            code,
            reason,
            shouldAutoStopBots,
            settings,
            accountMetrics,
            strategyMetrics
        });

        // 1. Global emergency stop
        if (settings.emergencyStop) {
            return deny(
                'EMERGENCY_STOP_ACTIVE',
                `Emergency stop is active${settings.emergencyStopReason ? ': ' + settings.emergencyStopReason : ''}. Reset emergency stop before trading.`,
                true
            );
        }

        // 2. Maximum stake per trade
        if (!Number.isFinite(stake) || stake < HARD_MIN_STAKE || stake > HARD_MAX_STAKE) {
            return deny(
                'STAKE_OUT_OF_HARD_BOUNDS',
                `Stake must be between ${HARD_MIN_STAKE} and ${HARD_MAX_STAKE}.`
            );
        }
        if (stake > settings.maxStake) {
            return deny(
                'MAX_STAKE_EXCEEDED',
                `Stake ${stake.toFixed(2)} exceeds maximum allowed stake per trade (${settings.maxStake.toFixed(2)}).`
            );
        }

        // 3. Minimum account balance
        if (balance !== null && Number.isFinite(Number(balance))) {
            const numericBalance = Number(balance);
            if (numericBalance < settings.minAccountBalance) {
                return deny(
                    'MIN_BALANCE_BREACHED',
                    `Demo balance (${numericBalance.toFixed(2)}) is below the minimum required balance (${settings.minAccountBalance.toFixed(2)}).`,
                    true
                );
            }
            if (numericBalance - stake < settings.minAccountBalance) {
                return deny(
                    'MIN_BALANCE_WOULD_BE_BREACHED',
                    `Stake ${stake.toFixed(2)} would reduce Demo balance below the minimum floor (${settings.minAccountBalance.toFixed(2)}).`,
                    executionSource === 'bot'
                );
            }
        }

        // 4. Maximum daily loss
        if (accountMetrics.dailyNetLoss >= settings.maxDailyLoss) {
            return deny(
                'MAX_DAILY_LOSS_REACHED',
                `Daily loss limit reached (${accountMetrics.dailyNetLoss.toFixed(2)} / ${settings.maxDailyLoss.toFixed(2)}). New trades are blocked.`,
                true
            );
        }
        if (accountMetrics.dailyNetLoss + stake > settings.maxDailyLoss) {
            const remaining = Math.max(0, settings.maxDailyLoss - accountMetrics.dailyNetLoss);
            return deny(
                'DAILY_LOSS_BUDGET_EXCEEDED',
                `Stake ${stake.toFixed(2)} exceeds remaining daily loss budget (${remaining.toFixed(2)}).`,
                executionSource === 'bot'
            );
        }

        // 5. Maximum daily trades
        if (accountMetrics.dailyTradeCount >= settings.maxDailyTrades) {
            return deny(
                'MAX_DAILY_TRADES_REACHED',
                `Maximum daily trades reached (${accountMetrics.dailyTradeCount} / ${settings.maxDailyTrades}).`,
                true
            );
        }

        // 6. Maximum concurrent open contracts (counts pending, submitted, ambiguous, open)
        if (accountMetrics.openCount >= settings.maxConcurrentOpen) {
            return deny(
                'MAX_CONCURRENT_OPEN_REACHED',
                `Maximum concurrent open contracts reached (${accountMetrics.openCount} / ${settings.maxConcurrentOpen}). Wait for open contracts to settle.`
            );
        }

        // 7. Maximum consecutive losses
        if (accountMetrics.consecutiveLosses >= settings.maxConsecutiveLosses) {
            return deny(
                'MAX_CONSECUTIVE_LOSSES_REACHED',
                `Maximum consecutive losses reached (${accountMetrics.consecutiveLosses} / ${settings.maxConsecutiveLosses}).`,
                true
            );
        }

        // 8 & 9. Per-strategy limits (for automated strategies)
        if (strategyKey && strategyMetrics) {
            const effectiveStrategyLossCap = botConfig
                ? Math.min(Number(botConfig.max_daily_loss), settings.perStrategyMaxDailyLoss)
                : settings.perStrategyMaxDailyLoss;
            const effectiveStrategyTradeCap = botConfig
                ? Math.min(Number(botConfig.max_daily_trades), settings.perStrategyMaxDailyTrades)
                : settings.perStrategyMaxDailyTrades;

            if (strategyMetrics.dailyNetLoss >= effectiveStrategyLossCap ||
                strategyMetrics.dailyNetLoss + stake > effectiveStrategyLossCap) {
                return deny(
                    'STRATEGY_DAILY_LOSS_REACHED',
                    `Strategy "${strategyKey}" reached its daily loss limit (${strategyMetrics.dailyNetLoss.toFixed(2)} / ${effectiveStrategyLossCap.toFixed(2)}).`,
                    true
                );
            }

            if (strategyMetrics.dailyTradeCount >= effectiveStrategyTradeCap) {
                return deny(
                    'STRATEGY_DAILY_TRADES_REACHED',
                    `Strategy "${strategyKey}" reached its daily trade limit (${strategyMetrics.dailyTradeCount} / ${effectiveStrategyTradeCap}).`,
                    true
                );
            }
        }

        return {
            allowed: true,
            code: 'OK',
            reason: 'Within all server-side Demo risk limits.',
            shouldAutoStopBots: false,
            settings,
            accountMetrics,
            strategyMetrics
        };
    }

    async stopBotsForRiskBreach(client, { demoAccountId, strategyKey = null, reason, code }) {
        let stoppedRows;
        if (strategyKey) {
            const res = await client.query(
                `UPDATE public.demo_bot_configs
                 SET status = 'stopped',
                     stopped_at = NOW(),
                     stop_reason = $3,
                     last_error = $3,
                     last_error_at = NOW(),
                     updated_at = NOW()
                 WHERE demo_account_id = $1
                   AND strategy_key = $2
                   AND status = 'running'
                 RETURNING strategy_key`,
                [demoAccountId, strategyKey, reason]
            );
            stoppedRows = res.rows;
        } else {
            const res = await client.query(
                `UPDATE public.demo_bot_configs
                 SET status = 'stopped',
                     stopped_at = NOW(),
                     stop_reason = $2,
                     last_error = $2,
                     last_error_at = NOW(),
                     updated_at = NOW()
                 WHERE demo_account_id = $1
                   AND status = 'running'
                 RETURNING strategy_key`,
                [demoAccountId, reason]
            );
            stoppedRows = res.rows;
        }

        if (stoppedRows.length > 0) {
            await this.logAuditEvent(client, {
                demoAccountId,
                strategyKey,
                eventType: 'risk_auto_shutdown',
                severity: 'warn',
                message: reason,
                details: { code, stoppedStrategies: stoppedRows.map(r => r.strategy_key) }
            });
            logEvent('warn', 'risk.auto_shutdown', {
                demoAccountId,
                strategyKey,
                code,
                stoppedCount: stoppedRows.length
            });
        }
        return stoppedRows.map(r => r.strategy_key);
    }

    async enforcePostSettlementRisk(demoAccountId, strategyKey = null, balance = null) {
        const stopped = await withAccountLock(this.pool, demoAccountId, async client => {
            const settings = await this.getOrCreateSettings(demoAccountId, client);
            const metrics = await this.ledger.getAccountMetrics(demoAccountId, {}, client);

            const breaches = [];
            if (metrics.dailyNetLoss >= settings.maxDailyLoss) {
                breaches.push({
                    code: 'MAX_DAILY_LOSS_REACHED',
                    reason: `Automatic bot shutdown: daily loss limit reached (${metrics.dailyNetLoss.toFixed(2)} / ${settings.maxDailyLoss.toFixed(2)}).`,
                    all: true
                });
            }
            if (metrics.dailyTradeCount >= settings.maxDailyTrades) {
                breaches.push({
                    code: 'MAX_DAILY_TRADES_REACHED',
                    reason: `Automatic bot shutdown: daily trade limit reached (${metrics.dailyTradeCount} / ${settings.maxDailyTrades}).`,
                    all: true
                });
            }
            if (metrics.consecutiveLosses >= settings.maxConsecutiveLosses) {
                breaches.push({
                    code: 'MAX_CONSECUTIVE_LOSSES_REACHED',
                    reason: `Automatic bot shutdown: consecutive loss limit reached (${metrics.consecutiveLosses} / ${settings.maxConsecutiveLosses}).`,
                    all: true
                });
            }
            if (balance !== null && Number.isFinite(Number(balance)) && Number(balance) < settings.minAccountBalance) {
                breaches.push({
                    code: 'MIN_BALANCE_BREACHED',
                    reason: `Automatic bot shutdown: Demo balance (${Number(balance).toFixed(2)}) dropped below minimum (${settings.minAccountBalance.toFixed(2)}).`,
                    all: true
                });
            }

            let haltedStrategies = [];
            for (const breach of breaches) {
                const stoppedNow = await this.stopBotsForRiskBreach(client, {
                    demoAccountId,
                    strategyKey: breach.all ? null : strategyKey,
                    reason: breach.reason,
                    code: breach.code
                });
                haltedStrategies.push(...stoppedNow);
            }

            if (strategyKey) {
                const stratMetrics = await this.ledger.getAccountMetrics(demoAccountId, { strategyKey }, client);
                const botRes = await client.query(
                    `SELECT max_daily_loss, max_daily_trades
                     FROM public.demo_bot_configs
                     WHERE demo_account_id = $1 AND strategy_key = $2`,
                    [demoAccountId, strategyKey]
                );
                const botRow = botRes.rows[0];
                const stratLossCap = botRow
                    ? Math.min(Number(botRow.max_daily_loss), settings.perStrategyMaxDailyLoss)
                    : settings.perStrategyMaxDailyLoss;
                const stratTradeCap = botRow
                    ? Math.min(Number(botRow.max_daily_trades), settings.perStrategyMaxDailyTrades)
                    : settings.perStrategyMaxDailyTrades;

                if (stratMetrics.dailyNetLoss >= stratLossCap) {
                    const s = await this.stopBotsForRiskBreach(client, {
                        demoAccountId,
                        strategyKey,
                        reason: `Automatic bot shutdown: strategy daily loss limit reached (${stratMetrics.dailyNetLoss.toFixed(2)} / ${stratLossCap.toFixed(2)}).`,
                        code: 'STRATEGY_DAILY_LOSS_REACHED'
                    });
                    haltedStrategies.push(...s);
                } else if (stratMetrics.dailyTradeCount >= stratTradeCap) {
                    const s = await this.stopBotsForRiskBreach(client, {
                        demoAccountId,
                        strategyKey,
                        reason: `Automatic bot shutdown: strategy daily trade limit reached (${stratMetrics.dailyTradeCount} / ${stratTradeCap}).`,
                        code: 'STRATEGY_DAILY_TRADES_REACHED'
                    });
                    haltedStrategies.push(...s);
                }
            }

            return [...new Set(haltedStrategies)];
        });

        if (stopped.length && typeof this.onBotsHalted === 'function') {
            this.onBotsHalted(demoAccountId, stopped);
        }
        return stopped;
    }

    async triggerEmergencyStop(demoAccountId, { sessionId = null, reason = 'Manual emergency stop triggered by user.' } = {}) {
        const result = await withAccountLock(this.pool, demoAccountId, async client => {
            await this.getOrCreateSettings(demoAccountId, client);

            const res = await client.query(
                `UPDATE public.demo_risk_settings
                 SET emergency_stop = true,
                     emergency_stop_reason = $2,
                     emergency_stopped_at = NOW(),
                     updated_at = NOW()
                 WHERE demo_account_id = $1
                 RETURNING *`,
                [demoAccountId, String(reason).slice(0, 500)]
            );

            const stoppedBotsRes = await client.query(
                `UPDATE public.demo_bot_configs
                 SET status = 'stopped',
                     stopped_at = NOW(),
                     stop_reason = $2,
                     updated_at = NOW()
                 WHERE demo_account_id = $1
                   AND status IN ('running', 'paused')
                 RETURNING strategy_key`,
                [demoAccountId, String(reason).slice(0, 500)]
            );

            await this.logAuditEvent(client, {
                demoAccountId,
                sessionId,
                eventType: 'emergency_stop_triggered',
                severity: 'critical',
                message: reason,
                details: { stoppedStrategies: stoppedBotsRes.rows.map(r => r.strategy_key) }
            });

            return {
                settings: normalizeRiskRow(res.rows[0]),
                stoppedStrategies: stoppedBotsRes.rows.map(r => r.strategy_key)
            };
        });

        logEvent('warn', 'risk.emergency_stop_triggered', {
            demoAccountId,
            stoppedStrategies: result.stoppedStrategies
        });

        if (typeof this.onBotsHalted === 'function') {
            this.onBotsHalted(demoAccountId, result.stoppedStrategies, { emergency: true });
        }

        return result;
    }

    async resetEmergencyStop(demoAccountId, { sessionId = null } = {}) {
        return withAccountLock(this.pool, demoAccountId, async client => {
            await this.getOrCreateSettings(demoAccountId, client);
            const res = await client.query(
                `UPDATE public.demo_risk_settings
                 SET emergency_stop = false,
                     emergency_stop_reason = NULL,
                     emergency_stopped_at = NULL,
                     updated_at = NOW()
                 WHERE demo_account_id = $1
                 RETURNING *`,
                [demoAccountId]
            );

            await this.logAuditEvent(client, {
                demoAccountId,
                sessionId,
                eventType: 'emergency_stop_reset',
                severity: 'info',
                message: 'Emergency stop cleared. Bots remain stopped until explicitly started.'
            });

            return normalizeRiskRow(res.rows[0]);
        });
    }

    async getRiskStatus(demoAccountId, balance = null) {
        const settings = await this.getOrCreateSettings(demoAccountId);
        const metrics = await this.ledger.getAccountMetrics(demoAccountId);
        const check = await this.evaluateRiskLimits(this.pool, {
            demoAccountId,
            stake: HARD_MIN_STAKE,
            balance
        });

        return {
            settings,
            metrics,
            canTrade: check.allowed,
            blockingCode: check.allowed ? null : check.code,
            blockingReason: check.allowed ? null : check.reason,
            remainingDailyLossBudget: Number(Math.max(0, settings.maxDailyLoss - metrics.dailyNetLoss).toFixed(4)),
            remainingDailyTrades: Math.max(0, settings.maxDailyTrades - metrics.dailyTradeCount),
            remainingConcurrentSlots: Math.max(0, settings.maxConcurrentOpen - metrics.openCount)
        };
    }
}

module.exports = {
    RiskService
};
