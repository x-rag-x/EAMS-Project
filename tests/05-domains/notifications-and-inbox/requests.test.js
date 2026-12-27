'use strict';

/** Leave, on-duty, substitution and shortage notices reach the right person, can be answered, and settle. */
require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass } = require('../../_infra/factories');

const DATE = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);

describe('Ring 5 · Notifications · requests', () => {
  let M, app, dept, cls, advisor, mentor, hod, principal, student;

  before(async () => {
    await startMongo({ replicaSet: true });
    M = require('../../../models');
    app = getApp();
  });
  after(() => stopMongo({ drop: true }));
  beforeEach(async () => {
    await clearDatabase();
    dept = await createDepartment({ code: 'CSE', name: 'Computer Science' });
    const inDept = { deptId: dept._id, deptTrackId: dept.trackId };
    [advisor, mentor, hod, principal] = [
      await mintAuthSession('teacher', { ...inDept, fullName: 'Anu Advisor' }),
      await mintAuthSession('teacher', { ...inDept, fullName: 'Mani Mentor' }),
      await mintAuthSession('hod', { ...inDept, fullName: 'Hari HOD' }),
      await mintAuthSession('principal', { fullName: 'Priya Principal' })
    ];
    cls = await createClass(dept, { name: 'II CSE A', advisorTeacherId: advisor.user._id, advisorTeacherTrackId: advisor.trackId });
    student = await mintAuthSession('student', { ...inDept, classId: cls._id, className: cls.name, fullName: 'Sara Student', extra: { mustChangePassword: false } });
  });

  const inbox = async who => (await request(app).get('/api/inbox').set(who.authHeader).expect(200)).body.data;
  const needs = async who => (await request(app).get('/api/inbox/summary').set(who.authHeader).expect(200)).body.data.needsYou;
  const answer = (who, id, action, note) => request(app).post(`/api/inbox/${id}/act`).set(who.authHeader).send(note ? { action, note } : { action });

  const newLeave = extra => M.StudentLeaveRequest.create({
    requestId: 'LV-1', studentId: student.user._id, studentTrackId: student.trackId, studentName: 'Sara Student', studentRegNo: 'R1',
    classId: cls._id, className: cls.name, deptId: dept._id, advisorId: advisor.user._id, advisorTrackId: advisor.trackId, advisorName: 'Anu Advisor',
    category: 'Leave', leaveCategory: 'Medical', slot: 'Full Day', coverage: 'full_day', periods: [], fromDate: DATE, toDate: DATE, dates: [DATE],
    daysCount: 1, reason: 'Fever', status: 'Pending', advisorStatus: 'Pending', ...extra
  });
  const newOd = extra => M.ODRequest.create({
    requestId: 'OD-1', trackId: 'OD-1', eventDetails: { name: 'Tech Fest', organizer: 'ABC', type: 'Technical', startDate: DATE, endDate: DATE },
    studentId: student.user._id, studentTrackId: student.trackId, studentName: 'Sara Student', studentRegNo: 'R1', classId: cls._id, className: cls.name,
    deptId: dept._id, deptCode: 'CSE', advisorTrackId: advisor.trackId, mentorTrackId: mentor.trackId, mentorName: 'Mani Mentor',
    coverage: 'full_day', periods: [], dates: [DATE], daysCount: 1, status: 'pending', currentStage: 'mentor', ...extra
  });
  const newFacultyLeave = extra => M.TeacherLeaveRequest.create({
    requestId: 'FL-1', teacherId: mentor.user._id, teacherTrackId: mentor.trackId, teacherName: 'Mani Mentor', deptId: dept._id, deptCode: 'CSE',
    leaveType: 'Casual Leave', fromDate: DATE, toDate: DATE, dates: [DATE], daysCount: 1, reason: 'Family function', status: 'pending_hod', ...extra
  });

  it('a student leave request reaches the class advisor, and the decision reaches the student', async () => {
    const res = await request(app).post('/api/student-leave').set(student.authHeader)
      .send({ category: 'Medical', fromDate: DATE, toDate: DATE, reason: 'Fever since last night', certificateToFollow: true });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const [asked] = await inbox(advisor);
    assert.equal(asked.title, 'Sara Student requested leave');
    assert.deepEqual(asked.actions, ['approve', 'decline']);

    const acted = await answer(advisor, asked.id, 'decline', 'Bring a certificate');
    assert.equal(acted.status, 200, JSON.stringify(acted.body));
    assert.equal((await M.StudentLeaveRequest.findOne().lean()).status, 'Rejected');
    assert.equal((await inbox(advisor))[0].actionDone.result, 'done');
    const [told] = await inbox(student);
    assert.equal(told.title, 'Your leave request was rejected');
    assert.match(told.body, /Bring a certificate/);
  });

  it('a request decided on the approvals page stops asking on the notifications page', async () => {
    const leave = await newLeave();
    await require('../../../services/notify/requests').leaveFiled(leave);
    assert.equal(await needs(advisor), 1);
    await request(app).post(`/api/student-leave/${leave._id}/return`).set(advisor.authHeader).send({ remarks: 'Fix the dates' }).expect(200);
    assert.equal(await needs(advisor), 0);
    assert.equal((await inbox(advisor))[0].actionDone.result, 'settled');
    assert.equal((await inbox(student))[0].title, 'Your leave request was returned');
  });

  it('a withdrawn request leaves the approver\'s list', async () => {
    const leave = await newLeave();
    await require('../../../services/notify/requests').leaveFiled(leave);
    await request(app).post(`/api/student-leave/${leave._id}/cancel`).set(student.authHeader).send({}).expect(200);
    assert.equal((await inbox(advisor)).length, 0);
  });

  it('an on-duty request moves from mentor to advisor, one open question at a time', async () => {
    const od = await newOd();
    await require('../../../services/notify/requests').odWaiting(od);
    const [first] = await inbox(mentor);
    const acted = await answer(mentor, first.id, 'approve');
    assert.equal(acted.status, 200, JSON.stringify(acted.body));
    assert.equal(await needs(mentor), 0);
    assert.equal(await needs(advisor), 1);
    await request(app).post(`/api/od/${od._id}/reject`).set(advisor.authHeader).send({ reason: 'Exam week' }).expect(200);
    assert.equal(await needs(advisor), 0);
    assert.equal((await inbox(student))[0].title, 'Your on-duty request was rejected');
  });

  it('answering a substitution notice changes that period, not the first one', async () => {
    const slot = n => ({ date: DATE, day: 'Monday', periodNumber: n, className: cls.name, substituteTeacherTrackId: advisor.trackId, substituteTeacherName: 'Anu Advisor' });
    const leave = await newFacultyLeave({ substitutions: [slot(1), slot(2), slot(3)] });
    await require('../../../services/notify/requests').askSubstitutes(leave);
    await require('../../../services/notify/requests').askSubstitutes(leave); // asking twice is silent
    const rows = await inbox(advisor);
    assert.equal(rows.length, 3);
    const about = n => rows.find(r => r.body.includes(`period ${n}.`));
    assert.equal((await answer(advisor, about(2).id, 'accept')).status, 200);
    const declined = await answer(advisor, about(3).id, 'decline', 'I have a class');
    assert.equal(declined.status, 200, JSON.stringify(declined.body));
    const after = (await M.TeacherLeaveRequest.findById(leave._id).lean()).substitutions.map(s => s.status);
    assert.deepEqual(after, ['pending', 'accepted', 'rejected']);
    assert.equal(await needs(advisor), 1);
  });

  it('tells the teacher when nobody answered in time, once', async () => {
    const leave = await newFacultyLeave({ substitutions: [{ date: DATE, day: 'Monday', periodNumber: 1, className: cls.name, substituteTeacherTrackId: advisor.trackId, substituteTeacherName: 'Anu Advisor' }] });
    const requests = require('../../../services/notify/requests');
    const job = require('../../../jobs/substitutionExpiry');
    job.setOnExpired(requests.substitutionsExpired);
    await requests.askSubstitutes(leave);
    assert.equal((await job.expireSubstitutions(DATE, '08:00')).expiredCount, 1);
    await job.expireSubstitutions(DATE, '08:15');
    assert.equal((await inbox(advisor)).length, 0);
    const mine = await inbox(mentor);
    assert.deepEqual(mine.map(r => r.type), ['sub.expired']);
  });

  it('an HOD endorsement from the HOD page asks the Principal and settles the HOD\'s own notice', async () => {
    const leave = await newFacultyLeave();
    await require('../../../services/notify/requests').facultyLeaveSubmitted(leave);
    assert.equal(await needs(hod), 1);
    const res = await request(app).post('/api/controller/leaves/approve').set(hod.authHeader).send({ ids: [String(leave._id)], type: 'teacher' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(await needs(hod), 0);
    const [asked] = await inbox(principal);
    assert.equal(asked.title, 'Mani Mentor requested leave');
    assert.equal(await needs(principal), 1);
  });

  it('a shortage warning arrives, and only students who were reached are counted', async () => {
    const gone = await mintAuthSession('student', { deptId: dept._id, classId: cls._id, className: cls.name, fullName: 'Left College' });
    await M.User.updateOne({ trackId: gone.trackId }, { $set: { status: 'inactive' } });
    // Yesterday, in an academic year that began 30 days ago
    const began = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10), year = Number(began.slice(0, 4));
    await M.Settings.updateOne({ key: 'academic' }, { $set: { value: { academicYear: `${year}-${year + 1}`, academicYearStart: began.slice(5) } } }, { upsert: true });
    require('../../../utils/settingsCache').invalidateSettingsCache('academic');
    const block = (periodNumbers, status) => ({ periodNumbers, subjectTrackId: 'S', teacherTrackId: mentor.trackId, markedBy: 'Mani Mentor', markedAt: new Date(), records: [student, gone].map(s => ({ studentTrackId: s.trackId, status })) });
    await M.ClassAttendance.create({ batch: '2025-2029', year: 2, sem: 3, departmentCode: 'CSE', classId: String(cls._id), date: new Date(Date.now() - 86400000), periods: [block([1, 2, 3], 'P'), block([4, 5], 'AB')] });
    const fresh = await mintAuthSession('student', { deptId: dept._id, classId: cls._id, className: cls.name, fullName: 'New Student' }); // no marks yet, so no warning
    const res = await request(app).post('/api/controller/defaulters/warn-batch').set(hod.authHeader)
      .send({ studentTrackIds: [student.trackId, gone.trackId, fresh.trackId], sendEmail: false });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.sentCount, 1);
    const [row] = await inbox(student);
    assert.equal(row.title, 'Your attendance is low');
    assert.match(row.body, /60%.*below the 75% requirement/s);
  });

  it('an AutoGen result reaches the person who started it', async () => {
    const run = { _id: new mongoose.Types.ObjectId(), trackId: 'AG-1', status: 'completed', startedByUserId: mentor.user._id, classResults: [{ className: 'II CSE A' }] };
    const updates = [];
    const { createNotifier } = require('../../../services/autogen/notifier');
    const notifier = createNotifier({
      mailer: async () => ({ sent: true }),
      RunModel: { findOneAndUpdate: async () => run, updateOne: async (_f, u) => updates.push(u.$set) }
    });
    await notifier.notifyRunFinished(run._id);
    assert.equal(updates[0]['notifications.inApp.status'], 'sent');
    const [row] = await inbox(mentor);
    assert.equal(row.title, 'AutoGen finished your timetable');
  });
});
