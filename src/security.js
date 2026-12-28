'use strict';

const crypto = require('crypto');
const { APP_ORIGIN, COOKIE_NAME, isCookieSecure } = require('./config');

const REDACT_KEYS = new Set([
    'access_token',
    'token',
    'otp',
    'password',
    'pgpassword',
    'secret',
    'authorization',
    'cookie',
    'set-cookie',
    'code_verifier',
    'oauth_state',
    'access_token_ciphertext',
    'access_token_iv',
    'access_token_auth_tag'
]);

function sanitizeForLog(value, depth = 0) {
    if (depth > 4) return '[TRUNCATED]';
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') {
        return value
            .replace(/(otp=)[^&\s"']+/gi, '$1[REDACTED]')
            .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
            .replace(/(framaks_deriv_session=)[^;\s]+/gi, '$1[REDACTED]');
    }
    if (Array.isArray(value)) {
        return value.slice(0, 20).map(item => sanitizeForLog(item, depth + 1));
    }
    if (typeof value === 'object') {
        const clean = {};
        for (const [k, v] of Object.entries(value)) {
            if (REDACT_KEYS.has(k.toLowerCase())) {
                clean[k] = '[REDACTED]';
            } else {
                clean[k] = sanitizeForLog(v, depth + 1);
            }
        }
        return clean;
    }
    return value;
}

function logEvent(level, event, details = {}) {
    const entry = {
        ts: new Date().toISOString(),
        level,
        event,
        ...sanitizeForLog(details)
    };
    const line = JSON.stringify(entry);
    if (level === 'error' || level === 'critical') {
        console.error(line);
    } else if (level === 'warn') {
        console.warn(line);
    } else {
        console.log(line);
    }
}

function getKeys() {
    const signing = process.env.SESSION_SIGNING_SECRET || '';
    const encryption = process.env.DERIV_TOKEN_ENCRYPTION_KEY || '';

    if (!/^[a-fA-F0-9]{64}$/.test(signing) ||
        !/^[a-fA-F0-9]{64}$/.test(encryption)) {
        throw new Error('Security keys are missing or invalid.');
    }

    return {
        signingKey: Buffer.from(signing, 'hex'),
        encryptionKey: Buffer.from(encryption, 'hex')
    };
}

function randomValue(bytes = 32) {
    return crypto.randomBytes(bytes).toString('base64url');
}

function signSession(sessionId) {
    const { signingKey } = getKeys();

    return crypto
        .createHmac('sha256', signingKey)
        .update(sessionId)
        .digest('base64url');
}

function setSessionCookie(res, sessionId, maxAge) {
    const signature = signSession(sessionId);
    const secureFlag = isCookieSecure() ? '; Secure' : '';

    res.setHeader(
        'Set-Cookie',
        `${COOKIE_NAME}=${sessionId}.${signature}; Path=/; HttpOnly${secureFlag}; SameSite=Lax; Max-Age=${maxAge}`
    );
}

function clearSessionCookie(res) {
    const secureFlag = isCookieSecure() ? '; Secure' : '';

    res.setHeader(
        'Set-Cookie',
        `${COOKIE_NAME}=; Path=/; HttpOnly${secureFlag}; SameSite=Lax; Max-Age=0`
    );
}

function getSessionId(req) {
    try {
        const cookies = (req.headers.cookie || '').split(';');

        const entry = cookies
            .map(item => item.trim())
            .find(item => item.startsWith(COOKIE_NAME + '='));

        if (!entry) return null;

        const value = entry.substring(COOKIE_NAME.length + 1);
        const parts = value.split('.');

        if (parts.length !== 2) return null;

        const [sessionId, suppliedSignature] = parts;

        if (!/^[a-f0-9]{64}$/i.test(sessionId)) return null;

        const expectedSignature = signSession(sessionId);
        const supplied = Buffer.from(suppliedSignature);
        const expected = Buffer.from(expectedSignature);

        if (supplied.length !== expected.length ||
            !crypto.timingSafeEqual(supplied, expected)) {
            return null;
        }

        return sessionId;
    } catch {
        return null;
    }
}

function encryptToken(token) {
    const { encryptionKey } = getKeys();
    const iv = crypto.randomBytes(12);

    const cipher = crypto.createCipheriv(
        'aes-256-gcm',
        encryptionKey,
        iv
    );

    let encrypted = cipher.update(token, 'utf8', 'base64');
    encrypted += cipher.final('base64');

    return {
        ciphertext: encrypted,
        iv: iv.toString('base64'),
        authTag: cipher.getAuthTag().toString('base64')
    };
}

function decryptToken(ciphertext, iv, authTag) {
    const { encryptionKey } = getKeys();

    const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        encryptionKey,
        Buffer.from(iv, 'base64')
    );

    decipher.setAuthTag(Buffer.from(authTag, 'base64'));

    let decrypted = decipher.update(ciphertext, 'base64', 'utf8');
    decrypted += decipher.final('utf8');

    return decrypted;
}

function isPermittedOrigin(req) {
    const origin = req.get('origin');
    if (origin) {
        return origin === APP_ORIGIN;
    }
    // Reject mutating requests missing Origin unless Referer explicitly matches APP_ORIGIN
    const referer = req.get('referer');
    if (referer) {
        try {
            return new URL(referer).origin === APP_ORIGIN;
        } catch {
            return false;
        }
    }
    return false;
}

function requireSameOrigin(req, res, next) {
    if (!isPermittedOrigin(req)) {
        return res.status(403).json({
            ok: false,
            error: 'Request origin not permitted.'
        });
    }
    return next();
}

/**
 * Lightweight fixed-window rate limiter (zero external dependencies, safe for shared hosting).
 */
function createRateLimiter({ windowMs, maxRequests, keyPrefix = 'rl', keyFn = null }) {
    const buckets = new Map();

    const cleanup = setInterval(() => {
        const now = Date.now();
        for (const [k, entry] of buckets.entries()) {
            if (entry.resetAt <= now) {
                buckets.delete(k);
            }
        }
    }, Math.max(windowMs, 30000));
    if (typeof cleanup.unref === 'function') cleanup.unref();

    return function rateLimitMiddleware(req, res, next) {
        const now = Date.now();
        const subject = keyFn ? keyFn(req) : (getSessionId(req) || req.ip || 'unknown');
        const key = `${keyPrefix}:${subject}`;
        let bucket = buckets.get(key);

        if (!bucket || bucket.resetAt <= now) {
            bucket = { count: 0, resetAt: now + windowMs };
            buckets.set(key, bucket);
        }

        bucket.count += 1;

        if (bucket.count > maxRequests) {
            const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
            res.setHeader('Retry-After', String(retryAfterSec));
            return res.status(429).json({
                ok: false,
                error: 'Too many requests. Please wait before retrying.'
            });
        }

        return next();
    };
}

async function loadActiveSessionToken(pool, sessionId) {
    if (!sessionId) return null;

    const result = await pool.query(
        `SELECT session_id,
                access_token_ciphertext,
                access_token_iv,
                access_token_auth_tag,
                token_expires_at
         FROM deriv_sessions
         WHERE session_id = $1
           AND access_token_ciphertext IS NOT NULL
           AND token_expires_at > NOW()`,
        [sessionId]
    );

    if (result.rows.length !== 1) return null;

    const row = result.rows[0];
    const accessToken = decryptToken(
        row.access_token_ciphertext,
        row.access_token_iv,
        row.access_token_auth_tag
    );

    return {
        sessionId: row.session_id,
        accessToken,
        expiresAt: row.token_expires_at
    };
}

module.exports = {
    sanitizeForLog,
    logEvent,
    getKeys,
    randomValue,
    signSession,
    setSessionCookie,
    clearSessionCookie,
    getSessionId,
    encryptToken,
    decryptToken,
    isPermittedOrigin,
    requireSameOrigin,
    createRateLimiter,
    loadActiveSessionToken
};
