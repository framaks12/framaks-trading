'use strict';

/**
 * LIVE DERIV DEMO END-TO-END VERIFICATION SUITE
 *
 * Uses the configured Deriv Demo account ONLY (strictly verified `account_type === 'demo'`).
 * Never touches Real accounts. Skips gracefully if DERIV_API_TOKEN is unavailable.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

process.env.PGHOST = process.env.PGHOST || '127.0.0.1';
process.env.PGPORT = process.env.PGPORT || '5432';
process.env.PGDATABASE = process.env.PGDATABASE || 'framaks_trading_dev';
process.env.PGUSER = process.env.PGUSER || 'framaks_user';
process.env.PGPASSWORD = process.env.PGPASSWORD || 'framaks_dev_pass';
process.env.SESSION_SIGNING_SECRET = '3'.repeat(64);
process.env.DERIV_TOKEN_ENCRYPTION_KEY = '4'.repeat(64);
process.env.APP_ORIGIN = 'https://trading.framaks.online';
process.env.ALLOW_INSECURE_LOCAL_COOKIE = 'true';

const { createApp } = require('../src/create-app');
const security = require('../src/security');

const HAS_LIVE_TOKEN = Boolean(process.env.DERIV_API_TOKEN && process.env.DERIV_APP_ID);

test('LIVE Deriv Demo E2E: Public R_100 feed + Verified Demo Manual Purchase + 5-tick Settlement + Idempotency + Bot Demo Trade', { skip: !HAS_LIVE_TOKEN, timeout: 90000 }, async () => {
    const runtime = createApp({
        patAppId: process.env.DERIV_APP_ID
    });

    await runtime.pool.query('TRUNCATE public.demo_trade_records, public.demo_trade_metadata, public.demo_risk_settings, public.demo_bot_configs, public.demo_bot_events, public.deriv_sessions RESTART IDENTITY');

    const server = await new Promise(resolve => {
        const s = runtime.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
        // 1. Seed encrypted session using saved Deriv token (server resolves Demo account ONLY)
        const sessionId = crypto.randomBytes(32).toString('hex');
        const enc = security.encryptToken(process.env.DERIV_API_TOKEN);
        await runtime.pool.query(
            `INSERT INTO public.deriv_sessions
             (session_id, access_token_ciphertext, access_token_iv, access_token_auth_tag, token_expires_at)
             VALUES ($1, $2, $3, $4, NOW() + INTERVAL '1 hour')`,
            [sessionId, enc.ciphertext, enc.iv, enc.authTag]
        );
        const cookie = `framaks_deriv_session=${sessionId}.${security.signSession(sessionId)}`;

        const api = (path, opts = {}) => fetch(`${baseUrl}${path}`, {
            ...opts,
            headers: {
                Cookie: cookie,
                Origin: 'https://trading.framaks.online',
                'Content-Type': 'application/json',
                ...(opts.headers || {})
            }
        });

        // 2. Verify live Deriv accounts & Demo OTP
        const accRes = await api('/api/deriv/accounts');
        const accBody = await accRes.json();
        assert.equal(accRes.status, 200);
        const demoAcc = accBody.accounts.find(a => String(a.accountType).toLowerCase() === 'demo');
        assert.ok(demoAcc && demoAcc.accountId, 'Must resolve live Deriv Demo account');

        const otpRes = await api('/api/deriv/demo/otp', { method: 'POST', body: '{}' });
        const otpBody = await otpRes.json();
        assert.equal(otpRes.status, 200);
        assert.equal(otpBody.accountType, 'demo');
        assert.ok(otpBody.url.startsWith('wss://api.derivws.com/trading/v1/options/ws/demo?otp='));

        // 3. Verify live server-side MarketEngine on R_100 (ticks + candles + EMA/RSI)
        runtime.marketEngine.ensureRunning();
        const liveSnapshot = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Timed out waiting for live R_100 tick')), 15000);
            runtime.marketEngine.once('tickSnapshot', snap => {
                clearTimeout(timer);
                resolve(snap);
            });
        });
        assert.equal(liveSnapshot.symbol, 'R_100');
        assert.ok(Number.isFinite(liveSnapshot.price) && liveSnapshot.price > 0);
        assert.ok(liveSnapshot.tickCount >= 50, 'History bootstrap should immediately supply >=50 ticks');
        assert.ok(Number.isFinite(liveSnapshot.ema9));
        assert.ok(Number.isFinite(liveSnapshot.ema21));
        assert.ok(Number.isFinite(liveSnapshot.ema50));
        assert.ok(Number.isFinite(liveSnapshot.rsi14));

        // 4. Verify live server-side Demo Quote
        const quoteRes = await api('/api/demo/trades/quote', {
            method: 'POST',
            body: JSON.stringify({ market: 'R_100', contractType: 'rise_fall', direction: 'CALL', stake: 1, durationTicks: 5 })
        });
        const quoteBody = await quoteRes.json();
        assert.equal(quoteRes.status, 200);
        assert.equal(quoteBody.quote.accountType, 'demo');
        assert.ok(quoteBody.quote.payout > 1);

        // 5. Execute REAL 5-tick Manual Demo Purchase ($1.00 on R_100) and wait for live settlement!
        const manualReqId = `live_man_${crypto.randomBytes(6).toString('hex')}`;
        const execRes = await api('/api/demo/trades/execute', {
            method: 'POST',
            body: JSON.stringify({
                requestId: manualReqId,
                market: 'R_100',
                contractType: 'rise_fall',
                direction: 'CALL',
                stake: 1,
                durationTicks: 5
            })
        });
        const execBody = await execRes.json();
        assert.equal(execRes.status, 200, `Live Demo execute failed: ${JSON.stringify(execBody)}`);
        assert.equal(execBody.trade.accountType.toLowerCase(), 'demo');
        assert.equal(execBody.trade.demoAccountId, demoAcc.accountId);
        assert.ok(execBody.trade.contractId, 'Deriv must return a real Demo contract_id');

        // 6. Verify Idempotency on live trade (zero duplicate purchase)
        const dupRes = await api('/api/demo/trades/execute', {
            method: 'POST',
            body: JSON.stringify({
                requestId: manualReqId,
                market: 'R_100',
                contractType: 'rise_fall',
                direction: 'CALL',
                stake: 1,
                durationTicks: 5
            })
        });
        const dupBody = await dupRes.json();
        assert.equal(dupRes.status, 200);
        assert.equal(dupBody.idempotentReplay, true);
        assert.equal(dupBody.trade.contractId, execBody.trade.contractId);

        // 7. Wait up to 35 seconds for live 5-tick contract settlement via ContractMonitor
        let settledTrade = null;
        const deadline = Date.now() + 35000;
        while (Date.now() < deadline) {
            const latest = await runtime.ledger.findByRequestId(manualReqId);
            if (latest && latest.isSold && ['won', 'lost', 'flat', 'settled'].includes(latest.outcome)) {
                settledTrade = latest;
                break;
            }
            await new Promise(r => setTimeout(r, 1500));
        }

        assert.ok(settledTrade, 'Live 5-tick Demo contract must settle and record profit in demo_trade_records');
        assert.ok(Number.isFinite(settledTrade.profit));
        assert.ok(settledTrade.settlementTimestamp);

        // 8. Verify live dashboard reflects the settled Demo contract accurately
        const dashBody = await (await api('/api/demo/dashboard?refresh=1')).json();
        assert.equal(dashBody.ok, true);
        assert.equal(dashBody.metrics.purchasedCount, 1);
        assert.equal(dashBody.metrics.settledCount, 1);
        assert.equal(dashBody.metrics.openCount, 0);
        assert.equal(dashBody.metrics.totalProfit, settledTrade.profit);

        // 9. Live Bot start -> execute automated Demo trade via TradeService -> settle -> stop
        const startBotRes = await api('/api/demo/bots/v100_momentum_scalper/start', { method: 'POST', body: '{}' });
        assert.equal(startBotRes.status, 200);
        const botReqId = `live_bot_${crypto.randomBytes(6).toString('hex')}`;
        const botTradeRes = await runtime.tradeService.executeDemoTrade({
            sessionId,
            accessToken: process.env.DERIV_API_TOKEN,
            params: { requestId: botReqId, market: 'R_100', contractType: 'rise_fall', direction: 'PUT', stake: 1, durationTicks: 5 },
            executionSource: 'bot',
            strategyKey: 'v100_momentum_scalper',
            signalId: 'live_e2e_sig_1',
            signalGeneratedAt: new Date()
        });
        assert.ok(botTradeRes.trade.contractId);

        let botSettled = null;
        const botDeadline = Date.now() + 35000;
        while (Date.now() < botDeadline) {
            const latest = await runtime.ledger.findByRequestId(botReqId);
            if (latest && latest.isSold) {
                botSettled = latest;
                break;
            }
            await new Promise(r => setTimeout(r, 1500));
        }
        assert.ok(botSettled, 'Live Bot 5-tick Demo contract must settle and update strategy daily stats');

        const botsAfter = await (await api('/api/demo/bots')).json();
        const scalper = botsAfter.bots.find(b => b.strategyKey === 'v100_momentum_scalper');
        assert.equal(scalper.dailyStats.purchasedCount, 1);
        assert.equal(scalper.dailyStats.settledCount, 1);

        const stopBotRes = await api('/api/demo/bots/v100_momentum_scalper/stop', { method: 'POST', body: '{}' });
        assert.equal(stopBotRes.status, 200);
        assert.equal((await stopBotRes.json()).bot.status, 'stopped');

        console.log('LIVE DEMO E2E VERIFIED:', {
            demoAccountId: demoAcc.accountId,
            manualContractId: settledTrade.contractId,
            manualOutcome: settledTrade.outcome,
            manualProfit: settledTrade.profit,
            botContractId: botSettled.contractId,
            botOutcome: botSettled.outcome,
            botProfit: botSettled.profit
        });
    } finally {
        runtime.marketEngine.stop();
        await new Promise(resolve => server.close(resolve));
        await runtime.shutdown();
    }
});
