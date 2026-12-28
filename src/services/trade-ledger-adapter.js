'use strict';

/**
 * Adaptive ledger repository for `public.demo_trade_records` + `public.demo_trade_metadata`.
 *
 * Introspects the existing `demo_trade_records` table once per pool so slight naming
 * differences in production (e.g. `maximum_purchase_price` vs `max_purchase_price`,
 * `status` vs `trade_status`, `quoted_at` vs `quote_timestamp`, or UPPERCASE vs lowercase
 * CHECK constraint enums) are handled safely without altering existing constraints.
 */

const COLUMN_CANDIDATES = {
    sessionId: ['session_id'],
    demoAccountId: ['demo_account_id'],
    accountType: ['account_type'],
    requestId: ['request_id'],
    proposalId: ['proposal_id'],
    contractId: ['contract_id'],
    market: ['market'],
    contractType: ['contract_type'],
    direction: ['direction'],
    barrier: ['barrier'],
    stake: ['stake'],
    currency: ['currency'],
    maxPurchasePrice: ['max_purchase_price', 'maximum_purchase_price'],
    actualPurchasePrice: ['actual_purchase_price'],
    potentialPayout: ['potential_payout'],
    profit: ['profit'],
    tradeStatus: ['trade_status', 'status'],
    errorMessage: ['error_message'],
    quoteTimestamp: ['quote_timestamp', 'quoted_at'],
    purchaseTimestamp: ['purchase_timestamp', 'purchased_at'],
    settlementTimestamp: ['settlement_timestamp', 'settled_at'],
    createdAt: ['created_at'],
    updatedAt: ['updated_at']
};

const OPEN_STATUS_GROUP = ['pending', 'submitted', 'ambiguous', 'purchased', 'open'];
const SETTLED_STATUS_GROUP = ['settled', 'won', 'lost'];
const FAILED_STATUS_GROUP = ['failed', 'rejected', 'cancelled'];

function extractAllowedLiterals(constraintDef) {
    if (!constraintDef) return null;
    const matches = [...constraintDef.matchAll(/'([^']+)'/g)].map(m => m[1]);
    return matches.length ? matches : null;
}

function matchConstraintValue(allowedList, preferredOrder) {
    if (!allowedList || !allowedList.length) {
        return preferredOrder[0];
    }
    const lowerMap = new Map(allowedList.map(v => [v.toLowerCase(), v]));
    for (const candidate of preferredOrder) {
        const hit = lowerMap.get(candidate.toLowerCase());
        if (hit) return hit;
    }
    return preferredOrder[0];
}

class TradeLedgerAdapter {
    constructor(pool) {
        this.pool = pool;
        this.metaPromise = null;
    }

    async getSchemaMeta(client = this.pool) {
        if (this.metaPromise) return this.metaPromise;
        this.metaPromise = this._introspect(client).catch(err => {
            this.metaPromise = null;
            throw err;
        });
        return this.metaPromise;
    }

    async _introspect(client) {
        const colRes = await client.query(
            `SELECT column_name
             FROM information_schema.columns
             WHERE table_schema = 'public'
               AND table_name = 'demo_trade_records'`
        );
        const existingCols = new Set(colRes.rows.map(r => r.column_name));

        const cols = {};
        for (const [logical, candidates] of Object.entries(COLUMN_CANDIDATES)) {
            const found = candidates.find(name => existingCols.has(name));
            if (!found) {
                throw new Error(`Required column for "${logical}" not found on demo_trade_records.`);
            }
            cols[logical] = found;
        }

        const chkRes = await client.query(
            `SELECT conname, pg_get_constraintdef(oid) AS def
             FROM pg_constraint
             WHERE conrelid = 'public.demo_trade_records'::regclass
               AND contype = 'c'`
        );

        const allowed = {
            accountType: null,
            contractType: null,
            direction: null,
            tradeStatus: null
        };

        for (const row of chkRes.rows) {
            const def = row.def || '';
            if (def.includes(cols.accountType)) {
                allowed.accountType = extractAllowedLiterals(def);
            }
            if (def.includes(cols.contractType)) {
                allowed.contractType = extractAllowedLiterals(def);
            }
            if (def.includes(cols.direction)) {
                allowed.direction = extractAllowedLiterals(def);
            }
            if (def.includes(cols.tradeStatus)) {
                allowed.tradeStatus = extractAllowedLiterals(def);
            }
        }

        const statuses = {
            quoted: matchConstraintValue(allowed.tradeStatus, ['quoted', 'pending']),
            pending: matchConstraintValue(allowed.tradeStatus, ['pending', 'submitted', 'quoted']),
            submitted: matchConstraintValue(allowed.tradeStatus, ['submitted', 'pending']),
            ambiguous: matchConstraintValue(allowed.tradeStatus, ['ambiguous', 'submitted', 'pending']),
            open: matchConstraintValue(allowed.tradeStatus, ['open', 'purchased']),
            purchased: matchConstraintValue(allowed.tradeStatus, ['purchased', 'open']),
            won: matchConstraintValue(allowed.tradeStatus, ['won', 'settled']),
            lost: matchConstraintValue(allowed.tradeStatus, ['lost', 'settled']),
            settled: matchConstraintValue(allowed.tradeStatus, ['settled', 'won']),
            failed: matchConstraintValue(allowed.tradeStatus, ['failed', 'rejected']),
            rejected: matchConstraintValue(allowed.tradeStatus, ['rejected', 'failed']),
            cancelled: matchConstraintValue(allowed.tradeStatus, ['cancelled', 'failed'])
        };

        const openStatuses = [...new Set([
            statuses.pending,
            statuses.submitted,
            statuses.ambiguous,
            statuses.purchased,
            statuses.open,
            ...OPEN_STATUS_GROUP
        ].map(s => s.toLowerCase()))];

        const settledStatuses = [...new Set([
            statuses.settled,
            statuses.won,
            statuses.lost,
            ...SETTLED_STATUS_GROUP
        ].map(s => s.toLowerCase()))];

        const failedStatuses = [...new Set([
            statuses.failed,
            statuses.rejected,
            statuses.cancelled,
            ...FAILED_STATUS_GROUP
        ].map(s => s.toLowerCase()))];

        return {
            cols,
            allowed,
            statuses,
            openStatuses,
            settledStatuses,
            failedStatuses
        };
    }

    mapContractType(meta, contractType, direction) {
        const candidates = contractType === 'over_under'
            ? ['over_under', direction, 'HIGHER', 'LOWER']
            : ['rise_fall', direction, 'CALL', 'PUT'];
        return matchConstraintValue(meta.allowed.contractType, candidates);
    }

    mapDirection(meta, direction) {
        const aliasMap = {
            CALL: ['CALL', 'RISE'],
            PUT: ['PUT', 'FALL'],
            HIGHER: ['HIGHER', 'OVER'],
            LOWER: ['LOWER', 'UNDER']
        };
        return matchConstraintValue(meta.allowed.direction, aliasMap[direction] || [direction]);
    }

    mapAccountType(meta) {
        return matchConstraintValue(meta.allowed.accountType, ['demo', 'DEMO']);
    }

    normalizeRow(meta, row) {
        if (!row) return null;
        const c = meta.cols;
        const rawStatus = String(row[c.tradeStatus] || '').toLowerCase();
        const profit = row[c.profit] !== null && row[c.profit] !== undefined
            ? Number(row[c.profit])
            : null;

        let outcome = 'pending';
        if (meta.settledStatuses.includes(rawStatus) || row.is_sold) {
            if (profit !== null) {
                outcome = profit > 0 ? 'won' : profit < 0 ? 'lost' : 'flat';
            } else {
                outcome = rawStatus === 'won' ? 'won' : rawStatus === 'lost' ? 'lost' : 'settled';
            }
        } else if (meta.failedStatuses.includes(rawStatus)) {
            outcome = 'failed';
        } else if (rawStatus === 'ambiguous' || row.ambiguous_reason) {
            outcome = 'ambiguous';
        } else if (row[c.contractId]) {
            outcome = 'open';
        }

        return {
            id: row.id !== undefined ? Number(row.id) : null,
            sessionId: row[c.sessionId],
            demoAccountId: row[c.demoAccountId],
            accountType: row[c.accountType],
            requestId: row[c.requestId],
            proposalId: row[c.proposalId] || null,
            contractId: row[c.contractId] ? String(row[c.contractId]) : null,
            market: row[c.market],
            contractType: row[c.contractType],
            direction: row[c.direction],
            barrier: row[c.barrier] || null,
            stake: Number(row[c.stake]),
            currency: row[c.currency],
            maxPurchasePrice: Number(row[c.maxPurchasePrice]),
            actualPurchasePrice: row[c.actualPurchasePrice] !== null && row[c.actualPurchasePrice] !== undefined
                ? Number(row[c.actualPurchasePrice])
                : null,
            potentialPayout: row[c.potentialPayout] !== null && row[c.potentialPayout] !== undefined
                ? Number(row[c.potentialPayout])
                : null,
            profit,
            tradeStatus: row[c.tradeStatus],
            outcome,
            errorMessage: row[c.errorMessage] || null,
            quoteTimestamp: row[c.quoteTimestamp] || null,
            purchaseTimestamp: row[c.purchaseTimestamp] || null,
            settlementTimestamp: row[c.settlementTimestamp] || null,
            createdAt: row[c.createdAt],
            updatedAt: row[c.updatedAt],
            executionSource: row.execution_source || 'manual',
            strategyKey: row.strategy_key || null,
            signalId: row.signal_id || null,
            durationTicks: row.duration_ticks ? Number(row.duration_ticks) : 5,
            entrySpot: row.entry_spot !== null && row.entry_spot !== undefined ? Number(row.entry_spot) : null,
            exitSpot: row.exit_spot !== null && row.exit_spot !== undefined ? Number(row.exit_spot) : null,
            isSold: Boolean(row.is_sold),
            reconciliationAttempts: row.reconciliation_attempts ? Number(row.reconciliation_attempts) : 0,
            ambiguousReason: row.ambiguous_reason || null
        };
    }

    async findByRequestId(requestId, client = this.pool) {
        const meta = await this.getSchemaMeta(client);
        const c = meta.cols;
        const res = await client.query(
            `SELECT r.*,
                    m.execution_source, m.strategy_key, m.signal_id, m.duration_ticks,
                    m.entry_spot, m.exit_spot, m.is_sold, m.reconciliation_attempts,
                    m.ambiguous_reason
             FROM public.demo_trade_records r
             LEFT JOIN public.demo_trade_metadata m ON m.request_id = r.${c.requestId}
             WHERE r.${c.requestId} = $1`,
            [requestId]
        );
        return res.rows.length ? this.normalizeRow(meta, res.rows[0]) : null;
    }

    async insertTradeRequest(client, trade) {
        const meta = await this.getSchemaMeta(client);
        const c = meta.cols;

        const mappedAccountType = this.mapAccountType(meta);
        const mappedContractType = this.mapContractType(meta, trade.contractType, trade.direction);
        const mappedDirection = this.mapDirection(meta, trade.direction);
        const initialStatus = meta.statuses.pending;

        const insertRes = await client.query(
            `INSERT INTO public.demo_trade_records (
                ${c.sessionId},
                ${c.demoAccountId},
                ${c.accountType},
                ${c.requestId},
                ${c.proposalId},
                ${c.market},
                ${c.contractType},
                ${c.direction},
                ${c.barrier},
                ${c.stake},
                ${c.currency},
                ${c.maxPurchasePrice},
                ${c.potentialPayout},
                ${c.tradeStatus},
                ${c.quoteTimestamp},
                ${c.createdAt},
                ${c.updatedAt}
             ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW(), NOW()
             )
             RETURNING *`,
            [
                trade.sessionId,
                trade.demoAccountId,
                mappedAccountType,
                trade.requestId,
                trade.proposalId || null,
                trade.market,
                mappedContractType,
                mappedDirection,
                trade.barrier || null,
                trade.stake,
                trade.currency,
                trade.maxPurchasePrice,
                trade.potentialPayout || null,
                initialStatus,
                trade.quoteTimestamp || new Date()
            ]
        );

        await client.query(
            `INSERT INTO public.demo_trade_metadata (
                request_id, demo_account_id, execution_source, strategy_key,
                signal_id, signal_generated_at, duration_ticks
             ) VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (request_id) DO NOTHING`,
            [
                trade.requestId,
                trade.demoAccountId,
                trade.executionSource || 'manual',
                trade.strategyKey || null,
                trade.signalId || null,
                trade.signalGeneratedAt || null,
                trade.durationTicks || 5
            ]
        );

        return this.normalizeRow(meta, {
            ...insertRes.rows[0],
            execution_source: trade.executionSource || 'manual',
            strategy_key: trade.strategyKey || null,
            signal_id: trade.signalId || null,
            duration_ticks: trade.durationTicks || 5,
            is_sold: false,
            reconciliation_attempts: 0
        });
    }

    async markPurchased(requestId, { contractId, actualPurchasePrice, potentialPayout, purchaseTimestamp }, client = this.pool) {
        const meta = await this.getSchemaMeta(client);
        const c = meta.cols;
        const openStatus = meta.statuses.open;

        await client.query(
            `UPDATE public.demo_trade_records
             SET ${c.contractId} = $2,
                 ${c.actualPurchasePrice} = $3,
                 ${c.potentialPayout} = COALESCE($4, ${c.potentialPayout}),
                 ${c.tradeStatus} = $5,
                 ${c.purchaseTimestamp} = COALESCE($6, NOW()),
                 ${c.errorMessage} = NULL,
                 ${c.updatedAt} = NOW()
             WHERE ${c.requestId} = $1`,
            [
                requestId,
                String(contractId),
                Number(actualPurchasePrice),
                potentialPayout !== undefined && potentialPayout !== null ? Number(potentialPayout) : null,
                openStatus,
                purchaseTimestamp || new Date()
            ]
        );

        await client.query(
            `UPDATE public.demo_trade_metadata
             SET ambiguous_reason = NULL,
                 deriv_status = 'open',
                 updated_at = NOW()
             WHERE request_id = $1`,
            [requestId]
        );

        return this.findByRequestId(requestId, client);
    }

    async markAmbiguous(requestId, reason, client = this.pool) {
        const meta = await this.getSchemaMeta(client);
        const c = meta.cols;

        await client.query(
            `UPDATE public.demo_trade_records
             SET ${c.tradeStatus} = $2,
                 ${c.errorMessage} = $3,
                 ${c.updatedAt} = NOW()
             WHERE ${c.requestId} = $1`,
            [requestId, meta.statuses.ambiguous, String(reason).slice(0, 500)]
        );

        await client.query(
            `UPDATE public.demo_trade_metadata
             SET ambiguous_reason = $2,
                 updated_at = NOW()
             WHERE request_id = $1`,
            [requestId, String(reason).slice(0, 500)]
        );

        return this.findByRequestId(requestId, client);
    }

    async markFailed(requestId, reason, { rejected = false } = {}, client = this.pool) {
        const meta = await this.getSchemaMeta(client);
        const c = meta.cols;
        const status = rejected ? meta.statuses.rejected : meta.statuses.failed;

        await client.query(
            `UPDATE public.demo_trade_records
             SET ${c.tradeStatus} = $2,
                 ${c.errorMessage} = $3,
                 ${c.updatedAt} = NOW()
             WHERE ${c.requestId} = $1`,
            [requestId, status, String(reason).slice(0, 500)]
        );

        await client.query(
            `UPDATE public.demo_trade_metadata
             SET ambiguous_reason = NULL,
                 deriv_status = $2,
                 updated_at = NOW()
             WHERE request_id = $1`,
            [requestId, rejected ? 'rejected' : 'failed']
        );

        return this.findByRequestId(requestId, client);
    }

    async markSettled(requestId, { contractId, profit, actualPurchasePrice, potentialPayout, entrySpot, exitSpot, derivStatus, settlementTimestamp }, client = this.pool) {
        const meta = await this.getSchemaMeta(client);
        const c = meta.cols;
        const numericProfit = Number(profit);
        const targetStatus = numericProfit > 0
            ? meta.statuses.won
            : numericProfit < 0
                ? meta.statuses.lost
                : meta.statuses.settled;

        await client.query(
            `UPDATE public.demo_trade_records
             SET ${c.contractId} = COALESCE($2, ${c.contractId}),
                 ${c.profit} = $3,
                 ${c.actualPurchasePrice} = COALESCE($4, ${c.actualPurchasePrice}),
                 ${c.potentialPayout} = COALESCE($5, ${c.potentialPayout}),
                 ${c.tradeStatus} = $6,
                 ${c.settlementTimestamp} = COALESCE($7, NOW()),
                 ${c.errorMessage} = NULL,
                 ${c.updatedAt} = NOW()
             WHERE ${c.requestId} = $1`,
            [
                requestId,
                contractId ? String(contractId) : null,
                numericProfit,
                actualPurchasePrice !== undefined && actualPurchasePrice !== null ? Number(actualPurchasePrice) : null,
                potentialPayout !== undefined && potentialPayout !== null ? Number(potentialPayout) : null,
                targetStatus,
                settlementTimestamp || new Date()
            ]
        );

        await client.query(
            `UPDATE public.demo_trade_metadata
             SET entry_spot = COALESCE($2, entry_spot),
                 exit_spot = COALESCE($3, exit_spot),
                 deriv_status = COALESCE($4, 'settled'),
                 is_sold = true,
                 ambiguous_reason = NULL,
                 last_reconciled_at = NOW(),
                 updated_at = NOW()
             WHERE request_id = $1`,
            [
                requestId,
                entrySpot !== undefined && entrySpot !== null ? Number(entrySpot) : null,
                exitSpot !== undefined && exitSpot !== null ? Number(exitSpot) : null,
                derivStatus || null
            ]
        );

        return this.findByRequestId(requestId, client);
    }

    async incrementReconciliationAttempt(requestId, client = this.pool) {
        await client.query(
            `UPDATE public.demo_trade_metadata
             SET reconciliation_attempts = reconciliation_attempts + 1,
                 last_reconciled_at = NOW(),
                 updated_at = NOW()
             WHERE request_id = $1`,
            [requestId]
        );
    }

    async listTradesForAccount(demoAccountId, { limit = 50, offset = 0 } = {}, client = this.pool) {
        const meta = await this.getSchemaMeta(client);
        const c = meta.cols;
        const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
        const safeOffset = Math.max(0, Number(offset) || 0);

        const res = await client.query(
            `SELECT r.*,
                    m.execution_source, m.strategy_key, m.signal_id, m.duration_ticks,
                    m.entry_spot, m.exit_spot, m.is_sold, m.reconciliation_attempts,
                    m.ambiguous_reason
             FROM public.demo_trade_records r
             LEFT JOIN public.demo_trade_metadata m ON m.request_id = r.${c.requestId}
             WHERE r.${c.demoAccountId} = $1
             ORDER BY r.${c.createdAt} DESC
             LIMIT $2 OFFSET $3`,
            [demoAccountId, safeLimit, safeOffset]
        );
        return res.rows.map(row => this.normalizeRow(meta, row));
    }

    async listUnsettledTrades(demoAccountId = null, client = this.pool) {
        const meta = await this.getSchemaMeta(client);
        const c = meta.cols;
        const params = [meta.openStatuses];
        let whereAccount = '';
        if (demoAccountId) {
            params.push(demoAccountId);
            whereAccount = `AND r.${c.demoAccountId} = $2`;
        }

        const res = await client.query(
            `SELECT r.*,
                    m.execution_source, m.strategy_key, m.signal_id, m.duration_ticks,
                    m.entry_spot, m.exit_spot, m.is_sold, m.reconciliation_attempts,
                    m.ambiguous_reason
             FROM public.demo_trade_records r
             LEFT JOIN public.demo_trade_metadata m ON m.request_id = r.${c.requestId}
             WHERE lower(r.${c.tradeStatus}) = ANY($1::text[])
               AND COALESCE(m.is_sold, false) = false
               ${whereAccount}
             ORDER BY r.${c.createdAt} ASC`,
            params
        );
        return res.rows.map(row => this.normalizeRow(meta, row));
    }

    async getAccountMetrics(demoAccountId, { strategyKey = null } = {}, client = this.pool) {
        const meta = await this.getSchemaMeta(client);
        const c = meta.cols;

        const params = [demoAccountId, meta.openStatuses, meta.settledStatuses];
        let strategyFilter = '';
        if (strategyKey) {
            params.push(strategyKey);
            strategyFilter = 'AND m.strategy_key = $4';
        }

        const summaryRes = await client.query(
            `SELECT
                COUNT(*) FILTER (WHERE r.${c.contractId} IS NOT NULL) AS purchased_count,
                COUNT(*) FILTER (
                    WHERE lower(r.${c.tradeStatus}) = ANY($2::text[])
                      AND COALESCE(m.is_sold, false) = false
                ) AS open_count,
                COUNT(*) FILTER (
                    WHERE lower(r.${c.tradeStatus}) = ANY($3::text[])
                       OR COALESCE(m.is_sold, false) = true
                ) AS settled_count,
                COUNT(*) FILTER (
                    WHERE (lower(r.${c.tradeStatus}) = ANY($3::text[]) OR COALESCE(m.is_sold, false) = true)
                      AND COALESCE(r.${c.profit}, 0) > 0
                ) AS winning_count,
                COUNT(*) FILTER (
                    WHERE (lower(r.${c.tradeStatus}) = ANY($3::text[]) OR COALESCE(m.is_sold, false) = true)
                      AND COALESCE(r.${c.profit}, 0) < 0
                ) AS losing_count,
                COALESCE(SUM(r.${c.profit}) FILTER (
                    WHERE lower(r.${c.tradeStatus}) = ANY($3::text[]) OR COALESCE(m.is_sold, false) = true
                ), 0) AS total_profit,
                COUNT(*) FILTER (
                    WHERE r.${c.createdAt} >= date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                      AND (r.${c.contractId} IS NOT NULL OR lower(r.${c.tradeStatus}) = ANY($2::text[]))
                ) AS daily_trade_count,
                COALESCE(SUM(r.${c.profit}) FILTER (
                    WHERE (lower(r.${c.tradeStatus}) = ANY($3::text[]) OR COALESCE(m.is_sold, false) = true)
                      AND COALESCE(r.${c.settlementTimestamp}, r.${c.updatedAt}) >= date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                ), 0) AS daily_profit,
                COALESCE(SUM(CASE WHEN r.${c.profit} < 0 THEN ABS(r.${c.profit}) ELSE 0 END) FILTER (
                    WHERE (lower(r.${c.tradeStatus}) = ANY($3::text[]) OR COALESCE(m.is_sold, false) = true)
                      AND COALESCE(r.${c.settlementTimestamp}, r.${c.updatedAt}) >= date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                ), 0) AS daily_gross_loss
             FROM public.demo_trade_records r
             LEFT JOIN public.demo_trade_metadata m ON m.request_id = r.${c.requestId}
             WHERE r.${c.demoAccountId} = $1
               ${strategyFilter}`,
            params
        );

        // Compute current consecutive losing streak from most recent settled trades today
        const streakParams = [demoAccountId, meta.settledStatuses];
        let streakStrategyFilter = '';
        if (strategyKey) {
            streakParams.push(strategyKey);
            streakStrategyFilter = 'AND m.strategy_key = $3';
        }
        const streakRes = await client.query(
            `SELECT r.${c.profit} AS profit
             FROM public.demo_trade_records r
             LEFT JOIN public.demo_trade_metadata m ON m.request_id = r.${c.requestId}
             WHERE r.${c.demoAccountId} = $1
               AND (lower(r.${c.tradeStatus}) = ANY($2::text[]) OR COALESCE(m.is_sold, false) = true)
               AND COALESCE(r.${c.settlementTimestamp}, r.${c.updatedAt}) >= date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
               ${streakStrategyFilter}
             ORDER BY COALESCE(r.${c.settlementTimestamp}, r.${c.updatedAt}) DESC
             LIMIT 50`,
            streakParams
        );

        let consecutiveLosses = 0;
        for (const row of streakRes.rows) {
            if (Number(row.profit) < 0) {
                consecutiveLosses += 1;
            } else {
                break;
            }
        }

        const row = summaryRes.rows[0] || {};
        const purchasedCount = Number(row.purchased_count || 0);
        const openCount = Number(row.open_count || 0);
        const settledCount = Number(row.settled_count || 0);
        const winningCount = Number(row.winning_count || 0);
        const losingCount = Number(row.losing_count || 0);
        const directionalSettled = winningCount + losingCount;
        const winRate = directionalSettled > 0
            ? Number(((winningCount / directionalSettled) * 100).toFixed(2))
            : null;
        const dailyProfit = Number(Number(row.daily_profit || 0).toFixed(4));
        const dailyNetLoss = dailyProfit < 0 ? Number(Math.abs(dailyProfit).toFixed(4)) : 0;

        return {
            purchasedCount,
            openCount,
            settledCount,
            winningCount,
            losingCount,
            winRate,
            totalProfit: Number(Number(row.total_profit || 0).toFixed(4)),
            dailyProfit,
            dailyNetLoss,
            dailyGrossLoss: Number(Number(row.daily_gross_loss || 0).toFixed(4)),
            dailyTradeCount: Number(row.daily_trade_count || 0),
            consecutiveLosses
        };
    }
}

module.exports = {
    TradeLedgerAdapter
};
