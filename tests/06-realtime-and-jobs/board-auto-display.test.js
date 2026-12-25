'use strict';

// Class files on the board of the room: a file with auto display opens by itself when the class starts, it goes when the
// teacher takes attendance, and the board gets the list of today's files, so it can store them before the class.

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
const bell = require('../../services/bellScheduler');
const { invalidateEffectiveCache } = require('../../services/timetableEffective');
const { invalidateProductionCache } = require('../../utils/teacherSchedule');
const M = require('../../models');

const API = '/api/board-materials';
const pdf = (name) => Buffer.from(`%PDF-1.4\n${name}${'x'.repeat(300)}\n%%EOF\n`);

describe('Ring 6 · Class files on the board of the room', () => {
  let clock, srv, w, room, board, open;

  const ref = (cls, period, date = TODAY) => `tt:${date}:${cls._id}:${period}`;
  const send = (who, method, path, body) => request(srv.app)[method](path.startsWith('/api') ? path : API + path).set(who.authHeader).send(body);
  const ok = (res, status = 200) => { assert.equal(res.status, status, JSON.stringify(res.body)); return res.body; };
  const at = async (hhmm) => {
    clock.setTime(`${TODAY}T${hhmm}:00+05:30`);
    await M.LoginSession.updateMany({}, { $set: { lastActivity: new Date(), expiresAt: new Date(Date.now() + 3600000) } });
    for (const s of boardSocket.activeBoardSockets.values()) s.lastHeartbeat = Date.now(); // the clock jumped, not the board
  };

  /** Upload a file for a class. Gives the id of the material. */
  const upload = async (who, name, { to = ref(w.clsA, 3), auto = true, ext = 'pdf', content = pdf(name) } = {}) => {
    const req = request(srv.app).post(`${API}/upload`).set(who.authHeader).field('title', name).field('sessionIds', JSON.stringify([to]));
    if (auto) req.field('autoDisplay', 'true');
    return ok(await req.attach('file', content, { filename: `${name}.${ext}` }), 201).material.id;
  };
  const filesOfClass = async (who, cls = w.clsA, period = 3) => {
    const { slots } = ok(await send(who, 'get', `/slots?from=${TODAY}&days=1`));
    return slots.find(s => s.classId === String(cls._id) && s.periodNumbers.includes(period));
  };
  const linkOf = async (who, name) => (await filesOfClass(who)).materials.find(m => m.material.title === name);
  const onBoard = () => boardCast.getRoomCastState('LH-204')?.title || null;
  /** What is on the board after the bell checked the rooms. */
  const afterBell = async () => { await bell.tick(); return onBoard(); };

  /** A smart board that is switched on. next() waits for its next frame of a type. */
  const switchOn = (b = board) => connect(`/ws/board?ticket=${boardSocket.issueWsTicket(b.deviceId, b._id).ticket}`);
  const connect = (path) => {
    const ws = new WebSocket(srv.wsBaseUrl + path);
    open.push(ws);
    const frames = [];
    const waiting = [];
    ws.on('message', (d) => { frames.push(JSON.parse(d)); waiting.splice(0).forEach(check => check()); });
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
    return { ws, next, has: (type) => frames.some(f => f.type === type), clear: () => frames.splice(0) };
  };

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
    w = await seedScheduleWeek(); // Anu has class A in LH-204 in periods 3 and 4 (10:45 to 12:15), now it is 11:00
    room = await createRoom({ hallNo: 'LH-204', type: 'Theory', deptId: w.dept._id });
    board = await M.SmartBoard.create({ boardName: 'LH-204 Display', deviceId: 'TR-BOD-901', roomId: room._id, status: 'Active' });
  });
  afterEach(async () => {
    open.forEach(ws => ws.terminate());
    for (let i = 0; i < 100 && boardSocket.activeBoardSockets.size; i++) await new Promise(r => setTimeout(r, 20));
    ['LH-204', 'LH-205'].forEach(boardCast.clearRoomCastState);
  });

  describe('Auto display', () => {
    it('opens the file when the class starts, for both periods of the class', async () => {
      await at('10:40');
      await upload(w.anu, 'Trees');
      const b = switchOn();
      assert.equal((await b.next('init_ack')).activeCast, null, 'the class has not started');
      await at('10:44');
      assert.equal(await afterBell(), null);
      await at('10:45');
      assert.equal(await afterBell(), 'Trees');
      const { payload } = await b.next('material_cast');
      assert.deepEqual([payload.title, payload.page, payload.periodNumbers, payload.endTime], ['Trees', 1, [3, 4], '12:15']);
      const file = await request(srv.app).get(payload.streamUrl).buffer(true);
      assert.equal(file.status, 200);
      assert.ok(Buffer.from(file.body).equals(pdf('Trees')), 'the board can load the file without a sign-in');
      assert.equal((await filesOfClass(w.anu)).activeCast.title, 'Trees', 'the teacher sees it and can control it');
    });

    it('is on the first frame of a board that is switched on during the class', async () => {
      await upload(w.anu, 'Trees');
      assert.equal((await switchOn().next('init_ack')).activeCast.title, 'Trees');
    });

    it('opens as soon as the board asks, without waiting for the bell check', async () => {
      await at('10:40');
      await upload(w.anu, 'Trees');
      const b = switchOn();
      await b.next('init_ack');
      await at('10:45');
      b.ws.send(JSON.stringify({ type: 'request_context' }));
      assert.equal((await b.next('context_update')).activeCast.title, 'Trees');
    });

    it('opens at once when it is chosen while the class runs', async () => {
      const b = switchOn();
      await b.next('init_ack');
      await upload(w.anu, 'Trees', { auto: false });
      assert.equal(await afterBell(), null, 'a file without auto display waits for Cast');
      const link = await linkOf(w.anu, 'Trees');
      assert.equal(link.autoDisplay, false);
      ok(await send(w.anu, 'patch', `/links/${link.linkId}`, { autoDisplay: true }));
      assert.equal((await b.next('material_cast')).payload.title, 'Trees');
    });

    it('is one file per class: choosing another one takes it off the first', async () => {
      await at('10:40');
      await upload(w.anu, 'Trees');
      await upload(w.anu, 'Graphs', { to: ref(w.clsA, 4) }); // the same class: its second period
      const chosen = (await filesOfClass(w.anu)).materials.filter(m => m.autoDisplay).map(m => m.material.title);
      assert.deepEqual(chosen, ['Graphs']);
    });

    it('is carried to other classes, and to a link', async () => {
      const id = await upload(w.anu, 'Trees', { auto: false });
      ok(await send(w.anu, 'post', '/attach', { materialId: id, sessionIds: [ref(w.clsB, 6)], autoDisplay: true }));
      assert.equal((await filesOfClass(w.anu, w.clsB, 6)).materials[0].autoDisplay, true);
      ok(await send(w.anu, 'post', '/link', { title: 'Film', url: 'https://youtu.be/dQw4w9WgXcQ', sessionIds: [ref(w.clsA, 3)], autoDisplay: true }), 201);
      assert.equal((await linkOf(w.anu, 'Film')).autoDisplay, true);
    });

    it('does not come back after the teacher stops it or shows something else', async () => {
      const cast = { sessionId: ref(w.clsA, 3) };
      const second = await upload(w.anu, 'Graphs', { auto: false });
      await upload(w.anu, 'Trees');
      const b = switchOn();
      await b.next('init_ack');
      ok(await send(w.anu, 'post', '/cast/stop', cast));
      assert.equal(await afterBell(), null);

      const link = await linkOf(w.anu, 'Trees');
      ok(await send(w.anu, 'patch', `/links/${link.linkId}`, { autoDisplay: true }));
      assert.equal(onBoard(), 'Trees', 'choosing it again opens it again');
      ok(await send(w.anu, 'post', '/cast/start', { ...cast, materialId: second }));
      ok(await send(w.anu, 'post', '/cast/stop', cast));
      assert.equal(await afterBell(), null);
    });

    for (const [name, path, body] of [
      ['stops it', `${API}/cast/stop`, () => ({ sessionId: ref(w.clsA, 3) })],
      ['starts Quick Pass', '/api/quick-pass/start', () => ({ classId: String(w.clsA._id), subjectId: String(w.ds._id), date: TODAY, periodNumber: 3, periodNumbers: [3, 4] })],
    ]) {
      it(`does not come back when the bell rings just as the teacher ${name}`, async () => {
        await upload(w.anu, 'Trees');
        const b = switchOn();
        await b.next('init_ack');
        const rung = new Promise(resolve => b.ws.on('message', d => { if (JSON.parse(d).type === 'material_stop') resolve(bell.tick()); }));
        const res = await send(w.anu, 'post', path, body());
        assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
        await rung;
        assert.equal(onBoard(), null);
      });
    }

    it('leaves a file alone that the teacher is showing', async () => {
      const b = switchOn();
      await b.next('init_ack');
      const first = await upload(w.anu, 'Graphs', { auto: false });
      ok(await send(w.anu, 'post', '/cast/start', { sessionId: ref(w.clsA, 3), materialId: first }));
      await upload(w.anu, 'Trees');
      assert.equal(await afterBell(), 'Graphs');
    });

    it('comes back by itself when the server was restarted during the class', async () => {
      await upload(w.anu, 'Trees');
      await switchOn().next('init_ack');
      boardCast.clearRoomCastState('LH-204'); // running casts are only in the memory of the server
      assert.equal(await afterBell(), 'Trees');
    });

    it('does not open for a cancelled class', async () => {
      await at('10:40');
      await upload(w.anu, 'Trees');
      await switchOn().next('init_ack');
      await M.Override.create([3, 4].map(period => ({
        date: new Date(`${TODAY}T00:00:00.000Z`), classId: w.clsA._id, period, type: 'cancelled', status: 'confirmed', reason: 'Seminar',
        originalSlot: { teacher: w.anu.user.fullName, teacherTrackId: w.anu.trackId, subject: w.ds.name }
      })));
      await at('10:46');
      assert.equal(await afterBell(), null);
    });

    it('opens the file of the substitute, not that of the teacher who is away', async () => {
      await at('10:40');
      await upload(w.anu, 'Trees');
      await switchOn().next('init_ack');
      const slot = { subject: w.ds.name, room: 'LH-204' };
      await M.Override.create([3, 4].map(period => ({
        date: new Date(`${TODAY}T00:00:00.000Z`), classId: w.clsA._id, period, type: 'substitute', status: 'confirmed',
        originalSlot: { ...slot, teacher: w.anu.user.fullName, teacherTrackId: w.anu.trackId },
        newSlot: { ...slot, teacher: w.bala.user.fullName, teacherTrackId: w.bala.trackId }
      })));
      await M.ClassSession.updateMany({ classId: String(w.clsA._id), date: TODAY, periodNumber: { $in: [3, 4] } },
        { $set: { actualTeacher: { trackId: w.bala.trackId, name: w.bala.user.fullName }, source: 'substitution' } });
      await at('10:46');
      assert.equal(await afterBell(), null);
      await upload(w.bala, 'Revision');
      assert.equal(await afterBell(), 'Revision');
    });

    it('opens for two classes taught together, whichever of them the file belongs to', async () => {
      const cell = (await M.SectionTimetable.findOne({ classId: w.clsA._id }).lean()).slots.Tue_3;
      const same = { teacherTrackId: w.anu.trackId, teacher: w.anu.user.fullName, room: 'LH-204' };
      for (const p of [3, 4]) {
        await M.SectionTimetable.updateOne({ classId: w.clsB._id }, { $set: { [`slots.Tue_${p}`]: { ...cell, ...same, period: p } } });
      }
      invalidateEffectiveCache();
      invalidateProductionCache();
      const shown = await boardSocket.resolveRoomTimetableContext(String(room._id));
      const other = String(shown.slot.classId) === String(w.clsA._id) ? w.clsB : w.clsA;
      await upload(w.anu, 'Trees', { to: ref(other, 3) });
      assert.equal((await switchOn().next('init_ack')).activeCast?.title, 'Trees');
    });

    it('refuses what a board cannot show, and people who do not take the class', async () => {
      await upload(w.anu, 'Slides', { ext: 'pptx', content: Buffer.from('PK\x03\x04 slides of the class'), auto: true });
      const slides = await linkOf(w.anu, 'Slides');
      assert.equal(slides.autoDisplay, false, 'the file is kept, but a board cannot show PowerPoint');
      const res = await send(w.anu, 'patch', `/links/${slides.linkId}`, { autoDisplay: true });
      assert.equal(res.status, 400);
      assert.match(res.body.error, /PDF/);
      assert.equal((await send(w.other, 'patch', `/links/${slides.linkId}`, { autoDisplay: true })).status, 403);
    });

    const WORD = 'Boards cannot show Word files. Save it as PDF and upload that.';
    for (const [ext, reason] of [['doc', WORD], ['docx', WORD], ['zip', 'Unsupported file type. Allowed: PDF, PPT, PPTX, MKV, MP4, WEBM, JPG, PNG, WEBP']]) {
      it(`tells the teacher why a .${ext} file is refused`, async () => {
        const res = await request(srv.app).post(`${API}/upload`).set(w.anu.authHeader).attach('file', Buffer.from('PK\x03\x04 notes'), `Notes.${ext}`);
        assert.equal(res.status, 400);
        assert.equal(res.body.error, reason);
        assert.equal(await M.SessionMaterial.countDocuments({}), 0);
      });
    }
  });

  describe('Take attendance', () => {
    const lesson = () => ({ classId: String(w.clsA._id), subjectId: String(w.ds._id), date: TODAY, periodNumber: 3, periodNumbers: [3, 4] });

    for (const [name, path, extra] of [
      ['Quick Pass', '/api/quick-pass/start', {}],
      ['Scan Live', '/api/live-session/start', { attendanceMode: 'qr' }],
      ['Rep Share', '/api/rep-share/request', {}],
    ]) {
      it(`${name} brings the board back to its main page, and the file stays away`, async () => {
        await M.Student.updateOne({ trackId: w.students[0].trackId }, { $set: { isRep: true } });
        await upload(w.anu, 'Trees');
        const b = switchOn();
        assert.equal((await b.next('init_ack')).activeCast.title, 'Trees');
        const res = await send(w.anu, 'post', path, { ...lesson(), ...extra });
        assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
        await b.next('material_stop');
        assert.equal(await afterBell(), null);
      });
    }

    it('does not touch the board of another class', async () => {
      const id = await upload(w.anu, 'Trees', { auto: false });
      ok(await send(w.anu, 'post', '/cast/start', { sessionId: ref(w.clsA, 3), materialId: id }));
      const yesterday = { ...lesson(), date: '2026-12-21', periodNumber: 1, periodNumbers: [1] };
      const res = await send(w.anu, 'post', '/api/quick-pass/start', yesterday);
      assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
      assert.equal(onBoard(), 'Trees');
    });

    it('keeps a file closed that was still waiting for the board', async () => {
      await upload(w.anu, 'Trees'); // the board is off
      ok(await send(w.anu, 'post', '/cast/stop', { sessionId: ref(w.clsA, 3) }));
      assert.equal((await switchOn().next('init_ack')).activeCast, null);
    });
  });

  describe('Today\'s files of a board', () => {
    const titles = (files) => files.items.map(i => i.cast.title);

    it('come with the first frame: those of its room, each readable until its class is over', async () => {
      await at('08:00');
      await upload(w.anu, 'Trees');
      await upload(w.anu, 'Sums', { to: ref(w.clsA, 1), auto: false });
      await upload(w.anu, 'Other room', { to: ref(w.clsB, 6) });
      await upload(w.anu, 'Another day', { to: ref(w.clsA, 1, '2026-12-28') });
      const { files } = await switchOn().next('init_ack');
      assert.equal(files.date, TODAY);
      assert.deepEqual(files.items.map(i => [i.cast.title, i.cast.kind, i.start, i.cast.endTime, i.autoDisplay]), [
        ['Sums', 'pdf', '09:00', '09:45', false],
        ['Trees', 'pdf', '10:45', '12:15', true],
      ]);
      const { cast } = files.items[1];
      assert.equal(cast.sizeBytes, pdf('Trees').length);
      const read = async () => (await request(srv.app).get(cast.streamUrl)).status;
      assert.equal(await read(), 200, 'before the class, so the board can store it');
      await at('12:14');
      assert.equal(await read(), 200);
      await at('13:00');
      assert.equal(await read(), 401, 'the class is over');
    });

    it('are the same file as the one on the board, so it can open its own copy', async () => {
      await upload(w.anu, 'Trees');
      const { files, activeCast } = await switchOn().next('init_ack');
      assert.ok(activeCast.fileId);
      assert.equal(files.items[0].cast.fileId, activeCast.fileId);
    });

    it('go only to the boards of the room, not to other boards or to people who watch the board', async () => {
      const other = await M.SmartBoard.create({ boardName: 'Other', deviceId: 'TR-BOD-902', roomId: null, status: 'Active' });
      await upload(w.anu, 'Trees');
      const b = switchOn();
      await b.next('init_ack');
      assert.equal((await switchOn(other).next('init_ack')).files, null, 'a board without a room');
      const { ticket } = ok(await send(w.anu, 'post', '/board-view', { sessionId: ref(w.clsA, 3) })).data;
      const viewer = connect(`/ws/board-view?ticket=${ticket}`);
      const first = await viewer.next('init_ack');
      assert.equal(first.activeCast.title, 'Trees', 'they see what is on the board');
      assert.equal('files' in first, false);
      await boardSocket.pushContextToRoomBoards(String(room._id));
      assert.deepEqual(titles((await b.next('context_update')).files), ['Trees']);
      assert.equal('files' in await viewer.next('context_update'), false);
      await upload(w.anu, 'Graphs', { auto: false });
      assert.deepEqual(titles((await b.next('room_files')).files), ['Trees', 'Graphs']);
      assert.equal(viewer.has('room_files'), false);
    });

    it('are sent again when they change today, not for another day', async () => {
      const b = switchOn();
      assert.deepEqual((await b.next('init_ack')).files.items, []);
      const id = await upload(w.anu, 'Trees', { auto: false });
      assert.deepEqual(titles((await b.next('room_files')).files), ['Trees']);
      ok(await send(w.anu, 'delete', `/links/${(await linkOf(w.anu, 'Trees')).linkId}`));
      assert.deepEqual(titles((await b.next('room_files')).files), []);
      ok(await send(w.anu, 'post', '/attach', { materialId: id, sessionIds: [ref(w.clsA, 1, '2026-12-28')] }));
      ok(await send(w.anu, 'post', '/attach', { materialId: id, sessionIds: [ref(w.clsA, 3)] }));
      assert.deepEqual(titles((await b.next('room_files')).files), ['Trees']);
      assert.equal(b.has('room_files'), false, 'nothing was sent for the other day');
      ok(await send(w.anu, 'delete', `/library/${id}`));
      assert.deepEqual(titles((await b.next('room_files')).files), []);
    });
  });

  describe('The connection of a board', () => {
    const closed = (b) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('still connected')), 3000);
      b.ws.on('close', (code) => { clearTimeout(timer); resolve(code); });
    });

    it('ends when an admin disables the board, so it gets no more files', async () => {
      const b = switchOn();
      await b.next('init_ack');
      const end = closed(b);
      ok(await send(w.sudo, 'patch', `/api/timetable/boards/${board._id}/status`, { status: 'Disabled' }));
      assert.equal(await end, 4003);
    });

    it('stays when an admin pings the board again and again', async () => {
      const b = switchOn();
      await b.next('init_ack');
      for (let i = 0; i < 12; i++) b.ws.send(JSON.stringify({ type: 'pong', clientTime: Date.now() }));
      await assert.rejects(closed(b), /still connected/);
    });
  });

  describe('Casting by hand', () => {
    it('reaches the board also when the class spells its room differently', async () => {
      await M.ClassSession.updateMany({ classId: String(w.clsA._id), date: TODAY }, { $set: { room: 'lh 204' } });
      const b = switchOn();
      await b.next('init_ack');
      const id = await upload(w.anu, 'Trees', { auto: false });
      const started = ok(await send(w.anu, 'post', '/cast/start', { sessionId: ref(w.clsA, 3), materialId: id }));
      assert.equal(started.delivered, 1);
      assert.equal((await b.next('material_cast')).payload.title, 'Trees');
      assert.equal((await filesOfClass(w.anu)).activeCast.title, 'Trees');
      ok(await send(w.anu, 'post', '/cast/stop', { sessionId: ref(w.clsA, 3) }));
      assert.equal((await b.next('material_stop')).payload.roomKey, 'LH-204');
    });
  });
});
