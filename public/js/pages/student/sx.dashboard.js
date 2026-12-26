/**
 * public/js/pages/student/sx.dashboard.js
 * Dashboard: next class, today's classes (merged blocks with live status), attendance and requests tiles,
 * "Mark self-absent". Everything comes from GET /api/student/dashboard (the server decides every status
 * against its own IST clock); this file only draws it and re-fetches every 60 seconds.
 */
(function () {
  'use strict';
  var SX = window.StudentSx, SD = window.StudentDay;
  var esc = SX.esc;
  var root = null, data = null, loadError = '', timer = null, fetchedAt = 0, inflight = false;
  var ui = { open: false, sel: {}, reason: '', msg: '', err: '', busy: false, undoBusy: {} };

  var ICON = {
    cal: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"></rect><path d="M4 10h16M9 3v4M15 3v4"></path></svg>',
    userx: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="4"></circle><path d="M2 21v-1a6 6 0 0 1 6-6h2M16 15l5 5M21 15l-5 5"></path></svg>',
    person: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"></circle><path d="M4 21a8 8 0 0 1 16 0"></path></svg>',
    check: '<svg class="ck" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"></path></svg>',
    done: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M8 12l3 3 5-6"></path></svg>',
    hourglass: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12M6 21h12M7 3c0 5 5 6 5 9s-5 4-5 9M17 3c0 5-5 6-5 9s5 4 5 9"></path></svg>'
  };

  function blocksById() { var m = {}; (data.blocks || []).forEach(function (b) { m[b.id] = b; }); return m; }
  function markable() { return (data.blocks || []).filter(function (b) { return b.status === 'next' || b.status === 'upcoming'; }); }
  function pickedBlocks() { return markable().filter(function (b) { return ui.sel[b.id]; }); }
  function periodsOf(list) { return list.reduce(function (n, b) { return n + b.periodCount; }, 0); }

  // ── status presentation (the design's pills) ────────────────────────────────────────────────────
  function present(b) {
    switch (b.status) {
      case 'self_absent': return { cls: 'ab', pill: 'abs', text: 'Self-absent' };
      case 'absent_self': return { cls: 'ab', pill: 'abs', text: 'Absent · self-marked' };
      case 'present': return { cls: 'dn', pill: 'ok', text: 'Present' };
      case 'absent': return { cls: 'dn', pill: 'abs', text: 'Absent' };
      case 'partial': return { cls: 'dn', pill: 'nxt', text: 'Partly present' };
      case 'unmarked': return { cls: 'dn', pill: 'up', text: 'Not marked yet' };
      case 'live': return { cls: 'lv', pill: 'live', text: 'In progress' };
      case 'next': return { cls: 'nx', pill: 'nxt', text: 'Next · in ' + SD.dur(b.inMin) };
      case 'cancelled': return { cls: 'dn', pill: 'up', text: 'Cancelled' };
      default: return { cls: '', pill: 'up', text: 'Upcoming' };
    }
  }

  // ── pieces ──────────────────────────────────────────────────────────────────────────────────────
  function heroHtml() {
    var s = data.summary || {}, byId = blocksById(), now = data.now.nowMin;
    var head = function (extra) { return '<div class="hl"><small id="nx-h">Next class</small>' + (extra || '') + '</div>'; };
    var out = '';
    if (data.dayKind === 'holiday') out = head() + '<h3>No classes today</h3><p>' + esc(data.holidayReason || 'Holiday') + '</p>';
    else if (data.dayKind === 'no_class') out = head() + '<h3>We could not find your class</h3><p>Ask your class advisor to check your class assignment.</p>';
    else if (data.dayKind === 'no_timetable' || s.dayState === 'no_classes') out = head() + '<h3>No classes scheduled today</h3><p>Nothing is on your timetable for today.</p>';
    else if (s.dayState === 'upcoming' && byId[s.next]) {
      var n = byId[s.next];
      out = head('<span class="in">in ' + esc(SD.dur(n.inMin)) + '</span>') +
        '<h3>' + (n.hasName ? '<span>' + esc(n.code) + '</span>' : '') + esc(n.hasName ? n.name : n.code) + '</h3>' +
        '<p>' + esc(n.p) + ' · ' + esc(SD.fmt12(n.startMin)) + ' – ' + esc(SD.fmt12(n.endMin)) + ' · ' + esc(n.staff) + '</p>';
    } else if (s.dayState === 'rest_absent') out = head() + '<h3>No more classes for you today</h3><p>You marked yourself absent for the rest of the day.</p>';
    else if (s.dayState === 'last_class') out = head() + '<h3>This is your last class today</h3><p>Nothing else is scheduled after it.</p>';
    else out = head() + '<h3>All classes are done for today</h3><p>' + esc(s.doneCount + ' of ' + s.slotCount) + ' classes finished.</p>';
    var live = s.live && byId[s.live];
    if (live) {
      out += '<div class="nw"><i aria-hidden="true"></i><span>Now: <b>' + esc(live.code) + (live.hasName ? ' · ' + esc(live.name) : '') + '</b> · ends ' + esc(SD.fmt12(live.endMin)) + ' (' + esc(SD.dur(live.endMin - now)) + ' left)</span></div>';
    }
    return '<section class="hero" aria-labelledby="nx-h">' + out + '</section>';
  }

  function attendanceTile() {
    var a = data.tiles && data.tiles.attendance;
    if (!a) return '<a class="tile" href="/student/attendance"><div class="ringw" style="--p:0"><span>—</span></div><div><small>Attendance</small><b style="font-size:16px">Not available</b><p>Open the attendance page for details</p><span class="go2">View year graph →</span></div></a>';
    var pct = a.pct == null ? null : a.pct;
    var status = a.total === 0 ? 'No classes counted yet' : (a.eligible ? 'Eligible for exams' : 'Below the minimum');
    return '<a class="tile" href="/student/attendance"><div class="ringw" style="--p:' + (pct == null ? 0 : pct) + '"><span>' + (pct == null ? '—' : esc(pct) + '%') + '</span></div>' +
      '<div><small>Attendance</small><b style="font-size:16px">' + esc(status) + '</b><p>' + esc(a.present) + ' of ' + esc(a.total) + ' periods · min ' + esc(a.minAttendance) + '%</p><span class="go2">View year graph →</span></div></a>';
  }
  function requestsTile() {
    var r = (data.tiles && data.tiles.requests) || { inProgress: 0, text: 'Nothing in progress' };
    return '<a class="tile" href="/student/requests/od"><i class="ti">' + ICON.hourglass + '</i><div><small>Requests in progress</small><b>' + esc(r.inProgress) + '</b><p>' + esc(r.text) + '</p><span class="go2">Open Leave &amp; OD →</span></div></a>';
  }

  function panelHtml() {
    var picks = markable();
    var picked = pickedBlocks();
    var n = periodsOf(picked);
    var reasons = (data.config && data.config.reasons) || SD.SELF_ABSENT_REASONS;
    return '<div class="sap" id="sa-panel" role="region" aria-labelledby="sa-h">' +
      '<h3 id="sa-h">Mark yourself absent</h3><p>Pick the classes you’ll miss. You can only pick classes that haven’t started yet.</p>' +
      '<span class="lb2" id="sa-c">Classes</span><div class="pks" role="group" aria-labelledby="sa-c">' +
      picks.map(function (b) {
        var on = !!ui.sel[b.id];
        return '<button class="pk' + (on ? ' on' : '') + '" type="button" data-sx="pick" data-id="' + esc(b.id) + '" aria-pressed="' + on + '">' + ICON.check + '<b>' + esc(b.p) + '</b>' + esc(b.code) + ' · ' + esc(SD.fmt12(b.startMin)) + '</button>';
      }).join('') + '</div>' +
      '<span class="lb2" id="sa-r">Reason <span style="text-transform:none;letter-spacing:0;font-weight:500">(optional, shared with your staff)</span></span>' +
      '<div class="pks" role="group" aria-labelledby="sa-r">' + reasons.map(function (r) {
        var on = ui.reason === r;
        return '<button class="pk rs' + (on ? ' on' : '') + '" type="button" data-sx="reason" data-reason="' + esc(r) + '" aria-pressed="' + on + '">' + esc(r) + '</button>';
      }).join('') + '</div>' +
      (ui.err ? '<p class="sx-err" role="alert">' + esc(ui.err) + '</p>' : '') +
      '<div class="ft"><p>Your staff will see this before class. Missing the whole day? <a href="/student/requests/leave">Apply for leave</a> instead.</p>' +
      '<button class="bt" type="button" data-sx="toggle">Cancel</button>' +
      '<button class="bt dgf" type="button" data-sx="confirm"' + ((!picked.length || ui.busy) ? ' disabled' : '') + '>' + (ui.busy ? 'Saving…' : (n ? 'Mark absent for ' + n + ' periods' : 'Mark absent')) + '</button></div></div>';
  }

  function rowsHtml() {
    var breaks = {};
    (data.breaks || []).forEach(function (b) { breaks[b.beforeBlockId] = b; });
    return (data.blocks || []).map(function (b) {
      var out = '';
      var br = breaks[b.id];
      if (br) out += '<li class="brk"><b>' + esc(br.label) + '</b>' + esc(SD.fmt12(SD.toMin(br.start)) + ' – ' + SD.fmt12(SD.toMin(br.end))) + '</li>';
      var p = present(b);
      var aria = b.p + ', ' + b.code + ', ' + SD.fmt12(b.startMin) + ' to ' + SD.fmt12(b.endMin) + ', ' + b.staff + ', ' + p.text;
      out += '<li class="sl' + (p.cls ? ' ' + p.cls : '') + '" aria-label="' + esc(aria) + '">' +
        '<div class="tm"><b>' + esc(SD.fmt12(b.startMin)) + '</b><small>to ' + esc(SD.fmt12(b.endMin)) + '</small></div><span class="pp">' + esc(b.p) + '</span>' +
        '<div class="sj"><b>' + esc(b.code) + '</b>' + (b.lab ? '<span class="lab">Lab · ' + esc(b.periodCount) + ' periods</span>' : '') +
        '<small>' + (b.hasName ? '<span>' + esc(b.name) + '</span>' : '') + '<span>' + ICON.person + esc(b.staff || '—') + '</span></small></div>' +
        '<div class="stt">' + (b.canUndo ? '<button class="und" type="button" data-sx="undo" data-id="' + esc(b.id) + '"' + (ui.undoBusy[b.id] ? ' disabled' : '') + ' aria-label="Undo self-absent for ' + esc(b.p + ' ' + b.code) + '">' + (ui.undoBusy[b.id] ? 'Undoing…' : 'Undo') + '</button>' : '') +
        '<span class="pl ' + p.pill + '">' + esc(p.text) + '</span></div>' +
        (b.status === 'live' ? '<span class="pb" style="width:' + esc(b.progress) + '%"></span>' : '') + '</li>';
      return out;
    }).join('');
  }

  function render() {
    if (!root) return;
    // On a phone student.mobile.js draws the same data its own way, with the same data-sx actions
    if (SX.phone) { SX.phone.home(root, { data: data, error: loadError, ui: ui, markable: markable, picked: pickedBlocks, periodsOf: periodsOf, actions: actions }); return; }
    if (!data) { root.innerHTML = loadError ? SX.errorState(loadError, 'retry') : SX.loading('Loading your day…'); return; }
    var s = data.summary || {};
    var canMark = !!s.canMarkSelfAbsent && data.dayKind === 'classes';
    if (!canMark && ui.open) { ui.open = false; ui.sel = {}; }
    var totalPeriods = periodsOf(data.blocks || []);
    var nBlocks = (data.blocks || []).filter(function (b) { return !b.cancelled; }).length;
    var stale = loadError ? '<span class="sx-stale" role="status">Could not refresh · showing the last update</span>' : '';

    var list;
    if (data.dayKind === 'classes') list = '<ol class="tt">' + rowsHtml() + '</ol>';
    else list = SX.emptyState(data.dayKind === 'holiday' ? 'No classes today' : 'Nothing scheduled', data.dayKind === 'holiday' ? (data.holidayReason || '') : 'There are no classes on your timetable for today.');

    root.innerHTML =
      '<div class="hi"><h2>' + esc(SD.greeting(data.now.nowMin)) + ', ' + esc(SX.firstName(data.student.name)) + '</h2><span>' + esc(SX.longDate(data.now.dateStr)) + (data.student.className ? ' · ' + esc(data.student.className) : '') + ' · ' + esc(SD.fmt12(data.now.nowMin)) + '</span>' + stale + '</div>' +
      '<div class="top3">' + heroHtml() + attendanceTile() + requestsTile() + '</div>' +
      '<section class="card" aria-labelledby="tt-h"><div class="ch"><i class="ti2">' + ICON.cal + '</i><div><h2 id="tt-h">Today’s classes</h2><p>From the ' + esc(data.student.className || 'class') + ' timetable · ' + esc(data.now.day) + '</p></div>' +
      (data.dayKind === 'classes' ? '<span class="eng">' + esc(nBlocks) + ' classes · ' + esc(totalPeriods) + ' periods</span>' : '') +
      (canMark ? '<button class="sab" type="button" data-sx="toggle" aria-expanded="' + ui.open + '" aria-controls="sa-panel">' + ICON.userx + 'Mark self-absent</button>' : '') + '</div>' +
      (ui.open && canMark ? panelHtml() : '') +
      (ui.msg ? '<p class="done" role="status"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M8 12l3 3 5-6"></path></svg>' + esc(ui.msg) + '</p>' : '') +
      (ui.undoErr ? '<p class="sx-err" role="alert">' + esc(ui.undoErr) + '</p>' : '') +
      list + '</section>';
  }

  // ── data ────────────────────────────────────────────────────────────────────────────────────────
  function load(opts) {
    if (inflight) return Promise.resolve();
    inflight = true;
    return SX.get('/api/student/dashboard').then(function (res) {
      data = res.data; loadError = ''; fetchedAt = Date.now();
      SX.fillProfile(data.student.name, data.student.regNo);
    }).catch(function (e) {
      loadError = e.message || 'Could not load the dashboard.';
    }).then(function () { inflight = false; render(); });
  }

  // ── actions ─────────────────────────────────────────────────────────────────────────────────────
  var actions = {
    retry: function () { data = null; loadError = ''; render(); load(); },
    toggle: function () {
      ui.open = !ui.open; ui.sel = {}; ui.reason = ''; ui.err = '';
      render();
      if (ui.open) { var first = root.querySelector('.pk'); if (first) first.focus(); }
    },
    pick: function (t) { var id = t.getAttribute('data-id'); if (ui.sel[id]) delete ui.sel[id]; else ui.sel[id] = true; render(); var again = root.querySelector('[data-sx=pick][data-id="' + id + '"]'); if (again) again.focus(); },
    reason: function (t) { var r = t.getAttribute('data-reason'); ui.reason = ui.reason === r ? '' : r; render(); var again = root.querySelector('[data-sx=reason][data-reason="' + r + '"]'); if (again) again.focus(); },
    confirm: function () {
      var picked = pickedBlocks();
      if (!picked.length || ui.busy) return;
      var periods = []; picked.forEach(function (b) { periods = periods.concat(b.periods); });
      var names = picked.map(function (b) { return b.p + ' ' + b.code; }).join(' and ');
      var staff = picked.map(function (b) { return b.staff; }).filter(function (v, i, a) { return v && a.indexOf(v) === i; }).join(', ');
      var chosen = ui.reason;
      ui.busy = true; ui.err = ''; render();
      SX.request('POST', '/api/student/self-absent', { periods: periods, reason: chosen || undefined }).then(function () {
        ui.busy = false; ui.open = false; ui.sel = {}; ui.reason = '';
        var why = chosen ? ' (' + chosen.toLowerCase() + ')' : '';
        var told = staff ? ' ' + staff + ' will be told before class.' : '';
        ui.msg = 'Marked absent for ' + names + why + '.' + told; // plain text: escaped when drawn
        ui.undoErr = '';
        return load();
      }).catch(function (e) {
        ui.busy = false; ui.err = e.message || 'Could not save. Please try again.'; render();
        return load();
      });
    },
    undo: function (t) {
      var id = t.getAttribute('data-id'), b = blocksById()[id];
      if (!b || ui.undoBusy[id]) return;
      var rec = (data.selfAbsent.records || []).filter(function (r) { return (r.periods || []).indexOf(b.periods[0]) >= 0; })[0];
      if (!rec) { actions.retry(); return; }
      ui.undoBusy[id] = true; ui.undoErr = ''; render();
      SX.request('DELETE', '/api/student/self-absent/' + encodeURIComponent(rec._id) + '?periods=' + b.periods.join(',')).then(function () {
        delete ui.undoBusy[id]; ui.msg = ''; return load();
      }).catch(function (e) {
        delete ui.undoBusy[id]; ui.undoErr = e.message || 'Could not undo.'; return load();
      });
    }
  };

  // ── lifecycle ───────────────────────────────────────────────────────────────────────────────────
  function startPolling() {
    stopPolling();
    timer = setInterval(function () { if (!document.hidden) load(); }, 60000);
  }
  function stopPolling() { if (timer) { clearInterval(timer); timer = null; } }

  SX.dashboard = {
    show: function () {
      root = document.getElementById('sx-dashboard-root');
      SX.delegate(root, actions);
      render();
      load(); startPolling();
    },
    hide: stopPolling
  };

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && timer) load();
  });
  document.addEventListener('muster:fresh-data', function (e) {
    var urls = (e && e.detail && Array.isArray(e.detail.urls)) ? e.detail.urls : [];
    var wantsDashboard = urls.some(function (u) { return /^\/api\/student\/dashboard(\?|$)/.test(u); });
    if (wantsDashboard && timer && !ui.open && !ui.busy) {
      if (typeof e.detail.claim === 'function') e.detail.claim();
      load();
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && ui.open && root && root.contains(document.activeElement)) { actions.toggle(); var b = root.querySelector('.sab'); if (b) b.focus(); }
  });
})();
