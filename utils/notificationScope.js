'use strict';

/**
 * Who may see which notice (muster-features Notifications, cards N0.1 / N0.4 / N0.5).
 * Shared by the notification routes and the dashboard counts. Deny by default: a notice with no
 * recipient is shown only to people who can act on it.
 */
const { isSudo } = require('./access');
const { isTabAllowed } = require('../config/pageRegistry');

const PRIVATE_TYPES = ['leave-request', 'leave-approval', 'leave-rejection', 'attendance-alert', 'timetable-verification', 'timetable-autogen'];
const NOBODY = { $in: ['', null] };

// A notice with no recipient at all.
const UNADDRESSED = { toUserId: null, toTeacherId: null, toStudentId: null, toTeacherTrackId: NOBODY, toStudentTrackId: NOBODY };

// Which admin tab handles each kind of unaddressed notice.
const HANDLERS = [
  { tab: 'grievance', match: { grievanceId: { $ne: null } } },
  { tab: 'trust', match: { type: 'trust-dispute' } },
  { tab: 'roles', match: { type: 'request', grievanceId: null, message: /^(New )?Sub-Admin (Access )?Request/ } }
];

function holdsAdminTab(req, tab) {
  const grant = req.access && req.access.pages && req.access.pages.admin;
  if (!grant) return false;
  if (Array.isArray(grant.allowedTabs) && !grant.allowedTabs.includes('*') && !grant.allowedTabs.includes(tab)) return false;
  if (!isTabAllowed('admin', tab, grant.module)) return false;
  return Array.isArray(grant.actions) && grant.actions.includes('view');
}

/** Clauses matching the unaddressed notices this caller handles. Empty means none. */
function handlerClauses(req) {
  if (!req.user || req.user.role === 'student') return [];
  if (isSudo(req)) {
    return [Object.assign({}, UNADDRESSED, {
      type: { $nin: PRIVATE_TYPES },
      leaveRequestId: null,
      timetableVersionId: null,
      message: { $not: /timetable verification request/i },
      fromRole: { $ne: 'student' }
    })];
  }
  return HANDLERS
    .filter(h => holdsAdminTab(req, h.tab))
    .map(h => Object.assign({}, UNADDRESSED, h.match));
}

/** Clauses matching the notices addressed to this caller. Students match by id or track ID only. */
function ownClauses(req) {
  const id = req.user._id;
  const trackId = req.user.trackId;
  if (req.user.role === 'student') {
    return [{ toUserId: id }, { toStudentId: id }, ...(trackId ? [{ toStudentTrackId: trackId }] : [])];
  }
  return [
    { toUserId: id },
    { toTeacherId: id, toUserId: null },
    ...(trackId ? [{ toTeacherTrackId: trackId, toUserId: null }] : [])
  ];
}

function visibleFilter(req) {
  return { $or: [...ownClauses(req), ...handlerClauses(req)] };
}

/** The reply a teacher gets when their grievance is closed. Never carries the complaint text. */
function grievanceReplyNotice(grievance, adminName) {
  const note = grievance.resolutionNote ? `: ${grievance.resolutionNote}` : '';
  return {
    type: 'info',
    from: String(adminName || 'Admin').slice(0, 64),
    fromRole: 'Admin',
    toTeacherId: grievance.teacherId,
    message: `[Grievance ${grievance.status}] ${grievance.subject}${note}`.slice(0, 500),
    time: new Date(),
    priority: 'Normal',
    grievanceId: grievance._id
  };
}

module.exports = { holdsAdminTab, visibleFilter, handlerClauses, ownClauses, grievanceReplyNotice, PRIVATE_TYPES };
