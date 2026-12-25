'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const fx = require('../../_fixtures/controllerHub');

describe('Controller inbox: scope, flags and counts', () => {
  let app;
  let hub;
  const inbox = (who, qs = '') => request(app).get(`/api/controller/inbox${qs}`).set(who.authHeader);

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    hub = await fx.seedControllerHub();
    const { cse, ece, clsCse, clsEce } = hub;

    for (let i = 0; i < 34; i++) await fx.studentLeave(cse, clsCse, i);
    await fx.studentLeave(ece, clsEce, 90);
    await fx.facultyLeave(cse, 1, { isEmergency: true });
    const old = await fx.facultyLeave(cse, 2, { status: 'pending_principal', hodStatus: 'Permitted', principalStatus: 'Pending' });
    await fx.backdate(require('../../../models').TeacherLeaveRequest, old, 60);
    await fx.facultyLeave(ece, 3, { status: 'pending_principal', hodStatus: 'Permitted', principalStatus: 'Pending' });
  });

  after(async () => { await stopMongo({ drop: true }); });

  it('counts every pending item even when the list is capped', async () => {
    const res = await inbox(hub.hodCse);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.counts.student_leave, 34);
    assert.equal(res.body.items.filter(i => i.type === 'student_leave').length, 30);
    assert.equal(res.body.totalCount, 35);
  });

  it('marks emergency leave as urgent', async () => {
    const res = await inbox(hub.hodCse);
    const leave = res.body.items.find(i => i.type === 'faculty_leave');
    assert.equal(leave.isUrgent, true);
    assert.equal(res.body.counts.urgent >= 1, true);
  });

  it('counts items older than 48 hours as escalated for the Principal', async () => {
    const res = await inbox(hub.principal);
    assert.equal(res.status, 200);
    assert.equal(res.body.counts.faculty_leave, 2);
    assert.equal(res.body.counts.escalations, 1);
    assert.equal(res.body.items.filter(i => i.isEscalated).length, 1);
  });

  it('the Principal can narrow the inbox and history to one department', async () => {
    const res = await inbox(hub.principal, `?deptId=${hub.ece._id}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.counts.faculty_leave, 1);
    assert.deepEqual([...new Set(res.body.items.map(i => i.department))], ['ECE']);
    const hist = await request(app).get(`/api/controller/inbox/history?deptId=${hub.ece._id}`).set(hub.principal.authHeader);
    assert.equal(hist.status, 200, JSON.stringify(hist.body));
  });

  it('a HOD only sees their own department, whatever deptId they send', async () => {
    const res = await inbox(hub.hodEce, `?deptId=${hub.cse._id}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.counts.student_leave, 1);
    assert.ok(res.body.items.every(i => !String(i.department).includes('CSE')));
  });

  it('an Acting HOD sees the acting department', async () => {
    const res = await inbox(hub.actingCse);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.counts.student_leave, 34);
  });

  it('a HOD whose department cannot be resolved is refused, not shown every department', async () => {
    const lost = await mintAuthSession('hod', { deptCode: 'GHOST', department: 'GHOST' });
    for (const path of ['/inbox', '/leaves/student', '/students', '/init']) {
      const res = await request(app).get(`/api/controller${path}`).set(lost.authHeader);
      assert.equal(res.status, 403, `${path} got ${res.status}`);
    }
  });

  it('refuses teachers and students', async () => {
    for (const role of ['teacher', 'student']) {
      const who = await mintAuthSession(role);
      const res = await inbox(who);
      assert.ok([401, 403].includes(res.status), `${role} got ${res.status}`);
    }
  });

  it('history shows role-access requests the HOD endorsed or denied', async () => {
    const M = require('../../../models');
    const base = {
      forTeacherId: fx.oid(), forTeacherTrackId: 'TR-TCH-9', deptId: hub.cse._id, deptName: 'CSE', reason: 'Exam duty',
      requestedBy: { teacherId: fx.oid(), trackId: 'TR-TCH-8', name: 'Admin One' }, grants: [],
    };
    await M.AccessRequest.create({ ...base, requestId: 'AR-1', forTeacherName: 'Endorsed Person', status: 'pending_sudo', hodApproval: { status: 'approved', decidedBy: { name: 'Kavitha Raman' }, decidedAt: new Date() } });
    await M.AccessRequest.create({ ...base, requestId: 'AR-2', forTeacherName: 'Denied Person', status: 'denied_by_hod', hodApproval: { status: 'denied', decidedBy: { name: 'Kavitha Raman' }, decidedAt: new Date() } });
    const res = await request(app).get('/api/controller/inbox/history?type=role_access').set(hub.hodCse.authHeader);
    assert.equal(res.status, 200);
    const byId = Object.fromEntries(res.body.items.map(i => [i.id, i]));
    assert.equal(byId['AR-1'].decision, 'approved');
    assert.equal(byId['AR-2'].decision, 'rejected');
    assert.equal(byId['AR-1'].decidedBy, 'Kavitha Raman');
  });

  describe('retroactive claims and subject sets', () => {
    const M = require('../../../models');
    const post = (who, url, body = {}) => request(app).post(url).set(who.authHeader).send(body);
    const ofType = (res, type) => res.body.items.filter(i => i.type === type);

    it('reach the inbox of the right department, and only the HOD sees subject sets', async () => {
      await fx.retroClaim(hub.cse, hub.clsCse, 1);
      await fx.retroClaim(hub.ece, hub.clsEce, 2);
      await fx.subjectSet(hub.cse, hub.clsCse);
      const hod = await inbox(hub.hodCse);
      assert.equal(hod.status, 200, JSON.stringify(hod.body));
      assert.equal(hod.body.counts.retro_claim, 1);
      assert.equal(hod.body.counts.subject_set, 1);
      assert.equal(ofType(hod, 'retro_claim')[0].department, 'CSE');
      const principal = await inbox(hub.principal);
      assert.equal(principal.body.counts.retro_claim, 2);
      assert.equal(ofType(principal, 'subject_set').length, 0);
      const ece = await inbox(hub.hodEce);
      assert.equal(ece.body.counts.subject_set, 0);
    });

    it('an Acting HOD decides claims of the acting department only', async () => {
      const mine = await fx.retroClaim(hub.cse, hub.clsCse, 3);
      const other = await fx.retroClaim(hub.ece, hub.clsEce, 4);
      const ok = await post(hub.actingCse, `/api/od/retro-claims/${mine.claimId}/reject`, { remarks: 'No proof attached' });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      const no = await post(hub.actingCse, `/api/od/retro-claims/${other.claimId}/approve`);
      assert.equal(no.status, 403);
      assert.equal((await M.OdRetroClaim.findById(other._id).lean()).status, 'pending');
    });

    it('an Acting HOD cannot decide a claim they submitted', async () => {
      const own = await fx.retroClaim(hub.cse, hub.clsCse, 5, { submittedBy: { trackId: hub.actingCse.trackId, name: 'Arun Prakash', role: 'teacher' } });
      for (const action of ['approve', 'reject']) {
        const res = await post(hub.actingCse, `/api/od/retro-claims/${own.claimId}/${action}`);
        assert.equal(res.status, 403, action);
      }
      const item = ofType(await inbox(hub.actingCse), 'retro_claim').find(i => i.id === own.claimId);
      assert.equal(item.readOnly, true);
    });

    it('subject sets: the HOD and Acting HOD of the department approve; others are refused', async () => {
      const teacher = await mintAuthSession('teacher', { deptId: hub.cse._id, deptCode: 'CSE' });
      const set = await fx.subjectSet(hub.cse, hub.clsCse);
      for (const who of [hub.hodEce, teacher]) {
        assert.equal((await post(who, `/api/semester-sets/${set._id}/approve`)).status, 403);
      }
      const res = await post(hub.actingCse, `/api/semester-sets/${set._id}/approve`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const eceSet = await fx.subjectSet(hub.ece, hub.clsEce);
      assert.equal((await post(hub.actingCse, `/api/semester-sets/${eceSet._id}/approve`)).status, 403);
    });

    it('a plain teacher cannot decide claims', async () => {
      const claim = await fx.retroClaim(hub.cse, hub.clsCse, 6);
      const teacher = await mintAuthSession('teacher', { deptId: hub.cse._id, deptCode: 'CSE' });
      assert.equal((await post(teacher, `/api/od/retro-claims/${claim.claimId}/approve`)).status, 403);
    });

    it('decisions show in history', async () => {
      const res = await request(app).get('/api/controller/inbox/history?type=retro_claim').set(hub.hodCse.authHeader);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.ok(res.body.items.some(i => i.decision === 'rejected' && i.remarks === 'No proof attached'));
      const sets = await request(app).get('/api/controller/inbox/history?type=subject_set').set(hub.hodCse.authHeader);
      assert.equal(sets.body.items.length, 1);
    });
  });

  describe('department picker and page access', () => {
    it('narrows every list for the Principal and refuses an unknown department', async () => {
      const get = (path) => request(app).get(`/api/controller${path}`).set(hub.principal.authHeader);
      const all = await get('/department-scorecard');
      assert.equal(all.body.departments.length >= 2, true);
      const one = await get(`/department-scorecard?deptId=${hub.ece._id}`);
      assert.deepEqual(one.body.departments.map(d => d.deptCode), ['ECE']);
      for (const path of ['/board', '/day-matrix', '/alerts', '/defaulters', '/exam-eligibility', '/timetable-overview', '/delegation-overview', '/staff/management', '/audit', '/campus-pulse', '/attendance/overview']) {
        const res = await get(`${path}?deptId=${hub.ece._id}`);
        assert.equal(res.status, 200, `${path}: ${JSON.stringify(res.body).slice(0, 200)}`);
      }
      assert.equal((await get(`/board?deptId=${fx.oid()}`)).status, 400);
    });

    it('names teachers and subjects in the marking record and period log', async () => {
      const M = require('../../../models');
      const { getTodayIST } = require('../../../middleware/scope');
      const today = getTodayIST();
      const teacher = hub.actingCse.user;
      const subject = await M.Subject.findOne({ trackId: 'TR-SUB-NAMES' }) || await M.Subject.collection.insertOne({ trackId: 'TR-SUB-NAMES', name: 'Operating Systems', code: 'NM101' });
      assert.ok(subject);
      await M.ClassSession.collection.insertOne({
        date: today, classId: String(hub.clsCse._id), className: hub.clsCse.name, deptCode: 'CSE', periodNumber: 1, status: 'scheduled',
        scheduledTeacher: { trackId: teacher.trackId, name: teacher.fullName }, actualTeacher: {}, attendance: {}
      });
      await M.ClassAttendance.collection.insertOne({
        date: new Date(today + 'T00:00:00.000Z'), classId: hub.clsCse.trackId || String(hub.clsCse._id), departmentCode: 'CSE',
        periods: [{ periodNumbers: [1], subjectTrackId: 'TR-SUB-NAMES', markedBy: teacher.trackId, markedAt: new Date(), records: [] }]
      });
      const get = (path) => request(app).get(`/api/controller${path}`).set(hub.hodCse.authHeader);

      const marking = await get('/staff/compliance');
      assert.equal(marking.status, 200);
      assert.ok(JSON.stringify(marking.body).includes(`"teacherName":"${teacher.fullName}"`), JSON.stringify(marking.body).slice(0, 400));
      assert.ok(!JSON.stringify(marking.body).includes('Unknown Faculty'));

      const log = await get('/records');
      assert.equal(log.status, 200);
      const row = log.body.find(r => r.subjectTrackId === 'TR-SUB-NAMES');
      assert.equal(row.subjectName, 'Operating Systems');
      assert.equal(row.markedByName, teacher.fullName);
    });

    it('gives each teacher their weekly hours, yearly leave, leave taken and leave left', async () => {
      const M = require('../../../models');
      const t = (await mintAuthSession('teacher', { fullName: 'Load Teacher', deptId: hub.cse._id, deptCode: 'CSE', department: 'CSE' })).user;
      const cell = (day, period, span) => ({ day, period, span, subject: 'Operating Systems', teacher: t.fullName, teacherTrackId: t.trackId });
      await M.SectionTimetable.create({
        classId: hub.clsCse._id, className: hub.clsCse.name, deptId: hub.cse._id, deptName: hub.cse.name,
        slots: { Mon_1: cell('Mon', 1, 1), Tue_2: cell('Tue', 2, 1), Wed_1: cell('Wed', 1, 2) }
      });
      const year = fx.todayIST(0).slice(0, 4);
      const leave = { teacherTrackId: t.trackId, fromDate: `${year}-03-02`, toDate: `${year}-03-04`, dates: [`${year}-03-02`, `${year}-03-03`, `${year}-03-04`], daysCount: 3 };
      await fx.facultyLeave(hub.cse, 71, { ...leave, status: 'Approved' });
      await fx.facultyLeave(hub.cse, 72, { ...leave, daysCount: 1, dates: [`${year}-04-06`], fromDate: `${year}-04-06`, toDate: `${year}-04-06` });

      const list = async (who) => (await request(app).get('/api/controller/staff/management').set(who.authHeader)).body.staff;
      const row = (await list(hub.hodCse)).find(x => x.trackId === t.trackId);
      assert.equal(row.weeklyHours, 4);
      const lb = row.leaveBalance;
      assert.deepEqual([lb.takenDays, lb.waitingDays, lb.remainingLeaves], [3, 1, lb.annualLeaveQuota - 3]);
      assert.equal((await list(hub.hodEce)).some(x => x.trackId === t.trackId), false);
    });

    it('sends live events at once, uncompressed, and only for the reader’s department', async () => {
      const { broadcastSSE } = require('../../../utils/eventBus');
      const ticket = (await request(app).post('/api/controller/stream-ticket').set(hub.hodCse.authHeader).send({})).body.ticket;
      const server = app.listen(0);
      try {
        const text = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('no event within 3 seconds')), 3000);
          require('http').get({ port: server.address().port, path: `/api/controller/stream?ticket=${ticket}`, headers: { 'Accept-Encoding': 'gzip' } }, (res) => {
            let got = '';
            assert.equal(res.headers['content-encoding'], undefined);
            res.on('data', (chunk) => {
              const first = !got;
              got += chunk;
              if (first) { broadcastSSE('session.update', { of: 'ECE' }, 'ECE'); broadcastSSE('session.update', { of: 'CSE' }, 'CSE'); }
              if (got.includes('"CSE"')) { clearTimeout(timer); res.destroy(); resolve(got); }
            });
          }).on('error', reject);
        });
        assert.match(text, /event: session\.update\ndata: \{"of":"CSE"\}/);
        assert.equal(text.includes('"ECE"'), false);
      } finally { server.closeAllConnections(); server.close(); }
    });

    it('gives the day grid each class’s room and times', async () => {
      const M = require('../../../models');
      await M.ClassSession.create({
        date: fx.todayIST(40), classId: String(hub.clsCse._id), className: hub.clsCse.name, deptCode: 'CSE', year: 2, section: 'A',
        periodNumber: 3, start: '10:15', end: '11:00', subjectId: 'S1', subjectName: 'DSA-L', room: 'LAB-4', scheduledTeacher: { trackId: 'TR-TCH-GRID', name: 'Grid Teacher' }
      });
      const res = await request(app).get(`/api/controller/day-matrix?date=${fx.todayIST(40)}`).set(hub.hodCse.authHeader);
      assert.equal(res.status, 200);
      const cell = res.body.sections[0].periods[3];
      assert.deepEqual([cell.room, cell.start, cell.end, cell.teacher], ['LAB-4', '10:15', '11:00', 'Grid Teacher']);
    });

    it('a deptId never widens what an HOD sees', async () => {
      const res = await request(app).get(`/api/controller/department-scorecard?deptId=${hub.ece._id}`).set(hub.hodCse.authHeader);
      assert.ok((res.body.departments || []).every(d => d.deptCode === 'CSE'), JSON.stringify(res.body));
    });

    it('an Acting HOD may open the page, but not edit the leave policy', async () => {
      const access = await request(app).get('/api/auth/access').set(hub.actingCse.authHeader);
      assert.equal(access.status, 200);
      assert.ok(JSON.stringify(access.body).includes('acting-hod'), JSON.stringify(access.body).slice(0, 400));
      const plain = await mintAuthSession('teacher');
      const none = await request(app).get('/api/auth/access').set(plain.authHeader);
      assert.ok(!JSON.stringify(none.body).includes('acting-hod'));
      const init = await request(app).get('/api/controller/init').set(hub.actingCse.authHeader);
      assert.equal(init.body.can?.setDeptLeavePolicy ?? init.body.capabilities?.setDeptLeavePolicy, false, JSON.stringify(init.body).slice(0, 600));
    });
  });
});
