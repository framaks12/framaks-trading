'use strict';

const crypto = require('crypto');
const {
    SUPPORTED_MARKETS,
    SUPPORTED_CONTRACT_TYPES,
    RISE_FALL_DIRECTIONS,
    OVER_UNDER_DIRECTIONS,
    HARD_MIN_STAKE,
    HARD_MAX_STAKE,
    DEFAULT_DURATION_TICKS,
    QUOTE_MAX_PRICE_SLIPPAGE_PCT
} = require('../config');
const { withAccountLock } = require('../db');
const { resolveVerifiedDemoAccount } = require('../deriv/rest');
const { logEvent } = require('../security');

function validateTradeParams(input) {
    const market = String(input.market || '').trim();
    const contractType = String(input.contractType || '').trim();
    const direction = String(input.direction || '').trim().toUpperCase();
    const stake = Number(input.stake);
    const durationTicks = input.durationTicks !== undefined
        ? Number(input.durationTicks)
        : DEFAULT_DURATION_TICKS;
    const rawBarrier = input.barrier !== undefined && input.barrier !== null
        ? String(input.barrier).trim()
        : '';

    if (!SUPPORTED_MARKETS.includes(market)) {
        const err = new Error(`Unsupported market "${market}".`);
        err.statusCode = 422;
        err.code = 'INVALID_MARKET';
        throw err;
    }

    if (!SUPPORTED_CONTRACT_TYPES.includes(contractType)) {
        const err = new Error(`Unsupported contract type "${contractType}".`);
        err.statusCode = 422;
        err.code = 'INVALID_CONTRACT_TYPE';
        throw err;
    }

    if (market === 'JD50' && contractType !== 'rise_fall') {
        const err = new Error('JD50 supports Rise / Fall contracts only.');
        err.statusCode = 422;
        err.code = 'UNSUPPORTED_MARKET_CONTRACT';
        throw err;
    }

    if (contractType === 'rise_fall' && !RISE_FALL_DIRECTIONS.includes(direction)) {
        const err = new Error('Rise / Fall requires direction CALL or PUT.');
        err.statusCode = 422;
        err.code = 'INVALID_DIRECTION';
        throw err;
    }

    if (contractType === 'over_under' && !OVER_UNDER_DIRECTIONS.includes(direction)) {
        const err = new Error('Over / Under requires direction HIGHER or LOWER.');
        err.statusCode = 422;
        err.code = 'INVALID_DIRECTION';
        throw err;
    }

    let barrier = null;
    if (contractType === 'over_under') {
        if (!/^[+-]?\d+(\.\d+)?$/.test(rawBarrier) ||
            !Number.isFinite(Number(rawBarrier)) ||
            Number(rawBarrier) === 0) {
            const err = new Error('Over / Under requires a valid non-zero numeric barrier (e.g. +0.50 or -0.50).');
            err.statusCode = 422;
            err.code = 'INVALID_BARRIER';
            throw err;
        }
        const numericBarrier = Number(rawBarrier);
        if (direction === 'HIGHER' && numericBarrier <= 0) {
            const err = new Error('OVER (HIGHER) requires a positive barrier.');
            err.statusCode = 422;
            err.code = 'INVALID_BARRIER';
            throw err;
        }
        if (direction === 'LOWER' && numericBarrier >= 0) {
            const err = new Error('UNDER (LOWER) requires a negative barrier.');
            err.statusCode = 422;
            err.code = 'INVALID_BARRIER';
            throw err;
        }
        barrier = rawBarrier;
    }

    if (!Number.isFinite(stake) || stake < HARD_MIN_STAKE || stake > HARD_MAX_STAKE) {
        const err = new Error(`Stake must be between ${HARD_MIN_STAKE} and ${HARD_MAX_STAKE}.`);
        err.statusCode = 422;
        err.code = 'INVALID_STAKE';
        throw err;
    }

    if (!Number.isInteger(durationTicks) || durationTicks < 1 || durationTicks > 10) {
        const err = new Error('Duration must be an integer between 1 and 10 ticks.');
        err.statusCode = 422;
        err.code = 'INVALID_DURATION';
        throw err;
    }

    // Optional caller maxPrice limit — cannot exceed stake * (1 + slippage)
    const hardMaxPrice = Number((stake * (1 + QUOTE_MAX_PRICE_SLIPPAGE_PCT)).toFixed(4));
    let maxPurchasePrice = hardMaxPrice;
    if (input.maxPrice !== undefined && input.maxPrice !== null && input.maxPrice !== '') {
        const suppliedMax = Number(input.maxPrice);
        if (!Number.isFinite(suppliedMax) || suppliedMax <= 0) {
            const err = new Error('Maximum purchase price must be a positive number.');
            err.statusCode = 422;
            err.code = 'INVALID_MAX_PRICE';
            throw err;
        }
        maxPurchasePrice = Number(Math.min(suppliedMax, hardMaxPrice).toFixed(4));
    }
    if (maxPurchasePrice < stake) {
        // Ensure max price is at least stake so Deriv stake-based buy doesn't always fail on rounding
        maxPurchasePrice = Number(stake.toFixed(4));
    }

    let requestId;
    if (input.requestId !== undefined && input.requestId !== null && input.requestId !== '') {
        const rawReqId = String(input.requestId).trim();
        if (!/^[A-Za-z0-9_-]{8,120}$/.test(rawReqId)) {
            const err = new Error('requestId must be 8-120 alphanumeric, dash, or underscore characters.');
            err.statusCode = 422;
            err.code = 'INVALID_REQUEST_ID';
            throw err;
        }
        requestId = rawReqId;
    } else {
        requestId = `req_${crypto.randomUUID().replace(/-/g, '')}`;
    }

    return {
        requestId,
        market,
        contractType,
        direction,
        barrier,
        stake: Number(stake.toFixed(4)),
        durationTicks,
        maxPurchasePrice
    };
}

class TradeService {
    constructor({ pool, ledger, riskService, contractMonitor, clientPool, restClient = null, patAppId = null }) {
        this.pool = pool;
        this.ledger = ledger;
        this.riskService = riskService;
        this.contractMonitor = contractMonitor;
        this.clientPool = clientPool;
        this.restClient = restClient || { resolveVerifiedDemoAccount };
        this.patAppId = patAppId;
    }

    /**
     * Requests a server-verified Demo price quote without purchasing.
     */
    async requestServerDemoQuote({ accessToken, params }) {
        const validated = validateTradeParams(params);
        const { demoAccount } = await this.restClient.resolveVerifiedDemoAccount(
            accessToken,
            this.patAppId ? { patAppId: this.patAppId } : {}
        );

        const wsClient = this.clientPool.getClient({
            demoAccountId: demoAccount.accountId,
            patAppId: this.patAppId,
            getAccessToken: async () => accessToken
        });

        const proposal = await wsClient.requestProposal({
            market: validated.market,
            contractType: validated.contractType,
            direction: validated.direction,
            barrier: validated.barrier,
            stake: validated.stake,
            currency: demoAccount.currency,
            durationTicks: validated.durationTicks
        });

        const askPrice = Number(proposal.ask_price);
        const payout = Number(proposal.payout);
        if (!proposal.id || !Number.isFinite(askPrice) || askPrice <= 0 || !Number.isFinite(payout) || payout <= 0) {
            const err = new Error('Deriv returned an invalid price proposal.');
            err.statusCode = 502;
            throw err;
        }

        return {
            demoAccountId: demoAccount.accountId,
            accountType: 'demo',
            market: validated.market,
            contractType: validated.contractType,
            direction: validated.direction,
            barrier: validated.barrier,
            stake: validated.stake,
            durationTicks: validated.durationTicks,
            currency: demoAccount.currency,
            askPrice,
            payout,
            spot: proposal.spot !== undefined ? Number(proposal.spot) : null,
            quotedAt: new Date().toISOString()
        };
    }

    /**
     * Full server-side Demo trade execution lifecycle:
     * 1. Independently validate inputs (ignore browser proposal IDs, prices, or account IDs).
     * 2. Independently verify Demo account ownership & live balance via Deriv REST.
     * 3. Under PostgreSQL account advisory lock:
     *    a. Enforce idempotency on `requestId`.
     *    b. Enforce ALL server-side risk limits atomically.
     *    c. Insert pending ledger row to reserve concurrent/daily slot.
     * 4. Request fresh Deriv proposal & validate ask_price <= maxPurchasePrice.
     * 5. Submit `buy` ONCE.
     * 6. Never blind-retry ambiguous responses; mark `ambiguous` and reconcile via Deriv.
     * 7. Record contract_id & start live settlement monitor.
     */
    async executeDemoTrade({
        sessionId,
        accessToken,
        params,
        executionSource = 'manual',
        strategyKey = null,
        signalId = null,
        signalGeneratedAt = null
    }) {
        const validated = validateTradeParams(params);

        // Step 1: Server-side verification of Demo account ownership (NEVER trust browser account ID)
        const { demoAccount } = await this.restClient.resolveVerifiedDemoAccount(
            accessToken,
            this.patAppId ? { patAppId: this.patAppId } : {}
        );

        // Non-negotiable Demo-only assertion
        if (String(demoAccount.accountType || '').toLowerCase() !== 'demo') {
            const err = new Error('Execution blocked: only verified Deriv Demo accounts are permitted.');
            err.statusCode = 403;
            err.code = 'DEMO_ONLY_VIOLATION';
            throw err;
        }

        // Step 2: Atomic idempotency + risk check + slot reservation inside PG advisory lock
        const reservation = await withAccountLock(this.pool, demoAccount.accountId, async client => {
            const existing = await this.ledger.findByRequestId(validated.requestId, client);
            if (existing) {
                if (existing.demoAccountId !== demoAccount.accountId) {
                    const err = new Error('Duplicate request ID belongs to a different account.');
                    err.statusCode = 409;
                    err.code = 'REQUEST_ID_CONFLICT';
                    throw err;
                }
                return { idempotentReplay: true, trade: existing };
            }

            const risk = await this.riskService.evaluateRiskLimits(client, {
                demoAccountId: demoAccount.accountId,
                stake: validated.stake,
                strategyKey,
                balance: demoAccount.balance,
                executionSource
            });

            if (!risk.allowed) {
                if (risk.shouldAutoStopBots) {
                    await this.riskService.stopBotsForRiskBreach(client, {
                        demoAccountId: demoAccount.accountId,
                        strategyKey: risk.code.startsWith('STRATEGY_') ? strategyKey : null,
                        reason: risk.reason,
                        code: risk.code
                    });
                }
                const err = new Error(risk.reason);
                err.statusCode = 409;
                err.code = risk.code;
                err.riskStatus = risk;
                throw err;
            }

            const inserted = await this.ledger.insertTradeRequest(client, {
                sessionId,
                demoAccountId: demoAccount.accountId,
                requestId: validated.requestId,
                proposalId: null,
                market: validated.market,
                contractType: validated.contractType,
                direction: validated.direction,
                barrier: validated.barrier,
                stake: validated.stake,
                currency: demoAccount.currency,
                maxPurchasePrice: validated.maxPurchasePrice,
                potentialPayout: null,
                quoteTimestamp: new Date(),
                executionSource,
                strategyKey,
                signalId,
                signalGeneratedAt,
                durationTicks: validated.durationTicks
            });

            return { idempotentReplay: false, trade: inserted };
        });

        if (reservation.idempotentReplay) {
            logEvent('info', 'trade.idempotent_replay', {
                requestId: validated.requestId,
                demoAccountId: demoAccount.accountId,
                outcome: reservation.trade.outcome
            });
            return {
                ok: true,
                idempotentReplay: true,
                trade: reservation.trade
            };
        }

        const wsClient = this.clientPool.getClient({
            demoAccountId: demoAccount.accountId,
            patAppId: this.patAppId,
            getAccessToken: async () => accessToken
        });

        // Step 3: Request fresh server-side proposal and independently validate it
        let proposal;
        try {
            proposal = await wsClient.requestProposal({
                market: validated.market,
                contractType: validated.contractType,
                direction: validated.direction,
                barrier: validated.barrier,
                stake: validated.stake,
                currency: demoAccount.currency,
                durationTicks: validated.durationTicks
            });

            const askPrice = Number(proposal.ask_price);
            const payout = Number(proposal.payout);
            if (!proposal.id ||
                typeof proposal.id !== 'string' ||
                !Number.isFinite(askPrice) || askPrice <= 0 ||
                !Number.isFinite(payout) || payout <= 0) {
                throw new Error('Deriv returned an incomplete or invalid proposal.');
            }

            if (askPrice > validated.maxPurchasePrice) {
                const err = new Error(
                    `Fresh proposal ask price (${askPrice.toFixed(2)}) exceeds maximum purchase price (${validated.maxPurchasePrice.toFixed(2)}).`
                );
                err.code = 'PRICE_LIMIT_EXCEEDED';
                throw err;
            }

            // Record validated proposal ID & payout before submitting buy
            const meta = await this.ledger.getSchemaMeta();
            const c = meta.cols;
            await this.pool.query(
                `UPDATE public.demo_trade_records
                 SET ${c.proposalId} = $2,
                     ${c.potentialPayout} = $3,
                     ${c.quoteTimestamp} = NOW(),
                     ${c.tradeStatus} = $4,
                     ${c.updatedAt} = NOW()
                 WHERE ${c.requestId} = $1`,
                [validated.requestId, proposal.id, payout, meta.statuses.submitted]
            );
        } catch (proposalErr) {
            await this.ledger.markFailed(
                validated.requestId,
                proposalErr.message || 'Proposal validation failed.',
                { rejected: true }
            );
            const err = new Error(proposalErr.message || 'Could not obtain a valid Demo proposal.');
            err.statusCode = proposalErr.code === 'PRICE_LIMIT_EXCEEDED' ? 409 : 502;
            err.code = proposalErr.code || 'PROPOSAL_FAILED';
            throw err;
        }

        // Step 4: Submit purchase ONCE — NEVER auto-retry on ambiguous outcome
        try {
            const buyResult = await wsClient.buyContract({
                proposalId: proposal.id,
                maxPrice: validated.maxPurchasePrice,
                passthrough: { request_id: validated.requestId }
            });

            const contractId = buyResult.contract_id;
            const actualPrice = Number(buyResult.buy_price);
            const payout = Number(buyResult.payout || proposal.payout);
            const purchaseTime = buyResult.purchase_time
                ? new Date(Number(buyResult.purchase_time) * 1000)
                : new Date();

            if (!contractId || !Number.isFinite(actualPrice) || actualPrice <= 0) {
                const ambErr = new Error('Deriv buy response missing contract_id; reconciling.');
                ambErr.ambiguous = true;
                ambErr.code = 'AMBIGUOUS_PURCHASE';
                throw ambErr;
            }

            const purchased = await this.ledger.markPurchased(validated.requestId, {
                contractId: String(contractId),
                actualPurchasePrice: actualPrice,
                potentialPayout: Number.isFinite(payout) ? payout : null,
                purchaseTimestamp: purchaseTime
            });

            logEvent('info', 'trade.purchased', {
                requestId: validated.requestId,
                demoAccountId: demoAccount.accountId,
                contractId: purchased.contractId,
                market: purchased.market,
                direction: purchased.direction,
                actualPurchasePrice: purchased.actualPurchasePrice,
                executionSource,
                strategyKey
            });

            // Start asynchronous settlement monitoring
            this.contractMonitor.watchContract(purchased, { accessToken }).catch(err => {
                logEvent('warn', 'trade.watch_dispatch_failed', {
                    requestId: validated.requestId,
                    message: err.message
                });
            });

            return {
                ok: true,
                idempotentReplay: false,
                trade: purchased
            };
        } catch (buyErr) {
            if (buyErr.ambiguous || buyErr.code === 'AMBIGUOUS_PURCHASE') {
                const ambiguousTrade = await this.ledger.markAmbiguous(
                    validated.requestId,
                    buyErr.message || 'Ambiguous purchase response; reconciling with Deriv.'
                );

                logEvent('warn', 'trade.ambiguous_purchase', {
                    requestId: validated.requestId,
                    demoAccountId: demoAccount.accountId,
                    message: buyErr.message
                });

                // Trigger immediate reconciliation (never a blind retry!)
                const reconciled = await this.contractMonitor
                    .reconcileTrade(ambiguousTrade, { accessToken })
                    .catch(() => ambiguousTrade);

                return {
                    ok: reconciled.outcome === 'open' || ['won', 'lost', 'flat', 'settled'].includes(reconciled.outcome),
                    ambiguous: reconciled.outcome === 'ambiguous',
                    trade: reconciled,
                    message: reconciled.outcome === 'ambiguous'
                        ? 'Purchase response was ambiguous. Reconciliation is in progress — do not retry blindly.'
                        : 'Purchase reconciled with Deriv.'
                };
            }

            // Explicit Deriv rejection (e.g. InsufficientBalance, ContractBuyValidationError)
            await this.ledger.markFailed(
                validated.requestId,
                buyErr.message || 'Deriv rejected the Demo purchase.',
                { rejected: true }
            );
            const err = new Error(buyErr.message || 'Deriv rejected the Demo purchase.');
            err.statusCode = 400;
            err.code = buyErr.code || 'PURCHASE_REJECTED';
            throw err;
        }
    }
}

module.exports = {
    validateTradeParams,
    TradeService
};
