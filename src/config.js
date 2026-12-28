'use strict';

const APP_ORIGIN = (process.env.APP_ORIGIN || 'https://trading.framaks.online').replace(/\/+$/, '');
const REDIRECT_URI = process.env.DERIV_REDIRECT_URI || `${APP_ORIGIN}/api/deriv/callback`;
const COOKIE_NAME = 'framaks_deriv_session';
const AUTH_URL = 'https://auth.deriv.com/oauth2/auth';
const TOKEN_URL = 'https://auth.deriv.com/oauth2/token';
const DERIV_API_BASE = 'https://api.derivws.com/trading/v1/options';
const DERIV_PUBLIC_WS = 'wss://api.derivws.com/trading/v1/options/ws/public';
const DERIV_DEMO_WS_HOST = 'api.derivws.com';
const DERIV_DEMO_WS_PATH = '/trading/v1/options/ws/demo';

const SUPPORTED_MARKETS = Object.freeze(['R_100', 'R_75', 'R_50', 'R_25', 'R_10', 'JD50']);
const SUPPORTED_CONTRACT_TYPES = Object.freeze(['rise_fall', 'over_under']);
const RISE_FALL_DIRECTIONS = Object.freeze(['CALL', 'PUT']);
const OVER_UNDER_DIRECTIONS = Object.freeze(['HIGHER', 'LOWER']);

const HARD_MIN_STAKE = 0.35;
const HARD_MAX_STAKE = 100;
const MANUAL_DEFAULT_MAX_STAKE = 10;
const DEFAULT_DURATION_TICKS = 5;
const SIGNAL_MAX_AGE_MS = 10 * 1000;
const QUOTE_MAX_PRICE_SLIPPAGE_PCT = 0.02;

const STRATEGY_CATALOG = Object.freeze({
    v100_momentum_scalper: {
        strategyKey: 'v100_momentum_scalper',
        displayName: 'V100 Momentum Scalper',
        market: 'R_100',
        contractType: 'rise_fall',
        durationTicks: 5,
        defaultStake: 1.0,
        defaultCooldownSeconds: 15,
        defaultConfig: {
            minEmaSeparationPct: 0.01,
            bullishRsiMin: 50,
            bullishRsiMax: 68,
            bearishRsiMin: 32,
            bearishRsiMax: 50,
            requiredStableTicks: 3,
            requireQualityFilter: true,
            maxSignalAgeMs: 8000
        }
    },
    ema_strategy: {
        strategyKey: 'ema_strategy',
        displayName: 'EMA Strategy',
        market: 'R_100',
        contractType: 'rise_fall',
        durationTicks: 5,
        defaultStake: 1.0,
        defaultCooldownSeconds: 20,
        defaultConfig: {
            minEmaSeparationPct: 0.012,
            confirmTicks: 2,
            avoidOverboughtRsi: 72,
            avoidOversoldRsi: 28,
            requireCandleTrendAgreement: false,
            maxSignalAgeMs: 8000
        }
    },
    rsi_strategy: {
        strategyKey: 'rsi_strategy',
        displayName: 'RSI Strategy',
        market: 'R_100',
        contractType: 'rise_fall',
        durationTicks: 5,
        defaultStake: 1.0,
        defaultCooldownSeconds: 20,
        defaultConfig: {
            mode: 'momentum_zone', // 'momentum_zone' or 'reversal'
            bullishRsiMin: 52,
            bullishRsiMax: 67,
            bearishRsiMin: 33,
            bearishRsiMax: 48,
            oversoldLevel: 30,
            overboughtLevel: 70,
            requireTrendConfirmation: true,
            requireMomentumConfirmation: true,
            maxSignalAgeMs: 8000
        }
    }
});

const DEFAULT_RISK_SETTINGS = Object.freeze({
    maxStake: 5.0,
    maxDailyLoss: 25.0,
    maxDailyTrades: 30,
    maxConcurrentOpen: 1,
    maxConsecutiveLosses: 3,
    minAccountBalance: 50.0,
    perStrategyMaxDailyLoss: 15.0,
    perStrategyMaxDailyTrades: 15,
    emergencyStop: false
});

function isCookieSecure() {
    if (process.env.ALLOW_INSECURE_LOCAL_COOKIE === 'true') {
        return false;
    }
    return APP_ORIGIN.startsWith('https://');
}

function isBotTradingEnabled() {
    // Enabled only after full execution and risk-management verification passes,
    // or explicitly gated via env var (default true once Phase 7 passes, can be killed via BOT_TRADING_ENABLED=false).
    return process.env.BOT_TRADING_ENABLED !== 'false';
}

function isDemoOnlyEnforced() {
    // Non-negotiable safety invariant: always true.
    return true;
}

module.exports = {
    APP_ORIGIN,
    REDIRECT_URI,
    COOKIE_NAME,
    AUTH_URL,
    TOKEN_URL,
    DERIV_API_BASE,
    DERIV_PUBLIC_WS,
    DERIV_DEMO_WS_HOST,
    DERIV_DEMO_WS_PATH,
    SUPPORTED_MARKETS,
    SUPPORTED_CONTRACT_TYPES,
    RISE_FALL_DIRECTIONS,
    OVER_UNDER_DIRECTIONS,
    HARD_MIN_STAKE,
    HARD_MAX_STAKE,
    MANUAL_DEFAULT_MAX_STAKE,
    DEFAULT_DURATION_TICKS,
    SIGNAL_MAX_AGE_MS,
    QUOTE_MAX_PRICE_SLIPPAGE_PCT,
    STRATEGY_CATALOG,
    DEFAULT_RISK_SETTINGS,
    isCookieSecure,
    isBotTradingEnabled,
    isDemoOnlyEnforced
};
