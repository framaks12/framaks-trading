'use strict';

/**
 * Pure technical indicator functions preserving the EXACT formulas from
 * public/market-data.js so server-side automated strategies match dashboard readings.
 */

function calculateEma(values, period) {
    if (!Array.isArray(values) || values.length < period) return null;
    const multiplier = 2 / (period + 1);
    let value = values.slice(0, period).reduce((sum, v) => sum + v, 0) / period;
    for (let i = period; i < values.length; i++) {
        value = (values[i] - value) * multiplier + value;
    }
    return value;
}

function calculateRsi(values, period = 14) {
    if (!Array.isArray(values) || values.length <= period) return null;
    let gains = 0;
    let losses = 0;
    for (let i = values.length - period; i < values.length; i++) {
        const change = values[i] - values[i - 1];
        if (change > 0) gains += change;
        else losses -= change;
    }
    if (gains === 0 && losses === 0) return 50;
    if (losses === 0) return 100;
    const rs = gains / losses;
    return 100 - (100 / (1 + rs));
}

function classifyBias(ema9, ema21, ema50) {
    if (ema9 === null || ema21 === null || ema50 === null) return null;
    if (ema9 > ema21 && ema21 > ema50) return 'Bullish';
    if (ema9 < ema21 && ema21 < ema50) return 'Bearish';
    return 'Neutral';
}

function calculateEmaSeparationPct(ema9, ema21, ema50, price) {
    if (ema9 === null || ema21 === null || ema50 === null || !Number.isFinite(price)) {
        return 0;
    }
    return (
        Math.min(Math.abs(ema9 - ema21), Math.abs(ema21 - ema50)) /
        Math.max(Math.abs(price), 0.000001)
    ) * 100;
}

function createQualityFilterState() {
    return {
        candidate: null,
        stableTicks: 0,
        lastEmittedBias: null,
        episodeSeq: 0,
        currentEpisodeId: null,
        emaCandidate: null,
        emaStableTicks: 0,
        emaEpisodeSeq: 0,
        rsiEpisodeSeq: 0,
        lastRsiDirection: null
    };
}

/**
 * Updates experimental V100 Quality Filter state matching public/market-data.js
 * lines 617-717, returning current filter decision and episode key for deduplication.
 */
function evaluateQualityFilterTick(state, { ema9, ema21, ema50, rsi14, price, prices }, thresholds = {}) {
    const minSep = thresholds.minEmaSeparationPct ?? 0.01;
    const bullRsiMin = thresholds.bullishRsiMin ?? 50;
    const bullRsiMax = thresholds.bullishRsiMax ?? 68;
    const bearRsiMin = thresholds.bearishRsiMin ?? 32;
    const bearRsiMax = thresholds.bearishRsiMax ?? 50;
    const reqStable = thresholds.requiredStableTicks ?? 3;

    const direction = classifyBias(ema9, ema21, ema50) || 'Neutral';
    const separationPct = calculateEmaSeparationPct(ema9, ema21, ema50, price);

    const enoughMomentum = Array.isArray(prices) && prices.length >= 6;
    const momentumStart = enoughMomentum ? prices[prices.length - 6] : null;
    const momentumUp = enoughMomentum && price > momentumStart;
    const momentumDown = enoughMomentum && price < momentumStart;

    // Track pure EMA alignment consecutive ticks & regime transitions for Bot 2
    if (direction === 'Bullish' || direction === 'Bearish') {
        if (state.emaCandidate === direction) {
            state.emaStableTicks += 1;
        } else {
            state.emaCandidate = direction;
            state.emaStableTicks = 1;
            state.emaEpisodeSeq += 1;
        }
    } else {
        state.emaCandidate = null;
        state.emaStableTicks = 0;
    }

    let reason = 'Waiting for confirmation.';
    let qualifies = false;
    let freshEmission = false;

    if (direction === 'Neutral') {
        reason = 'EMA alignment is neutral. No filtered signal.';
        state.candidate = null;
        state.stableTicks = 0;
        state.lastEmittedBias = null;
        state.currentEpisodeId = null;
    } else if (separationPct < minSep) {
        reason = `EMA separation below ${minSep}% threshold.`;
        state.candidate = null;
        state.stableTicks = 0;
    } else if (direction === 'Bullish' && !(rsi14 >= bullRsiMin && rsi14 <= bullRsiMax)) {
        reason = `Bullish RSI must be between ${bullRsiMin} and ${bullRsiMax}.`;
        state.candidate = null;
        state.stableTicks = 0;
    } else if (direction === 'Bearish' && !(rsi14 >= bearRsiMin && rsi14 <= bearRsiMax)) {
        reason = `Bearish RSI must be between ${bearRsiMin} and ${bearRsiMax}.`;
        state.candidate = null;
        state.stableTicks = 0;
    } else if (!enoughMomentum) {
        reason = 'Collecting six prices for momentum confirmation.';
        state.candidate = null;
        state.stableTicks = 0;
    } else if ((direction === 'Bullish' && !momentumUp) || (direction === 'Bearish' && !momentumDown)) {
        reason = 'Five-tick price momentum does not confirm direction.';
        state.candidate = null;
        state.stableTicks = 0;
    } else {
        qualifies = true;
        reason = 'Conditions pass. Checking stability.';
        if (state.candidate === direction) {
            state.stableTicks += 1;
        } else {
            state.candidate = direction;
            state.stableTicks = 1;
        }

        if (state.stableTicks >= reqStable) {
            reason = `All conditions confirmed for ${reqStable} ticks.`;
            if (state.lastEmittedBias !== direction) {
                state.episodeSeq += 1;
                state.lastEmittedBias = direction;
                state.currentEpisodeId = `qf_${direction.toLowerCase()}_${state.episodeSeq}`;
                freshEmission = true;
            }
        }
    }

    return {
        direction,
        separationPct,
        momentumUp,
        momentumDown,
        qualifies,
        stableTicks: state.stableTicks,
        decision: qualifies && state.stableTicks >= reqStable ? 'PASS' : 'WAIT',
        reason,
        freshEmission,
        episodeId: state.currentEpisodeId,
        emaStableTicks: state.emaStableTicks,
        emaEpisodeId: state.emaCandidate ? `ema_${state.emaCandidate.toLowerCase()}_${state.emaEpisodeSeq}` : null
    };
}

function computeMultiTimeframeConsensus(candleSeriesByGranularity) {
    const intervals = [60, 300, 900, 3600];
    const perTimeframe = {};
    let bullish = 0;
    let bearish = 0;
    let neutral = 0;
    let ready = 0;
    const readings = [];

    for (const sec of intervals) {
        const candles = candleSeriesByGranularity[sec] || [];
        if (candles.length < 50) {
            perTimeframe[sec] = { ready: false, count: candles.length, trend: 'Collecting', rsi14: null };
            continue;
        }
        const closes = candles.map(c => c.close);
        const e9 = calculateEma(closes, 9);
        const e21 = calculateEma(closes, 21);
        const e50 = calculateEma(closes, 50);
        const rsi14 = calculateRsi(closes, 14);
        const trend = classifyBias(e9, e21, e50) || 'Neutral';

        if (trend === 'Bullish') bullish += 1;
        else if (trend === 'Bearish') bearish += 1;
        else neutral += 1;
        ready += 1;

        readings.push({ trend, rsi: rsi14 });
        perTimeframe[sec] = {
            ready: true,
            count: candles.length,
            trend,
            ema9: e9,
            ema21: e21,
            ema50: e50,
            rsi14,
            close: closes[closes.length - 1]
        };
    }

    let overall = 'Collecting data';
    let confidenceScore = null;
    if (ready === 4) {
        if (bullish === 4) overall = 'Strong Bullish';
        else if (bearish === 4) overall = 'Strong Bearish';
        else if (bullish >= 3) overall = 'Bullish';
        else if (bearish >= 3) overall = 'Bearish';
        else overall = 'Mixed';

        const dir = bullish >= 3 ? 'Bullish' : bearish >= 3 ? 'Bearish' : 'Mixed';
        const emaMatches = dir === 'Bullish' ? bullish : dir === 'Bearish' ? bearish : 0;
        const rsiMatches = dir === 'Bullish'
            ? readings.filter(x => x.rsi !== null && x.rsi > 50 && x.rsi < 70).length
            : dir === 'Bearish'
                ? readings.filter(x => x.rsi !== null && x.rsi > 30 && x.rsi < 50).length
                : 0;
        confidenceScore = Math.round(((emaMatches / 4) * 100) * 0.6 + ((rsiMatches / 4) * 100) * 0.4);
    }

    return {
        ready,
        bullish,
        bearish,
        neutral,
        overall,
        confidenceScore,
        timeframes: perTimeframe
    };
}

module.exports = {
    calculateEma,
    calculateRsi,
    classifyBias,
    calculateEmaSeparationPct,
    createQualityFilterState,
    evaluateQualityFilterTick,
    computeMultiTimeframeConsensus
};
