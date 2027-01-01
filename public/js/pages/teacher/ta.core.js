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
    if (opts && opts.timeout) init.timeout = opts.timeout;
    return window.api(path, init).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || (data && data.error)) {
          var e = new Error((data && (data.error || data.message)) || ('Request failed (' + res.status + ')'));
          e.status = res.status; e.data = data; throw e;
        }
        // Set when the answer is a copy kept on this device (core/netStore.js)
        var saved = res.headers && res.headers.get && res.headers.get('X-Muster-Saved');
        if (saved && data && typeof data === 'object') Object.defineProperty(data, 'savedCopyAt', { value: Number(saved), configurable: true });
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
    if (typeof window.dbToast === 'function') window.dbToast(msg, type || 'info');
  };
  TA.loading = function (label) {
    if (window.MusterSkeleton) return '<div role="status" aria-live="polite" aria-label="' + esc(label || 'Loading') + '">' + window.MusterSkeleton.list(4) + '</div>';
    return '<div class="ta-state" role="status"><span class="ta-spin" aria-hidden="true"></span><span>' + esc(label || 'Loading…') + '</span></div>';
  };
  TA.errorState = function (msg, action) {
    return '<div class="ta-state err" role="alert"><b>Something went wrong</b><span>' + esc(msg || 'Please try again.') + '</span>' +
      (action ? '<button class="bt sm" type="button" data-ta="' + esc(action) + '">Try again</button>' : '') + '</div>';
  };
  TA.empty = function (title, text) { return '<div class="ta-state"><b>' + esc(title) + '</b><span>' + esc(text || '') + '</span></div>'; };
  TA.errBox = function (msg) { return msg ? '<div class="ta-err" role="alert">' + esc(msg) + '</div>' : ''; };

  /** Disable a button while its request runs, always re-enable (with a safety watchdog), and show the server's error text. */
  TA.busy = function (btn, work, onError, opts) {
    if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
    var maxMs = (opts && typeof opts.maxBusyMs === 'number') ? opts.maxBusyMs : 25000;
    var settled = false;
    var timer = maxMs > 0 ? setTimeout(function () {
      if (settled) return;
      settled = true;
      var timeoutErr = new Error('The request took too long to respond. Please try again.');
      timeoutErr.code = 'timeout';
      if (onError) onError(timeoutErr); else TA.toast(timeoutErr.message, 'error');
      if (btn && btn.isConnected) { btn.disabled = false; btn.removeAttribute('aria-busy'); }
    }, maxMs) : null;
    return Promise.resolve().then(work).catch(function (e) {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = null; }
      if (onError) onError(e); else TA.toast('Something went wrong. Please try again.', 'error');
    }).then(function () {
      settled = true;
      if (timer) { clearTimeout(timer); timer = null; }
      if (btn && btn.isConnected) { btn.disabled = false; btn.removeAttribute('aria-busy'); }
    });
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
      if (!d.savedCopyAt) TA.setServer(d.server); // a copy has an old clock; TA.now() then uses the device's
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
    if (!TA.server) { // no answer from the server yet: this device's clock, read in the institution's timezone
      var here = new Date(), hm = here.toLocaleTimeString('en-GB', { timeZone: TA.tz(), hour: '2-digit', minute: '2-digit' }).split(':');
      return { today: here.toLocaleDateString('en-CA', { timeZone: TA.tz() }), nowMin: Number(hm[0]) * 60 + Number(hm[1]), nowMs: Date.now() };
    }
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
    var classes = TA.classesOf(s);
    var combChip = classes.length > 1 ? TA.chip('v', 'Combined · ' + classes.length + ' classes', 'users') : '';
    return '<section class="sh" aria-label="Session"><button class="back" type="button" data-ta="back">' + TA.icon('arrow-left', 14) + ' Change class</button>' +
      '<div><span class="mtag ' + o.tag + '">' + TA.icon(o.tagIcon, 14) + '<span class="mt">' + esc(o.tagText) + '</span></span>' +
      '<h2>' + esc(s.className) + ' · ' + esc(s.subjectName) + '</h2>' +
      '<p>' + esc(per) + ' · ' + esc(time) + esc(L.longDate(s.date)) + (o.students != null ? ' · ' + esc(o.students) + ' students' : '') + (TA.topic ? ' · Topic: ' + esc(TA.topic) : '') + '</p></div>' +
      '<div class="sp">' + combChip + (o.chips || '') + '</div></section>';
  };
  TA.chip = function (cls, text, icon) { return '<span class="chip ' + cls + '">' + (icon ? TA.icon(icon, 14) : '') + '<span class="mt">' + esc(text) + '</span></span>'; };
  TA.toastBar = function (msg) { return msg ? '<div class="toast" role="status">' + TA.icon('check-circle', 16) + ' ' + esc(msg) + '</div>' : ''; };

  /** Member classes for the selected block (1 item for a normal class, N items for a combined class). */
  TA.classesOf = function (sel) {
    var s = sel || TA.sel;
    if (!s) return [];
    if (s.isCombined && Array.isArray(s.combinedClasses) && s.combinedClasses.length > 1) {
      return s.combinedClasses.map(function (c) {
        return {
          classId: String(c.classId),
          classTrackId: c.classTrackId || '',
          className: c.className || '',
          subjectId: c.subjectId || s.subjectId || '',
          subjectName: c.subjectName || s.subjectName || '',
          date: c.date || s.date,
          periodNumbers: (Array.isArray(c.periodNumbers) && c.periodNumbers.length ? c.periodNumbers : s.periodNumbers || [1]).slice(),
          sessionId: c.sessionId || null,
          attendance: c.attendance || { marked: false },
          room: c.room || s.room || '',
          roomId: c.roomId || s.roomId || '',
          role: c.role || s.role || 'owner',
          status: c.status || 'scheduled'
        };
      });
    }
    return [{
      classId: String(s.classId),
      classTrackId: s.classTrackId || '',
      className: s.className || '',
      subjectId: s.subjectId || '',
      subjectName: s.subjectName || '',
      date: s.date,
      periodNumbers: (s.periodNumbers && s.periodNumbers.length ? s.periodNumbers : [1]).slice(),
      sessionId: s.sessionId || null,
      attendance: s.attendance || { marked: false },
      room: s.room || '',
      roomId: s.roomId || '',
      role: s.role || 'owner',
      status: 'scheduled'
    }];
  };
  TA.isCombined = function (sel) { return TA.classesOf(sel).length > 1; };
  TA.classTag = function (name) { return name ? '<span class="cls-tag">' + esc(name) + '</span>' : ''; };
  /** Segmented view switcher for combined classes: [ All combined ] [ Class A ] [ Class B ] ... */
  TA.classTabsHtml = function (sel, activeTab, metaByClass, disabled) {
    var classes = TA.classesOf(sel);
    if (classes.length <= 1) return '';
    var meta = metaByClass || {};
    var disAttr = disabled ? ' disabled' : '';
    var totalCount = classes.reduce(function (sum, c) { return sum + ((meta[c.classId] && meta[c.classId].count) || 0); }, 0);
    var allLabel = 'All combined' + (totalCount ? ' (' + totalCount + ')' : '');
    var tabs = '<button type="button" aria-pressed="' + (activeTab === 'all') + '" data-ta="clstab" data-cid="all"' + disAttr + '>' + TA.icon('users', 13) + ' ' + esc(allLabel) + '</button>' +
      classes.map(function (c) {
        var m = meta[c.classId] || {};
        var suffix = m.suffix ? ' · ' + m.suffix : '';
        var cnt = m.count != null ? ' (' + m.count + ')' : '';
        var dot = m.saved ? '<span class="cls-dot ok" aria-hidden="true"></span>' : (m.pending ? '<span class="cls-dot pd" aria-hidden="true"></span>' : '');
        return '<button type="button" aria-pressed="' + (String(activeTab) === c.classId) + '" data-ta="clstab" data-cid="' + esc(c.classId) + '"' + disAttr + '>' + dot + esc(c.className + cnt + suffix) + '</button>';
      }).join('');
    return '<div class="comb-bar" role="region" aria-label="Class view"><span class="comb-lbl">View:</span><div class="seg comb-seg" role="group" aria-label="Switch combined or separate class view">' + tabs + '</div></div>';
  };
  /** Payload array for /quick-pass/start and /live-session/start when starting a combined session. */
  TA.combinedStartPayload = function (sel) {
    var classes = TA.classesOf(sel);
    if (classes.length <= 1) return {};
    return {
      classIds: classes.map(function (c) { return c.classId; }),
      classSubjects: classes.map(function (c) { return { classId: c.classId, subjectId: c.subjectId || sel.subjectId }; })
    };
  };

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
  /** Combined roster across all member classes, tagging each student with _classId and _className. */
  TA.combinedRoster = function (sel) {
    var classes = TA.classesOf(sel);
    return Promise.all(classes.map(function (c) {
      return TA.roster(c.classId).then(function (list) {
        return {
          cls: c,
          list: list.map(function (st) {
            return Object.assign({}, st, { _classId: c.classId, _className: c.className });
          })
        };
      });
    })).then(function (groups) {
      var byClass = {};
      var all = [];
      var seen = {};
      groups.forEach(function (g) {
        byClass[g.cls.classId] = g.list;
        g.list.forEach(function (st) {
          var k = String(st.trackId || st._id);
          if (seen[k]) return;
          seen[k] = 1;
          all.push(st);
        });
      });
      return { all: all, byClass: byClass, classes: classes };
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
          : (!l.slot || l.slot === 'Full Day' || (l.slot === 'FN' && per.some(function (p) { return p <= (l.fnPeriods || 4); })) || (l.slot === 'AN' && per.some(function (p) { return p > (l.fnPeriods || 4); })) || (l.slot === 'Custom Periods' && l.periods.some(function (p) { return per.indexOf(Number(p)) >= 0; })));
        if (hit && l.studentTrackId) lv[l.studentTrackId] = { self: l.leaveType === 'Self-Declared Absence', label: l.leaveCategory || '' };
      });
      return { entitlements: ent, leaves: lv };
    });
  };
  /** Merged day facts across all member classes of a combined block. */
  TA.combinedDayFacts = function (sel) {
    var classes = TA.classesOf(sel);
    return Promise.all(classes.map(function (c) {
      return TA.dayFacts(c).then(function (f) { return { classId: c.classId, facts: f }; });
    })).then(function (list) {
      var entitlements = {}, leaves = {}, byClass = {};
      list.forEach(function (it) {
        byClass[it.classId] = it.facts;
        Object.assign(entitlements, it.facts.entitlements || {});
        Object.assign(leaves, it.facts.leaves || {});
      });
      return { entitlements: entitlements, leaves: leaves, byClass: byClass };
    });
  };

  /** Save one class normally through POST /api/attendance; offline sheets wait in the outbox per class. */
  TA.saveAttendanceForClass = function (cls, rows, extra) {
    var per = cls.periodNumbers && cls.periodNumbers.length ? cls.periodNumbers : [1];
    var date = cls.date || (TA.sel && TA.sel.date) || '';
    var payload = Object.assign({
      classId: cls.classId, subjectId: cls.subjectId, date: date, periodNumber: per[0], periodNumbers: per,
      topic: TA.topic || '', notes: TA.notes || '', sessionId: cls.sessionId || undefined,
      records: L.toRecords(rows)
    }, extra || {});
    return TA.post('/api/attendance', payload, { timeout: 20000 }).catch(function (e) {
      if (!window.MusterNet || !window.MusterNet.isOffline(e)) throw e;
      return window.MusterNet.queue({ key: ['att', cls.classId, date, per.join('-')].join('|'), path: '/api/attendance', body: payload, label: cls.className + ', ' + L.periodLabel(per) + ', ' + L.longDate(date) })
        .then(function (row) { return { queued: true, at: row.at }; }, function () { throw e; });
    });
  };

  /** Save through the existing endpoint; for combined classes saves each member class normally and returns per-class outcomes. */
  TA.saveAttendance = function (rows, extra) {
    var classes = TA.classesOf(TA.sel);
    if (classes.length <= 1) {
      return TA.saveAttendanceForClass(classes[0], rows, extra);
    }
    return TA.saveAttendanceCombined(rows, extra, null).then(function (res) {
      if (res.failed.length) {
        var msg = res.failed.map(function (f) { return f.className + ': ' + f.error; }).join(' | ');
        var err = new Error(msg);
        err.combinedResult = res;
        throw err;
      }
      if (res.queued.length === res.saved.length) return { queued: true, at: res.queuedAt, combinedResult: res };
      return { ok: true, combinedResult: res };
    });
  };

  /** Save each selected class normally via POST /api/attendance. Pass skipMap ({ [classId]: true }) to avoid re-saving locked/saved classes. */
  TA.saveAttendanceCombined = function (rows, extra, onlyClassId, skipMap) {
    var classes = TA.classesOf(TA.sel).filter(function (c) {
      if (onlyClassId && onlyClassId !== 'all' && c.classId !== String(onlyClassId)) return false;
      if (skipMap && skipMap[c.classId]) return false;
      return true;
    });
    var byClass = L.splitRowsByClass(rows);
    var saved = [], queued = [], failed = [], queuedAt = null;
    return classes.reduce(function (p, cls) {
      return p.then(function () {
        var cRows = byClass[cls.classId] || (classes.length === 1 && TA.classesOf(TA.sel).length === 1 ? rows : []);
        if (!cRows.length) return;
        var clsExtra = (extra && typeof extra === 'function') ? extra(cls) : (extra || {});
        return TA.saveAttendanceForClass(cls, cRows, clsExtra).then(function (d) {
          if (d && d.queued) {
            queued.push(cls.classId);
            queuedAt = queuedAt || d.at;
            saved.push({ classId: cls.classId, className: cls.className, queued: true });
          } else {
            saved.push({ classId: cls.classId, className: cls.className, queued: false });
          }
        }).catch(function (e) {
          failed.push({ classId: cls.classId, className: cls.className, error: (e && e.message) || 'Could not save attendance.' });
        });
      });
    }, Promise.resolve()).then(function () {
      return { saved: saved, queued: queued, failed: failed, queuedAt: queuedAt };
    });
  };

  TA.sheetKey = function (s) {
    var ids = (s.isCombined && Array.isArray(s.classIds) && s.classIds.length > 1)
      ? s.classIds.slice().sort().join('+')
      : s.classId;
    return ['att', ids, s.date, (s.periodNumbers || []).join('-')].join('|');
  };
  TA.every = function (ms) { return window.MusterNet ? window.MusterNet.every(ms) : ms; };

  /** While there is network: fetch what roll call needs for today's coming classes, so it opens without network later. */
  TA.prepareToday = function (blocks) {
    if (TA._prepared === TA.now().today || !window.MusterNet || navigator.onLine === false) return;
    TA._prepared = TA.now().today;
    var items = [];
    blocks.forEach(function (b) {
      if (b.isCombined && Array.isArray(b.combinedClasses) && b.combinedClasses.length) {
        b.combinedClasses.forEach(function (c) {
          if (c.classId && c.subjectId) items.push({ classId: c.classId, subjectId: c.subjectId, date: b.date, periodNumbers: c.periodNumbers || b.periodNumbers });
        });
      } else {
        items.push(b);
      }
    });
    items.reduce(function (p, s) { return p.then(function () { return Promise.all([TA.roster(s.classId), TA.dayFacts(s), TA.get(TA.savedMarksPath(s), { background: true })]).catch(function () {}); }); }, Promise.resolve());
  };
  TA.savedMarksPath = function (s) { return '/api/attendance?classId=' + encodeURIComponent(s.classId) + '&date=' + encodeURIComponent(s.date) + '&subjectId=' + encodeURIComponent(s.subjectId) + '&limit=all'; };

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
