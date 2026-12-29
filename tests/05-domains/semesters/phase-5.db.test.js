'use strict';

// Semester change, phase 5: the switch itself, on made-up data. Blocked, stopped, forced, late and undone.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const cfg = require('../../../config');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass, createSubject } = require('../../_infra/factories');
const M = require('../../../models');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const { getTimetable, invalidateEffectiveCache } = require('../../../services/timetableEffective');
const { ensureDefaultWorkspace } = require('../../../services/devDrafts');
const { assertWritable, inCatchUp } = require('../../../services/terms/termOf');
const { applyTrustEvent } = require('../../../utils/trustEngine');
const { computeStudentsAttendance } = require('../../../utils/attendanceCalculator');
const backups = require('../../../services/backupRestoreService');
const passwordCheck = require('../../../services/passwordCheck');
const switches = require('../../../services/terms/rollover');
const lock = require('../../../services/terms/lock');
const job = require('../../../jobs/termRollover');
const maintenance = require('../../../jobs/systemMaintenance');

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const BATCH = '2025-2029';
const START = '2027-01-04';
const EVENING = '2027-01-03T20:00:00+05:30';
const STEPS = ['lock', 'check', 'backup', 'results', 'switch', 'assignments', 'deploy', 'trust', 'ahead', 'refresh', 'verify'];

describe('Semester change, phase 5: the switch', () => {
  let clock; let app; let cse; let it_; let cls; let other; let terms; let rooms; let sudo; let seed; let students;
  /** Signed in now: weeks go by in these tests, and a switch signs everyone out. */
  async function as(who, method, path, body) {
    const now = new Date();
    await M.LoginSession.updateOne({ sessionId: who.sessionId }, { $set: { active: true, createdAt: now, loginTime: now, lastActivity: now, expiresAt: new Date(now.getTime() + 3600000) } }, { timestamps: false });
    const { iat, exp, ...payload } = jwt.decode(who.token);
    const r = request(app)[method](`/api${path}`).set('Authorization', `Bearer ${jwt.sign(payload, cfg.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`);
    return body ? r.send(body) : r;
  }
  const ok = (res, code = 200) => { assert.equal(res.status, code, JSON.stringify(res.body).slice(0, 1500)); return res.body; };
  const id = x => String(x._id);

  // ── Made-up data ──
  const fullGrid = (lessons, room) => DAYS.flatMap((day, d) => Array.from({ length: 9 }, (_, p) => {
    const { subject, teacher } = lessons[(p + d) % 9];
    return { day, period: p + 1, span: 1, subject: subject.name, subjectId: id(subject), teacher: teacher.fullName, teacherId: id(teacher), teacherTrackId: teacher.trackId, room, roomId: rooms[room], kind: 'single' };
  }));

  async function college(code) {
    const dept = await createDepartment({ code, name: `Dept ${code}` });
    const hod = await mintAuthSession('hod', { fullName: `HOD ${code}`, deptId: dept._id, department: code, deptCode: code });
    const ttc = await mintAuthSession('teacher', { fullName: `Coordinator ${code}`, deptId: dept._id, department: code, deptCode: code });
    await M.Department.updateOne({ _id: dept._id }, { $set: { hodId: hod.user._id } });
    await M.RoleAssignment.create({ role: 'ttCoordinator', scopeType: 'department', scopeId: dept._id, deptId: dept._id, teacherId: ttc.user._id, teacherTrackId: ttc.trackId, teacherName: ttc.user.fullName, active: true });
    const signed = [];
    for (let i = 0; i < 9; i += 1) signed.push(await mintAuthSession('teacher', { fullName: `Teacher ${code}${i}`, deptId: dept._id, department: code, deptCode: code }));
    const teachers = signed.map(s => s.user);
    const lessons = {};
    for (const sem of ['III', 'IV']) {
      lessons[sem] = [];
      for (let i = 0; i < 9; i += 1) lessons[sem].push({ subject: await createSubject(dept, { name: `${code} ${sem} S${i}`, code: `${code}${sem}${i}` }), teacher: teachers[i] });
    }
    return { dept, hod, ttc, teachers, signed, lessons };
  }

  const coming = async college_ => ok(await as(college_.ttc, 'post', '/timetable/workspaces/coming', { academicYear: '2026-2027', half: 'Even' }), 201).workspace;
  const fill = (ws, c, grid) => M.WorkspaceClassDraft.updateOne({ workspaceId: ws._id, classId: c._id }, { $set: { grid }, $inc: { revision: 1 } });
  async function push({ ttc, hod }, ws) {
    const sent = ok(await as(ttc, 'post', `/timetable/workspaces/${ws._id}/submit`, {}));
    const trackId = sent.trackId || sent.commit?.trackId;
    ok(await as(hod, 'post', `/timetable/commits/${trackId}/approve`, { comment: 'Fine' }));
    ok(await as(ttc, 'post', `/timetable/commits/${trackId}/commit`, {}));
    return trackId;
  }

  /** A class with its Sem III timetable, assignments, class rep and three students. */
  async function running(college_, c, room) {
    const grid = fullGrid(college_.lessons.III, room);
    await M.SectionTimetable.create({ classId: c._id, className: c.name, deptId: c.deptId, headTrackId: `OLD-${c.name}`, headVersion: 1, headSeq: 1, deployedAt: new Date('2026-06-20'), slots: Object.fromEntries(grid.map(s => [`${s.day}_${s.period}`, s])) });
    for (const [i, l] of college_.lessons.III.entries()) {
      await M.Assignment.create({ classId: id(c), className: c.name, subjectId: id(l.subject), subjectName: l.subject.name, teacherId: id(l.teacher), teacherName: l.teacher.fullName, source: i ? 'timetable' : 'manual', termId: terms.three });
    }
    const list = [];
    for (let i = 0; i < 3; i += 1) {
      list.push((await mintAuthSession('student', { fullName: `${c.name} student ${i}`, classId: c._id, deptId: c.deptId, batch: BATCH })).user);
    }
    const [rep] = list;
    await M.Student.updateMany({ _id: { $in: list.map(s => s._id) } }, { $set: { classId: c._id, batch: BATCH } });
    await M.Student.updateOne({ _id: rep._id }, { $set: { isRep: true } });
    await M.Class.updateOne({ _id: c._id }, { $set: {
      hallNo: room, roomId: rooms[room], advisorTeacherId: college_.teachers[0]._id, advisorTeacherName: college_.teachers[0].fullName, representative1Id: rep._id, representative1Name: rep.fullName, repTrackId: rep.trackId, repTrackIds: [rep.trackId],
      classRepresentatives: [{ studentId: rep._id, studentTrackId: rep.trackId, studentName: rep.fullName, isPrimary: true }]
    } });
    // Two days of registers: the first student was away once
    for (const [n, day] of ['2026-12-10', '2026-12-11'].entries()) {
      await M.ClassAttendance.create({ classId: id(c), className: c.name, date: new Date(`${day}T00:00:00+05:30`), day: 'Thursday', batch: BATCH, departmentCode: 'CSE', sem: 3, year: 2, termId: terms.three,
        periods: [{ periodNumber: 1, subjectId: id(college_.lessons.III[0].subject), subjectName: 'S0', subjectCode: 'S0', subjectTrackId: 'S0', teacherTrackId: college_.teachers[0].trackId, teacherId: id(college_.teachers[0]), teacherName: college_.teachers[0].fullName, hallNo: room, markedAt: new Date(), markedBy: 'QA', records: list.map((s, i) => ({ studentId: s.trackId, studentTrackId: s.trackId, studentName: s.fullName, registerNo: s.registerNo || `R${i}`, status: i === 0 && n === 0 ? 'AB' : 'P' })) }] });
    }
    return list;
  }

  const lockedSet = (college_, c) => M.SemesterSubjectSet.create({ trackId: `SET-${c.name}`, regulation: 'R2021', deptId: college_.dept._id, batch: BATCH, year: 'II', semester: 'IV', status: 'Locked', termId: terms.four, classIds: [c._id], subjects: college_.lessons.IV.map(l => ({ subjectId: l.subject._id })) });

  // ── Saving and putting back the whole database, so that the slow set-up runs once ──
  const db = () => require('mongoose').connection.db;
  async function dump() {
    const all = {};
    for (const { name } of await db().listCollections().toArray()) if (!name.startsWith('system.')) all[name] = await db().collection(name).find().sort({ _id: 1 }).toArray();
    return all;
  }
  async function putBack(all) {
    const names = new Set([...Object.keys(all), ...(await db().listCollections().toArray()).map(c => c.name).filter(n => !n.startsWith('system.'))]);
    await Promise.all([...names].map(async n => { await db().collection(n).deleteMany({}); if (all[n]?.length) await db().collection(n).insertMany(all[n]); }));
    invalidateSettingsCache();
    invalidateEffectiveCache();
    require('../../../services/systemMaintenance.service').clearScheduledCache();
  }

  /** Books IV for the evening before, as the page does. */
  const book = async (body = {}) => ok(await as(sudo, 'post', '/rollovers', { batches: [BATCH], startDate: START, plannedEnd: '2027-05-08', windowStart: EVENING, minutes: 120, ...body }), 201).data[0];
  const current = () => M.TermRollover.findOne({ batch: BATCH }).sort({ createdAt: -1 }).lean();
  const sudoCan = async (path, body) => { const spy = passwordCheck.allowed; passwordCheck.allowed = async () => true; try { return await as(sudo, 'post', path, body); } finally { passwordCheck.allowed = spy; } };
  /** The minute after the window opened, on every server. */
  async function openWindow(at = '2027-01-03T20:01:00+05:30') {
    clock.setTime(at);
    await maintenance.tick(new Date());
  }

  /** Everything a switch changes, without ids and times of its own. */
  async function state() {
    const [three, four] = [await M.Term.findOne({ trackId: terms.three }).lean(), await M.Term.findOne({ trackId: terms.four }).lean()];
    const classes = await M.Class.find().sort({ name: 1 }).lean();
    const perClass = [];
    for (const c of classes) {
      const section = await M.SectionTimetable.findOne({ classId: c._id }).lean();
      const rows = await M.Assignment.find({ classId: id(c) }).lean();
      perClass.push({
        name: c.name, year: c.year, sem: c.sem, hall: c.hallNo, reps: c.repTrackIds, advisor: String(c.advisorTeacherId), first: section.slots?.Monday_1?.subject || null, lessons: Object.keys(section.slots || {}).length, version: section.headVersion,
        now: rows.filter(r => !r.endedAt).map(r => r.termId === terms.four), ended: rows.filter(r => r.endedAt && r.termId === terms.three).length,
        versions: (await M.TimetableVersion.find({ classId: c._id, type: 'production' }).sort({ version: 1 }).lean()).map(v => [v.version, v.status, v.effectiveDateKey])
      });
    }
    const people = await M.Student.find({ classId: { $in: classes.map(c => c._id) } }).sort({ fullName: 1 }).lean();
    return {
      terms: [three, four].map(t => [t.status, t.startDate, t.endDate, t.correctionClosesOn]), perClass,
      trust: people.map(s => [s.fullName, s.trust?.score ?? null, Boolean(s.trust?.lockedUntil), s.isRep]),
      events: await M.TrustEvent.countDocuments({ type: 'ADMIN_RESET' }),
      results: (await M.TermResult.find().sort({ studentTrackId: 1 }).lean()).map(r => [r.held, r.present, r.trust.score, r.trust.locked]),
      pushes: (await M.TimetableCommit.find().sort({ trackId: 1 }).lean()).map(c => c.status),
      swaps: (await M.ClassSwap.find().lean()).map(s => s.status), changes: (await M.Override.find().lean()).map(o => o.status),
      duties: (await M.TeacherLeaveRequest.find().lean()).flatMap(l => [l.status, ...l.substitutions.map(s => s.status)]), month: await M.MxmDay.countDocuments(),
      mainDraft: (await M.WorkspaceClassDraft.find({ classId: cls._id, termId: null }).lean()).map(d => [d.grid.length, d.grid[0]?.subject, d.state]), copies: await M.WorkspaceDraftCopy.countDocuments(),
      totals: (await M.StudentAttendance.find().sort({ studentId: 1 }).lean()).map(t => [t.studentTrackId || String(t.studentId), t.overallPercentage])
    };
  }

  const crash = key => Object.assign(new Error(`stopped after ${key}`), { crash: true });
  const { createFullBackup } = backups;

  before(async () => {
    clock = freezeIST('2026-12-15T10:00:00+05:30');
    await startMongo({ replicaSet: true });
    app = getApp();
    await clearDatabase();
    rooms = {};
    for (const hallNo of ['A101', 'A102', 'B101', 'B102']) rooms[hallNo] = id(await M.Room.create({ hallNo, name: hallNo, status: 'Available', capacity: 60 }));
    sudo = await mintAuthSession('sudo', { fullName: 'The Office' });
    cse = await college('CSE');
    it_ = await college('IT');
    cls = await createClass(cse.dept, { name: '25-29 CSE-A', section: 'A', year: 'II', sem: 'III', batch: BATCH, timingSetCode: 'SET_2' });
    other = await createClass(it_.dept, { name: '25-29 IT-A', section: 'A', year: 'II', sem: 'III', batch: BATCH, timingSetCode: 'SET_2' });
    const [three, four] = await M.Term.create([
      { batch: BATCH, semester: 3, startDate: '2026-06-22', status: 'active', regulation: 'R2021' },
      { batch: BATCH, semester: 4, startDate: START, status: 'planned' }
    ]);
    terms = { three: three.trackId, four: four.trackId };
    await M.Year.create({ academicYear: '2026-2027', isCurrent: true, batches: [{ batchTrackId: 'QA-BATCH-25', batch: BATCH, currentYear: 'II', currentSem: 'III', regulation: 'R2021' }] });
    students = { cse: await running(cse, cls, 'A101'), it: await running(it_, other, 'B101') };
    // One student with a bad score and a locked phone
    await applyTrustEvent({ studentId: students.cse[1]._id, studentTrackId: students.cse[1].trackId, type: 'LOCK', delta: -45, refKey: 'QA-1', reason: 'Shared a phone', lockDays: 40 });

    await lockedSet(cse, cls);
    await lockedSet(it_, other);
    for (const [c, k, room] of [[cse, cls, 'A102'], [it_, other, 'B102']]) {
      const ws = await coming(c);
      await fill(ws, k, fullGrid(c.lessons.IV, room));
      await push(c, ws);
    }
    // IT chose its hall and rep for Sem IV, CSE did not
    await M.ClassTerm.create({ classId: other._id, termId: terms.four, plan: { roomId: rooms.B102, hallNo: 'B102', repTrackIds: [students.it[2].trackId] } });

    // Arranged for the first week of January, when the lessons are others
    const lesson = (c, period) => ({ classId: c._id, className: c.name, date: '2027-01-06', period, start: '09:00', end: '09:45', subject: 'CSE III S0' });
    const person = t => ({ teacherId: t._id, trackId: t.trackId, name: t.fullName });
    await M.ClassSwap.create({ requester: person(cse.teachers[0]), colleague: person(cse.teachers[1]), give: lesson(cls, 1), take: lesson(cls, 2), status: 'pending' });
    await M.Override.create([{ date: new Date('2027-01-06T00:00:00Z'), classId: cls._id, period: 1, type: 'substitute', status: 'confirmed', substituteTeacher: { trackId: cse.teachers[2].trackId, name: 'x' } }, { date: new Date('2026-12-29T00:00:00Z'), classId: cls._id, period: 1, type: 'substitute', status: 'confirmed' }]);
    await M.TeacherLeaveRequest.collection.insertOne({ requestId: 'FLV-26-000001', teacherTrackId: cse.teachers[0].trackId, teacherId: cse.teachers[0]._id, status: 'approved', substitutions: ['2026-12-29', '2027-01-05'].map(date => ({ date, day: 'Tuesday', periodNumber: 1, classId: cls._id, substituteTeacherTrackId: cse.teachers[3].trackId, substituteTeacherName: 'x', status: 'accepted' })) });
    await M.MxmDay.create([{ trackId: 'MXM-1', classId: cls._id, date: '2026-12-30', month: '2026-12', env: 'production' }, { trackId: 'MXM-2', classId: cls._id, date: '2027-01-05', month: '2027-01', env: 'production' }]);
    const main = await ensureDefaultWorkspace({ deptId: cse.dept._id, deptName: 'CSE', force: true });
    await M.WorkspaceClassDraft.updateOne({ workspaceId: main._id, classId: cls._id }, { $set: { grid: fullGrid(cse.lessons.III, 'A101'), baseTrackId: `OLD-${cls.name}` } });
    seed = await dump();
  });
  after(async () => { backups.createFullBackup = createFullBackup; clock.restore(); await stopMongo({ drop: true }); });

  beforeEach(async () => {
    clock.setTime('2026-12-15T10:00:00+05:30');
    await putBack(seed);
    backups.createFullBackup = async () => ({ status: 'completed', backupId: 'BKP-TEST' });
  });

  it('booking checks the day, the window and the semester, and tells what is missing', async () => {
    const body = { batches: [BATCH], startDate: START, plannedEnd: '', windowStart: EVENING, minutes: 120 };
    const refused = async (change, pattern) => { const res = await as(sudo, 'post', '/rollovers', { ...body, ...change }); assert.ok([400, 409].includes(res.status), JSON.stringify(res.body)); assert.match(res.body.error, pattern); };
    await refused({ startDate: '2027-01-03' }, /Sunday. Choose Monday 4 January/);
    await refused({ startDate: '2026-12-18', windowStart: '2026-12-17T20:00:00+05:30' }, /less than 7 days/);
    await refused({ windowStart: '2027-01-03T12:00:00+05:30' }, /6:00 PM on 3 January 2027 and 7:15 AM on 4 January 2027/);
    await refused({ batches: ['2023-2027'] }, /No class|no running semester/i).catch(async () => assert.equal((await as(sudo, 'post', '/rollovers', { ...body, batches: ['2023-2027'] })).status, 404));
    assert.equal(await M.SystemMaintenanceWindow.countDocuments(), 0, 'a refused booking leaves no window');

    const [row] = ok(await as(sudo, 'post', '/rollovers/preview', { batches: [BATCH], startDate: START })).data;
    assert.deepEqual([row.from, row.semester, row.students, row.ready], [3, 4, 6, true]);
    assert.deepEqual(row.classes.map(c => c.warnings.length), [2, 0]);
    const rollover = await book();
    assert.equal((await M.Term.findOne({ trackId: terms.four }).lean()).status, 'scheduled');
    await refused({}, /booked already/);
    // Only the office may book, only a sudo admin may force, and that with the password
    assert.equal((await as(cse.hod, 'post', '/rollovers', body)).status, 403);
    assert.equal((await as(cse.hod, 'post', `/rollovers/${rollover.trackId}/force`, { reason: 'because' })).status, 403);
    assert.equal((await as(sudo, 'post', `/rollovers/${rollover.trackId}/force`, { reason: 'because' })).body.code, 'CONFIRM_PASSWORD');
    // A HOD sees the own department only
    const own = ok(await as(cse.hod, 'get', `/rollovers/${rollover.trackId}/readiness`)).data;
    assert.deepEqual([own.ready, own.classes.map(c => c.name)], [true, [cls.name]]);
  });

  it('a batch in semester 8 goes to the archive instead', async () => {
    await createClass(cse.dept, { name: '23-27 CSE-A', section: 'A', year: 'IV', sem: 'VIII', batch: '2023-2027' });
    await M.Term.create({ batch: '2023-2027', semester: 8, startDate: '2026-06-22', status: 'active' });
    const res = await as(sudo, 'post', '/rollovers/preview', { batches: ['2023-2027'], startDate: START });
    assert.deepEqual([res.status, res.body.code], [409, 'LAST_SEMESTER']);
  });

  it('another day moves the window and the approved pushes; cancelling leaves the semester planned', async () => {
    const { trackId } = await book();
    const res = ok(await as(sudo, 'patch', `/rollovers/${trackId}`, { startDate: '2027-01-11', windowStart: '2027-01-10T20:00:00+05:30', minutes: 120 })).data;
    assert.equal(res.effectiveDate, '2027-01-11');
    assert.deepEqual((await M.TimetableCommit.find().lean()).map(c => [c.effectiveDateKey, c.goLiveAt.toISOString()]), Array(2).fill(['2027-01-11', '2027-01-10T18:30:00.000Z']));
    assert.deepEqual((await M.SystemMaintenanceWindow.find().lean()).map(w => [w.status, w.startTime.toISOString()]), [['scheduled', '2027-01-10T14:30:00.000Z']]);
    ok(await as(sudo, 'post', `/rollovers/${trackId}/cancel`, { reason: 'Exams' }));
    assert.deepEqual([(await M.Term.findOne({ trackId: terms.four }).lean()).status, (await current()).status, (await M.SystemMaintenanceWindow.findOne().lean()).status], ['planned', 'cancelled', 'cancelled']);
    // Once everyone has been told, it stays
    const again = await book();
    clock.setTime('2027-01-03T19:45:00+05:30');
    assert.equal((await as(sudo, 'post', `/rollovers/${again.trackId}/cancel`, {})).body.code, 'TOO_LATE');
  });

  it('the whole switch: Sem IV runs, Sem III is saved, and nothing is lost', async () => {
    await book();
    await openWindow();
    const setting = async () => (await M.Settings.findOne({ key: 'maintenance' }).lean())?.value?.active;
    assert.equal(await setting(), true);
    await job.run();
    const rollover = await current();
    assert.equal(rollover.error, '');
    assert.deepEqual([rollover.status, rollover.steps.map(s => [s.key, s.status])], ['done', STEPS.map(k => [k, 'done'])]);
    assert.equal(await setting(), false, 'the portal opened again');

    const now = await state();
    assert.deepEqual(now.terms, [['correcting', '2026-06-22', '2027-01-03', '2027-01-18'], ['active', START, '', '']]);
    const [a, b] = now.perClass;
    assert.deepEqual([a.sem, a.year, a.hall, a.reps, a.first, a.lessons, a.now, a.ended], ['IV', 'II', '', [], 'CSE IV S0', 45, Array(9).fill(true), 9]);
    assert.deepEqual([b.sem, b.hall, b.reps, b.first], ['IV', 'B102', [students.it[2].trackId], 'IT IV S0']);
    assert.equal(a.advisor, id(cse.teachers[0]), 'advisors stay');
    assert.deepEqual(now.trust.map(t => t.slice(1)), [[100, false, false], [100, false, false], [100, false, false], [100, false, false], [100, false, false], [100, false, true]]);
    assert.deepEqual(now.results.sort(), [[2, 1, 100, false], [2, 1, 100, false], [2, 2, 100, false], [2, 2, 100, false], [2, 2, 100, false], [2, 2, 55, true]].sort());
    assert.deepEqual([now.swaps, now.changes, now.duties, now.month], [['cancelled'], ['released', 'confirmed'], ['approved', 'accepted', 'cancelled'], 1]);
    assert.deepEqual((await M.Year.findOne().lean()).batches.map(x => [x.currentYear, x.currentSem]), [['II', 'IV']]);
    assert.equal(await M.ClassAttendance.countDocuments({ termId: terms.three }), 4);

    // A day of Sem III still shows its timetable, and its registers can be corrected
    invalidateEffectiveCache();
    assert.equal((await getTimetable(cls._id, '2026-10-05')).slots.Monday_1.subject, 'CSE III S0');
    assert.equal((await getTimetable(cls._id, START)).slots.Monday_1.subject, 'CSE IV S0');
    assert.equal((await assertWritable(cls._id, '2026-12-10')).sem, 3);
    assert.equal((await assertWritable(cls._id, START)).sem, 4);
    // The draft of the old semester was put aside, not lost
    const [copy] = await M.WorkspaceDraftCopy.find().lean();
    assert.equal(copy.grid[0].subject, 'CSE III S0');
    const main = await M.WorkspaceClassDraft.findOne({ workspaceId: copy.workspaceId, classId: cls._id }).lean();
    assert.deepEqual([main.grid.length, main.grid.find(s => s.day === 'Monday' && s.period === 1).subject, main.baseTrackId, main.state], [45, 'CSE IV S0', (await M.SectionTimetable.findOne({ classId: cls._id }).lean()).headTrackId, 'editing']);
    assert.deepEqual(rollover.steps.find(s => s.key === 'ahead').counts.draftsLeft, []);
  });

  it('a class that is not ready blocks the switch, and nothing has changed', async () => {
    await book();
    await M.SemesterSubjectSet.updateOne({ trackId: `SET-${other.name}` }, { $set: { status: 'Draft' } });
    const before_ = await dump();
    await openWindow();
    await job.run();
    const rollover = await current();
    assert.deepEqual([rollover.status, rollover.steps.map(s => s.key)], ['blocked', ['lock', 'check']]);
    assert.match(rollover.error, /IT-A.*not locked/);
    const after_ = await dump();
    // Only the record of the try, the window, the messages and the sign-outs may differ
    const mayDiffer = /^(termrollovers|terms|systemmaintenancewindows|settings|settinghistories|logs|counters|archivelocks|notif|users|loginhistor|loginsessions|livebroadcast|pushsub|mail)/i;
    const changed = Object.keys({ ...before_, ...after_ }).filter(n => JSON.stringify(before_[n] || []) !== JSON.stringify(after_[n] || []));
    assert.deepEqual(changed.filter(n => !mayDiffer.test(n)), []);
    assert.deepEqual(after_.terms.map(({ history, updatedAt, ...t }) => t), before_.terms.map(({ history, updatedAt, ...t }) => t));
    assert.equal((await M.Settings.findOne({ key: 'maintenance' }).lean()).value.active, false, 'the portal opened again');

    // From the first day on attendance is refused, until a later day is chosen
    clock.setTime('2027-01-04T09:00:00+05:30');
    await assert.rejects(assertWritable(cls._id, START), { code: 'TERM_SWITCH_PENDING' });
    ok(await as(sudo, 'patch', `/rollovers/${rollover.trackId}`, { startDate: '2027-01-06', windowStart: '2027-01-05T20:00:00+05:30', minutes: 60 }));
    assert.equal((await assertWritable(cls._id, START)).sem, 3);
    // Two evenings later it is ready
    await M.SemesterSubjectSet.updateMany({}, { $set: { status: 'Locked' } });
    await openWindow('2027-01-05T20:01:00+05:30');
    await job.run();
    assert.equal((await current()).status, 'done', (await current()).error);
    assert.equal((await M.Term.findOne({ trackId: terms.three }).lean()).endDate, '2027-01-05');
  });

  it('days that were refused can be marked for a week after the switch', async () => {
    const { trackId } = await book();
    await M.SemesterSubjectSet.updateOne({ trackId: `SET-${other.name}` }, { $set: { status: 'Draft' } });
    await openWindow();
    await job.run();
    await M.SemesterSubjectSet.updateMany({}, { $set: { status: 'Locked' } });
    clock.setTime('2027-01-08T09:00:00+05:30');
    ok(await as(sudo, 'patch', `/rollovers/${trackId}`, { windowStart: '2027-01-08T20:00:00+05:30', minutes: 60 }));
    await openWindow('2027-01-08T20:01:00+05:30');
    await job.run();
    assert.equal((await current()).status, 'done', (await current()).error);
    assert.equal(await inCatchUp(cls._id, START), true);
    assert.equal(await inCatchUp(cls._id, '2026-12-31'), false, 'the days of the old semester keep the normal limit');
    assert.ok(await M.ClassSession.countDocuments({ classId: id(cls), date: START }) > 0, 'the lessons of that day are there');
    // A Monday lesson marked eight days later, through the page's own route; four days before the switch it is too late
    clock.setTime('2027-01-12T10:00:00+05:30');
    const session = await M.ClassSession.findOne({ classId: id(cls), date: START, periodNumber: 1 }).lean();
    const mark = (date, sessionId) => as(cse.signed[0], 'post', '/attendance', { sessionId, classId: id(cls), subjectId: id(cse.lessons.IV[0].subject), date, periodNumber: 1, records: students.cse.map(s => ({ studentId: s.trackId, status: 'P' })) });
    const saved = await mark(START, id(session));
    assert.ok([200, 201].includes(saved.status), JSON.stringify(saved.body).slice(0, 800));
    assert.deepEqual((await M.ClassAttendance.find({ termId: terms.four }).lean()).map(a => [a.sem, a.periods.length]), [[4, 1]]);
    assert.match((await mark('2026-12-31')).body.error, /older than 3 day/);
    clock.setTime('2027-01-16T09:00:00+05:30');
    assert.equal(await inCatchUp(cls._id, START), false);
  });

  it('stopped after any step, it goes on and ends the same, with nothing twice', async () => {
    await book();
    const booked = await dump();
    await openWindow();
    await job.run();
    assert.equal((await current()).error, '');
    const whole = await state();
    for (const key of STEPS) {
      clock.setTime('2026-12-15T10:00:00+05:30');
      await putBack(booked);
      await openWindow();
      const { trackId } = await current();
      // The server dies when the step has done its work and has not written that down: it runs again
      await assert.rejects(switches.run(trackId, { onStep: async k => { if (k === key) throw crash(k); } }), /stopped after/);
      assert.equal((await current()).status, 'running');
      clock.setTime('2027-01-03T22:30:00+05:30');
      await maintenance.tick(new Date());
      assert.equal((await M.Settings.findOne({ key: 'maintenance' }).lean()).value.active, true, `${key}: the portal stays closed after the planned end`);
      await job.run();
      const rollover = await current();
      assert.deepEqual([rollover.status, rollover.error], ['done', ''], key);
      assert.deepEqual(await state(), whole, `stopped after ${key}`);
    }
  });

  it('two servers: only one runs it', async () => {
    const { trackId } = await book();
    await openWindow();
    const two = await Promise.all([switches.run(trackId), switches.run(trackId)]);
    assert.deepEqual(two.map(r => Boolean(r.busy)).sort(), [false, true]);
    assert.equal(await M.TrustEvent.countDocuments({ type: 'ADMIN_RESET' }), 6);
    // A lock that nobody renews runs out
    const held = await lock.acquire();
    assert.equal(await lock.acquire(), null);
    clock.setTime('2027-01-03T20:10:00+05:30');
    const next = await lock.acquire();
    assert.ok(next);
    assert.equal(await held.held(), false, 'the first one must not go on');
    await next.release();
  });

  it('a failed backup changes nothing; a failure after the change keeps the portal closed until it is resumed', async () => {
    backups.createFullBackup = async () => ({ status: 'failed', failureReason: 'Drive is full' });
    const { trackId } = await book();
    await openWindow();
    await job.run();
    assert.deepEqual([(await current()).status, (await M.Term.findOne({ trackId: terms.four }).lean()).status], ['blocked', 'scheduled']);
    assert.match((await current()).error, /Drive is full/);

    backups.createFullBackup = async () => ({ status: 'completed' });
    ok(await sudoCan(`/rollovers/${trackId}/force`, { reason: 'Everything is ready' }));
    const { deleteMany } = M.MxmDay;
    M.MxmDay.deleteMany = () => { throw new Error('disk full'); };
    try { await job.run(); } finally { M.MxmDay.deleteMany = deleteMany; }
    const stopped = await current();
    assert.deepEqual([stopped.status, stopped.error], ['stopped', 'ahead: disk full']);
    clock.setTime('2027-01-03T23:30:00+05:30');
    await maintenance.tick(new Date());
    assert.equal((await M.Settings.findOne({ key: 'maintenance' }).lean()).value.active, true);
    // Nobody can open it by hand
    assert.equal((await as(sudo, 'put', '/settings/maintenance', { value: { active: false } })).status, 409);
    ok(await as(sudo, 'post', `/rollovers/${trackId}/resume`, {}));
    await job.run();
    assert.equal((await current()).status, 'done');
    assert.equal((await M.Settings.findOne({ key: 'maintenance' }).lean()).value.active, false);
  });

  it('forced: ready classes move, the others are closed until their timetable is there', async () => {
    await book();
    const itPush = await M.TimetableCommit.findOne({ classIds: other._id }).lean();
    await M.TimetableCommit.updateOne({ trackId: itPush.trackId }, { $set: { status: 'approved', committedAt: null, committedBy: '' } });
    await openWindow();
    await job.run();
    assert.match((await current()).error, /has not confirmed it yet/);
    ok(await sudoCan(`/rollovers/${(await current()).trackId}/force`, { reason: 'IT follows tomorrow' }));
    await job.run();
    assert.deepEqual([(await current()).status, (await current()).error], ['done', '']);
    const { perClass: [a, b] } = await state();
    assert.deepEqual([a.sem, a.lessons, b.sem, b.lessons, b.now], ['IV', 45, 'IV', 0, []]);
    clock.setTime('2027-01-05T09:00:00+05:30');
    invalidateEffectiveCache();
    assert.equal((await assertWritable(cls._id, START)).sem, 4);
    await assert.rejects(assertWritable(other._id, START), { code: 'CLASS_NOT_READY' });
    assert.equal(Object.keys((await getTimetable(other._id, START)).slots).length, 0, 'the old timetable is not shown any more');
    assert.equal((await getTimetable(other._id, '2026-10-05')).slots.Monday_1.subject, 'IT III S0');

    // The coordinator confirms: the class opens, and yesterday can be marked
    ok(await as(it_.ttc, 'post', `/timetable/commits/${itPush.trackId}/commit`, {}));
    await job.run();
    assert.equal((await M.SectionTimetable.findOne({ classId: other._id }).lean()).slots.Monday_1.subject, 'IT IV S0');
    assert.equal((await assertWritable(other._id, START)).sem, 4);
    assert.equal(await inCatchUp(other._id, START), true);
  });

  it('undo gives back classes, timetable, assignments, trust score and lock; a register ends it', async () => {
    await computeStudentsAttendance((await M.Student.find().lean()).map(s => s.trackId));
    const before_ = await state();
    assert.deepEqual(before_.totals.map(t => t[1]).sort((a, b) => a - b), [50, 50, 100, 100, 100, 100]);
    await book();
    await openWindow();
    await job.run();
    const { trackId } = await current();
    clock.setTime('2027-01-04T07:00:00+05:30');
    ok(await sudoCan(`/rollovers/${trackId}/undo`, { reason: 'Wrong day' }));
    await job.run();
    const done = await M.TermRollover.findOne({ trackId }).lean();
    assert.deepEqual([done.status, done.error], ['undone', '']);
    const now = await state();
    assert.deepEqual(now.terms, [['active', '2026-06-22', '', ''], ['scheduled', START, '', '']]);
    const place = ({ perClass, trust, totals }) => ({ classes: perClass.map(({ versions, now: rows, ended, ...c }) => ({ ...c, rows: rows.length })), trust, totals });
    // The locked student is not only unlocked again: the same lock is back
    assert.deepEqual(place(now), place(before_));
    const locked = await M.Student.findById(students.cse[1]._id).lean();
    assert.deepEqual([locked.trust.lockReason, locked.trust.lockedUntil > new Date()], ['Shared a phone', true]);
    assert.deepEqual(now.pushes, ['committed', 'committed']);
    assert.equal((await M.WorkspaceClassDraft.findOne({ classId: cls._id, trackId: { $ne: null }, termId: null }).lean()).grid.find(s => s.day === 'Monday' && s.period === 1).subject, 'CSE III S0');
    invalidateEffectiveCache();
    assert.equal((await getTimetable(cls._id, '2026-12-30')).slots.Monday_1.subject, 'CSE III S0');

    // It can be booked again, and ends like the first time. After a register there is no way back
    const next = await current();
    assert.equal(next.status, 'blocked');
    ok(await as(sudo, 'patch', `/rollovers/${next.trackId}`, { windowStart: '2027-01-04T20:00:00+05:30', minutes: 60 }));
    await openWindow('2027-01-04T20:01:00+05:30');
    await job.run();
    assert.deepEqual([(await current()).status, (await current()).error], ['done', '']);
    assert.deepEqual((await state()).trust.map(t => t[1]), Array(6).fill(100), 'the second switch resets again');
    await M.ClassAttendance.create({ classId: id(cls), className: cls.name, date: new Date(`${START}T00:00:00+05:30`), day: 'Monday', batch: BATCH, departmentCode: 'CSE', sem: 4, year: 2, termId: terms.four, periods: [] });
    const res = await sudoCan(`/rollovers/${next.trackId}/undo`, { reason: 'Again' });
    assert.deepEqual([res.status, res.body.code], [409, 'UNDO_REFUSED']);
    assert.equal((await M.Settings.findOne({ key: 'maintenance' }).lean()).value.active, false);
  });

  it('an undo that is interrupted goes on and ends the same', async () => {
    await book();
    await openWindow();
    await job.run();
    clock.setTime('2027-01-04T07:00:00+05:30');
    const { trackId } = await current();
    ok(await sudoCan(`/rollovers/${trackId}/undo`, { reason: 'Wrong day' }));
    const asked = await dump();
    await job.run();
    const whole = await state();
    assert.equal((await M.TermRollover.findOne({ trackId }).lean()).status, 'undone');
    for (const key of ['undo-trust', 'undo-timetable', 'undo-assignments', 'undo-switch', 'undo-refresh']) {
      await putBack(asked);
      await assert.rejects(switches.run(trackId, { onStep: async k => { if (k === key) throw crash(k); } }), /stopped after/);
      await job.run();
      const done = await M.TermRollover.findOne({ trackId }).lean();
      assert.deepEqual([done.status, done.error], ['undone', ''], key);
      const now = await state();
      // A draft that was put aside twice is one more entry in the list of earlier drafts, not a lost one
      assert.deepEqual({ ...now, copies: 0 }, { ...whole, copies: 0 }, `stopped after ${key}`);
    }
  });

  it('two batches in one window with one push between them: a blocked one does not stop the other', async () => {
    const mec = await college('MEC');
    const senior = await createClass(mec.dept, { name: '24-28 MEC-A', section: 'A', year: 'III', sem: 'V', batch: '2024-2028', timingSetCode: 'SET_2' });
    await M.Term.create([{ batch: '2024-2028', semester: 5, startDate: '2026-06-22', status: 'active' }, { batch: '2024-2028', semester: 6, startDate: START, status: 'planned' }]);
    const six = await M.Term.findOne({ batch: '2024-2028', semester: 6 }).lean();
    await M.SemesterSubjectSet.create({ trackId: 'SET-MEC', regulation: 'R2021', deptId: mec.dept._id, batch: '2024-2028', year: 'III', semester: 'VI', status: 'Locked', termId: six.trackId, classIds: [senior._id], subjects: [{ subjectId: mec.lessons.IV[0].subject._id }] });
    // One push holds the class of CSE and the one of the other batch
    rooms.C101 = id(await M.Room.create({ hallNo: 'C101', name: 'C101', status: 'Available', capacity: 60 }));
    const shared = await M.TimetableCommit.findOne({ classIds: cls._id });
    const row = await M.TimetableCommitClass.findOne({ commitTrackId: shared.trackId }).lean();
    const draft = await M.WorkspaceClassDraft.findOne({ submittedTrackId: shared.trackId }).lean();
    const grid = fullGrid(mec.lessons.IV, 'C101');
    const { _id: r, trackId: rt, ...rowCopy } = row;
    const { _id: d, trackId: dt, ...draftCopy } = draft;
    await M.TimetableCommitClass.collection.insertOne({ ...rowCopy, classId: senior._id, className: senior.name, termId: six.trackId, grid });
    await M.WorkspaceClassDraft.collection.insertOne({ ...draftCopy, trackId: 'DDR-QA', classId: senior._id, className: senior.name, termId: six.trackId, grid });
    await M.TimetableCommit.updateOne({ _id: shared._id }, { $addToSet: { classIds: senior._id }, $set: { termId: null } });

    const both = await as(sudo, 'post', '/rollovers', { batches: [BATCH, '2024-2028'], startDate: START, windowStart: EVENING, minutes: 120 });
    ok(both, 201);
    assert.equal(new Set(both.body.data.map(x => x.windowTrackId)).size, 1);
    // The batch of CSE and IT is not ready
    await M.SemesterSubjectSet.updateOne({ trackId: `SET-${other.name}` }, { $set: { status: 'Draft' } });
    await openWindow();
    await job.run();
    const of = batch => M.TermRollover.findOne({ batch }).lean();
    const [mine, theirs] = [await of(BATCH), await of('2024-2028')];
    assert.deepEqual([mine.status, theirs.status, theirs.error], ['blocked', 'done', '']);
    assert.deepEqual([(await M.Class.findById(cls._id).lean()).sem, (await M.Class.findById(senior._id).lean()).sem], ['III', 'VI']);
    assert.equal((await M.SectionTimetable.findOne({ classId: senior._id }).lean()).slots.Monday_1.subject, 'MEC IV S0');
    assert.equal((await M.SectionTimetable.findOne({ classId: cls._id }).lean()).slots.Monday_1.subject, 'CSE III S0');
    // The push was split: the part that went live, and the part that still waits for its own switch
    const parts = await M.TimetableCommit.find({ classIds: { $in: [cls._id, senior._id] } }).lean();
    assert.deepEqual(parts.map(c => [c.classIds.map(String), c.status.startsWith('deployed')]).sort((x, y) => x[1] - y[1]), [[[id(cls)], false], [[id(senior)], true]]);
    assert.equal((await M.Settings.findOne({ key: 'maintenance' }).lean()).value.active, false);

    // Then its own turn comes
    await M.SemesterSubjectSet.updateMany({}, { $set: { status: 'Locked' } });
    clock.setTime('2027-01-04T09:00:00+05:30');
    ok(await as(sudo, 'patch', `/rollovers/${mine.trackId}`, { windowStart: '2027-01-04T20:00:00+05:30', minutes: 60 }));
    await openWindow('2027-01-04T20:01:00+05:30');
    await job.run();
    assert.deepEqual([(await of(BATCH)).status, (await of(BATCH)).error], ['done', '']);
  });

  it('a teacher in two departments at the same time blocks, and the message names both classes', async () => {
    const teacher = cse.teachers[0];
    const clash = { teacherId: id(teacher), teacherTrackId: teacher.trackId, teacher: teacher.fullName };
    const itPush = await M.TimetableCommit.findOne({ classIds: other._id }).lean();
    const change = doc => doc.grid.map(s => (s.day === 'Monday' && s.period === 1 ? { ...s, ...clash } : s));
    for (const [model, filter] of [[M.TimetableCommitClass, { commitTrackId: itPush.trackId }], [M.WorkspaceClassDraft, { submittedTrackId: itPush.trackId }]]) {
      const doc = await model.findOne(filter).lean();
      await model.updateOne({ _id: doc._id }, { $set: { grid: change(doc) } });
    }
    await book();
    await openWindow();
    await job.run();
    const rollover = await current();
    assert.equal(rollover.status, 'blocked');
    const found = rollover.readiness.classes.flatMap(c => c.problems.map(p => [c.name, p.code, p.message]));
    assert.ok(found.some(([name, code, text]) => name === other.name && code === 'CLASH' && text.includes(teacher.fullName)), JSON.stringify(found));
    assert.equal((await M.Class.findById(cls._id).lean()).sem, 'III');
  });

  it('a window that passes without the switch blocks it, and the reminders go out once', async () => {
    await book();
    clock.setTime('2026-12-28T09:00:00+05:30');
    await job.remind('2026-12-28');
    const sent = await M.Notification?.countDocuments?.() ?? 0;
    await job.remind('2026-12-28');
    assert.equal(await M.Notification?.countDocuments?.() ?? 0, sent);
    clock.setTime('2027-01-04T06:00:00+05:30');
    await maintenance.tick(new Date());
    await job.run();
    assert.match((await current()).error, /passed without the switch/);
  });

  it('a new batch starts its first semester with a switch too', async () => {
    const fresh = await createClass(cse.dept, { name: '26-30 CSE-A', section: 'A', year: 'I', sem: 'I', batch: '2026-2030', timingSetCode: 'SET_1' });
    const [b] = ok(await as(sudo, 'post', '/rollovers', { batches: ['2026-2030'], startDate: START, windowStart: EVENING, minutes: 60 }), 201).data;
    ok(await sudoCan(`/rollovers/${b.trackId}/force`, { reason: 'No timetable yet' }));
    await openWindow();
    await job.run();
    const done = await M.TermRollover.findOne({ trackId: b.trackId }).lean();
    assert.deepEqual([done.status, done.error], ['done', '']);
    assert.equal((await M.Class.findById(fresh._id).lean()).sem, 'I');
    await assert.rejects(assertWritable(fresh._id, START), { code: 'CLASS_NOT_READY' });
  });
});
