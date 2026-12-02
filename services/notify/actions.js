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
  if (out.status === 403) throw new ActionError(403, 'FORBIDDEN', 'You can no longer act on this');
  if (out.status === 404) throw new ActionError(404, 'NOT_FOUND', 'The record is no longer there');
  throw new ActionError(500, 'INTERNAL', 'The action could not be completed');
}

// Where "Open" goes: an in-app path per portal. Notices never store URLs (N-S5).
const PATHS = {
  leave:         { Teacher: r => (r === 'own_request' ? '/teacher/leaves' : '/teacher/approvals'), Student: () => '/student/requests' },
  od:            { Teacher: r => (r === 'own_request' ? '/teacher/od' : '/teacher/approvals/od'), Student: () => '/student/requests' },
  attendance:    { Teacher: () => '/teacher/attendance', Student: () => '/student/attendance' },
  timetable:     { Teacher: () => '/teacher/schedule', Student: () => '/student/timetable' },
  substitution:  { Teacher: () => '/teacher/approvals' },
  repShare:      { Teacher: () => '/teacher/attendance', Student: () => '/student/attendance' },
  grievance:     { Teacher: r => (r === 'grievance_filer' ? '/teacher/grievance' : '/admin/grievance') },
  access:        { Teacher: () => '/teacher/profile' },
  accessRequest: { Teacher: () => '/admin/access' },
  archive:       { Teacher: () => '/control' },
  bulk:          { Teacher: () => '/bulk' }
};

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
  const { TYPES } = require('./types');
  const link = TYPES[event.type] && TYPES[event.type].link;
  const byPortal = link && PATHS[link] && PATHS[link][mine.recipientModel];
  if (!byPortal || !(await stillReachable(event.subject, from))) {
    throw new ActionError(404, 'NOT_FOUND', 'The record is no longer there or is out of your reach');
  }
  if (row.state === 'unread') {
    await M.Inbox.updateOne(Object.assign({ _id: id }, mine), { $set: { state: 'read', readAt: new Date() } });
  }
  return { path: byPortal(row.reason && row.reason.code) };
}

module.exports = { act, open, ActionError, TARGETS, PATHS };
