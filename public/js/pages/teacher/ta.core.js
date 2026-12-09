/**
 * public/js/pages/teacher/ta.core.js
 * Take Attendance tab: shared state, API helpers, view switching and small UI builders.
 * The start screen and the four session views (roll call, Quick Pass, Scan Live, Rep Share) live in ta.*.js.
 * Everything the page shows comes from the server; the server enforces every rule (this file only reflects them).
 */
(function () {
  'use strict';
  var L = window.TaLogic;

  var TA = window.TeacherTA = {
    L: L,
    ctx: null,          // { user, assignments, classes } handed over by teacher.page.js
    policy: null,       // normalised GET /api/settings/teacher-portal
    server: null,       // { today, nowMin } from the same response, refreshed every minute
    sel: null,          // the picked block: { classId, className, subjectId, subjectName, date, periodNumbers, start, end, kind, ... }
    topic: '', notes: '',
    views: ['start', 'roll', 'qp', 'sl', 'rs'],
    cleanups: {}
  };

  var esc = function (v) { return typeof window.esc === 'function' ? window.esc(v) : String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  TA.esc = esc;

  // ── icons: the design's inline SVG paths replaced by the closest <re-icon> names ──
  TA.icon = function (name, size) { return '<re-icon icon="' + esc(name) + '" size="' + (size || 16) + '"></re-icon>'; };

  // ── HTTP ──
  function tokenHeaders(extra) {
    var h = Object.assign({ 'Content-Type': 'application/json' }, extra || {});
    var t = typeof window.getToken === 'function' ? window.getToken() : null;
    if (t) h.Authorization = 'Bearer ' + t;
    return h;
  }
  /** JSON request. Rejects with the server's own error text (Error.status, Error.data carry the rest). */
  TA.http = function (method, path, body, opts) {
    var init = { method: method, headers: tokenHeaders(opts && opts.headers) };
    if (body !== undefined) init.body = JSON.stringify(body);
    if (opts && opts.background) init.background = true;
    return window.api(path, init).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || (data && data.error)) {
          var e = new Error((data && (data.error || data.message)) || ('Request failed (' + res.status + ')'));
          e.status = res.status; e.data = data; throw e;
        }
        return data;
      });
    });
  };
  TA.get = function (p, o) { return TA.http('GET', p, undefined, o); };
  TA.post = function (p, b, o) { return TA.http('POST', p, b || {}, o); };
  TA.put = function (p, b, o) { return TA.http('PUT', p, b || {}, o); };
  TA.list = function (d) { return Array.isArray(d) ? d : (d && (d.data || d.students || d.reps || d.records)) || []; };

  // ── feedback ──
  TA.toast = function (msg, type) {
    if (type === 'error' && typeof window.dbToast === 'function') {
      window.dbToast(msg, 'error');
      return;
    }
    if (typeof window.showToast === 'function') window.showToast(msg, type || 'info');
  };
  TA.loading = function (label) { return '<div class="ta-state" role="status"><span class="ta-spin" aria-hidden="true"></span><span>' + esc(label || 'Loading…') + '</span></div>'; };
  TA.errorState = function (msg, action) {
    return '<div class="ta-state err" role="alert"><b>Something went wrong</b><span>' + esc(msg || 'Please try again.') + '</span>' +
      (action ? '<button class="bt sm" type="button" data-ta="' + esc(action) + '">Try again</button>' : '') + '</div>';
  };
  TA.empty = function (title, text) { return '<div class="ta-state"><b>' + esc(title) + '</b><span>' + esc(text || '') + '</span></div>'; };
  TA.errBox = function (msg) { return msg ? '<div class="ta-err" role="alert">' + esc(msg) + '</div>' : ''; };

  /** Disable a button while its request runs, always re-enable, and show the server's error text. */
  TA.busy = function (btn, work, onError) {
    if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
    return Promise.resolve().then(work).catch(function (e) {
      if (onError) onError(e); else TA.toast('Something went wrong. Please try again.', 'error');
    }).then(function () { if (btn && btn.isConnected) { btn.disabled = false; btn.removeAttribute('aria-busy'); } });
  };

  /** One delegated listener per container; handlers are looked up by data-ta="name". Re-render never loses them. */
  TA.delegate = function (root, handlers) {
    if (!root || root._taBound) { if (root) root._taHandlers = handlers; return; }
    root._taBound = true; root._taHandlers = handlers;
    root.addEventListener('click', function (e) {
      var el = e.target.closest('[data-ta]'); if (!el || !root.contains(el) || el.disabled) return;
      var h = root._taHandlers[el.getAttribute('data-ta')]; if (h) h(el, e);
    });
    root.addEventListener('input', function (e) {
      var el = e.target.closest('[data-ta-input]'); if (!el) return;
      var h = root._taHandlers[el.getAttribute('data-ta-input')]; if (h) h(el, e);
    });
    root.addEventListener('change', function (e) {
      var el = e.target.closest('[data-ta-change]'); if (!el) return;
      var h = root._taHandlers[el.getAttribute('data-ta-change')]; if (h) h(el, e);
    });
  };

  // ── view switching ──
  TA.view = function (name) {
    TA.views.forEach(function (v) {
      var el = document.getElementById('ta-v-' + v); if (el) el.hidden = v !== name;
    });
    TA.current = name;
    var pg = document.getElementById('pg-att'); if (pg) window.scrollTo && window.scrollTo(0, 0);
  };
  TA.root = function (name) { return document.getElementById('ta-v-' + name); };
  /** Register something to stop when the user leaves a session view (timers, polling). */
  TA.onLeave = function (name, fn) { TA.cleanups[name] = fn; };
  TA.leave = function (name) { var f = TA.cleanups[name]; if (f) { try { f(); } catch (e) {} } TA.cleanups[name] = null; };
  TA.back = function () {
    TA.views.forEach(function (v) { if (v !== 'start') TA.leave(v); });
    TA.view('start');
    if (TA.start) TA.start.refresh();
  };

  // ── policy + server clock ──
  TA.loadPolicy = function () {
    return TA.get('/api/settings/teacher-portal').then(function (d) {
      var a = d.attendance || {};
      TA.policy = {
        canMark: a.canMark !== false, editAllowed: a.editAllowed !== false, backdateDays: a.backdateDays, lockHours: a.lockHours,
        remarkRequired: !!a.requirePeriodRemark || !!a.remarkRequired, forceTimetableSlots: !!a.forceTimetableSlots,
        timetableMatch: a.timetableMatch || 'warn', defaultStatus: String(a.defaultStatus || 'Present').toLowerCase(),
        rotationCount: Number(a.rotationCount) || 2, rotationTimeSec: Number(a.rotationTimeSec) || 60, qrIntervalSec: Number(a.qrIntervalSec) || 60,
        methods: { quickPass: a.methods ? a.methods.quickPass !== false : true, scanLive: a.methods ? a.methods.scanLive !== false : true, repShare: a.methods ? a.methods.repShare !== false : true }
      };
      window._portalPolicy = Object.assign(window._portalPolicy || {}, a); // other tabs read this
      TA.setServer(d.server);
      return TA.policy;
    });
  };
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('muster:settings-updated', function () {
      if (TA.current) {
        TA.loadPolicy().then(function () {
          if (TA.current === 'start' && TA.start && typeof TA.start.refresh === 'function') TA.start.refresh();
        }).catch(function () {});
      }
    });
  }
  TA.setServer = function (s) { if (s && s.today) { TA.server = { today: s.today, nowMin: s.nowMin, at: Date.now() }; } };
  /** Server "now" advanced by the time passed on this device since it was read. */
  TA.now = function () {
    if (!TA.server) return { today: new Date().toISOString().slice(0, 10), nowMin: new Date().getHours() * 60 + new Date().getMinutes(), nowMs: Date.now() };
    var extra = Math.floor((Date.now() - TA.server.at) / 60000), total = TA.server.nowMin + extra;
    return { today: TA.server.today, nowMin: total % 1440, nowMs: Date.now() };
  };
  /** Teacher's own default (profile preference) wins over the institution's setting. */
  TA.defaultStatus = function () {
    var u = TA.ctx && TA.ctx.user, p = u && u.preferences && u.preferences.defaultAttendanceStatus;
    return String(p || (TA.policy && TA.policy.defaultStatus) || 'present').trim().toLowerCase();
  };

  // ── shared header + block builders (markup matches the design files) ──
  TA.sessionHeader = function (o) {
    // o: { tag:'rc'|'qp'|'sl'|'rs', tagIcon, tagText, chips:html }
    var s = TA.sel, per = L.periodLabel(s.periodNumbers);
    var time = s.start ? L.fmt12(s.start) + ' – ' + L.fmt12(s.end) + ' · ' : '';
    return '<section class="sh" aria-label="Session"><button class="back" type="button" data-ta="back">' + TA.icon('arrow-left', 14) + ' Change class</button>' +
      '<div><span class="mtag ' + o.tag + '">' + TA.icon(o.tagIcon, 14) + '<span class="mt">' + esc(o.tagText) + '</span></span>' +
      '<h2>' + esc(s.className) + ' · ' + esc(s.subjectName) + '</h2>' +
      '<p>' + esc(per) + ' · ' + esc(time) + esc(L.longDate(s.date)) + (o.students != null ? ' · ' + esc(o.students) + ' students' : '') + (TA.topic ? ' · Topic: ' + esc(TA.topic) : '') + '</p></div>' +
      '<div class="sp">' + (o.chips || '') + '</div></section>';
  };
  TA.chip = function (cls, text, icon) { return '<span class="chip ' + cls + '">' + (icon ? TA.icon(icon, 14) : '') + '<span class="mt">' + esc(text) + '</span></span>'; };
  TA.toastBar = function (msg) { return msg ? '<div class="toast" role="status">' + TA.icon('check-circle', 16) + ' ' + esc(msg) + '</div>' : ''; };

  /** Roster of a class: cached students first, then the API. */
  TA.roster = function (classId) {
    var cached = (typeof window.DB !== 'undefined' && window.DB.get ? window.DB.get('students') || [] : []).filter(function (s) { return String(s.classId) === String(classId) || String(s.class) === String(classId); });
    var p = cached.length ? Promise.resolve(cached) : TA.get('/api/students?classId=' + encodeURIComponent(classId) + '&limit=500').then(TA.list);
    return p.then(function (list) {
      return list.filter(function (s) { return s.status !== 'inactive'; }).slice().sort(function (a, b) {
        return String(a.registerNo || a.regNo || '').localeCompare(String(b.registerNo || b.regNo || ''), undefined, { numeric: true });
      });
    });
  };

  /** What the server already knows about the class on that date: entitlements (OD/leave) and approved leave / self-absent. */
  TA.dayFacts = function (s) {
    var per = s.periodNumbers && s.periodNumbers.length ? s.periodNumbers : [1];
    var q = '?classId=' + encodeURIComponent(s.classId) + '&date=' + encodeURIComponent(s.date);
    return Promise.all([
      TA.get('/api/attendance/entitlements' + q + '&period=' + encodeURIComponent(per[0])).catch(function () { return { entitlements: [] }; }),
      TA.get('/api/leave/approved-for-date' + q).then(TA.list).catch(function () { return []; })
    ]).then(function (r) {
      var ent = {}; (r[0].entitlements || []).forEach(function (e) { ent[e.studentTrackId] = e; });
      var lv = {};
      r[1].forEach(function (l) {
        var hit = l.leaveType === 'Self-Declared Absence' ? (Array.isArray(l.periods) && l.periods.some(function (p) { return per.indexOf(Number(p)) >= 0; }))
          : (!l.slot || l.slot === 'Full Day' || (l.slot === 'FN' && per.some(function (p) { return p <= 4; })) || (l.slot === 'AN' && per.some(function (p) { return p >= 5; })) || (Array.isArray(l.periods) && l.periods.some(function (p) { return per.indexOf(Number(p)) >= 0; })));
        if (hit && l.studentTrackId) lv[l.studentTrackId] = { self: l.leaveType === 'Self-Declared Absence', label: l.leaveCategory || '' };
      });
      return { entitlements: ent, leaves: lv };
    });
  };

  /** Save through the existing endpoint; the server applies policy, lock window, backdate limit and entitlements. */
  TA.saveAttendance = function (rows, extra) {
    var s = TA.sel, per = s.periodNumbers && s.periodNumbers.length ? s.periodNumbers : [1];
    var payload = Object.assign({
      classId: s.classId, subjectId: s.subjectId, date: s.date, periodNumber: per[0], periodNumbers: per,
      topic: TA.topic || '', notes: TA.notes || '', sessionId: s.sessionId || undefined,
      records: L.toRecords(rows)
    }, extra || {});
    return TA.post('/api/attendance', payload);
  };

  TA.fmtTime = function (iso) {
    try { return new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: TA.tz() }).toUpperCase(); } catch (e) { return ''; }
  };
  /** Institution timezone: the server clock is in it, so times shown to the teacher use it too. */
  TA.tz = function () { return 'Asia/Kolkata'; };
  /** 'time' for today, 'Thu 26 Nov, time' for another day. */
  TA.fmtUntil = function (ms) {
    var d = new Date(ms), day = d.toLocaleDateString('en-CA', { timeZone: TA.tz() }), n = TA.now().today;
    if (day === n) return TA.fmtTime(d);
    return L.longDate(day).slice(0, 10).replace(/ 2d{3}$/, '') + ', ' + TA.fmtTime(d);
  };

  /** Entry point called by teacher.page.js when the tab opens. */
  TA.show = function (ctx) {
    TA.ctx = ctx || TA.ctx || {};
    if (!TA.start) return;
    TA.views.forEach(function (v) { if (v !== 'start') TA.leave(v); });
    TA.view('start');
    TA.start.open(TA.ctx.pendingTarget || null);
  };
})();
