'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass, createSubject } = require('../../_infra/factories');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const M = require('../../../models');

describe('Personal timetable .ics export (modelPersonalIcsExport)', () => {
  let app, dept, cls, sub, teacher, student;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();

    dept = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    cls = await createClass(dept, { name: '25-29 CSE-A', year: 'II', timingSetCode: 'SET_2' });
    sub = await createSubject(dept, { name: 'Algorithms', code: 'CS202' });
    teacher = await mintAuthSession('teacher', { deptId: dept._id });
    student = await mintAuthSession('student', { deptId: dept._id, classId: cls._id, extra: { mustChangePassword: false } });
    await M.Student.updateOne({ _id: student.user._id }, { $set: { mustChangePassword: false } });

    await M.TimingSet.create({
      code: 'SET_2',
      name: 'Test Timing Set',
      applicableYears: ['II'],
      isDefault: true,
      periods: [
        { periodNumber: 1, start: '08:30', end: '09:15', isBreak: false },
        { periodNumber: 2, start: '09:15', end: '10:00', isBreak: false },
        { periodNumber: 0, start: '10:00', end: '10:15', isBreak: true, breakType: 'Interval' },
        { periodNumber: 3, start: '10:15', end: '11:00', isBreak: false },
        { periodNumber: 4, start: '11:00', end: '11:45', isBreak: false }
      ]
    });

    await M.SectionTimetable.create({
      classId: cls._id,
      className: cls.name,
      deptId: dept._id,
      deptName: dept.code,
      slots: {
        Wednesday_3: {
          day: 'Wednesday',
          period: 3,
          span: 2,
          subject: 'Algorithms',
          subjectId: sub._id,
          teacher: teacher.user.fullName || 'Teacher',
          teacherId: teacher.user._id,
          teacherTrackId: teacher.trackId,
          room: 'LH-12'
        },
        Wednesday_4: {
          day: 'Wednesday',
          period: 4,
          span: 1,
          spanRootPeriod: 3,
          isSpanContinuation: true,
          subject: 'Algorithms',
          subjectId: sub._id,
          teacher: teacher.user.fullName || 'Teacher',
          teacherId: teacher.user._id,
          teacherTrackId: teacher.trackId,
          room: 'LH-12'
        },
        Friday_1: {
          day: 'Friday',
          period: 1,
          span: 1,
          subject: 'Discrete Math',
          teacher: 'Other Faculty',
          room: 'LH-05'
        }
      }
    });
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('exposes modelPersonalIcsExport=false and blocks /personal-ics when disabled', async () => {
    await M.Settings.updateOne({ key: 'models' }, { $set: { 'value.modelPersonalIcsExport': false } }, { upsert: true });
    invalidateSettingsCache('models');

    const [pub, tPol, sPol, ics] = await Promise.all([
      request(app).get('/api/settings/public'),
      request(app).get('/api/settings/teacher-portal').set(teacher.authHeader),
      request(app).get('/api/settings/student-portal').set(student.authHeader),
      request(app).get('/api/timetable/personal-ics').set(teacher.authHeader)
    ]);
    assert.equal(pub.status, 200);
    assert.equal(pub.body.models.modelPersonalIcsExport, false);
    assert.equal(tPol.status, 200);
    assert.equal(tPol.body.models.modelPersonalIcsExport, false);
    assert.equal(sPol.status, 200);
    assert.equal(sPol.body.models.modelPersonalIcsExport, false);
    assert.equal(ics.status, 403);
  });

  it('exposes modelPersonalIcsExport=true and exports real flat-key VEVENTs with TimingSet start/end and span', async () => {
    await M.Settings.updateOne({ key: 'models' }, { $set: { 'value.modelPersonalIcsExport': true } }, { upsert: true });
    invalidateSettingsCache('models');

    const [pub, tPol, sPol, tIcs, sIcs] = await Promise.all([
      request(app).get('/api/settings/public'),
      request(app).get('/api/settings/teacher-portal').set(teacher.authHeader),
      request(app).get('/api/settings/student-portal').set(student.authHeader),
      request(app).get('/api/timetable/personal-ics').set(teacher.authHeader),
      request(app).get('/api/timetable/personal-ics').set(student.authHeader)
    ]);
    assert.equal(pub.body.models.modelPersonalIcsExport, true);
    assert.equal(tPol.body.models.modelPersonalIcsExport, true);
    assert.equal(sPol.body.models.modelPersonalIcsExport, true);

    assert.equal(tIcs.status, 200);
    assert.match(String(tIcs.headers['content-type'] || ''), /text\/calendar/i);
    const tEvents = (tIcs.text.match(/BEGIN:VEVENT/g) || []).length;
    assert.equal(tEvents, 1, `Expected 1 non-continuation teacher event, got:\n${tIcs.text}`);
    assert.match(tIcs.text, /DTSTART:\d{8}T101500/);
    assert.match(tIcs.text, /DTEND:\d{8}T114500/);
    assert.match(tIcs.text, /SUMMARY:Algorithms \(25-29 CSE-A\)/);
    assert.match(tIcs.text, /DESCRIPTION:Class: 25-29 CSE-A \| Period P3-P4/);

    assert.equal(sIcs.status, 200);
    const sEvents = (sIcs.text.match(/BEGIN:VEVENT/g) || []).length;
    assert.equal(sEvents, 2, `Expected 2 non-continuation student events, got:\n${sIcs.text}`);
    assert.match(sIcs.text, /SUMMARY:Discrete Math/);
    assert.match(sIcs.text, /DTSTART:\d{8}T083000/);
    assert.match(sIcs.text, /DTEND:\d{8}T091500/);
  });
});
