'use strict';

/**
 * What waits for the signed-in person: the numbers behind the quick actions on /home
 * (public/js/pages/selector.data.js names them, its rank() picks the eight to show).
 *
 * One small answer in place of the inbox, the day and the whole live board, because the college network is weak.
 * Each number uses the filter of the page its action opens, so the tile and the page agree. Read only.
 * A part that fails is left out and the others still arrive.
 */
const M = require('../models');
const { hasSpecial } = require('../utils/access');
const { holdsTab } = require('../utils/notificationScope');
const { nowParts } = require('../utils/institutionTime');
const { deriveSessionState } = require('../utils/sessionState');
const { groupSessionBlocks, blockPeriodLabel } = require('../utils/sessionBlocks');
const { getLiveBoardSnapshot } = require('../utils/liveBoard');
const { getSettings } = require('../utils/settingsCache');
const { scopeMiddleware } = require('../middleware/scope');
const { controllerAuth } = require('../middleware/hodAuth');
const { hostelScopeMiddleware } = require('../middleware/hostelScope');
const { hasInstitutionReach, isPrincipalUser } = require('../utils/access');
const { pendingCommits } = require('./controllerDesk');
const { mine: openSwaps } = require('./classSwap.service');
const { handlerScope, NOTHING } = require('./grievances/scope');
const { storedStatuses } = require('./grievances/constants');
const unavailable = require('./unavailableSlots');

const DAY_MS = 86400000;
const NOT_TAUGHT = ['cancelled', 'holiday', 'exam', 'non_teaching', 'needs_substitute', 'leave_pending_principal'];
const LEAVE_OFF = ['draft', 'Cancelled', 'cancelled', 'Rejected', 'rejected', 'withdrawn'];
const LIVE_CLASS = { status: { $ne: 'archived' } };
const NO_ADVISOR = { advisorTeacherId: null, advisorTeacherTrackId: { $in: ['', null] } };
const KEPT_BACKUP = { status: { $ne: 'failed' }, driveFileId: { $nin: ['', null] } }; // as in backupRestoreService.js

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** Runs a guard on a copy of the request: the copy when it lets the person through, otherwise null. */
function pass(req, ...guards) {
  const own = Object.create(req);
  const run = guard => new Promise((resolve, reject) => {
    const res = { status: () => res, json: () => resolve(false) };
    Promise.resolve(guard(own, res, err => (err ? reject(err) : resolve(true)))).catch(reject);
  });
  return guards.reduce((before, guard) => before.then(ok => ok && run(guard)), Promise.resolve(true)).then(ok => (ok ? own : null));
}

/** Everything found so far. `now` cannot wait, `due` is worth doing although nobody asked; any other count is a request. */
function ledger() {
  const work = { counts: {}, now: [], due: [], notes: {}, links: {}, off: [], day: null, board: null };
  function put(kind, n, { level, note, link, bare } = {}) {
    if (!n && !bare) return;
    if (n) work.counts[kind] = Math.max(work.counts[kind] || 0, n); // a HOD who is also an admin counts the same classes twice
    if (level && !work[level].includes(kind)) work[level].push(kind);
    if (note) work.notes[kind] = note;
    if (link) work.links[kind] = link;
  }
  return { work, put };
}

const registerLink = (classId, period, date) => `/teacher/attendance?classId=${encodeURIComponent(classId)}&period=${Number(period) || 1}&date=${date}`;

// ── A teacher: own classes, requests, and what an advisor answers ──

async function ownClasses({ user, today, hhmm }, work, put) {
  const me = user.trackId;
  const [rows, { controller }] = await Promise.all([
    M.ClassSession.find({ date: today, $or: [{ 'actualTeacher.trackId': me }, { 'scheduledTeacher.trackId': me }] })
      .select('date classId className periodNumber span start end room slotType subjectId subjectName source status startClass attendance flags leavePendingPrincipal actualTeacher scheduledTeacher problemReport')
      .sort({ periodNumber: 1 }).lean(),
    getSettings(['controller'])
  ]);
  // A class somebody else covers today is theirs, not the teacher's of the timetable
  const own = rows.filter(s => ((s.actualTeacher && s.actualTeacher.trackId) || (s.scheduledTeacher && s.scheduledTeacher.trackId)) === me);
  // Group double/lab blocks so a teacher sees one register per block (Rule ATT-3)
  const blocks = groupSessionBlocks(own);
  work.day = blocks.map(b => {
    const savedRow = b.rows.find(r => r.attendance && r.attendance.savedAt);
    const virtual = { ...b.primary, start: b.start, end: b.end, span: b.span, attendance: savedRow ? savedRow.attendance : b.primary.attendance };
    return {
      classId: String(b.primary.classId), className: b.primary.className, periodNumber: b.fromPeriod,
      periodNumbers: b.periodNumbers, span: b.span, isLab: b.isLab,
      start: b.start, end: b.end, room: b.primary.room || '',
      saved: Boolean(savedRow), state: deriveSessionState(virtual, hhmm, controller || {}).state
    };
  });
  const blank = work.day.filter((s, i) => !s.saved && s.start <= hhmm && !NOT_TAUGHT.includes(s.state) && !blocks[i].rows.some(r => r.problemReport));
  if (!blank.length) return;
  const first = blank.find(s => hhmm < s.end) || blank[0];
  const firstLabel = first.periodNumbers.length > 1 ? `periods ${blockPeriodLabel(first.periodNumbers.map(n => ({ periodNumber: n })))}` : `period ${first.periodNumber}`;
  put('myRegister', blank.length, {
    level: 'now', link: registerLink(first.classId, first.periodNumber, today),
    note: `${first.className || 'Your class'}, ${firstLabel}: the register is blank`
  });
}

/** The classes this person advises. Leave and on-duty go to the first advisor or whoever acts for them, phones to both advisors. */
async function advisedClasses({ user, today }) {
  const first = [{ advisorTeacherId: user._id }], second = [{ secondaryAdvisorTeacherId: user._id }];
  if (user.trackId) { first.push({ advisorTeacherTrackId: user.trackId }); second.push({ secondaryAdvisorTeacherTrackId: user.trackId }); }
  const [asFirst, asSecond, acting] = await Promise.all([
    M.Class.find({ $or: first }).select('_id').lean(),
    M.Class.find({ $or: second }).select('_id').lean(),
    user.trackId ? M.ActingRole.find({ holderTrackId: user.trackId, role: 'advisor', status: { $in: ['active', 'pending'] }, from: { $lte: today }, to: { $gte: today } }).select('key').lean() : []
  ]);
  const ids = list => list.map(c => String(c._id));
  const stands = acting.map(a => String(a.key)).filter(k => /^[0-9a-f]{24}$/i.test(k));
  return { answers: [...new Set([...ids(asFirst), ...stands])], phones: [...new Set([...ids(asFirst), ...ids(asSecond)])] };
}

async function advisorRequests(ctx, work, put) {
  const { user } = ctx, me = user.trackId;
  const { answers, phones } = await advisedClasses(ctx);
  work.advisor = answers.length + phones.length > 0;
  const mine = { $or: [{ classId: { $in: answers } }, ...(me ? [{ advisorTrackId: me }] : [])] };
  const seenByMe = me ? [{ mentorTrackId: me }, { approvalChain: { $elemMatch: { approverTrackId: me, stage: { $in: ['mentor', 'advisor'] } } } }] : [];
  const [leaves, od, results, teams, newPhones] = await Promise.all([
    M.StudentLeaveRequest.countDocuments({ status: 'Pending', ...mine }),
    M.ODRequest.countDocuments({ status: 'pending', $or: [{ currentStage: 'advisor', ...mine }, ...(me ? [{ currentStage: 'mentor', mentorTrackId: me }] : [])] }),
    M.ODRequest.countDocuments({
      $or: [...mine.$or, ...seenByMe],
      'verification.status': 'pending', 'outcome.primaryOutcome': { $exists: true, $ne: null }
    }),
    me ? M.GroupODInvite.countDocuments({ facultyTrackId: me, status: 'submitted_by_student' }) : 0,
    phones.length ? M.DeviceReplacementRequest.countDocuments({ classId: { $in: phones }, status: 'PENDING_ADVISOR' }) : 0
  ]);
  put('studentLeave', leaves);
  put('od', od + results + teams);
  put('phone', newPhones);
}

async function coverRequests({ user, today }, work, put) {
  const me = user.trackId, open = ['pending', 'requested'];
  if (!me) return;
  const leaves = await M.TeacherLeaveRequest.find({
    status: { $nin: LEAVE_OFF }, substitutions: { $elemMatch: { substituteTeacherTrackId: me, status: { $in: open }, date: { $gte: today } } }
  }).select('substitutions').lean();
  const slots = leaves.flatMap(l => l.substitutions || []).filter(s => s.substituteTeacherTrackId === me && open.includes(s.status) && s.date >= today);
  put('substitution', slots.length, { level: slots.some(s => s.date === today) ? 'now' : undefined });
}

async function swapRequests({ user }, work, put) {
  if (user.trackId) put('swap', (await openSwaps(user)).filter(s => !s.asked).length); // `asked` is a swap this teacher proposed
}

async function repLists({ user, today }, work, put) {
  if (!user.trackId) return;
  const lists = await M.RepShareSession.find({ teacherTrackId: user.trackId, status: 'submitted', isFinalSaved: { $ne: true }, date: today })
    .select('classId className periodNumber periodNumbers').sort({ submittedAt: 1 }).lean();
  if (!lists.length) return;
  const l = lists[0], period = (l.periodNumbers && l.periodNumbers[0]) || l.periodNumber;
  put('repDraft', lists.length, { link: registerLink(String(l.classId), period, today), note: `${l.className || 'A class'}: the class rep has sent the list` });
}

/** The desk asked something back, or wants to know whether it is fixed. */
async function ownGrievances({ user }, work, put) {
  put('grievance', await M.Grievance.countDocuments({ teacherId: user._id, status: { $in: ['waiting', 'resolved'] } }));
}

// ── HOD, Acting HOD and Principal: the filters of GET /api/controller/inbox and the live board ──

async function controllerWork({ req, today, hhmm }, work, put) {
  const own = await pass(req, scopeMiddleware, controllerAuth);
  if (!own) return;
  const ctx = own.controllerContext, principal = ctx.role === 'principal', { deptCodes } = own.scope;
  const byId = principal ? {} : { deptId: ctx.deptId }, byCode = principal ? {} : { deptCode: { $in: deptCodes.filter(Boolean) } };
  work.off = Object.keys(own.controllerRights || {}).filter(key => own.controllerRights[key] === false);

  const staffLeave = principal
    ? { status: { $in: ['pending_principal', 'Pending'] }, principalStatus: { $ne: 'Approved' } }
    : { status: { $in: ['pending_hod', 'Pending'] }, hodStatus: { $ne: 'Permitted' }, ...byId };
  const studentLeave = principal
    ? { status: 'Pending', escalationLevel: 'principal' }
    : { status: 'Pending', ...byId, $or: [{ hodStatus: 'Pending' }, { advisorStatus: 'Approved', hodStatus: { $in: ['Pending', 'N/A'] } }] };
  const count = (Model, filter) => Model.countDocuments(filter);
  const deptOnly = (Model, filter) => (principal ? 0 : count(Model, filter));

  const [board, uncovered, leaves, urgent, students, od, credits, sets, access, slots, commits, noAdvisor] = await Promise.all([
    getLiveBoardSnapshot({ asRole: own.scope.asRole, deptCodes, dateStr: today, atTime: hhmm }),
    count(M.ClassSession, { date: today, flags: 'unresolved_sub', status: 'scheduled', end: { $gt: hhmm }, ...byCode }),
    count(M.TeacherLeaveRequest, staffLeave),
    count(M.TeacherLeaveRequest, { ...staffLeave, isEmergency: true }),
    count(M.LeaveRequest, studentLeave),
    count(M.ODRequest, { status: 'pending', currentStage: principal ? 'principal' : 'hod', ...byCode }),
    count(M.OdRetroClaim, { status: 'pending', ...byCode }),
    deptOnly(M.SemesterSubjectSet, { status: 'Submitted', ...byId }),
    deptOnly(M.AccessRequest, { status: 'pending_hod', ...byId }),
    principal ? 0 : unavailable.approverFilter({ isPrincipal: false, deptId: ctx.deptId, userTrackId: req.user.trackId }).then(f => count(M.Teacher, f)),
    deptOnly(M.TimetableCommit, pendingCommits({ deptIds: [ctx.deptId], me: req.user._id })),
    deptOnly(M.Class, { ...LIVE_CLASS, ...byId, ...NO_ADVISOR })
  ]);
  const { running, overdue } = board.kpis, needsSub = Math.max(board.kpis.needsSub, uncovered);
  work.board = { running, overdue, needsSub };
  put('blankRegister', overdue, { level: 'now' });
  put('needsSub', needsSub, { level: 'now' });
  put('staffLeave', leaves, { level: urgent ? 'now' : undefined });
  put('studentRequest', students + od + credits);
  put('staffRequest', access + slots + sets);
  put('timetableCheck', commits);
  put('noAdvisor', noAdvisor, { level: 'due' });
}

// ── Timetable coordinator ──

async function timetableWork({ user, access }, work, put) {
  const name = user.TTdeptName || (access.pages.timetable && access.pages.timetable.dept) || '';
  const named = name && await M.Department.findOne({ $or: [{ name }, { code: String(name).toUpperCase() }] }).select('_id').lean();
  const deptId = (named && named._id) || user.deptId;
  const since = new Date(Date.now() - 30 * DAY_MS);
  const [classes, sent] = await Promise.all([
    deptId ? M.Class.find({ ...LIVE_CLASS, deptId }).select('_id').lean() : [],
    M.TimetableCommit.find({ 'author.id': user._id, createdAt: { $gte: since } }).select('workspaceId status').sort({ createdAt: -1 }).limit(50).lean()
  ]);
  const live = classes.length ? await M.SectionTimetable.distinct('classId', { classId: { $in: classes.map(c => c._id) } }) : [];
  // Only the newest one of a workspace counts: an older refusal was already answered by sending it again
  const newest = new Map();
  sent.forEach(c => { const key = String(c.workspaceId || c._id); if (!newest.has(key)) newest.set(key, c.status); });
  put('timetableReturned', [...newest.values()].filter(s => s === 'rejected').length);
  put('noTimetable', classes.length - live.length, { level: 'due' });
}

// ── Admin roles ──

async function adminWork({ req, user, access }, work, put) {
  const { isSudo, isSuper } = access.flags, dept = isSudo ? {} : { deptId: user.deptId };
  const decides = isSudo || (isSuper && user.deptId); // the same two who may open /api/trust/cases
  const desk = holdsTab(access, 'admin', 'grievance') ? await handlerScope(req) : NOTHING;
  const [phones, disputes, shared, grievances, noAdvisor, requests] = await Promise.all([
    decides ? M.DeviceReplacementRequest.countDocuments({ ...dept, status: 'FORWARDED_TO_ADMIN' }) : 0,
    decides ? M.TrustDispute.countDocuments({ ...dept, status: 'PENDING_ADMIN' }) : 0,
    decides ? M.DeviceShareCase.countDocuments({ ...dept, status: 'OPEN' }) : 0,
    desk === NOTHING ? 0 : M.Grievance.countDocuments({ $and: [desk, { status: { $in: [...storedStatuses('new'), ...storedStatuses('progress')] } }] }),
    decides ? M.Class.countDocuments({ ...LIVE_CLASS, ...dept, ...NO_ADVISOR }) : 0,
    isSudo ? M.AccessRequest.countDocuments({ status: { $in: ['pending', 'pending_sudo'] } }) : 0
  ]);
  put('deviceCase', phones + disputes + shared);
  put('deskGrievance', grievances);
  put('noAdvisor', noAdvisor, { level: 'due' });
  put('accessRequest', requests);
}

/** Imports: the ones a Sudo Admin approves, and the person's own that wait for their next step. */
async function importWork({ user, access }, work, put) {
  const [approvals, own] = await Promise.all([
    access.flags.isSudo ? M.BulkImportBatch.countDocuments({ status: { $in: ['pending_sudo_initial', 'pending_final_approval'] } }) : 0,
    M.BulkImportBatch.countDocuments({ 'uploadedBy.userId': user._id, archivedBy: { $ne: user._id }, status: { $in: ['staged', 'skipped_resolved', 'verified_all', 'failed'] } })
  ]);
  put('importApproval', approvals);
  put('importOwn', own);
}

/** While a switch is blocked attendance is refused, so it comes before everything else. */
async function semesterWork({ today }, work, put) {
  const open = await M.TermRollover.find({ open: true, $or: [{ status: { $in: ['blocked', 'stopped'] } }, { status: 'scheduled', effectiveDate: { $lte: addDays(today, 7) } }] }).select('batch status effectiveDate').lean();
  const stuck = open.filter(r => r.status !== 'scheduled');
  if (stuck.length) {
    put('semesterSwitch', stuck.length, { level: 'now', note: `The semester switch of ${stuck.map(r => r.batch).join(', ')} is ${stuck[0].status}. Attendance stays closed until it is done.` });
  } else if (open.length) {
    put('semesterSwitch', open.length, { level: 'due', note: `${plural(open.length, 'batch changes', 'batches change')} semester within a week` });
  }
}

async function backupWork(ctx, work, put) {
  const { models } = await getSettings(['models']);
  if (models && models.modelBackup === false) return;
  const last = await M.BackupRecord.findOne(KEPT_BACKUP).sort({ createdAt: -1 }).select('createdAt').lean();
  const days = last ? Math.floor((Date.now() - new Date(last.createdAt).getTime()) / DAY_MS) : null;
  if (days === 0) return;
  put('backup', 0, { level: 'due', bare: true, note: last ? `The last backup is ${plural(days, 'day', 'days')} old` : 'There is no backup yet' });
}

async function pageErrors({ today }, work, put) {
  put('pageError', await M.ErrorReport.countDocuments({ 'today.day': today }), { level: 'due' });
}

async function hallShifts({ user, today }, work, put) {
  const everywhere = hasInstitutionReach(user) || isPrincipalUser(user);
  if (!everywhere && !user.deptId) return;
  const classes = everywhere ? null : await M.Class.find({ deptId: user.deptId }).select('_id').lean();
  put('hallShift', await M.HallShift.countDocuments({ status: 'pending', date: { $gte: today }, ...(classes ? { classId: { $in: classes.map(c => c._id) } } : {}) }));
}

// ── Warden: only the blocks this warden is responsible for ──

async function hostelWork({ req, today, hhmm }, work, put) {
  const own = await pass(req, hostelScopeMiddleware);
  const blocks = (own && own.hostelScope.assignedBlockIds) || [];
  if (!blocks.length) return;
  const [students, rooms, calls] = await Promise.all([
    M.Student.find({ blockId: { $in: blocks } }).select('trackId').lean(),
    M.HostelRoom.find({ blockId: { $in: blocks } }).select('_id').lean(),
    M.RollCall.find({ date: today, blockId: { $in: blocks } }).select('status opensAt').lean()
  ]);
  const residents = { studentTrackId: { $in: students.map(s => s.trackId).filter(Boolean) } };
  const [passes, late, beds] = await Promise.all([
    M.HostelLeave.countDocuments({ ...residents, status: { $in: ['pending_warden', 'pending_parent_call'] } }),
    M.HostelLeave.countDocuments({ ...residents, status: 'overdue' }),
    M.HostelAllocation.countDocuments({ roomId: { $in: rooms.map(r => r._id) }, status: 'pending' })
  ]);
  put('outing', passes);
  put('lateReturn', late, { level: 'now', note: `${plural(late, 'student has', 'students have')} not come back on time` });
  put('bed', beds);
  const open = calls.find(c => c.status === 'open'), closed = calls.find(c => c.status === 'closed');
  const opensAt = (calls[0] && calls[0].opensAt) || '21:00'; // as routes/hostel.routes.js makes a new one
  const say = open ? 'Tonight’s roll call is open' : closed ? 'Tonight’s roll call is closed and still has to be verified'
    : hhmm >= opensAt && !calls.some(c => c.status === 'verified') ? `The roll call was due at ${opensAt}` : '';
  if (say) put('rollCall', 0, { level: 'now', bare: true, note: say });
}

/** @returns {Promise<object>} { counts, now, due, notes, links, off, day, board, advisor } for one signed-in member of staff */
async function homeWork(req) {
  const { user } = req, access = { flags: {}, pages: {}, ...req.access };
  const { dateStr: today, hhmm: clock } = await nowParts(), hhmm = clock.replace(/^24/, '00'); // Intl writes midnight as 24:00
  const ctx = { req, user, access, today, hhmm }, { work, put } = ledger();
  const { flags, pages } = access, control = tab => flags.isSudo || holdsTab(access, 'control', tab);

  const teaches = user.role === 'teacher' && !flags.isSudo;
  const parts = [
    ...[ownClasses, advisorRequests, coverRequests, swapRequests, repLists, ownGrievances].map(part => [teaches, part]),
    [!flags.isSudo, controllerWork], // its own guards decide; an Acting HOD has no page grant
    [flags.isTimeTableCoordinator || user.isTimeTableCoordinator, timetableWork],
    [flags.isSudo || pages.admin, adminWork],
    [user.role === 'teacher', importWork], // advisors can hold imports without a page grant
    [flags.isSudo || holdsTab(access, 'manage', 'years'), semesterWork],
    [control('backup'), backupWork],
    [flags.isSudo, pageErrors],
    [flags.isSudo || pages.rooms, hallShifts],
    [hasSpecial(user, 'isWarden'), hostelWork]
  ];
  await Promise.all(parts.filter(([wanted]) => wanted).map(([, part]) => part(ctx, work, put).catch(err => {
    console.warn(`[homeWork] ${part.name}:`, err.message);
  })));
  return work;
}

module.exports = { homeWork };
