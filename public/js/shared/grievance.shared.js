/* public/js/shared/grievance.shared.js
 * Wording both grievance screens use (admin and teacher). No DOM: also loaded by tests in Node.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MusterGriev = factory();
})(this, function () {
  'use strict';

  var MIN = 60000, HOUR = 3600000, DAY = 86400000;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var OPEN = ['new', 'progress', 'waiting'];

  var STATUS = { new: 'New', progress: 'In progress', waiting: 'Waiting on teacher', resolved: 'Resolved', declined: 'Declined', closed: 'Closed' };
  var STATUS_HELP = { new: 'Nobody has picked it up yet', progress: 'Someone is working on it', waiting: 'You asked the teacher something', resolved: 'Done, teacher told', declined: 'Won’t be done, with a reason' };
  var CATEGORIES = {
    attendance: 'Attendance correction', timetable: 'Timetable', leave_sub: 'Leave and substitution', od: 'OD approval',
    facilities: 'Facilities', behaviour: 'Student behaviour', admin: 'Administrative', security: 'Sign-in security', other: 'Other'
  };
  var PRIORITIES = ['Low', 'Normal', 'High', 'Urgent'];
  var DECLINE = { dup: 'Duplicate', scope: 'Outside admin’s say', policy: 'Policy doesn’t allow it', detail: 'Not enough detail', other: 'Other' };
  var ROLES = { sudo: 'Sudo Admin', prin: 'Principal', adm: 'Admin', hod: 'HOD', tt: 'TT coordinator', fac: 'Faculty', sys: 'Muster' };

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function time(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function shortDate(value) { var d = new Date(value); return d.getDate() + ' ' + MONTHS[d.getMonth()]; }
  function dateTime(value) { var d = new Date(value); return shortDate(d) + ', ' + time(d); }
  function dayDiff(a, b) {
    return Math.round((new Date(a.getFullYear(), a.getMonth(), a.getDate()) - new Date(b.getFullYear(), b.getMonth(), b.getDate())) / DAY);
  }

  function span(ms) {
    if (ms < HOUR) return Math.max(1, Math.floor(ms / MIN)) + ' min';
    if (ms < 2 * DAY) return Math.floor(ms / HOUR) + ' h';
    return Math.floor(ms / DAY) + ' d';
  }

  /** { tone: over|soon|ok|wait, text } for an open ticket, otherwise null. */
  function dueChip(ticket, now) {
    now = now || new Date();
    if (OPEN.indexOf(ticket.status) === -1) return null;
    if (ticket.status === 'waiting') return { tone: 'wait', text: 'Waiting on teacher' };
    var due = ticket.due;
    if (!due || !due.resolveBy) return null;
    var replying = !ticket.firstReplyAt && due.replyBy;
    var by = new Date(replying ? due.replyBy : due.resolveBy);
    if (by < now) return { tone: 'over', text: 'Overdue ' + span(now - by) };
    var days = dayDiff(by, now);
    var tone = days === 0 ? 'soon' : 'ok';
    if (replying) {
      var when = days === 0 ? time(by) : (days === 1 ? 'tomorrow' : shortDate(by)) + ', ' + time(by);
      return { tone: tone, text: 'Reply by ' + when };
    }
    if (days === 0) return { tone: tone, text: 'Due today, ' + time(by) };
    return { tone: tone, text: days === 1 ? 'Due tomorrow' : 'Due ' + shortDate(by) };
  }

  function age(value, now) {
    return span((now || new Date()) - new Date(value));
  }

  function duration(ms) {
    if (ms === null || ms === undefined) return '—';
    if (ms < HOUR) return Math.max(1, Math.round(ms / MIN)) + ' m';
    if (ms < DAY) {
      var h = Math.floor(ms / HOUR), m = Math.round((ms % HOUR) / MIN);
      return h + ' h' + (m ? ' ' + m + ' m' : '');
    }
    return Math.round(ms / DAY) + ' d';
  }

  /** Share of the time between filing and the resolve target that has passed, 0 to 100. */
  function timeUsed(ticket, now) {
    if (!ticket.due || !ticket.due.resolveBy) return 0;
    var from = new Date(ticket.createdAt), to = new Date(ticket.due.resolveBy);
    if (to <= from) return 100;
    return Math.max(0, Math.min(100, Math.round(((now || new Date()) - from) / (to - from) * 100)));
  }

  function initials(name) {
    var words = String(name || '').replace(/\b(dr|mr|mrs|ms|prof)\.?\s+/gi, '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return '?';
    return (words[0][0] + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase();
  }

  return {
    STATUS: STATUS, STATUS_HELP: STATUS_HELP, CATEGORIES: CATEGORIES, PRIORITIES: PRIORITIES, DECLINE: DECLINE, ROLES: ROLES, OPEN: OPEN,
    dueChip: dueChip, age: age, duration: duration, timeUsed: timeUsed, initials: initials, shortDate: shortDate, dateTime: dateTime
  };
});
