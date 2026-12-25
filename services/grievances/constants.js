'use strict';

/** Ticket vocabulary (muster-features Grievances §3), and how rows from before the migration read. */
const STATUSES = ['new', 'progress', 'waiting', 'resolved', 'declined', 'closed'];
const OPEN_STATUSES = ['new', 'progress', 'waiting'];
const STATUS_LABELS = { new: 'New', progress: 'In progress', waiting: 'Waiting on teacher', resolved: 'Resolved', declined: 'Declined', closed: 'Closed' };
const PRIORITIES = ['Low', 'Normal', 'High', 'Urgent'];
const CATEGORY_LABELS = {
  attendance: 'Attendance correction', timetable: 'Timetable', leave_sub: 'Leave and substitution', od: 'OD approval',
  facilities: 'Facilities', behaviour: 'Student behaviour', admin: 'Administrative', security: 'Sign-in security', other: 'Other'
};
const CATEGORIES = Object.keys(CATEGORY_LABELS);
const DECLINE_REASONS = { dup: 'Duplicate', scope: 'Outside admin’s say', policy: 'Policy doesn’t allow it', detail: 'Not enough detail', other: 'Other' };

const LEGACY_STATUS = { Pending: 'new', 'In Progress': 'progress', Resolved: 'resolved', Cancelled: 'declined' };
const LEGACY_CATEGORY = {
  'Attendance Correction': 'attendance', Attendance: 'attendance', 'Timetable Issue': 'timetable',
  'Leave Request Issue': 'leave_sub', 'OD Approval Issue': 'od', 'Facilities / Infrastructure': 'facilities',
  'Student Behaviour': 'behaviour', Administrative: 'admin'
};

const normStatus = s => (STATUSES.includes(s) ? s : LEGACY_STATUS[s] || 'new');
const normCategory = c => (CATEGORIES.includes(c) ? c : LEGACY_CATEGORY[c] || 'other');
/** Stored values that read as `status`, so filters also match rows not yet migrated. */
const storedStatuses = status => [status, ...Object.keys(LEGACY_STATUS).filter(k => LEGACY_STATUS[k] === status)];
const storedCategories = category => [category, ...Object.keys(LEGACY_CATEGORY).filter(k => LEGACY_CATEGORY[k] === category)];
const formatTicketNo = seq => `GRV-${String(seq).padStart(4, '0')}`;

module.exports = {
  STATUSES, OPEN_STATUSES, STATUS_LABELS, PRIORITIES, CATEGORIES, CATEGORY_LABELS, DECLINE_REASONS,
  normStatus, normCategory, storedStatuses, storedCategories, formatTicketNo
};
