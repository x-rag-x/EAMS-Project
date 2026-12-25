'use strict';

/**
 * Rows, tools and people of the Controller's Management screen (v3.11 plan 9). Read only.
 * `codes` is the list of department codes the caller may see, taken from req.scope by the route.
 */
const M = require('../models');
const { calculateAttendancePct } = require('../utils/attendanceMath');
const { isSudoAdmin, isSuperAdmin, isAdminUser, isSubAdmin, isPrincipalUser, isHodUser } = require('../utils/access');
const { escapeRegex } = require('../utils/search');

const id = v => String(v || '');
const count = (map, key, by = 1) => map.set(key, (map.get(key) || 0) + by);
const YEARS = ['I', 'II', 'III', 'IV', 'V'];

async function gather({ codes, today }) {
  const depts = await M.Department.find({ code: { $in: codes } }).select('_id code name trackId hodId hodName').sort({ code: 1 }).lean();
  const deptIds = depts.map(d => d._id);
  const classes = await M.Class.find({ deptId: { $in: deptIds }, status: { $ne: 'archived' } })
    .select('name year section deptId deptCode advisorTeacherId advisorTeacherName secondaryAdvisorTeacherId secondaryAdvisorTeacherName classRepresentatives representative1Name representative2Name').lean();
  const classIds = classes.map(c => c._id);
  const unnamed = depts.filter(d => d.hodId && !d.hodName);
  if (unnamed.length) {
    const heads = new Map((await M.Teacher.find({ _id: { $in: unnamed.map(d => d.hodId) } }).select('fullName').lean()).map(t => [id(t._id), t.fullName]));
    unnamed.forEach(d => { d.hodName = heads.get(id(d.hodId)) || ''; });
  }
  const [students, sessions, live, leaves, ods, acting] = await Promise.all([
    M.Student.find({ classId: { $in: classIds } }).select('trackId classId').lean(),
    M.ClassSession.find({ date: today, classId: { $in: classIds }, status: { $nin: ['cancelled', 'holiday'] } }).select('classId attendance.savedAt').lean(),
    M.SectionTimetable.find({ classId: { $in: classIds } }).select('classId headVersion deployedAt').lean(),
    M.LeaveRequest.find({ classId: { $in: classIds }, status: 'Pending' }).select('classId').lean(),
    M.ODRequest.find({ classId: { $in: classIds }, status: 'pending' }).select('classId').lean(),
    M.ActingRole.find({ role: 'hod', key: { $in: codes }, status: 'active', from: { $lte: today }, to: { $gte: today } }).select('key to').lean()
  ]);
  const mine = { studentTrackId: { $in: students.map(s => s.trackId).filter(Boolean) } };
  const [sums, corrections] = students.length ? await Promise.all([
    M.StudentAttendance.aggregate([{ $match: mine }, { $project: { studentTrackId: 1, held: { $sum: '$records.classesHeld' }, attended: { $sum: '$records.classesAttended' } } }]),
    M.AttendanceAdjustment.aggregate([{ $match: mine }, { $group: { _id: '$studentTrackId', delta: { $sum: '$deltaPct' } } }])
  ]) : [[], []];
  return { depts, classes, students, sessions, live, leaves, ods, acting, sums, corrected: new Map(corrections.map(c => [c._id, c.delta])) };
}

/** One row per class, and one per department made of the same numbers. */
async function board({ codes, today, minimum }) {
  const g = await gather({ codes, today });
  const size = new Map(), registers = new Map(), taken = new Map(), waiting = new Map(), held = new Map(), attended = new Map(), short = new Map();
  const classOf = new Map(g.students.map(s => [s.trackId, id(s.classId)]));
  g.students.forEach(s => count(size, id(s.classId)));
  g.sessions.forEach(s => { count(registers, id(s.classId)); if (s.attendance && s.attendance.savedAt) count(taken, id(s.classId)); });
  g.leaves.concat(g.ods).forEach(r => count(waiting, id(r.classId)));
  g.sums.forEach(s => {
    const c = classOf.get(s.studentTrackId);
    if (!c || !s.held) return;
    count(held, c, s.held); count(attended, c, s.attended);
    // The same sum as the Shortage screen: corrections and trust deductions count
    const pct = Math.min(100, Math.max(0, calculateAttendancePct(s.attended, s.held) + (g.corrected.get(s.studentTrackId) || 0)));
    if (Math.round(pct * 10) / 10 < minimum) count(short, c);
  });
  const live = new Map(g.live.map(t => [id(t.classId), t]));
  const deptOf = new Map(g.depts.map(d => [id(d._id), d]));

  const rows = g.classes.map(c => {
    const key = id(c._id), tt = live.get(key);
    const reps = (c.classRepresentatives || []).map(r => r.studentName).filter(Boolean);
    return {
      id: key, name: c.name, year: c.year, deptId: id(c.deptId), deptCode: (deptOf.get(id(c.deptId)) || {}).code || c.deptCode, students: size.get(key) || 0,
      advisor: c.advisorTeacherId ? { id: id(c.advisorTeacherId), name: c.advisorTeacherName || 'Advisor' } : null,
      second: c.secondaryAdvisorTeacherId ? { id: id(c.secondaryAdvisorTeacherId), name: c.secondaryAdvisorTeacherName || 'Second advisor' } : null,
      reps: reps.length ? reps : [c.representative1Name, c.representative2Name].filter(Boolean),
      timetable: tt ? { version: tt.headVersion || 1, since: tt.deployedAt || null } : null,
      registers: registers.get(key) || 0, taken: taken.get(key) || 0, held: held.get(key) || 0, attended: attended.get(key) || 0,
      attendance: held.get(key) ? calculateAttendancePct(attended.get(key) || 0, held.get(key)) : null, short: short.get(key) || 0, waiting: waiting.get(key) || 0
    };
  }).sort((a, b) => a.deptCode.localeCompare(b.deptCode) || YEARS.indexOf(a.year) - YEARS.indexOf(b.year) || a.name.localeCompare(b.name));

  const actingFor = new Map(g.acting.map(a => [a.key, a.to]));
  const departments = g.depts.map(d => {
    const own = rows.filter(r => r.deptId === id(d._id)), add = k => own.reduce((n, r) => n + r[k], 0), h = add('held');
    return {
      id: id(d._id), code: d.code, name: d.name, hod: d.hodName || '', actingUntil: actingFor.get(d.code) || '', classes: own.length, students: add('students'),
      noAdvisor: own.filter(r => !r.advisor).length, noReps: own.filter(r => !r.reps.length).length, noTimetable: own.filter(r => !r.timetable).length,
      registers: add('registers'), taken: add('taken'), attendance: h ? calculateAttendancePct(add('attended'), h) : null, short: add('short'), waiting: add('waiting')
    };
  });
  rows.forEach(r => { delete r.held; delete r.attended; });
  return { minimum, classes: rows, departments };
}

/** The numbers behind the tools list. A number that cannot be read is null, and the page shows the tool without it. */
async function toolNumbers({ codes, wholeCollege, today }) {
  const safe = p => Promise.resolve(p).catch(() => null);
  const deptIds = (await M.Department.find({ code: { $in: codes } }).select('_id').lean()).map(d => d._id);
  const [commits, access, grievances, boards, boardsOff, roomsClosed, changes] = await Promise.all([
    safe(M.TimetableCommit.countDocuments({ ...(wholeCollege ? {} : { 'approvals.deptId': { $in: deptIds } }), committedAt: null, 'approver.at': null })),
    safe(M.AccessRequest.countDocuments({ status: { $in: ['pending', 'pending_hod', 'pending_sudo'] }, ...(wholeCollege ? {} : { deptId: { $in: deptIds } }) })),
    safe(M.Grievance.countDocuments({ status: { $nin: ['resolved', 'declined', 'closed'] }, ...(wholeCollege ? {} : { deptId: { $in: deptIds } }) })),
    safe(M.SmartBoard.countDocuments({ status: 'Active' })),
    safe(M.SmartBoard.countDocuments({ status: 'Active', connectionStatus: { $ne: 'Connected' } })),
    safe(M.Room.countDocuments({ status: { $in: ['Maintenance', 'Temporarily Unavailable'] } })),
    safe(M.Log.countDocuments({ module: 'controller', time: { $gte: new Date(`${today}T00:00:00+05:30`) } }))
  ]);
  return { commits, access, grievances, boards, boardsOff, roomsClosed, changes };
}

/** Admin-level accounts, the Principal and HODs are never changed from the Controller page. */
const guarded = t => isSudoAdmin(t) || isSuperAdmin(t) || isAdminUser(t) || isSubAdmin(t) || isPrincipalUser(t) || isHodUser(t);
const TEACHER = 'fullName username employeeNo designation deptId deptCode department trackId specials pageRights';
const STUDENT = 'fullName username registerNo class classId deptId department trackId';

async function people({ codes, q, me }) {
  const deptIds = (await M.Department.find({ code: { $in: codes } }).select('_id').lean()).map(d => d._id);
  const like = new RegExp(escapeRegex(q), 'i');
  const [teachers, students] = await Promise.all([
    M.Teacher.find({ deptId: { $in: deptIds }, $or: [{ fullName: like }, { username: like }, { employeeNo: like }] }).select(TEACHER).sort({ fullName: 1 }).limit(12).lean(),
    M.Student.find({ deptId: { $in: deptIds }, $or: [{ fullName: like }, { username: like }, { registerNo: like }, { rollNo: like }] }).select(STUDENT).sort({ fullName: 1 }).limit(12).lean()
  ]);
  const users = await M.User.find({ trackId: { $in: teachers.concat(students).map(p => p.trackId).filter(Boolean) } }).select('trackId status').lean();
  const state = new Map(users.map(u => [u.trackId, u.status]));
  const shape = (kind, p, note) => ({
    kind, id: id(p._id), name: p.fullName || p.username, note, status: state.get(p.trackId) || 'none',
    locked: id(p._id) === me ? 'This is your own account' : (kind === 'teacher' && guarded(p) ? 'Admins and heads are changed by the Sudo Admin' : '')
  });
  return teachers.map(t => shape('teacher', t, [t.designation || 'Teacher', t.deptCode || t.department].filter(Boolean).join(', ')))
    .concat(students.map(s => shape('student', s, [s.registerNo, s.class].filter(Boolean).join(', '))));
}

/** The account itself, or a refusal, for a change. */
async function person({ codes, kind, personId, me }) {
  const doc = await M[kind === 'student' ? 'Student' : 'Teacher'].findById(personId);
  const dept = doc && doc.deptId ? await M.Department.findById(doc.deptId).select('code').lean() : null;
  if (!doc || !dept || !codes.includes(String(dept.code).toUpperCase())) return { status: 404, error: 'This person is not in your department' };
  if (id(doc._id) === me) return { status: 403, error: 'You cannot change your own account here. Use My Profile.' };
  if (kind === 'teacher' && guarded(doc)) return { status: 403, error: 'Admins, the Principal and HODs can only be changed by the Sudo Admin' };
  return { doc };
}

module.exports = { board, toolNumbers, people, person };
