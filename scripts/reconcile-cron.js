'use strict';

/**
 * Namecheap Shared Hosting Cron Watchdog
 *
 * Run via cPanel Cron Jobs (e.g. every 1-2 minutes):
 *   ~/nodevenv/trading.framaks.online/22/bin/node /home/<user>/trading.framaks.online/scripts/reconcile-cron.js
 *
 * Responsibilities:
 *  1. Reconciles any unsettled or ambiguous Demo trades in `demo_trade_records` against Deriv.
 *  2. Stops any bots whose Deriv OAuth session has expired or where emergency_stop is active.
 *  3. Optionally wakes the LiteSpeed `lsnode` app via POST /api/internal/reconcile if CRON_SECRET is set.
 */

require('dotenv').config({ quiet: true });

const { createPool } = require('../src/db');
const { DerivDemoClientPool } = require('../src/deriv/ws-client');
const { TradeLedgerAdapter } = require('../src/services/trade-ledger-adapter');
const { RiskService } = require('../src/services/risk-service');
const { ContractMonitor } = require('../src/services/contract-monitor');
const { MarketEngine } = require('../src/services/market-engine');
const { TradeService } = require('../src/services/trade-service');
const { BotManager } = require('../src/services/bot-manager');
const { logEvent } = require('../src/security');

async function main() {
    const pool = createPool({ max: 2 });
    const clientPool = new DerivDemoClientPool();
    const ledger = new TradeLedgerAdapter(pool);
    const riskService = new RiskService({ pool, ledger });
    const contractMonitor = new ContractMonitor({ pool, ledger, riskService, clientPool });
    const marketEngine = new MarketEngine();
    const tradeService = new TradeService({ pool, ledger, riskService, contractMonitor, clientPool });
    const botManager = new BotManager({ pool, ledger, riskService, tradeService, marketEngine });

    try {
        const reconciled = await contractMonitor.reconcileAllUnsettled();
        const recovered = await botManager.recoverOnBoot();

        // Stop marketEngine immediately in short-lived cron mode so script exits cleanly
        marketEngine.stop();

        // If active bots exist and CRON_SECRET is configured, ping the web app so lsnode stays awake
        if (recovered.activeBots > 0 && process.env.CRON_SECRET && process.env.APP_ORIGIN) {
            await fetch(`${process.env.APP_ORIGIN.replace(/\/+$/, '')}/api/internal/reconcile`, {
                method: 'POST',
                headers: { 'X-Cron-Secret': process.env.CRON_SECRET },
                signal: AbortSignal.timeout(10000)
            }).catch(err => {
                logEvent('warn', 'cron.wakeup_ping_failed', { message: err.message });
            });
        }

        logEvent('info', 'cron.reconcile_completed', {
            reconciledCount: reconciled.length,
            activeBots: recovered.activeBots
        });
    } finally {
        contractMonitor.stopAll();
        await botManager.shutdown();
        clientPool.closeAll();
        await pool.end().catch(() => {});
    }
}

main()
    .then(() => process.exit(0))
    .catch(err => {
        logEvent('error', 'cron.reconcile_failed', { message: err.message });
        process.exit(1);
    });
