'use strict';

// Semester change, phase 3: no page changes a semester directly, and the academic year is only a name with a date.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass } = require('../../_infra/factories');
const M = require('../../../models');
const { invalidateSettingsCache, getSetting } = require('../../../utils/settingsCache');
const { activeBatches } = require('../../../services/terms/batches');
const { standingOf } = require('../../../services/students/standing');
const academicYearJob = require('../../../jobs/academicYear');

describe('Semester change, phase 3', () => {
  let clock; let app; let cse; let sudo; let hod; let cls; let year;
  const as = (who, method, path, body) => { const r = request(app)[method](path).set('Authorization', `Bearer ${who.token}`); return body ? r.send(body) : r; };
  const refused = (res, code = 'USE_SEMESTER_SWITCH') => assert.deepEqual([res.status, res.body.code], [409, code], JSON.stringify(res.body));

  before(async () => {
    clock = freezeIST('2027-06-20T10:00:00+05:30');
    await startMongo({ replicaSet: true });
    app = getApp();
  });
  after(async () => { clock.restore(); await stopMongo({ drop: true }); });

  // Batch 2025-2029 is in Sem V since 14 June; the portal still says 2026-2027
  beforeEach(async () => {
    clock.setTime('2027-06-20T10:00:00+05:30');
    await clearDatabase();
    cse = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    await M.Settings.findOneAndUpdate({ key: 'academic' }, { $set: { 'value.academicYear': '2026-2027', 'value.minAttendance': 75 } }, { upsert: true });
    invalidateSettingsCache();
    sudo = await mintAuthSession('sudo', { fullName: 'QA Sudo' });
    hod = await mintAuthSession('hod', { fullName: 'QA HOD', deptId: cse._id, department: 'CSE' });
    cls = await createClass(cse, { name: '25-29 CSE-A', section: 'A', year: 'III', sem: 'V', batch: '2025-2029' });
    await M.Term.create([
      { batch: '2025-2029', semester: 4, startDate: '2027-01-04', endDate: '2027-06-13', status: 'correcting', correctionClosesOn: '2027-06-28' },
      { batch: '2025-2029', semester: 5, startDate: '2027-06-14', status: 'active' }
    ]);
    year = await M.Year.create({ academicYear: '2026-2027', isCurrent: true, effectiveFrom: '2026-07-01', batches: [{ batchTrackId: 'TR-BATCH-2529', batch: '2025-2029', currentYear: 'III', currentSem: 'V', regulation: '2025' }] });
  });

  it('a III year class can be edited while the portal is still in 2026-2027', async () => {
    const res = await as(sudo, 'put', `/api/classes/${cls._id}`, { section: 'B', year: 'III Year', sem: 'V', batch: '2025-2029' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const saved = await M.Class.findById(cls._id).lean();
    assert.deepEqual([saved.section, saved.year, saved.sem], ['B', 'III', 'V']);
  });

  it('a class cannot be moved to another semester, directly or through another batch', async () => {
    refused(await as(sudo, 'put', `/api/classes/${cls._id}`, { sem: 'VI' }));
    refused(await as(sudo, 'put', `/api/classes/${cls._id}`, { year: 'II Year' }));
    await createClass(cse, { name: '26-30 CSE-A', year: 'I', sem: 'II', batch: '2026-2030' });
    refused(await as(sudo, 'put', `/api/classes/${cls._id}`, { batch: '2026-2030' }));
    const saved = await M.Class.findById(cls._id).lean();
    assert.deepEqual([saved.batch, saved.year, saved.sem], ['2025-2029', 'III', 'V']);
  });

  it('a new class gets the semester of its batch, and another one is refused', async () => {
    const add = extra => as(sudo, 'post', '/api/classes', { deptId: String(cse._id), deptName: cse.name, deptCode: 'CSE', batch: '2025-2029', section: 'C', name: '25-29 CSE-C', ...extra });
    refused(await add({ year: 'III Year', sem: 'VI' }));
    const res = await add({});
    assert.ok(res.status < 300, JSON.stringify(res.body));
    const saved = await M.Class.findOne({ name: '25-29 CSE-C' }).lean();
    assert.deepEqual([saved.year, saved.sem], ['III', 'V']);
    // The first class of a new batch may still name its own
    const first = await add({ batch: '2027-2031', name: '27-31 CSE-A', section: 'A', year: 'I Year', sem: 'I' });
    assert.ok(first.status < 300, JSON.stringify(first.body));
  });

  it('a deleted class comes back in the semester its batch is in now', async () => {
    const old = await createClass(cse, { name: '25-29 CSE-D', section: 'D', year: 'II', sem: 'IV', batch: '2025-2029' });
    const gone = await as(sudo, 'delete', `/api/classes/${old._id}`);
    assert.ok(gone.status < 300, JSON.stringify(gone.body));
    const log = await M.UndoLog.findOne().sort({ _id: -1 }).lean();
    const back = await as(sudo, 'post', `/api/recycle-bin/${log._id}/restore`, {});
    assert.ok(back.status < 300, `${back.status} ${JSON.stringify(back.body)}`);
    assert.equal((await M.Class.findById(old._id).lean()).sem, 'V');
  });

  it('saving an academic year needs no semester, keeps the regulation, and refuses another semester', async () => {
    const batch = { batch: '2025-2029', batchTrackId: 'TR-BATCH-2529' };
    const res = await as(sudo, 'put', `/api/year/${year._id}`, { batches: [batch] });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual([res.body.batches[0].currentYear, res.body.batches[0].currentSem, res.body.batches[0].regulation], ['III', 'V', '2025']);
    refused(await as(sudo, 'put', `/api/year/${year._id}`, { batches: [{ ...batch, currentYear: 'III', currentSem: 'VI' }] }));
  });

  it('the academic year changes on its date, and moves no class and no percentage', async () => {
    const student = await M.Student.create({ trackId: 'TR-P3-1', fullName: 'Student', registerNo: '714025000301', username: 'p3_1', password: 'TestOnlyPassword123!', class: cls.name, classId: cls._id, deptId: cse._id, deptCode: 'CSE', department: 'CSE', batch: cls.batch });
    const running = await M.Term.findOne({ semester: 5 }).lean();
    await M.ClassAttendance.collection.insertOne({ batch: cls.batch, year: 3, sem: 5, termId: running.trackId, classId: cls.trackId, departmentCode: 'CSE', date: new Date('2027-06-15T00:00:00Z'),
      periods: [{ periodNumbers: [1, 2], subjectTrackId: 'S', teacherTrackId: 'T', records: [{ studentTrackId: student.trackId, status: 'P' }] }, { periodNumbers: [3], subjectTrackId: 'S', teacherTrackId: 'T', records: [{ studentTrackId: student.trackId, status: 'AB' }] }] });
    const added = await as(sudo, 'post', '/api/year', { academicYear: '2027-2028', effectiveFrom: '2027-07-01', batches: [{ batch: '2025-2029' }, { batch: '2027-2031' }] });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(added.body.isCurrent, false);
    assert.deepEqual(added.body.batches.map(b => [b.currentYear, b.currentSem]), [['III', 'V'], ['I', 'I']]);

    const shown = async () => { const s = await standingOf(await M.Student.findById(student._id).lean()); return [(await M.Class.findById(cls._id).lean()).sem, s.pct, (await getSetting('academic')).academicYear]; };
    assert.equal(await academicYearJob.run(new Date('2027-06-30T23:59:00+05:30')), null);
    assert.equal(await academicYearJob.run(new Date('2027-07-01T00:01:00+05:30')), null);
    assert.deepEqual(await shown(), ['V', 66.7, '2026-2027']);
    clock.setTime('2027-07-01T00:05:00+05:30');
    assert.equal((await academicYearJob.run()).academicYear, '2027-2028');
    assert.equal(await academicYearJob.run(), null, 'a second run does nothing');
    assert.deepEqual(await shown(), ['V', 66.7, '2027-2028']);
    assert.deepEqual((await M.Year.find({ isCurrent: true }).lean()).map(y => y.academicYear), ['2027-2028']);
    assert.ok((await M.Year.findOne({ academicYear: '2027-2028' }).lean()).history.some(h => h.field === 'isCurrent' && h.oldValue === '2026-2027'));
  });

  it('a year with semesters is hidden, not deleted, and one is always current', async () => {
    const old = await M.Year.create({ academicYear: '2027-2028', batches: [{ batch: '2025-2029', batchTrackId: 'TR-BATCH-2529', currentYear: 'III', currentSem: 'V' }] });
    refused(await as(sudo, 'delete', `/api/year/${old._id}`), 'YEAR_IN_USE');
    assert.equal((await as(sudo, 'put', `/api/year/${old._id}`, { hidden: true })).body.hidden, true);
    assert.equal((await as(sudo, 'put', `/api/year/${year._id}`, { hidden: true })).status, 400);
    assert.equal((await as(sudo, 'put', `/api/year/${year._id}`, { isCurrent: false })).status, 400);
  });

  it('imports offer the batches with a running or booked semester, and those without dates yet', async () => {
    await M.Term.create([{ batch: '2026-2030', semester: 1, startDate: '2027-06-21', status: 'scheduled' }, { batch: '2023-2027', semester: 8, startDate: '2027-01-04', endDate: '2027-05-01', status: 'closed' }]);
    await M.Year.updateOne({ _id: year._id }, { $push: { batches: { $each: ['2023-2027', '2024-2028'].map(batch => ({ batch, batchTrackId: `TR-${batch}`, currentYear: 'IV', currentSem: 'VIII' })) } } });
    assert.deepEqual(await activeBatches(), ['2024-2028', '2025-2029', '2026-2030']);
  });

  it('a semester cannot start on a holiday, in an exam or on a Sunday, and the next free day is named', async () => {
    const off = (date, dayType, extra = {}) => ({ CalendarTrackId: `CAL-${date}`, date: new Date(`${date}T00:00:00Z`), day: new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }), details: [{ dayType, ...extra }] });
    await M.CalendarDay.create([off('2027-12-13', 'holiday'), off('2027-12-14', 'exam', { year: 'III' }), off('2027-12-15', 'holiday', { year: 'I' })]);
    const plan = startDate => as(sudo, 'post', '/api/terms', { batch: '2025-2029', semester: 6, startDate });
    assert.match((await plan('2027-12-12')).body.error, /is a Sunday/);
    assert.match((await plan('2027-12-13')).body.error, /^13 December 2027 is a holiday\. Choose 15 December 2027 or later\.$/);
    assert.match((await plan('2027-12-14')).body.error, /is an exam day/);
    assert.equal((await plan('2027-12-15')).status, 201);
    assert.equal((await as(hod, 'post', '/api/terms', { batch: '2025-2029', semester: 7, startDate: '2028-06-14' })).status, 403);
  });
});
