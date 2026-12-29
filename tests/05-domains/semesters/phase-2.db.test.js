'use strict';

// Semester change, phase 2: every semester has its own percentage, and a closed one never moves.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('@node-rs/bcrypt');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass } = require('../../_infra/factories');
const M = require('../../../models');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const { standingOf } = require('../../../services/students/standing');
const { semestersOf, writeResults, standingsInTerm } = require('../../../services/terms/results');
const reconcile = require('../../../utils/reconcileAttendance');
const { verifyTeacherAssignment } = require('../../../utils/assignmentAuth');
const { fallingInClass } = require('../../../services/attendanceWarning');
const { registersInWrongSemester } = require('../../../services/dataHealth');
const { getStudentRequestSummary } = require('../../../utils/studentRequestSummary');
const { computeStudentAttendance } = require('../../../utils/attendanceCalculator');
const helpers = require('../../../services/export/builders/helpers');

const PASSWORD = 'TestOnlyPassword123!';
const midnight = ymd => new Date(`${ymd}T00:00:00.000Z`);

describe('Semester change, phase 2', () => {
  let clock; let app; let cse; let cls; let subject; let sudo; let hod; let teacher; let pupil; let student; let three; let four;
  const as = (who, method, path, body) => { const r = request(app)[method](path).set('Authorization', `Bearer ${who.token}`); return body ? r.send(body) : r; };
  /** Two periods of one day, as old data: straight into the collection. */
  const register = (date, term, status, extra = {}) => M.ClassAttendance.collection.insertOne({
    batch: cls.batch, year: term.yearOfStudy, sem: term.semester, termId: term.trackId, classId: cls.trackId, departmentCode: 'CSE', date: midnight(date),
    periods: [{ periodNumbers: [1, 2], subjectTrackId: 'TR-SUB-P2', teacherTrackId: 'T', markedBy: 'QA', markedAt: new Date(), records: [{ studentTrackId: student.trackId, status }] }], createdAt: new Date(), updatedAt: new Date(), ...extra
  });
  const mark = (who, date) => as(who, 'post', '/api/attendance', { classId: String(cls._id), subjectId: String(subject._id), date, periodNumbers: [5], records: [{ studentTrackId: student.trackId, status: 'P' }], topic: 'Test' });
  const onDate = date => M.ClassAttendance.findOne({ classId: cls.trackId, date: midnight(date) }).lean();
  const odFor = dates => reconcile.reconcileOnODApproved({ odRequestId: 'OD-1', studentTrackId: student.trackId, classId: cls.trackId, dates });
  const pctOf = async () => (await standingOf(await M.Student.findById(student._id).lean())).pct;
  const pctIn = async term => (await standingsInTerm([await M.Student.findById(student._id).lean()], await M.Term.findById(term._id).lean())).get(String(student._id)).pct;
  /** The 15 days are over: the results are saved and the semester is closed. */
  const closeThree = async () => {
    await writeResults(three, { final: true });
    await M.Term.updateOne({ _id: three._id }, { $set: { status: 'closed' } });
  };

  before(async () => {
    clock = freezeIST('2027-01-14T10:00:00+05:30');
    await startMongo({ replicaSet: true });
    app = getApp();
  });
  after(async () => { clock.restore(); await stopMongo({ drop: true }); });

  beforeEach(async () => {
    clock.setTime('2027-01-14T10:00:00+05:30');
    await clearDatabase();
    cse = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    await M.Settings.findOneAndUpdate({ key: 'models' }, { $set: { 'value.timetable.attendanceLink': false } }, { upsert: true });
    await M.Settings.findOneAndUpdate({ key: 'academic' }, { $set: { 'value.academicYear': '2026-2027', 'value.minAttendance': 75 } }, { upsert: true });
    // The late marking after the switch opens days of the semester before (phase 5); here only the semester is tested
    await M.Settings.findOneAndUpdate({ key: 'attendance' }, { $set: { 'value.maxBackDays': 30, 'value.backDatedDays': 30 } }, { upsert: true });
    invalidateSettingsCache();
    subject = await M.Subject.create({ name: 'Networks', courseCode: 'CS401', code: 'CS401', shortForm: 'CN', deptCode: 'CSE', deptId: cse._id, trackId: 'TR-SUB-P2' });
    cls = await createClass(cse, { name: '25-29 CSE A', year: 'II', sem: 'IV', batch: '2025-2029' });
    [three, four] = [
      await M.Term.create({ batch: '2025-2029', semester: 3, startDate: '2026-07-06', endDate: '2027-01-03', status: 'correcting', correctionClosesOn: '2027-01-18', minAttendance: 75 }),
      await M.Term.create({ batch: '2025-2029', semester: 4, startDate: '2027-01-04', status: 'active', minAttendance: 75 })
    ];
    sudo = await mintAuthSession('sudo', { fullName: 'QA Sudo', passwordHash: await bcrypt.hash(PASSWORD, 4) });
    hod = await mintAuthSession('hod', { fullName: 'QA HOD', deptId: cse._id, department: 'CSE' });
    teacher = await mintAuthSession('teacher', { fullName: 'QA Teacher', deptId: cse._id });
    pupil = await mintAuthSession('student', { deptId: cse._id, classId: cls._id });
    await M.Student.updateOne({ trackId: pupil.user.trackId }, { $set: { class: cls.name, classId: cls._id, batch: cls.batch, deptCode: 'CSE', deptId: cse._id, mustChangePassword: false } });
    student = await M.Student.findOne({ trackId: pupil.user.trackId }).lean();
  });

  /** Sem III: 1 of 4 days present. Nothing in Sem IV yet. */
  const semThree = async () => {
    await register('2026-08-03', three, 'P');
    await register('2026-10-05', three, 'AB');
    await register('2026-12-30', three, 'AB');
    await register('2027-01-02', three, 'AB');
  };

  it('a new semester shows "No classes yet": no percentage anywhere, and the old one keeps its own', async () => {
    await semThree();
    assert.equal(await pctOf(), null);
    const me = await as(pupil, 'get', '/api/student/me');
    assert.equal(me.status, 200, JSON.stringify(me.body));
    const att = (me.body.data || me.body).attendance;
    assert.deepEqual([att.totalClasses, att.noClasses, att.semester, att.subjects.length, att.academicYears], [0, true, 'Sem IV', 0, []]);
    assert.deepEqual(att.semesters.map(s => [s.label, s.status, s.pct, s.below]), [['Sem IV', 'active', null, false], ['Sem III', 'correcting', 25, true]]);
    const summary = await as(pupil, 'get', '/api/student/attendance/summary');
    assert.equal(summary.status, 200, JSON.stringify(summary.body));
    assert.deepEqual([summary.body.data.tiles.total, summary.body.data.tiles.pct, summary.body.data.academicYear.start, summary.body.data.academicYear.label], [0, null, '2027-01-04', 'Sem IV']);
    assert.deepEqual(summary.body.data.semesters.map(s => [s.label, s.status, s.pct]), [['Sem IV', 'active', null], ['Sem III', 'correcting', 25]]);
    assert.equal((await getStudentRequestSummary(student.trackId)).attendance.overallPercentage, null);
    const list = await as(sudo, 'get', '/api/students?limit=10');
    const row = (list.body.students || list.body.data?.students || list.body.data || list.body).find(s => s.trackId === student.trackId);
    assert.equal(row.attendancePercentage ?? null, null);
  });

  it('Sem III and Sem IV show separate percentages', async () => {
    await semThree();
    await register('2027-01-05', four, 'P');
    assert.deepEqual([await pctOf(), await pctIn(three)], [100, 25]);
    assert.deepEqual((await semestersOf(student)).map(s => [s.semester, s.held, s.present, s.pct]), [[4, 2, 2, 100], [3, 8, 2, 25]]);
  });

  it('an on-duty of Sem III approved on day 10 changes Sem III only, and on day 16 changes nothing', async () => {
    await semThree();
    await register('2027-01-05', four, 'AB');
    assert.deepEqual((await odFor(['2026-10-05'])).frozenDates, []);
    assert.deepEqual([await pctIn(three), await pctOf()], [50, 0]);

    clock.setTime('2027-01-19T10:00:00+05:30');
    assert.deepEqual((await odFor(['2026-12-30'])).frozenDates, ['2026-12-30']);
    assert.equal((await onDate('2026-12-30')).periods[0].records[0].status, 'AB');
    assert.deepEqual([await pctIn(three), await pctOf()], [50, 0]);
  });

  it('a leave across the change counts on both sides by date', async () => {
    await register('2027-01-02', three, 'AB');
    await register('2027-01-04', four, 'AB');
    await reconcile.reconcileOnLeaveApproved({ leaveRequestId: 'L-1', studentTrackId: student.trackId, classId: cls.trackId, dates: ['2027-01-02', '2027-01-04'] });
    const [before, after_] = [await onDate('2027-01-02'), await onDate('2027-01-04')];
    assert.deepEqual([before, after_].map(r => [r.sem, r.periods[0].records[0].reason, r.periods[0].records[0].locked]), [[3, 'leave', true], [4, 'leave', true]]);
    assert.deepEqual([await pctIn(three), await pctOf()], [0, 0]);
  });

  it('a correction of Sem III made after the switch does not appear in Sem IV', async () => {
    await semThree();
    await register('2027-01-05', four, 'P');
    await register('2027-01-06', four, 'AB');
    const send = termId => as(hod, 'post', '/api/controller/defaulters/adjust', { studentTrackIds: [student.trackId], mode: 'delta', deltaPct: 10, reason: 'Medical certificate', termId });
    const old = await send(three.trackId);
    assert.ok(old.status < 300, JSON.stringify(old.body));
    assert.deepEqual([await pctIn(three), await pctOf()], [35, 50]);
    assert.ok((await send(undefined)).status < 300);
    assert.deepEqual([await pctIn(three), await pctOf()], [35, 60]);
    await closeThree();
    assert.equal((await send(three.trackId)).status, 409);
    assert.deepEqual([await pctIn(three), await pctOf()], [35, 60]);
  });

  it('a closed percentage never moves, even when a register is changed behind its back', async () => {
    await semThree();
    await closeThree();
    await M.ClassAttendance.collection.updateMany({ termId: three.trackId }, { $set: { 'periods.0.records.0.status': 'P' } });
    await writeResults(three, { final: true });
    assert.equal(await pctIn(three), 25);
    assert.deepEqual((await semestersOf(student)).map(s => [s.semester, s.pct, s.final]), [[4, null, false], [3, 25, true]]);
  });

  it('a teacher whose assignment has ended can still mark the last days of Sem III, and not Sem IV', async () => {
    await M.Settings.findOneAndUpdate({ key: 'attendance' }, { $set: { 'value.timetableMatch': 'block' } }, { upsert: true });
    invalidateSettingsCache();
    const user = { role: 'teacher', trackId: teacher.user.trackId, _id: teacher.user._id };
    await M.Assignment.create({ teacherId: teacher.user.trackId, teacherTrackId: teacher.user.trackId, classId: String(cls._id), subjectId: String(subject._id), termId: three.trackId, endedAt: new Date('2027-01-03T14:00:00Z') });
    assert.equal((await verifyTeacherAssignment(user, String(cls._id), String(subject._id), {})).allowed, false);
    assert.ok((await verifyTeacherAssignment(user, String(cls._id), String(subject._id), { date: '2027-01-14', periodNumber: 5 })).assignment == null);
    await M.Settings.findOneAndUpdate({ key: 'attendance' }, { $set: { 'value.timetableMatch': 'warn' } });
    invalidateSettingsCache();
    const last = await verifyTeacherAssignment(user, String(cls._id), String(subject._id), { date: '2027-01-02', periodNumber: 5 });
    assert.equal(last.allowed, true);
    assert.equal(last.assignment?.termId, three.trackId);
  });

  it('refuses each closed case with its own code, and saves nothing', async () => {
    const refused = async (date, code) => {
      const res = await mark(sudo, date);
      assert.deepEqual([res.status, res.body.code], [409, code], JSON.stringify(res.body));
      assert.equal(await onDate(date), null);
    };
    await closeThree();
    await refused('2027-01-02', 'TERM_CLOSED');

    await M.ClassTerm.create({ classId: cls._id, termId: four.trackId, attendanceOpen: false });
    await refused('2027-01-13', 'CLASS_NOT_READY');
    await M.ClassTerm.updateOne({ classId: cls._id }, { $set: { attendanceOpen: true } });
    assert.ok((await mark(sudo, '2027-01-13')).status < 300);

    await M.Term.updateOne({ _id: four._id }, { $set: { status: 'scheduled' } });
    await refused('2027-01-14', 'TERM_SWITCH_PENDING');
  });

  it('a bulk delete that reaches into a closed semester is refused, and one that does not works', async () => {
    await semThree();
    await register('2027-01-05', four, 'P');
    await closeThree();
    const clear = (from, to) => as(sudo, 'delete', '/api/attendance/clear', { from, to, password: PASSWORD });
    const res = await clear('2027-01-01', '2027-01-10');
    assert.deepEqual([res.status, await M.ClassAttendance.countDocuments()], [409, 5], JSON.stringify(res.body));
    const later = await clear('2027-01-04', '2027-01-10');
    assert.deepEqual([later.status, await M.ClassAttendance.countDocuments()], [200, 4], JSON.stringify(later.body));
  });

  it('no falling-attendance notice in the first two weeks of a semester', async () => {
    await semThree();
    await register('2027-01-05', four, 'P');
    await register('2027-01-12', four, 'AB');
    assert.deepEqual(await fallingInClass(cls, { today: '2027-01-14' }), []);
    await register('2027-01-20', four, 'AB');
    assert.deepEqual((await fallingInClass(cls, { today: '2027-01-25' })).map(s => [s.before, s.now]), [[100, 33.3]]);
  });

  it('an export of an old semester shows its own numbers', async () => {
    await semThree();
    await register('2027-01-05', four, 'P');
    await computeStudentAttendance(student.trackId);
    const own = { ...student, _trackKey: student.trackId };
    const pctFor = async sem => {
      const { attMap, adjMap } = await helpers.getStudentComplianceMaps([own], sem);
      return helpers.summarizeStudentAttendance(own, attMap.get(student.trackId), adjMap.get(student.trackId) || 0, sem).finalPct;
    };
    assert.deepEqual([await pctFor('III'), await pctFor('IV'), await pctFor('')], [25, 100, 100]);
    await closeThree();
    assert.equal(await pctFor('III'), 25);
    assert.deepEqual(await M.ClassAttendance.countDocuments(await helpers.inSemester({ classId: cls.trackId }, { semester: 'III' })), 4);
    assert.deepEqual(await M.ClassAttendance.countDocuments(await helpers.inSemester({ classId: cls.trackId })), 1);
  });

  it('staff see every semester of a student, and a new regulation reaches the running one only', async () => {
    await semThree();
    await register('2027-01-05', four, 'P');
    const res = await as(sudo, 'get', `/api/students/${student._id}/overview`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.data.attendance.semesters.map(s => [s.semester, s.pct]), [[4, 100], [3, 25]]);
    assert.equal(res.body.data.attendance.byMonth.length, 1);

    await M.Settings.updateOne({ key: 'academic' }, { $set: { 'value.regulationMinAttendance.2025': 85 } });
    invalidateSettingsCache();
    const batch = { batchTrackId: 'TR-BATCH-2529', batch: '2025-2029', currentYear: 'II', currentSem: 'IV' };
    const year = await M.Year.create({ academicYear: '2026-2027', isCurrent: true, batches: [batch] });
    const saved = await as(sudo, 'put', `/api/year/${year._id}`, { batches: [{ ...batch, regulation: '2025' }] });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal((await standingOf(student)).minimum, 85);
    assert.deepEqual((await semestersOf(student)).map(s => [s.semester, s.minimum]), [[4, 85], [3, 75]]);
  });

  it('Data health names the class whose register has another semester than its date', async () => {
    await register('2027-01-02', three, 'P');
    await register('2027-01-05', four, 'P');
    const classes = await M.Class.find().lean();
    assert.deepEqual(await registersInWrongSemester(classes), []);
    await register('2027-01-06', three, 'P');
    const rows = await registersInWrongSemester(classes);
    assert.deepEqual(rows.map(r => [r.title, r.detail]), [['25-29 CSE A', '1 register between 2027-01-06 and 2027-01-06 has another semester than their date.']]);
  });
});
