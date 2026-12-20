'use strict';

/**
 * Ring 7 · Security Suite 06 · Pagination Caps, WebSocket Per-IP Cap (Anti-XFF Spoof) & Anti-DoS Limits
 * Ports legacy IV0-T5 (limits.test.js) onto real MongoDB + real JWT.
 */

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const { startTestServer } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');
const M = require('../../models');

describe('Ring 7 · SEC-06 · Pagination Caps & WebSocket Per-IP Cap (Anti-X-Forwarded-For Spoof)', () => {
  let srv;
  let admin;

  before(async () => {
    await startMongo({ replicaSet: true });
    await clearDatabase();
    srv = await startTestServer({ attachWebSockets: true });
    admin = await mintAuthSession('admin');

    // Seed 230 users in real MongoDB to verify pagination hard cap at 200
    const docs = Array.from({ length: 230 }, (_, i) => ({
      username: `cap_user_${i}`,
      role: 'student',
      trackId: `TR-CAP-${i}`,
      fullName: `Cap User ${i}`,
      status: 'active',
    }));
    await M.User.insertMany(docs);
  });

  after(async () => {
    if (srv) await srv.close();
    await stopMongo({ drop: true });
  });

  it('IV0-T5: GET /api/users caps limit at 200 for limit=all, limit=0, and limit=5000 on real MongoDB', async () => {
    for (const q of ['all', '0', '5000']) {
      const res = await request(srv.baseUrl).get(`/api/users?limit=${q}`).set(admin.authHeader);
      assert.equal(res.status, 200, `limit=${q} returned ${res.status}`);
      const rows = res.body.users || res.body.data || [];
      assert.ok(rows.length <= 200, `limit=${q} returned ${rows.length} rows (must be <= 200)`);
      if (res.body.limit !== undefined) {
        assert.ok(res.body.limit <= 200, `res.body.limit must be <= 200 for limit=${q}`);
      }
    }
  });

  it('IV0-T5: /ws/board enforces per-IP cap (10) and ignores forged X-Forwarded-For headers', async () => {
    const sockets = [];
    function openUpgrade(fakeIp) {
      return new Promise((resolve, reject) => {
        const client = net.connect({ host: '127.0.0.1', port: srv.port }, () => {
          client.write(
            'GET /ws/board HTTP/1.1\r\n' +
            `Host: 127.0.0.1:${srv.port}\r\n` +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
            'Sec-WebSocket-Version: 13\r\n' +
            `X-Forwarded-For: ${fakeIp}\r\n\r\n`
          );
        });
        client.once('data', (data) => resolve({ client, response: data.toString() }));
        client.on('error', reject);
      });
    }

    try {
      for (let i = 1; i <= 10; i++) {
        const res = await openUpgrade(`203.0.113.${i}`);
        sockets.push(res.client);
        assert.ok(!res.response.startsWith('HTTP/1.1 429'), `Connection ${i} should not hit 429`);
      }
      const eleventh = await openUpgrade('203.0.113.99');
      sockets.push(eleventh.client);
      assert.ok(
        eleventh.response.startsWith('HTTP/1.1 429'),
        `11th connection must be capped with 429 despite forged XFF, got: ${eleventh.response.slice(0, 40)}`
      );
    } finally {
      for (const s of sockets) { try { s.destroy(); } catch (_) {} }
    }
  });

  it('rejects oversized JSON body (> limit) with 413 without crashing server', async () => {
    const huge = JSON.stringify({ payload: 'x'.repeat(6 * 1024 * 1024) });
    const res = await request(srv.baseUrl)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send(huge);
    assert.ok([400, 413].includes(res.status), `Oversized body must return 400/413 (got ${res.status})`);
  });
});
