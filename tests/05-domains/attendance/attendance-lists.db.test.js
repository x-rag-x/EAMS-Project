'use strict';

// BUG-029: Admin > Attendance, "By Student" and "By Department", and one percentage for a student on every page.

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { freezeIST } = require('../../_infra/clock');
const { createDepartment, createClass } = require('../../_infra/factories');
const M = require('../../../models');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');

const NOW = '2026-12-21T10:00:00+05:30'; // a Monday in the academic year 2026-2027
const at = (ymd) => new Date(`${ymd}T00:00:00+05:30`);

describe('BUG-029: attendance lists of Admin', () => {
  let clock; let app; let cse; let ece; let mech; let A; let B; let C; let empty; let sudo; let hod; let deptAdmin; let teacher; let asha;
  const get = (who, path) => request(app).get(path).set('Authorization', `Bearer ${who.token}`);
  const data = async (who, path) => { const r = await get(who, path); assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`); return r.body.data; };
  const students = (query = '', who = sudo) => data(who, `/api/attendance-lists/students?${query}`);
  const departments = (query = '', who = sudo) => data(who, `/api/attendance-lists/departments?${query}`);

  /** `absent`: the students of the class who were not there. */
  const register = (cls, ymd, periods) => M.ClassAttendance.create({
    classId: String(cls._id), className: cls.name, date: at(ymd), departmentCode: cls.deptCode, sem: 3, year: 2, batch: cls.batch,
    periods: periods.map(({ numbers, list, absent = [] }) => ({
      periodNumbers: numbers, subject: 'Maths', subjectTrackId: 'TR-SUB-1', teacherTrackId: 'TR-TCH-1', markedBy: 'TR-TCH-1', markedAt: at(ymd), records: list.map((s) => ({ studentTrackId: s.trackId, status: absent.includes(s) ? 'AB' : 'P' })),
    })),
  });
  const people = (cls, dept, n, from, extra = {}) => M.Student.insertMany(Array.from({ length: n }, (_, i) => ({
    fullName: `${cls.name} Student ${String(i + 1).padStart(2, '0')}`, registerNo: String(from + i), rollNo: `R${from + i}`, trackId: `TR-STU-${from + i}`, username: `u${from + i}`,
    password: 'x'.repeat(60), email: `u${from + i}@test.local`, classId: String(cls._id), class: cls.name, deptId: dept._id, department: dept.name, status: 'active', ...extra,
  })));

  before(async () => {
    await startMongo({ replicaSet: true });
    await clearDatabase();
    // The database has the real date, and would throw away the sign-ins of this day once it has passed
    await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });
    clock = freezeIST(NOW);
    app = getApp();
    [cse, ece, mech] = await Promise.all([['CSE', 'Computer Science'], ['ECE', 'Electronics'], ['MECH', 'Mechanical']].map(([code, name]) => createDepartment({ code, name })));
    [A, B, C, empty] = await Promise.all([createClass(cse, { name: 'II CSE A' }), createClass(cse, { name: 'II CSE B' }), createClass(ece, { name: 'II ECE A' }), createClass(mech, { name: 'II MECH A' })]);
    await M.Settings.updateOne({ key: 'academic' }, { $set: { value: { academicYear: '2026-2027', academicYearStart: '06-01', minAttendance: 80, regulationMinAttendance: { R21: 60 } } } }, { upsert: true });
    invalidateSettingsCache('academic');
    await M.Year.create({ academicYear: '2026-2027', isCurrent: true, batches: [{ batchTrackId: 'B22', batch: '2022-2026', currentYear: 'IV', currentSem: 'VII', regulation: 'R21' }] });
    sudo = await mintAuthSession('sudo', { fullName: 'QA Sudo' });
    hod = await mintAuthSession('hod', { deptId: cse._id, deptCode: 'CSE', deptName: 'Computer Science', fullName: 'QA Hod' });
    teacher = await mintAuthSession('teacher', { deptId: cse._id, fullName: 'QA Teacher' });
    deptAdmin = await mintAuthSession('admin', {
      deptId: cse._id, fullName: 'QA Dept Admin',
      pageRights: { accessRole: 'superAdmin', version: 1, grants: [{ page: 'admin', module: '*', accessRole: 'superAdmin', scope: 'department', deptId: String(cse._id), actions: ['view', 'export'], enabled: true }] },
    });
    asha = await mintAuthSession('student', { deptId: cse._id, classId: A._id, className: A.name, fullName: 'Asha Kumar', rollNo: 'R1', registerNo: '1000', extra: { mustChangePassword: false } });

    const inA = [asha.user, ...(await people(A, cse, 59, 1001))];
    const inB = await people(B, cse, 10, 2001);
    const inC = await people(C, ece, 5, 3001, { batch: '2022-2026' });
    await people(empty, mech, 3, 4001);
    const [a1, a2] = [inA[1], inA[2]];
    // Class A: ten periods over two days, one of them a lab of three. Asha misses 3 of 10, the second student 5
    await register(A, '2026-12-14', [{ numbers: [1], list: inA, absent: [asha.user, a1] }, { numbers: [2], list: inA, absent: [asha.user, a1] }, { numbers: [3, 4, 5], list: inA, absent: [a1] }]);
    await register(A, '2026-12-15', [{ numbers: [1], list: inA, absent: [asha.user] }, { numbers: [2], list: inA }, { numbers: [3], list: inA }]);
    // One combined hour of A and B: one register per class, each with its own students. A2 is absent
    await register(A, '2026-12-16', [{ numbers: [1], list: inA, absent: [a2] }]);
    await register(B, '2026-12-16', [{ numbers: [1], list: inB }]);
    // Class A on a third day: Asha is there; two batches of a lab share the period
    await register(A, '2026-12-17', [{ numbers: [6], list: inA.slice(0, 30) }, { numbers: [6], list: inA.slice(30) }]);
    // Class C: 2 of 3, with a minimum of 60 in its regulation
    await register(C, '2026-12-15', [{ numbers: [1], list: inC }, { numbers: [2], list: inC }, { numbers: [3], list: inC, absent: inC }]);
    // Not counted: last year, and today
    await register(A, '2026-03-02', [{ numbers: [1, 2, 3, 4], list: inA, absent: inA }]);
    await register(A, '2026-12-21', [{ numbers: [1], list: inA, absent: inA }]);
    // The totals of all years, as the marking keeps them: they must not be shown anywhere as the percentage of today
    await M.StudentAttendance.create({ studentTrackId: asha.user.trackId, classId: String(A._id), departmentCode: 'CSE', batch: A.batch, records: [{ sem: 3, subjectTrackId: 'TR-SUB-1', classesHeld: 40, classesAttended: 10, updatedAt: at('2026-12-17') }] });
    await M.AttendanceAdjustment.create([
      { studentId: asha.user._id, studentTrackId: asha.user.trackId, deltaPct: 2, semester: 3, appliedBy: 'TR-HOD-1', kind: 'ADMIN_MANUAL', reason: 'Checked by hand', appliedAt: at('2026-12-18') },
      { studentId: asha.user._id, studentTrackId: asha.user.trackId, deltaPct: 9, semester: 2, appliedBy: 'TR-HOD-1', kind: 'ADMIN_MANUAL', reason: 'Last year', appliedAt: at('2026-02-18') },
    ]);
  });
  after(async () => { if (clock) clock.restore(); await stopMongo({ drop: true }); });

  it('lists every student in pages, with the totals of all of them', async () => {
    const first = await students();
    assert.deepEqual([first.rows.length, first.page, first.pages, first.totals.students, first.totals.marked], [50, 1, 2, 78, 75]);
    const second = await students('page=2');
    assert.equal(second.rows.length, 28);
    assert.deepEqual(second.totals, first.totals, 'the totals do not depend on the page');
    assert.equal(new Set([...first.rows, ...second.rows].map((r) => r.registerNo)).size, 78);
    const all = [...first.rows, ...second.rows];
    assert.equal(first.totals.held, all.reduce((n, r) => n + r.held, 0));
    assert.equal(first.totals.present, all.reduce((n, r) => n + r.present, 0));
    assert.equal(first.totals.below, all.filter((r) => r.below).length);
    assert.equal((await students('page=9')).page, 2, 'a page after the last one is the last one');
  });

  it('counts a lab of three periods as three, and adds the corrections of this year only', async () => {
    const [row] = (await students('q=asha')).rows;
    // 5 + 3 + 1 + 1 = 10 periods, 3 missed, +2
    assert.deepEqual([row.registerNo, row.className, row.held, row.present, row.correction, row.pct, row.minimum, row.below], ['1000', 'II CSE A', 10, 7, 2, 72, 80, true]);
  });

  it('finds by name and by register number, and filters by department and class', async () => {
    assert.deepEqual((await students('q=2003')).rows.map((r) => r.registerNo), ['2003']);
    assert.equal((await students('q=.*')).totals.students, 0, 'the search is text, not a pattern');
    assert.equal((await students(`deptId=${cse._id}`)).totals.students, 70);
    assert.equal((await students(`classId=${B._id}`)).totals.students, 10);
  });

  it('takes the minimum from Settings, also the one of the regulation', async () => {
    const below = await students('below=1');
    assert.deepEqual(below.rows.map((r) => [r.name.startsWith('Asha'), r.registerNo, r.pct]), [[true, '1000', 72], [false, '1001', 50]]);
    assert.equal(below.minimum, 80);
    const c = await students(`classId=${C._id}`);
    assert.deepEqual([c.rows[0].pct, c.rows[0].minimum, c.rows[0].below], [66.7, 60, false], '66.7% is enough for R21');
  });

  it('shows no number for a class without a register', async () => {
    const list = await students(`classId=${empty._id}`);
    assert.deepEqual(list.rows.map((r) => [r.held, r.pct, r.below]), [[0, null, false], [0, null, false], [0, null, false]]);
    assert.deepEqual([list.totals.pct, list.totals.below], [null, 0]);
    const last = await students('sortBy=pct&sortDir=asc&page=2');
    assert.equal(last.rows.at(-1).pct, null, 'they come last, not first');
  });

  it('counts a chosen range of days without the corrections of the year', async () => {
    const [row] = (await students('q=asha&from=2026-12-15&to=2026-12-16')).rows;
    assert.deepEqual([row.held, row.present, row.correction, row.pct], [4, 3, 0, 75]);
    const [today] = (await students('q=asha&from=2026-12-17&to=2026-12-31')).rows;
    assert.equal(today.held, 1, 'today is still in progress');
  });

  it('by department: periods are those of the classes, one combined hour counts for each class', async () => {
    const list = await departments();
    assert.deepEqual(list.rows.map((r) => [r.code, r.classes, r.students, r.periods, r.pct, r.below]), [
      ['CSE', 2, 70, 11, list.rows[0].pct, 2], ['ECE', 1, 5, 3, 66.7, 0], ['MECH', 1, 3, 0, null, 0],
    ]);
    const cseOnly = await students(`deptId=${cse._id}`);
    assert.equal(list.rows[0].pct, cseOnly.totals.pct, 'the same as the total of By Student');
    assert.deepEqual([list.totals.classes, list.totals.students, list.totals.periods, list.totals.below], [4, 78, 14, 2]);
  });

  it('shows one student with the same percentage on the Admin, HOD and student pages', async () => {
    const track = asha.user.trackId;
    const deep = async (who, path) => { const r = await get(who, path); assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`); return r.body; };
    /** The one row or object of this student anywhere in an answer. */
    const own = (x) => { if (!x || typeof x !== 'object') return null; if ([x.trackId, x.studentTrackId].includes(track)) return x; for (const v of Object.values(x)) { const hit = own(v); if (hit) return hit; } return null; };
    const shortage = own(await deep(hod, '/api/controller/defaulters'));
    const seen = {
      byStudent: (await students('q=asha')).rows[0].pct,
      adminList: own(await deep(sudo, '/api/students?q=Asha')).attendancePercentage,
      hodList: own(await deep(hod, '/api/controller/students?search=Asha')).attendancePct,
      record: (await deep(hod, `/api/controller/students/${track}/record`)).stats.overallPct,
      shortage: shortage.pct,
      exam: own(await deep(hod, '/api/controller/exam-eligibility')).pct,
      summary: (await deep(asha, '/api/student/attendance/summary')).data.tiles.pct,
      dashboard: (await deep(asha, '/api/student/dashboard')).data.tiles.attendance.pct,
      me: (await deep(asha, '/api/student/me')).attendance.overall,
    };
    assert.deepEqual(Object.values(seen), Object.values(seen).map(() => 72), JSON.stringify(seen));
    assert.equal(shortage.threshold, 80);
  });

  it('keeps everybody inside their own department, and others out', async () => {
    assert.equal((await students('', deptAdmin)).totals.students, 70);
    assert.equal((await students(`deptId=${ece._id}`, deptAdmin)).totals.students, 0);
    assert.deepEqual((await departments(`deptId=${ece._id}`, deptAdmin)).rows, []);
    assert.deepEqual((await departments('', deptAdmin)).rows.map((r) => r.code), ['CSE']);
    for (const path of ['students', 'departments', 'export?view=students']) {
      assert.equal((await get(teacher, `/api/attendance-lists/${path}`)).status, 403, path);
      assert.equal((await get(asha, `/api/attendance-lists/${path}`)).status, 403, path);
      assert.equal((await request(app).get(`/api/attendance-lists/${path}`)).status, 401, path);
    }
  });

  it('refuses filters that make no sense', async () => {
    for (const q of ['from=2026-12-20&to=2026-12-10', 'from=2026-02-31', 'deptId=abc', 'page=0', 'sortBy=password', 'q[$ne]=x', 'limit=5000']) {
      assert.equal((await get(sudo, `/api/attendance-lists/students?${q}`)).status, 400, q);
    }
  });

  it('exports all rows of the filters to Excel, not only the page', async () => {
    const file = async (query, who = sudo) => {
      const r = await get(who, `/api/attendance-lists/export?${query}`).buffer(true).parse((res, done) => { const parts = []; res.on('data', (p) => parts.push(p)); res.on('end', () => done(null, Buffer.concat(parts))); });
      assert.equal(r.status, 200);
      assert.match(r.headers['content-disposition'], /attendance-by-(student|department)-2026-12-21\.xlsx/);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(r.body);
      return book.worksheets[0].getSheetValues().slice(1).map((row) => row.slice(1));
    };
    const all = await file('view=students');
    assert.equal(all.length, 5 + 78);
    const short = await file(`view=students&below=1&deptId=${cse._id}`);
    assert.match(short[2][0], /department CSE, below the minimum/);
    assert.deepEqual(short.slice(5).map((r) => [r[0], r[4], r[5], r[6], r[7], r[8], r[9]]), [['1000', 10, 7, 72, 2, 80, 'Yes'], ['1001', 10, 5, 50, '—', 80, 'Yes']]);
    const none = await file(`view=students&classId=${empty._id}`);
    assert.deepEqual(none[5].slice(4, 7), ['—', '—', '—']);
    assert.deepEqual((await file('view=departments')).slice(5).map((r) => [r[0], r[4]]), [['CSE', 11], ['ECE', 3], ['MECH', '—']]);
    assert.equal((await file('view=students', deptAdmin)).length, 5 + 70);
    assert.ok(await M.Log.findOne({ action: 'Attendance List Exported' }).lean(), 'the export is in the log');
  });

  it('follows a new minimum in Settings at once', async () => {
    const put = await request(app).put('/api/settings/academic').set('Authorization', `Bearer ${sudo.token}`).send({ value: { minAttendance: 70 } });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.deepEqual((await students('below=1')).rows.map((r) => r.registerNo), ['1001']);
    assert.equal((await get(hod, '/api/controller/defaulters')).body.threshold, 70);
  });

  it('keeps the sums of a month for many students, and drops them as soon as a register changes', async () => {
    const { sumsByRef } = require('../../../utils/registerSums');
    const many = [asha.user.trackId, ...Array.from({ length: 300 }, (_, i) => `NOBODY-${i}`)];
    const sum = async () => { const { held, present } = (await sumsByRef(M.ClassAttendance, { from: '2026-06-01', to: '2026-12-20', ids: many })).get(asha.user.trackId); return [held, present]; };
    const few = async () => { const { held, present } = (await sumsByRef(M.ClassAttendance, { from: '2026-06-01', to: '2026-12-20', ids: many.slice(0, 5) })).get(asha.user.trackId); return [held, present]; };
    const day = { classId: String(A._id), date: at('2026-12-16') };
    assert.deepEqual([await sum(), await few()], [[10, 7], [10, 7]]);
    const mark = (status) => ({ $set: { 'periods.0.records.0.status': status } });
    await M.ClassAttendance.updateOne(day, mark('AB'));
    assert.deepEqual([await sum(), await few()], [[10, 6], [10, 6]], 'updateOne');
    await M.ClassAttendance.findOneAndUpdate(day, mark('P'));
    assert.deepEqual(await sum(), [10, 7], 'findOneAndUpdate');
    const doc = await M.ClassAttendance.findOne(day);
    doc.periods[0].records[0].status = 'AB';
    await doc.save();
    assert.deepEqual(await sum(), [10, 6], 'save');
    await M.ClassAttendance.deleteOne({ _id: doc._id });
    assert.deepEqual([await sum(), await few()], [[9, 6], [9, 6]], 'deleteOne');
  });

  it('HOD pages: no letter and no band without marks, and the limits of the list are the own minimum', async () => {
    const [fresh] = await people(await createClass(cse, { name: 'II CSE N' }), cse, 1, 5001);
    const letter = (s) => request(app).post('/api/controller/students/warning-letter').set('Authorization', `Bearer ${hod.token}`).send({ studentTrackId: s.trackId });
    const none = await letter(fresh);
    assert.deepEqual([none.status, none.body.error], [400, 'No attendance has been marked for this student yet.']);
    const record = await get(hod, `/api/controller/students/${fresh.trackId}/record`);
    assert.equal(record.status, 200, JSON.stringify(record.body));
    assert.deepEqual([record.body.stats.overallPct, record.body.math.defaulterBand], [null, null]);
    const made = await letter(asha.user);
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const list = await get(hod, '/api/controller/students?search=Asha');
    assert.equal(list.status, 200, JSON.stringify(list.body));
    const row = list.body.items.find((r) => r.trackId === asha.user.trackId);
    assert.deepEqual([made.body.letter.attendance.percentage, row.attendancePct], [row.attendancePct, row.attendancePct]);
    assert.equal(made.body.letter.attendance.minRequired, row.minimum);
    assert.ok(row.condonationMin < row.minimum);
  });
});
