'use strict';

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');
const { createDepartment, createClass } = require('../_infra/factories');
const { scanAndValidateWorkbook } = require('../../services/bulk/scan');
const M = require('../../models');

describe('Audit 3.12 · Group B Backend Integration Tests', () => {
  let app, dept, sudo, cls;

  before(async () => {
    await startMongo({ replicaSet: true });
    await clearDatabase();
    app = getApp();
    await M.Year.create({
      academicYear: '2026-2027',
      isCurrent: true,
      batches: [{ batch: '2025-2029', batchTrackId: 'TR-BAT-2529', currentYear: 'II', currentSem: 'III' }]
    });
    dept = await createDepartment({ code: 'QAB', name: 'QA Group B' });
    sudo = await mintAuthSession('sudo', { deptId: dept._id, fullName: 'QA Sudo B' });
    cls = await createClass(dept, { name: '25-29 QAB-A', batch: '2025-2029', year: 'II', sem: 'III' });
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('BUG-080: PUT /api/students/:id refuses duplicate registerNo with 409', async () => {
    const s1 = await mintAuthSession('student', { deptId: dept._id, classId: cls._id, className: cls.name, registerNo: '714025104065' });
    const s2 = await mintAuthSession('student', { deptId: dept._id, classId: cls._id, className: cls.name, registerNo: '714025104066' });
    const res = await request(app)
      .put(`/api/students/${s2.user._id}`)
      .set('Authorization', `Bearer ${sudo.token}`)
      .send({ regNo: s1.user.registerNo });
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.match(res.body.error, /already assigned/i);
  });

  it('BUG-084: bulk subject scan flags duplicate code and unknown department', async () => {
    await M.Subject.create({
      name: 'Existing QA Subject',
      code: '25QAT301',
      courseCode: '25QAT301',
      shortForm: 'QAS',
      subjectCode: '25QAT301-QAS',
      credits: 3,
      type: 'Theory',
      regulation: '2025',
      deptId: dept._id,
      deptName: dept.name,
      deptCode: dept.code
    });

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Subjects');
    ws.addRow(['SubjectName', 'CourseCode', 'ShortForm', 'Department', 'Regulation', 'Credits', 'Type']);
    ws.addRow(['Dup Subj', '25QAT301', 'DUP', 'QAB', '2025', 3, 'Theory']);
    ws.addRow(['Bad Dept Subj', '25XYZ301', 'BDS', 'XYZ', '2025', 3, 'Theory']);
    ws.addRow(['Valid Subj', '25QAT302', 'VAL', 'QAB', '2025', 3, 'Theory']);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const out = await scanAndValidateWorkbook('subject', buf, { user: { ...sudo.user, isSudoAdmin: true, role: 'sudo', accessRole: 'sudoAdmin' } });
    assert.equal(out.eligibleRows.length, 1, JSON.stringify(out.skippedRows));
    assert.equal(out.skippedRows.length, 2, JSON.stringify(out.skippedRows));
    const issuesText = out.skippedRows.flatMap(r => r.issues).join(' | ');
    assert.match(issuesText, /25QAT301/);
    assert.match(issuesText, /Department "XYZ" not found/);
  });

  it('BUG-085 & BUG-025: buildings reject bad IP, warn on duplicate gateway, and rooms reject duplicate hallNo', async () => {
    const badIp = await request(app)
      .post('/api/timetable/buildings')
      .set('Authorization', `Bearer ${sudo.token}`)
      .send({ name: 'Bad IP Block', code: 'BIB', floors: 2, ip: '999.999.1.1' });
    assert.equal(badIp.status, 400);
    assert.match(JSON.stringify(badIp.body), /Enter a valid IP address/);

    const b1 = await request(app)
      .post('/api/timetable/buildings')
      .set('Authorization', `Bearer ${sudo.token}`)
      .send({ name: 'Block One', code: 'BL1', floors: 3, ip: '192.168.10.1' });
    assert.equal(b1.status, 201, JSON.stringify(b1.body));

    const b2 = await request(app)
      .post('/api/timetable/buildings')
      .set('Authorization', `Bearer ${sudo.token}`)
      .send({ name: 'Block Two', code: 'BL2', floors: 3, ip: '192.168.10.1' });
    assert.equal(b2.status, 201, JSON.stringify(b2.body));
    assert.ok(Array.isArray(b2.body.warnings) && b2.body.warnings.length >= 1, 'Expected shared gateway IP warning');

    const r1 = await request(app)
      .post('/api/timetable/rooms')
      .set('Authorization', `Bearer ${sudo.token}`)
      .send({ hallNo: 'LH-36', capacity: 60, buildingId: String(b1.body.data._id), floor: 1, deptId: String(dept._id) });
    assert.equal(r1.status, 201, JSON.stringify(r1.body));

    const r2 = await request(app)
      .post('/api/timetable/rooms')
      .set('Authorization', `Bearer ${sudo.token}`)
      .send({ hallNo: 'lh-36', capacity: 60, buildingId: String(b2.body.data._id), floor: 2, deptId: String(dept._id) });
    assert.equal(r2.status, 409, JSON.stringify(r2.body));
  });

  it('BUG-015: POST /api/classes rejects mismatched batch/year/semester', async () => {
    const bad = await request(app)
      .post('/api/classes')
      .set('Authorization', `Bearer ${sudo.token}`)
      .send({ name: '25-29 QAB-B', deptId: String(dept._id), batch: '2025-2029', year: 'I', sem: 'I' });
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
    assert.match(bad.body.error, /II Year/);
  });
});
