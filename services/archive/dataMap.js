'use strict';

/**
 * What archiving a finished batch does to every collection that holds something about a student or a
 * class (muster-features Archive, card A0.1), with the owner's decisions of 2026-12-01. A PROPOSAL
 * until the owner approves docs/archive-data-map.md. Nothing here reads or writes data.
 *
 * action: delete — documents removed
 *         pull   — only the graduates' (or the batch classes') entries removed from shared documents
 *         flag   — kept in Muster, marked archived
 *         timed  — handled by its own daily job, not by the batch run
 *         keep   — left as it is
 * arrear: what happens to an arrear student's part: keep | remove | clear (a field) | class (goes with the class)
 * archive: true when a copy goes into the vault first.
 * ctx: { graduateIds, graduateTrackIds, graduateRegNos, arrearIds, arrearTrackIds,
 *        classIds, classRefs (class ids and names as text), grievanceIds, solvedBefore }
 */

const byId = field => ctx => ({ [field]: { $in: ctx.graduateIds } });
const byTrack = field => ctx => ({ [field]: { $in: ctx.graduateTrackIds } });
const byEither = (idField, trackField) => ctx => ({ $or: [{ [idField]: { $in: ctx.graduateIds } }, { [trackField]: { $in: ctx.graduateTrackIds } }] });
// Graduates and arrear students together.
const leavingIds = ctx => [...ctx.graduateIds, ...ctx.arrearIds];
const leavingTracks = ctx => [...ctx.graduateTrackIds, ...ctx.arrearTrackIds];
const leavingByEither = ctx => ({ $or: [{ studentId: { $in: leavingIds(ctx) } }, { studentTrackId: { $in: leavingTracks(ctx) } }] });
const byClass = field => ctx => ({ [field]: { $in: ctx.classIds } });
const byClassRef = field => ctx => ({ [field]: { $in: ctx.classRefs } });

const entry = (model, group, action, archive, deleteOrder, reason, select, arrear = 'keep') => Object.assign({ model, group, action, archive, deleteOrder, reason, arrear }, select ? { select } : {});
const del = (model, group, order, reason, select) => entry(model, group, 'delete', true, order, reason, select);
const drop = (model, group, order, reason, select) => entry(model, group, 'delete', false, order, reason, select);
const pull = (model, group, order, reason, select, array, matches) => Object.assign(entry(model, group, 'pull', true, order, reason, select), { array, matches });
const isGraduate = (item, ctx) => ctx.graduateTrackIds.includes(item.studentTrackId);
const keep = (model, group, reason) => entry(model, group, 'keep', false, 0, reason);
const also = (arrear, item) => Object.assign(item, { arrear });
const timed = (model, order, reason, select) => entry(model, 'Grievances (daily job, 3 months after solved)', 'timed', true, order, reason, select);

const MAP = [
  // ── The graduates themselves ──
  also('clear', del('Student', 'Students', 90, 'The record itself. An arrear student keeps it, without the trust score.', ctx => ({ _id: { $in: ctx.graduateIds } }))),
  drop('User', 'Students', 95, 'Sign-in record; removed so graduates cannot sign in.', ctx => ({ role: 'student', trackId: { $in: ctx.graduateTrackIds } })),
  drop('Password', 'Students', 89, 'Password hashes are never archived.', byTrack('trackId')),
  drop('LoginSession', 'Students', 10, 'Open sessions are ended.', byTrack('trackId')),
  keep('LoginHistory', 'Students', 'Sign-in audit trail stays in Muster.'),

  // ── Attendance ──
  del('StudentAttendance', 'Attendance', 20, 'Attendance totals. Arrear students keep theirs.', byTrack('studentTrackId')),
  del('AttendanceAdjustment', 'Attendance', 20, 'Corrections that are part of the totals. Arrear students keep theirs.', byEither('studentId', 'studentTrackId')),
  del('TermResult', 'Attendance', 20, 'Final numbers of each semester. Arrear students keep theirs.', byEither('studentId', 'studentTrackId')),
  also('remove', del('AttendanceEntitlement', 'Attendance', 20, 'Day-by-day attendance entitlements.', ctx => ({ studentTrackId: { $in: leavingTracks(ctx) } }))),
  also('remove', del('LiveSessionsAtt', 'Attendance', 20, 'Day-by-day QR marks.', leavingByEither)),
  also('class', del('ClassAttendance', 'Attendance', 30, 'Daily registers of the batch’s classes.', byClassRef('classId'))),
  also('class', del('ClassSession', 'Attendance', 31, 'Scheduled periods of those classes.', byClassRef('classId'))),
  also('class', del('SlotMaterialLink', 'Attendance', 32, 'Classroom session material links attached to those classes.', byClassRef('classId'))),
  also('class', del('SlotPlan', 'Attendance', 32, 'Topic and private teaching notes planned for those classes.', byClassRef('classId'))),
  also('class', del('QuickPassSession', 'Attendance', 30, 'Quick Pass runs of those classes.', byClass('classId'))),
  also('class', del('ScanLiveSession', 'Attendance', 30, 'Scan Live runs of those classes.', byClass('classId'))),
  also('class', del('LiveSession', 'Attendance', 30, 'Live QR sessions of those classes.', byClass('classId'))),
  also('class', del('RepShareSession', 'Attendance', 30, 'Rep Share drafts of those classes.', byClass('classId'))),
  pull('ExamAttendance', 'Attendance', 25, 'Exam halls mix classes: only the graduates’ rows are taken out. Arrear students keep theirs.', byTrack('records.studentTrackId'), 'records', isGraduate),

  // ── Leave and on duty ──
  del('LeaveRequest', 'Leave and OD', 20, 'Student leave requests.', byId('studentId')),
  del('ODRequest', 'Leave and OD', 20, 'On-duty requests.', byId('studentId')),
  pull('GroupODInvite', 'Leave and OD', 20, 'A team can include other batches: only graduates are taken out.', byTrack('members.studentTrackId'), 'members', isGraduate),
  del('ActivityEvidence', 'Leave and OD', 15, 'Evidence records. The files stay on Drive; their ids are archived.', byTrack('uploadedBy')),
  keep('SpecialActivity', 'Leave and OD', 'Defines activity types; holds no student data.'),
  keep('EventListItem', 'Events', 'Event type, category, level and role lists; hold no student data.'),
  keep('CampusEvent', 'Events', 'Campus event records and plans stay for institutional history.'),
  keep('CampusEventSlot', 'Events', 'Per-class event schedule changes stay with the class history.'),
  also('remove', del('CampusEventMember', 'Events', 20, 'Event group memberships of graduating students.', ctx => ({ kind: 'student', trackId: { $in: leavingTracks(ctx) } }))),
  also('remove', del('CampusEventCheckin', 'Events', 20, 'Event check-in records of graduating students.', ctx => ({ studentTrackId: { $in: leavingTracks(ctx) } }))),
  also('remove', del('CampusEventRegistration', 'Events', 20, 'Event registrations of graduating students.', ctx => ({ studentTrackId: { $in: leavingTracks(ctx) } }))),

  // ── Trust and devices ──
  also('remove', del('TrustEvent', 'Trust and devices', 20, 'Trust ledger. The one exception to “never deleted”: only the archive job, only after the vault copy is checked, each deletion logged.', leavingByEither)),
  also('remove', del('TrustDispute', 'Trust and devices', 21, 'Disputes the class advisor raised for them.', leavingByEither)),
  del('StudentDevice', 'Trust and devices', 20, 'Bound devices.', byEither('studentId', 'studentTrackId')),
  drop('DeviceBinding', 'Trust and devices', 20, 'Install bindings have no use after the student leaves.', byTrack('studentTrackId')),
  drop('DeviceRegistrationTicket', 'Trust and devices', 20, 'Short-lived registration tickets.', byEither('studentId', 'studentTrackId')),
  del('DeviceReplacementRequest', 'Trust and devices', 20, 'Device change requests.', byEither('studentId', 'studentTrackId')),
  pull('DeviceShareCase', 'Trust and devices', 22, 'A case can involve several students: only graduates are taken out.', byTrack('students.studentTrackId'), 'students', isGraduate),
  del('MovementEvent', 'Trust and devices', 20, 'Gate and movement events.', byTrack('studentTrackId')),
  timed('Grievance', 23, 'Every finished grievance, teachers’ too: 3 months after it was solved, or after it was declined.', ctx => ({
    $or: [
      { status: { $in: ['resolved', 'closed', 'Resolved'] }, resolvedAt: { $lte: ctx.solvedBefore } },
      { status: { $in: ['declined', 'Cancelled'] }, $or: [{ 'decline.at': { $lte: ctx.solvedBefore } }, { cancelledAt: { $lte: ctx.solvedBefore } }] }
    ]
  })),
  timed('GrievanceMessage', 22, 'The conversation moves with its grievance. Attached files stay on Drive; their ids are archived.', ctx => ({ grievanceId: { $in: ctx.grievanceIds } })),

  // ── Hostel ──
  del('HostelAllocation', 'Hostel', 20, 'Room allocation; the room is freed.', byTrack('studentTrackId')),
  del('HostelAttendance', 'Hostel', 20, 'Hostel roll-call marks.', byTrack('studentTrackId')),
  del('HostelLeave', 'Hostel', 20, 'Hostel leaves.', byTrack('studentTrackId')),
  keep('RollCall', 'Hostel', 'Holds only counts, no student entries.'),

  // ── The batch's classes ──
  entry('Class', 'Classes', 'flag', false, 99, 'Stays in Muster with its subjects, marked archived: hidden from dropdowns, still shown in the Classes and Subjects tabs.', ctx => ({ _id: { $in: ctx.classIds } })),
  keep('Assignment', 'Classes', 'Classes and subjects are not archived; the links stay with them.'),
  keep('Term', 'Classes', 'The semester dates of the batch; holds no student data.'),
  keep('ClassTerm', 'Classes', 'What a class had in each semester; stays with the class.'),
  keep('TermRollover', 'Classes', 'The record of each semester change; holds no student data.'),
  keep('ClassSubjectSet', 'Classes', 'Classes and subjects are not archived; the links stay with them.'),
  keep('CurriculumAssignment', 'Classes', 'Classes and subjects are not archived; the links stay with them.'),
  keep('SemesterSubjectSet', 'Classes', 'Classes and subjects are not archived; the links stay with them.'),
  del('Timetable', 'Classes', 40, 'Live timetable rows.', byClass('classId')),
  del('SectionTimetable', 'Classes', 40, 'Section timetables.', byClass('classId')),
  del('Override', 'Classes', 40, 'Day overrides.', byClass('classId')),
  del('DayInstance', 'Classes', 40, 'Built day timetables.', byClass('classId')),
  pull('WeekInstance', 'Classes', 40, 'A week can hold combined slots of other classes.', byClass('modifiedSlots.primaryClassId'), 'modifiedSlots', (item, ctx) => ctx.classIds.some(id => String(id) === String(item.primaryClassId))),
  keep('Exam', 'Classes', 'The class still exists, and arrear students’ exam attendance refers to these exams.'),
  del('HallShift', 'Classes', 40, 'Hall changes for those classes.', byClass('classId')),

  // ── Timetable drafts and history: they only mention a class ──
  keep('TimetableVersion', 'Timetable history', 'Published history; the class still resolves: the class stays.'),
  keep('TimetableCommit', 'Timetable history', 'Change history; the class still resolves: the class stays.'),
  keep('TimetableCommitClass', 'Timetable history', 'Change history; the class still resolves: the class stays.'),
  keep('SemesterTemplate', 'Timetable history', 'Templates are reused by later batches.'),
  keep('LayoutPreset', 'Timetable history', 'Layout presets are reused.'),
  keep('TimetableDraft', 'Timetable history', 'Working drafts owned by staff.'),
  keep('DraftOp', 'Timetable history', 'Draft edit history owned by staff.'),
  keep('DraftVersion', 'Timetable history', 'Draft history owned by staff.'),
  keep('TimetableWorkspace', 'Timetable history', 'Staff workspaces.'),
  keep('WorkspaceClassDraft', 'Timetable history', 'Staff workspace drafts.'),
  keep('WorkspaceDraftCopy', 'Timetable history', 'Staff workspace drafts.'),
  keep('WorkspaceCheckpoint', 'Timetable history', 'Staff workspace history.'),
  keep('WorkspaceComment', 'Timetable history', 'Staff workspace comments.'),
  keep('WorkspaceShare', 'Timetable history', 'Staff sharing records.'),
  keep('AutoGenRun', 'Timetable history', 'Generator run history.'),
  keep('DeployRun', 'Timetable history', 'Holds publish report counts.'),
  keep('TimetableUserState', 'Timetable history', 'Staff screen state (open tabs).'),
  keep('SubjectSetConfirmation', 'Timetable history', 'Staff confirmations.'),
  keep('MaintenanceWindow', 'Timetable history', 'Past publish windows.'),
  keep('RegistrationWindow', 'Timetable history', 'Past device registration windows; no student data.'),
  keep('Alert', 'Timetable history', 'Operational alerts for staff.'),

  // ── Notices ──
  drop('Notification', 'Notices', 12, 'Notices to graduates are deleted, not archived.', byId('toStudentId')),
  drop('Inbox', 'Notices', 12, 'Inbox rows of graduates are deleted, not archived.', ctx => ({ recipientModel: 'Student', recipientId: { $in: ctx.graduateIds } })),
  drop('NotificationPref', 'Notices', 12, 'Notice settings of graduates.', ctx => ({ userModel: 'Student', userId: { $in: ctx.graduateIds } })),

  // ── Staff records and audit ──
  keep('Log', 'Logs', 'Encrypted audit log stays in Muster.'),
  keep('TeacherLeaveRequest', 'Staff records', 'A teacher’s own record; the class still resolves: the class stays.'),
  keep('ClassSwap', 'Staff records', 'Two teachers swapped a class once; it says nothing about a student.'),
  keep('ScratchpadShare', 'Staff records', 'Shares between staff.'),
  keep('ExportHistory', 'Staff records', 'Export history; stores filters only.'),
  keep('ExportTemplate', 'Staff records', 'Saved filters.'),
  keep('BulkImportBatch', 'Staff records', 'Import records, their rows and the uploaded files stay exactly as they are.'),
  keep('UndoLog', 'Staff records', 'Recycle bin; entries expire on their own.'),
  keep('AggregatedCount', 'Staff records', 'Totals only; recounted after the run.'),
  keep('ArchiveJob', 'Staff records', 'The archive’s own drafts: student ids and outcomes, no names.')
];

const ACTION_TEXT = { delete: 'Removed', pull: 'Their entries removed', flag: 'Kept, marked archived', timed: 'Removed after 3 months', keep: 'Kept' };
const ARREAR_TEXT = { keep: 'Keep theirs', remove: 'Removed', clear: 'Trust score cleared', class: 'Goes with the class' };
const SIDE_EFFECTS = [
  'Three months after solving, a teacher no longer sees that grievance in “My Grievances”, and the admin Insights figures no longer count it. Only the Vault does, which is for Sudo Admins.',
  'Once an arrear class’s registers are removed, recalculating an arrear student’s attendance would set their total to 0. The archive run must freeze their totals, with a test.'
];

/** The document the owner approves; the test keeps docs/archive-data-map.md equal to it. */
function toMarkdown() {
  const groups = [...new Set(MAP.map(e => e.group))];
  const lines = [
    '# Archive data map (card A0.1)',
    '',
    '**Status: revised with your decisions of 2026-12-01, waiting for approval.** Nothing is archived or removed by this list; no other Archive card is built until it is approved. The vault is for Sudo Admins only, and archives are kept for ever.',
    '',
    'When a finished batch is archived, this is what happens to every collection that holds something about a student or a class. Source: `services/archive/dataMap.js` (a test keeps this file equal to it).',
    '',
    '"Graduates" are the students marked Completed. Arrear students stay in Muster: they attend exams only, with no daily classes.',
    '',
    '## Your decisions',
    '',
    '1. Classes and subjects are not archived: they stay in the database, and a finished class is only marked archived. The batch’s daily registers go to the vault. Arrear students keep exam attendance and attendance totals.',
    '2. Every grievance, teachers’ included, moves to the vault 3 months after it is solved or declined, by an automatic daily job (no step-up). Only the class advisor raises a dispute for a student (built).',
    '3. The trust ledger and trust disputes of graduates and arrear students go to the vault and are removed. Only students still in classes keep a trust score.',
    '4. Import history is not touched.',
    '',
    'In every case nothing is removed until the vault copy has been downloaded and checked.',
    ''
  ];
  for (const group of groups) {
    lines.push(`## ${group}`, '', '| Collection | In Muster after the run | Arrear students | Copy in the vault | Why |', '|---|---|---|---|---|');
    for (const e of MAP.filter(x => x.group === group)) {
      const arrear = e.action === 'keep' || e.action === 'flag' || e.action === 'timed' ? '—' : ARREAR_TEXT[e.arrear];
      lines.push(`| \`${e.model}\` | ${ACTION_TEXT[e.action]} | ${arrear} | ${e.archive ? 'Yes' : e.action === 'keep' ? 'No (it stays)' : 'No'} | ${e.reason} |`);
    }
    lines.push('');
  }
  lines.push('## Worth knowing', '', ...SIDE_EFFECTS.map(x => `- ${x}`), '');
  return lines.join('\n');
}

module.exports = Object.assign(MAP, { toMarkdown });
