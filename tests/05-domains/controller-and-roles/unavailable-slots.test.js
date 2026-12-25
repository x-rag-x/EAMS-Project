'use strict';

/** Strong subjects (STF-17) and unavailable slots (STF-18): request, approval, notices and refusals. */
require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const supertest = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { seedControllerHub } = require('../../_fixtures/controllerHub');
const M = require('../../../models');

const URL = '/api/profile/unavailable-slots';
let req; let hub; let teacher; let other;
const as = who => ({ Authorization: `Bearer ${who.token}` });
const put = (who, slots) => req.put(URL).set(as(who)).send({ slots });
const decide = (who, trackId, body) => req.post(`/api/controller/unavailable-slots/${trackId}/decide`).set(as(who)).send(body);
const saved = async who => (await M.Teacher.findOne({ trackId: who.trackId }).select('unavailableSlots').lean()).unavailableSlots;
const inbox = async who => {
  const res = await req.get('/api/controller/inbox').set(as(who));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return { items: res.body.items.filter(i => i.type === 'unavailable_slots'), counts: res.body.counts };
};

before(async () => {
  await startMongo({ replicaSet: true });
  req = supertest(getApp());
  hub = await seedControllerHub();
  teacher = await mintAuthSession('teacher', { fullName: 'Divya Mohan', deptId: hub.cse._id, deptCode: 'CSE', department: 'CSE' });
  other = await mintAuthSession('teacher', { fullName: 'Ravi Kumar', deptId: hub.cse._id, deptCode: 'CSE', department: 'CSE' });
}, { timeout: 90000 });
after(async () => { await stopMongo(); });

describe('Strong subjects', () => {
  it('STF-17 keeps up to 5 subjects and refuses a sixth', async () => {
    const ids = Array.from({ length: 6 }, () => String(new mongoose.Types.ObjectId()));
    const ok = await req.put('/api/profile/strong-subjects').set(as(teacher)).send({ subjectIds: ids.slice(0, 5) });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const no = await req.put('/api/profile/strong-subjects').set(as(teacher)).send({ subjectIds: ids });
    assert.equal(no.status, 400);
    const doc = await M.Teacher.findOne({ trackId: teacher.trackId }).lean();
    assert.equal(doc.strongSubjects.length, 5);
  });
});

describe('Unavailable slots', () => {
  it('lists the timing sets with real clock times', async () => {
    const res = await req.get(URL).set(as(teacher));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.data.timingSets.length >= 2);
    assert.ok(res.body.data.timingSets.every(s => s.periods.length > 0 && s.periods.every(p => p.start && p.endMin > p.startMin)));
  });

  it('a request is saved with its clock time and waits, whatever the client claims', async () => {
    const res = await put(teacher, [
      { day: 'Tue', period: 2, setCode: 'SET_1', reason: 'Research lab' },
      { day: 'Wed', period: 3, setCode: 'SET_2', reason: 'Research lab' }
    ]);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const slots = await saved(teacher);
    assert.equal(slots.length, 2);
    assert.ok(slots.every(s => s.status === 'pending' && !s.hodApproved && s.endMin > s.startMin));
    const forged = await put(teacher, [{ day: 'Tue', period: 2, setCode: 'SET_1', hodApproved: true }]);
    assert.equal(forged.status, 400, 'a client cannot approve its own slot');
  });

  it('only the HOD of the department sees and decides it', async () => {
    const mine = await inbox(hub.hodCse);
    assert.equal(mine.items.length, 1);
    assert.equal(mine.items[0].context.slots.length, 2);
    assert.equal(mine.counts.unavailable_slots, 1);
    assert.equal((await inbox(hub.hodEce)).items.length, 0);
    assert.equal((await inbox(hub.principal)).items.length, 0);

    assert.equal((await decide(hub.hodEce, teacher.trackId, { decision: 'approve' })).status, 404);
    assert.equal((await decide(teacher, teacher.trackId, { decision: 'approve' })).status, 403);
    assert.equal((await req.post(`/api/controller/unavailable-slots/${teacher.trackId}/decide`).send({ decision: 'approve' })).status, 401);
    assert.ok((await saved(teacher)).every(s => s.status === 'pending'));
  });

  it('approving marks the slots, tells the teacher and writes the log', async () => {
    const res = await decide(hub.hodCse, teacher.trackId, { decision: 'approve' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const slots = await saved(teacher);
    assert.ok(slots.every(s => s.status === 'approved' && s.hodApproved && s.approvedBy === 'Kavitha Raman'));
    assert.equal((await inbox(hub.hodCse)).items.length, 0);
    assert.equal((await decide(hub.hodCse, teacher.trackId, { decision: 'approve' })).status, 404, 'nothing is waiting any more');
    const log = await M.Log.findOne({ action: 'Approved Unavailable Slots' }).lean();
    assert.ok(log && log.logTrackId);
    const hist = await req.get('/api/controller/inbox/history?type=unavailable_slots').set(as(hub.hodCse));
    assert.equal(hist.status, 200, JSON.stringify(hist.body));
    assert.equal(hist.body.items[0].decision, 'approved');
  });

  it('adding a slot keeps the approval of the others, removing one keeps the rest', async () => {
    const base = [{ day: 'Tue', period: 2, setCode: 'SET_1' }, { day: 'Wed', period: 3, setCode: 'SET_2' }];
    assert.equal((await put(teacher, [...base, { day: 'Fri', period: 1, setCode: 'SET_1', reason: 'Meeting' }])).status, 200);
    let slots = await saved(teacher);
    assert.deepEqual(slots.map(s => s.status), ['approved', 'approved', 'pending']);
    assert.equal((await put(teacher, [base[0], { day: 'Fri', period: 1, setCode: 'SET_1' }])).status, 200);
    slots = await saved(teacher);
    assert.deepEqual(slots.map(s => `${s.day}:${s.status}`), ['Tue:approved', 'Fri:pending']);
  });

  it('declining keeps the note, and asking again sends a new request', async () => {
    assert.equal((await decide(hub.hodCse, teacher.trackId, { decision: 'decline', note: 'Lab week' })).status, 200);
    let fri = (await saved(teacher)).find(s => s.day === 'Fri');
    assert.equal(fri.status, 'declined');
    assert.equal(fri.note, 'Lab week');
    assert.equal(fri.hodApproved, false);
    await put(teacher, [{ day: 'Tue', period: 2, setCode: 'SET_1' }, { day: 'Fri', period: 1, setCode: 'SET_1', reason: 'Again' }]);
    fri = (await saved(teacher)).find(s => s.day === 'Fri');
    assert.equal(fri.status, 'pending');
  });

  it('a HOD\'s own slots are approved at once and nobody else is asked', async () => {
    const res = await put(hub.hodCse, [{ day: 'Wed', period: 3, setCode: 'SET_1', reason: 'Council meeting' }]);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.match(res.body.message, /Approved/);
    const [slot] = await saved(hub.hodCse);
    assert.deepEqual([slot.status, slot.hodApproved], ['approved', true]);
    assert.equal((await inbox(hub.principal)).items.length, 0);
    assert.equal((await decide(hub.principal, hub.hodCse.trackId, { decision: 'approve' })).status, 403);
    assert.equal((await req.get(URL).set(as(hub.hodCse))).body.data.own, true);
    assert.equal((await req.get(URL).set(as(teacher))).body.data.own, false);
  });

  it('STF-18 a draft refuses an approved slot while the rule is on, and takes it when it is off', async () => {
    const { evaluateAction } = require('../../../services/ttChecks');
    const cls = await M.Class.create({ name: 'I CSE Z', deptId: hub.cse._id, deptName: 'CSE', deptCode: 'CSE', year: 'I', batch: '2026-2030', sem: '1', section: 'Z' });
    const ws = await M.TimetableWorkspace.collection.insertOne({ name: 'Slots', deptId: hub.cse._id });
    const draft = { workspaceId: ws.insertedId, classId: cls._id, className: cls.name, grid: [] };
    await M.WorkspaceClassDraft.collection.insertOne({ ...draft });
    const at = (await saved(other)).find(s => s.status === 'approved') || (await put(other, [{ day: 'Mon', period: 2, setCode: 'SET_1', reason: 'Lab' }]), await decide(hub.hodCse, other.trackId, { decision: 'approve' }), (await saved(other))[0]);
    const DAYS = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday' };
    const op = { type: 'slot.set', classId: String(cls._id), day: DAYS[at.day], period: at.period, after: { day: DAYS[at.day], period: at.period, span: 1, classId: String(cls._id), subject: 'Maths', teacher: 'Ravi Kumar', teacherId: String(other.user._id), timingSetCode: 'SET_1' } };
    const run = () => evaluateAction({ workspaceId: String(ws.insertedId), classId: String(cls._id) }, [op]);
    const refused = await run();
    assert.equal(refused.allowed, false, JSON.stringify(refused).slice(0, 400));
    assert.ok(refused.findings.some(f => f.id === 'STF-18'), JSON.stringify(refused.findings));
    const { DEFAULT_RULES_MAP } = require('../../../public/js/shared/timetableRulebook.shared');
    const cache = require('../../../utils/settingsCache');
    await M.Settings.updateOne({ key: 'timetableRulebook' }, { $set: { value: { rules: { ...DEFAULT_RULES_MAP, 'STF-18': false } } } }, { upsert: true });
    cache.invalidateSettingsCache('timetableRulebook');
    const off = await run();
    assert.ok(!(off.findings || []).some(f => f.id === 'STF-18'), 'the rule switch in the timetable decides');
    await M.Settings.deleteOne({ key: 'timetableRulebook' });
    cache.invalidateSettingsCache('timetableRulebook');
  });

  it('an acting HOD decides for the department, but not for themselves', async () => {
    await put(other, [{ day: 'Thu', period: 4, setCode: 'SET_1', reason: 'Exam duty' }]);
    await put(hub.actingCse, [{ day: 'Thu', period: 5, setCode: 'SET_1', reason: 'Exam duty' }]);
    assert.equal((await decide(hub.actingCse, hub.actingCse.trackId, { decision: 'approve' })).status, 404);
    assert.equal((await decide(hub.actingCse, other.trackId, { decision: 'approve' })).status, 200);
  });

  it('a student is refused', async () => {
    const student = await mintAuthSession('student', { fullName: 'Student One' });
    assert.equal((await req.get(URL).set(as(student))).status, 403);
    assert.equal((await put(student, [])).status, 403);
  });
});
