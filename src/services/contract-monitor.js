'use strict';

const { logEvent, loadActiveSessionToken } = require('../security');

const FALLBACK_POLL_INTERVAL_MS = 3000;
const MAX_WATCH_DURATION_MS = 120 * 1000;
const AMBIGUOUS_FAIL_AFTER_MS = 45 * 1000;
const AMBIGUOUS_MIN_ATTEMPTS = 2;

function isContractSettled(poc) {
    if (!poc) return false;
    const status = String(poc.status || '').toLowerCase();
    return Boolean(
        Number(poc.is_sold) === 1 ||
        poc.is_sold === true ||
        Number(poc.is_expired) === 1 ||
        poc.is_expired === true ||
        status === 'won' ||
        status === 'lost' ||
        status === 'sold'
    );
}

function parseFinite(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

class ContractMonitor {
    constructor({ pool, ledger, riskService, clientPool, patAppId = null }) {
        this.pool = pool;
        this.ledger = ledger;
        this.riskService = riskService;
        this.clientPool = clientPool;
        this.patAppId = patAppId;
        this.activeWatchers = new Map(); // requestId -> { cleanup }
    }

    async _getClientForTrade(trade, accessTokenOverride = null) {
        return this.clientPool.getClient({
            demoAccountId: trade.demoAccountId,
            patAppId: this.patAppId,
            getAccessToken: async () => {
                if (accessTokenOverride) return accessTokenOverride;
                const session = await loadActiveSessionToken(this.pool, trade.sessionId);
                return session ? session.accessToken : null;
            }
        });
    }

    async _applyOpenContractSnapshot(trade, poc) {
        if (!poc) return { settled: false, trade };

        if (!isContractSettled(poc)) {
            return { settled: false, trade };
        }

        const buyPrice = parseFinite(poc.buy_price) ?? trade.actualPurchasePrice ?? trade.stake;
        const sellPrice = parseFinite(poc.sell_price);
        let profit = parseFinite(poc.profit);
        if (profit === null && sellPrice !== null && buyPrice !== null) {
            profit = Number((sellPrice - buyPrice).toFixed(4));
        }
        if (profit === null) {
            profit = 0;
        }

        const payout = parseFinite(poc.payout) ?? trade.potentialPayout;
        const entrySpot = parseFinite(poc.entry_spot);
        const exitSpot = parseFinite(poc.exit_spot);
        const settleEpoch = parseFinite(poc.sell_time) || parseFinite(poc.exit_spot_time) || parseFinite(poc.date_expiry);
        const settlementTimestamp = settleEpoch ? new Date(settleEpoch * 1000) : new Date();

        const updated = await this.ledger.markSettled(trade.requestId, {
            contractId: poc.contract_id ? String(poc.contract_id) : trade.contractId,
            profit,
            actualPurchasePrice: buyPrice,
            potentialPayout: payout,
            entrySpot,
            exitSpot,
            derivStatus: poc.status || 'settled',
            settlementTimestamp
        });

        logEvent('info', 'trade.settled', {
            requestId: trade.requestId,
            demoAccountId: trade.demoAccountId,
            contractId: updated.contractId,
            profit: updated.profit,
            outcome: updated.outcome,
            strategyKey: updated.strategyKey
        });

        await this.riskService.enforcePostSettlementRisk(
            trade.demoAccountId,
            trade.strategyKey
        ).catch(err => {
            logEvent('error', 'risk.post_settlement_check_failed', {
                demoAccountId: trade.demoAccountId,
                message: err.message
            });
        });

        return { settled: true, trade: updated };
    }

    /**
     * Watches a known purchased contract until settled via proposal_open_contract
     * subscription + fallback polling so missed WS frames never stall settlement.
     */
    async watchContract(trade, { accessToken = null } = {}) {
        if (!trade || !trade.contractId) return;
        if (this.activeWatchers.has(trade.requestId)) return;

        let finished = false;
        let subscriptionId = null;
        let pollTimer = null;
        let maxTimer = null;
        let wsClient = null;

        const cleanup = async () => {
            if (finished) return;
            finished = true;
            if (pollTimer) clearInterval(pollTimer);
            if (maxTimer) clearTimeout(maxTimer);
            this.activeWatchers.delete(trade.requestId);
            if (subscriptionId && wsClient) {
                const subToForget = subscriptionId;
                subscriptionId = null;
                await wsClient.forget(subToForget);
            }
        };

        this.activeWatchers.set(trade.requestId, { cleanup });

        try {
            wsClient = await this._getClientForTrade(trade, accessToken);

            const handlePoc = async (poc, subId) => {
                if (finished) return;
                if (subId && !subscriptionId) subscriptionId = subId;
                try {
                    const res = await this._applyOpenContractSnapshot(trade, poc);
                    if (res.settled) {
                        await cleanup();
                    }
                } catch (err) {
                    logEvent('error', 'trade.monitor_update_failed', {
                        requestId: trade.requestId,
                        message: err.message
                    });
                }
            };

            const subRes = await wsClient.subscribeOpenContract(trade.contractId, handlePoc);
            if (subRes && subRes.subscriptionId) {
                subscriptionId = subRes.subscriptionId;
            }
            if (finished) return;

            pollTimer = setInterval(async () => {
                if (finished) return;
                try {
                    const latest = await this.ledger.findByRequestId(trade.requestId);
                    if (!latest || latest.isSold || ['won', 'lost', 'flat', 'settled', 'failed'].includes(latest.outcome)) {
                        await cleanup();
                        return;
                    }
                    const poc = await wsClient.getOpenContract(trade.contractId);
                    await handlePoc(poc, subscriptionId);
                } catch (err) {
                    logEvent('warn', 'trade.monitor_poll_error', {
                        requestId: trade.requestId,
                        message: err.message
                    });
                }
            }, FALLBACK_POLL_INTERVAL_MS);
            if (typeof pollTimer.unref === 'function') pollTimer.unref();

            maxTimer = setTimeout(() => {
                cleanup().catch(() => {});
            }, MAX_WATCH_DURATION_MS);
            if (typeof maxTimer.unref === 'function') maxTimer.unref();

        } catch (err) {
            logEvent('warn', 'trade.monitor_start_failed', {
                requestId: trade.requestId,
                contractId: trade.contractId,
                message: err.message
            });
            await cleanup();
        }
    }

    /**
     * Reconciles an open OR ambiguous trade against Deriv without EVER retrying buy.
     * - If contractId exists: inspects proposal_open_contract.
     * - If contractId is missing (ambiguous): inspects portfolio and recent statement
     *   to determine whether Deriv executed the purchase.
     */
    async reconcileTrade(tradeOrRequestId, { accessToken = null } = {}) {
        const trade = typeof tradeOrRequestId === 'string'
            ? await this.ledger.findByRequestId(tradeOrRequestId)
            : tradeOrRequestId;

        if (!trade) return null;
        if (trade.isSold || ['won', 'lost', 'flat', 'settled', 'failed'].includes(trade.outcome)) {
            return trade;
        }

        await this.ledger.incrementReconciliationAttempt(trade.requestId);
        const wsClient = await this._getClientForTrade(trade, accessToken);

        // Case 1: Contract ID already recorded -> inspect contract status directly
        if (trade.contractId) {
            const poc = await wsClient.getOpenContract(trade.contractId);
            const applied = await this._applyOpenContractSnapshot(trade, poc);
            if (!applied.settled) {
                this.watchContract(applied.trade, { accessToken }).catch(() => {});
            }
            return applied.trade;
        }

        // Case 2: Ambiguous purchase (no contractId recorded) -> check portfolio & statement
        const existingAccountTrades = await this.ledger.listTradesForAccount(trade.demoAccountId, { limit: 100 });
        const knownContractIds = new Set(
            existingAccountTrades
                .filter(t => t.contractId && t.requestId !== trade.requestId)
                .map(t => String(t.contractId))
        );

        const createdMs = new Date(trade.createdAt).getTime();
        const matchWindowSec = 90;

        // 2a. Check open portfolio contracts first
        const portfolio = await wsClient.getPortfolio();
        let matchedContractId = null;
        let matchedBuyPrice = null;
        let matchedPayout = null;
        let matchedPurchaseTime = null;

        for (const c of portfolio) {
            const cid = c.contract_id ? String(c.contract_id) : null;
            if (!cid || knownContractIds.has(cid)) continue;

            const symbol = c.underlying_symbol || c.symbol || '';
            const purchaseSec = parseFinite(c.purchase_time) || parseFinite(c.date_start);
            const buyPrice = parseFinite(c.buy_price);
            const timeDiffSec = purchaseSec ? Math.abs(purchaseSec - createdMs / 1000) : 0;
            const priceDiff = buyPrice !== null ? Math.abs(buyPrice - trade.stake) : 0;

            if (symbol === trade.market && timeDiffSec <= matchWindowSec && priceDiff <= 0.15) {
                matchedContractId = cid;
                matchedBuyPrice = buyPrice;
                matchedPayout = parseFinite(c.payout);
                matchedPurchaseTime = purchaseSec ? new Date(purchaseSec * 1000) : new Date();
                break;
            }
        }

        // 2b. Check recent statement transactions (handles fast 5-tick contracts that already settled!)
        if (!matchedContractId) {
            const transactions = await wsClient.getStatement({
                limit: 25,
                dateFrom: Math.max(0, createdMs - 120 * 1000)
            });

            for (const tx of transactions) {
                const cid = tx.contract_id ? String(tx.contract_id) : null;
                if (!cid || knownContractIds.has(cid)) continue;
                if (String(tx.action_type || '').toLowerCase() !== 'buy') continue;

                const txSec = parseFinite(tx.transaction_time);
                const amount = Math.abs(parseFinite(tx.amount) || 0);
                const timeDiffSec = txSec ? Math.abs(txSec - createdMs / 1000) : 0;
                const priceDiff = Math.abs(amount - trade.stake);

                if (timeDiffSec <= matchWindowSec && priceDiff <= 0.15) {
                    // Verify contract symbol via proposal_open_contract before claiming it
                    const candidatePoc = await wsClient.getOpenContract(cid).catch(() => null);
                    const candidateSymbol = candidatePoc && (candidatePoc.underlying_symbol || candidatePoc.symbol);
                    if (!candidateSymbol || candidateSymbol === trade.market) {
                        matchedContractId = cid;
                        matchedBuyPrice = amount || trade.stake;
                        matchedPayout = parseFinite(tx.payout) || (candidatePoc ? parseFinite(candidatePoc.payout) : null);
                        matchedPurchaseTime = txSec ? new Date(txSec * 1000) : new Date();
                        break;
                    }
                }
            }
        }

        if (matchedContractId) {
            const purchased = await this.ledger.markPurchased(trade.requestId, {
                contractId: matchedContractId,
                actualPurchasePrice: matchedBuyPrice ?? trade.stake,
                potentialPayout: matchedPayout ?? trade.potentialPayout,
                purchaseTimestamp: matchedPurchaseTime
            });

            logEvent('info', 'trade.ambiguous_reconciled_found', {
                requestId: trade.requestId,
                demoAccountId: trade.demoAccountId,
                contractId: matchedContractId
            });

            const poc = await wsClient.getOpenContract(matchedContractId);
            const applied = await this._applyOpenContractSnapshot(purchased, poc);
            if (!applied.settled) {
                this.watchContract(applied.trade, { accessToken }).catch(() => {});
            }
            return applied.trade;
        }

        // Not found yet: only resolve to failed once sufficiently aged & checked >= 2 times
        const latest = await this.ledger.findByRequestId(trade.requestId);
        const ageMs = Date.now() - createdMs;
        if (ageMs >= AMBIGUOUS_FAIL_AFTER_MS && latest.reconciliationAttempts >= AMBIGUOUS_MIN_ATTEMPTS) {
            const failed = await this.ledger.markFailed(
                trade.requestId,
                'Reconciled with Deriv: no contract was executed for this request.'
            );
            logEvent('warn', 'trade.ambiguous_reconciled_not_found', {
                requestId: trade.requestId,
                demoAccountId: trade.demoAccountId,
                attempts: latest.reconciliationAttempts
            });
            return failed;
        }

        return latest;
    }

    async reconcileAllUnsettled(demoAccountId = null, { accessToken = null } = {}) {
        const unsettled = await this.ledger.listUnsettledTrades(demoAccountId);
        const results = [];

        for (const trade of unsettled) {
            try {
                const updated = await this.reconcileTrade(trade, { accessToken });
                results.push({ requestId: trade.requestId, ok: true, outcome: updated && updated.outcome });
            } catch (err) {
                logEvent('warn', 'trade.reconcile_failed', {
                    requestId: trade.requestId,
                    demoAccountId: trade.demoAccountId,
                    message: err.message
                });
                results.push({ requestId: trade.requestId, ok: false, error: err.message });
            }
        }
        return results;
    }

    stopAll() {
        for (const watcher of this.activeWatchers.values()) {
            watcher.cleanup().catch(() => {});
        }
        this.activeWatchers.clear();
    }
}

module.exports = {
    ContractMonitor,
    isContractSettled
};
