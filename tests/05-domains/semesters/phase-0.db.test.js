'use strict';

// Semester change, phase 0: the bugs that mix or lose semesters today.

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass } = require('../../_infra/factories');
const M = require('../../../models');
const { getTimetable, invalidateEffectiveCache } = require('../../../services/timetableEffective');
const { getNextAcademicRequestId } = require('../../../utils/requestIds');
const helpers = require('../../../services/export/builders/helpers');

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];

describe('Semester change, phase 0', () => {
  let app; let cse; let sudo; let principal; const classes = {}; const students = {};
  const send = (method, path, body, who = sudo) => request(app)[method](path).set('Authorization', `Bearer ${who.token}`).send(body);

  before(async () => {
    await startMongo({ replicaSet: true });
    await clearDatabase();
    app = getApp();
    cse = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    sudo = await mintAuthSession('sudo', { fullName: 'QA Sudo' });
    principal = await mintAuthSession('principal', { fullName: 'QA Principal' });
    for (const [i, sem] of ROMAN.entries()) {
      classes[sem] = await createClass(cse, { name: `SEM ${sem} A`, year: ROMAN[Math.floor(i / 2)], sem, batch: `${2026 - Math.floor(i / 2)}-${2030 - Math.floor(i / 2)}` });
      students[sem] = await M.Student.create({
        trackId: `TR-S-${sem}`, fullName: `Student ${sem}`, registerNo: `71402500000${i}`, username: `sem_${i}`, password: 'TestOnlyPassword123!',
        class: classes[sem].name, classId: classes[sem]._id, deptId: cse._id, deptCode: 'CSE', department: 'CSE', batch: classes[sem].batch
      });
    }
  });
  after(async () => { await stopMongo({ drop: true }); });

  it('bug 1: a register is saved with the semester of its class, I to VIII', async () => {
    await M.Settings.findOneAndUpdate({ key: 'models' }, { $set: { 'value.timetable.attendanceLink': false } }, { upsert: true });
    require('../../../utils/settingsCache').invalidateSettingsCache('models');
    const subject = await M.Subject.create({ name: 'Networks', courseCode: 'CS401', code: 'CS401', shortForm: 'CN', deptCode: 'CSE', deptId: cse._id, trackId: 'TR-SUB-CN' });
    for (const [i, sem] of ROMAN.entries()) {
      const res = await send('post', '/api/attendance', {
        classId: String(classes[sem]._id), subjectId: String(subject._id), date: new Date(Date.now() + 19800000).toISOString().slice(0, 10), periodNumbers: [1],
        records: [{ studentTrackId: students[sem].trackId, status: 'P' }], topic: 'Test'
      });
      assert.ok(res.status < 300, `${sem}: ${res.status} ${JSON.stringify(res.body)}`);
      const register = await M.ClassAttendance.findOne({ 'periods.records.studentTrackId': students[sem].trackId }).lean();
      assert.equal(register.sem, i + 1, sem);
    }
  });

  it('bug 2: a date shows the timetable that was in force on it', async () => {
    const cls = classes.III;
    const slots = subject => ({ Monday_1: { subject, day: 'Monday', period: 1 } });
    await M.SectionTimetable.create({ classId: cls._id, className: cls.name, deptId: cse._id, headVersion: 4, slots: slots('FOUR') });
    await M.TimetableVersion.create([
      { version: 1, effectiveDateKey: '', subject: 'ONE' },
      { version: 2, effectiveDateKey: '2026-08-03', subject: 'TWO' },
      { version: 3, effectiveDateKey: '2026-10-05', subject: 'THREE' },
      { version: 4, effectiveDateKey: '2027-01-04', subject: 'FOUR' }
    ].map(({ subject, ...v }) => ({ ...v, type: 'production', classId: cls._id, status: 'published', snapshot: { slots: slots(subject) } })));
    await M.TimetableCommit.create({ trackId: 'TTC-27-000001', seq: 1, type: 'workspace', message: 'Sem IV', status: 'deployed', classIds: [cls._id], committedAt: new Date('2026-12-20'), effectiveDate: new Date('2027-01-04'), effectiveDateKey: '2027-01-04' });
    const on = async date => {
      invalidateEffectiveCache();
      return (await getTimetable(cls._id, date, { now: new Date('2027-01-10T10:00:00+05:30') })).slots.Monday_1.subject;
    };
    assert.deepEqual(
      [await on('2026-07-01'), await on('2026-08-03'), await on('2026-10-04'), await on('2026-10-05'), await on('2027-01-03'), await on('2027-01-04')],
      ['ONE', 'TWO', 'TWO', 'THREE', 'THREE', 'FOUR']
    );
  });

  describe('bug 3: the semester filter of the exports', () => {
    const totals = { overallPercentage: 60, records: [{ subjectTrackId: 'A', sem: 3, classesHeld: 10, classesAttended: 9 }, { subjectTrackId: 'B', sem: 4, classesHeld: 10, classesAttended: 3 }] };

    it('counts the subjects of the semester, whichever way it is written', () => {
      for (const sem of ['III', 3, '3', 'Sem III']) {
        const sum = helpers.summarizeStudentAttendance({}, totals, 0, sem);
        assert.deepEqual([sum.held, sum.attended, sum.finalPct], [10, 9, 90], String(sem));
      }
      assert.equal(helpers.summarizeStudentAttendance({}, totals, 0, 'IV').finalPct, 30);
      assert.equal(helpers.summarizeStudentAttendance({}, totals, 0, '').finalPct, 60);
      assert.equal(helpers.summarizeStudentAttendance({}, totals, 0, 'all').finalPct, 60);
    });

    it('does not show the overall percentage as the percentage of a semester without classes', () => {
      const sum = helpers.summarizeStudentAttendance({}, totals, 0, 'V');
      assert.deepEqual([sum.held, sum.finalPct, sum.noClasses], [0, 0, true]);
    });

    it('finds the classes of the semester', async () => {
      for (const semester of ['III', '3', 3]) {
        const found = await helpers.resolveScopedClasses({ semester });
        assert.deepEqual(found.classes.map(c => c.name), ['SEM III A'], String(semester));
      }
    });

    it('takes the corrections of the semester', async () => {
      await M.AttendanceAdjustment.create([[3, 2], [4, 7]].map(([semester, deltaPct]) => ({ studentId: students.III._id, studentTrackId: 'TR-S-III', semester, deltaPct, kind: 'ADMIN_MANUAL', reason: 'Test', appliedBy: 'QA' })));
      const { adjMap } = await helpers.getStudentComplianceMaps([{ _trackKey: 'TR-S-III' }], 'III');
      assert.equal(adjMap.get('TR-S-III'), 2);
      await M.AttendanceAdjustment.deleteMany({});
    });
  });

  it('bug 4: an HOD correction is saved with the semester of the class', async () => {
    const day = new Date(Date.now() - 3 * 86400000);
    const year = Number(new Date(day.getTime() + 19800000).toISOString().slice(0, 4)) - (day.getMonth() < 5 ? 1 : 0);
    await M.Settings.findOneAndUpdate({ key: 'academic' }, { $set: { 'value.academicYear': `${year}-${year + 1}` } }, { upsert: true });
    require('../../../utils/settingsCache').invalidateSettingsCache('academic');
    await M.ClassAttendance.create({
      batch: classes.VI.batch, year: 3, sem: 6, classId: String(classes.VI._id), departmentCode: 'CSE', date: day,
      periods: [1, 2].map(n => ({ periodNumbers: [n], subjectTrackId: 'S', teacherTrackId: 'T', markedBy: 'QA', markedAt: day, records: [{ studentTrackId: 'TR-S-VI', status: n === 1 ? 'P' : 'AB' }] }))
    });
    const res = await send('post', '/api/controller/defaulters/adjust', { studentTrackIds: ['TR-S-VI'], mode: 'target', targetPct: 75, reason: 'Medical reasons' }, principal);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const saved = await M.AttendanceAdjustment.findOne({ studentTrackId: 'TR-S-VI' }).lean();
    assert.equal(saved && saved.semester, 6, JSON.stringify(res.body));
  });

  describe('bug 5: trust corrections take the semester from the class', () => {
    const decide = async (n, student) => {
      const dispute = await M.TrustDispute.create({ disputeTrackId: `DSP-26-00000${n}`, studentId: student._id, studentTrackId: student.trackId, deptId: cse._id, classId: student.classId, reason: 'I was in class', studentReason: 'I was in class', status: 'PENDING_ADMIN', raisedBy: { trackId: 'T', name: 'Advisor' } });
      const res = await send('post', `/api/trust/disputes/${dispute._id}/decide`, { decision: 'ACCEPT', note: 'Seen in class' });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    };
    const bonuses = student => M.AttendanceAdjustment.find({ studentId: student._id, kind: 'DISPUTE_BONUS' }).sort({ createdAt: 1 }).lean();

    it('gives the bonus once per semester, not once ever', async () => {
      const student = students.VII;
      await decide(1, student);
      await decide(2, student);
      assert.deepEqual((await bonuses(student)).map(b => b.semester), [7]);
      await M.Class.updateOne({ _id: classes.VII._id }, { sem: 'VIII' });
      await decide(3, student);
      assert.deepEqual((await bonuses(student)).map(b => b.semester), [7, 8]);
    });

    it('saves the device-sharing penalty in the semester of each student', async () => {
      const pair = [students.IV, students.V];
      const kase = await M.DeviceShareCase.create({ caseId: 'DSC-26-000001', deptId: cse._id, detectionSource: 'ATTENDANCE', students: pair.map(s => ({ studentId: s._id, studentTrackId: s.trackId })) });
      const res = await send('post', `/api/trust/cases/${kase._id}/confirm`, { note: 'Both confirmed it' });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const rows = await M.AttendanceAdjustment.find({ kind: 'DEVICE_SHARE_PENALTY' }).lean();
      assert.deepEqual(rows.map(r => [r.studentTrackId, r.semester]).sort(), [['TR-S-IV', 4], ['TR-S-V', 5]]);
    });
  });

  it('bug 6: leave and on-duty IDs differ from one academic year to the next', async () => {
    const ids = [];
    for (const type of ['LEAVE', 'OD']) for (const date of ['2026-12-28', '2027-07-05', '2028-07-05']) ids.push(await getNextAcademicRequestId(type, { date }));
    assert.equal(new Set(ids).size, 6, ids.join(' '));
    ids.forEach(id => assert.match(id, /^(SLV|ODR)-\d{2}-\d{6}$/));
  });

  describe('bug 7: the regulation of a batch', () => {
    const batch = regulation => ({ batchTrackId: 'TR-BATCH-2529', batch: '2025-2029', currentYear: 'II', currentSem: 'IV', ...(regulation === undefined ? {} : { regulation }) });
    let year;

    it('stays when the save has no regulation or an empty one', async () => {
      year = await M.Year.create({ academicYear: '2026-2027', isCurrent: true, batches: [batch('2025')] });
      for (const value of [undefined, '', '  ']) {
        const res = await send('put', `/api/year/${year._id}`, { batches: [batch(value)] });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal((await M.Year.findById(year._id).lean()).batches[0].regulation, '2025', JSON.stringify(value));
      }
      await send('put', `/api/year/${year._id}`, { batches: [batch('2021')] });
      assert.equal((await M.Year.findById(year._id).lean()).batches[0].regulation, '2021');
    });

    it('is carried into a new academic year that does not name it', async () => {
      const res = await send('post', '/api/year', { academicYear: '2027-2028', batches: [{ ...batch(''), currentYear: 'III', currentSem: 'V' }] });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.batches[0].regulation, '2021');
    });
  });
});
