'use strict';

/**
 * tests/08-browser-e2e/test-server-runner.js
 * Boots an isolated Muster Express + 4-WS + MongoMemoryReplSet server on 127.0.0.1:0
 * in a clean Node process for Playwright E2E specs.
 */

require('../_infra/bootstrap');
const { startMongo, stopMongo } = require('../_infra/mongo');
const { startTestServer } = require('../_infra/app');

let srv = null;

async function start() {
  await startMongo({ replicaSet: true });
  srv = await startTestServer({ attachWebSockets: true });
  process.stdout.write(`READY ${srv.baseUrl}\n`);
}

async function shutdown() {
  try { if (srv) await srv.close(); } catch (_) {}
  try { await stopMongo({ drop: true }); } catch (_) {}
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
