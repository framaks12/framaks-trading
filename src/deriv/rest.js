'use strict';

const {
    DERIV_API_BASE,
    DERIV_DEMO_WS_HOST,
    DERIV_DEMO_WS_PATH
} = require('../config');
const { logEvent } = require('../security');

function buildAuthHeaders(accessToken, options = {}) {
    const headers = {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json'
    };
    // Only include Deriv-App-ID for PAT test mode; OAuth Bearer tokens do not require it.
    if (options.patAppId) {
        headers['Deriv-App-ID'] = String(options.patAppId);
    }
    return headers;
}

function normalizeAccounts(accountData) {
    const rawAccounts = Array.isArray(accountData && accountData.data)
        ? accountData.data
        : accountData && accountData.data
            ? [accountData.data]
            : [];

    return rawAccounts.map(account => ({
        accountId: account.account_id ?? null,
        accountType: account.account_type ?? null,
        currency: account.currency ?? null,
        balance: account.balance !== null && account.balance !== undefined
            ? Number(account.balance)
            : null,
        rawBalance: account.balance ?? null,
        status: account.status ?? null,
        group: account.group ?? null
    }));
}

async function fetchDerivAccounts(accessToken, options = {}) {
    const fetchImpl = options.fetchImpl || fetch;
    const response = await fetchImpl(`${DERIV_API_BASE}/accounts`, {
        method: 'GET',
        headers: buildAuthHeaders(accessToken, options),
        signal: AbortSignal.timeout(options.timeoutMs || 15000)
    });

    if (!response.ok) {
        const err = new Error(
            response.status === 401
                ? 'Deriv authorization expired. Please reconnect.'
                : 'Could not retrieve Deriv account information.'
        );
        err.statusCode = response.status === 401 ? 401 : 502;
        err.derivHttpStatus = response.status;
        throw err;
    }

    const payload = await response.json();
    return normalizeAccounts(payload);
}

/**
 * Non-negotiable Demo-only verifier:
 * Fetches accounts directly from Deriv using the session's encrypted token
 * and guarantees we return ONLY a verified active Demo account.
 */
async function resolveVerifiedDemoAccount(accessToken, options = {}) {
    const accounts = await fetchDerivAccounts(accessToken, options);
    const demoAccount = accounts.find(
        account => String(account.accountType || '').toLowerCase() === 'demo' &&
            Boolean(account.accountId)
    );

    if (!demoAccount) {
        const err = new Error('A verified Deriv Demo account is required. Real accounts are view-only.');
        err.statusCode = 403;
        err.code = 'DEMO_ACCOUNT_REQUIRED';
        throw err;
    }

    if (options.expectedDemoAccountId &&
        String(options.expectedDemoAccountId) !== String(demoAccount.accountId)) {
        const err = new Error('Demo account ownership verification failed.');
        err.statusCode = 403;
        err.code = 'DEMO_ACCOUNT_MISMATCH';
        throw err;
    }

    if (!demoAccount.currency || typeof demoAccount.currency !== 'string') {
        const err = new Error('Verified Demo account is missing a valid currency.');
        err.statusCode = 502;
        err.code = 'INVALID_DEMO_ACCOUNT';
        throw err;
    }

    return { demoAccount, accounts };
}

function validateDemoWsUrl(wsUrl) {
    let parsedUrl;
    try {
        parsedUrl = new URL(wsUrl);
    } catch {
        const err = new Error('Deriv returned an invalid WebSocket URL.');
        err.statusCode = 502;
        throw err;
    }

    // Strict Demo-only URL check: NEVER allow /ws/real
    if (
        parsedUrl.protocol !== 'wss:' ||
        parsedUrl.hostname !== DERIV_DEMO_WS_HOST ||
        parsedUrl.pathname !== DERIV_DEMO_WS_PATH ||
        !parsedUrl.searchParams.has('otp')
    ) {
        logEvent('error', 'deriv.invalid_demo_ws_url', {
            protocol: parsedUrl.protocol,
            hostname: parsedUrl.hostname,
            pathname: parsedUrl.pathname
        });
        const err = new Error('Deriv did not return a valid Demo WebSocket connection URL.');
        err.statusCode = 502;
        throw err;
    }

    return wsUrl;
}

async function requestDemoOtpUrl(accessToken, demoAccountId, options = {}) {
    const fetchImpl = options.fetchImpl || fetch;

    if (!demoAccountId || typeof demoAccountId !== 'string') {
        const err = new Error('A verified Demo account ID is required for OTP.');
        err.statusCode = 403;
        throw err;
    }

    const response = await fetchImpl(
        `${DERIV_API_BASE}/accounts/${encodeURIComponent(demoAccountId)}/otp`,
        {
            method: 'POST',
            headers: buildAuthHeaders(accessToken, options),
            signal: AbortSignal.timeout(options.timeoutMs || 15000)
        }
    );

    if (!response.ok) {
        const err = new Error(
            response.status === 401
                ? 'Deriv authorization expired. Please reconnect.'
                : 'Could not authorize the Demo WebSocket connection.'
        );
        err.statusCode = response.status === 401 ? 401 : 502;
        err.derivHttpStatus = response.status;
        throw err;
    }

    const otpData = await response.json();
    const wsUrl = validateDemoWsUrl(otpData && otpData.data && otpData.data.url);

    return {
        url: wsUrl,
        expiresIn: 120,
        accountType: 'demo',
        demoAccountId
    };
}

module.exports = {
    buildAuthHeaders,
    normalizeAccounts,
    fetchDerivAccounts,
    resolveVerifiedDemoAccount,
    validateDemoWsUrl,
    requestDemoOtpUrl
};
