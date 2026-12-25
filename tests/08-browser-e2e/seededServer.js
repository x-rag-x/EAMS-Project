'use strict';

const path = require('path');
const { spawn } = require('child_process');

/** Ends a test server and waits until its database is gone from the temp folder. */
function stopServer(server) {
  if (server.exitCode !== null || !server.connected) return undefined;
  return new Promise((resolve) => {
    const timer = setTimeout(() => server.kill(), 40000); // ending the database may take it 25 s
    server.once('exit', () => { clearTimeout(timer); resolve(); });
    server.disconnect();
  });
}

/** Starts the isolated test server filled by ./seeds/<name>.js: { baseUrl, seed, stop }. */
async function startSeededServer(name) {
  const server = spawn(process.execPath, [path.join(__dirname, 'test-server-runner.js'), name], {
    env: { ...process.env, NODE_ENV: 'test', TZ: 'Asia/Kolkata' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const stop = () => stopServer(server);
  const started = await new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    const timer = setTimeout(() => reject(new Error(`E2E server timed out. ${err}`)), 40000);
    server.stdout.on('data', (chunk) => {
      out += chunk;
      const ready = out.match(/^READY (\S+)$/m);
      if (!ready) return;
      clearTimeout(timer);
      resolve({ baseUrl: ready[1], seed: JSON.parse(out.match(/^SEED (.+)$/m)[1]) });
    });
    server.stderr.on('data', (chunk) => { err += chunk; });
    server.once('exit', (code) => { clearTimeout(timer); reject(new Error(`E2E server exited early (${code}). ${err}`)); });
  }).catch((err) => { stop(); throw err; }); // or the run would wait for it for ever
  return { ...started, stop };
}

/** Signs the page in as the person of the seed, before its scripts run. */
async function signIn(page, { token, user }) {
  await page.addInitScript(([t, u]) => {
    sessionStorage.setItem('eams_token', t);
    sessionStorage.setItem('eams_user', JSON.stringify(u));
  }, [token, user]);
}

module.exports = { startSeededServer, stopServer, signIn };
