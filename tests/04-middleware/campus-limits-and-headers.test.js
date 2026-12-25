'use strict';

// Request limits for a college behind one address, file streams that break, and cache and CSP headers.
// Audit 2026-12-23: R1, R2, R5 and S14.

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('stream');
const { spawnSync } = require('child_process');
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const cfg = require('../../config');
const limiters = require('../../utils/rateLimiters');
const { signBoardSelfCookie } = require('../../utils/boardCookie');
const { getApp } = require('../_infra/app');

const ROOT = path.resolve(__dirname, '../..');

/** How many of `n` requests pass; `headersOf(i)` gives the headers of each. `setUp` runs before the limiter, `answer` is what a passed request gets. */
async function passed(limiter, n, headersOf = () => ({}), { setUp = (req, res, next) => next(), answer = 200 } = {}) {
  const app = express();
  app.use(setUp, limiter, (req, res) => res.status(answer).json({ ok: answer === 200 }));
  const server = app.listen(0, '127.0.0.1');
  try {
    let ok = 0;
    for (let i = 0; i < n; i += 25) {
      const batch = await Promise.all(Array.from({ length: Math.min(25, n - i) }, (_, k) => request(server).get('/').set(headersOf(i + k))));
      ok += batch.filter(r => r.status === answer).length;
    }
    return ok;
  } finally {
    server.close();
  }
}
const bearer = (claims, secret) => ({ Authorization: `Bearer ${jwt.sign(claims, secret, { algorithm: 'HS256' })}` });

describe('Limits for a whole campus on one address (R1)', () => {
  it('a class of 60 can register its phones, but one ticket only gets 10 tries', async () => {
    const ticket = (id) => bearer({ type: 'device_registration', ticketId: id }, cfg.JWT_SECRET);
    assert.equal(await passed(limiters.deviceClaimIpLimiter, 60, i => ticket(`T-${i}`)), 60);
    assert.equal(await passed(limiters.deviceClaimIpLimiter, 15, () => ticket('T-SAME')), 10);
  });

  it('tokens this server did not sign share one small count, whatever ticket they name', async () => {
    assert.equal(await passed(limiters.deviceClaimIpLimiter, 15, i => bearer({ type: 'device_registration', ticketId: `X-${i}` }, 'not-our-secret')), 10);
  });

  it('public settings answer a busy period, and one device is still limited', async () => {
    assert.equal(await passed(limiters.publicSettingsLimiter, 200), 200);
    assert.equal(await passed(limiters.publicSettingsLimiter, 75, () => ({ 'x-device-id': 'DEV-1' })), 60);
  });

  it('every smart board has its own count', async () => {
    const board = (id) => bearer({ aud: 'board', deviceId: id }, cfg.BOARD_JWT_SECRET);
    assert.equal(await passed(limiters.boardStatusPollLimiter, 400, i => board(`SB-${i % 2}`)), 400);
    assert.equal(await passed(limiters.boardStatusPollLimiter, 325, () => board('SB-9')), 300);
  });

  const cookie = (id) => ({ Cookie: `eams_board_device=${signBoardSelfCookie({ _id: `id-${id}`, deviceId: id })}` });

  it('75 boards that start together can all register and sign in', async () => {
    assert.equal(await passed(limiters.boardSelfRegisterLimiter, 75, i => cookie(`SB-${i}`)), 75);
    assert.equal(await passed(limiters.boardHandshakeLimiter, 75, i => cookie(`SB-${i}`), { answer: 401 }), 75);
    assert.equal(await passed(limiters.boardHandshakeLimiter, 30, () => cookie('SB-SAME'), { answer: 401 }), 25);
  });

  it('screens nobody knows share the count of their address', async () => {
    assert.equal(await passed(limiters.boardSelfRegisterLimiter, 40), 30);
    assert.equal(await passed(limiters.boardSelfRegisterLimiter, 5, () => ({ Cookie: 'eams_board_device=forged' })), 0);
  });

  it('a board cookie gives no extra guesses of a login code', async () => {
    const setUp = (req, res, next) => { req.body = { loginCode: '123456' }; next(); };
    assert.equal(await passed(limiters.boardHandshakeLimiter, 40, i => cookie(`SB-G${i}`), { setUp, answer: 401 }), 25);
  });

  it('every room streams its cast on its own count, and a person keeps the smaller one', async () => {
    const room = (name) => ({ setUp: (req, res, next) => { req.streamRoom = name(req); next(); } });
    const byHeader = room(req => req.headers['x-room']);
    assert.equal(await passed(limiters.fileStreamLimiter, 750, i => ({ 'x-room': `R-${i % 75}` }), byHeader), 750);
    assert.equal(await passed(limiters.fileStreamLimiter, 325, () => ({ 'x-room': 'R-LONE' }), byHeader), 300);
    assert.equal(await passed(limiters.fileStreamLimiter, 125, () => ({}), { setUp: (req, res, next) => { req.user = { trackId: 'TR-1' }; next(); } }), 100);
  });
});

describe('A stored file that cannot be read (R2)', () => {
  const serve = (makeStream) => {
    const { pipeSafe } = require('../../utils/pipeSafe');
    const app = express();
    app.get('/', (req, res) => { res.setHeader('Content-Length', 100); pipeSafe(makeStream(), res); });
    return request(app).get('/');
  };
  it('answers 500 when nothing was sent yet', async () => {
    const res = await serve(() => new Readable({ read() { this.destroy(new Error('chunk missing')); } }));
    assert.equal(res.status, 500);
    assert.ok(res.body.error);
  });
  it('closes the connection when it breaks half way, and the server goes on', async () => {
    let sent = false;
    await assert.rejects(serve(() => new Readable({
      read() { if (sent) this.destroy(new Error('chunk missing')); else { sent = true; this.push('half'); } },
    })));
  });
  it('the file route uses it', () => {
    const src = require('fs').readFileSync(path.join(ROOT, 'routes/files.routes.js'), 'utf8');
    assert.ok(!/\.stream\.pipe\(/.test(src));
  });
});

describe('Headers (R5, S14)', () => {
  it('a file asked for with its version is kept for a year, also when it is compressed', async () => {
    const app = getApp();
    const file = '/js/core/api.js';
    const versioned = await request(app).get(`${file}?v=abc`).set('Accept-Encoding', 'gzip');
    assert.equal(versioned.headers['content-encoding'], 'gzip');
    assert.match(versioned.headers['cache-control'], /max-age=31536000, immutable/);
    assert.match((await request(app).get(file).set('Accept-Encoding', 'gzip')).headers['cache-control'], /max-age=86400/);
  });

  it('production pages may not connect to localhost', () => {
    // The CSP is built when app.js loads, so it is checked in its own process
    const script = `
      require('./tests/_infra/bootstrap');
      const cfg = require('./config');
      cfg.NODE_ENV = 'production';
      const request = require('supertest');
      const app = require('./app');
      (async () => {
        for (const p of ['/', '/student']) console.log('CSP:' + (await request(app).get(p)).headers['content-security-policy']);
        process.exit(0);
      })();`;
    const out = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
    const lines = out.stdout.split('\n').filter(l => l.startsWith('CSP:'));
    assert.equal(lines.length, 2, out.stderr);
    for (const line of lines) {
      assert.match(line, /connect-src 'self'/);
      assert.doesNotMatch(line, /localhost|127\.0\.0\.1:\*/);
    }
  });
});
