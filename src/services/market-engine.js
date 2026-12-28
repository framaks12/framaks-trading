'use strict';

const EventEmitter = require('events');
const { DERIV_PUBLIC_WS } = require('../config');
const { logEvent } = require('../security');
const {
    calculateEma,
    calculateRsi,
    classifyBias,
    calculateEmaSeparationPct,
    createQualityFilterState,
    evaluateQualityFilterTick,
    computeMultiTimeframeConsensus
} = require('./indicators');

const SYMBOL = 'R_100';
const CONSENSUS_GRANULARITIES = [60, 300, 900, 3600];

/**
 * Server-side R_100 market data & indicator engine connecting to Deriv's public WS.
 * Maintains 500-tick history, EMA 9/21/50, RSI 14, V100 Quality Filter state,
 * and 4-timeframe live candles (both `candles` history and `ohlc` live updates).
 */
class MarketEngine extends EventEmitter {
    constructor({ WebSocketImpl = globalThis.WebSocket, endpoint = DERIV_PUBLIC_WS } = {}) {
        super();
        this.WebSocketImpl = WebSocketImpl;
        this.endpoint = endpoint;

        this.ws = null;
        this.running = false;
        this.reconnectTimer = null;
        this.pingTimer = null;
        this.backoffMs = 1000;

        this.prices = [];
        this.lastEpoch = 0;
        this.prevRsi14 = null;
        this.qualityFilterState = createQualityFilterState();
        this.lastSnapshot = null;

        this.candlesByGranularity = { 60: [], 300: [], 900: [], 3600: [] };
        this.candleReqMap = new Map([
            [401, 60],
            [402, 300],
            [403, 900],
            [404, 3600]
        ]);
    }

    ensureRunning() {
        if (this.running) return;
        this.running = true;
        this._connect();
    }

    stop() {
        this.running = false;
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
        if (this.ws) {
            try { this.ws.close(); } catch { /* ignore */ }
            this.ws = null;
        }
    }

    getLatestSnapshot() {
        return this.lastSnapshot;
    }

    _scheduleReconnect() {
        if (!this.running) return;
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        const delay = this.backoffMs;
        this.backoffMs = Math.min(this.backoffMs * 2, 15000);
        this.reconnectTimer = setTimeout(() => this._connect(), delay);
        if (typeof this.reconnectTimer.unref === 'function') this.reconnectTimer.unref();
    }

    _connect() {
        if (!this.running) return;
        if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;

        let ws;
        try {
            ws = new this.WebSocketImpl(this.endpoint);
        } catch (err) {
            logEvent('warn', 'market_engine.connect_failed', { message: err.message });
            this._scheduleReconnect();
            return;
        }
        this.ws = ws;

        ws.onopen = () => {
            this.backoffMs = 1000;
            logEvent('info', 'market_engine.connected', { symbol: SYMBOL });

            // Fetch initial 100 ticks AND subscribe to live ticks so indicators warm up immediately
            ws.send(JSON.stringify({
                ticks_history: SYMBOL,
                adjust_start_time: 1,
                count: 100,
                end: 'latest',
                style: 'ticks',
                subscribe: 1,
                req_id: 101
            }));

            // Subscribe to 4-timeframe candles
            for (const [reqId, granularity] of this.candleReqMap.entries()) {
                ws.send(JSON.stringify({
                    ticks_history: SYMBOL,
                    adjust_start_time: 1,
                    count: 100,
                    end: 'latest',
                    style: 'candles',
                    granularity,
                    subscribe: 1,
                    req_id: reqId
                }));
            }

            if (this.pingTimer) clearInterval(this.pingTimer);
            this.pingTimer = setInterval(() => {
                if (this.ws && this.ws.readyState === 1) {
                    try { this.ws.send(JSON.stringify({ ping: 1 })); } catch { /* ignore */ }
                }
            }, 25000);
            if (typeof this.pingTimer.unref === 'function') this.pingTimer.unref();
        };

        ws.onmessage = event => {
            let payload;
            try {
                payload = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
            } catch {
                return;
            }
            if (payload.error) {
                logEvent('warn', 'market_engine.deriv_error', {
                    code: payload.error.code,
                    message: payload.error.message
                });
                return;
            }

            if (payload.msg_type === 'history' && payload.history && Array.isArray(payload.history.prices)) {
                this._seedHistory(payload.history.prices, payload.history.times || []);
                return;
            }

            if (payload.msg_type === 'candles' && Array.isArray(payload.candles)) {
                const granularity = this.candleReqMap.get(payload.req_id);
                if (granularity) {
                    this._mergeCandles(granularity, payload.candles);
                }
                return;
            }

            if (payload.msg_type === 'ohlc' && payload.ohlc) {
                const granularity = Number(payload.ohlc.granularity) || this.candleReqMap.get(payload.req_id);
                if (granularity && CONSENSUS_GRANULARITIES.includes(granularity)) {
                    this._mergeCandles(granularity, [{
                        epoch: Number(payload.ohlc.open_time),
                        open: Number(payload.ohlc.open),
                        high: Number(payload.ohlc.high),
                        low: Number(payload.ohlc.low),
                        close: Number(payload.ohlc.close)
                    }]);
                }
                return;
            }

            if (payload.msg_type === 'tick' && payload.tick && payload.tick.symbol === SYMBOL) {
                const price = Number(payload.tick.quote);
                const epoch = Number(payload.tick.epoch || Math.floor(Date.now() / 1000));
                if (Number.isFinite(price)) {
                    this.ingestTick(price, epoch, Date.now());
                }
            }
        };

        ws.onerror = () => {
            logEvent('warn', 'market_engine.ws_error', { symbol: SYMBOL });
        };

        ws.onclose = () => {
            if (this.ws === ws) this.ws = null;
            if (this.pingTimer) {
                clearInterval(this.pingTimer);
                this.pingTimer = null;
            }
            if (this.running) {
                this._scheduleReconnect();
            }
        };
    }

    _seedHistory(rawPrices, rawTimes) {
        const clean = [];
        for (let i = 0; i < rawPrices.length; i++) {
            const p = Number(rawPrices[i]);
            if (Number.isFinite(p)) clean.push(p);
        }
        if (!clean.length) return;
        this.prices = clean.slice(-500);
        const lastTime = rawTimes.length ? Number(rawTimes[rawTimes.length - 1]) : 0;
        if (Number.isFinite(lastTime) && lastTime > 0) {
            this.lastEpoch = lastTime;
        }
        const prevSlice = this.prices.slice(0, -1);
        this.prevRsi14 = calculateRsi(prevSlice, 14);
        logEvent('info', 'market_engine.history_seeded', { ticksLoaded: this.prices.length });
    }

    _mergeCandles(granularity, incoming) {
        const current = this.candlesByGranularity[granularity] || [];
        const merged = new Map(current.map(c => [c.epoch, c]));
        for (const item of incoming) {
            const candle = {
                epoch: Number(item.epoch),
                open: Number(item.open),
                high: Number(item.high),
                low: Number(item.low),
                close: Number(item.close)
            };
            if (
                Number.isFinite(candle.epoch) &&
                Number.isFinite(candle.open) &&
                Number.isFinite(candle.high) &&
                Number.isFinite(candle.low) &&
                Number.isFinite(candle.close)
            ) {
                merged.set(candle.epoch, candle);
            }
        }
        this.candlesByGranularity[granularity] = Array.from(merged.values())
            .sort((a, b) => a.epoch - b.epoch)
            .slice(-100);
    }

    /**
     * Deterministic tick ingestion (used live by WS and directly in unit/integration tests).
     */
    ingestTick(price, epoch = Math.floor(Date.now() / 1000), receivedAtMs = Date.now()) {
        if (!Number.isFinite(price)) return null;
        if (epoch && epoch === this.lastEpoch) return null;
        this.lastEpoch = epoch || this.lastEpoch;

        const prevRsi14 = this.prices.length > 14 ? calculateRsi(this.prices, 14) : this.prevRsi14;
        this.prices.push(price);
        if (this.prices.length > 500) this.prices.shift();

        const ema9 = calculateEma(this.prices, 9);
        const ema21 = calculateEma(this.prices, 21);
        const ema50 = calculateEma(this.prices, 50);
        const rsi14 = calculateRsi(this.prices, 14);
        this.prevRsi14 = rsi14;

        const bias = classifyBias(ema9, ema21, ema50);
        const separationPct = calculateEmaSeparationPct(ema9, ema21, ema50, price);

        let qualityFilter = null;
        if (ema9 !== null && ema21 !== null && ema50 !== null && rsi14 !== null) {
            qualityFilter = evaluateQualityFilterTick(this.qualityFilterState, {
                ema9,
                ema21,
                ema50,
                rsi14,
                price,
                prices: this.prices
            });
        }

        // Track RSI directional episode transitions for Bot 3 deduplication
        let rsiDirection = null;
        if (rsi14 !== null && prevRsi14 !== null) {
            if (rsi14 >= 52 && rsi14 <= 67 && rsi14 > prevRsi14) rsiDirection = 'Bullish';
            else if (rsi14 >= 33 && rsi14 <= 48 && rsi14 < prevRsi14) rsiDirection = 'Bearish';
            else if (prevRsi14 <= 30 && rsi14 > 30) rsiDirection = 'RevBullish';
            else if (prevRsi14 >= 70 && rsi14 < 70) rsiDirection = 'RevBearish';
        }
        if (rsiDirection && rsiDirection !== this.qualityFilterState.lastRsiDirection) {
            this.qualityFilterState.rsiEpisodeSeq += 1;
            this.qualityFilterState.lastRsiDirection = rsiDirection;
        } else if (!rsiDirection && rsi14 !== null && (rsi14 < 48 || rsi14 > 52)) {
            // Reset episode when RSI leaves neutral zone without trigger
            if (rsi14 > 70 || rsi14 < 30) {
                this.qualityFilterState.lastRsiDirection = null;
            }
        }

        const consensus = computeMultiTimeframeConsensus(this.candlesByGranularity);

        const snapshot = {
            symbol: SYMBOL,
            price,
            epoch,
            receivedAtMs,
            tickCount: this.prices.length,
            ema9,
            ema21,
            ema50,
            rsi14,
            prevRsi14,
            bias: bias || 'Collecting',
            separationPct,
            momentumUp: qualityFilter ? qualityFilter.momentumUp : (this.prices.length >= 6 && price > this.prices[this.prices.length - 6]),
            momentumDown: qualityFilter ? qualityFilter.momentumDown : (this.prices.length >= 6 && price < this.prices[this.prices.length - 6]),
            qualityFilter,
            rsiEpisodeId: rsiDirection ? `${rsiDirection.toLowerCase()}_${this.qualityFilterState.rsiEpisodeSeq}` : null,
            consensus
        };

        this.lastSnapshot = snapshot;
        this.emit('tickSnapshot', snapshot);
        return snapshot;
    }
}

module.exports = {
    MarketEngine
};
