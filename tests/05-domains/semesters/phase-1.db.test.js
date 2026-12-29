'use strict';

// Semester change, phase 1: every register, correction and timetable has the term of its date.

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass } = require('../../_infra/factories');
const M = require('../../../models');
const { migrateTerms } = require('../../../services/terms/migrate');
const { activeTerm, termOf } = require('../../../services/terms/termOf');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const { todayIST } = require('../../../utils/institutionTime');

const day = n => todayIST(new Date(Date.now() + n * 86400000));
/** The first weekday from this many days on that is not a Sunday. */
const workday = n => (new Date(`${day(n)}T00:00:00Z`).getUTCDay() === 0 ? day(n + 1) : day(n));

describe('Semester change, phase 1', () => {
  let app; let cse; let sudo; let viewer; let subject;
  const as = (who, method, path, body) => { const r = request(app)[method](path).set('Authorization', `Bearer ${who.token}`); return body ? r.send(body) : r; };
  const student = (n, cls) => M.Student.create({
    trackId: `TR-P1-${n}`, fullName: `Student ${n}`, registerNo: `71402500010${n}`, username: `p1_${n}`, password: 'TestOnlyPassword123!',
    class: cls.name, classId: cls._id, deptId: cse._id, deptCode: 'CSE', department: 'CSE', batch: cls.batch
  });
  const register = (cls, date, sem, marks, extra = {}) => M.ClassAttendance.collection.insertOne({
    batch: cls.batch, year: Math.ceil(sem / 2), sem, classId: String(cls.trackId), departmentCode: 'CSE', date: new Date(`${date}T00:00:00.000Z`),
    periods: [{ periodNumbers: [1, 2], subjectTrackId: 'TR-SUB-P1', teacherTrackId: 'T', markedBy: 'QA', markedAt: new Date(), records: Object.entries(marks).map(([studentTrackId, status]) => ({ studentTrackId, status })) }],
    createdAt: new Date(), updatedAt: new Date(), ...extra
  });
  const mark = (cls, date, who) => as(sudo, 'post', '/api/attendance', { classId: String(cls._id), subjectId: String(subject._id), date, periodNumbers: [5], records: [{ studentTrackId: who.trackId, status: 'P' }], topic: 'Test' });
  /** Every document, to show that nothing was written. */
  const everything = async () => {
    const out = {};
    for (const name of ['ClassAttendance', 'AttendanceAdjustment', 'Term', 'TermResult', 'Assignment', 'TimetableVersion', 'StudentAttendance', 'Class', 'Year']) out[name] = await M[name].find().sort({ _id: 1 }).lean();
    return JSON.stringify(out);
  };

  const START_III = day(-150); const START_IV = workday(-20);
  let cls; let other; let s1; let s2; let s3; let year;

  before(async () => {
    await startMongo({ replicaSet: true });
    await clearDatabase();
    app = getApp();
    cse = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    sudo = await mintAuthSession('sudo', { fullName: 'QA Sudo' });
    viewer = await mintAuthSession('teacher', { fullName: 'QA Teacher', deptId: cse._id });
    await M.Settings.findOneAndUpdate({ key: 'models' }, { $set: { 'value.timetable.attendanceLink': false } }, { upsert: true });
    await M.Settings.findOneAndUpdate({ key: 'academic' }, { $set: { 'value.academicYear': `${START_III.slice(0, 4)}-${Number(START_III.slice(0, 4)) + 1}`, 'value.regulationMinAttendance.2025': 80 } }, { upsert: true });
    invalidateSettingsCache();
    subject = await M.Subject.create({ name: 'Networks', courseCode: 'CS401', code: 'CS401', shortForm: 'CN', deptCode: 'CSE', deptId: cse._id, trackId: 'TR-SUB-P1' });
    cls = await createClass(cse, { name: '25-29 CSE A', year: 'II', sem: 'IV', batch: '2025-2029' });
    other = await createClass(cse, { name: '24-28 CSE A', year: 'III', sem: 'VI', batch: '2024-2028' });
    [s1, s2, s3] = await Promise.all([student(1, cls), student(2, cls), student(3, other)]);
    year = await M.Year.create({ academicYear: '2026-2027', isCurrent: true, batches: [{ batchTrackId: 'TR-BATCH-2529', batch: '2025-2029', currentYear: 'II', currentSem: 'IV', regulation: '2025' }] });
  });
  after(async () => { await stopMongo({ drop: true }); });

  it('a batch without terms keeps working as before', async () => {
    const res = await mark(cls, day(0), s1);
    assert.ok(res.status < 300, JSON.stringify(res.body));
    const saved = await M.ClassAttendance.findOne({ classId: cls.trackId }).lean();
    assert.deepEqual([saved.sem, saved.year, saved.termId], [4, 2, null]);
    await M.ClassAttendance.deleteMany({});
  });

  it('a planned date changes nothing for attendance', async () => {
    const term = await M.Term.create({ batch: '2025-2029', semester: 5, startDate: day(-1) });
    assert.deepEqual([term.yearOfStudy, term.academicYear, term.batchTrackId], [3, '2027-2028', 'TR-BATCH-2529']);
    assert.match(term.trackId, /^TRM-\d{2}-\d{6}$/);
    await mark(cls, day(0), s1);
    assert.equal((await M.ClassAttendance.findOne({ classId: cls.trackId }).lean()).sem, 4);
    await Promise.all([M.ClassAttendance.deleteMany({}), M.Term.deleteMany({})]);
  });

  it('the database refuses two running semesters for one batch', async () => {
    await M.Term.init();
    await M.Term.create({ batch: '2020-2024', semester: 1, startDate: '2020-08-01', status: 'active' });
    await assert.rejects(M.Term.create({ batch: '2020-2024', semester: 2, startDate: '2021-01-04', status: 'active' }), { code: 11000 });
    await assert.rejects(M.Term.create({ batch: '2020-24', semester: 1, startDate: '2020-08-01' }), { code: 11000 });
    await M.Term.deleteMany({});
  });

  describe('the semester dates table', () => {
    it('lists each batch up to the next semester', async () => {
      const res = await as(sudo, 'get', '/api/terms/dates');
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.deepEqual(res.body.data.map(b => [b.batch, b.current, b.rows.length]), [['2024-2028', 6, 7], ['2025-2029', 4, 5]]);
    });

    it('saves a date, and refuses one that cannot be right with the reason', async () => {
      const add = (semester, startDate, plannedEnd) => as(sudo, 'post', '/api/terms', { batch: '2025-2029', semester, startDate, ...(plannedEnd ? { plannedEnd } : {}) });
      const saved = await add(3, START_III, day(-30));
      // START_III may be a Sunday on some days of the year; then the table must say so
      if (new Date(`${START_III}T00:00:00Z`).getUTCDay() === 0) {
        assert.match(saved.body.error, /is a Sunday/);
        await M.Term.create({ batch: '2025-2029', semester: 3, startDate: START_III, plannedEnd: day(-30) });
      } else {
        assert.equal(saved.status, 201, JSON.stringify(saved.body));
        assert.equal(saved.body.data.status, 'planned');
        assert.equal((await add(3, START_III)).status, 409);
      }
      const early = await add(4, workday(-40));
      assert.equal(early.status, 400);
      assert.match(early.body.error, /Semester III runs until/);
      assert.match((await add(6, workday(200))).body.error, /Enter the date of semester V first/);
      assert.match((await add(4, '2027-04-04')).body.error, /4 April 2027 is a Sunday\. Choose Monday 5 April 2027 or later\./);
      const four = await add(4, workday(-10));
      assert.equal(four.status, 201, JSON.stringify(four.body));
      const moved = await as(sudo, 'patch', `/api/terms/${four.body.data.trackId}/dates`, { startDate: START_IV });
      assert.equal(moved.status, 200, JSON.stringify(moved.body));
      const term = await M.Term.findOne({ batch: '2025-2029', semester: 4 }).lean();
      assert.deepEqual([term.startDate, term.status, term.history.length], [START_IV, 'planned', 2]);
      assert.equal((await M.Class.findById(cls._id).lean()).sem, 'IV');
    });

    it('is closed to a teacher without the Manage right', async () => {
      assert.equal((await as(viewer, 'get', '/api/terms/dates')).status, 403);
      assert.equal((await as(viewer, 'post', '/api/terms', { batch: '2025-2029', semester: 5, startDate: day(100) })).status, 403);
      assert.equal((await request(app).get('/api/terms')).status, 401);
    });
  });

  describe('the migration', () => {
    before(async () => {
      // Sem III: 3 registers. Sem IV: 2 registers, saved as 5 by the old bug. One is on the last day of Sem III.
      await register(cls, START_III, 3, { [s1.trackId]: 'P', [s2.trackId]: 'AB' });
      await register(cls, day(-60), 3, { [s1.trackId]: 'P', [s2.registerNo]: 'P' });
      await register(cls, todayIST(new Date(Date.parse(START_IV) - 86400000)), 3, { [s1.trackId]: 'AB', [s2.trackId]: 'P', 'TR-GONE': 'P' });
      await register(cls, START_IV, 5, { [s1.trackId]: 'P', [s2.trackId]: 'AB' });
      await register(cls, day(-2), 5, { [s1.trackId]: 'P', [s2.trackId]: 'AB' });
      await M.AttendanceAdjustment.create([
        { studentId: s2._id, studentTrackId: s2.trackId, semester: 1, deltaPct: 5, kind: 'ADMIN_MANUAL', reason: 'Old', appliedBy: 'QA', appliedAt: new Date(`${day(-60)}T06:00:00Z`) },
        { studentId: s2._id, studentTrackId: s2.trackId, semester: 1, deltaPct: 2, kind: 'ADMIN_MANUAL', reason: 'New', appliedBy: 'QA', appliedAt: new Date(`${day(-3)}T06:00:00Z`) }
      ]);
      await M.Assignment.create({ teacherId: 'T', classId: String(cls._id), subjectId: 'S' });
      await M.TimetableVersion.create([
        { classId: cls._id, type: 'production', version: 1, effectiveDateKey: day(-140) },
        { classId: cls._id, type: 'production', version: 2, effectiveDateKey: START_IV }
      ]);
    });

    it('stops without a date it needs, and writes nothing', async () => {
      const copy = await everything();
      const report = await migrateTerms({ apply: true, backup: () => assert.fail('no backup without a write') });
      assert.equal(report.applied, false);
      assert.ok(report.problems.some(p => /2024-2028: The start date of semester VI is missing/.test(p)), report.problems.join('\n'));
      assert.equal(await everything(), copy);
    });

    it('stops when a register is older than the first date known', async () => {
      await M.Term.create({ batch: '2024-2028', semester: 6, startDate: START_IV });
      await register(other, day(-100), 5, { [s3.trackId]: 'P' });
      const report = await migrateTerms();
      assert.ok(report.problems.some(p => /2024-2028: 1 registers are older than .* Enter the start date of semester V\./.test(p)), report.problems.join('\n'));
      // The dates of the academic year count too
      await M.Year.updateOne({ _id: year._id }, { $set: { semesterDates: [{ year: 'III', semester: 'V', startDate: new Date(`${day(-150)}T00:00:00Z`) }] } });
    });

    it('the dry run shows equal totals and writes nothing', async () => {
      const copy = await everything();
      const report = await migrateTerms();
      assert.deepEqual(report.problems, []);
      const row = report.batches.find(b => b.batch === '2025-2029');
      assert.deepEqual(row.before, { registers: 5, held: 22, present: 14 });
      assert.deepEqual(row.after, row.before);
      assert.deepEqual(row.terms.map(t => [t.semester, t.status, t.registers, t.repaired]), [[3, 'closed', 3, 0], [4, 'active', 2, 2]]);
      assert.deepEqual(row.changed.map(c => [c.name, c.after]).sort(), [['Student 1', 100], ['Student 2', 2]]);
      assert.equal(await everything(), copy);
    });

    it('gives every record its term, repairs Sem IV saved as 5, and keeps the totals', async () => {
      let backups = 0;
      const report = await migrateTerms({ apply: true, backup: async () => { backups += 1; } });
      assert.deepEqual([report.applied, report.ok, backups], [true, true, 1], report.problems.join('\n'));
      assert.equal(await M.ClassAttendance.countDocuments({ termId: null }), 0);
      const [three, four] = await M.Term.find({ batch: '2025-2029' }).sort({ semester: 1 }).lean();
      assert.deepEqual([three.status, three.endDate, four.status, four.endDate], ['closed', todayIST(new Date(Date.parse(START_IV) - 86400000)), 'active', '']);
      assert.deepEqual([four.regulation, four.minAttendance], ['2025', 80]);
      const saved = await M.ClassAttendance.find({ classId: cls.trackId }).sort({ date: 1 }).lean();
      assert.deepEqual(saved.map(r => [r.sem, r.year, r.termId]), [...Array(3).fill([3, 2, three.trackId]), ...Array(2).fill([4, 2, four.trackId])]);
      const fixes = await M.AttendanceAdjustment.find({ studentId: s2._id }).sort({ appliedAt: 1 }).lean();
      assert.deepEqual(fixes.map(f => [f.semester, f.termId]), [[3, three.trackId], [4, four.trackId]]);
      assert.equal((await M.Assignment.findOne().lean()).termId, four.trackId);
      assert.deepEqual((await M.TimetableVersion.find().sort({ version: 1 }).lean()).map(v => v.termId), [three.trackId, four.trackId]);
    });

    it('writes the final result of a closed term, corrections of that term included', async () => {
      const [three] = await M.Term.find({ batch: '2025-2029', semester: 3 }).lean();
      const results = await M.TermResult.find({ termId: three.trackId }).sort({ studentTrackId: 1 }).lean();
      assert.deepEqual(results.map(r => [r.studentTrackId, r.held, r.present, r.correction, r.pct, r.minimum, r.final]), [
        [s1.trackId, 6, 4, 0, 66.7, 80, true],
        [s2.trackId, 6, 4, 5, 71.7, 80, true]
      ]);
      assert.deepEqual(results[0].subjects.map(s => [s.subjectTrackId, s.held, s.present]), [['TR-SUB-P1', 6, 4]]);
    });

    it('changes nothing when it runs again', async () => {
      // The totals are counted again; the rows inside them get new ids
      const clean = text => text.replace(/"updatedAt":"[^"]*"/g, '').replace(/,"_id":"\w+"\}/g, '}');
      const copy = clean(await everything());
      const report = await migrateTerms({ apply: true });
      assert.equal(report.ok, true, report.problems.join('\n'));
      assert.equal(clean(await everything()), copy);
    });
  });

  describe('a batch with terms', () => {
    // A closed semester is refused (phase 2): these are its 15 correction days
    before(() => M.Term.updateOne({ batch: '2025-2029', semester: 3 }, { $set: { status: 'correcting', correctionClosesOn: day(5) } }));

    it('saves the semester of the class date, whatever day it is typed in', async () => {
      const last = todayIST(new Date(Date.parse(START_IV) - 2 * 86400000));
      for (const [date, sem] of [[last, 3], [day(0), 4]]) {
        const res = await mark(cls, date, s1);
        assert.ok(res.status < 300, `${date}: ${JSON.stringify(res.body)}`);
        const saved = await M.ClassAttendance.findOne({ classId: cls.trackId, date: new Date(`${date}T00:00:00.000Z`) }).lean();
        assert.deepEqual([saved.sem, saved.termId], [sem, (await termOf(String(cls._id), date)).trackId]);
      }
      assert.equal((await activeTerm(cls.trackId)).semester, 4);
    });

    it('refuses a day that no term covers, and saves nothing', async () => {
      const res = await mark(cls, day(-151), s1);
      assert.equal(res.status, 409, JSON.stringify(res.body));
      assert.equal(res.body.code, 'TERM_MISSING');
      assert.equal(await M.ClassAttendance.countDocuments({ date: new Date(`${day(-151)}T00:00:00.000Z`) }), 0);
    });

    it('the model itself adds the term, and refuses a register without one', async () => {
      const doc = date => ({ batch: cls.batch, year: 1, sem: 1, classId: cls.trackId, departmentCode: 'CSE', date: new Date(`${date}T00:00:00.000Z`), periods: [] });
      const saved = await M.ClassAttendance.create(doc(day(-90)));
      assert.deepEqual([saved.sem, saved.year], [3, 2]);
      assert.ok(saved.termId);
      await assert.rejects(M.ClassAttendance.create(doc(day(-151))), { code: 'TERM_MISSING' });
    });

    it('a date that already counts registers cannot be changed here', async () => {
      const term = await activeTerm(cls.trackId);
      const res = await as(sudo, 'patch', `/api/terms/${term.trackId}/dates`, { startDate: workday(-5) });
      assert.deepEqual([res.status, res.body.code], [409, 'TERM_IN_USE']);
    });
  });
});
