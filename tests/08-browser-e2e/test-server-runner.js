'use strict';

/**
 * tests/08-browser-e2e/test-server-runner.js
 * Boots an isolated Muster Express + 4-WS + MongoMemoryReplSet server on 127.0.0.1:0
 * in a clean Node process for Playwright E2E specs.
 * With the name of a file in ./seeds, it fills the database first and prints what the spec needs: SEED {json}
 */

require('../_infra/bootstrap');
const { startMongo, stopMongo } = require('../_infra/mongo');
const { startTestServer } = require('../_infra/app');

let srv = null;

async function start() {
  await startMongo({ replicaSet: true });
  srv = await startTestServer({ attachWebSockets: true });
  const seed = process.argv[2];
  if (seed) process.stdout.write(`SEED ${JSON.stringify(await require(`./seeds/${seed}`)())}\n`);
  process.stdout.write(`READY ${srv.baseUrl}\n`);
}

const started = start().then(() => 0, (err) => { console.error(err); return 1; });

async function shutdown() {
  const code = await started; // a database that is still starting cannot be removed
  try { if (srv) await srv.close(); } catch (_) {}
  try { await stopMongo({ drop: true }); } catch (_) {}
  process.exit(code);
}

// The spec that started this server is done, or was stopped itself. Windows has no SIGTERM: a signal ends the process at once,
// and every run would leave its database of 200 MB in the temp folder.
process.on('disconnect', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

started.then((code) => { if (code) shutdown(); });
