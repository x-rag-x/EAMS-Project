'use strict';

// A college with a smart board in every classroom: 75 boards behind one address, on at the same moment.

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const WebSocket = require('ws');
const mongoose = require('mongoose');
const { freezeIST } = require('../_infra/clock');
const { startMongo, stopMongo } = require('../_infra/mongo');
const { startTestServer } = require('../_infra/app');
const { createRoom, createClass } = require('../_infra/factories');
const { TODAY, NOW, seedScheduleWeek } = require('../_fixtures/scheduleWeek');
const boardSocket = require('../../services/board.socket');
const bell = require('../../services/bellScheduler');
const resolver = require('../../utils/timetableResolver');
const { signBoardSelfCookie } = require('../../utils/boardCookie');
const M = require('../../models');

const BOARDS = 75;

describe('Ring 6 · 75 smart boards on one address', () => {
  let clock, srv, w, boards, classes;
  const open = [];
  const frames = new Map(); // deviceId -> frame types

  const post = async (board, path, body) => {
    const res = await fetch(srv.baseUrl + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `eams_board_device=${signBoardSelfCookie(board)}` },
      body: JSON.stringify(body)
    });
    return { status: res.status, body: await res.json() };
  };

  /** 'open', or the status the server refused with */
  const connect = (query, onFrame = () => {}) => new Promise((resolve) => {
    const ws = new WebSocket(`${srv.wsBaseUrl}/ws/board${query}`);
    open.push(ws);
    ws.on('open', () => resolve('open'));
    ws.on('message', d => onFrame(JSON.parse(d)));
    ws.on('unexpected-response', (_, res) => resolve(res.statusCode));
    ws.on('error', () => {});
  });

  const until = async (check, what) => {
    for (let i = 0; i < 100; i++) {
      if (check()) return;
      await new Promise(r => setTimeout(r, 50));
    }
    assert.fail(`timed out: ${what}`);
  };

  /** How many database calls `run` makes. */
  const queries = async (run) => {
    let n = 0;
    mongoose.set('debug', () => { n++; });
    try { await run(); } finally { mongoose.set('debug', false); }
    return n;
  };

  before(async () => {
    clock = freezeIST(NOW);
    await startMongo({ replicaSet: true });
    await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });
    srv = await startTestServer({ attachWebSockets: true });
    w = await seedScheduleWeek();
    boards = [];
    classes = [];
    for (let i = 0; i < BOARDS; i++) {
      const hall = `C-${100 + i}`;
      const room = await createRoom({ hallNo: hall, type: 'Theory', deptId: w.dept._id });
      const cls = await createClass(w.dept, { name: `II C ${i}`, section: `C${i}`, year: 'II' });
      const slot = { day: 'Tuesday', period: 3, span: 1, subject: 'DS', subjectName: 'Data Structures', teacher: 'Someone', room: hall, type: 'theory' };
      await M.SectionTimetable.create({ classId: cls._id, className: cls.name, deptId: w.dept._id, deptName: w.dept.name, slots: { Tue_3: slot } });
      classes.push(cls);
      boards.push(await M.SmartBoard.create({ boardName: `Board ${i}`, deviceId: `TR-BOD-${500 + i}`, roomId: room._id, status: 'Active' }));
    }
  });

  after(async () => {
    open.forEach(ws => ws.terminate());
    await until(() => boardSocket.activeBoardSockets.size === 0, 'the boards to leave');
    await srv.close();
    await stopMongo({ drop: true });
    clock.restore();
  });

  it('all of them start at once, and each gets its class', async () => {
    const seen = await Promise.all(boards.map(async (board) => {
      const reg = await post(board, '/api/timetable/boards/self-register', { telemetry: {} });
      const ticket = await post(board, '/api/timetable/boards/ws-ticket', { deviceId: board.deviceId });
      frames.set(board.deviceId, []);
      let context = null;
      const socket = await connect(`?ticket=${ticket.body.ticket}`, (f) => {
        frames.get(board.deviceId).push(f.type);
        if (f.type === 'init_ack') context = f.context;
      });
      await until(() => context, `the timetable of ${board.deviceId}`);
      return `${reg.status} ${ticket.status} ${socket} ${context.state}`;
    }));
    assert.deepEqual([...new Set(seen)], ['200 200 open in_class']);
    assert.equal(boardSocket.activeBoardSockets.size, BOARDS);
  });

  /** 'open', or the status the server refused with (raw upgrade that holds the socket open without echoing close) */
  const openRaw = (query) => new Promise((resolve, reject) => {
    const req = http.request(`${srv.baseUrl}/ws/board${query}`, {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64')
      }
    });
    req.on('upgrade', (_, socket) => {
      socket.on('error', () => {});
      socket.resume();
      resolve(socket);
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });

  it('whoever has no valid ticket still gets 10 connections, and takes none from the boards', async () => {
    // Hold 10 unauthenticated sockets open without replying to the WS close frame so the 10-per-IP cap is tested deterministically
    const held = [];
    try {
      for (let i = 0; i < 10; i++) {
        const res = await openRaw('?ticket=made-up');
        assert.ok(typeof res === 'object' && res !== null, `expected socket #${i + 1} to upgrade, got ${res}`);
        held.push(res);
      }
      const extra = await Promise.all(Array.from({ length: 4 }, () => connect('?ticket=made-up')));
      assert.deepEqual(extra, [429, 429, 429, 429], `got ${extra}`);
      const again = await post(boards[0], '/api/timetable/boards/ws-ticket', { deviceId: boards[0].deviceId });
      let isReady = false;
      assert.equal(await connect(`?ticket=${again.body.ticket}`, (f) => { if (f.type === 'init_ack') isReady = true; }), 'open');
      await until(() => isReady, 'the board that connected again');
    } finally {
      held.forEach(s => s.destroy());
    }
  });

  it('one board costs few queries, however many classes there are', async () => {
    const n = await queries(() => resolver.resolveRoomCurrentContext(boards[1].roomId));
    assert.ok(n < 40, `${n} queries for ${BOARDS} classes`);
  });

  it('every class keeps its own bell times', async () => {
    const own = await M.TimingSet.create({ name: 'Own', isDefault: false, applicableYears: [], slots: [] });
    const third = await M.TimingSet.create({ name: 'Third year', isDefault: false, applicableYears: ['III'], slots: [] });
    const senior = await createClass(w.dept, { name: 'III C', section: 'S', year: 'III' });
    const template = (cls, status, updatedAt) => M.SemesterTemplate.collection.insertOne({ classId: cls._id, status, timingSetId: own._id, updatedAt });
    await template(classes[0], 'published', new Date());
    await template(classes[1], 'draft', new Date());
    const list = [classes[0], classes[1], classes[2], senior].map(c => c.toObject());
    const all = await resolver.getTimingSetsForClasses(list, await M.TimingSet.find({}).lean());
    for (const cls of list) {
      const one = await resolver.getTimingSetForClass(cls);
      assert.equal(String(all.get(String(cls._id))?._id), String(one?._id), cls.name);
    }
    assert.equal(String(all.get(String(classes[0]._id))._id), String(own._id));
    assert.equal(String(all.get(String(senior._id))._id), String(third._id));
    await Promise.all([M.TimingSet.deleteMany({ _id: { $in: [own._id, third._id] } }), M.SemesterTemplate.deleteMany({ timingSetId: own._id })]);
  });

  it('the bell reaches every board once, also when two checks overlap', async () => {
    await bell.tick(); // the first check only remembers the period
    clock.setTime(`${TODAY}T15:30:00+05:30`);
    // The clock jumped, not the boards: without this the cleaner sees four hours of silence and closes them
    for (const s of boardSocket.activeBoardSockets.values()) s.lastHeartbeat = Date.now();
    frames.forEach(list => list.splice(0));
    await Promise.all([bell.tick(), bell.tick()]);
    const rest = boards.slice(1); // the first one connected again in another test
    await until(() => rest.every(b => frames.get(b.deviceId).includes('context_update')), 'the new period on every board');
    assert.deepEqual([...new Set(rest.map(b => frames.get(b.deviceId).filter(t => t === 'context_update').length))], [1]);
  });
});
