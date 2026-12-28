'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

process.env.SESSION_SIGNING_SECRET = process.env.SESSION_SIGNING_SECRET || 'a'.repeat(64);
process.env.DERIV_TOKEN_ENCRYPTION_KEY = process.env.DERIV_TOKEN_ENCRYPTION_KEY || 'b'.repeat(64);

const {
    calculateEma,
    calculateRsi,
    classifyBias,
    createQualityFilterState,
    evaluateQualityFilterTick
} = require('../src/services/indicators');
const {
    evaluateV100MomentumScalper,
    evaluateEmaStrategy,
    evaluateRsiStrategy
} = require('../src/services/bot-strategies');
const { validateTradeParams } = require('../src/services/trade-service');
const { validateDemoWsUrl } = require('../src/deriv/rest');
const security = require('../src/security');

test('EMA and RSI match exact public/market-data.js formulas', () => {
    const prices = [];
    for (let i = 0; i < 60; i++) {
        prices.push(1000 + i * 0.5 + (i % 3 === 0 ? -0.2 : 0.3));
    }

    assert.equal(calculateEma(prices.slice(0, 8), 9), null);
    assert.equal(calculateRsi(prices.slice(0, 14), 14), null);

    // Reference calculation identical to public/market-data.js
    const refEma = (vals, p) => {
        const m = 2 / (p + 1);
        let v = vals.slice(0, p).reduce((a, b) => a + b, 0) / p;
        for (let i = p; i < vals.length; i++) v = (vals[i] - v) * m + v;
        return v;
    };
    const refRsi = (vals, p = 14) => {
        let g = 0, l = 0;
        for (let i = vals.length - p; i < vals.length; i++) {
            const c = vals[i] - vals[i - 1];
            if (c > 0) g += c; else l -= c;
        }
        return 100 - (100 / (1 + g / l));
    };

    assert.ok(Math.abs(calculateEma(prices, 9) - refEma(prices, 9)) < 1e-12);
    assert.ok(Math.abs(calculateEma(prices, 21) - refEma(prices, 21)) < 1e-12);
    assert.ok(Math.abs(calculateEma(prices, 50) - refEma(prices, 50)) < 1e-12);
    assert.ok(Math.abs(calculateRsi(prices, 14) - refRsi(prices, 14)) < 1e-12);
    assert.equal(classifyBias(105, 102, 100), 'Bullish');
    assert.equal(classifyBias(95, 98, 100), 'Bearish');
    assert.equal(classifyBias(102, 105, 100), 'Neutral');
});

test('V100 Quality Filter requires 3 stable ticks and deduplicates episodes', () => {
    const state = createQualityFilterState();
    const prices = [100, 100.1, 100.2, 100.3, 100.4, 100.8];

    const t1 = evaluateQualityFilterTick(state, { ema9: 100.8, ema21: 100.4, ema50: 100.0, rsi14: 60, price: 100.8, prices });
    assert.equal(t1.decision, 'WAIT');
    assert.equal(t1.stableTicks, 1);

    const t2 = evaluateQualityFilterTick(state, { ema9: 100.9, ema21: 100.5, ema50: 100.1, rsi14: 61, price: 100.9, prices });
    assert.equal(t2.decision, 'WAIT');
    assert.equal(t2.stableTicks, 2);

    const t3 = evaluateQualityFilterTick(state, { ema9: 101.0, ema21: 100.6, ema50: 100.2, rsi14: 62, price: 101.0, prices });
    assert.equal(t3.decision, 'PASS');
    assert.equal(t3.freshEmission, true);
    assert.ok(t3.episodeId);

    const now = Date.now();
    const snap = {
        receivedAtMs: now,
        epoch: 1700000001,
        ema9: 101.0, ema21: 100.6, ema50: 100.2, rsi14: 62,
        separationPct: t3.separationPct,
        momentumUp: true, momentumDown: false,
        qualityFilter: t3
    };

    const res1 = evaluateV100MomentumScalper(snap, {}, null, now);
    assert.equal(res1.shouldTrade, true);
    assert.equal(res1.direction, 'CALL');

    // Repeated tick with same episode signalKey must be deduplicated
    const resDup = evaluateV100MomentumScalper(snap, {}, res1.signalKey, now);
    assert.equal(resDup.shouldTrade, false);

    // Stale snapshot must be rejected
    const resStale = evaluateV100MomentumScalper(snap, {}, null, now + 30000);
    assert.equal(resStale.shouldTrade, false);
});

test('EMA Strategy and RSI Strategy validate alignment, extremes, and deduplication', () => {
    const now = Date.now();
    const bullSnap = {
        receivedAtMs: now,
        epoch: 1700000010,
        ema9: 505, ema21: 502, ema50: 499,
        rsi14: 58, prevRsi14: 55,
        separationPct: 0.6,
        momentumUp: true, momentumDown: false,
        qualityFilter: { emaStableTicks: 3, emaEpisodeId: 'ema_bullish_1' },
        rsiEpisodeId: 'bullish_1'
    };

    const emaRes = evaluateEmaStrategy(bullSnap, {}, null, now);
    assert.equal(emaRes.shouldTrade, true);
    assert.equal(emaRes.direction, 'CALL');
    assert.equal(evaluateEmaStrategy(bullSnap, {}, emaRes.signalKey, now).shouldTrade, false);

    // Overbought extreme rejected by EMA strategy
    const overboughtSnap = { ...bullSnap, rsi14: 79 };
    assert.equal(evaluateEmaStrategy(overboughtSnap, {}, null, now).shouldTrade, false);

    // RSI Strategy momentum zone
    const rsiRes = evaluateRsiStrategy(bullSnap, { mode: 'momentum_zone' }, null, now);
    assert.equal(rsiRes.shouldTrade, true);
    assert.equal(rsiRes.direction, 'CALL');
    assert.equal(evaluateRsiStrategy(bullSnap, { mode: 'momentum_zone' }, rsiRes.signalKey, now).shouldTrade, false);

    // RSI Strategy reversal mode (oversold cross up)
    const revSnap = { ...bullSnap, prevRsi14: 28, rsi14: 32, rsiEpisodeId: 'revbullish_2' };
    const revRes = evaluateRsiStrategy(revSnap, { mode: 'reversal', requireTrendConfirmation: false }, null, now);
    assert.equal(revRes.shouldTrade, true);
    assert.equal(revRes.direction, 'CALL');
});

test('Trade parameter validation enforces JD50 restrictions, barrier signs, and stake bounds', () => {
    const validRF = validateTradeParams({
        market: 'R_100', contractType: 'rise_fall', direction: 'CALL', stake: 1
    });
    assert.equal(validRF.market, 'R_100');
    assert.equal(validRF.direction, 'CALL');
    assert.equal(validRF.durationTicks, 5);

    assert.throws(() => validateTradeParams({
        market: 'JD50', contractType: 'over_under', direction: 'HIGHER', barrier: '+0.5', stake: 1
    }), /JD50 supports Rise \/ Fall/);

    assert.throws(() => validateTradeParams({
        market: 'R_100', contractType: 'over_under', direction: 'HIGHER', barrier: '-0.5', stake: 1
    }), /positive barrier/);

    assert.throws(() => validateTradeParams({
        market: 'R_100', contractType: 'over_under', direction: 'LOWER', barrier: '+0.5', stake: 1
    }), /negative barrier/);

    assert.throws(() => validateTradeParams({
        market: 'R_100', contractType: 'rise_fall', direction: 'CALL', stake: 0.1
    }), /Stake must be between/);
});

test('Security primitives: HMAC cookie, AES-256-GCM encryption, log redaction, Demo-only WS URL', () => {
    const sessionId = crypto.randomBytes(32).toString('hex');
    const sig = security.signSession(sessionId);
    const reqValid = { headers: { cookie: `framaks_deriv_session=${sessionId}.${sig}` } };
    const reqTampered = { headers: { cookie: `framaks_deriv_session=${sessionId}.bad_signature` } };

    assert.equal(security.getSessionId(reqValid), sessionId);
    assert.equal(security.getSessionId(reqTampered), null);

    const enc = security.encryptToken('secret_demo_token_12345');
    assert.equal(security.decryptToken(enc.ciphertext, enc.iv, enc.authTag), 'secret_demo_token_12345');
    assert.throws(() => security.decryptToken(enc.ciphertext, enc.iv, Buffer.alloc(16).toString('base64')));

    const sanitized = security.sanitizeForLog({
        access_token: 'tok_abc',
        url: 'wss://api.derivws.com/trading/v1/options/ws/demo?otp=supersecretotp123',
        nested: { authorization: 'Bearer xyz123' }
    });
    assert.equal(sanitized.access_token, '[REDACTED]');
    assert.ok(!sanitized.url.includes('supersecretotp123'));
    assert.equal(sanitized.nested.authorization, '[REDACTED]');

    // Demo WS URL strict validation blocks real endpoint
    assert.doesNotThrow(() => validateDemoWsUrl('wss://api.derivws.com/trading/v1/options/ws/demo?otp=abc'));
    assert.throws(() => validateDemoWsUrl('wss://api.derivws.com/trading/v1/options/ws/real?otp=abc'));
    assert.throws(() => validateDemoWsUrl('wss://evil.example.com/trading/v1/options/ws/demo?otp=abc'));
});
