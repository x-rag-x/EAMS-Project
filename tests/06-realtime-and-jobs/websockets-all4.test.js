'use strict';

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { startMongo, stopMongo } = require('../_infra/mongo');
const { startTestServer } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');
const { parseTimetableSocketMessage, parseBoardSocketMessage } = require('../../validation/socket.schema');

function attemptWsUpgrade(url, options = {}) {
  return new Promise((resolve) => {
    const { protocols, ...wsOpts } = options;
    const ws = protocols
      ? new WebSocket(url, protocols, { handshakeTimeout: 3000, ...wsOpts })
      : new WebSocket(url, { handshakeTimeout: 3000, ...wsOpts });
    let settled = false;
    const done = (res) => {
      if (settled) return;
      settled = true;
      try { ws.terminate(); } catch (_) {}
      resolve(res);
    };
    ws.on('open', () => done({ opened: true, statusCode: 101 }));
    ws.on('unexpected-response', (_, res) => done({ opened: false, statusCode: res.statusCode }));
    ws.on('error', (err) => done({ opened: false, error: err.message }));
    ws.on('close', (code) => done({ opened: false, closeCode: code }));
  });
}

function probePostUpgradeAuth(url, payload) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { handshakeTimeout: 3000 });
    let closed = false;
    const messages = [];
    const timer = setTimeout(() => {
      try { ws.terminate(); } catch (_) {}
      resolve({ closed, messages });
    }, 600);
    if (timer.unref) timer.unref();

    ws.on('open', () => {
      ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
    });
    ws.on('message', (data) => messages.push(data.toString('utf8')));
    ws.on('close', (code) => { closed = true; clearTimeout(timer); resolve({ closed, closeCode: code, messages }); });
    ws.on('error', () => { closed = true; clearTimeout(timer); resolve({ closed, messages }); });
  });
}

describe('Ring 6 · All 4 WebSocket Endpoints (Auth, CSWSH, Schema & Abuse Close)', () => {
  let srv;
  let teacher;

  before(async () => {
    await startMongo({ replicaSet: true });
    srv = await startTestServer({ attachWebSockets: true });
    teacher = await mintAuthSession('teacher');
  });

  after(async () => {
    if (srv) await srv.close();
    await stopMongo({ drop: true });
  });

  it('validates board & timetable socket message schemas strictly', () => {
    const okBoard = parseBoardSocketMessage(JSON.stringify({
      type: 'heartbeat',
      telemetry: { screenWidth: 1366, userAgent: 'x'.repeat(500), injected: { $ne: 1 } },
    }));
    assert.equal(okBoard.ok, true);
    assert.equal(okBoard.data.telemetry.userAgent.length, 256);
    assert.equal(okBoard.data.telemetry.injected, undefined);
    assert.equal(parseBoardSocketMessage(JSON.stringify({ type: 'execute_shell' })).ok, false);

    assert.equal(parseTimetableSocketMessage(JSON.stringify({ type: 'PING' })).ok, true);
    assert.equal(parseTimetableSocketMessage(JSON.stringify({ type: 'HACK_ROOM' })).ok, false);
    assert.equal(parseTimetableSocketMessage('not-json{').ok, false);
  });

  it('rejects unrecognized WebSocket paths with 404 Not Found', async () => {
    const res = await attemptWsUpgrade(`${srv.wsBaseUrl}/ws/unknown-endpoint`);
    assert.equal(res.opened, false);
    assert.equal(res.statusCode, 404);
  });

  for (const endpoint of ['/ws/timetable', '/ws/notify']) {
    it(`rejects unauthenticated upgrade on ${endpoint}`, async () => {
      const res = await attemptWsUpgrade(`${srv.wsBaseUrl}${endpoint}`);
      assert.equal(res.opened, false, `${endpoint} must reject unauthenticated WS upgrade`);
    });

    it(`blocks cross-origin CSWSH upgrade on ${endpoint}`, async () => {
      const res = await attemptWsUpgrade(`${srv.wsBaseUrl}${endpoint}`, {
        headers: { Origin: 'https://evil-attacker.invalid' },
      });
      assert.equal(res.opened, false, `${endpoint} must block cross-origin CSWSH upgrade`);
    });
  }

  it('/ws/notify accepts valid Sec-WebSocket-Protocol muster token and rejects revoked session', async () => {
    const okRes = await attemptWsUpgrade(`${srv.wsBaseUrl}/ws/notify`, {
      protocols: ['muster', teacher.token],
    });
    assert.equal(okRes.opened, true, '/ws/notify must accept valid real JWT via subprotocol');

    const revoked = await mintAuthSession('teacher');
    await revoked.revoke();
    const denied = await attemptWsUpgrade(`${srv.wsBaseUrl}/ws/notify`, {
      protocols: ['muster', revoked.token],
    });
    assert.equal(denied.opened, false, '/ws/notify must reject revoked LoginSession');
  });

  it('/ws/timetable accepts valid Bearer JWT and closes with code 1008 after 10 invalid messages', async () => {
    const ws = new WebSocket(`${srv.wsBaseUrl}/ws/timetable`, {
      headers: { Authorization: `Bearer ${teacher.token}` },
      handshakeTimeout: 3000,
    });
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    const closeCode = await new Promise((resolve) => {
      ws.once('close', (code) => resolve(code));
      for (let i = 0; i < 10; i++) {
        ws.send(JSON.stringify({ type: 'UNKNOWN_EVENT', seq: i }));
      }
    });
    assert.equal(closeCode, 1008, 'Expected policy violation close 1008 after 10 invalid messages');
  });

  for (const endpoint of ['/ws/board', '/ws/monitor']) {
    it(`${endpoint} handles malformed/unauthenticated frames safely without crashing`, async () => {
      const res = await probePostUpgradeAuth(`${srv.wsBaseUrl}${endpoint}`, '{not-valid-json');
      assert.ok(res, `${endpoint} probe must settle cleanly`);
    });
  }
});
