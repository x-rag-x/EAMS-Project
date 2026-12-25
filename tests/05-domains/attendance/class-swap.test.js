'use strict';

// Two teachers swap a class, and cover duties are shared fairly. New feature 6 (2026-12-24).

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { NOW, TODAY, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const { invalidateEffectiveCache } = require('../../../services/timetableEffective');
const { getTeacherIdentity, resolveTeacherRange, invalidateProductionCache } = require('../../../utils/teacherSchedule');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const M = require('../../../models');

const TUESDAY = '2026-12-29'; // Anu: II CSE A periods 3 and 4
const FRIDAY = '2026-12-25';  // Bala: II CSE B period 4, added below
const utc = d => new Date(`${d}T00:00:00Z`);

describe('Class swaps and fair cover', () => {
  let clock, app, w;
  before(async () => {
    clock = freezeIST(NOW);
    await startMongo({ replicaSet: true });
    app = getApp();
  });
  after(async () => { clock.restore(); await stopMongo({ drop: true }); });
  beforeEach(async () => {
    clock.setTime(NOW);
    await clearDatabase();
    invalidateSettingsCache();
    w = await seedScheduleWeek();
    const own = (day, period) => ({ day, period, span: 1, subject: w.maths.name, subjectName: w.maths.name, subjectCode: w.maths.code, subjectId: String(w.maths._id),
      teacher: 'Bala Kumar', teacherTrackId: w.bala.trackId, room: 'LH-205', type: 'theory' });
    // Bala's own classes: Friday period 4, and Wednesday period 5 when Anu teaches the double
    await M.SectionTimetable.collection.updateOne({ classId: w.clsB._id }, { $set: { 'slots.Fri_4': own('Friday', 4), 'slots.Wed_5': own('Wednesday', 5) } });
    invalidateEffectiveCache();
    invalidateProductionCache();
  });

  const call = (who, method, url, body) => {
    const req = request(app)[method](url).set(who.authHeader);
    return body ? req.send(body) : req;
  };
  const give = (over = {}) => ({ date: TUESDAY, classId: String(w.clsA._id), period: 3, ...over });
  const take = (over = {}) => ({ date: FRIDAY, classId: String(w.clsB._id), period: 4, ...over });
  const ask = (over = {}) => call(w.anu, 'post', '/api/swaps', { with: w.bala.trackId, give: give(), take: take(), reason: 'Exam duty', ...over });
  const asked = async over => { const r = await ask(over); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.data.id; };
  const inbox = who => M.Inbox.find({ recipientId: who.user._id }).sort({ _id: 1 }).lean();
  const answer = async (who, action, note) => {
    const rows = (await inbox(who)).filter(r => r.needsAction || /swapped a class/.test(r.title));
    return call(who, 'post', `/api/inbox/${rows[rows.length - 1]._id}/act`, note ? { action, note } : { action });
  };
  const slot = async (who, date, period) => {
    const day = (await resolveTeacherRange(await getTeacherIdentity({ trackId: who.trackId }), date, date)).find(d => d.date === date);
    const s = day.slots.find(x => x.periodNumber === period);
    return s ? [s.role, s.status] : null;
  };

  /** What the month timetable (Week view, Manage x Matrix) says about a class: its teacher and state. */
  const month = async (cls, date, period) => {
    const day = await M.MxmDay.findOne({ classId: cls._id, date, env: 'production' }).lean();
    const s = day && day.slots.find(x => x.period === period);
    return s ? [s.now.teacher, s.state] : null;
  };

  it('lists the coming classes of the colleague that I am free to take', async () => {
    const q = `with=${w.bala.trackId}&date=${TUESDAY}&classId=${w.clsA._id}&period=3`;
    const res = await call(w.anu, 'get', `/api/swaps/classes?${q}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    // not Wednesday period 5, when Anu teaches; not Thursday period 1, which Bala only covers
    assert.deepEqual(res.body.data.classes.map(c => [c.date, c.periods]), [[FRIDAY, [4]], ['2027-01-01', [4]]]);
    assert.equal((await call(w.bala, 'get', `/api/swaps/classes?${q.replace(w.bala.trackId, w.anu.trackId)}`)).status, 409); // not Bala's class to give
    assert.equal((await call(w.students[0], 'get', `/api/swaps/classes?${q}`)).status, 403);
  });

  it('asks the colleague only, once per class', async () => {
    const id = await asked();
    const [note] = await inbox(w.bala);
    assert.match(note.body, /Anu Raman asks you to take II CSE A \(Data Structures\), Tue .*In return Anu Raman takes your II CSE B \(Discrete Mathematics\), Fri .*Reason: Exam duty/);
    assert.equal((await inbox(w.hod)).length, 0);
    assert.equal((await ask()).status, 409);
    await M.ClassSwap.collection.dropIndexes(); // also without the unique index
    try { assert.equal((await ask()).status, 409); } finally { await M.ClassSwap.createIndexes(); }
    const mine = (await call(w.anu, 'get', '/api/swaps/mine')).body.data, theirs = (await call(w.bala, 'get', '/api/swaps/mine')).body.data;
    assert.deepEqual([mine[0].id, mine[0].asked, mine[0].own.date, mine[0].name], [id, true, TUESDAY, 'Bala Kumar']);
    assert.deepEqual([theirs[0].asked, theirs[0].own.date, theirs[0].name], [false, FRIDAY, 'Anu Raman']);
    assert.deepEqual(await slot(w.anu, TUESDAY, 3), ['owner', 'scheduled']); // nothing changes until the yes
  });

  it('is final when the colleague accepts: both take the other class, and the HOD is told', async () => {
    const id = await asked();
    for (const who of [w.anu, w.other, w.hod]) assert.equal((await call(who, 'post', `/api/swaps/${id}/accept`, {})).status, 403);
    const res = await answer(w.bala, 'accept');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal((await M.ClassSwap.findById(id).lean()).status, 'accepted');
    for (const p of [3, 4]) {
      assert.deepEqual(await slot(w.anu, TUESDAY, p), ['owner', 'substituted']);
      assert.deepEqual(await slot(w.bala, TUESDAY, p), ['substitute', 'scheduled']);
    }
    assert.deepEqual(await slot(w.bala, FRIDAY, 4), ['owner', 'substituted']);
    assert.deepEqual(await slot(w.anu, FRIDAY, 4), ['substitute', 'scheduled']);
    assert.deepEqual([await month(w.clsA, TUESDAY, 3), await month(w.clsA, TUESDAY, 4), await month(w.clsB, FRIDAY, 4)], [['Bala Kumar', 'sub'], ['Bala Kumar', 'sub'], ['Anu Raman', 'sub']]);
    const [told] = await inbox(w.hod);
    assert.match(told.body, /Bala Kumar takes II CSE A .* from Anu Raman, who takes II CSE B/);
    assert.equal(told.needsAction, false); // the HOD may cancel, but nothing waits for them
    assert.deepEqual((await call(w.hod, 'get', '/api/inbox')).body.data.map(r => [r.asks, r.actions])[0], [false, ['cancel']]);
    assert.equal((await inbox(w.anu)).length, 1);
    assert.equal((await call(w.bala, 'post', `/api/swaps/${id}/accept`, {})).status, 409);
    const { coverCounts } = require('../../../services/coverDuties');
    assert.deepEqual([...await coverCounts(TODAY)], [[w.bala.trackId, 1]]); // only the substitute of 24 December
  });

  it('declining needs a reason, and the requester can withdraw', async () => {
    await asked();
    assert.equal((await answer(w.bala, 'decline')).status, 400);
    assert.equal((await answer(w.bala, 'decline', 'I travel that day')).status, 200);
    assert.match((await inbox(w.anu))[0].body, /Bala Kumar cannot swap .*Reason: I travel that day/);
    const again = await asked();
    assert.equal((await call(w.bala, 'post', `/api/swaps/${again}/withdraw`, {})).status, 403);
    assert.equal((await call(w.anu, 'post', `/api/swaps/${again}/withdraw`, {})).status, 200);
    assert.equal((await call(w.bala, 'post', `/api/swaps/${again}/accept`, {})).status, 409);
    assert.equal(await M.Override.countDocuments({ 'source.type': 'SWAP' }), 0);
  });

  it('the HOD can cancel until the first class begins', async () => {
    const id = await asked();
    await call(w.bala, 'post', `/api/swaps/${id}/accept`, {});
    // The room of one class was moved meanwhile: that stays
    const moved = await M.Override.findOne({ classId: w.clsB._id, date: utc(FRIDAY) });
    moved.newSlot = { ...moved.newSlot, room: 'LH-301' };
    await moved.save();
    for (const who of [w.anu, w.bala, w.other]) assert.equal((await call(who, 'post', `/api/swaps/${id}/cancel`, { reason: 'No' })).status, 403);
    await M.ClassSwap.updateOne({ _id: id }, { $set: { 'give.date': TODAY, 'give.start': '10:45' } }); // begun
    assert.equal((await call(w.hod, 'post', `/api/swaps/${id}/cancel`, { reason: 'Too late' })).status, 409);
    await M.ClassSwap.updateOne({ _id: id }, { $set: { 'give.date': TUESDAY } });
    const res = await answer(w.hod, 'cancel', 'Bala is needed for the lab');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(await slot(w.anu, TUESDAY, 3), ['owner', 'scheduled']);
    assert.equal(await slot(w.bala, TUESDAY, 3), null);
    assert.deepEqual(await slot(w.bala, FRIDAY, 4), ['owner', 'scheduled']);
    assert.equal(await slot(w.anu, FRIDAY, 4), null);
    assert.deepEqual([await month(w.clsA, TUESDAY, 3), await month(w.clsA, TUESDAY, 4), await month(w.clsB, FRIDAY, 4)], [['Anu Raman', 'same'], ['Anu Raman', 'same'], ['Bala Kumar', 'same']]);
    assert.deepEqual((({ type, newSlot }) => [type, newSlot.room])(await M.Override.findById(moved._id).lean()), ['room_change', 'LH-301']);
    for (const who of [w.anu, w.bala]) assert.match((await inbox(who)).pop().body, /cancelled the swap\. You take your own class again: .*Reason: Bala is needed for the lab/);
  });

  it('changes a session of today and gives it back', async () => {
    const id = await asked({ give: { date: TODAY, classId: String(w.clsB._id), period: 6 } });
    await call(w.bala, 'post', `/api/swaps/${id}/accept`, {});
    const session = () => M.ClassSession.findOne({ date: TODAY, classId: String(w.clsB._id), periodNumber: 6 }).lean();
    assert.deepEqual([(await session()).actualTeacher.trackId, (await session()).source], [w.bala.trackId, 'substitution']);
    assert.equal((await call(w.hod, 'post', `/api/swaps/${id}/cancel`, { reason: 'Changed' })).status, 200);
    assert.deepEqual([(await session()).actualTeacher.trackId, (await session()).source], [w.anu.trackId, 'timetable']);
  });

  it('closes a request that can no longer happen, and tells the requester', async () => {
    const id = await asked();
    await M.TeacherLeaveRequest.create({ teacherId: w.anu.user._id, teacherTrackId: w.anu.trackId, teacherName: 'Anu Raman', fromDate: FRIDAY, toDate: FRIDAY, dates: [FRIDAY], daysCount: 1, reason: 'Fever', status: 'approved' });
    const res = await call(w.bala, 'post', `/api/swaps/${id}/accept`, {});
    assert.equal(res.status, 409);
    assert.match(res.body.error, /Anu Raman is not free/);
    assert.equal((await M.ClassSwap.findById(id).lean()).status, 'expired');
    assert.match((await inbox(w.anu))[0].body, /no longer possible/);
  });

  it('never leaves half a swap', async () => {
    const id = await asked();
    const real = M.Override.prototype.save;
    let n = 0;
    M.Override.prototype.save = function (...a) { return ++n === 3 ? Promise.reject(new Error('lost connection')) : real.apply(this, a); };
    try { assert.equal((await call(w.bala, 'post', `/api/swaps/${id}/accept`, {})).status, 500); } finally { M.Override.prototype.save = real; }
    assert.equal(await M.Override.countDocuments({ 'source.type': 'SWAP', status: 'confirmed' }), 0);
    assert.deepEqual(await slot(w.anu, TUESDAY, 3), ['owner', 'scheduled']);
    assert.equal((await call(w.bala, 'post', `/api/swaps/${id}/accept`, {})).status, 200); // and it can be tried again
  });

  it('lets the colleague who took the class mark its attendance', async () => {
    const { verifyTeacherAssignment } = require('../../../utils/assignmentAuth');
    const may = async who => Boolean((await verifyTeacherAssignment({ trackId: who.trackId, role: 'teacher', _id: who.user._id }, String(w.clsB._id), String(w.maths._id), { date: FRIDAY, periodNumber: 4 })).allowed);
    assert.equal(await may(w.anu), false);
    const id = await asked();
    await call(w.bala, 'post', `/api/swaps/${id}/accept`, {});
    assert.equal(await may(w.anu), true);
  });

  it('refuses a class the month timetable already changed', async () => {
    await M.MxmDay.create({ trackId: 'TR-MXMD-X', classId: w.clsB._id, className: w.clsB.name, deptId: w.dept._id, date: FRIDAY, month: '2026-12', env: 'production', slots: [{ period: 4, base: {}, now: {}, state: 'exam' }] });
    assert.match((await ask()).body.error, /already changed in the month timetable/);
  });

  it('refuses a finished class, a busy colleague, a class already asked for, and swaps switched off', async () => {
    assert.equal((await ask({ give: { date: TODAY, classId: String(w.clsA._id), period: 1 } })).status, 409);
    assert.equal((await ask({ give: { date: '2026-12-23', classId: String(w.clsA._id), period: 5 } })).status, 409); // Bala teaches then
    assert.equal((await ask({ with: w.anu.trackId })).status, 400);
    await M.TeacherLeaveRequest.create({ teacherId: w.anu.user._id, teacherTrackId: w.anu.trackId, teacherName: 'Anu Raman', fromDate: TUESDAY, toDate: TUESDAY, dates: [TUESDAY], daysCount: 0, reason: 'x', status: 'pending_hod',
      coverage: 'periods', periods: [3, 4], substitutions: [{ date: TUESDAY, day: 'Tuesday', periodNumber: 3, classId: w.clsA._id, substituteTeacherTrackId: w.other.trackId, substituteTeacherName: 'Chitra Devi', status: 'pending' }] });
    assert.match((await ask()).body.error, /substitute was already asked/);
    await M.Settings.updateOne({ key: 'teachers' }, { $set: { value: { allowSwaps: false } } }, { upsert: true });
    invalidateSettingsCache('teachers');
    assert.equal((await ask()).status, 403);
  });

  const cover = (who, date, period, over = {}) => M.Override.create({ date: utc(date), classId: w.clsB._id, period, type: 'substitute', status: 'confirmed',
    substituteTeacher: { trackId: who.trackId, name: who.user.fullName }, originalSlot: {}, newSlot: { teacherTrackId: who.trackId }, ...over });

  it('counts cover duties since the semester began', async () => {
    const { coverCounts } = require('../../../services/coverDuties');
    await M.Year.create({ academicYear: '2026-2027', isCurrent: true, semesterDates: [
      { year: 'II', semester: 'III', startDate: utc('2026-07-01'), endDate: utc('2026-11-30') }, { year: 'II', semester: 'IV', startDate: utc('2026-12-07'), endDate: utc('2027-05-01') }] });
    await cover(w.other, '2026-11-20', 2); // last semester
    await cover(w.other, '2026-12-08', 2);
    await cover(w.other, '2026-12-09', 2, { status: 'cancelled' });
    await cover(w.other, '2026-12-10', 2, { source: { type: 'SWAP', requestId: 'x' } });
    await M.TeacherLeaveRequest.create({ teacherId: w.anu.user._id, teacherTrackId: w.anu.trackId, teacherName: 'Anu Raman', fromDate: TUESDAY, toDate: TUESDAY, dates: [TUESDAY], daysCount: 0, reason: 'x', status: 'pending_hod',
      substitutions: [{ date: TUESDAY, day: 'Tuesday', periodNumber: 1, classId: w.clsA._id, substituteTeacherTrackId: w.other.trackId, substituteTeacherName: 'Chitra Devi', status: 'accepted' }, { date: TUESDAY, day: 'Tuesday', periodNumber: 3, classId: w.clsA._id, substituteTeacherTrackId: w.bala.trackId, substituteTeacherName: 'Bala Kumar', status: 'pending' }] });
    const counts = await coverCounts(TODAY);
    assert.equal(counts.get(w.other.trackId), 2);
    assert.equal(counts.get(w.bala.trackId), 1); // 24 December
  });

  it('puts the colleague with the fewest duties first, and leaves out people on leave or already covering', async () => {
    const { getFreeTeachers } = require('../../../utils/freeTeachers');
    const { autoSuggestSubstitutes } = require('../../../services/substitutionSyncService');
    const at = { dateStr: TUESDAY, periodNumber: 2, deptCode: 'CSE' };
    const names = list => list.map(t => t.trackId).filter(t => [w.bala.trackId, w.other.trackId].includes(t));
    for (const d of ['2026-12-14', '2026-12-15', '2026-12-16']) await cover(w.bala, d, 2);
    assert.deepEqual(names(await getFreeTeachers(at)), [w.other.trackId, w.bala.trackId]);
    assert.deepEqual(names(await autoSuggestSubstitutes(at)), [w.other.trackId, w.bala.trackId]);
    for (const d of ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21', '2026-12-08']) await cover(w.other, d, 3);
    const list = await getFreeTeachers(at);
    assert.deepEqual(names(list), [w.bala.trackId, w.other.trackId]);
    assert.ok(list.find(t => t.trackId === w.bala.trackId).tags.includes('4 covers this semester'));
    assert.deepEqual(names(await autoSuggestSubstitutes(at)), [w.bala.trackId, w.other.trackId]);
    const open = await call(w.anu, 'get', `/api/leave/substitutes/available?date=${TUESDAY}&periodNumber=2`);
    assert.equal(open.body.availableTeachers.find(t => t.trackId === w.bala.trackId).covers, 4);

    await cover(w.bala, TUESDAY, 2);
    await M.TeacherLeaveRequest.create({ teacherId: w.other.user._id, teacherTrackId: w.other.trackId, teacherName: 'Chitra Devi', fromDate: TUESDAY, toDate: TUESDAY, dates: [TUESDAY], daysCount: 1, reason: 'Fever', status: 'approved' });
    assert.deepEqual(names(await getFreeTeachers(at)), []);
    assert.deepEqual(names(await autoSuggestSubstitutes(at)), []);
  });
});
