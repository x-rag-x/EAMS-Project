/* public/js/pages/admin.students.js
 * Admin "Students" (muster-features Students): KPI tiles, filters, table or cards, row and bulk
 * actions, and the student profile. The server decides scope and rights.
 * The renderers are pure so tests can load this file in Node. Every value goes through esc().
 */
(function (root) {
  'use strict';

  var inNode = typeof module === 'object' && module.exports;
  var esc = inNode ? require('../core/escape').escapeHtml : function (s) { return root.escapeHtml(s); };
  var val = function (v, fallback) { return esc(v === null || v === undefined || v === '' ? (fallback || '—') : String(v)); };
  var icon = function (name, size) { return '<re-icon icon="' + name + '" size="' + (size || 14) + '"></re-icon>'; };
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function date(value) {
    if (!value) return '—';
    var d = new Date(value);
    return isNaN(d.getTime()) ? val(value) : d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
  }

  function initials(name) {
    var words = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return '?';
    return (words[0][0] + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase();
  }

  var avatar = function (name, size) { return '<span class="stx-av ' + (size || '') + '">' + esc(initials(name)) + '</span>'; };

  function band(pct) {
    if (pct === null || pct === undefined) return null;
    if (pct < 75) return { cls: 'low', text: 'Below 75%' };
    if (pct < 85) return { cls: 'mid', text: '75 to 84%' };
    return { cls: 'ok', text: '85% and over' };
  }

  function attendanceCell(pct) {
    var b = band(pct);
    if (!b) return '<span class="stx-att none" title="No classes recorded yet">No classes yet</span>';
    return '<span class="stx-att ' + b.cls + '" title="' + b.text + '"><span class="bar"><i style="width:' + Math.max(0, Math.min(100, Number(pct))) + '%"></i></span><b>' + Number(pct) + '%</b></span>';
  }

  var isRestricted = function (s) { return Boolean(s.status) && s.status !== 'active'; };
  var statusMark = function (s) { return '<span class="stx-status ' + (isRestricted(s) ? 'off' : 'on') + '">' + (isRestricted(s) ? 'Restricted' : 'Active') + '</span>'; };

  function pills(s) {
    var hostel = s.residency === 'hostel' || s.residency === 'hosteler';
    var lateral = String(s.admissionType || '').toLowerCase().indexOf('lateral') !== -1;
    var gender = String(s.gender || '').charAt(0).toUpperCase();
    return '<span class="stx-pill ' + (hostel ? 'blue' : '') + '">' + (hostel ? 'Hosteller' : 'Day scholar') + '</span>' +
      (gender ? '<span class="stx-pill ' + (gender === 'F' ? 'pink' : 'blue') + '">' + esc(gender) + '</span>' : '') +
      (lateral ? '<span class="stx-pill amber">Lateral</span>' : '') +
      (s.isRep ? '<span class="stx-pill violet">Rep</span>' : '');
  }

  // The department code where it is known, so the column stays narrow.
  var classLine = function (s, opts) { return [(opts && opts.codes && opts.codes[String(s.deptId)]) || s.deptName, s.batch].filter(Boolean).join(' · '); };

  function checkbox(s, opts) {
    var on = Boolean(opts.selected && opts.selected[s._id]);
    return '<input type="checkbox" data-check="' + esc(s._id) + '"' + (on ? ' checked' : '') + ' aria-label="Select ' + esc(s.name || '') + '">';
  }

  function rowActions(s, opts) {
    if (opts && opts.readOnlyActions) {
      return '<button type="button" class="stx-btn" data-act="view" data-id="' + esc(s._id) + '" title="View student record" aria-label="View student record">' + icon('eye') + '<span>Record</span></button>';
    }
    return '<button type="button" class="stx-ib" data-act="edit" data-id="' + esc(s._id) + '" title="Edit details" aria-label="Edit details">' + icon('edit-3') + '</button>' +
      '<button type="button" class="stx-ib" data-act="menu" data-id="' + esc(s._id) + '" title="More" aria-label="More actions">' + icon('dots-horizontal') + '</button>';
  }

  function menuHtml(s, opts) {
    if (opts && opts.readOnlyActions) return '';
    if (!opts.menu || opts.menu !== s._id) return '';
    var item = function (act, ic, label, cls) {
      return '<button type="button" role="menuitem" class="' + (cls || '') + '" data-act="' + act + '" data-id="' + esc(s._id) + '">' + icon(ic) + '<span>' + label + '</span></button>';
    };
    return '<div class="stx-menu" role="menu">' + item('view', 'eye', 'View profile') + item('edit', 'edit-3', 'Edit details') + item('reset', 'key', 'Reset password') +
      (isRestricted(s) ? item('allow', 'lock-open', 'Allow sign-in') : item('restrict', 'lock', 'Restrict sign-in')) + item('delete', 'trash2', 'Delete student', 'danger') + '</div>';
  }

  function rowHtml(s, opts) {
    opts = opts || {};
    return '<tr class="' + (opts.selected && opts.selected[s._id] ? 'sel' : '') + '" data-row="' + esc(s._id) + '">' +
      (opts.readOnlyActions ? '' : '<td>' + checkbox(s, opts) + '</td>') +
      '<td><button type="button" class="stx-who" data-act="view" data-id="' + esc(s._id) + '">' + avatar(s.name) + '<span><b>' + val(s.name) + '</b><small>' + val(s.email) + '</small></span></button></td>' +
      '<td><span class="mono">' + val(s.regNo) + '</span><small>Roll ' + val(s.rollNo) + '</small></td>' +
      '<td><span class="stx-cls">' + val(s.className) + '</span><small>' + esc(classLine(s, opts)) + '</small></td>' +
      '<td>' + pills(s) + '</td>' +
      '<td>' + attendanceCell(s.attendancePercentage) + '</td>' +
      '<td>' + statusMark(s) + '</td>' +
      '<td class="stx-acts">' + rowActions(s, opts) + menuHtml(s, opts) + '</td></tr>';
  }

  function cardHtml(s, opts) {
    opts = opts || {};
    return '<article class="stx-card' + (opts.selected && opts.selected[s._id] ? ' sel' : '') + '">' +
      '<header>' + (opts.readOnlyActions ? '' : checkbox(s, opts)) + statusMark(s) + '<span class="stx-acts">' + rowActions(s, opts) + menuHtml(s, opts) + '</span></header>' +
      '<button type="button" class="stx-who col" data-act="view" data-id="' + esc(s._id) + '">' + avatar(s.name, 'l') + '<span><b>' + val(s.name) + '</b><small class="mono">' + val(s.regNo) + '</small></span></button>' +
      '<div class="line"><span class="stx-cls">' + val(s.className) + '</span><small>' + esc(classLine(s, opts)) + '</small></div>' +
      '<div class="line">' + pills(s) + '</div><div class="line">' + attendanceCell(s.attendancePercentage) + '</div></article>';
  }

  /* ── profile (drawer) ── */
  function ring(pct) {
    var b = band(pct);
    return '<span class="stx-ring ' + (b ? b.cls : 'none') + '" style="--p:' + (b ? Number(pct) : 0) + '"><em>' + (b ? Number(pct) + '%' : '—') + '</em></span>';
  }

  var standing = function (pct) { var b = band(pct); return !b ? 'No classes yet' : b.cls === 'ok' ? 'On track' : b.cls === 'mid' ? 'Watch' : 'Below 75%'; };
  var none = function (text) { return '<p class="stx-none">' + text + '</p>'; };
  var tile = function (label, value, note) { return '<div class="stx-tile"><small>' + label + '</small><b>' + value + '</b><span>' + note + '</span></div>'; };
  var section = function (title, body) { return '<section class="stx-box"><h4>' + title + '</h4>' + body + '</section>'; };
  var listRow = function (title, sub, right) { return '<div class="stx-item"><span><b>' + title + '</b><small>' + sub + '</small></span><span>' + right + '</span></div>'; };
  var when = function (a) { return a.from ? (a.from === a.to || !a.to ? date(a.from) : date(a.from) + ' to ' + date(a.to)) : '—'; };

  /** Every semester of the student, once the batch has semester dates; the running one first. */
  function semestersHtml(a) {
    var list = a.semesters || [];
    if (!list.length) return '';
    return section('By semester', list.map(function (s) {
      var state = s.status === 'active' ? 'Running' : s.status === 'correcting' ? 'Can be corrected until ' + date(s.correctionClosesOn) : 'Final';
      return listRow('Semester ' + Number(s.semester), state + (s.held ? ' · ' + Number(s.present) + ' of ' + Number(s.held) + ' periods' : ''), attendanceCell(s.pct));
    }).join(''));
  }

  var DRAWER = {
    overview: function (d) {
      var p = d.profile, a = d.attendance;
      var months = a.byMonth.length ? '<div class="stx-months">' + a.byMonth.map(function (m) {
        return '<div title="' + esc(m.month + ' ' + m.year + ': ' + m.present + ' of ' + m.held) + '"><b>' + Number(m.percentage) + '%</b><span><i style="height:' + Number(m.percentage) + '%"></i></span><small>' + esc(m.month) + '</small></div>';
      }).join('') + '</div>' : none('No attendance recorded yet.');
      var kv = [['Department', p.deptCode || p.deptName], ['Class', p.className], ['Class advisor', p.advisorName], ['Hall', p.hallNo], ['Batch', p.batch],
        ['Course', [p.courseType, p.branch].filter(function (x) { return x && x !== 'None'; }).join(' · ')], ['Roll no.', p.rollNo], ['Track ID', p.trackId], ['Email', p.email], ['Username', p.username]];
      return '<div class="stx-tiles"><div class="stx-tile withring">' + ring(a.percentage) + '<span><small>Attendance</small><b>' + standing(a.percentage) + '</b></span></div>' +
        tile('Residency', p.residency === 'hostel' ? 'Hosteller' : 'Day scholar', val(p.hostelName, ' ')) +
        tile('Admission', val(p.admissionType), val(p.courseType, ' ')) +
        tile('Account', p.status === 'active' ? 'Active' : 'Restricted', p.lastSignIn ? 'Last sign-in ' + date(p.lastSignIn) : 'Never signed in') + '</div>' +
        section('Attendance by month', months) +
        section('Profile', '<div class="stx-kv">' + kv.map(function (x) { return '<div><span>' + x[0] + '</span><b>' + val(x[1]) + '</b></div>'; }).join('') + '</div>');
    },
    attendance: function (d) {
      var a = d.attendance;
      if (!a.held) return none('No classes yet' + ((a.semesters || []).length ? ' in this semester.' : '.')) + semestersHtml(a);
      return '<div class="stx-summary">' + ring(a.percentage) + tile('Held', a.held, 'periods') + tile('Present', a.present, 'periods') + tile('Absent', a.absent, 'periods') + (a.correction ? tile('Correction', (a.correction > 0 ? '+' : '−') + Math.abs(Number(a.correction)) + '%', 'part of the percentage') : '') + '</div>' +
        semestersHtml(a) + section((a.semesters || []).length ? 'By subject, this semester' : 'By subject, all semesters', a.bySubject.map(function (s) {
          return listRow(val(s.name), val(s.code, ' ') + ' · ' + Number(s.present) + ' of ' + Number(s.held), attendanceCell(s.percentage));
        }).join(''));
    },
    academic: function (d) {
      var list = Array.isArray(d.activities) ? d.activities : [];
      if (!list.length) return section('Activities', none('No activities yet.'));

      var labelize = function (s) {
        return String(s || '').replace(/_/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
      };
      var safeHref = function (u) {
        var s = String(u || '').trim();
        return /^https?:\/\//i.test(s) ? s : '';
      };
      var statusCls = function (st) {
        st = String(st || '').toLowerCase();
        if (st === 'approved' || st === 'completed' || st === 'verified') return 'is-ok';
        if (st === 'rejected' || st === 'cancelled' || st === 'evidence_overdue' || st === 'invalid') return 'is-bad';
        if (st === 'pending' || st === 'awaiting_outcome' || st === 'returned' || st === 'needs_correction') return 'is-mid';
        return '';
      };
      var coverageText = function (a) {
        var c = String(a.coverage || '').toLowerCase();
        var ps = Array.isArray(a.periods) && a.periods.length ? a.periods.join(', ') : '';
        if (c === 'full_day') return 'Full day';
        if (c === 'fn') return 'Forenoon (FN)';
        if (c === 'an') return 'Afternoon (AN)';
        if (c === 'periods') return ps ? 'Periods ' + ps : 'Selected periods';
        if (c === 'none') return 'Event log only (no OD)';
        return c ? labelize(c) : '';
      };
      var stageText = function (st) {
        var map = {
          mentor: 'Mentor review',
          advisor: 'Class advisor review',
          hod: 'HoD review',
          principal: 'Principal review',
          completed: 'Completed',
          rejected: 'Rejected'
        };
        var k = String(st || '').toLowerCase();
        return map[k] || (st ? labelize(st) : '');
      };
      var kvPair = function (label, content, isHtml) {
        if (!content && content !== 0) return '';
        return '<div class="stx-act-kv"><span>' + esc(label) + '</span><b>' + (isHtml ? content : esc(String(content))) + '</b></div>';
      };

      var approvedCount = list.filter(function (a) {
        var st = String(a.status || '').toLowerCase();
        return st === 'approved' || st === 'completed';
      }).length;
      var pendingCount = list.filter(function (a) {
        var st = String(a.status || '').toLowerCase();
        return st === 'pending' || st === 'awaiting_outcome' || st === 'returned';
      }).length;
      var verifiedCount = list.filter(function (a) {
        return a.verification && String(a.verification.status || '').toLowerCase() === 'verified';
      }).length;

      var summary = '<div class="stx-tiles stx-act-summary">' +
        tile('Total', list.length, list.length === 1 ? 'record' : 'records') +
        tile('Approved', approvedCount, 'approved or done') +
        tile('Pending', pendingCount, 'in progress') +
        tile('Verified', verifiedCount, 'proof checked') + '</div>';

      var cards = list.map(function (a) {
        var o = a.outcome || {};
        var v = a.verification || {};
        var evList = Array.isArray(a.evidence) ? a.evidence : [];
        var chain = Array.isArray(a.approvalChain) ? a.approvalChain : [];
        var partials = Array.isArray(a.partialRejections) ? a.partialRejections : [];

        var orgParts = [a.organizer, a.hostCollege && a.hostCollege !== a.organizer ? a.hostCollege : ''].filter(Boolean);
        var locParts = [a.venue, a.city].filter(Boolean);
        var subLine = orgParts.join(' · ');

        var tags = [a.type, a.subType, a.level, a.mode].filter(Boolean).map(function (t) {
          return '<span class="stx-pill">' + esc(t) + '</span>';
        });
        if (a.isGroupOD) tags.push('<span class="stx-pill blue">Group OD</span>');

        var daysTxt = a.days ? (Number(a.days) + ' ' + (Number(a.days) === 1 ? 'day' : 'days')) : '';
        var dateLine = when(a) + (daysTxt ? ' · ' + daysTxt : '');
        var cov = coverageText(a);
        var extraDates = Array.isArray(a.dates) && a.dates.length > 2 ? ' (' + a.dates.length + ' listed dates)' : '';

        var siteUrl = safeHref(a.websiteUrl);
        var outUrl = safeHref(o.webViewLink);
        var outHasInfo = Boolean(o.primaryOutcome || o.submittedAt || o.dueAt || o.fileName || outUrl);
        var verHasInfo = Boolean(
          (v.status && (v.status !== 'pending' || v.verifiedByName || v.comment || v.verifiedAt)) ||
          v.verifiedByName || v.comment || v.verifiedAt
        );

        var detailItems = [
          kvPair('Dates', dateLine + extraDates),
          kvPair('Coverage', cov),
          kvPair('Location', locParts.join(', ')),
          kvPair('Host college', a.hostCollege),
          kvPair('Current stage', stageText(a.currentStage)),
          kvPair('Mentor', a.mentorName),
          kvPair('Class advisor', a.advisorName),
          kvPair('Substitute rep', a.substituteRepName),
          kvPair('Submitted on', a.createdAt ? date(a.createdAt) : ''),
          siteUrl ? kvPair('Website', '<a class="stx-act-link" href="' + esc(siteUrl) + '" target="_blank" rel="noopener noreferrer">Open event link</a>', true) : ''
        ].filter(Boolean).join('');

        var badges = '';
        if (a.status) badges += '<span class="stx-act-badge ' + statusCls(a.status) + '">' + esc(labelize(a.status)) + '</span>';
        if (o.primaryOutcome) badges += '<span class="stx-act-badge is-vio">' + esc(o.primaryOutcome) + '</span>';
        if (v.status) badges += '<span class="stx-act-badge ' + statusCls(v.status) + '">' + esc('Proof: ' + labelize(v.status)) + '</span>';

        var descHtml = a.description
          ? '<p class="stx-act-desc">' + esc(a.description) + '</p>'
          : '';

        var outcomeHtml = (outHasInfo || evList.length) ? (
          '<div class="stx-act-sub"><div class="stx-act-subhead">Outcome &amp; evidence</div><div class="stx-act-subbody">' +
          (o.primaryOutcome ? '<div class="stx-act-line"><span>Result</span><b>' + esc(o.primaryOutcome) + '</b></div>' : '') +
          (o.submittedAt ? '<div class="stx-act-line"><span>Outcome submitted</span><b>' + date(o.submittedAt) + '</b></div>' : '') +
          (!o.submittedAt && o.dueAt ? '<div class="stx-act-line"><span>Evidence due</span><b>' + date(o.dueAt) + '</b></div>' : '') +
          ((o.fileName || outUrl) ? '<div class="stx-act-line"><span>Outcome proof</span><b>' + (outUrl ? '<a class="stx-act-link" href="' + esc(outUrl) + '" target="_blank" rel="noopener noreferrer">' + esc(o.fileName || 'View certificate') + '</a>' : esc(o.fileName)) + '</b></div>' : '') +
          evList.map(function (ev) {
            var eUrl = safeHref(ev.webViewLink);
            var eLbl = ev.type ? labelize(ev.type) : 'Attachment';
            return '<div class="stx-act-line"><span>' + esc(eLbl) + '</span><b>' + (eUrl ? '<a class="stx-act-link" href="' + esc(eUrl) + '" target="_blank" rel="noopener noreferrer">' + esc(ev.fileName || 'Open file') + '</a>' : esc(ev.fileName || 'Attached')) + '</b></div>';
          }).join('') +
          '</div></div>'
        ) : '';

        var verifyHtml = verHasInfo ? (
          '<div class="stx-act-sub"><div class="stx-act-subhead">Verification</div><div class="stx-act-subbody">' +
          (v.status ? '<div class="stx-act-line"><span>Status</span><b>' + esc(labelize(v.status)) + '</b></div>' : '') +
          (v.verifiedByName ? '<div class="stx-act-line"><span>Checked by</span><b>' + esc(v.verifiedByName + (v.verifiedByRole ? ' (' + labelize(v.verifiedByRole) + ')' : '')) + '</b></div>' : '') +
          (v.verifiedAt ? '<div class="stx-act-line"><span>Checked on</span><b>' + date(v.verifiedAt) + '</b></div>' : '') +
          (v.comment ? '<div class="stx-act-line"><span>Note</span><b>' + esc(v.comment) + '</b></div>' : '') +
          '</div></div>'
        ) : '';

        var chainHtml = chain.length ? (
          '<div class="stx-act-sub"><div class="stx-act-subhead">Approval trail</div><ul class="stx-act-chain">' +
          chain.map(function (st) {
            var who = [st.approverName, st.approverRole ? labelize(st.approverRole) : ''].filter(Boolean).join(' · ');
            var meta = [stageText(st.stage), who, st.decidedAt ? date(st.decidedAt) : ''].filter(Boolean).join(' · ');
            return '<li><div class="stx-act-chain-top"><span>' + esc(meta) + '</span>' +
              '<span class="stx-act-badge sm ' + statusCls(st.status) + '">' + esc(labelize(st.status)) + '</span></div>' +
              (st.remarks ? '<small class="stx-act-remarks">' + esc(st.remarks) + '</small>' : '') + '</li>';
          }).join('') + '</ul></div>'
        ) : '';

        var partialHtml = partials.length ? (
          '<div class="stx-act-sub is-warn"><div class="stx-act-subhead">Partial rejections</div><ul class="stx-act-chain">' +
          partials.map(function (pr) {
            var dTxt = Array.isArray(pr.dates) && pr.dates.length ? pr.dates.map(date).join(', ') : '';
            var pTxt = Array.isArray(pr.periods) && pr.periods.length ? 'Periods ' + pr.periods.join(', ') : '';
            var head = [dTxt, pTxt, pr.rejectedBy ? 'by ' + pr.rejectedBy : '', pr.rejectedAt ? date(pr.rejectedAt) : ''].filter(Boolean).join(' · ');
            return '<li><div class="stx-act-chain-top"><span>' + esc(head) + '</span></div>' +
              (pr.reason ? '<small class="stx-act-remarks">' + esc(pr.reason) + '</small>' : '') + '</li>';
          }).join('') + '</ul></div>'
        ) : '';

        return '<article class="stx-act-card">' +
          '<div class="stx-act-head"><div class="stx-act-title">' +
            '<div class="stx-act-name"><b>' + val(a.name) + '</b>' + (a.requestId ? '<span class="stx-act-id mono">' + esc(a.requestId) + '</span>' : '') + '</div>' +
            (subLine ? '<small>' + esc(subLine) + '</small>' : '') +
            (tags.length ? '<div class="stx-act-tags">' + tags.join('') + '</div>' : '') +
          '</div><div class="stx-act-badges">' + badges + '</div></div>' +
          descHtml +
          (detailItems ? '<div class="stx-act-grid">' + detailItems + '</div>' : '') +
          outcomeHtml + verifyHtml + chainHtml + partialHtml +
        '</article>';
      }).join('');

      return summary + section('Activities (' + list.length + ')', '<div class="stx-act-list">' + cards + '</div>');
    },
    leaves: function (d) {
      var all = d.leaves.map(function (l) {
        return listRow(val(l.type), when(l) + (l.reason ? ' · ' + esc(l.reason) : ''), '<span class="stx-pill">' + val(l.status) + '</span>');
      }).concat(d.activities.map(function (a) {
        return listRow('On duty · ' + val(a.name), when(a), '<span class="stx-pill blue">' + val(a.status) + '</span>');
      }));
      return section('Leaves and on duty', all.length ? all.join('') : none('No leaves yet.'));
    },
    // The day of the roster: js/shared/studentDayView.shared.js fills it (afterPaint)
    days: function () { return '<div class="stx-days"></div>'; },
    trust: function (d) {
      var t = d.trust;
      return '<div class="stx-trust"><div class="stx-tiles two">' + tile('Trust score', Number(t.score), t.locked ? 'Self-attendance locked' : 'out of 100') +
        tile('Devices', t.devices.length, 'registered') + '</div>' +
        section('Bound devices', t.devices.length ? t.devices.map(function (x) {
          return listRow(val(x.name), 'Bound ' + date(x.boundAt) + ' · last seen ' + date(x.lastSeenAt), '<span class="stx-pill">' + val(x.status) + '</span>');
        }).join('') : none('No device is bound.')) +
        section('Score history', t.history.length ? t.history.map(function (h) {
          return listRow(val(String(h.type || '').replace(/_/g, ' ').toLowerCase()), date(h.at), '<b class="' + (h.delta < 0 ? 'neg' : 'pos') + '">' + (h.delta > 0 ? '+' : '') + Number(h.delta) + '</b> <small>now ' + Number(h.after) + '</small>');
        }).join('') : none('No changes yet.')) + '</div>';
    },
    actions: function (d) {
      var restricted = d.profile.status !== 'active';
      var action = function (act, title, note, cls) {
        return '<div class="stx-item"><span><b>' + title + '</b><small>' + note + '</small></span><button type="button" class="stx-btn ' + (cls || '') + '" data-act="' + act + '">' + title + '</button></div>';
      };
      return section('Account', action('edit', 'Edit details', 'Name, class, contact and residency.') +
        action('reset', 'Reset password', 'A one-time password, shown once. Their sessions end.') +
        (restricted ? action('allow', 'Allow sign-in', 'They can sign in again.') : action('restrict', 'Restrict sign-in', 'Signs them out and keeps them out.')) +
        action('delete', 'Delete student', 'Kept in the recycle bin for 10 days.', 'danger'));
    }
  };
  var TABS = [['overview', 'Overview'], ['attendance', 'Attendance'], ['days', 'Day by day'], ['academic', 'Activities'], ['leaves', 'Leaves'], ['trust', 'Trust & devices'], ['actions', 'Actions']];

  function isTrustPortalHidden() {
    if (window.Guard && typeof window.Guard.isPageHidden === 'function' && window.Guard.isPageHidden('pageTrust')) return true;
    var pages = window._pubSettings && window._pubSettings.pages;
    return Boolean(pages && (pages.pageTrust === 'hidden' || pages.pageTrust === false));
  }

  function drawerHtml(data, tab, opts) {
    var p = data.profile;
    var ro = Boolean(opts && opts.readOnlyActions);
    var trustHidden = !(opts && opts.trust) && isTrustPortalHidden();
    var visibleTabs = TABS.filter(function (t) {
      if (trustHidden && t[0] === 'trust') return false;
      if (ro && t[0] === 'actions') return false;
      return true;
    });
    var current = (DRAWER[tab] && !(trustHidden && tab === 'trust') && !(ro && tab === 'actions')) ? tab : 'overview';
    return '<header class="mp-hd stx-dhead">' + avatar(p.name, 'l') + '<div><h3 class="mp-ttl">' + val(p.name) + '</h3><p class="mp-sub"><span class="mono">' + val(p.regNo) + '</span> <span class="stx-cls">' + val(p.className) + '</span> ' +
      esc([p.deptCode || p.deptName, p.batch].filter(Boolean).join(', ')) + ' ' + statusMark(p) + '</p></div>' +
      ((opts && opts.buttons) || (ro ? '' : '<button type="button" class="stx-btn" data-act="edit">' + icon('edit-3') + 'Edit</button>')) +
      '<button type="button" class="mp-x" data-act="close-drawer" aria-label="Close"></button></header>' +
      '<nav class="pop-tabs" aria-label="Parts of the record">' + visibleTabs.map(function (t) { return '<button type="button" data-dtab="' + t[0] + '" aria-pressed="' + (t[0] === current) + '">' + t[1] + '</button>'; }).join('') + '</nav>' +
      '<div class="mp-bd">' + DRAWER[current](data) + '</div>';
  }

  // Two tabs load their own content after the record is drawn: the day of the roster and, in Admin, the trust view
  function afterPaint(el, data) {
    var days = el.querySelector('.stx-days'), trust = el.querySelector('.stx-trust'), p = data.profile, bar = el.querySelector('.pop-tabs');
    var on = bar && bar.querySelector('[aria-pressed="true"]');
    if (on) bar.scrollLeft = on.offsetLeft - bar.offsetLeft - (bar.clientWidth - on.offsetWidth) / 2;
    if (days && root.MusterStudentDay) root.MusterStudentDay.mount(days, { classId: p.classId, trackId: p.trackId });
    if (trust && root.MusterTrustView && p.id) root.MusterTrustView.mount(trust, p.id);
  }

  if (inNode) {
    module.exports = { rowHtml: rowHtml, cardHtml: cardHtml, drawerHtml: drawerHtml };
    return;
  }

  /* ════════ browser ════════ */
  var PAGE = 25;
  var EMPTY = { q: '', batch: '', courseType: '', deptId: '', classId: '', gender: '', admissionType: '', status: '', att: '', residency: '' };
  var state = { filters: Object.assign({}, EMPTY), view: 'table', sortBy: 'registerNo', sortDir: 'asc', page: 1, rows: [], total: 0, hasMore: false, summary: null, summaryLoading: false, selected: {}, menu: '', dd: '', more: false, loading: false, error: '' };
  var host = null;
  var box = null;
  var seq = 0;
  var summarySeq = 0;
  var searchTimer = null;
  var drawer = { id: '', tab: 'overview', data: null, own: {} };

  var toast = function (text, kind) { if (root.showToast) root.dbToast(text, kind); };
  var errToast = function (text, err) { if (root.dbToast) root.dbToast(text, 'error', err); };

  function call(method, path, body) {
    return root.api('/api/students' + path, method === 'GET' ? {} : { method: method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (data) {
          if (!r.ok || data.error) throw new Error(data.error || ('Server error ' + r.status));
          return data;
        });
      });
  }

  function session(key) {
    try { return JSON.parse(sessionStorage.getItem(key) || '{}') || {}; } catch (e) { return {}; }
  }
  var isSudo = function () { var a = session('eams_access'); return Boolean(a.flags && a.flags.isSudo) || Boolean(session('eams_user').isSudoAdmin); };
  var lockedDept = function () {
    return root.isCurrentUserSuperAdmin && root.isCurrentUserSuperAdmin() ? String(root.getCurrentUserDeptInfo().id || '') : '';
  };
  var cfg = function () { return root.ADMIN_STUDENTS_CONFIG || {}; };
  var hostId = function () { return cfg().hostId || 'pg-students'; };
  var drawerModalId = function () { return cfg().drawerModalId || 'm-stu-detail'; };
  var hideDept = function () { return Boolean(cfg().hideDept); };
  var showHeader = function () { return cfg().showHeader !== false; };
  var readOnlyActions = function () { return Boolean(cfg().readOnlyActions); };

  var cached = function (key) {
    var store = root.DB || (typeof DB !== 'undefined' ? DB : null);
    var v = store && typeof store.get === 'function' ? store.get(key) : null;
    if (Array.isArray(v) && v.length) return v;
    if (root._ctrlCatalog && Array.isArray(root._ctrlCatalog[key])) return root._ctrlCatalog[key];
    return Array.isArray(v) ? v : [];
  };

  function query(extra) {
    var out = [];
    Object.keys(state.filters).forEach(function (k) {
      var v = state.filters[k];
      if (v && !(k === 'q' && v.length < 2)) out.push(k + '=' + encodeURIComponent(v));
    });
    Object.keys(extra).forEach(function (k) { out.push(k + '=' + encodeURIComponent(extra[k])); });
    return '?' + out.join('&');
  }

  function loadSummary() {
    var mine = ++summarySeq;
    var f = state.filters;
    var parts = ['deptId', 'classId', 'batch', 'courseType'].filter(function (k) { return f[k]; }).map(function (k) { return k + '=' + encodeURIComponent(f[k]); });
    state.summaryLoading = true;
    render();
    return call('GET', '/summary' + (parts.length ? '?' + parts.join('&') : '')).then(function (r) {
      if (mine !== summarySeq) return;
      state.summary = r.data;
      state.summaryLoading = false;
      render();
    }).catch(function () {
      if (mine !== summarySeq) return;
      state.summary = null;
      state.summaryLoading = false;
      render();
    });
  }

  function load(more) {
    var mine = ++seq;
    state.loading = true;
    state.page = more ? state.page + 1 : 1;
    if (!more) { state.rows = []; state.selected = {}; }
    render();
    return call('GET', query({ page: state.page, limit: PAGE, sortBy: state.sortBy, sortDir: state.sortDir })).then(function (r) {
      if (mine !== seq) return;
      state.rows = more ? state.rows.concat(r.students) : r.students;
      state.total = r.total;
      state.hasMore = r.hasMore;
      state.loading = false;
      state.error = '';
      // The edit form reads the rows it was opened from.
      root._studentData = state.rows;
      render();
    }).catch(function (err) {
      if (mine !== seq) return;
      if (more) state.page -= 1;
      state.loading = false;
      state.error = err.message;
      render();
    });
  }

  var refresh = function () { loadSummary(); return load(false); };

  /* ── list screen ── */
  function kpisHtml() {
    var s = state.summary || {};
    var busy = Boolean(state.summaryLoading && !state.summary);
    var num = function (v) { return state.summary ? Number(v).toLocaleString('en-IN') : '—'; };
    var f = state.filters;
    var kpi = function (key, cls, ic, value, label, note, on, extra) {
      var valHtml = busy ? '<span class="stx-sb stx-sb-kpi-val" aria-hidden="true"></span>' : '<b>' + value + '</b>';
      var noteHtml = busy ? '<span class="stx-sb stx-sb-kpi-note" aria-hidden="true"></span>' : '<small>' + note + '</small>';
      return '<button type="button" class="stx-kpi ' + cls + '" data-kpi="' + key + '" aria-pressed="' + Boolean(on) + '"' + (busy ? ' aria-busy="true"' : '') + '><span class="kic">' + icon(ic, 18) + '</span>' + valHtml + '<span>' + label + '</span>' + noteHtml + (extra || '') + '</button>';
    };
    var spark;
    if (busy) {
      spark = '<span class="spark is-skel" aria-hidden="true">' + [38, 62, 48, 84, 56, 72].map(function (h) { return '<i style="height:' + h + '%"></i>'; }).join('') + '</span>';
    } else {
      var max = Math.max.apply(null, (s.spark || [0]).concat(1));
      spark = '<span class="spark" aria-hidden="true">' + (s.spark || []).map(function (v) { return '<i style="height:' + Math.round(v / max * 100) + '%"></i>'; }).join('') + '</span>';
    }
    return '<div class="stx-kpis">' +
      kpi('all', 'g', 'user', num(s.total), 'Students', s.newThisWeek ? '+' + Number(s.newThisWeek) + ' this week' : 'None added this week', false, spark) +
      kpi('hostel', 'b', 'school', num(s.hostellers), 'Hostellers', s.total ? Math.round(s.hostellers / s.total * 100) + '% of students' : ' ', f.residency === 'hostel') +
      kpi('lateral', 'v', 'line-chart', num(s.lateral), 'Lateral entry', 'Joined in a later year', f.admissionType === 'lateral') +
      kpi('lt75', 'a', 'alert-circle', num(s.below75), 'Below 75%', 'Attendance so far', f.att === 'lt75') +
      kpi('restricted', 'r', 'unlock', num(s.restricted), 'Restricted', 'Can’t sign in', f.status === 'restricted') + '</div>';
  }

  function select(name, label, options) {
    var current = state.filters[name];
    var locked = name === 'deptId' && lockedDept();
    var allItems = (locked ? [] : [['', 'All']]).concat(options);
    var activeOpt = allItems.filter(function (o) { return String(o[0]) === String(current); })[0];
    var display = activeOpt ? activeOpt[1] : (locked ? '—' : 'All');
    var open = !locked && state.dd === name;
    var active = !locked && Boolean(current);
    var menu = open ? '<div class="stx-dd-menu" role="listbox" aria-label="' + esc(label) + '">' +
      allItems.map(function (o) {
        var on = String(current) === String(o[0]);
        return '<button type="button" class="stx-dd-opt' + (on ? ' on' : '') + '" role="option" aria-selected="' + on + '" data-dd-pick="' + name + '" data-val="' + esc(o[0]) + '">' +
          '<span>' + esc(o[1]) + '</span>' + (on ? icon('check', 13) : '') + '</button>';
      }).join('') + '</div>' : '';
    return '<span class="stx-dd' + (open ? ' open' : '') + (active ? ' active' : '') + '">' +
      '<button type="button" class="stx-dd-btn" data-dd="' + name + '" aria-haspopup="listbox" aria-expanded="' + open + '"' + (locked ? ' disabled' : '') + '>' +
      '<span class="stx-dd-lbl">' + esc(label) + '</span><span class="stx-dd-val">' + esc(display) + '</span>' +
      (locked ? '' : '<i class="stx-caret" aria-hidden="true"></i>') + '</button>' + menu + '</span>';
  }

  function normBatch(b) {
    var m = String(b || '').trim().match(/^(\d{4})-(\d{2}|\d{4})$/);
    if (!m) return String(b || '').trim();
    return m[2].length === 2 ? m[1] + '-' + m[1].slice(0, 2) + m[2] : m[1] + '-' + m[2];
  }

  function options() {
    var f = state.filters;
    var depts = cached('depts').filter(function (d) {
      var cat = String((d && d.category) || 'programme').toLowerCase();
      return cat !== 'supporting' && cat !== 'service';
    });
    var batchKey = f.batch ? normBatch(f.batch) : '';
    var classes = cached('classes').filter(function (c) {
      var dept = String((c.deptId && c.deptId._id) || c.deptId || '');
      return (!f.deptId || dept === f.deptId) && (!batchKey || normBatch(c.batch) === batchKey);
    });
    var batches = root.getActiveBatches
      ? root.getActiveBatches()
      : (root._ctrlCatalog && Array.isArray(root._ctrlCatalog.batches) ? root._ctrlCatalog.batches : []);
    return {
      batch: batches.map(function (b) { return [b, b]; }),
      courseType: [['UG', 'UG'], ['PG', 'PG']],
      deptId: depts.map(function (d) { return [String(d._id), d.code ? d.code + ' · ' + d.name : d.name]; }),
      classId: classes.map(function (c) { return [String(c._id), c.name]; }),
      gender: [['Male', 'Male'], ['Female', 'Female'], ['Other', 'Other']],
      admissionType: [['regular', 'Regular'], ['lateral', 'Lateral entry']],
      residency: [['dayscholar', 'Day scholar'], ['hostel', 'Hosteller']],
      status: [['active', 'Active'], ['restricted', 'Restricted']],
      att: [['lt75', 'Below 75%'], ['75to84', '75 to 84%'], ['gte85', '85% and over']]
    };
  }

  var LABELS = { q: 'Search', batch: 'Batch', courseType: 'Course', deptId: 'Department', classId: 'Class', gender: 'Gender', admissionType: 'Admission', residency: 'Stays as', status: 'Status', att: 'Attendance' };

  function toolbarHtml() {
    var o = options();
    var chips = Object.keys(state.filters).filter(function (k) { return state.filters[k] && k !== 'q' && !(k === 'deptId' && (hideDept() || lockedDept())); }).map(function (k) {
      var hit = (o[k] || []).filter(function (x) { return String(x[0]) === String(state.filters[k]); })[0];
      return '<button type="button" class="stx-chip" data-unfilter="' + k + '">' + LABELS[k] + ': ' + esc(hit ? hit[1] : state.filters[k]) + ' ' + icon('x', 11) + '</button>';
    }).join('');
    var more = state.more ? '<div class="stx-more">' + select('gender', 'Gender', o.gender) + select('admissionType', 'Admission', o.admissionType) +
      select('residency', 'Stays as', o.residency) + select('status', 'Status', o.status) + select('att', 'Attendance', o.att) + '</div>' : '';
    var view = function (key, label, ic) { return '<button type="button" data-viewmode="' + key + '" aria-pressed="' + (state.view === key) + '">' + icon(ic) + label + '</button>'; };
    return '<div class="stx-tool"><label class="stx-search">' + icon('search', 15) + '<input type="search" id="stx-q" maxlength="64" placeholder="Search name, reg no. or email" value="' + esc(state.filters.q) + '">' +
      (state.filters.q ? '<button type="button" class="stx-search-clear" data-act="clear-q" aria-label="Clear search">' + icon('x', 13) + '</button>' : '') + '</label>' +
      select('batch', 'Batch', o.batch) + select('courseType', 'Course', o.courseType) + (hideDept() ? '' : select('deptId', 'Department', o.deptId)) + select('classId', 'Class', o.classId) +
      '<button type="button" class="stx-btn" data-act="more" aria-expanded="' + state.more + '">' + icon('sliders') + 'More</button>' +
      '<span class="stx-views">' + view('table', 'Table', 'table') + view('cards', 'Cards', 'layout-grid') + '</span></div>' + more +
      (chips ? '<div class="stx-chips">' + chips + '<button type="button" class="stx-link" data-act="clear">Clear all</button></div>' : '');
  }

  function skelRowsHtml(count, ro) {
    var widths = [74, 62, 82, 68, 78, 60, 72, 66];
    var subWidths = [56, 48, 64, 52, 60, 44, 54, 50];
    var out = '';
    for (var i = 0; i < count; i += 1) {
      var nw = widths[i % widths.length];
      var sw = subWidths[i % subWidths.length];
      out += '<tr aria-hidden="true">' +
        (ro ? '' : '<td><span class="stx-sb stx-sb-chk"></span></td>') +
        '<td><div class="stx-sb-who"><span class="stx-sb stx-sb-av"></span><span class="stx-sb-stack"><span class="stx-sb stx-sb-line" style="width:' + nw + '%"></span><span class="stx-sb stx-sb-sub" style="width:' + sw + '%"></span></span></div></td>' +
        '<td><span class="stx-sb-stack"><span class="stx-sb stx-sb-code"></span><span class="stx-sb stx-sb-sub" style="width:52px"></span></span></td>' +
        '<td><span class="stx-sb-stack"><span class="stx-sb stx-sb-cls"></span><span class="stx-sb stx-sb-sub" style="width:88px"></span></span></td>' +
        '<td><span class="stx-sb-pills"><span class="stx-sb stx-sb-pill"></span><span class="stx-sb stx-sb-pill sm"></span></span></td>' +
        '<td><span class="stx-sb-att"><span class="stx-sb stx-sb-bar"></span><span class="stx-sb stx-sb-pct"></span></span></td>' +
        '<td><span class="stx-sb-status"><span class="stx-sb stx-sb-dot"></span><span class="stx-sb stx-sb-stxt"></span></span></td>' +
        '<td class="stx-acts">' + (ro ? '<span class="stx-sb stx-sb-btn"></span>' : '<span class="stx-sb-acts"><span class="stx-sb stx-sb-ic"></span><span class="stx-sb stx-sb-ic"></span></span>') + '</td></tr>';
    }
    return out;
  }

  function skelCardsHtml(count, ro) {
    var out = '';
    for (var i = 0; i < count; i += 1) {
      out += '<article class="stx-card is-skel" aria-hidden="true">' +
        '<header>' + (ro ? '' : '<span class="stx-sb stx-sb-chk"></span>') + '<span class="stx-sb-status"><span class="stx-sb stx-sb-dot"></span><span class="stx-sb stx-sb-stxt"></span></span><span class="stx-acts"><span class="stx-sb stx-sb-ic"></span></span></header>' +
        '<div class="stx-sb-who col"><span class="stx-sb stx-sb-av l"></span><span class="stx-sb-stack"><span class="stx-sb stx-sb-line" style="width:66%"></span><span class="stx-sb stx-sb-code"></span></span></div>' +
        '<div class="line"><span class="stx-sb stx-sb-cls"></span><span class="stx-sb stx-sb-sub" style="width:82px"></span></div>' +
        '<div class="line"><span class="stx-sb-pills"><span class="stx-sb stx-sb-pill"></span><span class="stx-sb stx-sb-pill sm"></span></span></div>' +
        '<div class="line"><span class="stx-sb-att"><span class="stx-sb stx-sb-bar"></span><span class="stx-sb stx-sb-pct"></span></span></div></article>';
    }
    return out;
  }

  function tableHeadHtml(ro, all) {
    var sortable = function (key, label) {
      var on = state.sortBy === key;
      return '<th aria-sort="' + (on ? (state.sortDir === 'asc' ? 'ascending' : 'descending') : 'none') + '"><button type="button" data-sort="' + key + '">' + label + (on ? (state.sortDir === 'asc' ? ' ↑' : ' ↓') : '') + '</button></th>';
    };
    return '<thead><tr>' + (ro ? '' : '<th><input type="checkbox" id="stx-all"' + (all ? ' checked' : '') + ' aria-label="Select all shown"></th>') +
      sortable('fullName', 'Student') + sortable('registerNo', 'Register no.') + '<th>Class</th><th>Profile</th><th>Attendance</th><th>Status</th><th></th></tr></thead>';
  }

  function listHtml() {
    var ro = readOnlyActions();
    if (state.error && !state.rows.length) return '<div class="stx-empty"><b>Students did not load</b><span>' + esc(state.error) + '</span><button type="button" class="stx-btn" data-act="retry">Try again</button></div>';
    if (state.loading && !state.rows.length) {
      if (state.view === 'cards') return '<div class="stx-grid" role="status" aria-busy="true" aria-label="Loading students">' + skelCardsHtml(8, ro) + '</div>';
      return '<table class="stx-table stx-skel-table" role="status" aria-busy="true" aria-label="Loading students">' + tableHeadHtml(ro, false) + '<tbody>' + skelRowsHtml(8, ro) + '</tbody></table>';
    }
    if (!state.rows.length) return '<div class="stx-empty">' + icon('search', 30) + '<b>No students found</b><span>Try a different search or remove a filter.</span><button type="button" class="stx-btn" data-act="clear">Clear all filters</button></div>';
    var codes = {};
    cached('depts').forEach(function (d) { if (d.code) codes[String(d._id)] = d.code; });
    var opts = { selected: state.selected, menu: state.menu, codes: codes, readOnlyActions: ro };
    var body;
    if (state.view === 'cards') {
      body = '<div class="stx-grid">' + state.rows.map(function (s) { return cardHtml(s, opts); }).join('') + (state.loading ? skelCardsHtml(4, ro) : '') + '</div>';
    } else {
      var all = state.rows.every(function (s) { return state.selected[s._id]; });
      body = '<table class="stx-table' + (state.loading ? ' stx-skel-table' : '') + '">' + tableHeadHtml(ro, all) + '<tbody>' +
        state.rows.map(function (s) { return rowHtml(s, opts); }).join('') + (state.loading ? skelRowsHtml(3, ro) : '') + '</tbody></table>';
    }
    return body + '<div class="stx-foot"><span>' + state.rows.length + ' of ' + state.total + ' students</span>' +
      (state.hasMore ? '<button type="button" class="stx-btn stx-load-more" data-act="load-more"' + (state.loading ? ' disabled' : '') + '>' + (state.loading ? 'Loading…' : ('Load ' + PAGE + ' more')) + '</button>' : '') + '</div>';
  }

  function bulkHtml() {
    if (readOnlyActions()) return '';
    var n = Object.keys(state.selected).length;
    if (!n) return '';
    return '<div class="stx-bulk" role="toolbar"><b>' + n + ' selected</b><button type="button" data-act="bulk-restrict">Restrict sign-in</button><button type="button" data-act="bulk-allow">Allow sign-in</button>' +
      (isSudo() ? '<button type="button" class="danger" data-act="bulk-delete">Delete</button>' : '') + '<button type="button" data-act="bulk-clear">Clear</button></div>';
  }

  function render() {
    if (!box) return;
    var focused = document.activeElement && box.contains(document.activeElement) ? document.activeElement.id : '';
    var caret = focused === 'stx-q' ? document.activeElement.selectionStart : null;
    var s = state.summary;
    var headHtml = showHeader()
      ? '<div class="stx-head"><div><h1>Students</h1><p>' + (s ? 'Everyone enrolled across ' + s.departments + ' department' + (s.departments === 1 ? '' : 's') + ' and ' + s.classes + ' class' + (s.classes === 1 ? '' : 'es') + '.' : 'Everyone enrolled.') + '</p></div>' +
        '<div class="push"><a class="stx-btn" href="/bulk">' + icon('upload-cloud') + 'Import</a><a class="stx-btn" href="/export">Export</a>' +
        '<button type="button" class="stx-btn pri" data-act="add">' + icon('user-plus') + 'Add student</button></div></div>'
      : '';
    box.innerHTML = headHtml +
      kpisHtml() + '<div class="stx-panel">' + toolbarHtml() + listHtml() + '</div>' + bulkHtml();
    if (focused) {
      var el = document.getElementById(focused);
      if (el) { el.focus(); if (caret !== null) el.setSelectionRange(caret, caret); }
    }
  }

  /* ── dialogs ── */
  var dialog = null;

  function closeDialog() {
    if (dialog) dialog.el.remove();
    dialog = null;
  }

  /** opts: { title, body, confirm, danger, ready(el), run(el) -> promise } */
  function openDialog(opts) {
    closeDialog();
    var el = document.createElement('div');
    el.className = 'stx stx-scrim';
    el.innerHTML = '<div class="stx-dlg" role="dialog" aria-modal="true"><header><h3>' + opts.title + '</h3><button type="button" class="stx-ib" data-close aria-label="Close">' + icon('x', 16) + '</button></header>' +
      '<div class="body">' + opts.body + '</div><footer>' + (opts.extra || '') + '<span class="push">' + (opts.confirm ? '<button type="button" class="stx-btn" data-close>Cancel</button><button type="button" class="stx-btn ' + (opts.danger ? 'danger solid' : 'pri') + '" data-ok>' + opts.confirm + '</button>' : '<button type="button" class="stx-btn pri" data-close>Done</button>') + '</span></footer></div>';
    document.body.appendChild(el);
    dialog = { el: el };
    var ok = el.querySelector('[data-ok]');
    var check = function () { if (ok && opts.ready) ok.disabled = !opts.ready(el); };
    el.addEventListener('input', check);
    el.addEventListener('click', function (e) {
      var target = e.target.closest('button');
      if (!target) return;
      if (target.hasAttribute('data-close')) return closeDialog();
      if (target.hasAttribute('data-ok')) {
        var runTask = function () { return opts.run(el); };
        var p = typeof root.withBtn === 'function'
          ? root.withBtn(target, { busy: 'Working…', done: 'Done' }, runTask)
          : (target.disabled = true, runTask());
        return p.catch(function (_dbErr) { errToast('Could not complete that action', _dbErr); target.disabled = false; });
      }
      if (opts.click) opts.click(target, el);
    });
    check();
    var first = el.querySelector('input:not([type="checkbox"]), textarea');
    if (first) first.focus();
    return el;
  }

  function after() {
    closeDialog();
    state.selected = {};
    refresh();
    if (drawer.id) loadDrawer();
  }

  function passwordHtml(name, username, password, emailed) {
    return '<p>' + esc(name) + ' signs in with this. It is shown only now, and they choose their own password at first sign-in.</p>' +
      (username ? '<div class="stx-secret"><small>Username</small><code>' + esc(username) + '</code></div>' : '') +
      '<div class="stx-secret"><small>One-time password</small><code>' + esc(password) + '</code><button type="button" class="stx-btn" data-copy>Copy</button></div>' +
      (emailed ? '<p class="stx-ok">Emailed to the student.</p>' : '');
  }

  /** The screen that shows a one-time password: after Add student and after a reset. */
  function showPassword(opts) {
    openDialog({
      title: opts.title,
      body: passwordHtml(opts.name, opts.username, opts.password, opts.emailed),
      extra: (opts.emailed || !opts.email ? '' : '<button type="button" class="stx-btn" data-email>Email it</button>') +
        (opts.added ? '<button type="button" class="stx-btn" data-profile>View profile</button><button type="button" class="stx-btn" data-another>Add another</button>' : ''),
      click: function (button) {
        if (button.hasAttribute('data-copy')) {
          var copyTask = function () {
            if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
              return Promise.reject(new Error('Clipboard unavailable'));
            }
            return navigator.clipboard.writeText(opts.password);
          };
          var copyP = typeof root.withBtn === 'function'
            ? root.withBtn(button, { busy: 'Copying…', done: 'Copied' }, copyTask)
            : copyTask();
          copyP.catch(function () { toast('Could not copy', 'warn'); });
        } else if (button.hasAttribute('data-email')) {
          var emailTask = function () {
            return call('POST', '/' + opts.id + '/email-password', { password: opts.password });
          };
          var emailP = typeof root.withBtn === 'function'
            ? root.withBtn(button, { busy: 'Emailing…', done: 'Emailed' }, emailTask)
            : (button.disabled = true, emailTask());
          emailP.catch(function (_dbErr) { button.disabled = false; errToast('Couldn’t send the email', _dbErr); });
        } else if (button.hasAttribute('data-profile')) {
          closeDialog();
          openDrawer(opts.id);
        } else if (button.hasAttribute('data-another')) {
          closeDialog();
          root.om('m-add-student');
        }
      }
    });
  }

  function ask(act, student) {
    var name = student.name;
    if (act === 'reset') {
      return openDialog({
        title: 'Reset password',
        body: '<p>' + esc(name) + ' gets a new one-time password and is signed out everywhere.</p>' +
          (student.email ? '<label class="stx-check"><input type="checkbox" id="stx-mail" checked> Email it to ' + esc(student.email) + '</label>' : '<p class="stx-note">No email on record, so note the password down.</p>'),
        confirm: 'Reset password',
        run: function (el) {
          var mail = el.querySelector('#stx-mail');
          return call('POST', '/' + student.id + '/reset-password', { email: Boolean(mail && mail.checked) }).then(function (r) {
            showPassword({ title: 'Password reset', id: student.id, name: name, password: r.data.password, emailed: r.data.emailed, email: student.email });
            if (drawer.id) loadDrawer();
          });
        }
      });
    }
    if (act === 'restrict') {
      return openDialog({
        title: 'Restrict sign-in',
        body: '<p>' + esc(name) + ' is signed out and cannot sign in until you allow it again.</p><label class="stx-field">Reason (optional)<textarea id="stx-reason" maxlength="200" rows="3"></textarea></label>',
        confirm: 'Restrict', danger: true,
        run: function (el) { return call('POST', '/' + student.id + '/restrict', { reason: el.querySelector('#stx-reason').value.trim() }).then(function () { after('Sign-in restricted'); }); }
      });
    }
    if (act === 'allow') {
      return openDialog({
        title: 'Allow sign-in', body: '<p>' + esc(name) + ' will be able to sign in again.</p>', confirm: 'Allow',
        run: function () { return call('POST', '/' + student.id + '/allow', {}).then(function () { after('Sign-in allowed'); }); }
      });
    }
    openDialog({
      title: 'Delete student',
      body: '<p>' + esc(name) + ' loses access. The record is kept in the recycle bin for 10 days.</p><label class="stx-field">Type the register number <b class="mono">' + esc(student.regNo) + '</b> to confirm<input type="text" id="stx-type" autocomplete="off"></label>',
      confirm: 'Delete student', danger: true,
      ready: function (el) { return el.querySelector('#stx-type').value.trim() === String(student.regNo); },
      run: function () {
        return call('DELETE', '/' + student.id).then(function () {
          if (drawer.id === student.id) closeDrawer();
          after('Student deleted');
        });
      }
    });
  }

  function askBulk(op) {
    var ids = Object.keys(state.selected).slice(0, op === 'delete' ? 50 : 100);
    var n = ids.length;
    var picked = Object.keys(state.selected).length;
    var capped = picked > n ? '<p class="stx-note">Only the first ' + n + ' of ' + picked + ' are done in one go.</p>' : '';
    var run = function (extra) {
      return call('POST', '/bulk', Object.assign({ ids: ids, op: op }, extra)).then(function (r) {
        after(r.data.changed + ' done' + (r.data.skipped ? ', ' + r.data.skipped + ' skipped' : ''));
      });
    };
    if (op === 'delete') {
      return openDialog({
        title: 'Delete ' + n + ' students', danger: true, confirm: 'Delete ' + n,
        body: '<p>They lose access. The records are kept in the recycle bin for 10 days.</p>' + capped + '<label class="stx-field">Type <b class="mono">' + n + '</b> to confirm<input type="text" id="stx-type" inputmode="numeric" autocomplete="off"></label>',
        ready: function (el) { return el.querySelector('#stx-type').value.trim() === String(n); },
        run: function () { return run({ confirm: String(n) }); }
      });
    }
    openDialog({
      title: (op === 'restrict' ? 'Restrict ' : 'Allow ') + n + ' students', danger: op === 'restrict', confirm: op === 'restrict' ? 'Restrict' : 'Allow',
      body: '<p>' + (op === 'restrict' ? 'They are signed out and cannot sign in.' : 'They will be able to sign in again.') + '</p>' + capped +
        (op === 'restrict' ? '<label class="stx-field">Reason (optional)<textarea id="stx-reason" maxlength="200" rows="3"></textarea></label>' : ''),
      run: function (el) { var r = el.querySelector('#stx-reason'); return run(r && r.value.trim() ? { reason: r.value.trim() } : {}); }
    });
  }

  /* ── profile drawer (lives in #m-stu-detail so links and other tabs can open it) ── */
  var drawerBox = function () { return document.getElementById('stx-drawer'); };

  // the frame with one line, for a record that is on its way or could not be opened
  var plainRecord = function (title, body) {
    return '<header class="mp-hd stx-dhead"><h3 class="mp-ttl">' + title + '</h3><button type="button" class="mp-x" data-act="close-drawer" aria-label="Close"></button></header><div class="mp-bd">' + body + '</div>';
  };

  function paintDrawer() {
    var el = drawerBox();
    if (!el) return;
    if (!drawer.data) {
      el.innerHTML = plainRecord('Student record', root.MusterSkeleton ? root.MusterSkeleton.modal(5) : '<p class="stx-none">Loading…</p>');
      if (drawer.own.wait) drawer.own.wait(el.querySelector('.mp-bd'));
      return;
    }
    el.innerHTML = drawerHtml(drawer.data, drawer.tab, { readOnlyActions: readOnlyActions(), trust: drawer.own.trust, buttons: drawer.own.buttons });
    afterPaint(el, drawer.data);
  }

  function loadDrawer() {
    var id = drawer.id;
    return (drawer.own.load ? drawer.own.load() : call('GET', '/' + encodeURIComponent(id) + '/overview')).then(function (r) {
      if (drawer.id !== id) return;
      drawer.data = r.data;
      paintDrawer();
    }).catch(function () {
      if (drawer.id !== id) return;
      if (drawer.own.fail) return drawer.own.fail();
      var el = drawerBox();
      if (el) el.innerHTML = plainRecord('Could not open this student', '<p class="stx-none">Loading the student didn’t work. Try again, or reload the page if it keeps happening.</p>');
      errToast('Loading the student didn’t work. Try again, or reload the page if it keeps happening.');
    });
  }

  // own: what another page does itself: load() gives { data }, buttons for the head, trust: always show that tab,
  // wait(el) draws what stands there while it loads, fail() when it cannot be loaded, close()
  function openDrawer(id, tab, own) {
    if (!id) return;
    drawer = { id: String(id), tab: tab || 'overview', data: null, own: own || {} };
    var mid = drawerModalId();
    if (typeof root.openModalBg === 'function') root.openModalBg(mid);
    else { var m = document.getElementById(mid); if (m) m.classList.add('open'); }
    paintDrawer();
    loadDrawer();
  }

  function closeDrawer() {
    drawer.id = '';
    var mid = drawerModalId();
    if (typeof root.closeModalBg === 'function') root.closeModalBg(mid);
    else { var m = document.getElementById(mid); if (m) m.classList.remove('open'); }
  }

  function switchTab(tab) {
    drawer.tab = tab || 'overview';
    paintDrawer();
  }

  /* ── events ── */
  function studentFor(id) {
    if (id) {
      var row = state.rows.filter(function (s) { return String(s._id) === String(id); })[0];
      return row ? { id: row._id, name: row.name, regNo: row.regNo, email: row.email } : null;
    }
    var p = drawer.data && drawer.data.profile;
    return p ? { id: p.id, name: p.name, regNo: p.regNo, email: p.email } : null;
  }

  function act(name, id) {
    if (name === 'view') { state.menu = ''; render(); return openDrawer(id); }
    if (name === 'edit') {
      var target = id || drawer.id;
      state.menu = '';
      if (!id) closeDrawer();
      render();
      if (typeof root.openStuEdit === 'function') return root.openStuEdit(target);
      toast('Edit student details from the Admin portal.', 'info');
      return;
    }
    if (name === 'menu') { state.menu = state.menu === id ? '' : id; return render(); }
    if (name === 'reset' || name === 'restrict' || name === 'allow' || name === 'delete') {
      var student = studentFor(id);
      state.menu = '';
      render();
      return student && ask(name, student);
    }
    if (name === 'more') { state.more = !state.more; state.dd = ''; return render(); }
    if (name === 'clear-q') {
      state.filters.q = '';
      clearTimeout(searchTimer);
      load(false);
      var qEl = document.getElementById('stx-q');
      if (qEl) qEl.focus();
      return;
    }
    if (name === 'clear') { state.dd = ''; state.filters = Object.assign({}, EMPTY, lockedDept() ? { deptId: lockedDept() } : {}); return refresh(); }
    if (name === 'retry') return refresh();
    if (name === 'load-more') return load(true);
    if (name === 'add') {
      if (typeof root.om === 'function') return root.om('m-add-student');
      toast('Add student from the Admin portal.', 'info');
      return;
    }
    if (name === 'close-drawer') return drawer.own.close ? drawer.own.close() : closeDrawer();
    if (name === 'bulk-clear') { state.selected = {}; return render(); }
    if (name === 'bulk-restrict' || name === 'bulk-allow' || name === 'bulk-delete') return askBulk(name.slice(5));
  }

  function setFilter(key, value) {
    state.filters[key] = value;
    if (key === 'deptId' || key === 'batch') state.filters.classId = '';
    if (key === 'q') return load(false);
    refresh();
  }

  function onClick(e) {
    var el = e.target.closest('button');
    if (el && !el.disabled) {
      if (el.hasAttribute('data-dd')) {
        var ddName = el.getAttribute('data-dd');
        state.dd = state.dd === ddName ? '' : ddName;
        state.menu = '';
        render();
        if (state.dd) {
          var btn = box.querySelector('[data-dd="' + ddName + '"]');
          if (btn) btn.focus();
        }
        return;
      }
      if (el.hasAttribute('data-dd-pick')) {
        var pickName = el.getAttribute('data-dd-pick');
        var pickVal = el.getAttribute('data-val') || '';
        state.dd = '';
        return setFilter(pickName, pickVal);
      }
      if (el.hasAttribute('data-act')) return act(el.getAttribute('data-act'), el.getAttribute('data-id'));
      if (el.hasAttribute('data-viewmode')) { state.view = el.getAttribute('data-viewmode'); return render(); }
      if (el.hasAttribute('data-unfilter')) return setFilter(el.getAttribute('data-unfilter'), '');
      if (el.hasAttribute('data-sort')) {
        var key = el.getAttribute('data-sort');
        state.sortDir = state.sortBy === key && state.sortDir === 'asc' ? 'desc' : 'asc';
        state.sortBy = key;
        return load(false);
      }
      if (el.hasAttribute('data-kpi')) {
        var kpi = el.getAttribute('data-kpi');
        if (kpi === 'all') return act('clear');
        var map = { hostel: ['residency', 'hostel'], lateral: ['admissionType', 'lateral'], lt75: ['att', 'lt75'], restricted: ['status', 'restricted'] }[kpi];
        return setFilter(map[0], state.filters[map[0]] === map[1] ? '' : map[1]);
      }
    }
    var changed = false;
    if (state.menu && !e.target.closest('.stx-menu')) { state.menu = ''; changed = true; }
    if (state.dd && !e.target.closest('.stx-dd')) { state.dd = ''; changed = true; }
    if (changed) render();
  }

  function onChange(e) {
    var el = e.target;
    if (el.hasAttribute('data-filter')) return setFilter(el.getAttribute('data-filter'), el.value);
    if (el.id === 'stx-all') {
      state.selected = {};
      if (el.checked) state.rows.forEach(function (s) { state.selected[s._id] = true; });
      return render();
    }
    if (el.hasAttribute('data-check')) {
      if (el.checked) state.selected[el.getAttribute('data-check')] = true;
      else delete state.selected[el.getAttribute('data-check')];
      render();
    }
  }

  function onInput(e) {
    if (e.target.id !== 'stx-q') return;
    state.filters.q = e.target.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () { load(false); }, 300);
  }

  function mount() {
    host = document.getElementById(hostId());
    if (!host || box) return;
    box = document.createElement('div');
    box.className = 'stx';
    host.innerHTML = '';
    host.appendChild(box);
    box.addEventListener('click', onClick);
    box.addEventListener('change', onChange);
    box.addEventListener('input', onInput);
  }

  document.addEventListener('click', function (e) {
    if (e.target && e.target.isConnected && box && !box.contains(e.target) && (state.dd || state.menu)) {
      state.dd = '';
      state.menu = '';
      render();
    }
    var el = drawerBox();
    if (!el || !el.contains(e.target)) return;
    var button = e.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-dtab')) return switchTab(button.getAttribute('data-dtab'));
    if (button.hasAttribute('data-act')) act(button.getAttribute('data-act'), button.getAttribute('data-id'));
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (dialog) closeDialog();
      else if (state.dd) {
        var closedDd = state.dd;
        state.dd = '';
        render();
        var btn = box && box.querySelector('[data-dd="' + closedDd + '"]');
        if (btn) btn.focus();
      } else if (state.menu) { state.menu = ''; render(); }
      return;
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && state.dd && box && box.contains(document.activeElement)) {
      var opts = Array.prototype.slice.call(box.querySelectorAll('.stx-dd-menu .stx-dd-opt'));
      if (!opts.length) return;
      e.preventDefault();
      var idx = opts.indexOf(document.activeElement);
      var next = e.key === 'ArrowDown' ? (idx + 1) % opts.length : (idx <= 0 ? opts.length - 1 : idx - 1);
      opts[next].focus();
    }
  });

  function applyFilter(filter) {
    if (!filter) return Promise.resolve();
    if (root._currentPage !== 'students') {
      root._pendingStudentFilter = filter;
      root.nav('students');
      return Promise.resolve();
    }
    state.filters = Object.assign({}, EMPTY, lockedDept() ? { deptId: lockedDept() } : {});
    ['batch', 'courseType', 'deptId', 'classId'].forEach(function (k) {
      if (filter[k] && !(k === 'deptId' && lockedDept())) state.filters[k] = String(filter[k]);
    });
    return refresh();
  }

  function init() {
    mount();
    state.filters = Object.assign({}, EMPTY, lockedDept() ? { deptId: lockedDept() } : {});
    state.summary = null;
    state.menu = '';
    state.dd = '';
    if (root._pendingStudentFilter) {
      var pending = root._pendingStudentFilter;
      root._pendingStudentFilter = null;
      return applyFilter(pending);
    }
    return refresh();
  }

  /* ── Edit student: mark what changed, count it, undo it all (ST2.3) ── */
  var original = [];
  var EDIT_FIELDS = ['name', 'regNo', 'rollNo', 'gender', 'dept', 'class', 'batch', 'admission-type', 'residency', 'email'];
  // Gender, admission and residency are hidden inputs behind segmented buttons.
  var SEGMENTS = { 'edit-gender': 'setEditGender', 'edit-admission-type': 'setEditAdmissionType', 'edit-residency': 'setEditResidency' };
  function editFields() {
    return EDIT_FIELDS.map(function (name) { return document.getElementById('edit-' + name); }).filter(Boolean);
  }
  function markChanges() {
    var count = 0;
    original.forEach(function (x) {
      var changed = x.el.value !== x.value;
      if (changed) count += 1;
      var wrap = x.el.closest('.gr > div') || x.el.parentElement;
      if (wrap) wrap.classList.toggle('stx-changed', changed);
    });
    var note = document.getElementById('stx-changes');
    if (note) {
      note.hidden = !count;
      note.firstChild.textContent = count + ' change' + (count === 1 ? '' : 's') + ' ';
    }
  }
  function undoAll() {
    original.forEach(function (x) {
      if (x.el.value === x.value) return;
      var setter = SEGMENTS[x.el.id];
      if (setter && typeof root[setter] === 'function') return root[setter](x.value);
      x.el.value = x.value;
      x.el.dispatchEvent(new Event('input', { bubbles: true }));
      x.el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    markChanges();
  }
  function trackEditChanges() {
    var modal = document.getElementById('m-stu-edit');
    if (!modal) return;
    var footer = modal.querySelector('footer');
    if (footer && !document.getElementById('stx-changes')) {
      var note = document.createElement('span');
      note.id = 'stx-changes';
      note.className = 'stx-changes';
      note.innerHTML = '<b></b><button type="button">Undo all</button>';
      note.lastChild.addEventListener('click', undoAll);
      footer.insertBefore(note, footer.firstChild);
      modal.addEventListener('input', markChanges);
      modal.addEventListener('change', markChanges);
      modal.addEventListener('click', function () { setTimeout(markChanges, 0); });
    }
    // Wait for the dependent dropdowns to fill before taking the starting values.
    setTimeout(function () {
      original = editFields().map(function (el) { return { el: el, value: el.value }; });
      markChanges();
    }, 300);
  }
  root.trackStudentEditChanges = trackEditChanges;

  root.initStudentsPage = init;
  root.getStudentFilters = function () { return Object.assign({}, state.filters); };
  root.applyStudentFilter = applyFilter;
  root.refreshStudentList = function () { return box && state.summary ? refresh() : Promise.resolve(); };
  root.openStuDetail = openDrawer;
  root.switchStuDetailTab = switchTab;
  root.closeStuDetail = closeDrawer;
  root.refreshStudentDrawer = function () { if (drawer.id) loadDrawer(); };
  root.showStudentAdded = function (student) {
    showPassword({ title: 'Student added', id: student._id, name: student.name || student.fullName, username: student.username, password: student.oneTimePassword, email: student.email, emailed: false, added: true });
  };
})(typeof window !== 'undefined' ? window : {});
