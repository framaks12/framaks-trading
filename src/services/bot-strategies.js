'use strict';

const { STRATEGY_CATALOG, SIGNAL_MAX_AGE_MS } = require('../config');

/**
 * Pure strategy evaluators for the three automated FRAMAKS Trading bots:
 *   1. v100_momentum_scalper
 *   2. ema_strategy
 *   3. rsi_strategy
 *
 * Every evaluator returns:
 *   { shouldTrade: boolean, direction: 'CALL'|'PUT'|null, signalKey: string|null, reason: string }
 *
 * Freshness & signal deduplication (lastSignalKey) are enforced strictly here and in BotManager.
 */

function isSnapshotFresh(snapshot, maxAgeMs = SIGNAL_MAX_AGE_MS, nowMs = Date.now()) {
    if (!snapshot || !Number.isFinite(snapshot.receivedAtMs)) return false;
    const age = nowMs - snapshot.receivedAtMs;
    return age >= 0 && age <= maxAgeMs;
}

function evaluateV100MomentumScalper(snapshot, config = {}, lastSignalKey = null, nowMs = Date.now()) {
    const cfg = { ...STRATEGY_CATALOG.v100_momentum_scalper.defaultConfig, ...config };

    if (!isSnapshotFresh(snapshot, cfg.maxSignalAgeMs || SIGNAL_MAX_AGE_MS, nowMs)) {
        return { shouldTrade: false, direction: null, signalKey: null, reason: 'Market tick snapshot is stale.' };
    }

    if (snapshot.ema9 === null || snapshot.ema21 === null || snapshot.ema50 === null || snapshot.rsi14 === null) {
        return { shouldTrade: false, direction: null, signalKey: null, reason: 'Collecting initial 50 R_100 ticks.' };
    }

    const qf = snapshot.qualityFilter;
    if (!qf) {
        return { shouldTrade: false, direction: null, signalKey: null, reason: 'Quality filter state unavailable.' };
    }

    const direction = qf.direction;
    if (direction !== 'Bullish' && direction !== 'Bearish') {
        return { shouldTrade: false, direction: null, signalKey: null, reason: 'EMA alignment is neutral.' };
    }

    if (qf.separationPct < Number(cfg.minEmaSeparationPct)) {
        return {
            shouldTrade: false,
            direction: null,
            signalKey: null,
            reason: `EMA separation (${qf.separationPct.toFixed(4)}%) below threshold (${cfg.minEmaSeparationPct}%).`
        };
    }

    if (direction === 'Bullish') {
        if (!(snapshot.rsi14 >= Number(cfg.bullishRsiMin) && snapshot.rsi14 <= Number(cfg.bullishRsiMax))) {
            return { shouldTrade: false, direction: null, signalKey: null, reason: 'RSI outside bullish scalper window.' };
        }
        if (!qf.momentumUp) {
            return { shouldTrade: false, direction: null, signalKey: null, reason: '5-tick momentum does not confirm upward move.' };
        }
    } else {
        if (!(snapshot.rsi14 >= Number(cfg.bearishRsiMin) && snapshot.rsi14 <= Number(cfg.bearishRsiMax))) {
            return { shouldTrade: false, direction: null, signalKey: null, reason: 'RSI outside bearish scalper window.' };
        }
        if (!qf.momentumDown) {
            return { shouldTrade: false, direction: null, signalKey: null, reason: '5-tick momentum does not confirm downward move.' };
        }
    }

    if (cfg.requireQualityFilter && qf.decision !== 'PASS') {
        return {
            shouldTrade: false,
            direction: null,
            signalKey: null,
            reason: qf.reason || 'Waiting for V100 quality filter PASS.'
        };
    }

    if (qf.stableTicks < Number(cfg.requiredStableTicks)) {
        return {
            shouldTrade: false,
            direction: null,
            signalKey: null,
            reason: `Waiting for ${cfg.requiredStableTicks} stable ticks (${qf.stableTicks}/${cfg.requiredStableTicks}).`
        };
    }

    const signalKey = qf.episodeId || `v100_${direction.toLowerCase()}_${qf.emaEpisodeId || snapshot.epoch}`;
    if (lastSignalKey && lastSignalKey === signalKey) {
        return {
            shouldTrade: false,
            direction: null,
            signalKey,
            reason: 'Signal already traded; preventing repeated entry from the same signal.'
        };
    }

    return {
        shouldTrade: true,
        direction: direction === 'Bullish' ? 'CALL' : 'PUT',
        signalKey,
        reason: `V100 Momentum Scalper confirmed ${direction} (EMA sep ${qf.separationPct.toFixed(4)}%, RSI ${snapshot.rsi14.toFixed(2)}, ${qf.stableTicks} stable ticks).`
    };
}

function evaluateEmaStrategy(snapshot, config = {}, lastSignalKey = null, nowMs = Date.now()) {
    const cfg = { ...STRATEGY_CATALOG.ema_strategy.defaultConfig, ...config };

    if (!isSnapshotFresh(snapshot, cfg.maxSignalAgeMs || SIGNAL_MAX_AGE_MS, nowMs)) {
        return { shouldTrade: false, direction: null, signalKey: null, reason: 'Market tick snapshot is stale.' };
    }

    if (snapshot.ema9 === null || snapshot.ema21 === null || snapshot.ema50 === null || snapshot.rsi14 === null) {
        return { shouldTrade: false, direction: null, signalKey: null, reason: 'Collecting EMA 9/21/50 ticks.' };
    }

    const bullish = snapshot.ema9 > snapshot.ema21 && snapshot.ema21 > snapshot.ema50;
    const bearish = snapshot.ema9 < snapshot.ema21 && snapshot.ema21 < snapshot.ema50;
    if (!bullish && !bearish) {
        return { shouldTrade: false, direction: null, signalKey: null, reason: 'EMAs are not aligned (choppy/neutral market).' };
    }

    const sepPct = snapshot.separationPct ?? 0;
    if (sepPct < Number(cfg.minEmaSeparationPct)) {
        return {
            shouldTrade: false,
            direction: null,
            signalKey: null,
            reason: `EMA separation (${sepPct.toFixed(4)}%) too tight for EMA Strategy.`
        };
    }

    // Avoid entering during overextended/unsuitable RSI extremes
    if (bullish && snapshot.rsi14 >= Number(cfg.avoidOverboughtRsi)) {
        return { shouldTrade: false, direction: null, signalKey: null, reason: `Market overbought (RSI ${snapshot.rsi14.toFixed(1)}); skipping bullish entry.` };
    }
    if (bearish && snapshot.rsi14 <= Number(cfg.avoidOversoldRsi)) {
        return { shouldTrade: false, direction: null, signalKey: null, reason: `Market oversold (RSI ${snapshot.rsi14.toFixed(1)}); skipping bearish entry.` };
    }

    // Momentum confirmation against current alignment
    if (bullish && !snapshot.momentumUp) {
        return { shouldTrade: false, direction: null, signalKey: null, reason: 'Waiting for upward tick momentum confirmation.' };
    }
    if (bearish && !snapshot.momentumDown) {
        return { shouldTrade: false, direction: null, signalKey: null, reason: 'Waiting for downward tick momentum confirmation.' };
    }

    const stableTicks = snapshot.qualityFilter ? snapshot.qualityFilter.emaStableTicks : (snapshot.emaStableTicks || 1);
    if (stableTicks < Number(cfg.confirmTicks)) {
        return {
            shouldTrade: false,
            direction: null,
            signalKey: null,
            reason: `Waiting for ${cfg.confirmTicks} EMA confirmation ticks (${stableTicks}/${cfg.confirmTicks}).`
        };
    }

    if (cfg.requireCandleTrendAgreement && snapshot.consensus && snapshot.consensus.ready === 4) {
        const overall = String(snapshot.consensus.overall || '');
        if (bullish && !overall.includes('Bullish')) {
            return { shouldTrade: false, direction: null, signalKey: null, reason: `Higher-timeframe consensus (${overall}) does not confirm Bullish EMA.` };
        }
        if (bearish && !overall.includes('Bearish')) {
            return { shouldTrade: false, direction: null, signalKey: null, reason: `Higher-timeframe consensus (${overall}) does not confirm Bearish EMA.` };
        }
    }

    const episodeId = (snapshot.qualityFilter && snapshot.qualityFilter.emaEpisodeId)
        ? snapshot.qualityFilter.emaEpisodeId
        : `ema_${bullish ? 'bullish' : 'bearish'}_${snapshot.epoch}`;
    const signalKey = `strat_ema_${episodeId}`;

    if (lastSignalKey && lastSignalKey === signalKey) {
        return {
            shouldTrade: false,
            direction: null,
            signalKey,
            reason: 'EMA alignment episode already traded; awaiting next regime transition.'
        };
    }

    return {
        shouldTrade: true,
        direction: bullish ? 'CALL' : 'PUT',
        signalKey,
        reason: `EMA 9/21/50 ${bullish ? 'Bullish' : 'Bearish'} alignment confirmed (${stableTicks} ticks, sep ${sepPct.toFixed(4)}%, RSI ${snapshot.rsi14.toFixed(2)}).`
    };
}

function evaluateRsiStrategy(snapshot, config = {}, lastSignalKey = null, nowMs = Date.now()) {
    const cfg = { ...STRATEGY_CATALOG.rsi_strategy.defaultConfig, ...config };

    if (!isSnapshotFresh(snapshot, cfg.maxSignalAgeMs || SIGNAL_MAX_AGE_MS, nowMs)) {
        return { shouldTrade: false, direction: null, signalKey: null, reason: 'Market tick snapshot is stale.' };
    }

    if (snapshot.rsi14 === null || snapshot.prevRsi14 === null || snapshot.ema9 === null || snapshot.ema21 === null) {
        return { shouldTrade: false, direction: null, signalKey: null, reason: 'Collecting RSI 14 and trend ticks.' };
    }

    const rsi = snapshot.rsi14;
    const prevRsi = snapshot.prevRsi14;
    const mode = cfg.mode === 'reversal' ? 'reversal' : 'momentum_zone';

    let candidateDir = null;
    let triggerDesc = '';

    if (mode === 'reversal') {
        const oversold = Number(cfg.oversoldLevel);
        const overbought = Number(cfg.overboughtLevel);
        if (prevRsi <= oversold && rsi > oversold) {
            candidateDir = 'Bullish';
            triggerDesc = `RSI crossed up above oversold (${prevRsi.toFixed(1)} -> ${rsi.toFixed(1)})`;
        } else if (prevRsi >= overbought && rsi < overbought) {
            candidateDir = 'Bearish';
            triggerDesc = `RSI crossed down below overbought (${prevRsi.toFixed(1)} -> ${rsi.toFixed(1)})`;
        } else {
            return { shouldTrade: false, direction: null, signalKey: null, reason: `RSI (${rsi.toFixed(1)}) has not triggered a reversal cross.` };
        }
    } else {
        // Momentum zone mode: enter when RSI is in directional zone and moving with momentum
        if (rsi >= Number(cfg.bullishRsiMin) && rsi <= Number(cfg.bullishRsiMax) && rsi > prevRsi) {
            candidateDir = 'Bullish';
            triggerDesc = `RSI rising in bullish zone (${prevRsi.toFixed(1)} -> ${rsi.toFixed(1)})`;
        } else if (rsi >= Number(cfg.bearishRsiMin) && rsi <= Number(cfg.bearishRsiMax) && rsi < prevRsi) {
            candidateDir = 'Bearish';
            triggerDesc = `RSI falling in bearish zone (${prevRsi.toFixed(1)} -> ${rsi.toFixed(1)})`;
        } else {
            return { shouldTrade: false, direction: null, signalKey: null, reason: `RSI (${rsi.toFixed(1)}) not confirming directional zone.` };
        }
    }

    if (cfg.requireTrendConfirmation) {
        const trendUp = snapshot.ema9 > snapshot.ema21;
        const trendDown = snapshot.ema9 < snapshot.ema21;
        if (candidateDir === 'Bullish' && !trendUp) {
            return { shouldTrade: false, direction: null, signalKey: null, reason: 'EMA 9/21 trend does not confirm Bullish RSI.' };
        }
        if (candidateDir === 'Bearish' && !trendDown) {
            return { shouldTrade: false, direction: null, signalKey: null, reason: 'EMA 9/21 trend does not confirm Bearish RSI.' };
        }
    }

    if (cfg.requireMomentumConfirmation) {
        if (candidateDir === 'Bullish' && !snapshot.momentumUp) {
            return { shouldTrade: false, direction: null, signalKey: null, reason: '5-tick price momentum does not confirm Bullish RSI.' };
        }
        if (candidateDir === 'Bearish' && !snapshot.momentumDown) {
            return { shouldTrade: false, direction: null, signalKey: null, reason: '5-tick price momentum does not confirm Bearish RSI.' };
        }
    }

    const regimeTag = snapshot.rsiEpisodeId || `${mode}_${candidateDir.toLowerCase()}_${snapshot.qualityFilter ? snapshot.qualityFilter.emaEpisodeId || '0' : '0'}`;
    const signalKey = `strat_rsi_${regimeTag}`;

    if (lastSignalKey && lastSignalKey === signalKey) {
        return {
            shouldTrade: false,
            direction: null,
            signalKey,
            reason: 'RSI signal already traded; preventing repeated entry from the same signal.'
        };
    }

    return {
        shouldTrade: true,
        direction: candidateDir === 'Bullish' ? 'CALL' : 'PUT',
        signalKey,
        reason: `RSI Strategy confirmed ${candidateDir}: ${triggerDesc}.`
    };
}

function evaluateStrategy(strategyKey, snapshot, config = {}, lastSignalKey = null, nowMs = Date.now()) {
    switch (strategyKey) {
        case 'v100_momentum_scalper':
            return evaluateV100MomentumScalper(snapshot, config, lastSignalKey, nowMs);
        case 'ema_strategy':
            return evaluateEmaStrategy(snapshot, config, lastSignalKey, nowMs);
        case 'rsi_strategy':
            return evaluateRsiStrategy(snapshot, config, lastSignalKey, nowMs);
        default:
            return { shouldTrade: false, direction: null, signalKey: null, reason: `Unknown strategy "${strategyKey}".` };
    }
}

module.exports = {
    isSnapshotFresh,
    evaluateV100MomentumScalper,
    evaluateEmaStrategy,
    evaluateRsiStrategy,
    evaluateStrategy
};
