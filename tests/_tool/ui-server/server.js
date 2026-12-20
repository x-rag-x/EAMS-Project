'use strict';

/**
 * tests/_tool/ui-server/server.js
 * Localhost-only (127.0.0.1) live Desktop Testing Control Dashboard server.
 * Security invariants:
 * - Binds strictly to 127.0.0.1 (never 0.0.0.0)
 * - CSPRNG per-launch session token (?token=... or X-Muster-Test-Token header)
 * - Strict CSP headers
 * - Allowlisted run actions only (never arbitrary shell execution)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { UI_ALLOWLISTED_ACTIONS, RINGS } = require('../config');
const { discoverTests, discoverCodebaseInventory } = require('../discovery');
const { TestOrchestrator } = require('../orchestrator');
const { saveRunArtifacts, readHistory, loadRun, loadBaseline } = require('../history');
const { diffRuns } = require('../diff');
const { toSarif } = require('../exporters/sarif');
const { toStandaloneHtml } = require('../exporters/html');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function startUiServer({ port = 0 } = {}) {
  const token = crypto.randomBytes(18).toString('hex');
  let activeController = null;
  let cachedInventory = null;
  const wsClients = new Set();

  function broadcast(event) {
    const payload = JSON.stringify(event);
    for (const ws of wsClients) {
      if (ws.readyState === 1) {
        try { ws.send(payload); } catch (_) {}
      }
    }
  }

  function isAuthorized(req, urlObj) {
    const qToken = urlObj.searchParams.get('token');
    const hToken = req.headers['x-muster-test-token'];
    const provided = qToken || hToken || '';
    if (!provided || provided.length !== token.length) return false;
    return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(token));
  }

  function sendJson(res, status, data) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(JSON.stringify(data));
  }

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws://127.0.0.1:*;"
    );

    if (!isAuthorized(req, urlObj)) {
      return sendJson(res, 401, { error: 'Missing or invalid session token.' });
    }

    if (req.method === 'GET' && pathname === '/api/state') {
      if (!cachedInventory) cachedInventory = discoverCodebaseInventory({ includeRoutes: true });
      return sendJson(res, 200, {
        rings: RINGS,
        actions: Object.keys(UI_ALLOWLISTED_ACTIONS),
        running: Boolean(activeController),
        latestRun: loadRun('latest'),
        baseline: loadBaseline(),
        history: readHistory().slice(-20).reverse(),
        inventory: cachedInventory,
      });
    }

    if (req.method === 'GET' && pathname === '/api/diff') {
      const a = loadRun(urlObj.searchParams.get('a'));
      const b = loadRun(urlObj.searchParams.get('b'));
      if (!a || !b) return sendJson(res, 404, { error: 'Run not found for diff.' });
      return sendJson(res, 200, diffRuns(a, b));
    }

    if (req.method === 'GET' && pathname === '/api/export/sarif') {
      const run = loadRun(urlObj.searchParams.get('run') || 'latest');
      if (!run) return sendJson(res, 404, { error: 'No recorded run.' });
      res.writeHead(200, { 'Content-Type': 'application/sarif+json; charset=utf-8', 'Content-Disposition': 'attachment; filename="security.sarif"' });
      return res.end(toSarif(run));
    }

    if (req.method === 'GET' && pathname === '/api/export/html') {
      const run = loadRun(urlObj.searchParams.get('run') || 'latest');
      if (!run) return sendJson(res, 404, { error: 'No recorded run.' });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Disposition': `attachment; filename="${run.runId}.html"` });
      return res.end(toStandaloneHtml(run));
    }

    if (req.method === 'POST' && pathname === '/api/abort') {
      if (activeController) {
        activeController.abort();
        broadcast({ type: 'run:aborted', at: new Date().toISOString() });
        return sendJson(res, 200, { ok: true, aborted: true });
      }
      return sendJson(res, 200, { ok: true, aborted: false });
    }

    if (req.method === 'POST' && pathname === '/api/run') {
      if (activeController) return sendJson(res, 409, { error: 'A test run is already in progress.' });
      const actionKey = urlObj.searchParams.get('action') || 'fast';
      const actionSpec = UI_ALLOWLISTED_ACTIONS[actionKey];
      if (!actionSpec) return sendJson(res, 400, { error: `Disallowed action: ${actionKey}` });

      activeController = new AbortController();
      const orch = new TestOrchestrator();
      orch.on('test:start', (e) => broadcast({ type: 'test:start', workerId: e.workerId, file: e.test.relPath, ring: e.test.ring }));
      orch.on('test:end', (e) => broadcast({
        type: 'test:end',
        workerId: e.workerId,
        file: e.result.relPath,
        ring: e.result.ring,
        ok: e.result.ok,
        durationMs: e.result.durationMs,
        cases: e.result.cases.length,
      }));

      let ringFilter = null;
      const ringIdx = actionSpec.args.indexOf('--ring');
      if (ringIdx >= 0 && actionSpec.args[ringIdx + 1]) {
        ringFilter = actionSpec.args[ringIdx + 1].split(',').map((s) => Number(s));
      }
      const tests = discoverTests({ rings: ringFilter });
      broadcast({ type: 'run:start', action: actionKey, totalFiles: tests.length, at: new Date().toISOString() });

      sendJson(res, 202, { ok: true, action: actionKey, totalFiles: tests.length });

      orch.execute(tests, { command: `ui:${actionKey}`, signal: activeController.signal })
        .then((result) => {
          saveRunArtifacts(result);
          broadcast({ type: 'run:complete', result });
        })
        .catch((err) => {
          broadcast({ type: 'run:error', message: err.message });
        })
        .finally(() => {
          activeController = null;
        });
      return;
    }

    // Static assets (index.html, app.css, app.js)
    const relFile = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const safePath = path.resolve(PUBLIC_DIR, relFile);
    if (!safePath.startsWith(PUBLIC_DIR) || !fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) {
      return sendJson(res, 404, { error: 'Not found' });
    }
    const ext = path.extname(safePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(safePath).pipe(res);
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    if (urlObj.pathname !== '/ws' || !isAuthorized(req, urlObj)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wsClients.add(ws);
      ws.on('close', () => wsClients.delete(ws));
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const actualPort = server.address().port;
      const url = `http://127.0.0.1:${actualPort}/?token=${token}`;
      resolve({
        server,
        port: actualPort,
        token,
        url,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

module.exports = { startUiServer };
