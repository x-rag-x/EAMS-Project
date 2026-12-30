'use strict';

// Who may act on somebody else's leave, material, board, cast, device and record. Audit 2026-12-23: S1 to S8 and S10.

require('../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { freezeIST } = require('../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');
const { createDepartment, createRoom } = require('../_infra/factories');
const { TODAY, NOW, seedScheduleWeek } = require('../_fixtures/scheduleWeek');
const boardCast = require('../../services/boardCast.service');
const boardSocket = require('../../services/board.socket');
const M = require('../../models');

const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(300 * 1024, 65)]);
const tick = (ms = 150) => new Promise(resolve => setTimeout(resolve, ms));

describe('Ownership of leaves, materials, boards, casts and devices', () => {
  let clock, app, w, ece, hodEce, eceTeacher, subAdmin;

  before(async () => {
    clock = freezeIST(NOW);
    await startMongo({ replicaSet: true });
    // MongoDB would remove the sessions of this frozen day by the real clock
    await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });
    app = getApp();
  });
  after(async () => {
    if (clock) clock.restore();
    await stopMongo({ drop: true });
  });
  beforeEach(async () => {
    clock.setTime(NOW);
    ['LH-204', 'LH-205'].forEach(r => boardCast.clearRoomCastState(r));
    await clearDatabase();
    w = await seedScheduleWeek();
    ece = await createDepartment({ code: 'ECE', name: 'Electronics' });
    const inEce = { deptId: ece._id, deptCode: 'ECE', department: 'ECE', deptTrackId: ece.trackId };
    hodEce = await mintAuthSession('hod', inEce);
    eceTeacher = await mintAuthSession('teacher', { ...inEce, fullName: 'Esha Paul' });
    subAdmin = await mintAuthSession('teacher', {
      ...inEce, pageRights: [{ page: 'rooms', actions: ['view'], enabled: true }], specials: [{ option: 'isAdmin', value: true }],
    });
  });

  const send = (method, who, url, body) => request(app)[method](url).set(who.authHeader).send(body);
  const post = (who, url, body = {}) => send('post', who, url, body);

  describe('Faculty leave substitutes (S1)', () => {
    /** A HOD who is themself on leave, with a class to cover. */
    const ownLeave = (owner, extra = {}) => M.TeacherLeaveRequest.create({
      requestId: 'FL-OWN', teacherId: owner.user._id, teacherTrackId: owner.trackId, teacherName: owner.user.fullName,
      deptId: w.dept._id, deptCode: 'CSE', leaveType: 'Casual Leave', fromDate: '2026-12-28', toDate: '2026-12-28', dates: ['2026-12-28'],
      daysCount: 1, reason: 'Family function', status: 'pending_hod',
      substitutions: [{ date: '2026-12-28', day: 'Monday', periodNumber: 1, classId: w.clsA._id, className: w.clsA.name, subjectName: w.ds.name, status: 'requested',
        substituteTeacherTrackId: w.other.trackId, substituteTeacherName: w.other.user.fullName }], ...extra,
    });

    const direct = (who, leave, sub) => post(who, '/api/substitution/direct-assign', {
      leaveId: String(leave._id), slotId: String(leave.substitutions[0]._id), substituteTrackId: sub.trackId, reason: 'Free that period',
    });
    const batch = (who, leave, sub) => post(who, '/api/substitution/leave-request-batch', {
      leaveId: String(leave._id), assignments: [{ date: '2026-12-28', periodNumber: 1, classId: String(w.clsA._id), substituteTrackId: sub.trackId }],
    });
    for (const [name, call] of [['direct assign', direct], ['substitute requests', batch]]) {
      it(`${name}: a HOD cannot decide on their own leave`, async () => {
        const res = await call(w.hod, await ownLeave(w.hod), w.bala);
        assert.equal(res.status, 403, JSON.stringify(res.body));
        assert.match(res.body.error, /own leave/);
      });
      it(`${name}: a HOD can decide on a teacher's leave`, async () => {
        const res = await call(w.hod, await ownLeave(w.anu), w.bala);
        assert.equal(res.status, 200, JSON.stringify(res.body));
      });
      it(`${name}: the absent teacher cannot be their own substitute`, async () => {
        const res = await call(w.hod, await ownLeave(w.anu), w.anu);
        assert.ok([400, 403].includes(res.status), JSON.stringify(res.body));
      });
    }
  });

  describe('Staff lists (S8)', () => {
    it('a student cannot list free teachers or the next employee id, and nobody gets phone or email there', async () => {
      const free = `/api/substitution/free-teachers?date=${TODAY}&period=5`;
      assert.equal((await request(app).get(free).set(w.students[0].authHeader)).status, 403);
      assert.equal((await request(app).get('/api/teachers/next-emp-id').set(w.students[0].authHeader)).status, 403);
      const res = await request(app).get(free).set(w.anu.authHeader);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const text = JSON.stringify(res.body);
      assert.ok(text.includes(w.bala.trackId));
      assert.ok(!text.includes('"phone"') && !text.includes('"email"'));
    });
  });

  describe('Device lock (S3)', () => {
    const cfg = require('../../config');
    const env = cfg.NODE_ENV;
    before(() => { cfg.NODE_ENV = 'production'; }); // the lock only works in production
    after(() => { cfg.NODE_ENV = env; });
    const report = (who, body) => (who ? request(app).post('/api/security/devtools-detected').set(who.authHeader) : request(app).post('/api/security/devtools-detected'))
      .send({ signal: 'devtools_open', ...body });
    const blockedIds = async () => JSON.stringify(await M.SecurityBlock.find({}).lean());

    it('blocks the device of the caller\'s own session, never the one named in the request', async () => {
      await M.LoginSession.updateMany({ trackId: w.anu.trackId }, { $set: { deviceId: 'DEV-OF-ANU' } });
      await report(w.anu, { deviceId: 'DEV-OF-VICTIM' });
      const blocks = await blockedIds();
      assert.ok(!blocks.includes('DEV-OF-VICTIM'), blocks);
      assert.ok(blocks.includes('DEV-OF-ANU'), blocks);
      await tick();
      assert.equal((await M.LoginSession.findOne({ trackId: w.anu.trackId })).active, false, 'the caller is signed out');
    });
    it('blocks no device for somebody without a session', async () => {
      await report(null, { deviceId: 'DEV-OF-VICTIM' });
      assert.ok(!(await blockedIds()).includes('DEV-OF-VICTIM'));
    });
  });

  describe('Class materials (S4, S6)', () => {
    const upload = (who, name = 'notes.pdf', buf = PDF) => request(app).post('/api/board-materials/upload').set(who.authHeader)
      .field('title', name).attach('file', buf, { filename: name, contentType: 'application/pdf' });
    const files = () => mongoose.connection.db.collection(`${boardCast.MATERIALS_BUCKET}.files`).find({}).toArray();
    const chunks = () => mongoose.connection.db.collection(`${boardCast.MATERIALS_BUCKET}.chunks`).countDocuments({});
    const uploaded = async () => {
      const res = await upload(w.anu);
      assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
      return M.SessionMaterial.findOne({ ownerTeacherTrackId: w.anu.trackId });
    };

    it('stores the file as it was sent, with its size and SHA-256', async () => {
      const mat = await uploaded();
      assert.equal(mat.sizeBytes, PDF.length);
      assert.equal(mat.sha256, require('crypto').createHash('sha256').update(PDF).digest('hex'));
      const parts = [];
      for await (const c of boardCast.openMaterialStream(mat.gridFsId)) parts.push(c);
      assert.ok(Buffer.concat(parts).equals(PDF));
    });

    it('keeps one copy of the same file, and nothing of a file that is not what its name says', async () => {
      await uploaded();
      const again = await upload(w.anu);
      assert.ok([200, 201].includes(again.status), JSON.stringify(again.body));
      const fake = await upload(w.anu, 'virus.pdf', Buffer.from('MZ this is a program, not a document at all'));
      assert.equal(fake.status, 400, JSON.stringify(fake.body));
      await tick();
      assert.equal(await M.SessionMaterial.countDocuments(), 1);
      assert.equal((await files()).length, 1);
      assert.equal(await chunks(), 2, 'only the chunks of the first copy');
    });

    it('refuses an upload when the library is full', async () => {
      const mat = await uploaded();
      await M.SessionMaterial.updateOne({ _id: mat._id }, { $set: { sizeBytes: 2 * 1024 ** 3 } });
      const res = await upload(w.anu, 'more.pdf', Buffer.concat([PDF, Buffer.from('x')]));
      assert.equal(res.status, 400);
      assert.match(res.body.error, /full/);
    });

    it('a HOD of another department, a limited admin and another teacher cannot delete it', async () => {
      const mat = await uploaded();
      for (const who of [hodEce, subAdmin, w.bala]) {
        assert.equal((await send('delete', who, `/api/board-materials/library/${mat._id}`)).status, 403);
      }
      assert.equal(await M.SessionMaterial.countDocuments(), 1);
    });

    it('the owner\'s delete is logged and the recycle bin brings it back with its file and classes', async () => {
      const mat = await uploaded();
      const session = await M.ClassSession.findOne({ classId: String(w.clsA._id), date: TODAY, periodNumber: 3 });
      await M.SlotMaterialLink.collection.insertOne({ sessionId: session._id, materialId: mat._id, attachedByTrackId: w.anu.trackId, date: TODAY, classId: String(w.clsA._id), visibility: 'class' });
      const res = await send('delete', w.anu, `/api/board-materials/library/${mat._id}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(await M.SessionMaterial.countDocuments(), 0);
      const bin = await M.UndoLog.findOne({ collectionName: 'sessionmaterials' }).lean();
      assert.ok(bin);
      assert.ok((await files())[0].metadata.deletedAt);

      const back = await post(w.sudo, `/api/recycle-bin/${bin._id}/restore`);
      assert.equal(back.status, 200, JSON.stringify(back.body));
      assert.equal(String((await M.SessionMaterial.findOne()).gridFsId), String(mat.gridFsId));
      assert.equal(await M.SlotMaterialLink.countDocuments({ materialId: mat._id, sessionId: session._id }), 1);
      assert.equal((await files())[0].metadata.deletedAt, undefined);
    });

    it('the HOD of the same department can delete it, and the file goes when the recycle bin time is over', async () => {
      const mat = await uploaded();
      assert.equal((await send('delete', w.hod, `/api/board-materials/library/${mat._id}`)).status, 200);
      const { sweepDeletedFiles } = require('../../services/materialUpload.service');
      assert.equal(await sweepDeletedFiles(new Date(Date.now() + 9 * 86400000)), 0);
      assert.equal(await sweepDeletedFiles(new Date(Date.now() + 11 * 86400000)), 1);
      assert.equal(await chunks(), 0);
    });
  });

  describe('Smart board login code (S2)', () => {
    let taught, other;
    const code = (who, board) => post(who, `/api/board-materials/boards/${board._id}/temp-code`);
    const board = (deviceId, room, extra = {}) => M.SmartBoard.create({ boardName: deviceId, deviceId, roomId: room._id, status: 'Active', ...extra });
    beforeEach(async () => {
      taught = await createRoom({ hallNo: 'LH-204', type: 'Theory', deptId: w.dept._id });
      other = await createRoom({ hallNo: 'E-101', type: 'Theory', deptId: ece._id });
    });

    it('is given for the room the teacher has a class in today, and to the HOD of the room\'s department', async () => {
      const b = await board('SB-1', taught);
      const principal = await mintAuthSession('principal', { fullName: 'QA Principal' });
      for (const who of [w.anu, w.hod, principal]) assert.equal((await code(who, b)).status, 200);
      assert.equal((await code(w.sudo, b)).status, 403, 'Sudo Admin is strictly separated from Principal/college authority');
    });
    it('is refused for any other room, and to a limited admin', async () => {
      const b = await board('SB-2', other);
      for (const who of [w.anu, w.hod]) assert.equal((await code(who, b)).status, 403);
      assert.equal((await code(subAdmin, await board('SB-3', taught))).status, 403);
      assert.equal((await code(w.bala, await board('SB-4', taught))).status, 403, 'no class in that room today');
    });
    it('is refused for a board that is not approved yet', async () => {
      const res = await code(w.anu, await board('SB-5', taught, { status: 'Awaiting' }));
      assert.equal(res.status, 400);
      assert.match(res.body.error, /approval/);
    });
  });

  describe('Notice on a smart board (S5)', () => {
    let here, there;
    const notice = (who, roomId) => post(who, '/api/timetable/boards/faculty-prompt', { message: 'Bring your record books', ...(roomId ? { roomId: String(roomId) } : {}) });
    beforeEach(async () => {
      here = await createRoom({ hallNo: 'LH-204', type: 'Theory', deptId: w.dept._id });
      there = await createRoom({ hallNo: 'E-101', type: 'Theory', deptId: ece._id });
    });
    it('goes to the room of the teacher\'s class now, with or without naming it, and is logged', async () => {
      const before = await M.Log.countDocuments();
      const res = await notice(w.anu);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.roomId, String(here._id));
      assert.equal((await notice(w.anu, here._id)).status, 200);
      assert.ok(await M.Log.countDocuments() >= before + 2);
    });
    it('is refused for another room; a HOD can only use rooms of their department', async () => {
      assert.equal((await notice(w.anu, there._id)).status, 403);
      assert.equal((await notice(w.bala, here._id)).status, 403);
      assert.equal((await notice(w.hod, there._id)).status, 403);
      assert.equal((await notice(w.hod, here._id)).status, 200);
    });
  });

  describe('Casting to a smart board (S7)', () => {
    const API = '/api/board-materials/cast';
    let sent;
    const original = boardSocket.sendCommandToRoom;
    before(() => { boardSocket.sendCommandToRoom = async () => { sent = true; return true; }; });
    after(() => { boardSocket.sendCommandToRoom = original; });

    const link = async (who, cls, period, date = TODAY) => {
      const session = await M.ClassSession.findOne({ classId: String(cls._id), date, periodNumber: period });
      const mat = await M.SessionMaterial.create({
        trackId: `MAT-${who.trackId}-${period}`.slice(0, 60), ownerTeacherTrackId: who.trackId, ownerTeacherName: 'T', title: 'Notes', kind: 'link',
        externalUrl: 'https://example.org/a', embedUrl: 'https://example.org/a',
      });
      const res = await post(who, '/api/board-materials/link', { sessionId: String(session._id), materialId: String(mat._id) });
      return { sessionId: String(session._id), materialId: String(mat._id), res };
    };
    const occupy = () => boardCast.setRoomCastState('LH-204', {
      sessionId: String(new mongoose.Types.ObjectId()), date: TODAY, classId: String(w.clsB._id), deptCode: 'CSE', periodNumbers: [3], endTime: '11:30', castByTrackId: 'SOMEONE',
    });

    it('starts for the class that is on now', async () => {
      const { sessionId, materialId } = await link(w.anu, w.clsA, 3);
      const res = await post(w.anu, `${API}/start`, { sessionId, materialId });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal((await post(w.anu, `${API}/stop`, { sessionId })).status, 200);
    });
    it('does not start for a class that is over', async () => {
      const { sessionId, materialId } = await link(w.anu, w.clsA, 1);
      const res = await post(w.anu, `${API}/start`, { sessionId, materialId });
      assert.equal(res.status, 400, JSON.stringify(res.body));
    });
    it('cannot replace or stop the cast of another class', async () => {
      const { sessionId, materialId } = await link(w.anu, w.clsA, 3);
      occupy();
      assert.equal((await post(w.anu, `${API}/start`, { sessionId, materialId })).status, 409);
      assert.equal((await post(w.anu, `${API}/stop`, { sessionId })).status, 409);
      assert.equal(boardCast.getRoomCastState('LH-204').castByTrackId, 'SOMEONE');
    });
    it('a cast nobody stopped does not block the next class', async () => {
      const { sessionId, materialId } = await link(w.anu, w.clsA, 3);
      boardCast.setRoomCastState('LH-204', { sessionId: String(new mongoose.Types.ObjectId()), date: TODAY, classId: String(w.clsB._id), periodNumbers: [2], endTime: '10:30', castByTrackId: 'SOMEONE' });
      assert.equal((await post(w.anu, `${API}/start`, { sessionId, materialId })).status, 200);
    });
  });

  describe('Participation for a student (S10)', () => {
    const body = (extra) => ({ eventName: 'Hackathon', organizer: 'IEEE', startDate: TODAY, endDate: TODAY, ...extra });
    it('needs the student to be named', async () => {
      assert.equal((await post(w.anu, '/api/participation/log', body())).status, 400);
    });
    it('is refused for another department, and accepted and logged for the own one', async () => {
      const studentTrackId = w.students[0].trackId;
      assert.equal((await post(eceTeacher, '/api/participation/log', body({ studentTrackId }))).status, 403);
      assert.equal(await M.ODRequest.countDocuments(), 0);
      const before = await M.Log.countDocuments();
      const res = await post(w.anu, '/api/participation/log', body({ studentTrackId }));
      assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
      assert.ok(await M.Log.countDocuments() > before);
    });
  });
});
