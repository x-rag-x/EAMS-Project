'use strict';

// Semester change, phase 6: a trial by one department from booking to the closed semester, and changes of dates.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment } = require('../../_infra/factories');
const { semesterCollege, expectOk, BATCH } = require('../../_infra/semesterCollege');
const M = require('../../../models');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const { getTimetable, invalidateEffectiveCache } = require('../../../services/timetableEffective');
const { assertWritable } = require('../../../services/terms/termOf');
const { semestersOf } = require('../../../services/terms/results');
const backups = require('../../../services/backupRestoreService');
const passwordCheck = require('../../../services/passwordCheck');
const switchJob = require('../../../jobs/termRollover');
const closeJob = require('../../../jobs/termClose');
const maintenance = require('../../../jobs/systemMaintenance');
const { generateDailyClassSessions } = require('../../../jobs/dayStart');

const START = '2027-01-04';

describe('Semester change, phase 6', () => {
  let clock; let app; let c;
  const { createFullBackup } = backups;
  const { allowed } = passwordCheck;
  const id = x => String(x._id);
  const term = t => M.Term.findOne({ trackId: t.trackId }).lean();
  const semesters = async i => (await semestersOf(await M.Student.findById(c.students[i].user._id).lean())).map(s => [s.semester, s.status, s.held, s.present, s.pct]);
  const withPassword = async run => { passwordCheck.allowed = async () => true; try { return await run(); } finally { passwordCheck.allowed = allowed; } };
  const book = async () => expectOk(await c.as(c.sudo, 'post', '/rollovers', { batches: [BATCH], startDate: START, plannedEnd: '2027-05-08', windowStart: '2027-01-03T20:00:00+05:30', minutes: 120 })).data[0];
  async function switchNow() {
    clock.setTime('2027-01-03T20:01:00+05:30');
    await maintenance.tick(new Date());
    await switchJob.run();
    const rollover = await M.TermRollover.findOne().sort({ createdAt: -1 }).lean();
    assert.equal(rollover.status, 'done', rollover.error);
    return rollover;
  }
  const mark = async (date, statuses) => {
    await generateDailyClassSessions(date); // the job of the morning
    const session = await M.ClassSession.findOne({ classId: id(c.cls), date, periodNumber: 1 }).lean();
    const lesson = c.lessons.IV.find(l => id(l.subject) === String(session.subjectId)) || c.lessons.IV[0];
    const who = c.teachers.find(t => id(t.user) === id(lesson.teacher));
    return c.as(who, 'post', '/attendance', { sessionId: id(session), classId: id(c.cls), subjectId: id(lesson.subject), date, periodNumber: 1, records: c.students.map((s, i) => ({ studentId: s.trackId, status: statuses[i] })) });
  };

  before(async () => {
    clock = freezeIST('2026-12-15T10:00:00+05:30');
    await startMongo({ replicaSet: true });
    app = getApp();
    backups.createFullBackup = async () => ({ status: 'completed', backupId: 'BKP-TEST' });
  });
  after(async () => { backups.createFullBackup = createFullBackup; clock.restore(); await stopMongo({ drop: true }); });
  beforeEach(async () => {
    clock.setTime('2026-12-15T10:00:00+05:30');
    await clearDatabase();
    invalidateSettingsCache();
    invalidateEffectiveCache();
    require('../../../services/systemMaintenance.service').clearScheduledCache();
    c = await semesterCollege(app, { start: START, registerDays: ['2026-12-10', '2026-12-11'] });
  });

  it('a trial by one department, from booking to the closed semester', async () => {
    const [advisor, plain] = c.teachers;
    // The HOD sees what is missing, chooses the hall; the advisor chooses the rep
    let [ahead] = expectOk(await c.as(c.hod, 'get', '/class-terms')).data.coming;
    assert.deepEqual([ahead.semester, ahead.booked, ahead.daysLeft, ahead.classes.map(x => x.problems.map(p => p.code))], [4, false, 20, [['TIMETABLE']]]);
    const plan = `/class-terms/${id(c.cls)}/plan`;
    const options = expectOk(await c.as(c.hod, 'get', plan)).data;
    assert.deepEqual([options.hallNow, options.rooms.length, options.students.length, options.rights], [c.oldRoom, 2, 3, { hall: true, reps: true }]);
    expectOk(await c.as(c.hod, 'put', plan, { roomId: c.rooms[c.newRoom] }));
    assert.equal((await c.as(advisor, 'put', plan, { roomId: c.rooms[c.oldRoom] })).status, 403);
    assert.equal((await c.as(plain, 'put', plan, { repTrackIds: [c.students[1].trackId] })).status, 403);
    expectOk(await c.as(advisor, 'put', plan, { repTrackIds: [c.students[1].trackId] }));
    assert.equal((await M.Class.findById(c.cls._id).lean()).hallNo, c.oldRoom, 'the running semester keeps its hall');

    await c.pushFour();
    await book();
    [ahead] = expectOk(await c.as(c.hod, 'get', '/class-terms')).data.coming;
    assert.deepEqual([ahead.booked, ahead.classes[0].problems, ahead.classes[0].warnings, ahead.classes[0].hallNo, ahead.classes[0].reps], [true, [], [], c.newRoom, 1]);

    // The HOD reads the checks of the booked switch, and can change none of it
    const { trackId } = await M.TermRollover.findOne().lean();
    assert.equal(expectOk(await c.as(c.hod, 'get', `/rollovers/${trackId}/readiness`)).data.ready, true);
    const later = { startDate: '2027-01-11', windowStart: '2027-01-10T20:00:00+05:30', minutes: 120 };
    assert.equal((await c.as(c.hod, 'patch', `/rollovers/${trackId}`, later)).status, 403);
    assert.equal((await c.as(c.hod, 'patch', `/terms/${c.four.trackId}/dates`, { startDate: '2027-01-11' })).status, 403);
    assert.equal((await c.as(c.hod, 'post', `/rollovers/${trackId}/cancel`, { reason: 'Not now' })).status, 403);

    // The banner begins a week before
    const banner = async who => (expectOk(await c.as(who, 'get', '/settings/live-broadcasts')).items || []).filter(i => i.source === 'semester_switch').map(i => i.message);
    assert.deepEqual(await banner(plain), []);
    clock.setTime('2026-12-28T09:00:00+05:30');
    assert.match((await banner(plain))[0], /^II year moves to Sem IV on 4 January\. Muster is closed from 3 January/);
    assert.equal((await banner(c.students[0])).length, 1);

    await switchNow();
    const cls = await M.Class.findById(c.cls._id).lean();
    assert.deepEqual([cls.sem, cls.hallNo, cls.repTrackIds, id({ _id: cls.advisorTeacherId })], ['IV', c.newRoom, [c.students[1].trackId], id(advisor.user)]);
    clock.setTime('2027-01-04T10:00:00+05:30');
    assert.deepEqual(await banner(plain), []);
    assert.ok((await mark(START, ['P', 'P', 'AB'])).status < 300);
    clock.setTime('2027-01-05T10:00:00+05:30'); // percentages count up to yesterday
    assert.deepEqual(await semesters(0), [[4, 'active', 1, 1, 100], [3, 'correcting', 2, 1, 50]]);

    // The teachers see until when Sem III can be corrected, and it can
    clock.setTime('2027-01-18T10:00:00+05:30');
    const { open } = expectOk(await c.as(plain, 'get', '/class-terms')).data;
    assert.deepEqual(open, [{ batch: BATCH, semester: 3, until: '2027-01-18', classes: [cls.name] }]);
    assert.equal((await assertWritable(cls._id, '2026-12-10')).sem, 3);
    assert.deepEqual(await closeJob.run(), [], 'the last day still counts');

    // Day 16: closed, final, and nothing moves any more
    clock.setTime('2027-01-19T01:00:00+05:30');
    assert.deepEqual(await closeJob.run(), [c.three.trackId]);
    assert.deepEqual(await closeJob.run(), []);
    const three = await term(c.three);
    assert.deepEqual([three.status, three.history.at(-1).change], ['closed', 'closed']);
    const results = await M.TermResult.find({ termId: c.three.trackId }).lean();
    assert.deepEqual([results.length, results.every(r => r.final), results.map(r => r.pct).sort((a, b) => a - b)], [3, true, [50, 100, 100]]);
    await assert.rejects(assertWritable(cls._id, '2026-12-10'), { code: 'TERM_CLOSED' });
    assert.deepEqual(expectOk(await c.as(plain, 'get', '/class-terms')).data.open, []);
    assert.deepEqual(await semesters(0), [[4, 'active', 1, 1, 100], [3, 'closed', 2, 1, 50]]);
  });

  it('a student reads the own semesters only, a teacher of another department none', async () => {
    const path = i => `/students/${c.students[i].trackId}/terms`;
    assert.deepEqual(expectOk(await c.as(c.students[0], 'get', path(0))).data.map(s => [s.semester, s.held, s.pct]), [[3, 2, 50]]);
    assert.equal((await c.as(c.students[0], 'get', path(1))).status, 403);
    assert.equal(expectOk(await c.as(c.hod, 'get', path(1))).data[0].pct, 100);
    const other = await createDepartment({ code: 'MEC', name: 'Mechanical' });
    const stranger = await mintAuthSession('teacher', { fullName: 'Someone Else', deptId: other._id, department: 'MEC', deptCode: 'MEC' });
    assert.equal((await c.as(stranger, 'get', path(1))).status, 403);
    assert.equal((await c.as(stranger, 'get', `/class-terms/${id(c.cls)}/plan`)).status, 403);
    const hod = await mintAuthSession('hod', { fullName: 'Another HOD', deptId: other._id, department: 'MEC', deptCode: 'MEC' });
    assert.equal((await c.as(hod, 'put', `/class-terms/${id(c.cls)}/plan`, { roomId: '' })).status, 403);
    assert.deepEqual(expectOk(await c.as(hod, 'get', '/class-terms')).data.coming, []);
  });

  it('class reps must be of the class, at most two, and a choice can be cleared', async () => {
    const plan = body => c.as(c.hod, 'put', `/class-terms/${id(c.cls)}/plan`, body);
    const stranger = await mintAuthSession('student', { fullName: 'Not here', deptId: c.dept._id });
    assert.equal((await plan({ repTrackIds: [stranger.trackId] })).status, 400);
    assert.equal((await plan({ repTrackIds: c.students.map(s => s.trackId) })).status, 400);
    assert.equal((await plan({})).status, 400);
    expectOk(await plan({ repTrackIds: [c.students[0].trackId], roomId: c.rooms[c.newRoom] }));
    expectOk(await plan({ repTrackIds: [], roomId: '' }));
    const { plan: saved } = await M.ClassTerm.findOne({ classId: c.cls._id }).lean();
    assert.deepEqual([saved.hallNo, saved.roomId, saved.repTrackIds], ['', null, []]);
  });

  it('a booked date moves the window and the approved push with it', async () => {
    await c.pushFour();
    const { trackId } = await book();
    const dates = `/terms/${c.four.trackId}/dates`;
    const effect = expectOk(await c.as(c.sudo, 'post', `${dates}/preview`, { startDate: '2027-01-11', plannedEnd: '2027-05-15' })).data;
    assert.deepEqual([effect.status, effect.registers, effect.pushes, effect.window.startTime], ['scheduled', 0, 1, '2027-01-10T14:30:00.000Z']);
    assert.equal((await term(c.four)).startDate, START, 'the preview saves nothing');
    assert.match((await c.as(c.sudo, 'post', `${dates}/preview`, { startDate: '2027-01-10' })).body.error, /Sunday/);
    expectOk(await c.as(c.sudo, 'patch', dates, { startDate: '2027-01-11', plannedEnd: '2027-05-15' }));
    const [rollover, win, commit, four] = [await M.TermRollover.findOne({ trackId }).lean(), await M.SystemMaintenanceWindow.findOne({ status: 'scheduled' }).lean(), await M.TimetableCommit.findOne().lean(), await term(c.four)];
    assert.deepEqual([rollover.effectiveDate, win.startTime.toISOString(), commit.effectiveDateKey, four.startDate, four.plannedEnd], ['2027-01-11', '2027-01-10T14:30:00.000Z', '2027-01-11', '2027-01-11', '2027-05-15']);
  });

  describe('the first day of the running semester', () => {
    const at = '2027-01-08T10:00:00+05:30';
    const dates = () => `/terms/${c.four.trackId}/dates`;
    const change = (body, who = c.sudo) => c.as(who, 'patch', dates(), { plannedEnd: '2027-05-08', reason: 'The circular named the wrong day', ...body });
    const saved = async () => (await M.ClassAttendance.find().sort({ date: 1 }).lean()).map(a => [a.sem, a.year, a.termId === c.four.trackId ? 'IV' : 'III']);

    beforeEach(async () => {
      await c.pushFour();
      await book();
      await switchNow();
      for (const [day, own] of [['2027-01-04', ['P', 'AB', 'P']], ['2027-01-05', ['P', 'AB', 'P']], ['2027-01-06', ['P', 'P', 'AB']]]) {
        clock.setTime(`${day}T10:00:00+05:30`);
        const res = await mark(day, own);
        assert.ok(res.status < 300, JSON.stringify(res.body));
      }
      clock.setTime(at);
    });

    it('shows the registers first, needs a sudo admin, a reason and the password, and then both semesters follow', async () => {
      const editor = await mintAuthSession('teacher', { fullName: 'Office Editor', deptId: c.dept._id, pageRights: { accessRole: 'subAdmin', version: 1, grants: [{ page: 'manage', module: '*', accessRole: 'subAdmin', scope: 'institution', actions: ['view', 'edit'], enabled: true }] } });
      const effect = expectOk(await c.as(editor, 'post', `${dates()}/preview`, { startDate: '2027-01-06', plannedEnd: '2027-05-08' })).data;
      assert.deepEqual([effect.registers, effect.days, effect.classes, effect.students, effect.fromSemester, effect.toSemester], [2, ['2027-01-04', '2027-01-05'], 1, 3, 4, 3]);
      assert.deepEqual(effect.subjects.map(s => s.registers), [1, 1]);
      assert.ok(effect.subjects.every(s => /^CSE IV S/.test(s.name)), JSON.stringify(effect.subjects));
      assert.deepEqual([await semesters(1), (await saved()).length], [[[4, 'active', 3, 1, 33.3], [3, 'correcting', 2, 2, 100]], 5]);

      const to = { startDate: '2027-01-06' };
      assert.equal((await change(to, editor)).status, 403);
      assert.equal((await change({ ...to, reason: '' })).body.code, 'REASON');
      assert.equal((await change(to)).body.code, 'CONFIRM_PASSWORD');
      assert.deepEqual((await saved()).map(r => r[0]), [3, 3, 4, 4, 4], 'nothing was saved yet');

      const done = expectOk(await withPassword(() => change(to))).data;
      assert.equal(done.effect.registers, 2);
      assert.deepEqual(await saved(), [[3, 2, 'III'], [3, 2, 'III'], [3, 2, 'III'], [3, 2, 'III'], [4, 2, 'IV']]);
      assert.deepEqual(await semesters(1), [[4, 'active', 1, 1, 100], [3, 'correcting', 4, 2, 50]]);
      const [three, four] = [await term(c.three), await term(c.four)];
      assert.deepEqual([three.endDate, three.correctionClosesOn, four.startDate], ['2027-01-05', '2027-01-20', '2027-01-06']);
      assert.deepEqual(['from', 'to', 'reason', 'by'].map(k => four.history.at(-1)[k]), [START, '2027-01-06', 'The circular named the wrong day', 'Sudha Rao']);
      // The days in between show the old timetable, and its teachers may correct them
      assert.equal((await getTimetable(c.cls._id, '2027-01-04')).slots.Monday_1.subject, 'CSE III S0');
      assert.equal((await getTimetable(c.cls._id, '2027-01-06')).slots.Monday_1.subject, 'CSE IV S0');
      assert.deepEqual((await M.Assignment.find({ termId: c.three.trackId }).distinct('endedAt')).map(d => d.toISOString()), ['2027-01-05T18:29:59.000Z']);
      assert.equal((await assertWritable(c.cls._id, '2027-01-05')).sem, 3);

      // And back again: everything as it was
      expectOk(await withPassword(() => change({ startDate: START })));
      assert.deepEqual((await saved()).map(r => r[0]), [3, 3, 4, 4, 4]);
      assert.deepEqual(await semesters(1), [[4, 'active', 3, 1, 33.3], [3, 'correcting', 2, 2, 100]]);
      assert.equal((await getTimetable(c.cls._id, '2027-01-04')).slots.Monday_1.subject, 'CSE IV S0');
      assert.equal((await term(c.three)).correctionClosesOn, '2027-01-18');
    });

    it('refuses a day that cannot be right, and every change after the 15 days', async () => {
      const refused = async (startDate, pattern) => assert.match((await change({ startDate })).body.error, pattern);
      await refused('2027-01-11', /cannot start later than today/);
      await refused('2027-01-03', /Sunday/);
      await refused('2026-12-24', /for corrections would be over already/);
      assert.equal((await c.as(c.sudo, 'patch', `/terms/${c.three.trackId}/dates`, { startDate: '2026-06-23' })).body.code, 'TERM_IN_USE');
      clock.setTime('2027-01-19T10:00:00+05:30');
      await refused('2027-01-06', /in the first 15 days only/);
      // The last teaching day is information only
      expectOk(await change({ startDate: START, plannedEnd: '2027-05-15' }));
      assert.equal((await term(c.four)).plannedEnd, '2027-05-15');
      assert.deepEqual((await saved()).map(r => r[0]), [3, 3, 4, 4, 4]);
    });

    it('waits while a switch is running', async () => {
      const held = await require('../../../services/terms/lock').acquire();
      try {
        const res = await withPassword(() => change({ startDate: '2027-01-06' }));
        assert.deepEqual([res.status, res.body.code], [409, 'TERM_SWITCH_RUNNING']);
      } finally { await held.release(); }
    });
  });

  it('a switch cannot be taken back once the old semester is closed', async () => {
    await c.pushFour();
    const { trackId } = await book();
    await switchNow();
    clock.setTime('2027-01-19T10:00:00+05:30');
    assert.match(expectOk(await c.as(c.sudo, 'get', `/rollovers/${trackId}`)).data.undoRefused, /Sem III is closed/);
  });

  it('an academic year with registers is hidden, not deleted', async () => {
    await M.Year.updateOne({}, { $set: { isCurrent: false } });
    await M.Term.deleteMany({});
    const year = await M.Year.findOne().lean();
    const res = await c.as(c.sudo, 'delete', `/year/${id(year)}`);
    assert.deepEqual([res.status, res.body.code], [409, 'YEAR_IN_USE']);
  });
});
