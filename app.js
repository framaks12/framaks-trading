'use strict';

require('dotenv').config({ quiet: true });

const { createApp } = require('./src/create-app');
const { logEvent } = require('./src/security');

const runtime = createApp();
const PORT = process.env.PORT || 3000;

const server = runtime.app.listen(PORT, () => {
    console.log(`FRAMAKS TRADING listening on port ${PORT}`);
    runtime.recoverOnBoot().catch(err => {
        logEvent('warn', 'app.startup_recovery_error', { message: err.message });
    });
});

let shuttingDown = false;
async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logEvent('info', 'app.shutdown_initiated', { signal });
    server.close(async () => {
        await runtime.shutdown();
        process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
