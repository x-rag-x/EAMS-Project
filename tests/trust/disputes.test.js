/**
 * tests/trust/disputes.test.js
 * Owner decision 2026-12-01: students cannot raise a trust dispute; only the student's class
 * advisor raises it for them. No database.
 */
'use strict';

process.env.NODE_ENV = 'test';
process.env.DISABLE_RATE_LIMIT_IN_TEST = 'true';

const assert = require('assert');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { suite } = require('../helpers/harness');
const { fakeModel } = require('../helpers/fakeModel');

const logUtil = require('../../utils/logAction');
logUtil.logAction = async () => {};
const M = require('../../models');

const t = suite('Trust disputes are raised by the class advisor');
const oid = () => new mongoose.Types.ObjectId();
const CSE = oid(), ECE = oid(), CLS_A = oid(), CLS_B = oid();
const ADVISOR = oid(), SECOND = oid(), OTHER = oid(), LECTURER = oid();
const STU_A = oid(), STU_B = oid();
const EV_A = oid(), EV_OLD = oid(), EV_B = oid(), EV_BONUS = oid(), EV_TAUGHT = oid();
const days = n => new Date(Date.now() - n * 86400000);

const USERS = {
  advisor: { _id: String(ADVISOR), trackId: 'T-ADV', role: 'teacher', name: 'Priya', deptId: String(CSE) },
  second: { _id: String(SECOND), trackId: 'T-SEC', role: 'teacher', name: 'Second', deptId: String(CSE) },
  other: { _id: String(OTHER), trackId: 'T-OTH', role: 'teacher', name: 'Other', deptId: String(ECE) },
  lecturer: { _id: String(LECTURER), trackId: 'T-LEC', role: 'teacher', name: 'Lecturer', deptId: String(CSE) },
  nobody: { _id: String(oid()), trackId: '', role: 'teacher', name: 'No Track' },
  sudo: { _id: String(oid()), trackId: 'T-SUDO', role: 'teacher', name: 'Sudo', isSudoAdmin: true },
  deptAdmin: { _id: String(oid()), trackId: 'T-DA', role: 'teacher', name: 'Dept', isSuperAdmin: true, deptId: String(CSE) },
  student: { _id: String(STU_A), trackId: 'S-A', role: 'student', name: 'Abi' }
};

let disputes, notices;
function reset() {
  fakeModel(M.Settings);
  fakeModel(M.Department, [{ _id: CSE, name: 'CSE', code: 'CSE' }, { _id: ECE, name: 'ECE', code: 'ECE' }]);
  fakeModel(M.Class, [
    { _id: CLS_A, name: 'II CSE-A', deptId: CSE, advisorTeacherId: ADVISOR, advisorTeacherTrackId: 'T-ADV', secondaryAdvisorTeacherId: SECOND, secondaryAdvisorTeacherTrackId: 'T-SEC' },
    { _id: CLS_B, name: 'II ECE-B', deptId: ECE, advisorTeacherTrackId: '' }
  ]);
  fakeModel(M.Student, [
    { _id: STU_A, trackId: 'S-A', fullName: 'Abi', registerNo: 'R-A', classId: CLS_A, deptId: CSE },
    { _id: STU_B, trackId: 'S-B', fullName: 'Bala', registerNo: 'R-B', classId: CLS_B, deptId: ECE }
  ]);
  const event = (id, studentId, extra) => Object.assign({ _id: id, eventId: 'TE-' + String(id).slice(-5), studentId, type: 'UNINFORMED_ABSENCE', delta: -5, before: 90, after: 85, at: days(1), refs: {} }, extra);
  fakeModel(M.TrustEvent, [
    event(EV_A, STU_A), event(EV_OLD, STU_A, { at: days(30) }), event(EV_B, STU_B),
    event(EV_BONUS, STU_A, { delta: 5 }), event(EV_TAUGHT, STU_A, { actor: { trackId: 'T-LEC', name: 'Lecturer' } })
  ]);
  fakeModel(M.User);
  fakeModel(M.Notification);
  disputes = fakeModel(M.TrustDispute);
  const find = M.TrustDispute.find;
  M.TrustDispute.find = f => { const q = find(f); q.populate = () => q; return q; };
  const findOne = M.TrustDispute.findOne;
  M.TrustDispute.findOne = f => {
    const q = findOne(f);
    const then = q.then;
    q.populate = () => q;
    q.then = (res, rej) => then(rec => {
      if (!rec) return rec;
      const doc = Object.assign({}, rec);
      doc.save = async () => { const copy = Object.assign({}, doc); delete copy.save; Object.assign(rec, copy); };
      return doc;
    }, rej).then(res, rej);
    return q;
  };
}

const app = express();
app.set('query parser', 'simple');
app.use(express.json());
app.use((req, res, next) => { req.user = Object.assign({}, USERS[req.headers['x-who']]); req.access = {}; next(); });
app.use('/api/trust', require('../../routes/trust.routes'));

const post = (who, url, body) => request(app).post('/api/trust' + url).set('x-who', who).send(body || {});
const get = (who, url) => request(app).get('/api/trust' + url).set('x-who', who);
const REASON = 'The student was in the hall; the scan failed.';
const raise = (who, eventId = EV_A) => post(who, '/disputes', { eventId: String(eventId), reason: REASON });

t.test('students cannot raise a dispute', async () => {
  reset();
  await raise('student').expect(403);
  assert.strictEqual(disputes.length, 0);
});

t.test('only that class’s advisor can: others, sudo and blank track ids are refused', async () => {
  reset();
  for (const who of ['other', 'lecturer', 'sudo', 'deptAdmin']) await raise(who).expect(404);
  await raise('nobody', EV_B).expect(404);
  await raise('advisor', EV_B).expect(404);
  assert.strictEqual(disputes.length, 0);
});

t.test('the advisor raises it for the student and it goes to the department admin', async () => {
  reset();
  const res = await raise('advisor').expect(201);
  assert.strictEqual(res.body.data.status, 'PENDING_ADMIN');
  assert.strictEqual(String(disputes[0].studentId), String(STU_A));
  assert.strictEqual(disputes[0].advisorReview.action, 'SUPPORT');
  assert.strictEqual(disputes[0].advisorReview.advisorName, 'Priya');
  assert.strictEqual(disputes[0].reason, REASON);
  await raise('advisor').expect(400);
  await raise('advisor', EV_OLD).expect(400);
  reset();
  await raise('second').expect(201);
});

t.test('the advisor’s list of penalties that can be disputed', async () => {
  reset();
  const list = (await get('advisor', '/disputable').expect(200)).body;
  assert.strictEqual(list.isAdvisor, true);
  assert.deepStrictEqual(list.data.map(e => e.eventId).sort(), [String(EV_A), String(EV_TAUGHT)].sort());
  assert.strictEqual(list.data[0].studentName, 'Abi');
  await raise('advisor');
  assert.deepStrictEqual((await get('advisor', '/disputable').expect(200)).body.data.map(e => e.eventId), [String(EV_TAUGHT)]);
  const none = (await get('other', '/disputable').expect(200)).body;
  assert.deepStrictEqual([none.isAdvisor, none.data], [false, []]);
  await get('student', '/disputable').expect(403);
});

t.test('the dispute is visible to the advisor, the admins and the student, not to outsiders', async () => {
  reset();
  await raise('advisor').expect(201);
  const count = async who => (await get(who, '/disputes').expect(200)).body.disputes.length;
  assert.strictEqual(await count('advisor'), 1);
  assert.strictEqual(await count('sudo'), 1, 'admins sign in with role teacher and must still see it');
  assert.strictEqual(await count('deptAdmin'), 1);
  assert.strictEqual(await count('student'), 1);
  assert.strictEqual(await count('other'), 0);
  assert.strictEqual(await count('nobody'), 0);
});

t.test('only the class advisor reviews an old pending dispute or withdraws one', async () => {
  reset();
  const rec = disputes.add({ studentId: STU_A, classId: CLS_A, deptId: CSE, status: 'PENDING_ADVISOR', disputeTrackId: 'D-1', eventId: EV_A });
  const url = `/disputes/${rec._id}`;
  await post('other', url + '/advisor', { action: 'SUPPORT', note: 'x' }).expect(403);
  await post('lecturer', url + '/advisor', { action: 'REJECT', note: 'x' }).expect(403);
  await post('advisor', url + '/advisor', { action: 'SUPPORT', note: 'ok' }).expect(200);
  assert.strictEqual(rec.status, 'PENDING_ADMIN');
  await post('student', url + '/withdraw').expect(403);
  await post('other', url + '/withdraw').expect(403);
  await post('advisor', url + '/withdraw').expect(200);
  assert.strictEqual(rec.status, 'WITHDRAWN');
});

t.test('the teacher involved may still add a statement, and nobody else', async () => {
  reset();
  await raise('advisor', EV_TAUGHT).expect(201);
  const url = `/disputes/${disputes[0]._id}/teacher-statement`;
  await post('other', url, { statement: 'x' }).expect(403);
  await post('lecturer', url, { statement: 'Network was down' }).expect(200);
  assert.strictEqual(disputes[0].status, 'PENDING_ADMIN');
  assert.strictEqual(disputes[0].teacherInvolved.statement, 'Network was down');
});

t.run().then(() => process.exit(process.exitCode || 0));
