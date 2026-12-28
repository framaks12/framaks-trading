'use strict';

const EventEmitter = require('events');
const { requestDemoOtpUrl, validateDemoWsUrl } = require('./rest');
const { logEvent } = require('../security');

const DEFAULT_RPC_TIMEOUT_MS = 15000;
const BUY_RPC_TIMEOUT_MS = 20000;
const PING_INTERVAL_MS = 25000;

/**
 * Reusable authenticated Demo-only WebSocket RPC client for Deriv Options v1 API.
 * Strictly enforces Demo WS endpoints and never logs OTPs or tokens.
 */
class DerivDemoWsClient extends EventEmitter {
    constructor({ demoAccountId, getWsUrl, WebSocketImpl = globalThis.WebSocket, pingIntervalMs = PING_INTERVAL_MS }) {
        super();
        this.demoAccountId = demoAccountId;
        this.getWsUrl = getWsUrl;
        this.WebSocketImpl = WebSocketImpl;
        this.pingIntervalMs = pingIntervalMs;

        this.ws = null;
        this.connectingPromise = null;
        this.closedPermanently = false;
        this.nextReqId = 1;
        this.pending = new Map();
        this.subscriptions = new Map(); // subscriptionId -> callback
        this.pingTimer = null;
    }

    isOpen() {
        return Boolean(this.ws && this.ws.readyState === 1);
    }

    async connect() {
        if (this.closedPermanently) {
            throw new Error('Demo WebSocket client has been closed.');
        }
        if (this.isOpen()) return this.ws;
        if (this.connectingPromise) return this.connectingPromise;

        this.connectingPromise = this._openSocket().finally(() => {
            this.connectingPromise = null;
        });
        return this.connectingPromise;
    }

    async _openSocket() {
        const wsUrl = await this.getWsUrl();
        validateDemoWsUrl(wsUrl);

        const ws = new this.WebSocketImpl(wsUrl);

        await new Promise((resolve, reject) => {
            let settled = false;
            const timeout = setTimeout(() => {
                if (settled) return;
                settled = true;
                try { ws.close(); } catch { /* ignore */ }
                reject(new Error('Demo WebSocket connection timed out.'));
            }, DEFAULT_RPC_TIMEOUT_MS);

            ws.onopen = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                resolve();
            };

            ws.onerror = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                reject(new Error('Could not connect to Deriv Demo WebSocket.'));
            };

            ws.onclose = () => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timeout);
                    reject(new Error('Deriv Demo WebSocket closed during handshake.'));
                }
            };
        });

        this.ws = ws;
        this._attachRuntimeHandlers(ws);
        this._startPing();
        this.emit('connected');
        return ws;
    }

    _attachRuntimeHandlers(ws) {
        ws.onmessage = event => {
            let payload;
            try {
                payload = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
            } catch {
                return;
            }

            // Route responses to matching pending RPC
            const reqId = payload.req_id;
            if (reqId !== undefined && this.pending.has(reqId)) {
                const entry = this.pending.get(reqId);
                this.pending.delete(reqId);
                clearTimeout(entry.timeout);

                if (payload.error) {
                    const err = new Error(payload.error.message || 'Deriv API returned an error.');
                    err.code = payload.error.code || 'DERIV_API_ERROR';
                    err.derivError = payload.error;
                    entry.reject(err);
                } else {
                    if (entry.onSubscriptionUpdate && payload.subscription && payload.subscription.id) {
                        this.subscriptions.set(payload.subscription.id, entry.onSubscriptionUpdate);
                    }
                    entry.resolve(payload);
                }
                return;
            }

            // Route subscription stream pushes
            const subId = payload.subscription && payload.subscription.id;
            if (subId && this.subscriptions.has(subId)) {
                try {
                    this.subscriptions.get(subId)(payload);
                } catch (err) {
                    logEvent('error', 'deriv.ws_subscription_handler_error', {
                        demoAccountId: this.demoAccountId,
                        message: err.message
                    });
                }
            }
        };

        ws.onerror = () => {
            logEvent('warn', 'deriv.ws_error', { demoAccountId: this.demoAccountId });
        };

        ws.onclose = () => {
            if (this.ws === ws) {
                this.ws = null;
            }
            this._stopPing();
            this._rejectAllPending('Demo WebSocket disconnected before response arrived.', true);
            this.subscriptions.clear();
            this.emit('disconnected');
        };
    }

    _startPing() {
        this._stopPing();
        if (!this.pingIntervalMs || this.pingIntervalMs <= 0) return;
        this.pingTimer = setInterval(() => {
            if (this.isOpen()) {
                try {
                    this.ws.send(JSON.stringify({ ping: 1 }));
                } catch {
                    // ignore
                }
            }
        }, this.pingIntervalMs);
        if (typeof this.pingTimer.unref === 'function') {
            this.pingTimer.unref();
        }
    }

    _stopPing() {
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
    }

    _rejectAllPending(message, markAmbiguous = false) {
        for (const [reqId, entry] of this.pending.entries()) {
            this.pending.delete(reqId);
            clearTimeout(entry.timeout);
            const err = new Error(message);
            if (markAmbiguous && entry.isPurchase) {
                err.code = 'AMBIGUOUS_PURCHASE';
                err.ambiguous = true;
            } else {
                err.code = 'WS_DISCONNECTED';
            }
            entry.reject(err);
        }
    }

    async sendRequest(payload, options = {}) {
        const ws = await this.connect();
        const reqId = this.nextReqId++;
        const timeoutMs = options.timeoutMs || DEFAULT_RPC_TIMEOUT_MS;
        const isPurchase = Boolean(options.isPurchase);

        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                this.pending.delete(reqId);
                const err = new Error(
                    isPurchase
                        ? 'Deriv purchase response timed out; reconciliation required before any retry.'
                        : 'Deriv WebSocket request timed out.'
                );
                err.code = isPurchase ? 'AMBIGUOUS_PURCHASE' : 'WS_TIMEOUT';
                err.ambiguous = isPurchase;
                reject(err);
            }, timeoutMs);

            this.pending.set(reqId, {
                resolve,
                reject,
                timeout,
                isPurchase,
                onSubscriptionUpdate: options.onSubscriptionUpdate || null
            });

            try {
                ws.send(JSON.stringify({ ...payload, req_id: reqId }));
            } catch (sendErr) {
                this.pending.delete(reqId);
                clearTimeout(timeout);
                const err = new Error(sendErr.message || 'Failed to send request to Deriv.');
                err.code = isPurchase ? 'AMBIGUOUS_PURCHASE' : 'WS_SEND_ERROR';
                err.ambiguous = isPurchase;
                reject(err);
            }
        });
    }

    async requestProposal({ market, contractType, direction, barrier, stake, currency, durationTicks = 5 }) {
        const payload = {
            proposal: 1,
            amount: Number(stake),
            basis: 'stake',
            contract_type: direction,
            currency,
            duration: Number(durationTicks),
            duration_unit: 't',
            underlying_symbol: market
        };
        if (contractType === 'over_under' && barrier) {
            payload.barrier = String(barrier);
        }
        const response = await this.sendRequest(payload);
        if (!response.proposal) {
            throw new Error('Deriv did not return a proposal object.');
        }
        return response.proposal;
    }

    async buyContract({ proposalId, maxPrice, passthrough }) {
        const payload = {
            buy: String(proposalId),
            price: Number(maxPrice)
        };
        if (passthrough) {
            payload.passthrough = passthrough;
        }
        const response = await this.sendRequest(payload, {
            timeoutMs: BUY_RPC_TIMEOUT_MS,
            isPurchase: true
        });
        if (!response.buy) {
            const err = new Error('Deriv returned an incomplete buy response; reconciliation required.');
            err.code = 'AMBIGUOUS_PURCHASE';
            err.ambiguous = true;
            throw err;
        }
        return response.buy;
    }

    async getOpenContract(contractId) {
        const response = await this.sendRequest({
            proposal_open_contract: 1,
            contract_id: Number(contractId)
        });
        return response.proposal_open_contract || null;
    }

    async subscribeOpenContract(contractId, onUpdate) {
        const response = await this.sendRequest(
            {
                proposal_open_contract: 1,
                contract_id: Number(contractId),
                subscribe: 1
            },
            {
                onSubscriptionUpdate: payload => {
                    if (payload.proposal_open_contract) {
                        onUpdate(payload.proposal_open_contract, payload.subscription && payload.subscription.id);
                    }
                }
            }
        );
        const subId = response.subscription && response.subscription.id ? response.subscription.id : null;
        if (response.proposal_open_contract) {
            onUpdate(response.proposal_open_contract, subId);
        }
        return {
            subscriptionId: subId,
            contract: response.proposal_open_contract || null
        };
    }

    async forget(subscriptionId) {
        if (!subscriptionId) return;
        this.subscriptions.delete(subscriptionId);
        if (!this.isOpen()) return;
        try {
            await this.sendRequest({ forget: subscriptionId }, { timeoutMs: 5000 });
        } catch {
            // Best-effort cleanup
        }
    }

    async getPortfolio() {
        const response = await this.sendRequest({ portfolio: 1 });
        return (response.portfolio && Array.isArray(response.portfolio.contracts))
            ? response.portfolio.contracts
            : [];
    }

    async getStatement({ limit = 25, dateFrom } = {}) {
        const payload = {
            statement: 1,
            limit
        };
        if (dateFrom) {
            payload.date_from = Math.floor(dateFrom / 1000);
        }
        const response = await this.sendRequest(payload);
        return (response.statement && Array.isArray(response.statement.transactions))
            ? response.statement.transactions
            : [];
    }

    async getBalance() {
        const response = await this.sendRequest({ balance: 1 });
        return response.balance || null;
    }

    close() {
        this.closedPermanently = true;
        this._stopPing();
        this._rejectAllPending('Demo WebSocket client closed.', false);
        this.subscriptions.clear();
        if (this.ws) {
            try { this.ws.close(); } catch { /* ignore */ }
            this.ws = null;
        }
    }
}

/**
 * Manages reusable authenticated Demo WebSocket clients per demoAccountId.
 */
class DerivDemoClientPool {
    constructor({ restClient = null, WebSocketImpl = globalThis.WebSocket } = {}) {
        this.restClient = restClient || { requestDemoOtpUrl };
        this.WebSocketImpl = WebSocketImpl;
        this.clients = new Map();
    }

    getClient({ demoAccountId, getAccessToken, patAppId = null }) {
        const existing = this.clients.get(demoAccountId);
        if (existing && !existing.closedPermanently) {
            return existing;
        }

        const client = new DerivDemoWsClient({
            demoAccountId,
            WebSocketImpl: this.WebSocketImpl,
            getWsUrl: async () => {
                const accessToken = await getAccessToken();
                if (!accessToken) {
                    const err = new Error('Deriv session expired. Please reconnect.');
                    err.statusCode = 401;
                    err.code = 'SESSION_EXPIRED';
                    throw err;
                }
                const otp = await this.restClient.requestDemoOtpUrl(
                    accessToken,
                    demoAccountId,
                    patAppId ? { patAppId } : {}
                );
                return otp.url;
            }
        });

        this.clients.set(demoAccountId, client);
        return client;
    }

    closeAccount(demoAccountId) {
        const client = this.clients.get(demoAccountId);
        if (client) {
            client.close();
            this.clients.delete(demoAccountId);
        }
    }

    closeAll() {
        for (const client of this.clients.values()) {
            client.close();
        }
        this.clients.clear();
    }
}

module.exports = {
    DerivDemoWsClient,
    DerivDemoClientPool
};
