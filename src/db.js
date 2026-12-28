'use strict';

const { Pool } = require('pg');

function createPool(overrides = {}) {
    return new Pool({
        host: overrides.host || process.env.PGHOST || '127.0.0.1',
        port: Number(overrides.port || process.env.PGPORT || 5432),
        database: overrides.database || process.env.PGDATABASE,
        user: overrides.user || process.env.PGUSER,
        password: overrides.password || process.env.PGPASSWORD,
        max: Number(overrides.max || process.env.PGPOOL_MAX || 5),
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000
    });
}

/**
 * Runs `fn(client)` inside a PostgreSQL transaction protected by a
 * transaction-scoped advisory lock keyed to `lockNamespace:lockKey`.
 * Uses pg_advisory_xact_lock(int, int) with hashtext(), compatible with PG 10.23+.
 */
async function withAccountLock(pool, demoAccountId, fn, namespace = 'framaks_demo_trade') {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(
            'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
            [String(namespace), String(demoAccountId)]
        );
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        try {
            await client.query('ROLLBACK');
        } catch {
            // ignore rollback error
        }
        throw error;
    } finally {
        client.release();
    }
}

module.exports = {
    createPool,
    withAccountLock
};
