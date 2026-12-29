'use strict';

// Semester change, phase 4: the next semester's timetable is prepared while the current one runs.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { createDepartment, createClass, createSubject } = require('../../_infra/factories');
const M = require('../../../models');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const { getTimetable, invalidateEffectiveCache } = require('../../../services/timetableEffective');
const { executeDeployPipeline } = require('../../../services/timetableDeploy');
const { detectConflictsV2 } = require('../../../services/timetableConflicts');
const { verifyTeacherAssignment } = require('../../../utils/assignmentAuth');
const { buildWorkspaceSnapshot } = require('../../../services/autogen/snapshot');
const { ensureDefaultWorkspace } = require('../../../services/devDrafts');
const { proposeAllocations } = require('../../../services/staffAllocator');
const goLive = require('../../../jobs/timetableGoLive');
const { generateDailyClassSessions } = require('../../../jobs/dayStart');

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const NEW_START = '2027-01-04';

describe('Semester change, phase 4', () => {
  let clock; let app; let cse; let it_; let cls; let other; let terms; let rooms;
  const as = (who, method, path, body) => { const r = request(app)[method](`/api${path}`).set('Authorization', `Bearer ${who.token}`); return body ? r.send(body) : r; };
  const ok = (res, code = 200) => { assert.equal(res.status, code, JSON.stringify(res.body).slice(0, 1500)); return res.body; };

  /** One subject per period of the day, moved on by one each day: 45 periods, no gap. */
  const fullGrid = (lessons, room) => DAYS.flatMap((day, d) => Array.from({ length: 9 }, (_, p) => {
    const { subject, teacher } = lessons[(p + d) % 9];
    return { day, period: p + 1, span: 1, subject: subject.name, subjectId: String(subject._id), teacher: teacher.fullName, teacherId: String(teacher._id), teacherTrackId: teacher.trackId, room, roomId: rooms[room], kind: 'theory' };
  }));

  /** A department with a HOD, a coordinator, nine teachers and nine subjects for each semester. */
  async function college(code) {
    const dept = await createDepartment({ code, name: `Dept ${code}` });
    const hod = await mintAuthSession('hod', { fullName: `HOD ${code}`, deptId: dept._id, department: code, deptCode: code });
    const ttc = await mintAuthSession('teacher', { fullName: `Coordinator ${code}`, deptId: dept._id, department: code, deptCode: code });
    await M.Department.updateOne({ _id: dept._id }, { $set: { hodId: hod.user._id } });
    await M.RoleAssignment.create({ role: 'ttCoordinator', scopeType: 'department', scopeId: dept._id, deptId: dept._id, teacherId: ttc.user._id, teacherTrackId: ttc.trackId, teacherName: ttc.user.fullName, active: true });
    const teachers = [];
    for (let i = 0; i < 9; i += 1) teachers.push((await mintAuthSession('teacher', { fullName: `Teacher ${code}${i}`, deptId: dept._id, department: code, deptCode: code })).user);
    const lessons = {};
    for (const sem of ['III', 'IV', 'V', 'VI']) {
      lessons[sem] = [];
      for (let i = 0; i < 9; i += 1) lessons[sem].push({ subject: await createSubject(dept, { name: `${code} ${sem} S${i}`, code: `${code}${sem}${i}` }), teacher: teachers[i] });
    }
    return { dept, hod, ttc, teachers, lessons };
  }

  const coming = async (who) => ok(await as(who, 'post', '/timetable/workspaces/coming', { academicYear: '2026-2027', half: 'Even' }), 201).workspace;
  const mainDrafts = () => ensureDefaultWorkspace({ deptId: cse.dept._id, deptName: 'CSE', force: true });
  const fill = (ws, c, grid) => M.WorkspaceClassDraft.updateOne({ workspaceId: ws._id, classId: c._id }, { $set: { grid }, $inc: { revision: 1 } });
  async function push(college_, ws, body = {}) {
    const { ttc, hod } = college_;
    const sent = ok(await as(ttc, 'post', `/timetable/workspaces/${ws._id}/submit`, body));
    const id = sent.trackId || sent.commit?.trackId;
    ok(await as(hod, 'post', `/timetable/commits/${id}/approve`, { comment: 'Fine' }));
    ok(await as(ttc, 'post', `/timetable/commits/${id}/commit`, {}));
    return M.TimetableCommit.findOne({ trackId: id });
  }
  const live = async (c, sem, trackId) => M.SectionTimetable.create({
    classId: c._id, className: c.name, deptId: c.deptId, headTrackId: trackId, headVersion: 1, headSeq: 1, deployedAt: new Date('2026-06-20'),
    slots: Object.fromEntries(fullGrid(cse.lessons[sem], 'A101').map(s => [`${s.day}_${s.period}`, s]))
  });
  /** What the switch job does before it deploys (phase 5): the semester of the batch changes. */
  async function switchTerm(batch, from, to, place) {
    await M.Term.updateOne({ batch, semester: from }, { $set: { status: 'correcting', endDate: '2027-01-03', correctionClosesOn: '2027-01-18' } });
    await M.Term.updateOne({ batch, semester: to }, { $set: { status: 'active' } });
    await M.Class.updateMany({ batch }, { $set: place });
    const term = await M.Term.findOne({ batch, semester: to }).lean();
    return { dateKey: term.startDate, moving: new Map([[batch, term]]) };
  }

  before(async () => {
    clock = freezeIST('2026-12-15T10:00:00+05:30');
    await startMongo({ replicaSet: true });
    app = getApp();
  });
  after(async () => { clock.restore(); await stopMongo({ drop: true }); });

  beforeEach(async () => {
    clock.setTime('2026-12-15T10:00:00+05:30');
    await clearDatabase();
    invalidateSettingsCache();
    invalidateEffectiveCache();
    rooms = {};
    for (const hallNo of ['A101', 'A102', 'B101']) rooms[hallNo] = String((await M.Room.create({ hallNo, name: hallNo, status: 'Available', capacity: 60 }))._id);
    cse = await college('CSE');
    it_ = await college('IT');
    cls = await createClass(cse.dept, { name: '25-29 CSE-A', section: 'A', year: 'II', sem: 'III', batch: '2025-2029', timingSetCode: 'SET_2' });
    other = await createClass(it_.dept, { name: '25-29 IT-A', section: 'A', year: 'II', sem: 'III', batch: '2025-2029', timingSetCode: 'SET_2' });
    const [three, four] = await M.Term.create([
      { batch: '2025-2029', semester: 3, startDate: '2026-06-22', status: 'active' },
      { batch: '2025-2029', semester: 4, startDate: NEW_START, status: 'planned' }
    ]);
    terms = { three: three.trackId, four: four.trackId };
  });

  it('a workspace for the coming semester needs its dates, is made once, and starts empty', async () => {
    await M.Term.deleteOne({ trackId: terms.four });
    assert.equal((await as(cse.ttc, 'post', '/timetable/workspaces/coming', { academicYear: '2026-2027', half: 'Even' })).body.code, 'TERM_NOT_PLANNED');
    terms.four = (await M.Term.create({ batch: '2025-2029', semester: 4, startDate: NEW_START, status: 'planned' })).trackId;
    await live(cls, 'III', 'OLD-1');
    const offered = ok(await as(cse.ttc, 'get', '/timetable/workspaces/coming')).semesters;
    assert.deepEqual(offered.map(s => [s.label, s.classes.map(c => [c.name, c.semester, c.note])]), [['Even 2026-2027', [['25-29 CSE-A', 4, 'For Sem IV, from 4 January 2027']]]]);
    const ws = await coming(cse.ttc);
    const again = ok(await as(cse.ttc, 'post', '/timetable/workspaces/coming', { academicYear: '2026-2027', half: 'Even' }));
    assert.equal(again.workspace._id, ws._id);
    const drafts = await M.WorkspaceClassDraft.find({ workspaceId: ws._id }).lean();
    assert.deepEqual(drafts.map(d => [String(d.classId), d.termId, d.grid.length, d.baseTrackId]), [[String(cls._id), terms.four, 0, null]]);
    // Only the coordinator prepares it
    assert.equal((await as(cse.hod, 'post', '/timetable/workspaces/coming', { academicYear: '2026-2027', half: 'Even' })).status, 403);
  });

  it('a full Sem IV timetable is approved while Sem III runs, and Sem III can still be fixed', async () => {
    await live(cls, 'III', 'OLD-1');
    const ws = await coming(cse.ttc);
    await fill(ws, cls, fullGrid(cse.lessons.IV, 'A101'));
    const four = await push(cse, ws);
    assert.deepEqual([four.status, four.termId, four.forNewTerm, four.effectiveDateKey, four.goLiveAt.toISOString()], ['committed', terms.four, true, NEW_START, '2027-01-03T18:30:00.000Z']);

    // Sem III is still the live timetable, and its own draft can be pushed
    const today = await getTimetable(cls._id, '2026-12-16');
    assert.equal(today.slots.Monday_1.subject, 'CSE III S0');
    const mainWs = await mainDrafts();
    const fixed = fullGrid(cse.lessons.III, 'A101').map(s => (s.day === 'Monday' && s.period === 1 ? { ...s, room: 'A102', roomId: rooms.A102 } : s));
    await M.WorkspaceClassDraft.updateOne({ workspaceId: mainWs._id, classId: cls._id }, { $set: { grid: fixed, baseTrackId: 'OLD-1' }, $inc: { revision: 1 } });
    const three = await push(cse, mainWs, { effectiveDate: '2026-12-23' });
    assert.deepEqual([three.termId, three.forNewTerm], [terms.three, false]);

    // From the first day of Sem IV its approved timetable is shown in the week before
    clock.setTime('2026-12-29T10:00:00+05:30');
    await M.TimetableCommit.updateOne({ trackId: four.trackId }, { $set: { 'viewRun.status': 'completed', 'viewRun.perClass.0.status': 'completed' } });
    invalidateEffectiveCache();
    assert.equal((await getTimetable(cls._id, '2027-01-04')).slots.Monday_1.subject, 'CSE IV S0');
    assert.equal((await getTimetable(cls._id, '2026-12-30')).slots.Monday_1.subject, 'CSE III S0');
  });

  it('a normal push goes live on its own day', async () => {
    await live(cls, 'III', 'OLD-1');
    const mainWs = await mainDrafts();
    const fixed = fullGrid(cse.lessons.III, 'A101').map(s => (s.day === 'Monday' && s.period === 1 ? { ...s, room: 'A102', roomId: rooms.A102 } : s));
    await M.WorkspaceClassDraft.updateOne({ workspaceId: mainWs._id, classId: cls._id }, { $set: { grid: fixed, baseTrackId: 'OLD-1' }, $inc: { revision: 1 } });
    const three = await push(cse, mainWs, { effectiveDate: '2026-12-23' });
    clock.setTime('2026-12-23T06:00:00+05:30');
    const res = await executeDeployPipeline(three, { window: { status: 'active', startTime: new Date('2026-12-23T05:30:00+05:30'), endTime: new Date('2026-12-23T06:30:00+05:30') } });
    assert.equal(res.error, undefined);
    assert.equal(res.ok, true);
    assert.equal((await M.SectionTimetable.findOne({ classId: cls._id }).lean()).slots.Monday_1.room, 'A102');
  });

  it('a Sem IV push goes live with the switch only, whole, and leaves the Sem III assignments', async () => {
    await live(cls, 'III', 'OLD-1');
    const old = await M.Assignment.create({ classId: String(cls._id), subjectId: String(cse.lessons.III[0].subject._id), teacherId: String(cse.teachers[0]._id), source: 'timetable', termId: terms.three, endedAt: new Date('2027-01-03T20:00:00+05:30') });
    const ws = await coming(cse.ttc);
    await fill(ws, cls, fullGrid(cse.lessons.IV, 'A101'));
    const four = await push(cse, ws);

    const booked = await as(cse.ttc, 'post', `/timetable/commits/${four.trackId}/book-window`, { startTime: '2027-01-04T06:00:00+05:30', durationMinutes: 30 });
    assert.equal(booked.body.code, 'GOES_LIVE_WITH_SWITCH', JSON.stringify(booked.body));
    clock.setTime('2027-01-04T00:05:00+05:30');
    await goLive.checkAndDeployScheduledCommits();
    assert.equal((await M.SectionTimetable.findOne({ classId: cls._id }).lean()).headTrackId, 'OLD-1');
    const refused = await executeDeployPipeline(four.trackId);
    assert.match(refused.error, /semester switch/);

    const termSwitch = await switchTerm('2025-2029', 3, 4, { year: 'II', sem: 'IV' });
    const res = await executeDeployPipeline(four.trackId, { termSwitch });
    assert.equal(res.error, undefined);
    assert.equal(res.ok, true);
    const section = await M.SectionTimetable.findOne({ classId: cls._id }).lean();
    assert.deepEqual([section.headTrackId, section.slots.Monday_1.subject], [four.trackId, 'CSE IV S0']);
    assert.equal((await M.TimetableVersion.findOne({ commitTrackId: four.trackId }).lean()).termId, terms.four);
    const rows = await M.Assignment.find({ classId: String(cls._id) }).lean();
    assert.deepEqual([rows.filter(r => r.termId === terms.four && !r.endedAt).length, rows.filter(r => r.termId === terms.three).map(r => String(r._id))], [9, [String(old._id)]]);
  });

  it('a Sem III fix made after the Sem IV push does not leak into Sem IV', async () => {
    await live(cls, 'III', 'OLD-1');
    const ws = await coming(cse.ttc);
    await fill(ws, cls, fullGrid(cse.lessons.IV, 'A101'));
    const four = await push(cse, ws);
    // The live Sem III timetable changes after the Sem IV push was approved
    await M.SectionTimetable.updateOne({ classId: cls._id }, { $set: { headTrackId: 'OLD-2', 'slots.Monday_1.room': 'B999' } });
    const mainWs = await mainDrafts();
    await M.WorkspaceClassDraft.updateOne({ workspaceId: mainWs._id, classId: cls._id }, { $set: { grid: fullGrid(cse.lessons.III, 'A101'), baseTrackId: 'OLD-2' }, $inc: { revision: 1 } });
    // It may not take effect in the new semester
    await M.Term.updateOne({ trackId: terms.four }, { $set: { status: 'scheduled' } });
    assert.equal((await as(cse.ttc, 'post', `/timetable/workspaces/${mainWs._id}/submit`, { effectiveDate: '2027-01-05' })).body.code, 'TERM_ENDS_FIRST');
    const late = await push(cse, mainWs, { effectiveDate: '2026-12-30' });

    clock.setTime('2027-01-04T00:05:00+05:30');
    const termSwitch = await switchTerm('2025-2029', 3, 4, { year: 'II', sem: 'IV' });
    assert.equal((await executeDeployPipeline(four.trackId, { termSwitch })).ok, true);
    const section = await M.SectionTimetable.findOne({ classId: cls._id }).lean();
    assert.deepEqual([section.slots.Monday_1.subject, section.slots.Monday_1.room], ['CSE IV S0', 'A101']);
    // The Sem III push that never went live stays out
    const res = await executeDeployPipeline(late.trackId, { skipWindowCheck: true });
    assert.match(res.error, /semester that has ended/);
    assert.equal((await M.SectionTimetable.findOne({ classId: cls._id }).lean()).headTrackId, four.trackId);
  });

  it('a teacher clash between two departments in the same window blocks', async () => {
    const ws = await coming(cse.ttc);
    await fill(ws, cls, fullGrid(cse.lessons.IV, 'A101'));
    await push(cse, ws);
    const wsIt = await coming(it_.ttc);
    const shared = fullGrid(it_.lessons.IV, 'B101').map(s => (s.day === 'Monday' && s.period === 1
      ? { ...s, teacher: cse.teachers[0].fullName, teacherId: String(cse.teachers[0]._id), teacherTrackId: cse.teachers[0].trackId } : s));
    await fill(wsIt, other, shared);
    const res = await as(it_.ttc, 'post', `/timetable/workspaces/${wsIt._id}/submit`, {});
    assert.equal(res.status, 400, JSON.stringify(res.body).slice(0, 500));
    assert.match(JSON.stringify(res.body.conflicts), /Teacher CSE0/);
    // On the night of the switch the whole window is checked again
    const moving = new Map([['2025-2029', await M.Term.findOne({ trackId: terms.four }).lean()]]);
    const clashes = await detectConflictsV2({ workspaceId: wsIt._id, classIds: [other._id], on: { dateKey: NEW_START, moving } });
    assert.ok(clashes.some(c => c.severity === 'hard' && c.otherClassName === cls.name), JSON.stringify(clashes.slice(0, 2)));
  });

  it('the running timetable of a batch that moves too is no clash, one that stays is', async () => {
    const senior = await createClass(cse.dept, { name: '24-28 CSE-A', section: 'A', year: 'III', sem: 'V', batch: '2024-2028', timingSetCode: 'SET_2' });
    await live(cls, 'III', 'OLD-1');
    await M.Term.create([{ batch: '2024-2028', semester: 5, startDate: '2026-06-22', status: 'active' }, { batch: '2024-2028', semester: 6, startDate: '2027-01-11', status: 'planned' }]);
    await live(senior, 'V', 'OLD-V');
    const ws = await coming(cse.ttc);
    // The same teachers at the same times as in the live Sem III timetable of the class itself, and of the seniors
    await fill(ws, cls, fullGrid(cse.lessons.IV, 'A101'));
    let res = await as(cse.ttc, 'post', `/timetable/workspaces/${ws._id}/submit`, {});
    assert.equal(res.status, 400);
    assert.match(JSON.stringify(res.body.conflicts), /24-28 CSE-A/);
    assert.doesNotMatch(JSON.stringify(res.body.conflicts), /clashes with 25-29/);
    // Once the seniors start on the same day, their Sem V timetable is gone by then
    await M.Term.updateOne({ batch: '2024-2028', semester: 6 }, { $set: { startDate: NEW_START } });
    res = await as(cse.ttc, 'post', `/timetable/workspaces/${ws._id}/submit`, {});
    ok(res);
  });

  it('AutoGen plans the new semester with its own subjects, year and timing set', async () => {
    const senior = await createClass(cse.dept, { name: '24-28 CSE-A', section: 'A', year: 'III', sem: 'VI', batch: '2024-2028', timingSetCode: 'SET_2' });
    await M.Term.create([{ batch: '2024-2028', semester: 6, startDate: '2026-06-22', status: 'active' }, { batch: '2024-2028', semester: 7, startDate: '2027-06-21', status: 'planned' }]);
    const set = (batch, semester, lessons) => M.SemesterSubjectSet.create({ trackId: `SET-${semester}`, regulation: '2025', deptId: cse.dept._id, batch, year: 'II', semester, status: 'Locked', classIds: [cls._id], subjects: lessons.map(l => ({ subjectId: l.subject._id })) });
    await set('2025-2029', 'III', cse.lessons.III);
    await set('2025-2029', 'IV', cse.lessons.IV);
    await M.ClassSubjectSet.create({ classId: cls._id, className: cls.name, rowsHash: 'x', createdBy: { userId: cse.ttc.user._id, name: 'QA' }, items: cse.lessons.III.map(l => ({ subjectId: l.subject._id, subjectName: l.subject.name, teacherId: l.teacher._id })) });
    await live(cls, 'III', 'OLD-1');
    const names = snap => Object.values(snap.classConfigs)[0].subjects.map(s => s.name || s.subjectName).sort();
    const ws = await M.TimetableWorkspace.findById((await coming(cse.ttc))._id).lean();
    const snap = await buildWorkspaceSnapshot({ workspaceId: String(ws._id), targetClassIds: [String(cls._id)] });
    assert.deepEqual(names(snap), cse.lessons.IV.map(l => l.subject.name));
    // A class that goes from year III to IV changes its timing set too
    ok(await as(cse.ttc, 'post', '/timetable/workspaces/coming', { academicYear: '2027-2028', half: 'Odd' }), 201);
    const odd = await M.TimetableWorkspace.findOne({ 'targetTerm.half': 'Odd' }).lean();
    const next = await require('../../../services/terms/target').targetOf(odd);
    assert.deepEqual((c => [c.year, c.sem, c.timingSetCode])(next.asTarget(senior.toObject())), ['IV', 'VII', 'SET_1']);
  });

  it('a teacher who left a class can still correct the days before, and no later one', async () => {
    const [l] = cse.lessons.III;
    await M.Assignment.create({ classId: String(cls._id), subjectId: String(l.subject._id), teacherId: l.teacher.trackId, termId: terms.three, endedAt: new Date('2026-12-10T18:00:00+05:30') });
    const may = date => verifyTeacherAssignment({ role: 'teacher', trackId: l.teacher.trackId, _id: l.teacher._id }, String(cls._id), String(l.subject._id), { date });
    // The class is theirs on that day; what is missing in this test is only the period in the timetable
    assert.match((await may('2026-12-10')).reason, /You are assigned to this class/);
    assert.doesNotMatch((await may('2026-12-11')).reason, /You are assigned to this class/);
  });

  it('the sessions of a day use the periods of the class, not the default ones', async () => {
    const set = (code, start, end, isDefault) => M.TimingSet.create({ code, name: code, isDefault, periods: [{ periodNumber: 1, start, end }] });
    await set('SET_1', '08:30', '09:15', true);
    const two = await set('SET_2', '08:45', '09:30', false);
    await live(cls, 'III', 'OLD-1');
    await generateDailyClassSessions('2026-12-16', { classIds: [cls._id] });
    const session = await M.ClassSession.findOne({ classId: String(cls._id), periodNumber: 1 }).lean();
    assert.deepEqual([session.start, session.timingSetId], ['08:45', String(two._id)]);
  });

  it('the page is told what a draft of the coming semester is for, and shows no lesson of the running one', async () => {
    await live(cls, 'III', 'OLD-1');
    // A batch that goes from Sem II to III also changes its year and its timing set
    const junior = await createClass(cse.dept, { name: '26-30 CSE-A', section: 'A', year: 'I', sem: 'II', batch: '2026-2030', timingSetCode: 'SET_1' });
    await M.Term.create({ batch: '2026-2030', semester: 3, startDate: '2027-06-21', status: 'planned' });
    const ws = await coming(cse.ttc);
    const note = 'For Sem IV, from 4 January 2027';
    assert.deepEqual(ok(await as(cse.ttc, 'get', '/timetable/workspaces')).workspaces.find(w => w._id === ws._id).comingNotes, [note]);
    assert.deepEqual(ok(await as(cse.ttc, 'get', `/timetable/workspaces/${ws._id}`)).drafts.map(d => d.comingNote), [note]);
    const section = ok(await as(cse.ttc, 'get', `/timetable/section/${cls._id}?env=development&workspaceId=${ws._id}`));
    assert.deepEqual(section.coming, { year: 'II', sem: 'IV', timingSetCode: 'SET_2', startDate: NEW_START, note });
    assert.equal(Object.keys(section.slots).length, 0);
    const source = ok(await as(cse.ttc, 'get', `/timetable/slot-source?env=development&workspaceId=${ws._id}`)).data;
    assert.deepEqual(source.filter(r => Object.keys(r.slots).length), [], 'the Sem III lessons are over by then');
    const dates = ok(await as(cse.ttc, 'get', `/timetable/workspaces/${ws._id}/calendar-dates?classIds=${cls._id}`));
    assert.deepEqual(dates.fixed, { dateKey: NEW_START, reason: '', notes: [note] });

    const next = ok(await as(cse.ttc, 'post', '/timetable/workspaces/coming', { academicYear: '2027-2028', half: 'Odd' }), 201).workspace;
    const place = ok(await as(cse.ttc, 'get', `/timetable/section/${junior._id}?env=development&workspaceId=${next._id}`)).coming;
    assert.deepEqual([place.year, place.sem, place.timingSetCode], ['II', 'III', 'SET_2']);

    const main = ok(await as(cse.ttc, 'get', `/timetable/section/${cls._id}?env=development`));
    assert.equal(main.coming, null, 'the main drafts are for the running semester');
    const mainSource = ok(await as(cse.ttc, 'get', '/timetable/slot-source?env=development')).data.find(r => r.classId === String(cls._id));
    assert.equal(Object.keys(mainSource.slots).length, 45);
  });

  it('assignments: bulk save leaves earlier semesters alone, and a hand-made one can be copied', async () => {
    const admin = await mintAuthSession('sudo', { fullName: 'Admin' });
    const { subject, teacher } = cse.lessons.III[0];
    const base = { classId: String(cls._id), className: cls.name, hallNo: 'A101', teacherId: String(teacher._id), teacherName: teacher.fullName };
    await M.Term.create({ batch: '2025-2029', semester: 2, startDate: '2026-01-05', endDate: '2026-06-21', status: 'closed' });
    const two = await M.Term.findOne({ batch: '2025-2029', semester: 2 }).lean();
    const old = await M.Assignment.create({ ...base, subjectId: String(subject._id), subjectName: subject.name, termId: two.trackId, endedAt: new Date('2026-06-22') });
    const made = await M.Assignment.create({ ...base, subjectId: String(cse.lessons.III[1].subject._id), source: 'timetable', termId: two.trackId, endedAt: new Date('2026-06-22') });

    ok(await as(admin, 'post', '/assignments/bulk', { classId: String(cls._id), assignments: [{ subjectId: String(cse.lessons.III[2].subject._id), teacherId: String(teacher._id), hallNo: 'A101' }] }), 201);
    assert.equal(await M.Assignment.countDocuments({ endedAt: { $ne: null } }), 2, 'history is still there');
    const now = ok(await as(admin, 'get', `/assignments?classId=${cls._id}`));
    assert.deepEqual(now.map(a => a.termId), [terms.three], 'the list shows the running semester only, tagged with it');
    const earlier = ok(await as(admin, 'get', `/assignments?classId=${cls._id}&ended=true`));
    assert.deepEqual(earlier.map(a => a.semester), ['II', 'II']);

    assert.equal(ok(await as(admin, 'post', `/assignments/${old._id}/copy`), 201).data.termId, terms.three);
    assert.equal((await as(admin, 'post', `/assignments/${old._id}/copy`)).status, 409, 'not twice');
    assert.equal((await as(admin, 'post', `/assignments/${made._id}/copy`)).body.code, 'NOT_COPYABLE');
    assert.equal((await as(admin, 'post', `/assignments/${now[0]._id}/copy`)).body.code, 'NOT_COPYABLE');
    assert.equal((await as(admin, 'delete', `/assignments/${old._id}`)).body.code, 'ASSIGNMENT_ENDED');
    const row = await M.Assignment.findById(old._id).lean();
    assert.equal(row.termId, two.trackId);
    assert.ok(row.endedAt, 'the old row stays as it was');

    const outsider = await mintAuthSession('teacher', { fullName: 'Nobody', deptId: it_.dept._id });
    assert.equal((await as(outsider, 'post', `/assignments/${old._id}/copy`)).status, 403);
  });

  it('a subject set belongs to one semester, and the allocator reads the right one', async () => {
    const make = (semester, i) => as(cse.hod, 'post', '/semester-sets', { regulation: 'R2021', deptId: String(cse.dept._id), batch: '2025-2029', year: 'II', semester, classIds: [String(cls._id)], subjects: [{ subjectId: String(cse.lessons[semester][i].subject._id) }] });
    const four = ok(await make('IV', 0), 201).data;
    const three = ok(await make('III', 0), 201).data;
    assert.deepEqual([three.termId, four.termId], [terms.three, terms.four]);
    assert.equal((await make('IV', 1)).status, 400, 'one set for a semester');

    // Sem V has no dates yet: its set is found again when they are entered
    const five = ok(await as(cse.hod, 'post', `/semester-sets/${three._id}/clone`, { targetBatch: '2025-2029', targetYear: 'III', targetSemester: 'V' }), 201).data;
    assert.equal(five.termId || null, null);
    const admin = await mintAuthSession('sudo', { fullName: 'Admin' });
    ok(await as(admin, 'post', '/terms', { batch: '2025-2029', semester: 5, startDate: '2027-06-21' }), 201);
    assert.equal((await M.SemesterSubjectSet.findById(five._id).lean()).termId, (await M.Term.findOne({ semester: 5 }).lean()).trackId);

    const named = async options => (await proposeAllocations({ batch: '2025-2029', deptId: cse.dept._id, ...options })).allocations.map(a => String(a.subjectId));
    const ids = sem => [String(cse.lessons[sem][0].subject._id)];
    assert.deepEqual([...new Set(await named({}))], ids('III'), 'the semester the batch is in, although Sem IV was saved later');
    assert.deepEqual([...new Set(await named({ semester: 'IV' }))], ids('IV'));
    assert.deepEqual([...new Set(await named({ workspaceId: (await coming(cse.ttc))._id }))], ids('IV'));
  });
});
