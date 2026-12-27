/**
 * public/js/shared/studentDayView.shared.js
 * One student on one day: every period with its mark, the phone that was used, and why that phone is trusted or not.
 * The teacher roster shows it in its side panel, and the student record (Admin, Controller) in the tab "Day by day".
 *   MusterStudentDay.html(periods)                       the cards
 *   MusterStudentDay.mount(el, { classId, trackId })     a date to choose, and the cards of that day
 * Styles: .rd-* in css/popup.css.
 */
(function (w) {
  'use strict';

  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }

  // The trust engine (utils/deviceTrust.js) sends short names; people read these
  var SIGNAL_TEXT = {
    exclusiveInSession: ['Phone used by one student only', 'Another student used the same phone'],
    knownDevice: ['Phone seen before', 'First time with this phone'],
    loginSessionLinked: ['Signed in on this phone', 'No sign-in found on this phone'],
    userAgentMatch: ['Same browser as at sign-in', 'Another browser than at sign-in'],
    ipMatch: ['Same network as at sign-in', 'Another network than at sign-in'],
    geoOk: ['Inside the campus', 'Location not confirmed'],
    qrWindow: ['Code scanned in time', 'Code scanned late']
  };
  // a signal that earned only a part of its points
  var PART_TEXT = {
    loginSessionLinked: 'The sign-in does not cover this time', userAgentMatch: 'Browser could not be compared',
    ipMatch: 'Nearly the same network, or not compared', qrWindow: 'Code scanned in the extra seconds'
  };
  var FLAG_TEXT = {
    SHARED_DEVICE: 'One phone, several students', LOGIN_WINDOW_EXPIRED: 'Signed out at this time', UA_MISMATCH: 'Different browser',
    GRACE_WINDOW: 'Scanned in the extra seconds', NO_DEVICE_ID: 'The phone could not be recognised'
  };
  var STATUS_TEXT = { P: 'Present', AB: 'Absent', A: 'Absent', OD: 'On duty', L: 'Late', ML: 'Medical leave' };
  var BAND_TEXT = { high: 'High', medium: 'Medium', low: 'Low' };

  function fact(label, value) { return value ? '<div><dt>' + label + '</dt><dd>' + esc(value) + '</dd></div>' : ''; }

  function periodCard(p) {
    var tone = p.status === 'P' ? 'is-ok' : (p.status === 'AB' || p.status === 'A') ? 'is-bad' : 'is-mid';
    var d = p.device && p.device.id ? p.device : null;
    var t = p.trust && p.trust.score !== null ? p.trust : null;
    var html = '<section class="rd-card"><div class="rd-top"><div><b>' + esc(p.subjectName || p.subject || 'Subject') + '</b><span>Period ' + esc(p.periodNumber) + '</span></div>'
      + '<span class="rd-pill ' + tone + '">' + esc(STATUS_TEXT[p.status] || p.status || 'Not marked') + '</span></div>'
      + '<dl class="rd-facts">' + fact('Marked with', p.method)
      + fact('Marked at', p.markedAt ? new Date(p.markedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '')
      + (d ? fact('Phone or computer', [d.type, d.browser, d.os].filter(Boolean).join(', ')) + fact('IP address', d.ip) + fact('Place', d.address) : '') + '</dl>';
    if (!t) return html + '<p class="rd-none">No phone was used for this mark, so there is no trust score.</p></section>';
    var band = BAND_TEXT[t.band] ? t.band : 'na';
    html += '<div class="rd-trust"><span>Device trust</span><span class="trust-badge trust-' + band + '">' + esc(t.score) + ' of 100' + (BAND_TEXT[t.band] ? ', ' + BAND_TEXT[t.band].toLowerCase() : '') + '</span></div>';
    if (t.flags && t.flags.length) html += '<div class="rd-flags">' + t.flags.map(function (f) { return '<span>' + esc(FLAG_TEXT[f] || f) + '</span>'; }).join('') + '</div>';
    html += '<ul class="rd-signals">' + (t.signals || []).map(function (sig) {
      var words = SIGNAL_TEXT[sig.key];
      var part = sig.earned > 0 && sig.earned < sig.max && PART_TEXT[sig.key];
      return '<li class="' + (sig.ok ? 'is-ok' : 'is-bad') + '"><span>' + esc(part || (words ? words[sig.ok ? 0 : 1] : sig.key)) + '</span><b>' + esc(sig.earned) + ' of ' + esc(sig.max) + '</b></li>';
    }).join('') + '</ul>';
    return html + '</section>';
  }

  function html(periods) {
    return periods && periods.length ? periods.map(periodCard).join('') : '<p class="rd-none">No attendance was taken for this student on this day.</p>';
  }

  function today() { return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10); } // the college day, in IST

  function mount(el, who) {
    var date = today(), turn = 0;
    if (!who.classId || !who.trackId) { el.innerHTML = '<p class="rd-none">This student is not in a class yet.</p>'; return; }
    el.innerHTML = '<div class="rd-pick"><button type="button" data-step="-1" aria-label="The day before">\u2039</button>' +
      '<input type="date" aria-label="Day" max="' + date + '" value="' + date + '"><button type="button" data-step="1" aria-label="The day after">\u203a</button></div><div class="rd-day"></div>';
    var field = el.querySelector('input'), list = el.querySelector('.rd-day'), next = el.querySelector('[data-step="1"]');

    function show(day) {
      var mine = ++turn;
      field.value = date = day;
      next.disabled = day >= field.max;
      list.innerHTML = w.MusterSkeleton ? w.MusterSkeleton.modal(3) : '<p class="rd-none">Loading\u2026</p>';
      w.apiCall('GET', '/attendance-records/roster/student?classId=' + encodeURIComponent(who.classId) + '&date=' + day + '&studentTrackId=' + encodeURIComponent(who.trackId))
        .then(function (res) { if (mine === turn) list.innerHTML = html(res.data && res.data.periods); })
        .catch(function (err) { if (mine === turn) list.innerHTML = '<div class="mp-note' + (err && err.status === 403 ? ' info' : ' danger') + '">' + (err && err.status === 403 ? 'Only the class advisor, HoD, Principal, and the admins of this class can see the periods of a day.' : 'Couldn\u2019t load this day. Please try again.') + '</div>'; });
    }

    el.querySelector('.rd-pick').addEventListener('click', function (e) {
      var b = e.target.closest('[data-step]');
      if (!b) return;
      var d = new Date(date + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + Number(b.dataset.step));
      show(d.toISOString().slice(0, 10));
    });
    field.addEventListener('change', function () { if (field.value && field.value <= field.max) show(field.value); else field.value = date; });
    show(date);
  }

  w.MusterStudentDay = { html: html, mount: mount };
})(window);
