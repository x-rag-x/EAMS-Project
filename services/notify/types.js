'use strict';

/**
 * Registry of every notice type (muster-features Notifications §5). A type fixes its category,
 * its wording and which actions it offers. Params are cleaned by render.js before they land here.
 */
const CATEGORIES = ['leave', 'att', 'tt', 'grv', 'sub', 'ann', 'sec', 'sys', 'bulk', 'acc'];
const join = parts => parts.filter(Boolean).join(' · ');
const who = p => p.name || 'Someone';

// optional: the buttons are offered, but the notice does not wait for an answer (not under "Needs you").
function type(category, template, extra) {
  return Object.assign({ category, template, priority: 'Normal', actions: [], locked: false, link: null }, extra);
}
const t = (title, body) => ({ title, body });

const TYPES = {
  'leave.requested': type('leave', p => t(`${who(p)} requested leave`, join([p.dates, p.label])), { actions: ['approve', 'decline'], link: 'leave' }),
  'leave.reminder':  type('leave', p => t(`${who(p)} is still waiting for a leave decision`, join([p.dates, p.label])), { actions: ['approve', 'decline'], link: 'leave' }),
  'leave.decided':   type('leave', p => t(`Your leave request was ${p.status || 'decided'}`, join([p.dates, p.label])), { link: 'leave' }),
  'leave.returned':  type('leave', p => t('Your leave request was returned', join([p.dates, p.label])), { link: 'leave' }),
  'od.requested':    type('leave', p => t(`${who(p)} requested on-duty leave`, join([p.dates, p.label])), { actions: ['approve', 'decline'], link: 'od' }),
  'od.decided':      type('leave', p => t(`Your on-duty request was ${p.status || 'decided'}`, join([p.dates, p.label])), { link: 'od' }),
  'od.returned':     type('leave', p => t('Your on-duty request was returned', join([p.dates, p.label])), { link: 'od' }),
  'od.reminder':     type('leave', p => t('On-duty evidence is due', join([p.label, p.dates])), { link: 'od' }),
  'od.update':       type('leave', p => t('On-duty request update', join([p.label])), { link: 'od' }),

  'att.low':     type('att', p => t('Your attendance is low', join([p.label, p.status])), { priority: 'High', link: 'attendance' }),
  'att.falling':       type('att', p => t('Your attendance is falling', join([p.label])), { priority: 'High', link: 'attendance' }),
  'att.falling_class': type('att', p => t('Falling attendance in your class', join([p.className, p.label])), { link: 'attendance' }),
  'att.missing': type('att', p => t('A class is waiting for attendance', join([p.className, p.label])), { link: 'attendance' }),
  'att.alert':   type('att', p => t('Attendance alert', join([p.className, p.label])), { link: 'attendance' }),
  'att.dispute': type('att', p => t('Attendance trust dispute update', join([p.label])), { link: 'dispute' }),

  'tt.update':              type('tt', p => t('Timetable update', join([p.label, p.className])), { link: 'workspace' }),
  'tt.shared':              type('tt', p => t(`${who(p)} shared a timetable with you`, join([p.label, p.className])), { link: 'workspace' }),
  'tt.verify':              type('tt', p => t('A timetable is waiting for your check', join([p.label, p.className])), { link: 'ttApproval' }),
  'tt.deployed':            type('tt', p => t('A timetable went live', join([p.label, p.className])), { link: 'timetable' }),
  'tt.changed_for_you':     type('tt', p => t('Your timetable changed', join([p.label, p.dates])), { link: 'timetable' }),
  'tt.before_bell':         type('tt', p => t('Check before the next period', join([p.label])), { priority: 'High', link: 'liveDay' }),
  'tt.conflict':            type('tt', p => t('A timetable clash needs attention', join([p.label, p.className])), { priority: 'High', link: 'workspace' }),
  'tt.access_request':      type('tt', p => t(`${who(p)} asked for timetable access`, join([p.label])), { link: 'workspace' }),
  'tt.slot_requested':      type('tt', p => t(`${who(p)} asked to mark slots as unavailable`, join([p.label])), { link: 'slotRequest' }),
  'tt.slot_decided':        type('tt', p => t(`Your unavailable slots were ${p.status || 'decided'}`, join([p.label])), { link: 'account' }),
  'tt.subjectset_request':  type('tt', p => t(`${who(p)} asked for a subject set change`, join([p.label])), { link: 'workspace' }),

  'tt.autogen':             type('tt', p => t(p.status === 'failed' ? 'AutoGen could not finish your timetable' : 'AutoGen finished your timetable', join([p.label])), { link: 'autogen' }),

  'sub.requested': type('sub', p => t(`${who(p)} asked you to substitute`, join([p.className, p.dates, p.label])), { actions: ['accept', 'decline'], link: 'substitution' }),
  'sub.accepted':  type('sub', p => t(`${who(p)} accepted the substitution`, join([p.className, p.dates])), { link: 'substitution' }),
  'sub.declined':  type('sub', p => t(`${who(p)} declined the substitution`, join([p.className, p.dates])), { priority: 'High', link: 'substitution' }),
  'sub.assigned':  type('sub', p => t('You have a substitute class', join([p.className, p.dates, p.label])), { link: 'substitution' }),
  'sub.confirmed': type('sub', p => t('Your substitution is confirmed', join([p.className, p.dates])), { link: 'substitution' }),
  'sub.expired':   type('sub', p => t('A substitution request expired', join([p.className, p.dates])), { link: 'substitution' }),
  'sub.cancelled': type('sub', p => t('A substitution was cancelled', join([p.className, p.dates, p.label])), { link: 'substitution' }),
  'sub.changed':   type('sub', p => t('A substitution changed', join([p.className, p.dates, p.label])), { link: 'substitution' }),
  'swap.asked':     type('sub', p => t(`${who(p)} asks to swap a class with you`, join([p.label])), { priority: 'High', actions: ['accept', 'decline'], link: 'timetable' }),
  'swap.accepted':  type('sub', p => t('Your swap was accepted', join([p.label])), { link: 'timetable' }),
  'swap.declined':  type('sub', p => t('Your swap was declined', join([p.label])), { priority: 'High', link: 'timetable' }),
  'swap.failed':    type('sub', p => t('Your swap did not go through', join([p.label])), { priority: 'High', link: 'timetable' }),
  'swap.agreed':    type('sub', p => t('Two teachers swapped a class', join([p.label])), { actions: ['cancel'], optional: true, link: 'liveDay' }),
  'swap.cancelled': type('sub', p => t('A swap was cancelled', join([p.label])), { priority: 'High', link: 'timetable' }),
  'rep.delegated': type('sub', p => t('You were asked to take attendance', join([p.className, p.dates])), { link: 'repShare' }),
  'rep.submitted': type('sub', p => t('A class rep submitted an attendance draft', join([p.className, p.label])), { link: 'repShare' }),

  'grv.filed':           type('grv', p => t(`${who(p)} filed a grievance`, join([p.label])), { link: 'grievance' }),
  'grv.reply':           type('grv', p => t('There is a reply on your grievance', join([p.label])), { link: 'grievance' }),
  'grv.status':          type('grv', p => t(`Your grievance was marked ${p.status || 'updated'}`, join([p.label])), { link: 'grievance' }),
  'grv.confirm_request': type('grv', p => t('Is your grievance fixed?', join([p.label])), { actions: ['confirm', 'reopen'], link: 'grievance' }),
  'grv.assigned':        type('grv', p => t('A grievance was assigned to you', join([p.label])), { link: 'grievance' }),
  'grv.filer_reply':     type('grv', p => t(`${who(p)} replied on a grievance`, join([p.label])), { link: 'grievance' }),
  'grv.reopened':        type('grv', p => t(`${who(p)} reopened a grievance`, join([p.label])), { priority: 'High', link: 'grievance' }),

  'ann.broadcast':    type('ann', p => t(p.title || 'Announcement', p.message || '')),
  'ann.alert':        type('ann', p => t(p.title || 'Alert', p.message || ''), { priority: 'High' }),
  'ann.emergency':    type('ann', p => t(p.title || 'Emergency Alert', p.message || ''), { priority: 'Urgent', locked: true }),
  'ann.circular':     type('ann', p => t(p.title || 'Circular', p.message || '')),
  'ann.announcement': type('ann', p => t(p.title || 'Announcement', p.message || '')),
  'ann.reminder':     type('ann', p => t(p.title || 'Reminder', p.message || '')),
  'ann.update':       type('ann', p => t(p.title || 'Update', p.message || '')),

  'acc.decided':       type('acc', p => t(`Your access request was ${p.status || 'decided'}`, join([p.label])), { link: 'access' }),
  'acc.role_granted':  type('acc', p => t('Your access changed', join([p.label])), { link: 'access' }),
  'acc.role_expiring': type('acc', p => t('Your access is about to expire', join([p.label, p.dates])), { link: 'access' }),
  'acc.acting_role':   type('acc', p => t('You have an acting role', join([p.label, p.dates])), { link: 'access' }),
  'acc.request':       type('acc', p => t(`${who(p)} asked for access`, join([p.label])), { actions: ['approve', 'decline'], link: 'accessRequest' }),

  'sec.new_signin':       type('sec', p => t('New sign-in to your account', join([p.label, p.dates])), { locked: true, priority: 'High', link: 'account' }),
  'sec.password_changed': type('sec', p => t('Your password was changed', join([p.dates])), { locked: true, priority: 'High', link: 'account' }),
  'sec.device_changed':   type('sec', p => t('A device on your account changed', join([p.label, p.dates])), { locked: true, priority: 'High', link: 'account' }),
  'sec.failed_signins':   type('sec', p => t('Failed sign-in attempts on your account', join([p.label, p.dates])), { locked: true, priority: 'High', link: 'account' }),

  'sys.notice':       type('sys', p => t(`Notice from ${p.name || 'Muster'}`, join([p.label]))),
  'sys.alert':        type('sys', p => t('System alert', join([p.label])), { priority: 'High', link: 'byRecord' }), // a page only when BY_KIND knows the record
  'sys.boards_off':   type('sys', p => t('Smart boards are off', join([p.label])), { link: 'boards' }),
  'sys.archive_done': type('sys', p => t('Archive finished', join([p.label])), { link: 'archive' }),

  'bulk.update':        type('bulk', p => t('Bulk import update', join([p.label])), { link: 'bulk' }),
  'bulk.import_done':   type('bulk', p => t('Your import finished', join([p.label])), { link: 'bulk' }),
  'bulk.import_failed': type('bulk', p => t('Your import failed', join([p.label])), { priority: 'High', link: 'bulk' }),

  'event.requested': type('ann', p => t(`${who(p)} submitted an event`, join([p.label, p.dates])), { link: 'eventInbox' }),
  'event.decided':   type('ann', p => t(`Event ${p.status || 'updated'}`, join([p.label, p.dates])), { link: 'events' }),
  'event.changed':   type('ann', p => t('An event changed', join([p.label, p.dates])), { link: 'events' }),
  'event.cancelled': type('ann', p => t('An event was cancelled', join([p.label, p.dates])), { priority: 'High', link: 'events' }),
  'event.checkin':   type('ann', p => t('Event check-in reminder', join([p.label, p.dates])), { priority: 'High', link: 'events' }),
  'event.register':  type('ann', p => t('Event registration open', join([p.label, p.dates])), { link: 'studentEvents' })
};

// Codes for "Why you got this"; the page renders the text from a fixed table (§5).
const REASONS = ['own_request', 'class_advisor', 'hod_of', 'coordinator_of', 'teaches_class', 'free_slot', 'grievance_filer',
  'grievance_handler', 'broadcast', 'emergency', 'own_access', 'security', 'chosen', 'sudo_admin',
  'low_attendance', 'falling_attendance', 'approver', 'approver_sla'];

module.exports = { TYPES, REASONS, CATEGORIES };
