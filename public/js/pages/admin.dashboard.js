/**
 * public/js/pages/admin.dashboard.js
 * Redesigned Muster Admin Dashboard tab (#pg-dash), matching dev/plan/ongoing/dashboard
 * and wired to live EAMS backend APIs.
 */
(function () {
  'use strict';

  var DN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var ROMAN = ['I', 'II', 'III', 'IV'];
  var BAND = {
    high: 'On target (75% or more)',
    mid: 'Moderate (50 to 74%)',
    low: 'Low (under 50%)'
  };
  var GSTATUS = {
    open: 'New',
    new: 'New',
    in_progress: 'In progress',
    progress: 'In progress',
    waiting_student: 'Waiting on student',
    waiting_teacher: 'Waiting on teacher',
    waiting: 'Waiting',
    resolved: 'Resolved',
    closed: 'Closed',
    declined: 'Declined'
  };
  var DECLINE_REASONS = ['Duplicate', 'Outside admin’s say', 'Policy doesn’t allow it', 'Not enough detail', 'Other'];

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var esc = function (s) {
    return typeof window.escapeHtml === 'function'
      ? window.escapeHtml(s == null ? '' : String(s))
      : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
  };
  var ico = function (n) { return '<re-icon icon="' + esc(n) + '"></re-icon>'; };
  var fmt = function (v) { return Math.round(Number(v) || 0).toLocaleString('en-IN'); };
  var still = function () { return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; };
  var opt = function (v, l, on) {
    return '<option value="' + esc(v) + '"' + (String(v) === String(on) ? ' selected' : '') + '>' + esc(l) + '</option>';
  };
  var field = function (id, label, options) {
    return '<div class="field"><label for="' + esc(id) + '">' + esc(label) + '</label><select id="' + esc(id) + '">' + options + '</select></div>';
  };
  var initials = function (n) {
    return String(n || '?').replace(/^(Dr|Mr|Ms|Mrs|Prof)\.\s*/i, '').split(/[.\s]+/).filter(Boolean).map(function (x) { return x[0]; }).join('').slice(0, 2).toUpperCase() || '?';
  };

  function isoDate(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function fromIso(s) {
    var parts = String(s || '').split('-').map(Number);
    if (parts.length !== 3 || !parts[0]) return new Date();
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }
  function dayName(d) {
    return DN[d.getDay()] + ' ' + d.getDate() + ' ' + MN[d.getMonth()];
  }

  function buildRanges(todayStr) {
    var t = fromIso(todayStr);
    var dow = (t.getDay() + 6) % 7;
    var thisMon = new Date(t.getFullYear(), t.getMonth(), t.getDate() - dow);
    var lastMon = new Date(thisMon.getFullYear(), thisMon.getMonth(), thisMon.getDate() - 7);
    var lastSat = new Date(lastMon.getFullYear(), lastMon.getMonth(), lastMon.getDate() + 5);
    var fourW = new Date(t.getFullYear(), t.getMonth(), t.getDate() - 27); // BUG-011: exact 28 days
    var monthStart = new Date(t.getFullYear(), t.getMonth(), 1);
    return {
      '4w': ['4 weeks', isoDate(fourW), todayStr],
      week: ['This week', isoDate(thisMon), todayStr],
      last: ['Last week', isoDate(lastMon), isoDate(lastSat)],
      month: ['This month', isoDate(monthStart), todayStr]
    };
  }

  var initialToday = typeof window.todayIST === 'function' ? window.todayIST() : isoDate(new Date());
  var RANGES = buildRanges(initialToday);

  var state = {
    dept: 'all',
    range: '4w',
    from: RANGES['4w'][1],
    to: RANGES['4w'][2],
    mode: 'overall',
    date: initialToday,
    batch: 'all',
    cls: 'all',
    subject: 'all',
    view: 'chart',
    inbox: 'reg',
    q: ''
  };

  var store = {
    todayISO: initialToday,
    dayName: DN[fromIso(initialToday).getDay()] || 'Today',
    monthName: MN[fromIso(initialToday).getMonth()] || 'Month',
    academicYear: '',
    depts: [],
    totals: { students: 0, presentToday: 0, todayPct: null, hasTodayData: false, lastWeekPct: null, teachers: 0, teachersOnLeaveToday: 0, classes: 0, classesMarkedToday: 0, yearSplit: { I: 0, II: 0, III: 0, IV: 0 }, attendanceRecords: 0 },
    maintenanceActive: false,
    unmarked: [],
    sentIds: new Set(),
    grievances: [],
    devices: [],
    defaulters: [],
    logs: [],
    analytics: { chartItems: [], deptItems: [], summary: { present: '—', absent: '—', pct: '—%' }, loading: false },
    classesCache: [],
    subjectsCache: [],
    teachersCache: []
  };

  var _bound = false;
  var _generation = 0;
  var _overlay = null;
  var _lastFocus = null;
  var _analyticsTimer = null;

  function isDashActive() {
    var pg = document.getElementById('pg-dash');
    return Boolean(pg && pg.classList.contains('act'));
  }

  function countUp(node, to, opts) {
    if (!node) return;
    opts = opts || {};
    var dec = opts.dec || 0;
    var suffix = opts.suffix || '';
    var from = parseFloat(node.dataset.v || 0);
    if (isNaN(from)) from = 0;
    node.dataset.v = to;
    var fmtNum = function (v) {
      return v.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec }) + suffix;
    };
    if (still() || from === to) {
      node.textContent = fmtNum(to);
      return;
    }
    var t0 = performance.now();
    (function step(t) {
      var k = Math.min(1, (t - t0) / 700);
      var e = 1 - Math.pow(1 - k, 3);
      node.textContent = fmtNum(from + (to - from) * e);
      if (k < 1 && Number(node.dataset.v) === Number(to)) requestAnimationFrame(step);
    })(t0);
  }

  function toast(msg, undo) {
    if (typeof window.dbToast === 'function') {
      window.dbToast(msg, 'info', '', undo ? { action: { label: 'Undo', onClick: undo }, duration: 4500 } : null);
    }
  }

  function copyText(text, okMsg) {
    (navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(text) : Promise.reject())
      .then(function () { toast(okMsg); }, function () {
        drawer({
          title: 'Copy this text',
          body: '<div class="field"><textarea rows="14" readonly>' + esc(text) + '</textarea></div>'
        });
      });
  }

  function closeOverlay() {
    if (!_overlay) return;
    _overlay.remove();
    _overlay = null;
    document.body.style.overflow = '';
    if (_lastFocus && _lastFocus.isConnected) _lastFocus.focus({ preventScroll: true });
  }

  function mountOverlay(inner) {
    if (!_overlay) _lastFocus = document.activeElement;
    else _overlay.remove();
    _overlay = document.createElement('div');
    _overlay.className = 'mu-layer';
    _overlay.innerHTML = inner;
    _overlay.addEventListener('mousedown', function (e) {
      if (e.target === _overlay) closeOverlay();
    });
    document.body.appendChild(_overlay);
    document.body.style.overflow = 'hidden';
    return _overlay;
  }

  function drawer(cfg) {
    var widthStyle = cfg.width ? ' style="--dw:' + cfg.width + 'px"' : '';
    var o = mountOverlay(
      '<aside class="drawer" role="dialog" aria-modal="true" aria-label="' + esc(cfg.title) + '"' + widthStyle + '>'
      + '<div class="dr-hd"><div class="body"><h3>' + esc(cfg.title) + '</h3><p>' + esc(cfg.sub || '') + '</p></div>'
      + '<button class="ibtn" type="button" data-close aria-label="Close">' + ico('x') + '</button></div>'
      + '<div class="dr-bd">' + (cfg.body || '') + '</div>'
      + (cfg.foot ? '<div class="dr-ft">' + cfg.foot + '</div>' : '')
      + '</aside>'
    );
    var closeBtn = $('[data-close]', o);
    if (closeBtn) {
      closeBtn.onclick = closeOverlay;
      closeBtn.focus();
    }
    return o;
  }

  function flashTo(sel) {
    var pg = document.getElementById('pg-dash');
    var n = $(sel, pg || document);
    if (!n) return;
    n.scrollIntoView({ behavior: still() ? 'auto' : 'smooth', block: 'start' });
    if (typeof n.animate === 'function') {
      n.animate([{ boxShadow: '0 0 0 3px var(--cta)' }, { boxShadow: '0 0 0 3px transparent' }], { duration: 1400, easing: 'ease-out' });
    }
  }

  function changed(el, sig) {
    if (!el) return false;
    if (el.dataset.sig === sig) return false;
    el.classList.toggle('noanim', !!el.dataset.sig);
    el.dataset.sig = sig;
    return true;
  }

  var sk = function (w, h, extra) {
    return '<span class="sk" style="width:' + w + ';height:' + h + 'px;' + (extra || '') + '"></span>';
  };
  var listSk = function (k) {
    return '<div class="card-hd">' + sk('150px', 18) + '</div><div class="card-bd" style="display:grid;gap:10px">' + sk('100%', 40).repeat(k) + '</div>';
  };

  function deptByKey(k) {
    return store.depts.find(function (d) { return d.id === k || d.code === k; }) || null;
  }
  function inDept(x) {
    if (state.dept === 'all') return true;
    var d = deptByKey(state.dept);
    if (!d) return true;
    if (x.deptId && String(x.deptId) === String(d.id)) return true;
    var code = String(x.deptCode || x.dept || x.deptName || '').toUpperCase();
    return code === String(d.code).toUpperCase() || code === String(d.name).toUpperCase();
  }

  function openRegisters() {
    return store.unmarked.filter(function (u) {
      return inDept(u) && !store.sentIds.has(u._key);
    });
  }

  /** My newest notices, as /api/inbox gives them. */
  function getNotifs() {
    var rows = (typeof DB !== 'undefined' && DB.get) ? (DB.get('notifications') || []) : [];
    return rows.filter(function (n) { return n && n.id; });
  }

  // ── Data Fetching ──
  function authFetch(url, opts) {
    var tok = typeof window.getToken === 'function' ? window.getToken() : '';
    var headers = Object.assign({ 'Content-Type': 'application/json' }, tok ? { Authorization: 'Bearer ' + tok } : {}, (opts && opts.headers) || {});
    return fetch(url, Object.assign({}, opts || {}, { headers: headers })).then(function (r) {
      if (r.status === 401 && typeof window.doLogout === 'function') {
        return r.clone().json().catch(function () { return null; }).then(function (d401) {
          var reason = typeof window.resolveAuthLogoutReason === 'function' ? window.resolveAuthLogoutReason(d401) : 'timeout';
          window.doLogout(reason);
          throw new Error((d401 && d401.error) || 'Unauthorized');
        });
      }
      return r.json().then(function (d) {
        if (!r.ok) throw new Error((d && d.error) || ('HTTP ' + r.status));
        return d;
      });
    });
  }

  function fetchAllDashboardData() {
    var musterP = authFetch('/api/dashboard/muster').then(function (res) {
      var d = (res && res.data) || {};
      store.todayISO = d.todayISO || store.todayISO;
      store.dayName = d.dayName || store.dayName;
      store.monthName = d.monthName || store.monthName;
      store.academicYear = d.academicYear || '';
      store.depts = Array.isArray(d.departments) ? d.departments : [];
      store.totals = d.totals || store.totals;
      store.maintenanceActive = Boolean(d.maintenanceActive);
      RANGES = buildRanges(store.todayISO);
      if (state.range && RANGES[state.range]) {
        state.from = RANGES[state.range][1];
        state.to = RANGES[state.range][2];
      }
      if (!state.date) state.date = store.todayISO;
    }).catch(function () {});

    var maintP = authFetch('/api/settings/maintenance').then(function (m) {
      if (m && typeof m.active === 'boolean') store.maintenanceActive = m.active;
    }).catch(function () {});

    var unmarkedP = authFetch('/api/attendance/unmarked-teachers').then(function (list) {
      var arr = Array.isArray(list) ? list : [];
      store.unmarked = arr.map(function (item, idx) {
        var missing = Array.isArray(item.missingDays) ? item.missingDays : [];
        return Object.assign({}, item, {
          _key: String(item._id || item.teacherId || '') + '|' + String(item.subjectId || item.subjectName || '') + '|' + String(item.classId || item.className || '') + '|' + idx,
          dept: item.deptCode || item.department || item.deptName || '',
          daysLabels: missing.map(function (ds) { return dayName(fromIso(ds)).split(' ')[0]; }),
          today: missing.indexOf(store.todayISO) !== -1
        });
      });
    }).catch(function () { store.unmarked = []; });

    var defaultersP = authFetch('/api/dashboard/defaulters').then(function (list) {
      store.defaulters = Array.isArray(list) ? list : [];
      window._defaultersFullList = store.defaulters;
    }).catch(function () { store.defaulters = []; });

    var grievancesP = authFetch('/api/grievances?limit=25').then(function (res) {
      var rows = (res && res.data) || (Array.isArray(res) ? res : []);
      store.grievances = rows;
    }).catch(function () { store.grievances = []; });

    var devicesP = Promise.all([
      authFetch('/api/devices/replacement-requests?status=FORWARDED_TO_ADMIN').then(function (r) { return (r && r.requests) || []; }).catch(function () { return []; }),
      authFetch('/api/trust/cases?status=OPEN').then(function (r) { return (r && r.cases) || []; }).catch(function () { return []; })
    ]).then(function (pair) {
      var reqs = pair[0].map(function (r) {
        var stuName = (r.studentId && (r.studentId.fullName || r.studentId.name)) || r.studentName || 'Student';
        var clsName = (r.classId && r.classId.name) || (r.studentId && r.studentId.class) || '';
        var deptName = (r.deptId && (r.deptId.code || r.deptId.name)) || '';
        return {
          id: 'rep:' + r._id,
          rawId: r._id,
          kind: 'replace',
          deptId: r.deptId && r.deptId._id ? String(r.deptId._id) : '',
          dept: deptName,
          title: 'Device request for ' + stuName,
          sub: [clsName, r.type || 'Replacement', r.reason || 'Forwarded'].filter(Boolean).join(' · ')
        };
      });
      var cases = pair[1].map(function (c) {
        return {
          id: 'case:' + c._id,
          rawId: c._id,
          kind: 'share',
          deptId: c.deptId ? String(c.deptId) : '',
          dept: c.deptName || '',
          title: c.title || 'Shared device case',
          sub: [c.className || '', c.deviceSummary || c.reason || 'Detected during attendance'].filter(Boolean).join(' · ')
        };
      });
      store.devices = reqs.concat(cases);
    });

    var logsP = authFetch('/api/logs?limit=8').then(function (res) {
      var rows = (res && (res.logs || res.data)) || (Array.isArray(res) ? res : []);
      if (rows.length) store.logs = rows;
    }).catch(function () {
      var local = (typeof DB !== 'undefined' && DB.get) ? (DB.get('logs') || []) : [];
      store.logs = local.slice().reverse().slice(0, 8);
    });

    var metaP = Promise.all([
      (typeof window.ensureLoaded === 'function' ? window.ensureLoaded(['classes', 'subjects'], null).catch(function () {}) : Promise.resolve()),
      authFetch('/api/users?role=teacher&limit=200').then(function (r) {
        var list = (r && (r.users || r.data)) || (Array.isArray(r) ? r : []);
        if (list.length) store.teachersCache = list;
      }).catch(function () {})
    ]).then(function () {
      if (typeof DB !== 'undefined' && DB.get) {
        store.classesCache = (DB.get('classes') || []).filter(function (c) { return c.status !== 'archived'; });
        store.subjectsCache = DB.get('subjects') || [];
        if (!store.teachersCache.length) {
          store.teachersCache = (DB.get('users') || []).filter(function (u) { return u.role === 'teacher'; });
        }
      }
    });

    return Promise.all([musterP, maintP, unmarkedP, defaultersP, grievancesP, devicesP, logsP, metaP, fetchAnalyticsData()]);
  }

  function fetchAnalyticsData() {
    var params = [];
    var dObj = state.dept !== 'all' ? deptByKey(state.dept) : null;
    if (dObj) params.push('deptId=' + encodeURIComponent(dObj.id));
    if (state.batch && state.batch !== 'all') params.push('batch=' + encodeURIComponent(state.batch));
    if (state.cls && state.cls !== 'all') params.push('classId=' + encodeURIComponent(state.cls));
    if (state.subject && state.subject !== 'all') params.push('subjectId=' + encodeURIComponent(state.subject));
    params.push('reportType=' + (state.mode === 'date' ? 'specific' : 'overall'));
    if (state.mode === 'date') {
      params.push('date=' + encodeURIComponent(state.date || store.todayISO));
    } else {
      if (state.from) params.push('from=' + encodeURIComponent(state.from));
      if (state.to) params.push('to=' + encodeURIComponent(state.to));
    }
    return authFetch('/api/dashboard/attendance-overview?' + params.join('&')).then(function (data) {
      store.analytics = {
        chartItems: Array.isArray(data.chartItems) ? data.chartItems : [],
        deptItems: Array.isArray(data.deptItems) ? data.deptItems : [],
        summary: data.summary || { present: '—', absent: '—', pct: '—%' },
        loading: false
      };
    }).catch(function () {
      store.analytics = { chartItems: [], deptItems: [], summary: { present: '—', absent: '—', pct: '—%' }, loading: false };
    });
  }

  function refreshAnalytics() {
    var el = $('#mu-page [data-slot="analytics"]');
    clearTimeout(_analyticsTimer);
    _analyticsTimer = setTimeout(function () {
      fetchAnalyticsData().then(function () {
        if (el) {
          delete el.dataset.sig;
          drawAnalytics(el);
        }
      });
    }, 80);
  }

  // ── Renderers ──
  function drawMuster(el) {
    var sel = state.dept === 'all' ? null : deptByKey(state.dept);
    var total = store.totals.students || store.depts.reduce(function (s, d) { return s + (d.students || 0); }, 0);
    var n = sel ? sel.students : total;
    var here = sel ? sel.presentToday : store.totals.presentToday;
    var hasData = sel ? sel.hasTodayData : store.totals.hasTodayData;
    var pct = (hasData && n > 0) ? (here / n * 100) : 0;

    var dObj = fromIso(store.todayISO);
    var hr = new Date().getHours();
    var greet = hr < 12 ? 'Good morning.' : hr < 17 ? 'Good afternoon.' : 'Good evening.';
    if (!el.dataset.ready) {
      el.innerHTML =
        '<div class="in">'
        + '<h1>' + esc(greet) + ' <em>Roll call</em> for ' + esc(store.dayName) + '.</h1>'
        + '<div class="big"><b data-f="pct">0%</b><span data-f="pct-lbl">present today</span></div>'
        + '<span class="delta" data-f="delta"></span>'
        + '<p data-f="text"></p>'
        + '<div class="acts">'
        + '<button type="button" class="btn lead" data-act="notify-all">' + ico('bell') + '<span data-f="cta"></span></button>'
        + (!window.Guard || !window.Guard.access || window.Guard.canTab('admin', 'reports') ? '<button type="button" class="btn" data-act="analytics">' + ico('trend-up') + 'Open analytics</button>' : '')
        + '</div>'
        + '</div>'
        + '<div class="field-wrap in" style="--i:1">'
        + '<div class="columns calling" data-f="cols"></div>'
        + '<div class="field-key" data-f="key"></div>'
        + '</div>';
      el.dataset.ready = '1';
    }

    var f = function (k) { return $('[data-f="' + k + '"]', el); };
    var pctEl = f('pct');
    var pctLbl = f('pct-lbl');
    if (hasData && n > 0) {
      countUp(pctEl, pct, { dec: 1, suffix: '%' });
      pctLbl.textContent = 'present today';
    } else {
      pctEl.dataset.v = 0;
      pctEl.textContent = '—';
      pctLbl.textContent = 'no roll call yet today';
    }

    var prev = sel ? sel.lastWeekPct : store.totals.lastWeekPct;
    var deltaEl = f('delta');
    if (hasData && prev !== null && prev !== undefined) {
      var diff = pct - prev;
      deltaEl.textContent = (diff >= 0 ? '▲ ' : '▼ ') + Math.abs(diff).toFixed(1) + ' points against last ' + store.dayName;
    } else if (prev !== null && prev !== undefined) {
      deltaEl.textContent = 'Last ' + store.dayName + ': ' + prev.toFixed(1) + '% attendance';
    } else {
      deltaEl.textContent = 'Live roll call updates as registers are marked';
    }

    var openList = openRegisters();
    var openRows = openList.length;
    // BUG-007: Count distinct teachers, not rows
    var distinctTeachers = new Set(openList.map(function (u) { return String(u.teacherId || u.teacherTrackId || u.teacherName || u._key); })).size;
    var markedToday = sel ? (Number(sel.markedToday) || 0) : (Number(store.totals.markedToday) || 0);
    var unmarkedToday = sel ? (Number(sel.unmarkedToday) || Math.max(0, n - markedToday)) : (Number(store.totals.unmarkedToday) || Math.max(0, n - markedToday));
    if (hasData && n > 0) {
      f('text').textContent = fmt(here) + ' of ' + fmt(markedToday || n) + ' marked students present'
        + (unmarkedToday > 0 ? ' (' + fmt(unmarkedToday) + ' not marked yet)' : '') + (sel ? ' in ' + sel.name : '') + '. '
        + (openRows ? (openRows + ' ' + (openRows === 1 ? 'register' : 'registers') + ' missing from ' + distinctTeachers + ' ' + (distinctTeachers === 1 ? 'teacher' : 'teachers') + ' this week.') : 'No register reminders are waiting.');
    } else {
      f('text').textContent = fmt(n) + ' enrolled students ' + (sel ? 'in ' + sel.name + ' ' : '') + 'across ' + (sel ? sel.classes : store.totals.classes) + ' classes. '
        + (openRows ? (openRows + ' ' + (openRows === 1 ? 'register' : 'registers') + ' missing from ' + distinctTeachers + ' ' + (distinctTeachers === 1 ? 'teacher' : 'teachers') + ' this week.') : 'No register reminders are waiting.');
    }
    f('cta').textContent = distinctTeachers ? ('Notify ' + distinctTeachers + ' ' + (distinctTeachers === 1 ? 'teacher' : 'teachers')) : 'All teachers notified';
    var ctaBtn = $('[data-act="notify-all"]', el);
    if (ctaBtn) ctaBtn.disabled = !distinctTeachers;

    var maxDeptStudents = Math.max.apply(null, [1].concat(store.depts.map(function (d) { return d.students || 0; })));
    var unit = maxDeptStudents > 700 ? Math.max(10, Math.ceil(maxDeptStudents / 70 / 5) * 5) : 10;
    f('key').innerHTML = '<span><i></i>present, one mark is ' + unit + ' students</span><span><i class="a"></i>absent</span><span>Press a department to focus the page on it</span>';

    var cols = f('cols');
    var sig = store.depts.map(function (d) { return d.id + ':' + d.students + ':' + (d.todayPct === null ? 'x' : d.todayPct); }).join();
    if (cols.dataset.sig !== sig) {
      var again = !!cols.dataset.sig;
      cols.dataset.sig = sig;
      if (again) cols.classList.remove('calling');
      cols.style.setProperty('--dept-cols', Math.max(1, Math.min(8, store.depts.length || 1)));
      cols.innerHTML = store.depts.length ? store.depts.map(function (d, c) {
        var marks = Math.max(1, Math.round((d.students || 0) / unit));
        var on = d.hasTodayData && d.todayPct !== null ? Math.round(marks * d.todayPct / 100) : 0;
        var ticksHtml = '';
        for (var i = 0; i < marks; i++) {
          var cls = !d.hasTodayData ? 'u' : (i < marks - on ? 'a' : '');
          ticksHtml += '<i class="' + cls + '" style="--k:' + (marks - i) + '"></i>';
        }
        var attLabel = d.hasTodayData && d.todayPct !== null ? (Math.round(d.todayPct) + '%') : '—';
        var warnIcon = d.hasTodayData && d.todayPct !== null && d.todayPct < 75 ? ico('alert-triangle') : '';
        return '<button type="button" class="col" style="--c:' + c + '" data-act="focus" data-v="' + esc(d.id) + '" aria-label="' + esc(d.name) + ': ' + esc(attLabel) + ' present" title="' + esc(d.name) + ': ' + fmt(d.presentToday) + ' of ' + fmt(d.students) + '">'
          + '<span class="ticks" aria-hidden="true">' + ticksHtml + '</span>'
          + '<span class="lbl"><b>' + esc(attLabel) + warnIcon + '</b><small>' + esc(d.code) + '</small></span>'
          + '</button>';
      }).join('') : '<div class="muted" style="padding:18px 0;">No departments found.</div>';
    }
    cols.classList.toggle('filtered', state.dept !== 'all');
    $$('.col', cols).forEach(function (b) {
      var on = b.dataset.v === state.dept;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  var DOCK = [
    ['s', 'graduation-cap', 'Add student', 'One record', 'add-student'],
    ['t', 'users', 'Add teacher', 'One record', 'add-teacher'],
    ['n', 'bell', 'Notify', 'Missing registers', 'notify-all'],
    ['g', 'inbox', 'Grievances', 'Open tickets', 'grievances'],
    ['f', 'search', 'Defaulters', 'Find under 75%', 'find'],
    ['w', 'calendar-days', 'Timetable', 'Opens in a tab', null]
  ];

  function drawDock(el) {
    el.innerHTML = DOCK.map(function (row, i) {
      var key = row[0], icon = row[1], title = row[2], sub = row[3], act = row[4];
      var inner = '<span class="ic">' + ico(icon) + '</span><span class="t"><b>' + esc(title) + '</b><small>' + esc(sub) + '</small></span><kbd>' + esc(key.toUpperCase()) + '</kbd>';
      return act
        ? '<button type="button" class="key in" style="--i:' + i + '" data-key="' + esc(key) + '" data-act="' + esc(act) + '">' + inner + '</button>'
        : '<a class="key link-key in" style="--i:' + i + '" data-key="' + esc(key) + '" href="/timetable" target="_blank" rel="noopener">' + inner + '</a>';
    }).join('');
  }

  function drawStats(el) {
    var sel = state.dept === 'all' ? null : deptByKey(state.dept);
    var list = sel ? [sel] : store.depts;
    var students = sel ? sel.students : (store.totals.students || list.reduce(function (s, d) { return s + (d.students || 0); }, 0));
    var teachers = sel ? sel.teachers : (store.totals.teachers || list.reduce(function (s, d) { return s + (d.teachers || 0); }, 0));
    var classesCount = sel ? sel.classes : (store.totals.classes || list.reduce(function (s, d) { return s + (d.classes || 0); }, 0));
    var leave = sel ? (sel.teachersOnLeaveToday || 0) : (store.totals.teachersOnLeaveToday || 0);
    var markedCls = sel ? (sel.classesMarkedToday || 0) : (store.totals.classesMarkedToday || 0);
    var unmarkedCls = Math.max(0, classesCount - markedCls);
    var below = list.filter(function (d) { return d.hasTodayData && d.todayPct !== null && d.todayPct < 75; });

    if (!el.dataset.ready) {
      el.innerHTML = [
        ['students', 'graduation-cap', 'Students'],
        ['departments', 'building2', 'Departments'],
        ['teachers', 'users', 'Teachers'],
        ['classes', 'chalkboard', 'Classes']
      ].map(function (row, i) {
        return '<button type="button" class="stat in" style="--i:' + i + '" data-act="stat" data-v="' + row[0] + '">'
          + '<span class="h">' + ico(row[1]) + esc(row[2]) + '</span>'
          + '<span class="v" data-f="' + row[0] + '">0</span>'
          + '<span class="split" data-s="' + row[0] + '"></span>'
          + '<span class="f" data-n="' + row[0] + '"></span>'
          + '</button>';
      }).join('');
      el.dataset.ready = '1';
    }

    var set = function (id, value, split, note) {
      countUp($('[data-f="' + id + '"]', el), value);
      var bar = $('[data-s="' + id + '"]', el);
      var html = split.filter(function (s) { return s[0] > 0; }).map(function (s) {
        return '<i class="' + (s[1] || '') + '" style="flex:' + s[0] + '" title="' + esc(s[2]) + '"></i>';
      }).join('') || '<i style="flex:1;opacity:.25"></i>';
      if (bar.dataset.h !== html) {
        bar.dataset.h = html;
        bar.innerHTML = html;
      }
      $('[data-n="' + id + '"]', el).innerHTML = note;
    };

    // BUG-005: Never invent a 27/26/25/22% year split when real counts are missing
    var ys = sel ? (sel.yearSplit || {}) : (store.totals.yearSplit || {});
    var yearVals = ROMAN.map(function (r) { return Number(ys[r]) || 0; });
    var yearSum = yearVals.reduce(function (a, b) { return a + b; }, 0);
    set('students', students,
      yearSum > 0 ? yearVals.map(function (v, i) { return [v, '', 'Year ' + ROMAN[i] + ': ' + fmt(v)]; }) : [],
      yearSum > 0 ? yearVals.map(function (v, i) { return '<span>' + ROMAN[i] + ' ' + fmt(v) + '</span>'; }).join('') : '<span>No year breakdown available</span>'
    );

    // BUG-006: Neutral copy when no department has attendance marks today
    var anyDeptToday = list.some(function (d) { return d.hasTodayData; });
    set('departments', list.length,
      list.map(function (d) { return [Math.max(1, d.students), (d.hasTodayData && d.todayPct < 75) ? 'bad' : '', d.code + ': ' + (d.hasTodayData ? d.todayPct + '%' : fmt(d.students) + ' students')]; }),
      '<span>' + (!anyDeptToday ? 'No roll call yet today' : (below.length ? esc(below.map(function (d) { return d.code; }).join(', ')) + ' under 75%' : 'All at 75% or more')) + '</span>'
    );

    var notOnLeave = Math.max(0, teachers - leave);
    set('teachers', teachers,
      [[notOnLeave, '', notOnLeave + ' not on leave'], [leave, 'warn', leave + ' on leave']],
      '<span>' + fmt(notOnLeave) + ' not on leave</span><span>' + fmt(leave) + ' on leave</span>'
    );

    set('classes', classesCount,
      [[markedCls, '', markedCls + ' marked today'], [unmarkedCls, unmarkedCls > 0 ? 'warn' : '', unmarkedCls + ' pending today']],
      '<span>' + fmt(markedCls) + ' marked today</span><span>' + fmt(unmarkedCls) + ' unmarked</span>'
    );
  }

  function bandOf(p) {
    return p >= 75 ? 'high' : p >= 50 ? 'mid' : 'low';
  }

  function normalizeAnalyticsSeries() {
    var raw = (state.mode === 'date' && state.dept === 'all' && state.cls === 'all' && store.analytics.deptItems && store.analytics.deptItems.length)
      ? store.analytics.deptItems
      : (store.analytics.chartItems || []);
    return raw.map(function (item) {
      var off = item.type === 'weekend' || item.type === 'nodata';
      var dateStr = item.date || '';
      var dObj = dateStr ? fromIso(dateStr) : null;
      var pct = Number(item.pct) || 0;
      return {
        label: item.full || (dObj ? dayName(dObj) : item.label) || '—',
        short: dObj ? String(dObj.getDate()) : (item.label || '—'),
        month: dObj ? MN[dObj.getMonth()] : '',
        dayNum: dObj ? dObj.getDate() : null,
        today: Boolean(item.isToday),
        off: off ? (item.type === 'weekend' ? 'Weekend or holiday' : 'No classes marked') : null,
        pct: pct,
        present: Number(item.present) || 0,
        absent: Number(item.absent) || 0,
        total: Number(item.total) || 0
      };
    });
  }

  function drawAnalytics(el) {
    var data = normalizeAnalyticsSeries();
    var sig = JSON.stringify([state.dept, state.mode, state.from, state.to, state.date, state.batch, state.cls, state.subject, state.view, state.range, data.map(function (x) { return [x.short, Math.round(x.pct), x.off ? 1 : 0]; })]);
    if (!changed(el, sig)) return;

    var live = data.filter(function (x) { return !x.off && x.total > 0; });
    var present = live.reduce(function (a, x) { return a + x.present; }, 0);
    var total = live.reduce(function (a, x) { return a + x.total; }, 0);
    var avg = total ? (present / total * 100) : 0;
    var under = live.filter(function (x) { return x.pct < 75; }).length;

    var seg = function (name, list, on) {
      return '<div class="seg" role="group">' + list.map(function (r) {
        return '<button type="button" class="' + (on === r[0] ? 'on' : '') + '" data-act="' + name + '" data-v="' + esc(r[0]) + '" aria-pressed="' + (on === r[0] ? 'true' : 'false') + '">' + esc(r[1]) + '</button>';
      }).join('') + '</div>';
    };
    var selField = function (id, label, options) {
      return '<label>' + esc(label) + '<select id="' + esc(id) + '" data-filter="' + esc(id.slice(3)) + '">' + options + '</select></label>';
    };

    var dObj = state.dept !== 'all' ? deptByKey(state.dept) : null;
    var batches = Array.from(new Set(store.classesCache.map(function (c) { return c.batch; }).filter(Boolean))).sort().reverse();
    if (typeof YEAR_CONFIG !== 'undefined' && Array.isArray(YEAR_CONFIG.batches)) {
      batches = Array.from(new Set(batches.concat(YEAR_CONFIG.batches).filter(Boolean))).sort().reverse();
    }
    var classList = store.classesCache.filter(function (c) {
      if (dObj && String(c.deptId) !== String(dObj.id)) return false;
      if (state.batch !== 'all' && c.batch !== state.batch) return false;
      return true;
    });
    var subjectList = store.subjectsCache.filter(function (s) {
      return !dObj || String(s.deptId) === String(dObj.id);
    });

    var focused = document.activeElement && document.activeElement.id;
    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('trend-up') + 'Attendance analytics</h2><span class="sp"></span>'
      + seg('mode', [['overall', 'Overall'], ['date', 'Specific date']], state.mode)
      + (state.mode === 'overall' ? seg('range', Object.keys(RANGES).map(function (k) { return [k, RANGES[k][0]]; }), state.range) : '')
      + seg('view', [['chart', 'Chart'], ['table', 'Table']], state.view)
      + '</div>'
      + '<div class="filters">'
      + selField('mf-dept', 'Department', opt('all', 'All departments', state.dept) + store.depts.map(function (d) { return opt(d.id, d.code + ' — ' + d.name, state.dept); }).join(''))
      + selField('mf-batch', 'Batch', opt('all', 'All batches', state.batch) + batches.map(function (b) { return opt(b, b, state.batch); }).join(''))
      + selField('mf-cls', 'Class', opt('all', 'All classes', state.cls) + classList.map(function (c) { return opt(c.classTrackId || c._id, c.name, state.cls); }).join(''))
      + selField('mf-subject', 'Subject', opt('all', 'All subjects', state.subject) + subjectList.map(function (s) { return opt(s._id, (s.shortForm || s.code || s.name), state.subject); }).join(''))
      + (state.mode === 'date'
        ? '<label>Date<input type="date" id="mf-date" data-filter="date" value="' + esc(state.date) + '" max="' + esc(store.todayISO) + '"></label>'
        : '<label>From<input type="date" id="mf-from" data-filter="from" value="' + esc(state.from) + '" max="' + esc(state.to) + '"></label>'
          + '<label>To<input type="date" id="mf-to" data-filter="to" value="' + esc(state.to) + '" min="' + esc(state.from) + '" max="' + esc(store.todayISO) + '"></label>')
      + '</div>'
      + '<div class="sum">'
      + '<div><b>' + (total ? avg.toFixed(1) + '%' : '—') + '</b><small>average attendance</small></div>'
      + '<div><b>' + (live.length ? fmt(present / live.length) : '—') + '</b><small>present ' + (state.mode === 'date' ? 'marks per group' : 'marks per day') + '</small></div>'
      + '<div><b>' + (live.length ? fmt((total - present) / live.length) : '—') + '</b><small>absent ' + (state.mode === 'date' ? 'marks per group' : 'marks per day') + '</small></div>'
      + '<div><b>' + under + '</b><small>' + (state.mode === 'date' ? (state.dept === 'all' ? 'departments' : 'subjects') : 'days') + ' under 75%</small></div>'
      + '</div>'
      + (state.mode === 'overall' && state.from && state.to && state.from > state.to
        ? '<div class="empty">' + ico('alert-triangle') + 'From date must be before To date.</div>'
        : (!live.length
        ? '<div class="empty">' + ico('calendar') + 'No attendance for this choice. Try another date range or filter.</div>'
        : state.view === 'table'
          ? '<div class="tbl" style="max-height:266px"><table class="data"><thead><tr><th>' + (state.mode === 'date' ? 'Group' : 'Day') + '</th><th>Present</th><th>Absent</th><th>Status</th><th>Attendance</th></tr></thead><tbody>'
            + data.map(function (x) {
              return '<tr><td>' + esc(x.label) + '</td><td>' + (x.off ? '·' : fmt(x.present)) + '</td><td>' + (x.off ? '·' : fmt(x.absent)) + '</td><td>' + esc(x.off ? x.off : BAND[bandOf(x.pct)].split(' (')[0]) + '</td><td class="mono">' + (x.off ? '·' : x.pct.toFixed(1) + '%') + '</td></tr>';
            }).join('') + '</tbody></table></div>'
          : '<div class="chart-scroll"><div class="chart ' + (el.classList.contains('noanim') ? '' : 'growing') + '" style="--n:' + Math.max(1, data.length) + '">'
            + '<div class="yax" aria-hidden="true">' + [0, 25, 50, 75, 100].map(function (v) { return '<span style="bottom:' + v + '%">' + v + '</span>'; }).join('') + '</div>'
            + '<div class="plot"><div class="target"></div>'
            + data.map(function (x, i) {
              var bCls = x.off ? 'off' : (bandOf(x.pct) === 'high' ? '' : bandOf(x.pct));
              var showEm = !x.off && (data.length <= 8 || x.pct < 75 || x.today);
              return '<button type="button" class="bar ' + bCls + '" style="--v:' + x.pct.toFixed(1) + ';--k:' + i + '" data-i="' + i + '" aria-label="' + esc(x.label) + ': ' + esc(x.off || (x.pct.toFixed(1) + ' percent')) + '">'
                + (showEm ? '<em>' + Math.round(x.pct) + '</em>' : '') + '<i></i></button>';
            }).join('')
            + '</div>'
            + '<div class="xax" aria-hidden="true">'
            + data.map(function (x, i) {
              return '<span class="' + (x.today ? 'now' : '') + '">' + esc(x.short) + (x.month && (i === 0 || x.dayNum === 1) ? '<br>' + esc(x.month) : '') + '</span>';
            }).join('')
            + '</div></div></div>'))
      + (state.view === 'table'
        ? ''
        : '<div class="legend"><span><i></i>' + esc(BAND.high) + '</span><span><i class="mid"></i>' + esc(BAND.mid) + '</span><span><i class="low"></i>' + esc(BAND.low) + '</span><span><i class="off"></i>Weekend or no data</span><span><i class="line"></i>75% target</span></div>');

    if (focused && focused.indexOf('mf-') === 0) {
      var refocus = $('#' + focused, el);
      if (refocus) refocus.focus({ preventScroll: true });
    }
    bindChart(el, data);
  }

  function bindChart(el, data) {
    var chart = $('.chart', el);
    if (!chart) return;
    var scroller = chart.parentElement;
    scroller.scrollLeft = scroller.scrollWidth;
    var tip = null;
    var hide = function () { if (tip) { tip.remove(); tip = null; } };
    var show = function (bar) {
      hide();
      var x = data[+bar.dataset.i];
      if (!x) return;
      tip = document.createElement('div');
      tip.className = 'tip';
      tip.innerHTML = x.off
        ? esc(x.label) + '<b>No classes</b>' + esc(x.off)
        : esc(x.label) + '<b>' + x.pct.toFixed(1) + '%</b>' + fmt(x.present) + ' present, ' + fmt(x.absent) + ' absent<br>' + esc(BAND[bandOf(x.pct)]);
      chart.appendChild(tip);
      var box = chart.getBoundingClientRect();
      var r = bar.getBoundingClientRect();
      var half = tip.offsetWidth / 2;
      tip.style.left = Math.min(box.width - half, Math.max(half, r.left - box.left + r.width / 2)) + 'px';
      tip.style.top = Math.max(tip.offsetHeight, r.top - box.top + r.height * (1 - (x.off ? 0.03 : x.pct / 100)) - 8) + 'px';
    };
    chart.addEventListener('pointerover', function (e) { if (e.pointerType !== 'mouse') return; var b = e.target.closest('.bar'); if (b) show(b); });
    chart.addEventListener('pointerleave', hide);
    chart.addEventListener('pointerdown', hide, true);
    window.addEventListener('scroll', hide, { capture: true, passive: true });
    window.addEventListener('blur', hide);
  }

  function inboxItems(tab) {
    if (tab === 'reg') {
      return store.unmarked.filter(inDept).map(function (u) {
        var sent = store.sentIds.has(u._key);
        return {
          tone: sent ? 'ok' : (u.missingCount > 1 ? 'bad' : 'warn'),
          icon: sent ? 'check' : 'clock',
          title: u.teacherName || 'Teacher',
          sub: (u.subjectName || 'Subject') + ' · ' + (u.className || 'Class') + ' · missing ' + (u.daysLabels.join(', ') || (u.missingCount + 'd')),
          acts: sent ? '<span class="pill ok">Notified</span>' : '<button type="button" class="btn sm pri" data-act="notify" data-id="' + esc(u._key) + '">Notify</button>',
          open: !sent
        };
      });
    }
    if (tab === 'msg') {
      return getNotifs().map(function (x) {
        var asks = (x.actions || []).length > 0;
        return {
          tone: x.priority === 'Urgent' ? 'bad' : (asks ? 'warn' : ''),
          icon: x.priority === 'Urgent' ? 'alert-triangle' : (asks ? 'inbox' : 'envelope'),
          title: x.title,
          sub: (x.body || '') + ' · ' + (typeof window.timeAgo === 'function' ? window.timeAgo(x.createdAt) : ''),
          acts: '<button type="button" class="btn sm" data-act="read" data-id="' + esc(x.id) + '">' + (asks ? 'Answer' : 'Read') + '</button>',
          open: x.state === 'unread' || asks
        };
      });
    }
    if (tab === 'grv') {
      return store.grievances.filter(inDept).map(function (g) {
        var st = String(g.status || 'open').toLowerCase();
        var pri = String(g.priority || 'normal').toLowerCase();
        var isOpen = ['open', 'new', 'in_progress', 'progress', 'waiting_student', 'waiting_teacher', 'waiting', 'reopened'].indexOf(st) !== -1;
        return {
          tone: st === 'resolved' || st === 'closed' ? 'ok' : (st === 'declined' ? '' : (pri === 'urgent' ? 'bad' : pri === 'high' ? 'warn' : '')),
          icon: 'inbox',
          title: g.title || g.subject || 'Grievance',
          sub: [g.ticketNo || g.grievanceNo || String(g._id).slice(-6), g.deptName || g.department || '', g.category || '', GSTATUS[st] || st].filter(Boolean).join(' · '),
          acts: '<button type="button" class="btn sm" data-act="ticket" data-id="' + esc(g._id) + '">Open</button>',
          open: isOpen
        };
      });
    }
    return store.devices.filter(inDept).map(function (d) {
      return {
        tone: d.kind === 'share' ? 'bad' : 'warn',
        icon: d.kind === 'share' ? 'shield-halved' : 'monitor',
        title: d.title,
        sub: d.sub,
        open: true,
        acts: d.kind === 'share'
          ? '<button type="button" class="btn sm" data-act="dev-no" data-id="' + esc(d.id) + '">Dismiss</button><button type="button" class="btn sm pri" data-act="dev-yes" data-id="' + esc(d.id) + '">Confirm</button>'
          : '<button type="button" class="btn sm" data-act="dev-no" data-id="' + esc(d.id) + '">Reject</button><button type="button" class="btn sm pri" data-act="dev-yes" data-id="' + esc(d.id) + '">Approve</button>'
      };
    });
  }

  var TABS = [['reg', 'Registers'], ['msg', 'Messages'], ['grv', 'Grievances'], ['dev', 'Devices']];
  var openCount = function (t) { return inboxItems(t).filter(function (i) { return i.open; }).length; };

  function drawInbox(el) {
    var items = inboxItems(state.inbox);
    var sig = state.inbox + JSON.stringify([items.map(function (i) { return [i.title, i.sub, i.acts]; }), TABS.map(function (t) { return openCount(t[0]); })]);
    if (!changed(el, sig)) return;
    var scrollEl = $('.scroll', el);
    var top = scrollEl ? scrollEl.scrollTop : 0;
    var allBtn = state.inbox === 'reg'
      ? '<button type="button" class="link" data-act="notify-all">' + ico('bell') + 'Notify all</button>'
      : (state.inbox === 'msg' ? '<button type="button" class="link" data-act="read-all">' + ico('check') + 'Mark all read</button>' : '');
    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('clipboard-list') + 'Needs attention</h2><span class="sp"></span>' + (openCount(state.inbox) ? allBtn : '') + '</div>'
      + '<div class="tools"><div class="seg">'
      + TABS.map(function (t) {
        return '<button type="button" class="' + (state.inbox === t[0] ? 'on' : '') + '" data-act="inbox" data-v="' + t[0] + '" aria-pressed="' + (state.inbox === t[0] ? 'true' : 'false') + '">' + esc(t[1]) + ' ' + openCount(t[0]) + '</button>';
      }).join('')
      + '</div></div>'
      + '<div class="scroll">'
      + (items.length ? items.map(function (i, x) {
        return '<div class="item" style="--i:' + x + '"><span class="mark ' + esc(i.tone) + '">' + ico(i.icon) + '</span><div class="body"><b>' + esc(i.title) + '</b><small>' + esc(i.sub) + '</small></div><div class="acts">' + i.acts + '</div></div>';
      }).join('') : '<div class="empty">' + ico('check-circle') + 'Nothing here needs you.</div>')
      + '</div>';
    var nextScroll = $('.scroll', el);
    if (nextScroll) nextScroll.scrollTop = top;
  }

  function defaultersNow() {
    var q = state.q.toLowerCase();
    return store.defaulters.filter(function (d) {
      return inDept(d) && (String(d.name || '') + ' ' + String(d.regNo || '') + ' ' + String(d.className || '')).toLowerCase().indexOf(q) !== -1;
    });
  }

  function drawDefaulterRows(el) {
    var list = defaultersNow();
    var tbody = $('tbody', el);
    if (tbody) {
      tbody.innerHTML = list.map(function (d) {
        var key = d.studentId || d.regNo || d.name;
        return '<tr>'
          + '<td><button type="button" class="link" data-act="student" data-id="' + esc(key) + '">' + esc(d.name) + '</button>'
          + '<div class="muted mono" style="font-size:10.5px;padding-left:4px">' + esc(d.regNo || '—') + '</div></td>'
          + '<td>' + esc(d.className || '—') + '</td>'
          + '<td style="white-space:nowrap"><span class="meter"><i class="' + (d.pct < 65 ? 'low' : '') + '" style="width:' + Math.max(0, Math.min(100, d.pct)) + '%"></i></span><b class="mono">' + d.pct + '%</b></td>'
          + '</tr>';
      }).join('') || '<tr><td colspan="3" style="text-align:center;padding:30px" class="muted">No student matches.</td></tr>';
    }
    var cnt = $('[data-f="dcount"]', el);
    if (cnt) cnt.textContent = list.length;
  }

  function drawDefaulters(el) {
    var sig = state.dept + '|' + defaultersNow().map(function (d) { return (d.regNo || d.name) + ':' + d.pct; }).join();
    if (!changed(el, sig)) return;
    if (!$('tbody', el)) {
      el.innerHTML =
        '<div class="card-hd"><h2>' + ico('user-x') + 'Defaulters under 75%</h2><span class="pill bad" data-f="dcount">0</span><span class="sp"></span><button type="button" class="link" data-act="csv">' + ico('copy') + 'Copy CSV</button></div>'
        + '<div class="tools"><input id="d-q" type="search" placeholder="Find by name, register number or class (F)" aria-label="Find a defaulter"></div>'
        + '<div class="tbl"><table class="data"><thead><tr><th>Student</th><th>Class</th><th>Attendance</th></tr></thead><tbody></tbody></table></div>';
      var qInput = $('#d-q', el);
      qInput.value = state.q;
      qInput.addEventListener('input', function (e) {
        state.q = e.target.value;
        drawDefaulterRows(el);
      });
    }
    drawDefaulterRows(el);
  }

  function drawDeptBars(el) {
    var rows = store.depts.map(function (d) {
      var v = d.monthPct !== null && d.monthPct !== undefined ? d.monthPct : (d.todayPct !== null && d.todayPct !== undefined ? d.todayPct : null);
      return [d, v];
    }).sort(function (a, b) { return (b[1] || -1) - (a[1] || -1); });
    if (!changed(el, state.dept + '|' + store.monthName + '|' + rows.map(function (r) { return r[0].id + ':' + (r[1] === null ? 'x' : r[1].toFixed(1)); }).join())) return;
    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('building2') + esc(store.monthName) + ' by department</h2><span class="sp"></span><span class="muted" style="font-size:11px">dashed line is 75%</span></div>'
      + '<div style="padding-bottom:10px">'
      + (rows.length ? rows.map(function (pair) {
        var d = pair[0], v = pair[1];
        var pctW = v === null ? 0 : Math.max(0, Math.min(100, v));
        var barCls = v !== null && v < 50 ? 'low' : (v !== null && v < 75 ? 'mid' : '');
        return '<button type="button" class="hbar" data-act="focus" data-v="' + esc(d.id) + '" aria-pressed="' + (state.dept === d.id ? 'true' : 'false') + '" style="opacity:' + (state.dept === 'all' || state.dept === d.id ? 1 : 0.45) + '">'
          + '<span>' + esc(d.code) + '</span>'
          + '<span class="track"><i class="' + barCls + '" style="width:' + pctW + '%"></i><u></u></span>'
          + '<span class="mono">' + (v === null ? '—' : Math.round(v) + '%') + '</span>'
          + '</button>';
      }).join('') : '<div class="empty">No department data yet.</div>')
      + '</div>';
  }

  function drawActivity(el) {
    var list = store.logs.slice(0, 6);
    if (!changed(el, JSON.stringify(list.map(function (a) { return [a._id, a.action, a.createdAt || a.time]; })))) return;
    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('history') + 'Recent activity</h2><span class="sp"></span><a class="link" href="/logs">View all</a></div>'
      + (list.length
        ? '<div class="tick-log">' + list.map(function (a, i) {
          var t = a.createdAt || a.time;
          var tLbl = t ? new Date(t).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false }) : 'Recent';
          var who = a.userName || a.performedBy || 'System';
          var txt = [a.action, a.details].filter(Boolean).join(' — ');
          return '<div class="tick" style="--i:' + i + '"><time class="mono">' + esc(tLbl) + ' · ' + esc(who) + '</time>' + esc(txt) + '</div>';
        }).join('') + '</div>'
        : '<div class="empty">' + ico('clipboard-list') + 'No activity yet</div>');
  }

  function drawSystem(el) {
    var t = store.totals;
    if (!changed(el, [t.students, t.teachers, t.attendanceRecords, store.maintenanceActive].join())) return;
    var row = function (icon, label, value) {
      return '<div class="status"><span>' + ico(icon) + esc(label) + '</span><span>' + value + '</span></div>';
    };
    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('database') + 'System status</h2><span class="sp"></span><span class="pill ok">' + ico('check') + 'All running</span></div>'
      + row('graduation-cap', 'Students', '<b class="mono">' + fmt(t.students) + '</b>')
      + row('users', 'Teachers', '<b class="mono">' + fmt(t.teachers) + '</b>')
      + row('clipboard-list', 'Attendance records', '<b class="mono">' + fmt(t.attendanceRecords) + '</b>')
      + row('monitor', 'Server', '<span class="pill ok">Operational</span>')
      + row('database', 'Database', '<span class="pill ok">Connected</span>')
      + row('tool', 'Maintenance mode', store.maintenanceActive ? '<span class="pill warn">Active</span>' : '<span class="pill">Off</span>');
  }

  // ── Drawers ──
  function notifyDrawer(key) {
    var u = store.unmarked.find(function (x) { return x._key === key; });
    if (!u) return;
    var text = 'Dear ' + u.teacherName + ',\n\nThis is a reminder to mark attendance for ' + (u.subjectName || 'your subject') + ' (' + (u.className || 'your class') + ') for the missing days this week.\n\nRegards,\nAdministrator';
    var o = drawer({
      title: 'Notify teacher',
      sub: (u.subjectName || '') + ' · ' + (u.className || '') + ' · missing ' + (u.daysLabels.join(', ') || u.missingCount + 'd'),
      body: field('nt-p', 'Priority', ['Normal', 'High', 'Urgent'].map(function (p) { return opt(p, p, u.missingCount > 1 ? 'High' : 'Normal'); }).join(''))
        + '<div class="field"><label for="nt-m">Message</label><textarea id="nt-m" rows="9">' + esc(text) + '</textarea></div>',
      foot: '<button type="button" class="btn pri" data-x="send">' + ico('envelope') + 'Send notification</button>'
    });
    $('[data-x="send"]', o).onclick = function () {
      var msg = $('#nt-m', o).value.trim();
      if (!msg) return toast('Write a message before sending');
      var pri = $('#nt-p', o).value;
      sendTo([u], pri, msg);
      closeOverlay();
    };
  }

  function sendTo(list, priority, customMsg) {
    var recipients = list.map(function (u) {
      return {
        teacherId: u.teacherId || undefined,
        teacherTrackId: u.teacherTrackId || '',
        teacherName: u.teacherName || 'Teacher',
        subjectName: u.subjectName || '',
        className: u.className || ''
      };
    });
    list.forEach(function (u) { store.sentIds.add(u._key); });
    refreshAll();
    authFetch('/api/dashboard/notify-teachers', {
      method: 'POST',
      body: JSON.stringify({ recipients: recipients, priority: priority || 'High', message: customMsg || '' })
    }).then(function (res) {
      var reached = (res.data && res.data.count) || 0;
      if (!reached) throw new Error('No reminder was delivered. The teacher account was not found or is not active.');
      var who = list.length === 1 ? list[0].teacherName : (list.length + ' teachers');
      toast(reached < list.length ? reached + ' of ' + list.length + ' reminders delivered' : 'Reminder sent to ' + who);
    }).catch(function (err) {
      list.forEach(function (u) { store.sentIds.delete(u._key); });
      refreshAll();
      toast((err && err.message) || 'Could not send reminder');
    });
  }

  function notifyAll() {
    var list = openRegisters();
    if (!list.length) return toast('Everyone on the list has been notified');
    var o = drawer({
      title: 'Notify ' + list.length + ' ' + (list.length === 1 ? 'teacher' : 'teachers'),
      sub: 'Each gets the standard reminder with their own subject and class',
      body: list.map(function (u) {
        return '<div class="item"><span class="mark">' + esc(initials(u.teacherName)) + '</span><div class="body"><b>' + esc(u.teacherName) + '</b><small>' + esc((u.subjectName || '') + ' · ' + (u.className || '') + ' · ' + u.daysLabels.join(', ')) + '</small></div></div>';
      }).join(''),
      foot: '<button type="button" class="btn pri" data-x="send">' + ico('envelope') + 'Send all</button>'
    });
    $('[data-x="send"]', o).onclick = function () {
      closeOverlay();
      sendTo(list, 'High');
    };
  }

  function studentDrawer(idOrReg) {
    var s = store.defaulters.find(function (x) { return x.studentId === idOrReg || x.regNo === idOrReg || x.name === idOrReg; });
    if (!s) return;
    var subs = Array.isArray(s.subjects) ? s.subjects : [];
    var o = drawer({
      title: s.name,
      sub: (s.regNo || '—') + ' · ' + (s.className || '—'),
      body: '<div class="note bad">' + ico('alert-triangle') + '<span>Overall ' + s.pct + '%. ' + Math.max(0, 75 - s.pct) + ' points short of the 75% requirement.</span></div>'
        + (subs.length ? '<div style="margin-top:12px">' + subs.map(function (sb) {
          var v = sb.pct;
          return '<div class="hbar" style="padding-inline:0"><span>' + esc(sb.subject) + '</span><span class="track"><i class="' + (v < 75 ? 'mid' : '') + '" style="width:' + v + '%"></i><u></u></span><span class="mono">' + v + '%</span></div>';
        }).join('') + '</div>' : '<div class="empty">No subject-level breakdown recorded.</div>'),
      foot: (s.studentId && typeof window.openStuDetail === 'function' ? '<button type="button" class="btn" data-x="full">Open student record</button>' : '')
        + '<button type="button" class="btn pri" data-x="copy">' + ico('copy') + 'Copy summary</button>'
    });
    $('[data-x="copy"]', o).onclick = function () {
      copyText(s.name + ' (' + (s.regNo || '') + '), ' + (s.className || '') + ': ' + s.pct + '% attendance', 'Summary copied');
    };
    var fullBtn = $('[data-x="full"]', o);
    if (fullBtn) {
      fullBtn.onclick = function () {
        closeOverlay();
        window.openStuDetail(s.studentId, 'overview');
      };
    }
  }

  function ticketDrawer(id) {
    var g = store.grievances.find(function (x) { return String(x._id) === String(id); });
    if (!g) return;
    var st = String(g.status || 'open').toLowerCase();
    var isOpen = ['open', 'new', 'in_progress', 'progress', 'waiting_student', 'waiting_teacher', 'waiting', 'reopened'].indexOf(st) !== -1;
    var o = drawer({
      title: g.title || g.subject || 'Grievance',
      sub: [g.ticketNo || g.grievanceNo || String(g._id).slice(-6), g.deptName || '', g.category || '', (g.priority || 'normal') + ' priority'].filter(Boolean).join(' · '),
      body: '<span class="pill ' + (st === 'resolved' || st === 'closed' ? 'ok' : st === 'declined' ? '' : 'warn') + '">' + esc(GSTATUS[st] || st) + '</span>'
        + '<p style="margin:12px 0 16px">' + esc(g.description || g.message || 'No additional details.') + '</p>'
        + (isOpen ? field('gr-why', 'Reason, if declining', DECLINE_REASONS.map(function (x) { return opt(x, x); }).join('')) : ''),
      foot: '<button type="button" class="btn" data-x="all-grv">Open in Grievances</button>'
        + (isOpen ? '<button type="button" class="btn" data-to="declined">Decline</button>'
          + (st === 'open' || st === 'new' ? '<button type="button" class="btn" data-to="in_progress">Start work</button>' : '')
          + '<button type="button" class="btn pri" data-to="resolved">Resolve</button>' : '')
    });
    var allBtn = $('[data-x="all-grv"]', o);
    if (allBtn) allBtn.onclick = function () { closeOverlay(); if (typeof window.nav === 'function') window.nav('grievance'); };
    $$('[data-to]', o).forEach(function (b) {
      b.onclick = function () {
        var to = b.dataset.to;
        var why = $('#gr-why', o) ? $('#gr-why', o).value : 'Declined by admin';
        var req;
        if (to === 'resolved') req = authFetch('/api/grievances/' + g._id + '/resolve', { method: 'POST', body: JSON.stringify({ resolutionNote: 'Resolved from admin dashboard' }) });
        else if (to === 'declined') req = authFetch('/api/grievances/' + g._id + '/decline', { method: 'POST', body: JSON.stringify({ reason: why }) });
        else req = authFetch('/api/grievances/' + g._id, { method: 'PATCH', body: JSON.stringify({ status: 'in_progress' }) });
        req.then(function () {
          g.status = to;
          closeOverlay();
          refreshAll();
          toast('Ticket updated to ' + (GSTATUS[to] || to).toLowerCase());
        }).catch(function (err) { toast((err && err.message) || 'Could not update ticket'); });
      };
    });
  }

  function decideDevice(id, yes) {
    var i = store.devices.findIndex(function (d) { return d.id === id; });
    if (i < 0) return;
    var d = store.devices[i];
    var url = d.kind === 'share'
      ? ('/api/trust/cases/' + d.rawId + '/' + (yes ? 'confirm' : 'dismiss'))
      : ('/api/devices/replacement-requests/' + d.rawId + '/' + (yes ? 'issue' : 'reject'));
    var body = d.kind === 'share'
      ? { note: yes ? 'Confirmed from dashboard' : 'Dismissed from dashboard' }
      : (yes ? {} : { note: 'Rejected from dashboard' });
    authFetch(url, { method: 'POST', body: JSON.stringify(body) }).then(function () {
      store.devices.splice(i, 1);
      refreshAll();
      toast((d.kind === 'share' ? (yes ? 'Confirmed' : 'Dismissed') : (yes ? 'Approved' : 'Rejected')) + ': ' + d.title);
    }).catch(function (err) { toast((err && err.message) || 'Action failed'); });
  }

  // ── Command Palette & Shortcuts ──
  var SHORTCUTS = [];
  function shortcut(key, label, run) { SHORTCUTS.push({ key: key, label: label, run: run }); }

  function commandSource() {
    var list = [
      ['Add student', 'graduation-cap', 'S', function () { if (typeof window.shiftToMenu === 'function') window.shiftToMenu('m-add-student', 'students'); }],
      ['Add teacher', 'users', 'T', function () { if (typeof window.shiftToMenu === 'function') window.shiftToMenu('m-add-teacher', 'teachers'); }],
      ['Notify teachers with missing registers', 'bell', 'N', notifyAll],
      ['Attendance analytics', 'trend-up', 'A', function () { jump('analytics', '#mu-analytics'); }],
      ['Grievances', 'inbox', 'G', function () { openInbox('grv'); }],
      ['Trust and devices', 'shield-halved', 'D', function () { openInbox('dev'); }],
      ['Copy defaulters as CSV', 'copy', '', copyCsv],
      ['Find a defaulter', 'search', 'F', findDefaulter],
      ['Keyboard shortcuts', 'key', '?', showKeys]
    ].map(function (r) { return { group: 'Actions', label: r[0], icon: r[1], hint: r[2], run: r[3] }; });

    store.depts.forEach(function (d) {
      list.push({ group: 'Departments', label: d.name, icon: 'building2', hint: d.code, run: function () { state.dept = 'all'; focusDept(d.id); } });
    });
    store.classesCache.slice(0, 40).forEach(function (c) {
      list.push({ group: 'Classes', label: c.name, icon: 'chalkboard', hint: 'class chart', run: function () {
        var d = store.depts.find(function (x) { return String(x.id) === String(c.deptId); });
        state.dept = d ? d.id : 'all';
        state.batch = 'all';
        state.cls = c.classTrackId || c._id;
        state.subject = 'all';
        refreshAll();
        refreshAnalytics();
        jump('analytics', '#mu-analytics');
      } });
    });
    store.defaulters.slice(0, 40).forEach(function (s) {
      list.push({ group: 'Students (<75%)', label: s.name, icon: 'graduation-cap', hint: (s.regNo || '') + ' · ' + (s.className || ''), run: function () { studentDrawer(s.studentId || s.regNo || s.name); } });
    });
    store.teachersCache.slice(0, 40).forEach(function (t) {
      var tName = t.fullName || t.name || t.username || 'Teacher';
      list.push({ group: 'Teachers', label: tName, icon: 'user', hint: t.deptCode || t.department || '', run: function () {
        if (typeof window.openTeacherModal === 'function' && t._id) window.openTeacherModal(t._id, 'overview');
      } });
    });
    return list;
  }

  function palette(prefill) {
    var o = mountOverlay(
      '<div class="pal" role="dialog" aria-modal="true" aria-label="Search and commands">'
      + '<input id="pal-q" placeholder="Search or run a command" autocomplete="off" aria-label="Search">'
      + '<div class="pal-list" role="listbox"></div>'
      + '<div class="pal-ft"><span><kbd>↑</kbd> <kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div>'
      + '</div>'
    );
    var input = $('#pal-q', o), listEl = $('.pal-list', o), all = commandSource();
    var hits = [], cur = 0;
    function mark() {
      $$('.pal-o', listEl).forEach(function (b) { b.classList.toggle('on', +b.dataset.i === cur); });
      var active = $('.pal-o[data-i="' + cur + '"]', listEl);
      if (active) active.scrollIntoView({ block: 'nearest' });
    }
    function paint() {
      var q = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      var seen = {};
      hits = all.filter(function (c) {
        var hay = (c.label + ' ' + c.group + ' ' + (c.hint || '')).toLowerCase();
        return q.every(function (w) { return hay.indexOf(w) !== -1; });
      }).filter(function (c) {
        seen[c.group] = (seen[c.group] || 0) + 1;
        return seen[c.group] <= (input.value ? 8 : 5);
      });
      cur = 0;
      var g = '';
      listEl.innerHTML = hits.length ? hits.map(function (c, i) {
        var hdr = c.group !== g ? '<div class="pal-g">' + esc(g = c.group) + '</div>' : '';
        return hdr + '<button type="button" class="pal-o" role="option" data-i="' + i + '">' + ico(c.icon) + '<span>' + esc(c.label) + '</span><small>' + esc(c.hint || '') + '</small></button>';
      }).join('') : '<div class="empty">Nothing matches. Try a class, a teacher or a student.</div>';
      mark();
    }
    var run = function (i) { var c = hits[i]; if (!c) return; closeOverlay(); c.run(); };
    // BUG-010: Also search all enrolled students via /api/users?search= (not just defaulters)
    var _palSearchTimer = null, _palSeq = 0;
    var remoteHits = [];
    function renderHits(list) {
      cur = 0;
      var g = '';
      listEl.innerHTML = list.length ? list.map(function (c, i) {
        var hdr = c.group !== g ? '<div class="pal-g">' + esc(g = c.group) + '</div>' : '';
        return hdr + '<button type="button" class="pal-o" role="option" data-i="' + i + '">' + ico(c.icon) + '<span>' + esc(c.label) + '</span><small>' + esc(c.hint || '') + '</small></button>';
      }).join('') : '<div class="empty">Nothing matches. Try a class, a teacher or a student.</div>';
      mark();
    }
    var origPaint = paint;
    paint = function () {
      var rawQ = input.value.trim();
      var q = rawQ.toLowerCase().split(/\s+/).filter(Boolean);
      var seen = {};
      var localHits = all.filter(function (c) {
        var hay = (c.label + ' ' + c.group + ' ' + (c.hint || '')).toLowerCase();
        return q.every(function (w) { return hay.indexOf(w) !== -1; });
      }).filter(function (c) {
        seen[c.group] = (seen[c.group] || 0) + 1;
        return seen[c.group] <= (input.value ? 8 : 5);
      });
      hits = localHits.concat(remoteHits);
      renderHits(hits);
      clearTimeout(_palSearchTimer);
      if (rawQ.length >= 2) {
        var mySeq = ++_palSeq;
        _palSearchTimer = setTimeout(function () {
          authFetch('/api/users?role=student&limit=10&search=' + encodeURIComponent(rawQ))
            .then(function (res) {
              if (mySeq !== _palSeq) return;
              var users = Array.isArray(res) ? res : (res && Array.isArray(res.users) ? res.users : []);
              remoteHits = users.map(function (u) {
                var reg = u.registerNo || '';
                var nm = u.fullName || u.name || u.username || 'Student';
                return {
                  group: 'Students',
                  icon: 'users',
                  label: nm + (reg ? ' (' + reg + ')' : ''),
                  hint: u.className || u.department || '',
                  run: function () {
                    if (typeof window.openStuDetail === 'function' && u._id) window.openStuDetail(u._id);
                    else if (typeof window.nav === 'function') window.nav('students');
                  }
                };
              });
              hits = localHits.concat(remoteHits);
              renderHits(hits);
            }).catch(function () {});
        }, 250);
      } else {
        remoteHits = [];
      }
    };
    input.addEventListener('input', paint);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { cur = (cur + 1) % Math.max(1, hits.length); mark(); e.preventDefault(); }
      if (e.key === 'ArrowUp') { cur = (cur - 1 + Math.max(1, hits.length)) % Math.max(1, hits.length); mark(); e.preventDefault(); }
      if (e.key === 'Enter') { run(cur); e.preventDefault(); }
    });
    listEl.addEventListener('click', function (e) { var b = e.target.closest('.pal-o'); if (b) run(+b.dataset.i); });
    input.value = prefill || '';
    paint();
    input.focus();
  }

  function showKeys() {
    drawer({
      title: 'Keyboard shortcuts',
      sub: 'Single keys work whenever you are not typing',
      body: '<div class="keys"><span>Search and commands</span><span><kbd>Ctrl</kbd> <kbd>K</kbd></span>'
        + SHORTCUTS.map(function (s) { return '<span>' + esc(s.label) + '</span><span><kbd>' + esc(s.key.toUpperCase()) + '</kbd></span>'; }).join('')
        + '<span>This list</span><span><kbd>?</kbd></span><span>Close a panel</span><span><kbd>Esc</kbd></span></div>'
    });
  }

  // ── Staggered Skeleton Plan ──
  var PLAN = {
    skeleton: function () {
      var deptSk = (store.depts.length ? store.depts : [1, 2, 3, 4, 5, 6, 7]).map(function (_, idx) {
        return '<span class="col">' + sk('100%', 50 + (idx % 4) * 20) + sk('80%', 30) + '</span>';
      }).join('');
      return ''
        + '<section class="muster" data-slot="muster"><div>' + sk('80%', 24) + sk('55%', 56, 'margin-top:16px') + sk('90%', 12, 'margin-top:18px') + sk('65%', 12, 'margin-top:8px') + sk('70%', 36, 'margin-top:20px') + '</div>'
        + '<div class="field-wrap"><div class="columns">' + deptSk + '</div></div></section>'
        + '<div class="dock" data-slot="dock">' + sk('100%', 104).repeat(6) + '</div>'
        + '<div class="stats" data-slot="stats">' + sk('100%', 124).repeat(4) + '</div>'
        + '<section class="card" id="mu-analytics" data-slot="analytics"><div class="card-hd">' + sk('200px', 20) + '</div><div class="filters">' + sk('100%', 46).repeat(6) + '</div><div class="card-bd" style="display:flex;gap:8px;align-items:flex-end;height:266px">'
        + Array.from({ length: 18 }, function (_, i) { return sk('auto', 80 + (i * 53) % 150, 'flex:1 1 0;min-width:0'); }).join('') + '</div></section>'
        + '<div class="row r2"><section class="card tall" id="mu-inbox" data-slot="inbox">' + listSk(6) + '</section><section class="card tall" id="mu-defaulters" data-slot="defaulters">' + listSk(6) + '</section></div>'
        + '<div class="row r3"><section class="card" data-slot="depts">' + listSk(5) + '</section><section class="card" data-slot="activity">' + listSk(5) + '</section><section class="card" data-slot="system">' + listSk(5) + '</section></div>';
    },
    steps: [
      ['muster', 180, drawMuster],
      ['dock', 260, drawDock],
      ['stats', 340, drawStats],
      ['analytics', 480, drawAnalytics],
      ['inbox', 560, drawInbox],
      ['defaulters', 620, drawDefaulters],
      ['depts', 680, drawDeptBars],
      ['activity', 740, drawActivity],
      ['system', 800, drawSystem]
    ]
  };

  function chrome() {
    var dObj = fromIso(store.todayISO);
    var dateB = $('#mu-date-label');
    var acadSm = $('#mu-acad-label');
    if (dateB) dateB.textContent = dayName(dObj) + ' ' + dObj.getFullYear();
    if (acadSm) acadSm.textContent = store.academicYear ? ('Academic year ' + store.academicYear) : 'Live institution register';

    var deptSel = $('#mu-dept');
    if (deptSel) {
      var optsHtml = opt('all', 'All departments', state.dept) + store.depts.map(function (d) { return opt(d.id, d.code + ' — ' + d.name, state.dept); }).join('');
      if (deptSel.dataset.opts !== optsHtml) {
        deptSel.dataset.opts = optsHtml;
        deptSel.innerHTML = optsHtml;
      }
      deptSel.value = state.dept;
    }
  }

  function render() {
    var mine = ++_generation;
    var page = document.getElementById('mu-page');
    if (!page) return;
    page.innerHTML = PLAN.skeleton();
    page.setAttribute('aria-busy', 'true');
    var refBtn = document.getElementById('mu-refresh');
    if (refBtn) refBtn.classList.add('spin');

    var dataReady = fetchAllDashboardData();
    dataReady.then(function () {
      if (mine !== _generation) return;
      chrome();
      PLAN.steps.forEach(function (step, i) {
        var slot = step[0], delay = Math.max(40, step[1] - 160), draw = step[2];
        setTimeout(function () {
          if (mine !== _generation) return;
          var el = $('[data-slot="' + slot + '"]', page);
          if (!el) return;
          delete el.dataset.ready;
          delete el.dataset.sig;
          el.classList.remove('noanim');
          draw(el);
          el.dataset.drawn = '1';
          if (i === PLAN.steps.length - 1) {
            page.removeAttribute('aria-busy');
            if (refBtn) refBtn.classList.remove('spin');
          }
        }, delay);
      });
    });
    chrome();
  }

  function refreshAll() {
    var page = document.getElementById('mu-page');
    if (!page) return;
    PLAN.steps.forEach(function (step) {
      var slot = step[0], draw = step[2];
      var el = $('[data-slot="' + slot + '"]', page);
      if (el && el.dataset.drawn && slot !== 'dock') draw(el);
    });
    chrome();
  }

  var whenDrawn = function (slot, fn) {
    var run = function () {
      var el = $('#mu-page [data-slot="' + slot + '"]');
      if (el && el.dataset.drawn) { fn(el); return true; }
      return false;
    };
    if (!run()) {
      var t = setInterval(function () { if (run()) clearInterval(t); }, 80);
      setTimeout(function () { clearInterval(t); }, 4000);
    }
  };

  var jump = function (slot, sel) {
    closeOverlay();
    whenDrawn(slot, function () { flashTo(sel); });
  };

  function focusDept(k) {
    state.dept = state.dept === k ? 'all' : k;
    state.cls = 'all';
    state.subject = 'all';
    refreshAll();
    refreshAnalytics();
  }

  function openInbox(tab) {
    state.inbox = tab;
    closeOverlay();
    whenDrawn('inbox', function (el) {
      drawInbox(el);
      flashTo('#mu-inbox');
    });
  }

  function findDefaulter() {
    closeOverlay();
    whenDrawn('defaulters', function (el) {
      var box = document.getElementById('mu-defaulters');
      if (box) box.scrollIntoView({ behavior: still() ? 'auto' : 'smooth', block: 'start' });
      var inp = $('#d-q', el);
      if (inp) inp.focus({ preventScroll: true });
    });
  }

  function readNotice(id) {
    if (window.MusterNotifications) window.MusterNotifications.openNext(id);
    window.toggleNotificationDropdown();
  }

  function markAllRead() {
    closeOverlay();
    authFetch('/api/inbox/read', { method: 'POST', body: '{}' }).then(function () {
      DB.set('notifications', getNotifs().map(function (n) { return Object.assign({}, n, { state: 'read' }); }));
      refreshAll();
      toast('All marked read');
    }).catch(function (err) {
      if (typeof window.dbToast === 'function') window.dbToast('Couldn’t mark them as read', 'error', err);
    });
  }

  function copyCsv() {
    var list = defaultersNow();
    copyText(
      ['Name,Register No,Class,Department,Attendance %']
        .concat(list.map(function (d) { return [d.name, d.regNo || '', d.className || '', d.deptName || '', d.pct].join(','); }))
        .join('\n'),
      list.length + ' rows copied. Paste them into a sheet.'
    );
  }

  var ACT = {
    'add-student': function () { if (typeof window.shiftToMenu === 'function') window.shiftToMenu('m-add-student', 'students'); },
    'add-teacher': function () { if (typeof window.shiftToMenu === 'function') window.shiftToMenu('m-add-teacher', 'teachers'); },
    find: findDefaulter,
    'notify-all': notifyAll,
    notify: function (d) { notifyDrawer(d.id); },
    grievances: function () { openInbox('grv'); },
    analytics: function () { window.nav('reports'); },
    stat: function (d) {
      var map = {
        students: findDefaulter,
        departments: function () { jump('depts', '[data-slot="depts"]'); },
        teachers: function () { openInbox('reg'); },
        classes: function () { jump('analytics', '#mu-analytics'); }
      };
      if (map[d.v]) map[d.v]();
    },
    student: function (d) { studentDrawer(d.id); },
    focus: function (d) { focusDept(d.v); },
    mode: function (d) { state.mode = d.v; refreshAll(); refreshAnalytics(); },
    view: function (d) { state.view = d.v; refreshAll(); },
    range: function (d) {
      state.range = d.v;
      if (RANGES[d.v]) {
        state.from = RANGES[d.v][1];
        state.to = RANGES[d.v][2];
      }
      refreshAll();
      refreshAnalytics();
    },
    inbox: function (d) { state.inbox = d.v; refreshAll(); },
    read: function (d) { readNotice(d.id); },
    'read-all': markAllRead,
    ticket: function (d) { ticketDrawer(d.id); },
    'dev-yes': function (d) { decideDevice(d.id, true); },
    'dev-no': function (d) { decideDevice(d.id, false); },
    csv: copyCsv
  };

  function bindOnce() {
    if (_bound) return;
    _bound = true;

    var searchBtn = document.getElementById('mu-search-btn');
    if (searchBtn) searchBtn.onclick = function () { palette(); };
    var keysBtn = document.getElementById('mu-keys-btn');
    if (keysBtn) keysBtn.onclick = showKeys;
    var refBtn = document.getElementById('mu-refresh');
    if (refBtn) refBtn.onclick = render;
    var deptSel = document.getElementById('mu-dept');
    if (deptSel) {
      deptSel.onchange = function (e) {
        state.dept = 'all';
        if (e.target.value === 'all') {
          state.cls = 'all';
          state.subject = 'all';
          refreshAll();
          refreshAnalytics();
        } else {
          focusDept(e.target.value);
        }
      };
    }

    var dashRoot = document.getElementById('pg-dash');
    if (dashRoot) {
      dashRoot.addEventListener('click', function (e) {
        var b = e.target.closest('[data-act]');
        if (b && !b.disabled && ACT[b.dataset.act]) ACT[b.dataset.act](b.dataset, b);
      });
      var _dateFilterTimer = null;
      dashRoot.addEventListener('change', function (e) {
        var key = e.target.dataset && e.target.dataset.filter;
        if (!key) return;
        var v = e.target.value;
        if (!v) return;
        state[key] = v;
        if (key === 'dept') { state.cls = 'all'; state.subject = 'all'; }
        if (key === 'batch') { state.cls = 'all'; }
        if (key === 'cls' && v !== 'all') {
          var foundCls = store.classesCache.find(function (c) { return (c.classTrackId || c._id) === v; });
          if (foundCls && foundCls.deptId) state.dept = String(foundCls.deptId);
        }
        // BUG-009: Debounce date inputs so typing a full date never steals focus or swaps values mid-keystroke
        if (key === 'from' || key === 'to') {
          state.range = '';
          clearTimeout(_dateFilterTimer);
          _dateFilterTimer = setTimeout(function () {
            if (state.from && state.to && state.from > state.to) {
              refreshAll();
              return;
            }
            refreshAnalytics();
          }, 550);
          return;
        }
        refreshAll();
        refreshAnalytics();
      });
    }

    document.addEventListener('click', function (e) {
      if (!_overlay) return;
      var b = e.target.closest('[data-act]');
      if (b && _overlay.contains(b) && !b.disabled && ACT[b.dataset.act]) {
        ACT[b.dataset.act](b.dataset, b);
      }
    });

    shortcut('s', 'Add a student', function () { ACT['add-student'](); });
    shortcut('t', 'Add a teacher', function () { ACT['add-teacher'](); });
    shortcut('n', 'Notify missing registers', notifyAll);
    shortcut('g', 'Grievances', function () { openInbox('grv'); });
    shortcut('d', 'Trust and devices', function () { openInbox('dev'); });
    shortcut('w', 'Open the Timetable', function () { var w = $('.key[data-key="w"]'); if (w) w.click(); });
    shortcut('a', 'Analytics', function () { jump('analytics', '#mu-analytics'); });
    shortcut('v', 'Chart or table', function () { state.view = state.view === 'chart' ? 'table' : 'chart'; refreshAll(); });
    shortcut('f', 'Find a defaulter', findDefaulter);
    shortcut('r', 'Refresh', render);

    document.addEventListener('keydown', function (e) {
      if (!isDashActive()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); palette(); return; }
      if (e.key === 'Escape') { closeOverlay(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey || _overlay) return;
      if (e.target.closest('input,select,textarea,[contenteditable]')) return;
      if (e.key === '?') { showKeys(); return; }
      var s = SHORTCUTS.find(function (x) { return x.key.toLowerCase() === e.key.toLowerCase(); });
      if (s) {
        e.preventDefault();
        s.run();
        var tile = $('#pg-dash .key[data-key="' + s.key + '"]');
        if (tile) {
          tile.classList.remove('flash');
          void tile.offsetWidth;
          tile.classList.add('flash');
        }
      }
    });
  }

  window.MusterAdminDashboard = {
    init: function () {
      bindOnce();
      render();
    },
    refreshNotifications: function () {
      var el = $('#mu-page [data-slot="inbox"]');
      if (el && el.dataset.drawn) drawInbox(el);
    }
  };
})();
