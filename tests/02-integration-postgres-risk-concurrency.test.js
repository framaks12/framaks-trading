'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const EventEmitter = require('events');

process.env.PGHOST = process.env.PGHOST || '127.0.0.1';
process.env.PGPORT = process.env.PGPORT || '5432';
process.env.PGDATABASE = process.env.PGDATABASE || 'framaks_trading_dev';
process.env.PGUSER = process.env.PGUSER || 'framaks_user';
process.env.PGPASSWORD = process.env.PGPASSWORD || 'framaks_dev_pass';
process.env.SESSION_SIGNING_SECRET = '1'.repeat(64);
process.env.DERIV_TOKEN_ENCRYPTION_KEY = '2'.repeat(64);
process.env.DERIV_APP_ID = '99999';
process.env.APP_ORIGIN = 'https://trading.framaks.online';
process.env.ALLOW_INSECURE_LOCAL_COOKIE = 'true';
process.env.CRON_SECRET = 'cron_test_secret_1234567890';

const { createApp } = require('../src/create-app');
const security = require('../src/security');

/**
 * Deterministic mock Deriv Demo WS client implementing the exact DerivDemoWsClient interface.
 */
class MockDerivDemoWsClient extends EventEmitter {
    constructor(state) {
        super();
        this.state = state;
    }

    async requestProposal({ market, contractType, direction, stake }) {
        this.state.proposalCount += 1;
        if (this.state.nextProposalPrice !== null) {
            const p = this.state.nextProposalPrice;
            this.state.nextProposalPrice = null;
            return { id: `prop_${this.state.proposalCount}`, ask_price: p, payout: p * 1.9, spot: 350.12 };
        }
        return {
            id: `prop_${this.state.proposalCount}_${crypto.randomBytes(4).toString('hex')}`,
            ask_price: Number(stake),
            payout: Number((stake * 1.92).toFixed(2)),
            spot: 350.12,
            market,
            contractType,
            direction
        };
    }

    async buyContract({ proposalId, maxPrice }) {
        this.state.buyCount += 1;

        if (this.state.simulateAmbiguousNextBuy) {
            this.state.simulateAmbiguousNextBuy = false;
            const cid = String(700000 + this.state.buyCount);
            // Simulate Deriv actually executed the contract before WS dropped
            this.state.contracts.set(cid, {
                contract_id: Number(cid),
                underlying_symbol: this.state.lastMarket || 'R_100',
                buy_price: String(Math.min(maxPrice, 1)),
                payout: '1.92',
                profit: '0.92',
                entry_spot: '350.10',
                exit_spot: '350.45',
                status: 'won',
                is_sold: 1,
                purchase_time: Math.floor(Date.now() / 1000),
                sell_time: Math.floor(Date.now() / 1000) + 5
            });
            const err = new Error('Simulated WS timeout on buy');
            err.code = 'AMBIGUOUS_PURCHASE';
            err.ambiguous = true;
            throw err;
        }

        const cid = String(800000 + this.state.buyCount);
        const buyPrice = Number(this.state.nextBuyPrice ?? Math.min(maxPrice, 1));
        const nextProfit = this.state.profitQueue.length ? this.state.profitQueue.shift() : 0.92;
        const settledImmediately = Boolean(this.state.settleImmediately);

        this.state.contracts.set(cid, {
            contract_id: Number(cid),
            underlying_symbol: this.state.lastMarket || 'R_100',
            buy_price: String(buyPrice),
            payout: String((buyPrice * 1.92).toFixed(2)),
            profit: String(nextProfit),
            entry_spot: '350.10',
            exit_spot: nextProfit > 0 ? '350.60' : '349.40',
            status: settledImmediately ? (nextProfit > 0 ? 'won' : 'lost') : 'open',
            is_sold: settledImmediately ? 1 : 0,
            purchase_time: Math.floor(Date.now() / 1000),
            sell_time: settledImmediately ? Math.floor(Date.now() / 1000) + 5 : null
        });

        return {
            contract_id: Number(cid),
            buy_price: String(buyPrice),
            payout: String((buyPrice * 1.92).toFixed(2)),
            purchase_time: Math.floor(Date.now() / 1000),
            proposalId
        };
    }

    async subscribeOpenContract(contractId, onUpdate) {
        const c = this.state.contracts.get(String(contractId));
        if (c && Number(c.is_sold) === 1) {
            setImmediate(() => onUpdate(c, `sub_${contractId}`));
        }
        return { subscriptionId: `sub_${contractId}`, contract: c || null };
    }

    async getOpenContract(contractId) {
        return this.state.contracts.get(String(contractId)) || null;
    }

    async forget() {}

    async getPortfolio() {
        return [...this.state.contracts.values()].filter(c => Number(c.is_sold) === 0);
    }

    async getStatement() {
        return [...this.state.contracts.values()].map(c => ({
            action_type: 'buy',
            amount: -Number(c.buy_price),
            contract_id: c.contract_id,
            payout: Number(c.payout),
            transaction_time: c.purchase_time
        }));
    }

    close() {}
}

class MockClientPool {
    constructor(state) {
        this.state = state;
        this.client = new MockDerivDemoWsClient(state);
    }
    getClient() { return this.client; }
    closeAccount() {}
    closeAll() {}
}

function createMockRest(state) {
    return {
        fetchDerivAccounts: async () => state.accounts,
        resolveVerifiedDemoAccount: async (token, opts = {}) => {
            const demo = state.accounts.find(a => String(a.accountType).toLowerCase() === 'demo');
            if (!demo) {
                const err = new Error('A verified Deriv Demo account is required.');
                err.statusCode = 403;
                err.code = 'DEMO_ACCOUNT_REQUIRED';
                throw err;
            }
            if (opts.expectedDemoAccountId && opts.expectedDemoAccountId !== demo.accountId) {
                const err = new Error('Demo account mismatch.');
                err.statusCode = 403;
                throw err;
            }
            return { demoAccount: demo, accounts: state.accounts };
        },
        requestDemoOtpUrl: async (token, demoAccountId) => ({
            url: `wss://api.derivws.com/trading/v1/options/ws/demo?otp=mock_otp_${demoAccountId}`,
            expiresIn: 120,
            accountType: 'demo',
            demoAccountId
        })
    };
}

async function seedSession(pool, sessionId, token = 'mock_oauth_token', expiresInSec = 3600) {
    const enc = security.encryptToken(token);
    await pool.query(
        `INSERT INTO public.deriv_sessions
         (session_id, access_token_ciphertext, access_token_iv, access_token_auth_tag, token_expires_at)
         VALUES ($1, $2, $3, $4, NOW() + ($5 || ' seconds')::interval)`,
        [sessionId, enc.ciphertext, enc.iv, enc.authTag, String(expiresInSec)]
    );
    const sig = security.signSession(sessionId);
    return `framaks_deriv_session=${sessionId}.${sig}`;
}

async function resetTables(pool) {
    await pool.query('TRUNCATE public.demo_trade_records, public.demo_trade_metadata, public.demo_risk_settings, public.demo_bot_configs, public.demo_bot_events, public.deriv_sessions RESTART IDENTITY');
}

function createNoopMarketEngine() {
    const emitter = new EventEmitter();
    emitter.ensureRunning = () => {};
    emitter.stop = () => {};
    emitter.getLatestSnapshot = () => null;
    return emitter;
}

test('Full PostgreSQL integration: Auth, Demo-only, Idempotency, Ambiguous Reconciliation, Risk Limits, Concurrency, Bots & Restart Recovery', async () => {
    const demoAccountId = 'DOT_TEST_1001';
    const mockState = {
        accounts: [
            { accountId: demoAccountId, accountType: 'demo', currency: 'USD', balance: 1000, rawBalance: '1000.00', status: 'active', group: 'demo' },
            { accountId: 'ROT_REAL_9999', accountType: 'real', currency: 'USD', balance: 500, rawBalance: '500.00', status: 'active', group: 'real' }
        ],
        proposalCount: 0,
        buyCount: 0,
        nextProposalPrice: null,
        nextBuyPrice: null,
        simulateAmbiguousNextBuy: false,
        settleImmediately: false,
        profitQueue: [],
        lastMarket: 'R_100',
        contracts: new Map()
    };

    const marketEngine = createNoopMarketEngine();
    const runtime = createApp({
        restClient: createMockRest(mockState),
        clientPool: new MockClientPool(mockState),
        marketEngine
    });

    await resetTables(runtime.pool);
    const server = await new Promise(resolve => {
        const s = runtime.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
        // 1. Health, static index, Helmet CSP, and .bak 404 verification
        const healthRes = await fetch(`${baseUrl}/api/health`);
        const health = await healthRes.json();
        assert.equal(healthRes.status, 200);
        assert.equal(health.ok, true);
        assert.equal(health.database, 'connected');
        assert.ok(healthRes.headers.get('content-security-policy').includes('wss://api.derivws.com'));

        const indexRes = await fetch(`${baseUrl}/`);
        assert.equal(indexRes.status, 200);
        const bakRes = await fetch(`${baseUrl}/index.html.phase1-test.bak`);
        assert.equal(bakRes.status, 404);

        // 2. Seed authenticated Demo session
        const sessionId = crypto.randomBytes(32).toString('hex');
        const cookie = await seedSession(runtime.pool, sessionId);

        const api = (path, opts = {}) => fetch(`${baseUrl}${path}`, {
            ...opts,
            headers: {
                Cookie: cookie,
                Origin: 'https://trading.framaks.online',
                'Content-Type': 'application/json',
                ...(opts.headers || {})
            }
        });

        // Verify Origin CSRF protection blocks cross-origin POST
        const badOrigin = await fetch(`${baseUrl}/api/demo/trades/execute`, {
            method: 'POST',
            headers: { Cookie: cookie, Origin: 'https://evil.example', 'Content-Type': 'application/json' },
            body: JSON.stringify({ market: 'R_100', contractType: 'rise_fall', direction: 'CALL', stake: 1 })
        });
        assert.equal(badOrigin.status, 403);

        // 3. Concurrency lock test: maxConcurrentOpen = 1, fire 5 simultaneous executions!
        mockState.settleImmediately = false;
        const concurrentResults = await Promise.all(
            [1, 2, 3, 4, 5].map(i =>
                api('/api/demo/trades/execute', {
                    method: 'POST',
                    body: JSON.stringify({
                        requestId: `conc_req_${i}_000001`,
                        market: 'R_100',
                        contractType: 'rise_fall',
                        direction: 'CALL',
                        stake: 1,
                        // Spoofed browser fields must be completely ignored!
                        accountId: 'ROT_REAL_9999',
                        accountType: 'real',
                        proposalId: 'spoofed_proposal'
                    })
                }).then(async r => ({ status: r.status, body: await r.json() }))
            )
        );

        const succeeded = concurrentResults.filter(r => r.status === 200);
        const blocked = concurrentResults.filter(r => r.status === 409);
        assert.equal(succeeded.length, 1, 'Advisory lock must allow exactly 1 concurrent open trade');
        assert.equal(blocked.length, 4, 'Other 4 concurrent trades must be blocked by maxConcurrentOpen=1');
        assert.equal(succeeded[0].body.trade.demoAccountId, demoAccountId);
        assert.equal(mockState.buyCount, 1);

        // 4. Idempotency replay: sending same requestId returns existing trade with ZERO new buy
        const replayRes = await api('/api/demo/trades/execute', {
            method: 'POST',
            body: JSON.stringify({
                requestId: succeeded[0].body.trade.requestId,
                market: 'R_100',
                contractType: 'rise_fall',
                direction: 'CALL',
                stake: 1
            })
        });
        const replayBody = await replayRes.json();
        assert.equal(replayRes.status, 200);
        assert.equal(replayBody.idempotentReplay, true);
        assert.equal(mockState.buyCount, 1);

        // 5. Simulate server restart recovery while contract #1 settles!
        const firstContractId = succeeded[0].body.trade.contractId;
        const firstContract = mockState.contracts.get(firstContractId);
        firstContract.is_sold = 1;
        firstContract.status = 'won';
        firstContract.profit = '0.92';
        firstContract.sell_time = Math.floor(Date.now() / 1000);

        const bootRecovery = await runtime.recoverOnBoot();
        assert.ok(bootRecovery.reconciled.length >= 1);

        const afterRestartTrade = await runtime.ledger.findByRequestId(succeeded[0].body.trade.requestId);
        assert.equal(afterRestartTrade.outcome, 'won');
        assert.equal(afterRestartTrade.profit, 0.92);

        // 6. Ambiguous purchase reconciliation (no blind retry!)
        mockState.simulateAmbiguousNextBuy = true;
        const buyBeforeAmbig = mockState.buyCount;
        const ambigRes = await api('/api/demo/trades/execute', {
            method: 'POST',
            body: JSON.stringify({
                requestId: 'ambig_req_0000001',
                market: 'R_100',
                contractType: 'rise_fall',
                direction: 'PUT',
                stake: 1
            })
        });
        const ambigBody = await ambigRes.json();
        assert.equal(mockState.buyCount, buyBeforeAmbig + 1, 'Must submit buy ONCE and never blind retry');
        assert.equal(ambigBody.trade.outcome, 'won', 'Ambiguous purchase must be reconciled via Deriv statement');
        assert.ok(ambigBody.trade.contractId);

        // 7. Max price limit protection
        mockState.nextProposalPrice = 1.50;
        const priceLimitRes = await api('/api/demo/trades/execute', {
            method: 'POST',
            body: JSON.stringify({
                requestId: 'price_cap_000001',
                market: 'R_100',
                contractType: 'rise_fall',
                direction: 'CALL',
                stake: 1,
                maxPrice: 1.01
            })
        });
        assert.equal(priceLimitRes.status, 409);
        assert.equal((await priceLimitRes.json()).code, 'PRICE_LIMIT_EXCEEDED');

        // 8. Risk limits + automatic bot shutdown on consecutive losses & daily loss!
        await api('/api/demo/risk', {
            method: 'PUT',
            body: JSON.stringify({
                maxStake: 3,
                maxDailyLoss: 5,
                maxDailyTrades: 20,
                maxConcurrentOpen: 1,
                maxConsecutiveLosses: 2,
                minAccountBalance: 100
            })
        });

        // Exceeding maxStake is blocked
        const stakeBlock = await api('/api/demo/trades/execute', {
            method: 'POST',
            body: JSON.stringify({ requestId: 'overstake_00001', market: 'R_100', contractType: 'rise_fall', direction: 'CALL', stake: 4 })
        });
        assert.equal(stakeBlock.status, 409);
        assert.equal((await stakeBlock.json()).code, 'MAX_STAKE_EXCEEDED');

        // Start all 3 bots
        for (const strat of ['v100_momentum_scalper', 'ema_strategy', 'rsi_strategy']) {
            const startRes = await api(`/api/demo/bots/${strat}/start`, { method: 'POST', body: '{}' });
            assert.equal(startRes.status, 200);
            assert.equal((await startRes.json()).bot.status, 'running');
        }

        // Feed a fresh qualifying tick snapshot to trigger bots -> concurrency lock enforces maxConcurrentOpen=1
        mockState.settleImmediately = true;
        mockState.profitQueue = [-1.0, -1.0]; // 2 losses -> hits maxConsecutiveLosses=2!
        const snapNow = Date.now();
        await runtime.botManager.handleTickSnapshot({
            symbol: 'R_100',
            price: 350.5,
            epoch: Math.floor(snapNow / 1000),
            receivedAtMs: snapNow,
            ema9: 350.5, ema21: 350.2, ema50: 349.8,
            rsi14: 60, prevRsi14: 56,
            bias: 'Bullish',
            separationPct: 0.08,
            momentumUp: true, momentumDown: false,
            qualityFilter: {
                direction: 'Bullish',
                separationPct: 0.08,
                momentumUp: true,
                momentumDown: false,
                stableTicks: 3,
                decision: 'PASS',
                episodeId: 'qf_bullish_1',
                emaStableTicks: 3,
                emaEpisodeId: 'ema_bullish_1'
            },
            rsiEpisodeId: 'bullish_1'
        });

        // Allow async settlement callbacks to complete
        await new Promise(r => setTimeout(r, 150));

        // Execute a second losing trade to trigger consecutive loss auto-shutdown
        await api('/api/demo/trades/execute', {
            method: 'POST',
            body: JSON.stringify({ requestId: 'loss_streak_002', market: 'R_100', contractType: 'rise_fall', direction: 'CALL', stake: 1 })
        });
        await new Promise(r => setTimeout(r, 150));

        const botsAfterStreak = await (await api('/api/demo/bots')).json();
        assert.ok(botsAfterStreak.bots.every(b => b.status === 'stopped'), 'All running bots must auto-stop on maxConsecutiveLosses breach');

        // 9. Emergency Stop halts everything and persists
        const emRes = await api('/api/demo/emergency-stop', {
            method: 'POST',
            body: JSON.stringify({ reason: 'Automated safety test' })
        });
        assert.equal(emRes.status, 200);
        const blockedByEm = await api('/api/demo/trades/execute', {
            method: 'POST',
            body: JSON.stringify({ requestId: 'em_block_000001', market: 'R_100', contractType: 'rise_fall', direction: 'CALL', stake: 1 })
        });
        assert.equal(blockedByEm.status, 409);
        assert.equal((await blockedByEm.json()).code, 'EMERGENCY_STOP_ACTIVE');

        // 10. Dashboard reporting matches verified ledger data
        const dash = await (await api('/api/demo/dashboard')).json();
        assert.equal(dash.ok, true);
        assert.equal(dash.account.accountType, 'demo');
        assert.ok(dash.metrics.purchasedCount >= 4);
        assert.ok(dash.metrics.settledCount >= 4);
        assert.equal(dash.risk.settings.emergencyStop, true);

        // 11. Demo-only enforcement when only Real account exists
        mockState.accounts = [
            { accountId: 'ROT_REAL_9999', accountType: 'real', currency: 'USD', balance: 500, rawBalance: '500.00', status: 'active', group: 'real' }
        ];
        const realBlocked = await api('/api/demo/trades/execute', {
            method: 'POST',
            body: JSON.stringify({ requestId: 'real_block_0001', market: 'R_100', contractType: 'rise_fall', direction: 'CALL', stake: 1 })
        });
        assert.equal(realBlocked.status, 403);
        assert.equal((await realBlocked.json()).code, 'DEMO_ACCOUNT_REQUIRED');

        // 12. Logout removes session
        const logoutRes = await api('/api/deriv/logout', { method: 'POST', body: '{}' });
        assert.equal(logoutRes.status, 200);
        const statusAfterLogout = await (await api('/api/deriv/status')).json();
        assert.equal(statusAfterLogout.connected, false);
    } finally {
        await new Promise(resolve => server.close(resolve));
        await runtime.shutdown();
    }
});
