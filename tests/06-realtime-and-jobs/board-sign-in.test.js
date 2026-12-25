'use strict';

// A board that signs in with the 6-digit code must come online, and stay able to after its page is loaded again.

require('../_infra/bootstrap');
const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const mongoose = require('mongoose');
const cfg = require('../../config');
const { freezeIST } = require('../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const { startTestServer } = require('../_infra/app');
const { createRoom } = require('../_infra/factories');
const { NOW, seedScheduleWeek } = require('../_fixtures/scheduleWeek');
const boardSocket = require('../../services/board.socket');
const M = require('../../models');

const API = '/api/timetable/boards';

describe('Ring 6 · A board signs in with the 6-digit code', () => {
  let clock, srv, board, sockets;

  const signIn = async () => {
    const { code } = boardSocket.issueTempBoardCode(board._id, 600000);
    const res = await request(srv.app).post(`${API}/auth/handshake`).send({ deviceId: board.deviceId, loginCode: code });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.headers['set-cookie'].map(c => c.split(';')[0]).join('; ');
  };
  const ticket = (cookie) => request(srv.app).post(`${API}/ws-ticket`).set('Cookie', cookie).send({ deviceId: board.deviceId });
  const firstFrame = (t) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`${srv.wsBaseUrl}/ws/board?ticket=${t}`);
    sockets.push(ws);
    ws.on('message', d => resolve(JSON.parse(d)));
    ws.on('error', reject);
  });

  before(async () => {
    clock = freezeIST(NOW);
    await startMongo({ replicaSet: true });
    await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });
    srv = await startTestServer({ attachWebSockets: true });
  });
  after(async () => {
    if (clock) clock.restore();
    if (srv) await srv.close();
    await stopMongo({ drop: true });
  });
  beforeEach(async () => {
    sockets = [];
    clock.setTime(NOW);
    await clearDatabase();
    const w = await seedScheduleWeek();
    const room = await createRoom({ hallNo: 'LH-204', type: 'Theory', deptId: w.dept._id });
    board = await M.SmartBoard.create({ boardName: 'LH-204 Display', deviceId: 'TR-BOD-901', roomId: room._id, status: 'Active' });
  });
  afterEach(() => sockets.forEach(ws => ws.terminate()));

  it('gets its live connection with the cookie of the sign-in', async () => {
    const res = await ticket(await signIn());
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const hello = await firstFrame(res.body.ticket);
    assert.equal(hello.type, 'init_ack');
    assert.equal(hello.context.room.hallNo, 'LH-204');
  });

  it('is known again when its page is loaded, and does not become a new board', async () => {
    const cookie = await signIn();
    const res = await request(srv.app).post(`${API}/self-register`).set('Cookie', cookie).send({ telemetry: {} });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.board.deviceId, 'TR-BOD-901');
    assert.equal(await M.SmartBoard.countDocuments(), 1);
  });

  it('a cookie written without the id of the board still works, by its device id', async () => {
    const old = jwt.sign({ aud: 'board-self', boardId: 'undefined', deviceId: 'TR-BOD-901' }, cfg.BOARD_JWT_SECRET, { algorithm: 'HS256', expiresIn: '30d' });
    const cookie = `eams_board_device=${old}`;
    assert.equal((await ticket(cookie)).status, 200);
    assert.equal((await request(srv.app).post(`${API}/self-register`).set('Cookie', cookie).send({ telemetry: {} })).body.board.deviceId, 'TR-BOD-901');
    assert.equal((await request(srv.app).get(`${API}/self-status`).set('Cookie', cookie)).status, 200);
    assert.equal((await request(srv.app).post(`${API}/logout`).set('Cookie', cookie).send({ deviceId: 'TR-BOD-901' })).status, 200);
  });

  it('is told whether a page of the same board is connected already', async () => {
    const cookie = await signIn();
    const connected = async () => (await request(srv.app).get(`${API}/self-status`).set('Cookie', cookie)).body.connected;
    assert.equal(await connected(), false);
    await firstFrame((await ticket(cookie)).body.ticket);
    assert.equal(await connected(), true);
  });

  it('a cookie for a board that is gone is refused, not answered with a server error', async () => {
    const cookie = await signIn();
    await M.SmartBoard.deleteMany({});
    assert.equal((await ticket(cookie)).status, 401);
  });

  describe('while the database answers slowly', () => {
    const connect = () => {
      const ws = new WebSocket(`${srv.wsBaseUrl}/ws/board?ticket=${boardSocket.issueWsTicket(board.deviceId, board._id).ticket}`);
      sockets.push(ws);
      const frames = [];
      let check = () => {};
      ws.on('message', d => { frames.push(JSON.parse(d).type); check(); });
      ws.got = (type) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no ${type}, only: ${frames}`)), 3000);
        check = () => { if (frames.includes(type)) { clearTimeout(timer); resolve(); } };
        check();
      });
      return ws;
    };
    /** The next question of this kind waits until the test lets it go. */
    const hold = (model, method) => {
      const real = model[method];
      let letGo;
      const wait = new Promise(resolve => { letGo = resolve; });
      const asked = new Promise(resolve => {
        model[method] = function (...args) {
          delete model[method];
          const query = real.apply(model, args);
          const { exec } = query;
          query.exec = async (...a) => { await wait; return exec.apply(query, a); };
          resolve();
          return query;
        };
      });
      return { asked, letGo };
    };

    it('is heard before its timetable is there, so it is not taken for dead', async () => {
      const slow = hold(M.Class, 'findOne'); // the timetable of the room
      const ws = connect();
      await slow.asked;
      ws.send(JSON.stringify({ type: 'heartbeat' }));
      try { await ws.got('heartbeat_ack'); } finally { slow.letGo(); }
      await ws.got('init_ack');
    });

    it('is sent away to try again when the database fails', async () => {
      const real = M.Class.findOne;
      M.Class.findOne = function (...args) {
        delete M.Class.findOne;
        const query = real.apply(M.Class, args);
        query.exec = async () => { throw new Error('the connection was lost'); };
        return query;
      };
      const ws = connect();
      const code = await Promise.race([new Promise(resolve => ws.on('close', resolve)), new Promise(resolve => setTimeout(resolve, 3000, 'still open'))]);
      assert.equal(code, 1011);
    });

    it('is cut off when nothing comes from it any more', async () => {
      const ws = connect();
      await ws.got('init_ack');
      const closed = new Promise(resolve => ws.on('close', resolve));
      clock.setTime(new Date(Date.now() + 46 * 1000));
      await boardSocket.sweepBoards();
      assert.equal(await closed, 4008);
    });

    // A browser lets the timers of a page in the background run once a minute, so its heartbeat comes too late
    it('is asked when it has gone quiet, and stays connected when it answers', async () => {
      const ws = connect();
      await ws.got('init_ack');
      clock.setTime(new Date(Date.now() + 30 * 1000));
      await boardSocket.sweepBoards();
      await ws.got('heartbeat_request');
      ws.send(JSON.stringify({ type: 'heartbeat' }));
      await ws.got('heartbeat_ack');
      clock.setTime(new Date(Date.now() + 30 * 1000));
      await boardSocket.sweepBoards();
      assert.equal(boardSocket.activeBoardSockets.get('TR-BOD-901')?.ws.readyState, WebSocket.OPEN);
    });

    it('a page that is loaded again is not replaced by its own earlier connection', async () => {
      const slow = hold(M.Room, 'findById'); // comes before the timetable
      const earlier = connect();
      await slow.asked;
      earlier.terminate();
      await connect().got('init_ack');
      slow.letGo();
      for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 25));
        assert.equal(boardSocket.activeBoardSockets.get('TR-BOD-901')?.ws.readyState, WebSocket.OPEN);
      }
    });
  });

  it('stays connected on the list of the admin when its page is loaded again', async () => {
    const page = () => new Promise(resolve => {
      const ws = new WebSocket(`${srv.wsBaseUrl}/ws/board?ticket=${boardSocket.issueWsTicket(board.deviceId, board._id).ticket}`);
      sockets.push(ws);
      ws.on('message', d => { if (JSON.parse(d).type === 'init_ack') resolve(ws); });
    });
    const earlier = await page();
    const closed = new Promise(resolve => earlier.on('close', resolve));
    await page();
    await closed;
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 25));
      assert.equal((await M.SmartBoard.findById(board._id).lean()).connectionStatus, 'Connected');
    }
  });
});
