/**
 * public/js/pages/student/sx.requests.js
 * Leave & OD (one page, two tabs). Leave: apply form, approval route, history. OD: tiles, apply/edit form,
 * active workflows with a vertical timeline (edit / withdraw only while the mentor has not acted, certificate
 * upload at the Outcome step), records table. Every rule is enforced by the server; this file shows the result and
 * the server's own messages.
 *
 * Endpoints: GET /api/leave/advisor-info, GET|POST /api/student-leave(/me), POST /api/student-leave/:id/cancel,
 * GET /api/od/me, GET /api/od/group-invites/my-invites, GET /api/od/mentors, GET /api/od/events, POST /api/od, PUT /api/od/:id, POST /api/od/:id/cancel,
 * POST /api/od/:id/outcome (multipart), POST /api/files (leave supporting document).
 */
(function () {
  'use strict';
  var SX = window.StudentSx;
  var esc = SX.esc;
  var root = null, built = false, tab = 'leave';
  var L = { data: null, advisor: null, err: '', busy: false, periodsPerDay: 9, saving: false };
  var O = { data: null, mentors: null, events: null, err: '', busy: false, saving: false, editing: '', confirm: '', upBusy: {}, upErr: {}, withdrawn: {}, flash: '' };
  var focusReq = '';

  var I = function (d, w) { return '<svg width="' + (w || 20) + '" height="' + (w || 20) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>'; };
  var ICON = {
    doc: I('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"></path><path d="M14 3v5h5M9 13h6M9 17h4"></path>'),
    trophy: I('<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3"></path>'),
    spark: I('<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"></path><path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"></path>', 24),
    ok: I('<circle cx="12" cy="12" r="9"></circle><path d="M8 12l3 3 5-6"></path>', 22),
    hour: I('<path d="M6 3h12M6 21h12M7 3c0 5 5 6 5 9s-5 4-5 9M17 3c0 5-5 6-5 9s5 4 5 9"></path>', 22),
    shield: I('<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"></path>'),
    refresh: I('<path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"></path>', 16),
    send: I('<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"></path>', 18),
    up: I('<path d="M12 16V4M7 9l5-5 5 5M4 20h16"></path>'),
    up2: I('<path d="M12 16V4M7 9l5-5 5 5"></path><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"></path>', 18),
    file: I('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"></path><path d="M14 3v5h5"></path>', 15),
    edit: I('<path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"></path>', 15),
    undo: I('<path d="M9 14L4 9l5-5"></path><path d="M4 9h11a5 5 0 0 1 0 10h-3"></path>', 15),
    team: I('<circle cx="9" cy="8" r="3.5"></circle><path d="M2.5 20c0-3.6 3-5.5 6.5-5.5s6.5 1.9 6.5 5.5M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.9c2.1.7 3.5 2.4 3.5 5.1"></path>', 22),
    user: I('<circle cx="12" cy="8" r="4"></circle><path d="M4 21c0-4 4-6 8-6s8 2 8 6"></path>', 15),
    clock: I('<circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path>', 15),
    grid: I('<rect x="3" y="3" width="7" height="7" rx="1.5"></rect><rect x="14" y="3" width="7" height="7" rx="1.5"></rect><rect x="3" y="14" width="7" height="7" rx="1.5"></rect><rect x="14" y="14" width="7" height="7" rx="1.5"></rect>', 15)
  };

  var COVER_LABEL = { full_day: 'Full day', fn: 'Morning (FN)', an: 'Afternoon (AN)', periods: 'Periods', none: 'No-OD (log)' };
  var LEAVE_CATS = [['Personal', 'Personal leave'], ['Medical', 'Medical'], ['Family function', 'Family function'], ['Emergency', 'Emergency'], ['Other', 'Other']];
  var OD_TYPES = ['Academic', 'Co-curricular', 'Sports'];
  var OD_SUBS = [['Symposium', 'Symposium / Conference'], ['Workshop', 'Workshop'], ['Hackathon', 'Hackathon']];
  var OD_LEVELS = [['Department', 'Department'], ['College', 'College'], ['Inter-Collegiate', 'Inter-college'], ['State / National', 'State / National']];
  var DRIVE_ID = /^[a-zA-Z0-9_-]{10,100}$/;

  function $(id) { return document.getElementById(id); }
  function val(id) { var e = $(id); return e ? e.value : ''; }
  function radio(name) { var e = root.querySelector('input[name="' + name + '"]:checked'); return e ? e.value : ''; }
  function today() { return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10); } // default for date inputs only
  function coverText(r) {
    if (r.coverage === 'periods') return 'Periods ' + (r.periods || []).slice().sort(function (a, b) { return a - b; }).map(function (p) { return 'P' + p; }).join(', ');
    return COVER_LABEL[r.coverage] || 'Full day';
  }
  function dayRange(r) {
    var d = r.dates && r.dates.length ? r.dates : [r.fromDate, r.toDate].filter(Boolean);
    var a = d[0], b = d[d.length - 1];
    return a === b || !b ? SX.dmy(a) : SX.dmy(a) + ' – ' + SX.dmy(b);
  }

  // ── builders for the design's controls ──────────────────────────────────────────────────────────
  function seg(name, items, checked) {
    return '<div class="seg" style="--n:' + items.length + '">' + items.map(function (it, i) { return '<input type="radio" name="' + name + '" id="' + name + (i + 1) + '" value="' + esc(it[0]) + '"' + (it[0] === checked ? ' checked' : '') + '>'; }).join('') +
      '<i class="sind"></i>' + items.map(function (it, i) { return '<label for="' + name + (i + 1) + '">' + (it[2] || '') + esc(it[1]) + '</label>'; }).join('') + '</div>';
  }
  function chips(name, items, checked) {
    return '<div class="chips">' + items.map(function (it, i) { return '<input type="radio" name="' + name + '" id="' + name + (i + 1) + '" value="' + esc(it[0]) + '"' + (it[0] === checked ? ' checked' : '') + '><label for="' + name + (i + 1) + '">' + esc(it[1]) + '</label>'; }).join('') + '</div>';
  }
  function periodChips(name, n) {
    var out = '<div class="chips" id="' + name + '-wrap" hidden role="group" aria-label="Periods">';
    for (var i = 1; i <= n; i++) out += '<input type="checkbox" name="' + name + '" id="' + name + i + '" value="' + i + '"><label for="' + name + i + '">P' + i + '</label>';
    return out + '</div>';
  }
  function refreshBtn(key, label) { return '<button class="rfx" type="button" data-sx="' + key + '" aria-label="' + esc(label) + '">' + ICON.refresh + '<span>Refresh</span></button>'; }
  function head(icon, title, extra) { return '<div class="ch"><i class="ti2">' + icon + '</i><h2>' + esc(title) + '</h2>' + (extra || '') + '</div>'; }

  // ── static skeleton, built once so form values survive refreshes ────────────────────────────────
  function build() {
    var ppd = L.periodsPerDay;
    root.innerHTML =
      '<input type="radio" name="mode" id="m1" checked><input type="radio" name="mode" id="m2">' +
      '<div class="sw" role="group" aria-label="Leave or on-duty"><i class="ind"></i><label for="m1">' + ICON.doc + ' Leave</label><label for="m2">' + ICON.trophy + ' On-Duty (OD)<b class="sx-inv-n" id="sx-o-inv-n" hidden></b></label></div>' +

      // ── Leave
      '<div class="pn p1"><div class="stg g3" id="sx-l-tiles"></div><div class="cols">' +
      '<div class="card">' + head(ICON.doc, 'Apply leave / permission') +
      '<form id="sx-l-form" novalidate>' +
      '<div class="fld"><span class="lb2" id="sx-l-cov-l">Coverage</span>' + seg('lcv', [['full_day', 'Full day', I('<circle cx="12" cy="8" r="4"></circle><path d="M4 21c0-4 4-6 8-6s8 2 8 6"></path>', 15)], ['fn', 'Morning (FN)', I('<circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path>', 15)], ['an', 'Afternoon (AN)', I('<circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path>', 15)], ['periods', 'Periods', ICON.grid]], 'full_day') + periodChips('lper', ppd) + '</div>' +
      '<div class="fld"><span class="lb2">Leave category</span>' + chips('lcat', LEAVE_CATS, 'Personal') + '</div>' +
      '<div class="two2 fld"><div><label class="lb2" for="sx-l-from">From date</label><input class="fi" type="date" id="sx-l-from" value="' + today() + '" required></div><div><label class="lb2" for="sx-l-to">To date</label><input class="fi" type="date" id="sx-l-to" value="' + today() + '" required></div></div>' +
      '<div class="dur">Total duration<b id="sx-l-dur">1 Day</b></div>' +
      subField('l') + '<div class="fld"><label class="lb2" for="sx-l-reason">Reason for leave</label><textarea class="fi" id="sx-l-reason" maxlength="300" placeholder="Please describe the reason for your leave request in detail…" required></textarea><div class="cnt" id="sx-l-cnt" aria-live="polite">0 / 300</div></div>' +
      '<div class="fld"><span class="lb2">Supporting document <span style="text-transform:none;letter-spacing:0;font-weight:500">(optional, e.g. medical proof)</span></span>' +
      '<label class="drop" for="sx-l-file"><i>' + ICON.up + '</i><div><b id="sx-l-file-name">Upload certificate</b><span id="sx-l-file-hint">Visible only to your class advisor · PDF or image, up to 5 MB</span></div></label><input type="file" id="sx-l-file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/*" class="sx-sr">' +
      '<label class="sx-later" id="sx-l-later" hidden><input type="checkbox" id="sx-l-tofollow"> I will upload the medical certificate later</label></div>' +
      '<p class="sx-err" id="sx-l-err" role="alert" hidden></p>' +
      '<button class="go" type="submit" id="sx-l-submit">' + ICON.send + ' Submit leave request</button></form></div>' +
      '<div><div class="card">' + head(ICON.shield, 'Approval route', refreshBtn('l-refresh-route', 'Refresh approval route')) + '<div id="sx-l-route" style="display:flex;flex-direction:column;gap:20px"></div></div></div></div>' +
      '<div class="card hist"><div class="hh"><i class="ti2" style="display:grid;place-items:center;width:38px;height:38px;border-radius:12px;background:var(--gLt);color:#2e7d32">' + ICON.doc + '</i><h2>Leave history &amp; records</h2>' + refreshBtn('l-refresh-hist', 'Refresh leave history') + '</div><div id="sx-l-hist"></div></div></div>' +

      // ── On-duty
      '<div class="pn p2"><div id="sx-o-invites"></div><div class="stg g4" id="sx-o-tiles"></div><div class="cols">' +
      '<div class="card">' + head(ICON.trophy, 'Apply for on-duty (OD)', '<span class="eng">L3/L4 Workflow</span>').replace('<h2>', '<h2 id="od-apply">') +
      '<p class="sx-editing" id="sx-o-editing" hidden></p>' +
      '<div class="dur" style="margin-bottom:20px"><span>OD engine · Academic &amp; Co-curricular</span><b style="font-size:13px">Locks attendance as Present</b></div>' +
      '<form id="sx-o-form" novalidate>' +
      '<div class="two2"><div class="fld"><span class="lb2">Category</span>' + chips('ocat', OD_TYPES.map(function (x) { return [x, x]; }), 'Academic') + '</div><div class="fld"><span class="lb2">Subtype</span>' + chips('osub', OD_SUBS, 'Symposium') + '</div></div>' +
      '<div class="two2"><div class="fld"><span class="lb2">Level</span>' + chips('olev', OD_LEVELS, 'Department') + '</div><div class="fld"><span class="lb2">Event selection</span>' + seg('oev', [['new', 'New event'], ['existing', 'Existing event']], 'new') + '</div></div>' +
      '<div class="fld" id="sx-o-existing-wrap" hidden><label class="lb2" for="sx-o-existing">Pick an event</label><select class="fi" id="sx-o-existing"><option value="">Loading events…</option></select></div>' +
      '<div class="fld"><label class="lb2" for="sx-o-title">Event title</label><input class="fi" id="sx-o-title" maxlength="200" placeholder="e.g. National Web Hackathon 2026" required></div>' +
      '<div class="two2" id="sx-o-host-wrap" hidden><div class="fld"><label class="lb2" for="sx-o-host">Host college</label><input class="fi" id="sx-o-host" maxlength="150"></div><div class="fld"><label class="lb2" for="sx-o-city">City</label><input class="fi" id="sx-o-city" maxlength="80"></div></div>' +
      '<div class="fld"><span class="lb2">Coverage</span>' + seg('ocv', [['full_day', 'Full day'], ['fn', 'FN'], ['an', 'AN'], ['periods', 'Periods'], ['none', 'No-OD (log)']], 'full_day') + periodChips('oper', ppd) + '<p class="sx-hint" id="sx-o-none-hint" hidden>For a weekend, holiday or non-class event: it is logged for your participation record and does not change attendance.</p></div>' +
      '<div class="two2 fld"><div><label class="lb2" for="sx-o-from">From date</label><input class="fi" type="date" id="sx-o-from" value="' + today() + '" required></div><div><label class="lb2" for="sx-o-to">To date</label><input class="fi" type="date" id="sx-o-to" value="' + today() + '" required></div></div>' +
      '<div class="dur">Total duration<b id="sx-o-dur">1 Day</b></div>' +
      '<div class="two2"><div class="fld"><label class="lb2" for="sx-o-mentor">Faculty mentor (internal muster teacher)</label><select class="fi" id="sx-o-mentor" required><option value="">Loading mentors…</option></select></div><div class="fld"><label class="lb2" for="sx-o-link">Evidence / invitation letter link</label><input class="fi" id="sx-o-link" placeholder="Drive file ID or web link"></div></div>' +
      subField('o') + '<div class="fld"><label class="lb2" for="sx-o-purpose">Purpose / participation role</label><textarea class="fi" id="sx-o-purpose" maxlength="1000" placeholder="Describe your participation, presentation title or team role…"></textarea></div>' +
      '<p class="sx-err" id="sx-o-err" role="alert" hidden></p>' +
      '<div class="sx-actions"><button class="go" type="submit" id="sx-o-submit">' + ICON.send + ' <span>Submit OD application</span></button><button class="bt" type="button" data-sx="o-cancel-edit" id="sx-o-cancel-edit" hidden>Cancel editing</button></div></form></div>' +
      '<div><div class="card">' + head(ICON.shield, 'Active OD workflows', '<span class="eng" id="sx-o-active" style="background:#fff3d6;color:#92400e">0 Active</span>') + '<p class="rnote">Each request goes Apply → Mentor → Advisor → HoD → Outcome.</p><div id="sx-o-flows"></div></div></div></div>' +
      '<div class="card hist"><div class="hh"><i class="ti2" style="display:grid;place-items:center;width:38px;height:38px;border-radius:12px;background:var(--gLt);color:#2e7d32">' + ICON.doc + '</i><h2>My on-duty (OD) records</h2>' + refreshBtn('o-refresh', 'Refresh OD records') + '</div><div id="sx-o-hist"></div></div></div>';
    built = true;
    bindForms();
    updateLeaveDur(); updateOdDur(); syncCoverage('lcv', 'lper', 'sx-l-from', 'sx-l-to'); syncCoverage('ocv', 'oper', 'sx-o-from', 'sx-o-to');
  }

  // ── form behaviour ──────────────────────────────────────────────────────────────────────────────
  function daysBetween(a, b) { if (!a || !b) return 1; var d = Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000) + 1; return d > 0 ? d : 0; }
  function durText(cov, from, to, periodsPicked, ppd) {
    var d = daysBetween(from, to);
    if (!d) return 'Check the dates';
    if (cov === 'fn' || cov === 'an') return (0.5 * d) + (0.5 * d === 1 ? ' Day' : ' Days');
    if (cov === 'periods') return periodsPicked + (periodsPicked === 1 ? ' period' : ' periods') + (d > 1 ? ' × ' + d + ' days' : '');
    return d + (d === 1 ? ' Day' : ' Days');
  }
  function picked(name) { return Array.prototype.slice.call(root.querySelectorAll('input[name="' + name + '"]:checked')).map(function (e) { return Number(e.value); }); }
  function updateLeaveDur() { var e = $('sx-l-dur'); if (e) e.textContent = durText(radio('lcv'), val('sx-l-from'), val('sx-l-to'), picked('lper').length, L.periodsPerDay); }
  function updateOdDur() { var e = $('sx-o-dur'); if (e) e.textContent = radio('ocv') === 'none' ? 'Logged only' : durText(radio('ocv'), val('sx-o-from'), val('sx-o-to'), picked('oper').length, L.periodsPerDay); }
  function syncCoverage(cvName, perName, fromId, toId) {
    var cov = radio(cvName), wrap = $(perName + '-wrap'), to = $(toId);
    if (wrap) wrap.hidden = cov !== 'periods';
    if (to) { var single = cov !== 'full_day' && cov !== 'none'; if (single) { to.value = val(fromId); } to.disabled = single; }
    var hint = $('sx-o-none-hint'); if (hint && cvName === 'ocv') hint.hidden = cov !== 'none';
  }
  function showErr(id, msg) { var e = $(id); if (!e) return; e.textContent = msg || ''; e.hidden = !msg; if (msg) e.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }

  function bindForms() {
    root.addEventListener('change', function (e) {
      var t = e.target, n = t.name || t.id;
      if (n === 'mode') { setTab(t.id === 'm2' ? 'od' : 'leave', true); return; }
      if (n === 'lcv') { syncCoverage('lcv', 'lper', 'sx-l-from', 'sx-l-to'); updateLeaveDur(); }
      else if (n === 'lper' || n === 'sx-l-to') updateLeaveDur();
      else if (n === 'sx-l-from') { if (radio('lcv') !== 'full_day') $('sx-l-to').value = t.value; updateLeaveDur(); }
      else if (n === 'lcat') { var later = $('sx-l-later'); if (later) later.hidden = t.value !== 'Medical'; }
      else if (n === 'ocv') { syncCoverage('ocv', 'oper', 'sx-o-from', 'sx-o-to'); updateOdDur(); }
      else if (n === 'oper' || n === 'sx-o-to') updateOdDur();
      else if (n === 'sx-o-from') { if (radio('ocv') !== 'full_day' && radio('ocv') !== 'none') $('sx-o-to').value = t.value; updateOdDur(); }
      else if (n === 'olev') { $('sx-o-host-wrap').hidden = t.value !== 'Inter-Collegiate'; }
      else if (n === 'oev') { toggleExisting(t.value === 'existing'); }
      else if (n === 'sx-o-existing') { pickEvent(t.value); }
      else if (n === 'sx-l-file') { fileChosen(t.files && t.files[0]); }
    });
    $('sx-l-reason').addEventListener('input', function (e) { $('sx-l-cnt').textContent = e.target.value.length + ' / 300'; });
    $('sx-l-form').addEventListener('submit', function (e) { e.preventDefault(); submitLeave(); });
    $('sx-o-form').addEventListener('submit', function (e) { e.preventDefault(); submitOd(); });
    SX.delegate(root, actions);
  }

  function applyRequestPolicyAndLock() {
    if (!root) return;
    var pub = window._pubSettings || {};
    var portal = window._portalSettings || {};
    var mods = pub.models || portal.models || {};
    var disabledSettings = [];
    if (window.MusterFeatureLock) {
      disabledSettings = window.MusterFeatureLock.resolveDisabledLeaveSettings(Object.keys(mods).length ? { models: mods, disabledReasons: pub.disabledReasons || portal.disabledReasons } : null, 'student');
    } else if (mods.modelLeave === false || mods.modelStudentLeave === false || (portal.features && portal.features.leave === false)) {
      if (mods.modelLeave === false) disabledSettings.push({ key: 'models.modelLeave', label: 'Master Leave / OD System' });
      if (mods.modelStudentLeave === false) disabledSettings.push({ key: 'models.modelStudentLeave', label: 'Student Leave / OD Portal' });
    }
    var isLocked = disabledSettings.length > 0;
    if (window.MusterFeatureLock) {
      if (isLocked) {
        window.MusterFeatureLock.renderDisabledBanner(root, {
          bannerId: 'sx-requests-lock',
          title: 'Leave & OD Portal is Locked',
          message: 'New Leave and On-Duty (OD) submissions are currently unavailable because the administrator turned off these setting(s):',
          disabledSettings: disabledSettings
        });
      } else {
        window.MusterFeatureLock.clearDisabledBanner(root, 'sx-requests-lock');
      }
      window.MusterFeatureLock.lockFormControls(root, isLocked);
    }

    // Apply live date / file limits from student-portal settings
    var backdateDays = portal.leave && portal.leave.backdateDays !== undefined ? Number(portal.leave.backdateDays) : 3;
    if (Number.isFinite(backdateDays) && backdateDays >= 0) {
      var minD = new Date();
      minD.setDate(minD.getDate() - backdateDays);
      var minStr = new Date(minD.getTime() - minD.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      if ($('sx-l-from')) $('sx-l-from').min = minStr;
      if ($('sx-l-to')) $('sx-l-to').min = minStr;
    }
    if (portal.evidence && $('sx-l-file-hint') && !leaveFile) {
      var maxMB = Number(portal.evidence.maxMB || 5);
      var types = (portal.evidence.types || ['pdf', 'jpg', 'png']).join(', ').toUpperCase();
      $('sx-l-file-hint').textContent = 'Visible only to your class advisor · ' + types + ', up to ' + maxMB + ' MB';
    }
  }

  var leaveFile = null;
  function fileChosen(f) {
    leaveFile = null; showErr('sx-l-err', '');
    var name = $('sx-l-file-name'), hint = $('sx-l-file-hint');
    var eviCfg = (window._portalSettings && window._portalSettings.evidence) || {};
    var maxMB = Number(eviCfg.maxMB || 5);
    var types = (eviCfg.types || ['pdf', 'jpg', 'png']).join(', ').toUpperCase();
    if (!f) { name.textContent = 'Upload certificate'; hint.textContent = 'Visible only to your class advisor · ' + types + ', up to ' + maxMB + ' MB'; return; }
    if (f.size > maxMB * 1024 * 1024) { $('sx-l-file').value = ''; name.textContent = 'Upload certificate'; showErr('sx-l-err', 'The file must be ' + maxMB + ' MB or smaller.'); return; }
    leaveFile = f; name.textContent = f.name; hint.textContent = Math.max(1, Math.round(f.size / 1024)) + ' KB · click to choose another';
  }

  function toggleExisting(on) {
    $('sx-o-existing-wrap').hidden = !on;
    if (on && !O.events) {
      SX.get('/api/od/events').then(function (r) {
        O.events = r.events || r.data || (Array.isArray(r) ? r : []);
        var sel = $('sx-o-existing');
        sel.innerHTML = '<option value="">Select an event…</option>' + O.events.map(function (ev) { return '<option value="' + esc(ev._id) + '">' + esc(ev.name) + (ev.startDate ? ' · ' + esc(SX.shortDate(ev.startDate)) : '') + '</option>'; }).join('');
      }).catch(function (e) { $('sx-o-existing').innerHTML = '<option value="">' + esc(e.message || 'Could not load events') + '</option>'; });
    }
    if (!on) { $('sx-o-title').readOnly = false; O.eventId = ''; }
  }
  function pickEvent(id) {
    var ev = (O.events || []).filter(function (x) { return String(x._id) === String(id); })[0];
    O.eventId = ev ? ev._id : '';
    if (!ev) return;
    $('sx-o-title').value = ev.name || ''; $('sx-o-title').readOnly = true;
    if (ev.startDate) $('sx-o-from').value = ev.startDate;
    if (ev.endDate) $('sx-o-to').value = ev.endDate;
    updateOdDur();
  }

  // ── Leave: tiles, route, history ────────────────────────────────────────────────────────────────
  function tile(icon, cls, label, value, extra) { return '<div class="tile"><i class="ti ' + (cls || '') + '">' + icon + '</i><div><small>' + esc(label) + '</small><b>' + value + '</b>' + (extra ? '<p>' + extra + '</p>' : '') + '</div></div>'; }
  function renderLeaveTiles() {
    var el = $('sx-l-tiles'); if (!el) return;
    var s = (L.data && L.data.stats) || { approvedDays: 0, pending: 0 };
    var a = L.advisor, name = a && a.advisor ? (a.advisor.name || a.advisor.fullName || 'Class advisor') : null;
    var advCls = a ? ((a.className || '') + (a.advisor && a.advisor.designation ? ' — ' + a.advisor.designation : '')) : '';
    el.innerHTML = '<div class="tile hero"><i class="ti">' + ICON.spark + '</i><div><small>Class advisor</small><b style="font-size:18px">' + (name ? esc(name) : (a ? 'No class advisor assigned' : (window.MusterSkeleton ? window.MusterSkeleton.inline('140px') : 'Loading…'))) + '</b><p>' + esc(advCls) + '</p></div></div>' +
      tile(ICON.ok, '', 'Leaves approved', esc(SX.plural(s.approvedDays, 'Day'))) + tile(ICON.hour, 'am', 'Pending requests', esc(s.pending));
  }
  function stepsFor(r) {
    var done = r.status === 'Approved' || r.status === 'Rejected' || r.status === 'Returned';
    return { advisor: r.advisorName || 'Class advisor', decision: done };
  }
  function renderRoute() {
    var el = $('sx-l-route'); if (!el) return;
    if (L.err && !L.data) { el.innerHTML = SX.errorState(L.err, 'l-retry'); return; }
    if (!L.data) { el.innerHTML = SX.loading('Loading…'); return; }
    var pending = (L.data.requests || []).filter(function (r) { return r.status === 'Pending'; });
    if (!pending.length) { el.innerHTML = '<div class="emp" style="padding:22px 12px 6px"><i>' + ICON.hour + '</i><b style="color:var(--td)">No pending leave requests</b>Your active requests appear here with live progress.</div>'; return; }
    el.innerHTML = pending.map(function (r) {
      return '<div data-req="' + esc(r.requestId) + '"><p class="rnote">' + esc(r.requestId) + ' · ' + esc(dayRange(r)) + '</p><div class="route"><div class="st done"><i>✓</i>You<small>Apply</small></div><div class="st cur"><i>2</i>Class advisor<small>' + esc(r.advisorName || 'Class advisor') + '</small></div><div class="st"><i>3</i>Decision<small>Leave marked</small></div></div></div>';
    }).join('');
  }
  function pillFor(status) {
    if (status === 'Approved') return '<span class="ok">Approved</span>';
    if (status === 'Rejected') return '<span class="rj">Rejected</span>';
    if (status === 'Cancelled') return '<span class="wdp">Cancelled</span>';
    if (status === 'Returned') return '<span class="pd">Returned</span>';
    return '<span class="pd">Pending</span>';
  }
  function mini(done, total, cls) { var o = ''; for (var i = 0; i < total; i++) o += '<i' + (i < done ? '' : ' class="o"') + '></i>'; return '<div class="mini' + (cls ? ' ' + cls : '') + '">' + o + '</div>'; }
  function renderLeaveHist() {
    var el = $('sx-l-hist'); if (!el) return;
    if (L.err && !L.data) { el.innerHTML = SX.errorState(L.err, 'l-retry'); return; }
    if (!L.data) { el.innerHTML = SX.loading('Loading history…'); return; }
    var list = L.data.requests || [];
    if (!list.length) { el.innerHTML = SX.emptyState('No leave requests yet', 'Requests you apply for will be listed here.'); return; }
    var cols = 'style="grid-template-columns:1.2fr 1.3fr 1.7fr .5fr 1.3fr 1.5fr 56px"';
    el.innerHTML = '<div class="th" role="row"><span>Request</span><span>Category</span><span>Dates / coverage</span><span>Days</span><span>Status</span><span>Advisor remarks</span><span>Action</span></div>' +
      list.map(function (r) {
        var doneN = r.status === 'Pending' ? 1 : r.status === 'Cancelled' ? 1 : 3;
        return '<div class="tr" role="row" data-req="' + esc(r.requestId) + '" ' + cols + '><div><code>' + esc(r.requestId) + '</code><small>Applied ' + esc(SX.dmy(String(r.createdAt || '').slice(0, 10))) + '</small></div>' +
          '<div><b>' + esc(r.category === 'Permission' ? 'Permission' : (r.leaveCategory || 'Leave')) + '</b><small>“' + esc(String(r.reason || '').slice(0, 60)) + '”</small></div>' +
          '<div>' + esc(dayRange(r)) + '<br><span class="pl">' + esc(coverText(r)) + '</span></div><div><b>' + esc(r.daysCount) + '</b></div>' +
          '<div>' + pillFor(r.status) + mini(doneN, 3) + '</div><div><small style="color:var(--td)">' + esc(r.advisorRemarks || r.reviewRemarks || '—') + '</small></div>' +
          '<div style="color:var(--tmu)">' + (r.status === 'Pending' ? '<button type="button" class="bt" style="height:32px;padding:0 10px;font-size:12px" data-sx="l-cancel" data-id="' + esc(r._id) + '">Cancel</button>' : '—') + '</div></div>';
      }).join('');
  }
  /** On a phone student.mobile.js draws the same requests as cards, with the same data-sx actions. */
  function phone() {
    if (!SX.phone) return false;
    SX.phone.requests({ leave: L, od: O, focus: focusReq, stepTitle: stepTitle, stepSub: stepSub, stopEdit: resetOdForm });
    return true;
  }
  function renderLeave() { if (phone()) return; renderLeaveTiles(); renderRoute(); renderLeaveHist(); }

  function busyBtn(key, on) { var b = root && root.querySelector('[data-sx="' + key + '"]'); if (b) { b.classList.toggle('is-busy', !!on); b.disabled = !!on; } }
  function loadLeave(btnKey) {
    if (L.busy) return Promise.resolve();
    L.busy = true; if (btnKey) busyBtn(btnKey, true);
    var adv = L.advisor ? Promise.resolve() : SX.get('/api/leave/advisor-info').then(function (a) { L.advisor = a; }).catch(function () { L.advisor = { className: '', advisor: null }; });
    return Promise.all([SX.get('/api/student-leave/me').then(function (d) {
      L.data = d; L.err = '';
      var n = d.config && d.config.periodsPerDay;
      if (n && n !== L.periodsPerDay) {
        // the period pickers were built with the default; rebuild them with the configured number of periods
        L.periodsPerDay = n;
        ['lper', 'oper'].forEach(function (name) {
          var old = $(name + '-wrap'); if (!old) return;
          var hidden = old.hidden, tmp = document.createElement('div'); tmp.innerHTML = periodChips(name, n);
          old.replaceWith(tmp.firstChild); $(name + '-wrap').hidden = hidden;
        });
      }
    }).catch(function (e) { L.err = e.message || 'Could not load your leave requests.'; }), adv]).then(function () {
      L.busy = false; if (btnKey) busyBtn(btnKey, false); renderLeave(); afterRender();
    });
  }

  // Class reps may name a classmate who can mark Rep Share attendance for them on the leave/OD dates only.
  function subField(k) {
    return '<div class="fld" id="sx-' + k + '-subwrap" hidden><label class="lb2" for="sx-' + k + '-sub">Substitute class rep <span style="text-transform:none;letter-spacing:0;font-weight:500">(optional)</span></label>' +
      '<select class="fi" id="sx-' + k + '-sub"><option value="">No substitute</option></select>' +
      '<p class="cnt" style="text-align:left">They can mark class attendance for you only on the days this request is approved.</p></div>';
  }
  var subLoaded = false;
  function loadSubOptions() {
    if (subLoaded) return; subLoaded = true;
    SX.get('/api/student-leave/substitute-options').then(function (d) {
      if (!d || !d.isRep) return;
      ['l', 'o'].forEach(function (k) {
        var sel = $('sx-' + k + '-sub'), wrap = $('sx-' + k + '-subwrap'); if (!sel || !wrap) return;
        d.classmates.forEach(function (s) { var o = document.createElement('option'); o.value = s._id; o.textContent = s.name + ' · ' + String(s.regNo || '').slice(-3); sel.appendChild(o); });
        wrap.hidden = false;
      });
    }).catch(function () { subLoaded = false; });
  }
  function subValue(k) { var s = $('sx-' + k + '-sub'); return s && s.value ? s.value : ''; }

  function submitLeave() {
    if (L.saving) return;
    var cov = radio('lcv'), cat = radio('lcat'), from = val('sx-l-from'), to = val('sx-l-to'), reason = val('sx-l-reason').trim(), periods = picked('lper');
    showErr('sx-l-err', '');
    if (!from || !to) return showErr('sx-l-err', 'Choose the from and to dates.');
    if (daysBetween(from, to) < 1) return showErr('sx-l-err', 'The to date is before the from date.');
    if (cov === 'periods' && !periods.length) return showErr('sx-l-err', 'Pick the periods you will miss.');
    if (!reason) return showErr('sx-l-err', 'Please give a reason for the leave.');
    var btn = $('sx-l-submit'); L.saving = true;
    withBtn(btn, { busy: 'Submitting…', done: 'Submitted' }, function () {
      var up = leaveFile ? (function () { var fd = new FormData(); fd.append('file', leaveFile); fd.append('requestType', 'leave'); return SX.upload('/api/files', fd).then(function (r) { return r.file && r.file.driveFileId; }); })() : Promise.resolve(null);
      return up.then(function (fileId) {
        var body = { category: cat, fromDate: from, toDate: to, coverage: cov, periods: cov === 'periods' ? periods : [], reason: reason };
        if (subValue('l')) body.substituteRepId = subValue('l');
        if (fileId) body.certificateDriveId = fileId;
        if (cat === 'Medical' && !fileId && $('sx-l-tofollow').checked) body.certificateToFollow = true;
        return SX.request('POST', '/api/student-leave', body);
      }).then(function (res) {
        $('sx-l-reason').value = ''; $('sx-l-cnt').textContent = '0 / 300'; $('sx-l-file').value = ''; fileChosen(null); $('sx-l-tofollow').checked = false;
        if (SX.phone) SX.phone.sent('leave');
        return loadLeave().then(function () { return res; });
      });
    }).catch(function (e) {
      showErr('sx-l-err', (e && e.message) || 'Could not submit the request.');
      if (typeof dbToast === 'function') dbToast('Your leave request wasn’t submitted', 'error', e);
    }).then(function () { L.saving = false; });
  }

  // ── OD: tiles, workflows, records ───────────────────────────────────────────────────────────────
  function renderOdTiles() {
    var el = $('sx-o-tiles'); if (!el) return;
    var s = (O.data && O.data.stats) || { approvedDays: 0, pending: 0, awaitingOutcome: 0, active: 0, participation: { total: 0, certificates: 0, verified: 0, pct: 0 } };
    var p = s.participation;
    el.innerHTML = '<div class="tile"><div class="ringw" style="--p:' + esc(p.pct) + '"><span>' + esc(p.pct) + '%</span></div><div><small>Participation record</small><b style="font-size:15px">Total ' + esc(p.total) + ' · Certificates ' + esc(p.certificates) + ' · Verified ' + esc(p.verified) + '</b></div></div>' +
      '<div class="tile"><div class="ringw" style="--p:100"><span>100%</span></div><div><small>Current attendance</small><b style="font-size:15px">Locked as Present on OD</b></div></div>' +
      tile(ICON.ok, '', 'Approved OD days', esc(SX.plural(s.approvedDays, 'Day'))) +
      tile(ICON.hour, 'am', 'Pending approvals', esc(s.pending), 'Awaiting outcome ' + esc(s.awaitingOutcome));
    var a = $('sx-o-active'); if (a) a.textContent = s.active + ' Active';
  }

  function stepTitle(s, tl) {
    var names = { mentor: 'Mentor', advisor: 'Advisor', hod: 'HoD', principal: 'Principal' };
    if (s.key === 'apply') return 'Applied';
    if (s.key === 'outcome') return 'Outcome';
    var n = names[s.key] || s.key;
    return s.state === 'done' ? n + ' approved' : s.state === 'rejected' ? n + ' rejected' : s.state === 'returned' ? n + ' returned it' : n;
  }
  function stepSub(s, r, tz) {
    if (s.key === 'apply') return 'You · ' + SX.stamp(s.at, tz);
    if (s.key === 'outcome') {
      if (s.hint === 'verified') return 'Certificate verified' + (s.verifiedBy ? ' · ' + s.verifiedBy : '') + (s.verifiedAt ? ' · ' + SX.stamp(s.verifiedAt, tz) : '');
      if (s.hint === 'under_verification') return 'Certificate uploaded · ' + SX.stamp(s.at, tz) + ' · waiting for verification';
      if (s.hint === 'needs_correction') return 'The certificate was sent back. Upload a new one';
      if (s.hint === 'upload') return 'Upload your participation certificate';
      return 'Upload your certificate after the event';
    }
    if (s.state === 'done') return (s.actor || '') + ' · ' + SX.stamp(s.at, tz).replace(/ \d{4}/, '');
    if (s.state === 'rejected' || s.state === 'returned') return (s.actor || '') + (s.at ? ' · ' + SX.stamp(s.at, tz).replace(/ \d{4}/, '') : '');
    if (s.state === 'current') return (s.expected || '') + (s.at ? ' · waiting since ' + SX.timeOnly(s.at, tz) : '');
    return s.key === 'hod' ? 'Final approval' : (s.expected || '');
  }
  function flowHtml(r) {
    var tl = r.timeline, tz = 'Asia/Kolkata', ev = r.eventDetails || {};
    var wd = O.withdrawn[r._id];
    var pillCls = { waiting_mentor: 'wait', waiting_advisor: 'wait', waiting_hod: 'wait', approved: 'ver', certificate_due: 'due', under_verification: 'ver', completed: 'ver', returned: 'wait', rejected: 'wd', withdrawn: 'wd' }[tl.phase] || 'wait';
    var phase = wd ? 'Withdrawn' : tl.phaseLabel;
    var selLabel = r.eventId ? 'Registered event' : 'Custom event';
    var meta = [ev.type, ev.subType, (ev.level || '').replace('Inter-Collegiate', 'Inter-college'), ev.mode, selLabel, dayRange(r), coverText(r)].filter(Boolean).join(' · ');
    var orgLoc = [ev.organizer, ev.hostCollege, ev.venue, ev.city].filter(Boolean).join(' · ');
    var out = '<article class="req' + (O.flash === r.requestId ? ' sx-flash' : '') + '" aria-label="' + esc(r.requestId) + '" data-req="' + esc(r.requestId) + '"><div class="rqh"><div><code>' + esc(r.requestId) + '</code><b>' + esc(ev.name) + '</b><small>' + esc(meta) + '</small>' + (orgLoc ? '<small style="display:block;margin-top:2px;color:var(--tmu)">' + esc(orgLoc) + '</small>' : '') + '</div><span class="stp ' + (wd ? 'wd' : pillCls) + '">' + esc(phase) + '</span></div>';
    if (wd || tl.phase === 'withdrawn') {
      out += '<p class="wdn">You withdrew this request' + (tl.withdrawn && tl.withdrawn.at ? ' on ' + esc(SX.stamp(tl.withdrawn.at, tz)) : '') + '. Your mentor was notified.</p></article>';
      return out;
    }
    out += '<ol class="tl">' + tl.steps.map(function (s, i) {
      var cls = s.state === 'done' ? ' class="dn"' : s.state === 'current' ? ' class="cur"' : '';
      var inner = '<b>' + esc(stepTitle(s, tl)) + '</b><small>' + esc(stepSub(s, r, tz)) + '</small>';
      if (s.remark && (s.state === 'done' || s.state === 'rejected' || s.state === 'returned' || s.hint === 'needs_correction')) inner += '<p class="rmk">“' + esc(s.remark) + '”</p>';
      if (s.key === 'outcome') {
        if (s.file && s.file.name) inner += '<span class="fil">' + ICON.file + esc(s.file.name) + '</span>';
        if (tl.canUpload) {
          inner += '<div class="up"><i>' + ICON.up2 + '</i><div><b>Participation certificate</b>PDF or image, up to 5 MB</div>' +
            '<button class="bt" type="button" data-sx="o-pick" data-id="' + esc(r._id) + '"' + (O.upBusy[r._id] ? ' disabled' : '') + '>' + (O.upBusy[r._id] ? 'Uploading…' : 'Upload') + '</button>' +
            '<input type="file" class="sx-sr" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/*" data-file-for="' + esc(r._id) + '" tabindex="-1" aria-label="Choose the participation certificate"></div>' +
            (O.upErr[r._id] ? '<p class="sx-err" role="alert">' + esc(O.upErr[r._id]) + '</p>' : '');
        }
      }
      return '<li' + cls + '><i>' + (s.state === 'done' ? '✓' : (i + 1)) + '</i><div>' + inner + '</div></li>';
    }).join('') + '</ol>';
    if (tl.canEdit || tl.canWithdraw) {
      if (O.confirm === r._id) {
        out += '<div class="ra cf" role="alert"><p><b>Withdraw this request?</b> Your mentor will be told, and you would need to apply again for this event.</p><button class="bt" type="button" data-sx="o-keep">Keep it</button><button class="bt dgf" type="button" data-sx="o-withdraw" data-id="' + esc(r._id) + '"' + (O.busyWd ? ' disabled' : '') + '>' + (O.busyWd ? 'Withdrawing…' : 'Withdraw') + '</button></div>';
      } else {
        out += '<div class="ra"><p>You can edit or withdraw this request until your mentor responds.</p><button class="bt" type="button" data-sx="o-edit" data-id="' + esc(r._id) + '">' + ICON.edit + 'Edit</button><button class="bt dg" type="button" data-sx="o-ask" data-id="' + esc(r._id) + '">' + ICON.undo + 'Withdraw</button></div>';
      }
      if (O.wdErr && O.confirm === r._id) out += '<p class="sx-err" role="alert">' + esc(O.wdErr) + '</p>';
    }
    return out + '</article>';
  }

  function renderFlows() {
    if (phone()) return;
    var el = $('sx-o-flows'); if (!el) return;
    if (O.err && !O.data) { el.innerHTML = SX.errorState(O.err, 'o-retry'); return; }
    if (!O.data) { el.innerHTML = SX.loading('Loading…'); return; }
    var reqs = (O.data.requests || []).filter(function (r) { return (r.timeline && r.timeline.active) || O.withdrawn[r._id]; });
    el.innerHTML = reqs.length ? reqs.map(flowHtml).join('') : '<div class="emp" style="padding:22px 12px 6px"><i>' + ICON.hour + '</i><b style="color:var(--td)">No active OD requests</b>Your active requests appear here with live progress.</div>';
  }
  function odPill(r) {
    var p = r.timeline.phase;
    if (O.withdrawn[r._id] || p === 'withdrawn') return '<span class="wdp">Withdrawn</span>';
    if (p === 'waiting_mentor') return '<span class="pd">With mentor</span>';
    if (p === 'waiting_advisor') return '<span class="pd">With advisor</span>';
    if (p === 'waiting_hod') return '<span class="pd">With HoD</span>';
    if (p === 'certificate_due') return '<span class="pv">Certificate due</span>';
    if (p === 'under_verification') return '<span class="pv">Verifying</span>';
    if (p === 'completed') return '<span class="ok">Completed</span>';
    if (p === 'rejected') return '<span class="rj">Rejected</span>';
    if (p === 'returned') return '<span class="pd">Returned</span>';
    return '<span class="ok">Approved</span>';
  }
  function renderOdHist() {
    var el = $('sx-o-hist'); if (!el) return;
    if (O.err && !O.data) { el.innerHTML = SX.errorState(O.err, 'o-retry'); return; }
    if (!O.data) { el.innerHTML = SX.loading('Loading records…'); return; }
    var list = O.data.requests || [];
    if (!list.length) { el.innerHTML = SX.emptyState('No OD records yet', 'Your on-duty requests will be listed here.'); return; }
    var cols = 'style="grid-template-columns:1.2fr 1.2fr 1.7fr 1.5fr 1.1fr 1.2fr 56px"';
    el.innerHTML = '<div class="th" role="row" ' + cols + '><span>Request</span><span>Applied on</span><span>Event &amp; category</span><span>Dates &amp; coverage</span><span>Mentor</span><span>Status</span><span>Actions</span></div>' +
      list.map(function (r) {
        var ev = r.eventDetails || {};
        return '<div class="tr' + (O.flash === r.requestId ? ' sx-flash' : '') + '" role="row" data-req="' + esc(r.requestId) + '" ' + cols + '><div><code>' + esc(r.requestId) + '</code></div><div>' + esc(SX.dmy(SX.ymdOf ? SX.ymdOf(r.createdAt) : String(r.createdAt || '').slice(0, 10))) + '<small>' + esc(SX.timeOnly(r.createdAt)) + '</small></div>' +
          '<div><b>' + esc(ev.name) + '</b><small>' + esc([ev.type, ev.subType, (ev.level || '').replace('Inter-Collegiate', 'Inter-college'), r.eventId ? 'Registered' : 'Custom'].filter(Boolean).join(' · ')) + '</small></div><div>' + esc(dayRange(r)) + '<br><span class="pl">' + esc(coverText(r)) + '</span></div><div>' + esc(r.mentorName || '—') + '</div>' +
          '<div>' + odPill(r) + mini(r.timeline.doneCount, r.timeline.totalSteps, 'm5') + '</div><div style="color:var(--tmu)">—</div></div>';
      }).join('');
  }
  function renderOd() { if (phone()) return; renderOdTiles(); renderFlows(); renderOdHist(); }

  // Group OD: a teacher chose this student as team head. The popup to fill in is in student.page.js.
  var invites = [];
  function inviteHtml(v) {
    var open = v.status === 'invited', by = '<b>' + esc(v.facultyName || 'Your teacher') + '</b>', n = (v.members || []).length;
    return '<section class="sx-inv' + (open ? ' is-open' : '') + '" data-id="' + esc(v.inviteId) + '"><i class="ti2">' + (open ? ICON.team : ICON.hour) + '</i><div><h2>Group on-duty: ' + esc((v.eventDetails && v.eventDetails.name) || 'Event') + '</h2>' +
      (open ? '<p>' + by + ' chose you as team head. Add your team and the event dates, then send it back.</p>' + (v.notes ? '<p class="sx-inv-q">' + esc(v.notes) + '</p>' : '')
        : '<p>Sent to ' + by + (n ? ' with ' + n + ' team member' + (n === 1 ? '' : 's') : '') + '. Your teacher files the request for the team.</p>') + '</div>' +
      (open ? '<button type="button" class="bt" data-sx="o-invite" data-id="' + esc(v.inviteId) + '">Add team and send</button>' : '') + '</section>';
  }
  function loadInvites() {
    return SX.get('/api/od/group-invites/my-invites').then(function (d) {
      var waiting = (d.invites || []).filter(function (v) { return v.status === 'invited'; });
      invites = waiting.concat((d.invites || []).filter(function (v) { return v.status !== 'invited'; }));
      var n = waiting.length, count = $('sx-o-inv-n');
      count.hidden = !n; count.innerHTML = n + '<span class="sx-sr"> invitation' + (n === 1 ? '' : 's') + '</span>';
      $('sx-o-invites').innerHTML = invites.map(inviteHtml).join('');
    }).catch(function (e) { console.warn('[Student] Group invite fetch error:', e.message); });
  }

  function loadOd(btnKey) {
    if (O.busy) return Promise.resolve();
    O.busy = true; if (btnKey) busyBtn(btnKey, true);
    loadInvites();
    return SX.get('/api/od/me').then(function (d) { O.data = d; O.err = ''; }).catch(function (e) { O.err = e.message || 'Could not load your OD requests.'; })
      .then(function () { O.busy = false; if (btnKey) busyBtn(btnKey, false); renderOd(); afterRender(); });
  }
  function loadMentors() {
    if (O.mentors) return;
    SX.get('/api/od/mentors').then(function (r) {
      O.mentors = r.teachers || [];
      var sel = $('sx-o-mentor'); if (!sel) return;
      var keep = sel.getAttribute('data-want') || '';
      sel.innerHTML = '<option value="">Select mentor teacher…</option>' + O.mentors.map(function (t) { return '<option value="' + esc(t.trackId) + '">' + esc(t.fullName || t.name) + (t.designation ? ' — ' + esc(t.designation) : '') + '</option>'; }).join('');
      if (keep) sel.value = keep;
    }).catch(function (e) { var sel = $('sx-o-mentor'); if (sel) sel.innerHTML = '<option value="">' + esc(e.message || 'Could not load mentors') + '</option>'; });
  }

  function evidenceFrom(text) {
    var t = String(text || '').trim();
    if (!t) return [];
    if (/^https:\/\/(?:[a-z0-9-]+\.)*(drive|docs)\.google\.com\//i.test(t)) return [{ webViewLink: t, type: 'event_proof' }];
    if (DRIVE_ID.test(t)) return [{ driveFileId: t, type: 'event_proof' }];
    return null;
  }
  function submitOd() {
    if (O.saving) return;
    showErr('sx-o-err', '');
    var cov = radio('ocv'), title = val('sx-o-title').trim(), from = val('sx-o-from'), to = val('sx-o-to'), mentor = val('sx-o-mentor'), level = radio('olev'), periods = picked('oper');
    if (!title) return showErr('sx-o-err', 'Enter the event title.');
    if (!from || !to || daysBetween(from, to) < 1) return showErr('sx-o-err', 'Check the from and to dates.');
    if (!mentor) return showErr('sx-o-err', 'Choose your faculty mentor.');
    if (cov === 'periods' && !periods.length) return showErr('sx-o-err', 'Pick the periods the OD covers.');
    if (level === 'Inter-Collegiate' && (!val('sx-o-host').trim() || !val('sx-o-city').trim())) return showErr('sx-o-err', 'Enter the host college and city for an inter-college event.');
    var evidence = evidenceFrom(val('sx-o-link'));
    if (evidence === null) return showErr('sx-o-err', 'Evidence must be a Google Drive link or file ID.');
    var body = {
      eventName: title, type: radio('ocat'), subType: radio('osub'), level: level, hostCollege: val('sx-o-host').trim(), city: val('sx-o-city').trim(),
      startDate: from, endDate: to, description: val('sx-o-purpose').trim(), mentorTrackId: mentor, coverage: cov, periods: cov === 'periods' ? periods : [], evidence: evidence
    };
    if (O.eventId && !O.editing) body.eventId = O.eventId;
    if (subValue('o') && !O.editing) body.substituteRepId = subValue('o');
    var editing = O.editing;
    var btn = $('sx-o-submit'); O.saving = true;
    withBtn(btn, {
      busy: editing ? 'Saving…' : 'Submitting…',
      done: editing ? 'Saved' : 'Submitted',
      onDone: function () {
        var subSpan = $('sx-o-submit') && $('sx-o-submit').querySelector('span');
        if (subSpan) subSpan.textContent = O.editing ? 'Save changes' : 'Submit OD application';
      }
    }, function () {
      return SX.request(editing ? 'PUT' : 'POST', editing ? '/api/od/' + encodeURIComponent(editing) : '/api/od', body).then(function (res) {
        resetOdForm();
        if (SX.phone) SX.phone.sent('od');
        return loadOd().then(function () { return res; });
      });
    }).catch(function (e) {
      showErr('sx-o-err', (e && e.message) || 'Could not save the request.');
      if (typeof dbToast === 'function') dbToast('Something went wrong while submitting your OD request', 'error', e);
      if (e && e.status === 409) loadOd();
    }).then(function () { O.saving = false; });
  }
  function resetOdForm() {
    O.editing = ''; O.eventId = '';
    $('sx-o-form').reset();
    $('sx-o-title').readOnly = false; $('sx-o-existing-wrap').hidden = true; $('sx-o-host-wrap').hidden = true;
    $('sx-o-from').value = today(); $('sx-o-to').value = today();
    $('sx-o-editing').hidden = true; $('sx-o-cancel-edit').hidden = true;
    var subSpan = $('sx-o-submit') && $('sx-o-submit').querySelector('span');
    if (subSpan) subSpan.textContent = 'Submit OD application';
    syncCoverage('ocv', 'oper', 'sx-o-from', 'sx-o-to'); updateOdDur();
  }
  function startEdit(id) {
    var r = (O.data.requests || []).filter(function (x) { return x._id === id; })[0]; if (!r) return;
    var ev = r.eventDetails || {};
    var set = function (n, v) { var e = root.querySelector('input[name="' + n + '"][value="' + String(v).replace(/"/g, '') + '"]'); if (e) { e.checked = true; } };
    O.editing = r._id; O.eventId = '';
    set('ocat', ev.type); set('osub', ev.subType); set('olev', ev.level); set('ocv', r.coverage); set('oev', 'new');
    $('sx-o-existing-wrap').hidden = true; $('sx-o-title').readOnly = false;
    $('sx-o-title').value = ev.name || ''; $('sx-o-host').value = ev.hostCollege || ''; $('sx-o-city').value = ev.city || '';
    $('sx-o-host-wrap').hidden = ev.level !== 'Inter-Collegiate';
    $('sx-o-from').value = (r.dates || [])[0] || ev.startDate || ''; $('sx-o-to').value = (r.dates || []).slice(-1)[0] || ev.endDate || '';
    $('sx-o-purpose').value = ev.description || '';
    var first = (r.evidenceAtRequest || [])[0]; $('sx-o-link').value = first ? (first.webViewLink || first.driveFileId || '') : '';
    root.querySelectorAll('input[name="oper"]').forEach(function (c) { c.checked = (r.periods || []).indexOf(Number(c.value)) >= 0; });
    var sel = $('sx-o-mentor'); sel.setAttribute('data-want', r.mentorTrackId || ''); if (sel.querySelector('option[value="' + r.mentorTrackId + '"]')) sel.value = r.mentorTrackId;
    syncCoverage('ocv', 'oper', 'sx-o-from', 'sx-o-to'); updateOdDur();
    var note = $('sx-o-editing'); note.hidden = false; note.textContent = 'Editing ' + r.requestId + '. Your mentor has not responded yet, so you can still change it.';
    $('sx-o-cancel-edit').hidden = false; $('sx-o-submit').querySelector('span').textContent = 'Save changes';
    showErr('sx-o-err', '');
    if (SX.phone) { SX.phone.form('od'); return; }
    var card = $('od-apply'); if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('sx-o-title').focus();
  }

  function uploadCertificate(id, file) {
    var r = (O.data.requests || []).filter(function (x) { return x._id === id; })[0]; if (!r || !file) return;
    O.upErr[id] = '';
    if (file.size > 5 * 1024 * 1024) { O.upErr[id] = 'The certificate must be 5 MB or smaller.'; renderFlows(); return; }
    var pickBtn = root ? root.querySelector('[data-sx="o-pick"][data-id="' + id + '"]') : null;
    O.upBusy[id] = true;
    var fd = new FormData(); fd.append('file', file);
    withBtn(pickBtn, {
      busy: 'Uploading…',
      done: 'Uploaded',
      doneMs: 700,
      onDone: function () { loadOd(); }
    }, function () {
      return SX.upload('/api/od/' + encodeURIComponent(r.requestId) + '/outcome', fd);
    }).catch(function (e) {
      O.upErr[id] = (e && e.message) || 'Upload failed. Please try again.';
      if (typeof dbToast === 'function') dbToast('Something went wrong while uploading the certificate. Check it and', 'error', e);
    }).then(function () { delete O.upBusy[id]; });
  }
  function withdraw(id, btn) {
    var r = (O.data.requests || []).filter(function (x) { return x._id === id; })[0]; if (!r) return;
    O.busyWd = true; O.wdErr = '';
    withBtn(btn, {
      busy: 'Withdrawing…',
      done: 'Withdrawn',
      doneMs: 700,
      onDone: function () { loadOd(); }
    }, function () {
      return SX.request('POST', '/api/od/' + encodeURIComponent(r.requestId) + '/cancel', { reason: 'Withdrawn by student' }).then(function (res) {
        O.withdrawn[id] = true; O.confirm = '';
        return res;
      });
    }).catch(function (e) {
      O.wdErr = (e && e.message) || 'Could not withdraw the request.';
      if (typeof dbToast === 'function') dbToast('Unable to withdraw your OD request right now', 'error', e);
    }).then(function () { O.busyWd = false; });
  }

  // ── actions ─────────────────────────────────────────────────────────────────────────────────────
  var actions = {
    'l-retry': function () { L.err = ''; loadLeave(); },
    'o-retry': function () { O.err = ''; loadOd(); },
    'l-refresh-route': function () { loadLeave('l-refresh-route'); },
    'l-refresh-hist': function () { loadLeave('l-refresh-hist'); },
    'o-refresh': function () { loadOd('o-refresh'); },
    'o-cancel-edit': function () { resetOdForm(); },
    'o-invite': function (t) { window.openStudentGroupODModal(invites.filter(function (v) { return v.inviteId === t.getAttribute('data-id'); })[0]); },
    'o-edit': function (t) { startEdit(t.getAttribute('data-id')); },
    'o-ask': function (t) { O.confirm = t.getAttribute('data-id'); O.wdErr = ''; renderFlows(); var b = root.querySelector('[data-sx="o-keep"]'); if (b) b.focus(); },
    'o-keep': function () { O.confirm = ''; O.wdErr = ''; renderFlows(); },
    'o-withdraw': function (t) { withdraw(t.getAttribute('data-id'), t); },
    'o-pick': function (t) { var inp = root.querySelector('input[data-file-for="' + t.getAttribute('data-id') + '"]'); if (inp) inp.click(); },
    'l-cancel': function (t) {
      var id = t.getAttribute('data-id');
      withBtn(t, {
        busy: 'Cancelling…',
        done: 'Cancelled',
        doneMs: 700,
        onDone: function () { loadLeave(); }
      }, function () {
        return SX.request('POST', '/api/student-leave/' + encodeURIComponent(id) + '/cancel', { reason: 'Cancelled by student' });
      }).catch(function (_dbErr) {
        if (typeof dbToast === 'function') dbToast('Unable to cancel your leave request right now', 'error', _dbErr);
      });
    }
  };
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t && t.matches && t.matches('#sx-requests-root input[data-file-for]') && t.files && t.files[0]) { uploadCertificate(t.getAttribute('data-file-for'), t.files[0]); t.value = ''; }
  });

  // ── tab + deep link ─────────────────────────────────────────────────────────────────────────────
  function setTab(next, fromRadio) {
    tab = next;
    var m = $(next === 'od' ? 'm2' : 'm1'); if (m && !m.checked) m.checked = true;
    if (fromRadio && window.MusterRouter && window.MusterRouter.now()) window.MusterRouter.go({ legacyTab: next }); // URL plan 7d: /student/requests/od
    var lbl = document.getElementById('tb-page-label'); if (lbl) lbl.textContent = 'Leave & OD';
    if (next === 'od') { loadMentors(); if (!O.data && !O.busy) loadOd(); } else if (!L.data && !L.busy) loadLeave();
  }
  function afterRender() {
    if (!focusReq) return;
    var el = root.querySelector('[data-req="' + String(focusReq).replace(/"/g, '') + '"]');
    if (!el) return;
    O.flash = focusReq; focusReq = '';
    el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('sx-flash');
    setTimeout(function () { el.classList.remove('sx-flash'); O.flash = ''; }, 2600);
  }

  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('muster:settings-updated', function () {
      if (root) applyRequestPolicyAndLock();
    });
  }

  SX.requests = {
    loadInvites: loadInvites,
    show: function (which, focusId) {
      loadSubOptions();
      root = $('sx-requests-root');
      if (!built) build();
      applyRequestPolicyAndLock();
      focusReq = focusId || '';
      var kind = /^(?:TR-OD|ODR-)/i.test(focusReq) ? 'od' : /^(?:TR-(?:LEAVE|LEV)|SLV-)/i.test(focusReq) ? 'leave' : which;
      setTab(kind);
      // always refresh when the page is opened, so a request approved elsewhere shows its new step
      if (kind === 'od') { loadOd(); loadLeave(); } else { loadLeave(); loadOd(); }
    }
  };
})();
