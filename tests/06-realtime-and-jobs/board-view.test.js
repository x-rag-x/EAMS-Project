'use strict';

// Live view on the teacher page: the teacher of the running class sees what the board of the room gets, and nobody else.

require('../_infra/bootstrap');
const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const request = require('supertest');
const mongoose = require('mongoose');
const { freezeIST } = require('../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const { startTestServer } = require('../_infra/app');
const { createRoom } = require('../_infra/factories');
const { TODAY, NOW, seedScheduleWeek } = require('../_fixtures/scheduleWeek');
const boardCast = require('../../services/boardCast.service');
const boardSocket = require('../../services/board.socket');
const { resolveRoomCurrentContext } = require('../../utils/timetableResolver');
const M = require('../../models');

const API = '/api/board-materials';

describe('Ring 6 · Live view of a board on the teacher page', () => {
  let clock, srv, w, room, open;

  const ref = (cls, period) => `tt:${TODAY}:${cls._id}:${period}`;
  const ask = (who, sessionId = ref(w.clsA, 3)) => request(srv.app).post(`${API}/board-view`).set(who.authHeader).send({ sessionId });
  const at = async (hhmm) => {
    clock.setTime(`${TODAY}T${hhmm}:00+05:30`);
    await M.LoginSession.updateMany({}, { $set: { lastActivity: new Date(), expiresAt: new Date(Date.now() + 3600000) } });
  };

  /** A connected view, with next() to wait for the next frame of a type. */
  function connect(ticket) {
    const ws = new WebSocket(`${srv.wsBaseUrl}/ws/board-view?ticket=${ticket}`);
    open.push(ws);
    const frames = [];
    const waiting = [];
    ws.on('message', (d) => {
      frames.push(JSON.parse(d));
      waiting.splice(0).forEach(check => check());
    });
    const next = (type) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ${type} frame, got: ${frames.map(f => f.type)}`)), 5000);
      const check = () => {
        const i = frames.findIndex(f => f.type === type);
        if (i < 0) return waiting.push(check);
        clearTimeout(timer);
        return resolve(frames.splice(i, 1)[0]);
      };
      check();
    });
    const closed = new Promise(resolve => ws.on('close', code => resolve(code)));
    const refused = new Promise(resolve => { ws.on('unexpected-response', (_, res) => resolve(res.statusCode)); ws.on('error', () => {}); });
    return { ws, next, closed, refused };
  }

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
    open = [];
    clock.setTime(NOW);
    await clearDatabase();
    w = await seedScheduleWeek();
    room = await createRoom({ hallNo: 'LH-204', type: 'Theory', deptId: w.dept._id });
  });
  afterEach(() => {
    open.forEach(ws => ws.terminate());
    boardCast.clearRoomCastState('LH-204');
  });

  it('gives a ticket only to the teacher of the running class', async () => {
    assert.equal((await request(srv.app).post(`${API}/board-view`).send({ sessionId: ref(w.clsA, 3) })).status, 401);
    assert.equal((await ask(w.other)).status, 403);
    assert.equal((await ask(w.hod)).status, 403, 'no role gets past it: the board can show the attendance code');
    assert.equal((await ask(w.students[0])).status, 403);
    assert.equal((await ask(w.anu)).status, 200);
    await at('10:44');
    assert.equal((await ask(w.anu)).status, 409);
    await at('12:15');
    assert.equal((await ask(w.anu)).status, 409);
  });

  it('needs a ticket, which works once and for 30 seconds', async () => {
    assert.equal(await connect('nope').refused, 401);
    const { ticket } = (await ask(w.anu)).body.data;
    await connect(ticket).next('init_ack');
    assert.equal(await connect(ticket).refused, 401);
    const late = (await ask(w.anu)).body.data.ticket;
    clock.advance(31000);
    assert.equal(await connect(late).refused, 401);
  });

  it('gets the room, the running cast and every later frame of that room only', async () => {
    const mat = await M.SessionMaterial.create({
      trackId: 'MAT-VIEW', ownerTeacherTrackId: w.anu.trackId, ownerTeacherName: 'T', title: 'Trees', kind: 'link', externalUrl: 'https://example.com/trees',
    });
    const body = { sessionId: ref(w.clsA, 3), materialId: String(mat._id) };
    assert.equal((await request(srv.app).post(`${API}/cast/start`).set(w.anu.authHeader).send(body)).status, 200);

    const view = connect((await ask(w.anu)).body.data.ticket);
    const first = await view.next('init_ack');
    assert.equal(first.activeCast.title, 'Trees');
    assert.equal(first.boardOnline, false);
    assert.equal(first.context.room.hallNo, 'LH-204');
    assert.equal(first.context.room.coordinates, undefined);

    boardSocket.broadcastBoardMaterial('LH-205', 'material_stop', { roomKey: 'LH-205' });
    const control = await request(srv.app).post(`${API}/cast/control`).set(w.anu.authHeader).send({ sessionId: body.sessionId, action: 'blank' });
    assert.equal(control.status, 200);
    assert.equal((await view.next('material_control')).payload.state.isBlanked, true);
    await boardSocket.pushContextToRoomBoards(String(room._id));
    assert.equal((await view.next('context_update')).context.room.hallNo, 'LH-204');
    assert.equal((await request(srv.app).post(`${API}/cast/stop`).set(w.anu.authHeader).send({ sessionId: body.sessionId })).status, 200);
    assert.equal((await view.next('material_stop')).payload.roomKey, 'LH-204', 'the frame of LH-205 never came');
  });

  it('changes class on the minute, and shows no class before the first period', async () => {
    const state = async (hhmm) => {
      const c = await resolveRoomCurrentContext(String(room._id), new Date(`${TODAY}T${hhmm}:00+05:30`));
      return [c.state, c.period && c.period.periodNumber, c.nextRoomUse && c.nextRoomUse.period];
    };
    assert.deepEqual(await state('08:50'), ['pre_class', 1, 1]);
    assert.deepEqual(await state('10:45'), ['in_class', 3, 4]);
    assert.deepEqual(await state('11:30'), ['in_class', 4, null], 'not the class that just ended');
    assert.equal((await state('12:15'))[0] === 'in_class', false);
    assert.deepEqual(await state('14:30'), ['day_ended', null, null]);
  });

  it('counts every press when a teacher taps Next quickly', async () => {
    const mat = await M.SessionMaterial.create({
      trackId: 'MAT-FAST', ownerTeacherTrackId: w.anu.trackId, ownerTeacherName: 'T', title: 'Slides', kind: 'pdf', mimeType: 'application/pdf', gridFsId: new mongoose.Types.ObjectId(),
    });
    const body = { sessionId: ref(w.clsA, 3), materialId: String(mat._id) };
    const start = await request(srv.app).post(`${API}/cast/start`).set(w.anu.authHeader).send(body);
    assert.equal(start.status, 200, JSON.stringify(start.body));
    const next = () => request(srv.app).post(`${API}/cast/control`).set(w.anu.authHeader).send({ sessionId: body.sessionId, action: 'next' });
    await Promise.all([next(), next(), next()]);
    assert.equal(boardCast.getRoomCastState('LH-204').page, 4);

    const pan = async (value) => (await request(srv.app).post(`${API}/cast/control`).set(w.anu.authHeader).send({ sessionId: body.sessionId, action: 'pan', value })).body.state.panY;
    assert.equal(await pan(-1), 0, 'already at the top');
    assert.equal(await pan(1), 0.25);
    await next();
    assert.equal(boardCast.getRoomCastState('LH-204').panY, 0, 'a new page starts at its top');
  });

  it('answers nothing while the database is away, so a board keeps its timetable', async () => {
    Object.defineProperty(mongoose.connection, 'readyState', { value: 0, configurable: true });
    try {
      assert.equal(await boardSocket.resolveRoomTimetableContext(String(room._id)), null);
    } finally {
      delete mongoose.connection.readyState;
    }
    assert.equal((await boardSocket.resolveRoomTimetableContext(String(room._id))).state, 'in_class');
  });

  it('keeps three views per teacher and closes the oldest', async () => {
    const views = [];
    for (let i = 0; i < 4; i++) {
      const v = connect((await ask(w.anu)).body.data.ticket);
      await v.next('init_ack');
      views.push(v);
    }
    assert.equal(await views[0].closed, 4000);
    assert.equal(views[3].ws.readyState, WebSocket.OPEN);
  });
});
