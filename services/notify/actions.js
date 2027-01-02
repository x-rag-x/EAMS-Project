'use strict';

/**
 * Actions and links on a notice (N1.5). `event.subject.kind` names the record; the table below says
 * which module route acts on it. The module decides again whether this person may do it now.
 */
const M = require('../../models');
const { dispatch } = require('./dispatch');
const { logAction } = require('../../utils/logAction');

// Routers are loaded on first use: some of them call notify(), which loads this file.
const router = name => require(`../../routes/${name}.routes`);
const withNote = (note, key = 'remarks') => (note ? { [key]: note } : {});
const post = (path, body) => ({ method: 'POST', path, body });
const put = (path, body) => ({ method: 'PUT', path, body });

const TARGETS = {
  studentLeave: { router: 'studentLeave',
    approve: (id, note) => post(`/${id}/permit`, withNote(note)),
    decline: (id, note) => post(`/${id}/reject`, withNote(note, 'reason')) },
  leaveReview: { router: 'leave',
    approve: (id, note) => put(`/review/${id}`, Object.assign({ action: 'Approved' }, withNote(note))),
    decline: (id, note) => put(`/review/${id}`, Object.assign({ action: 'Rejected' }, withNote(note))) },
  facultyLeaveHod: { router: 'leave',
    approve: (id, note) => post(`/faculty/${id}/hod-permit`, withNote(note)),
    decline: (id, note) => post(`/faculty/${id}/hod-reject`, withNote(note, 'reason')) },
  facultyLeavePrincipal: { router: 'leave',
    approve: (id, note) => post(`/faculty/${id}/principal-approve`, withNote(note)),
    decline: (id, note) => post(`/faculty/${id}/principal-reject`, withNote(note, 'reason')) },
  teacherLeave: { router: 'leave',
    approve: (id) => put(`/teacher/${id}/hod-approve`, {}),
    decline: (id, note) => put(`/teacher/${id}/hod-reject`, withNote(note)) },
  od: { router: 'od',
    approve: (id, note) => post(`/${id}/approve`, withNote(note)),
    decline: (id, note) => post(`/${id}/reject`, withNote(note, 'reason')) },
  substitution: { router: 'substitution',
    accept: (id) => post(`/${id}/accept`, {}),
    decline: (id, note) => post(`/${id}/reject`, withNote(note, 'reason')) },
  swap: { router: 'classSwap',
    accept: (id) => post(`/${id}/accept`, {}),
    decline: (id, note) => post(`/${id}/decline`, withNote(note, 'reason')),
    cancel: (id, note) => post(`/${id}/cancel`, withNote(note, 'reason')) },
  accessRequestHod: { router: 'accessRequest',
    approve: (id, note) => post(`/${id}/hod-approve`, withNote(note, 'note')),
    decline: (id, note) => post(`/${id}/hod-deny`, withNote(note, 'reason')) },
  accessRequest: { router: 'accessRequest',
    approve: (id, note) => post(`/${id}/approve`, withNote(note, 'decisionNote')),
    decline: (id, note) => post(`/${id}/deny`, withNote(note, 'reason')) },
  grievance: { router: 'grievances',
    confirm: (id) => post(`/${id}/confirm`, {}),
    reopen: (id, note) => post(`/${id}/reopen`, { message: note || '' }) }
};

const NEEDS_NOTE = ['decline', 'reopen', 'cancel'];

class ActionError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
    this.publicMessage = message; // fixed sentences only, safe to send
  }
}

async function loadMine(mine, id) {
  const row = await M.Inbox.findOne(Object.assign({ _id: id }, mine)).lean();
  if (!row) throw new ActionError(404, 'NOT_FOUND', 'Notice not found');
  const event = await M.NotificationEvent.findById(row.eventId).lean();
  if (!event) throw new ActionError(404, 'NOT_FOUND', 'Notice not found');
  return { row, event };
}

async function act(mine, id, action, { from, note } = {}) {
  const { row, event } = await loadMine(mine, id);
  if (!(event.actions || []).includes(action)) throw new ActionError(400, 'NOT_ALLOWED', 'That action is not available on this notice');
  if (row.actionDone && row.actionDone.at) throw new ActionError(409, 'ALREADY_DONE', 'This was already done');
  const subject = event.subject || {};
  const target = TARGETS[subject.kind];
  if (!target || !target[action] || !/^[a-f0-9]{24}$|^[A-Za-z0-9_-]{1,64}$/.test(subject.id || '')) {
    throw new ActionError(400, 'NOT_ACTIONABLE', 'This notice cannot be acted on here');
  }

  // The modules refuse these without a reason, and that refusal must not look like "already handled".
  if (NEEDS_NOTE.includes(action) && !String(note || '').trim()) {
    throw new ActionError(400, 'NOTE_REQUIRED', 'Write a short reason first');
  }

  // Claim the row first so two quick presses can't both reach the module.
  const key = Object.assign({ _id: id }, mine);
  const claim = await M.Inbox.updateOne(Object.assign({ 'actionDone.at': null }, key),
    { $set: { actionDone: { action, at: new Date(), result: 'pending' } } });
  if (!claim.matchedCount) throw new ActionError(409, 'ALREADY_DONE', 'This was already done');
  const release = () => M.Inbox.updateOne(key, { $set: { actionDone: { action: '', at: null, result: '' } } });
  const finish = result => M.Inbox.updateOne(key, { $set: {
    actionDone: { action, at: new Date(), result }, needsAction: false, state: 'read', readAt: new Date()
  } });

  let out;
  try {
    const call = target[action](subject.id, note);
    out = await dispatch(router(target.router), Object.assign(call, { from }));
  } catch (err) {
    await release();
    throw err;
  }

  await logAction(from.user.trackId || from.user._id, from.user.name || '', from.user.role, 'Notice Action',
    `${event.type} ${action} -> ${out.status}`, 'data', 'info', from.ip || '', from.user.sessionId || '',
    { module: 'system', subType: 'action' });

  if (out.status >= 200 && out.status < 300) {
    await finish('done');
    return { action, result: 'done' };
  }
  if (out.status === 400 || out.status === 409) {
    await finish('stale');
    throw new ActionError(409, 'STALE', 'This was already handled or has changed. Open it to see where it stands.');
  }
  await release();
  if (out.status === 403 && out.body && out.body.code === 'CONFIRM_PASSWORD') throw new ActionError(403, 'CONFIRM_PASSWORD', out.body.error);
  if (out.status === 403) throw new ActionError(403, 'FORBIDDEN', 'You can no longer act on this');
  if (out.status === 404) throw new ActionError(404, 'NOT_FOUND', 'The record is no longer there');
  throw new ActionError(500, 'INTERNAL', 'The action could not be completed');
}

// Where "Open" goes. A notice about one record goes by the kind of record, any other by its type.
// Each entry gives the page for that reader, or null when they have no page to open (N-S5: no stored URLs).
const own = 'own_request';
const timetable = tab => c => (c.can('timetable') ? `/timetable/${tab}` : '/teacher/schedule');
const adminOnly = path => c => (c.can('admin') ? path : null);
const staffLeave = c => (c.can('controller') ? '/hod/inbox' : '/teacher/leaves/hod-pending');

const BY_KIND = {
  studentLeave:          { Teacher: () => '/teacher/approvals/leaves', Student: () => '/student/requests/leave' },
  leaveReview:           { Teacher: () => '/teacher/approvals/leaves', Student: () => '/student/requests/leave' },
  facultyLeaveHod:       { Teacher: staffLeave },
  facultyLeavePrincipal: { Teacher: staffLeave },
  teacherLeave:          { Teacher: staffLeave },
  od:                    { Teacher: () => '/teacher/approvals/od', Student: () => '/student/requests/od' },
  substitution:          { Teacher: () => '/teacher/leaves/substitutes' },
  opsErrors:             { Teacher: c => (c.can('control') ? '/control/data-health' : null) },
  accessRequestHod:      { Teacher: adminOnly('/admin/access/requests') },
  accessRequest:         { Teacher: adminOnly('/admin/access/requests') }
};

const PATHS = {
  leave:         { Teacher: c => (c.reason === own ? '/teacher/leaves/applications' : '/teacher/approvals/leaves'), Student: () => '/student/requests/leave' },
  od:            { Teacher: c => (c.reason === own ? '/teacher/od' : '/teacher/approvals/od'), Student: () => '/student/requests/od' },
  attendance:    { Teacher: c => (c.reason === 'class_advisor' ? '/teacher/reports/defaulters' : '/teacher/attendance'), Student: () => '/student/attendance' },
  dispute:       { Teacher: c => (c.can('admin') ? '/admin/trust' : '/teacher/device-verify'), Student: () => '/student/attendance' },
  timetable:     { Teacher: () => '/teacher/schedule', Student: () => '/student/timetable' },
  liveDay:       { Teacher: c => (c.can('controller') ? '/hod/live' : timetable('classes')(c)) },
  boards:        { Teacher: c => (c.can('rooms') ? '/rooms/boards' : null) },
  workspace:     { Teacher: timetable('workspaces') },
  ttApproval:    { Teacher: timetable('approvals') },
  autogen:       { Teacher: timetable('autogen') },
  slotRequest:   { Teacher: () => '/hod/inbox' },
  substitution:  { Teacher: c => (c.reason === own ? '/teacher/leaves/applications' : '/teacher/leaves/duties') },
  repShare:      { Teacher: () => '/teacher/attendance', Student: () => '/student/reports' },
  grievance:     { Teacher: c => (c.reason === 'grievance_filer' ? '/teacher/grievance' : '/admin/grievance') },
  access:        { Teacher: () => '/teacher/profile' },
  accessRequest: { Teacher: adminOnly('/admin/access/requests') },
  account:       { Teacher: () => '/teacher/profile', Student: () => '/student/profile' },
  archive:       { Teacher: c => (c.can('control') ? '/control/archive' : null) },
  bulk:          { Teacher: c => (c.can('bulk') ? '/bulk' : null) },
  events:        { Teacher: () => '/teacher/events', Student: () => '/student/events' },
  eventInbox:    { Teacher: c => (c.can('controller') ? '/hod/inbox' : '/teacher/events') },
  studentEvents: { Student: () => '/student/events', Teacher: () => '/teacher/events' },
  byRecord:      {} // opens a page only when BY_KIND knows the record
};

/** The Notifications page of this person's own portal: where every bell leads. */
function homeFor(access) {
  const { kind, flags = {}, pages = {} } = access || {};
  if (kind === 'student') return '/student/notifications';
  if (flags.isHod || flags.isPrincipal) return '/hod/notifications';
  return pages.admin || pages['*'] ? '/admin/notifications' : '/teacher/notifications';
}

/** The page a notice opens for this reader, or null. `access` is the reader's resolved page access. */
function pathFor({ type, kind, model, reason, access, subjectId }) {
  const { TYPES } = require('./types');
  const link = TYPES[type] && TYPES[type].link;
  const target = (link !== null && BY_KIND[kind] && BY_KIND[kind][model]) || (link && PATHS[link] && PATHS[link][model]);
  if (!target) return null;
  const pages = (access && access.pages) || {};
  const base = target({ reason: reason || '', can: page => Boolean(pages[page] || pages['*']) });
  if (!base) return null;
  if (subjectId && base === '/hod/inbox' && ['facultyLeaveHod', 'facultyLeavePrincipal', 'teacherLeave', 'studentLeave', 'od'].includes(kind)) {
    return `${base}?request=${encodeURIComponent(String(subjectId))}`;
  }
  return base;
}

// Records whose module has a detail route: its own 200/403/404 is the access check.
const DETAIL = {
  studentLeave:          { router: 'studentLeave', path: id => `/${id}` },
  leaveReview:           { router: 'leave', path: id => `/detail/${id}` },
  facultyLeaveHod:       { router: 'leave', path: id => `/faculty/${id}` },
  facultyLeavePrincipal: { router: 'leave', path: id => `/faculty/${id}` },
  od:                    { router: 'od', path: id => `/${id}` }
};

async function stillReachable(subject, from) {
  if (!subject || !subject.id) return true;
  if (subject.kind === 'grievance') {
    const { grievanceScope } = require('../grievances/scope');
    const scope = await grievanceScope({ user: from.user, access: from.access });
    return Boolean(await M.Grievance.findOne({ $and: [{ _id: subject.id }, scope] }).select('_id').lean());
  }
  const detail = DETAIL[subject.kind];
  if (!detail) return true;
  const out = await dispatch(router(detail.router), { method: 'GET', path: detail.path(subject.id), from });
  return out.status === 200;
}

async function open(mine, id, { from }) {
  const { row, event } = await loadMine(mine, id);
  const path = pathFor({
    type: event.type, kind: event.subject && event.subject.kind, model: mine.recipientModel,
    reason: row.reason && row.reason.code, access: from.access,
    subjectId: event.subject && event.subject.id
  });
  if (!path || !(await stillReachable(event.subject, from))) {
    throw new ActionError(404, 'NOT_FOUND', 'The record is no longer there or is out of your reach');
  }
  if (row.state === 'unread') {
    await M.Inbox.updateOne(Object.assign({ _id: id }, mine), { $set: { state: 'read', readAt: new Date() } });
  }
  return { path };
}

module.exports = { act, open, pathFor, homeFor, ActionError, TARGETS, PATHS, BY_KIND };
