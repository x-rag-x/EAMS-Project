/**
 * public/js/pages/timetable.dashboard.js
 * Redesigned Weft Timetable Dashboard (dashboard view), matching dev/plan/ongoing/dashboard
 * and wired to live EAMS Timetable cockpit, slot-source, approvals, and versions APIs.
 * The controller Overview shows the production dashboard too: controller.day.js gives the bridge a `host`
 * { actions, tiles, freeLabel, nudge, shortcuts } that replaces what only works on the Timetable page.
 */
(function () {
  'use strict';

  var DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var FULL_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var AG_STEPS = ['Placing lab blocks', 'Balancing faculty load', 'Checking rooms', 'Scoring options'];

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var esc = function (s) {
    return typeof window.esc === 'function'
      ? window.esc(s)
      : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
  };
  var ico = function (n) { return '<re-icon icon="' + esc(n) + '"></re-icon>'; };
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
  var plural = function (k, one, many) { return k + ' ' + (k === 1 ? one : many); };
  var hm = function (s) {
    var m = String(s || '').trim().match(/^(\d{1,2}):(\d{2})/);
    return m ? (+m[1] * 60 + +m[2]) : 510;
  };
  var clock = function (m) {
    var mm = Math.max(0, Math.min(23 * 60 + 59, Math.round(m)));
    return String(Math.floor(mm / 60)).padStart(2, '0') + ':' + String(mm % 60).padStart(2, '0');
  };

  var localStore = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };

  var wf = {
    lens: 'production',
    dept: 'all',
    years: 'all',
    t: 600,
    now: 600,
    live: true,
    hl: null,
    needs: 'all',
    calDay: new Date().getDate(),
    nudged: new Set(),
    gen: null,
    devEntries: [],
    prodEntries: [],
    devLoaded: false
  };

  var _generation = 0;
  var _overlay = null;
  var _lastFocus = null;
  var _boundGlobal = false;
  var _boundRoot = null;
  var _tickTimer = null;

  function B() { return window.WeftTimetableBridge || {}; }
  function host() { return B().host || {}; }
  function mainState() { return B().state || window.state || {}; }
  function masterData() { return B().getMasterData ? B().getMasterData() : (window._masterData || { departments: [], classes: [], subjects: [], teachers: [], rooms: [] }); }

  function isWeftActive() {
    var st = mainState();
    return st.view === 'dashboard' && Boolean($('.wf-dash'));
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
        drawer({ title: 'Copy this text', body: '<div class="field"><textarea rows="14" readonly>' + esc(text) + '</textarea></div>' });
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
    _overlay.className = 'wf-layer';
    _overlay.innerHTML = inner;
    _overlay.addEventListener('mousedown', function (e) { if (e.target === _overlay) closeOverlay(); });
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
    if (closeBtn) { closeBtn.onclick = closeOverlay; closeBtn.focus(); }
    return o;
  }

  function flashTo(sel) {
    var root = $('.wf-dash');
    var n = $(sel, root || document);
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

  var sk = function (w, h, extra) { return '<i class="sk" style="width:' + w + ';height:' + h + 'px;' + (extra || '') + '"></i>'; };
  var listSk = function (k) {
    return '<div class="card-hd">' + sk('140px', 18) + '</div>' + ('<div class="item" style="animation:none">' + sk('34px', 34) + '<div class="body">' + sk('70%', 11) + sk('45%', 9, 'margin-top:7px') + '</div></div>').repeat(k);
  };

  // ── Timing Sets & Cockpit Data Adapter ──
  function getTimingSets() {
    var d = mainState().dashboardData || {};
    var raw = (Array.isArray(d.timingSets) && d.timingSets.length)
      ? d.timingSets
      : (Array.isArray(window.TIMING_SETS) && window.TIMING_SETS.length ? window.TIMING_SETS : null);
    if (!raw || !raw.length) {
      raw = [
        { code: 'SET_1', name: 'Years I & IV', periods: [['08:30', '09:15', 1], ['09:15', '10:00', 2], ['10:00', '10:15', 0, 'break'], ['10:15', '11:00', 3], ['11:00', '11:45', 4], ['11:45', '12:30', 5], ['12:30', '13:15', 0, 'lunch'], ['13:15', '14:00', 6], ['14:00', '14:45', 7], ['14:45', '15:00', 0, 'tea break'], ['15:00', '15:45', 8], ['15:45', '16:30', 9]].map(function (p) { return { start: p[0], end: p[1], periodNumber: p[2], isBreak: p[2] === 0, label: p[3] || ('Period ' + p[2]) }; }) }
      ];
    }
    return raw.map(function (s, idx) {
      var periods = (Array.isArray(s.periods) ? s.periods : []).map(function (p, pi) {
        var num = p.periodNumber !== undefined ? Number(p.periodNumber) : (pi + 1);
        var isBreak = Boolean(p.isBreak === true || p.type === 'break' || p.type === 'lunch' || p.type === 'tea' || num === 0);
        return {
          p: num,
          code: isBreak ? 'BRK' : ('P' + num),
          label: p.label || (isBreak ? (p.breakType && p.breakType !== 'None' ? p.breakType : 'break') : ('Period ' + num)),
          s: hm(p.start),
          e: hm(p.end),
          start: p.start,
          end: p.end,
          isBreak: isBreak
        };
      }).filter(function (p) { return p.e > p.s; }).sort(function (a, b) { return a.s - b.s; });
      return {
        code: String(s.code || ('SET_' + (idx + 1))),
        name: s.name || ('Set ' + (idx + 1)),
        teaching: periods.filter(function (p) { return !p.isBreak; }),
        breaks: periods.filter(function (p) { return p.isBreak; }),
        all: periods
      };
    });
  }

  function dayWindow(sets) {
    var s = 510, e = 990;
    sets.forEach(function (set) {
      set.all.forEach(function (p) {
        if (p.s < s) s = p.s;
        if (p.e > e) e = p.e;
      });
    });
    return { start: s, end: Math.max(s + 60, e) };
  }

  function setForClass(clsObj, sets) {
    if (typeof window.resolveTimingSetForClass === 'function' && clsObj) {
      var res = window.resolveTimingSetForClass(clsObj.className || clsObj.name || clsObj.classId, sets);
      if (res) {
        var found = sets.find(function (s) { return s.code === res.code; });
        if (found) return found;
      }
    }
    var own = clsObj && sets.find(function (s) { return s.code === clsObj.timingSetCode; });
    if (own) return own;
    var yr = String(clsObj && (clsObj.year || '')).toUpperCase();
    if (sets.length > 1 && (yr === '2' || yr === '3' || yr === 'II' || yr === 'III')) return sets[1];
    return sets[0];
  }

  function periodNow(setObj, t) {
    if (!setObj) return null;
    var tp = setObj.teaching.find(function (p) { return p.s <= t && t < p.e; });
    if (tp) return { p: tp.p, s: tp.s, e: tp.e, label: tp.label };
    var br = setObj.breaks.find(function (b) { return b.s <= t && t < b.e; });
    if (br) return { br: br.label, s: br.s, e: br.e };
    return null;
  }

  function cockpitData() {
    return mainState().dashboardData || {
      currentTimeStr: clock(wf.now),
      currentDay: FULL_DAYS[Math.max(0, new Date().getDay() - 1)] || 'Monday',
      targetDate: B().todayIST ? B().todayIST() : '',
      disruptions: { uncoveredSlots: [] },
      liveGrid: { classes: [] },
      absentCoverage: [],
      unmarkedAlerts: [],
      roomsMap: { freeNow: [], occupiedNow: [], maintenance: [] },
      smartBoardErrors: [],
      eventTicker: []
    };
  }

  function visDeptClasses() {
    var d = cockpitData();
    var md = masterData();
    var allGrid = Array.isArray(d.liveGrid && d.liveGrid.classes) ? d.liveGrid.classes : [];
    var depts = md.departments || [];
    var deptObj = wf.dept !== 'all' ? depts.find(function (dp) { return String(dp._id) === String(wf.dept); }) : null;
    if (!deptObj) return allGrid;
    var code = String(deptObj.code || '').toUpperCase();
    var name = String(deptObj.name || '').toUpperCase();
    return allGrid.filter(function (c) {
      var cc = String(c.deptCode || '').toUpperCase();
      var cn = String(c.deptName || '').toUpperCase();
      return cc === code || cn === name || String(c.deptId || '') === String(deptObj._id);
    });
  }

  function isLeaveRow(c) {
    return Boolean(c && (c.isLeave || c.dayType === 'leave'));
  }

  function isAllLeaveDay(rows) {
    var d = cockpitData();
    var list = rows || visDeptClasses();
    if (list.length) return list.every(isLeaveRow);
    return Boolean(d.isLeaveDay || d.dayType === 'leave');
  }

  function cleanLeaveReason(raw) {
    var s = String(raw || '').trim();
    if (!s || /^leave$/i.test(s)) return '';
    return s;
  }

  function dayLeaveReason(rows) {
    var d = cockpitData();
    var list = rows || visDeptClasses();
    var hit = list.find(function (c) { return isLeaveRow(c) && cleanLeaveReason(c.leaveReason); });
    return cleanLeaveReason((hit && hit.leaveReason) || d.leaveReason || '');
  }

  function flattenTodayBlocks() {
    var d = cockpitData();
    var sets = getTimingSets();
    var md = masterData();
    var classDocs = md.classes || [];
    var uncovSet = new Set((d.disruptions && d.disruptions.uncoveredSlots || []).map(function (u) {
      return String(u.classId) + '_P' + Number(u.periodNumber || u.period || 0);
    }));
    var blocks = [];
    visDeptClasses().forEach(function (cls, rIdx) {
      if (isLeaveRow(cls)) return;
      var clsDoc = classDocs.find(function (c) { return String(c._id) === String(cls.classId); }) || cls;
      var setObj = setForClass(clsDoc, sets);
      var pMap = {};
      setObj.teaching.forEach(function (tp) { pMap['P' + tp.p] = tp; });
      var seenRoot = new Set();
      setObj.teaching.forEach(function (tp) {
        var sl = cls.periods ? cls.periods['P' + tp.p] : null;
        if (!sl || sl.status === 'free' || sl.status === 'leave' || !sl.subject || sl.subject === 'Free' || sl.subject === 'Leave') return;
        var rootNum = Number(sl.spanRootPeriod || sl.period || tp.p);
        var rootKey = 'P' + rootNum;
        if ((sl.isSpanContinuation || Number(sl.spanIndex) > 0) && seenRoot.has(rootKey)) return;
        if (seenRoot.has(rootKey)) return;
        seenRoot.add(rootKey);
        var span = Math.max(1, Number(sl.span || 1));
        var startTp = pMap[rootKey] || tp;
        var endTp = pMap['P' + (rootNum + span - 1)] || startTp;
        var isUncov = false;
        for (var k = rootNum; k < rootNum + span; k++) {
          if (uncovSet.has(String(cls.classId) + '_P' + k)) { isUncov = true; break; }
        }
        blocks.push({
          key: String(cls.classId) + '-' + rootNum,
          classId: String(cls.classId),
          className: cls.className,
          rowIdx: rIdx,
          setCode: setObj.code,
          p: rootNum,
          len: span,
          s: startTp.s,
          e: Math.max(startTp.s + 15, endTp.e),
          sub: sl.subject,
          shortSub: typeof window.formatSubjectDisplay === 'function' ? (window.formatSubjectDisplay(sl.subject) || sl.subject) : sl.subject,
          t: sl.originalTeacher || sl.teacher || '',
          subT: sl.isSubstituted ? (sl.substituteTeacher || sl.teacher || '') : '',
          room: sl.room || '',
          type: (sl.type || '').toLowerCase() === 'activity' ? 'activity' : (sl.isLab ? 'lab' : 'theory'),
          isMarked: Boolean(sl.isMarked || sl.status === 'marked'),
          isLate: Boolean(sl.status === 'unmarked'),
          isGap: isUncov,
          isCancelled: sl.status === 'cancelled',
          rawStatus: sl.status
        });
      });
    });
    // Combine consecutive identical lab/double blocks for the same class (never across long lunch gaps)
    blocks.sort(function (a, b) {
      if (a.classId !== b.classId) return a.classId < b.classId ? -1 : 1;
      return a.s - b.s;
    });
    var merged = [];
    blocks.forEach(function (cur) {
      var prev = merged[merged.length - 1];
      var canMerge = prev
        && prev.classId === cur.classId
        && prev.p + prev.len === cur.p
        && (cur.s - prev.e) <= 25
        && String(prev.sub || '').trim().toLowerCase() === String(cur.sub || '').trim().toLowerCase()
        && prev.t === cur.t
        && prev.subT === cur.subT
        && prev.room === cur.room
        && prev.type === cur.type
        && prev.isMarked === cur.isMarked
        && prev.isLate === cur.isLate
        && prev.isGap === cur.isGap
        && prev.isCancelled === cur.isCancelled;
      if (canMerge) {
        prev.len += cur.len;
        prev.e = Math.max(prev.e, cur.e);
      } else {
        merged.push(cur);
      }
    });
    return merged;
  }

  function slotStatus(x, t) {
    if (x.type === 'activity') return t >= x.e ? 'actdone' : 'act';
    if (x.isGap) return 'gap';
    if (x.isMarked) return t >= x.e ? 'done' : 'live';
    if (x.subT) return t >= x.e ? 'done' : (t >= x.s ? 'live' : 'sub');
    if (t >= x.e) return 'late';
    if (t >= x.s) return 'open';
    return 'next';
  }

  var STATUS_TEXT = {
    done: 'Register taken',
    live: 'Running, register taken',
    open: 'Running, register not taken',
    late: 'Register overdue',
    gap: 'No teacher assigned',
    sub: 'Substitute assigned',
    next: 'Upcoming',
    act: 'Activity hour',
    actdone: 'Activity hour'
  };

  // A covered period counts as live or done by the clock alone, so its text claims no register
  function statusText(x, st) {
    if (x.subT && !x.isMarked && st === 'live') return 'Running, substitute teaching';
    if (x.subT && !x.isMarked && st === 'done') return 'Finished, substitute assigned';
    return STATUS_TEXT[st] || '';
  }

  // The hover text of a slot (js/shared/slotTip.shared.js shows it): the first line is the title
  function slotTipText(x, st) {
    var who = x.subT ? (x.subT + (x.t ? ' for ' + x.t : '')) : (x.isGap && x.t ? x.t + ' is away' : x.t);
    return [
      x.sub,
      x.className + ' · ' + (x.len > 1 ? 'Periods ' + x.p + '–' + (x.p + x.len - 1) : 'Period ' + x.p),
      clock(x.s) + '–' + clock(x.e),
      [who, x.room].filter(Boolean).join(' · '),
      statusText(x, st)
    ].filter(Boolean).join('\n');
  }

  function headline(sets, win) {
    if (isAllLeaveDay()) return 'College leave today.';
    if (wf.t < win.start) return 'Classes start at ' + clock(win.start) + '.';
    if (wf.t >= win.end) return 'Today is fully woven.';
    var a = periodNow(sets[0], wf.t);
    var b = sets[1] ? periodNow(sets[1], wf.t) : a;
    if (a && b && a.p && b.p) {
      return a.p === b.p ? ('Period ' + a.p + ' is running.') : ('Periods ' + Math.min(a.p, b.p) + ' and ' + Math.max(a.p, b.p) + ' are running.');
    }
    if (a && b && a.br && b.br) return 'Everyone is on ' + a.br + '.';
    if (a && a.br) return sets[0].name + ' is on ' + a.br + '.';
    if (b && b.br) return (sets[1] ? sets[1].name : 'Students') + ' on ' + b.br + '.';
    return 'Classes in progress.';
  }

  function subline(blocks) {
    if (isAllLeaveDay()) {
      var lr = dayLeaveReason();
      return lr ? (lr + ' · No classes scheduled.') : 'No classes scheduled.';
    }
    if (!blocks || !blocks.length) return 'No scheduled session data loaded.';
    var d = cockpitData();
    var g = (d.disruptions && d.disruptions.uncoveredSlots || []).filter(function (u) { return u.periodNumber ? true : true; }).length;
    var l = blocks.filter(function (x) { var st = slotStatus(x, wf.t); return st === 'late' || st === 'open'; }).length;
    var parts = [];
    if (g) parts.push(plural(g, 'period still needs a teacher', 'periods still need a teacher'));
    if (l) parts.push(plural(l, 'register is waiting', 'registers are waiting'));
    var s = parts.length ? (parts.join(' and ') + '.') : 'Every period has a teacher and every register is in.';
    var maint = (d.roomsMap && d.roomsMap.maintenance) || [];
    if (maint.length) s += ' Hall ' + maint[0].hallNo + ' is in maintenance.';
    return s;
  }

  // ── Production Renderers ──
  var tile = function (key, icon, title, sub, act) {
    return '<button type="button" class="key" data-key="' + esc(key) + '" data-act="' + esc(act) + '"><span class="ic">' + ico(icon) + '</span><span class="t"><b>' + esc(title) + '</b><small>' + esc(sub) + '</small></span>' + (key ? '<kbd>' + esc(key.toUpperCase()) + '</kbd>' : '') + '</button>';
  };

  function drawHero(el) {
    var d = cockpitData();
    var sets = getTimingSets().slice(0, 2);
    var win = dayWindow(sets);
    var blocks = flattenTodayBlocks();
    var uncov = (d.disruptions && d.disruptions.uncoveredSlots) || [];
    var g = uncov.length;

    if (!el.dataset.ready) {
      var dateHdr = typeof window.dashFormatHeaderDate === 'function'
        ? window.dashFormatHeaderDate(d.targetDate || mainState().dashboardDate)
        : (d.currentDay || 'Today');
      el.innerHTML =
        '<div class="in">'
        + '<div class="eyebrow"><span>' + esc(dateHdr) + '</span><span class="mono" data-f="clock"></span><span data-f="scrubbed"></span></div>'
        + '<h1 data-f="head"></h1><p data-f="sub"></p>'
        + '<div class="acts">'
        + '<button type="button" class="btn acc" data-act="cover"></button>'
        + '<button type="button" class="btn" data-act="free">' + ico('search') + esc(host().freeLabel || 'Find a free slot') + '</button>'
        + '<button type="button" class="btn" data-act="classes">' + ico('calendar') + 'Open a class</button>'
        + '</div>'
        + '</div>'
        + '<div class="sets">'
        + sets.map(function (s, i) {
          return '<div class="setc in" style="--i:' + (i + 1) + '">'
            + '<svg class="ring" viewBox="0 0 44 44"><circle class="bg" cx="22" cy="22" r="18"/><circle class="fg" data-f="ring' + i + '" cx="22" cy="22" r="18" stroke-dasharray="0 113.1"/></svg>'
            + '<div><b data-f="set' + i + '"></b><small data-f="left' + i + '"></small></div>'
            + '</div>';
        }).join('')
        + '</div>';
      el.dataset.ready = '1';
    }

    var f = function (k) { return $('[data-f="' + k + '"]', el); };
    f('clock').textContent = clock(wf.t);
    f('scrubbed').innerHTML = wf.live ? '' : (host().shortcuts === false ? '· previewing' : '· previewing, press <kbd>T</kbd> for now');
    f('head').textContent = headline(sets, win);
    f('sub').textContent = subline(blocks);
    var b = $('[data-act="cover"]', el);
    var allLeave = isAllLeaveDay();
    var leaveWhy = allLeave ? dayLeaveReason() : '';
    b.innerHTML = allLeave ? (ico('calendar') + 'Leave day') : (g ? (ico('user-x') + 'Cover ' + plural(g, 'period', 'periods')) : (ico('check') + 'All periods covered'));
    b.disabled = allLeave || !g;

    sets.forEach(function (s, idx) {
      var p = allLeave ? null : periodNow(s, wf.t);
      var frac = allLeave ? 0 : (p ? (wf.t - p.s) / Math.max(1, p.e - p.s) : (wf.t >= win.end ? 1 : 0));
      var ringEl = f('ring' + idx);
      if (ringEl) {
        requestAnimationFrame(function () {
          ringEl.setAttribute('stroke-dasharray', (frac * 113.1).toFixed(1) + ' 113.1');
        });
      }
      var setLbl = f('set' + idx);
      var leftLbl = f('left' + idx);
      if (setLbl) {
        setLbl.textContent = allLeave
          ? (s.name + ' · Leave')
          : (s.name + ' · ' + (p ? (p.p ? ('Period ' + p.p) : (p.br.charAt(0).toUpperCase() + p.br.slice(1))) : (wf.t >= win.end ? 'Day over' : 'Not started')));
      }
      if (leftLbl) {
        leftLbl.textContent = allLeave
          ? (leaveWhy || 'No classes scheduled')
          : (p ? (Math.round(p.e - wf.t) + ' min left, ends ' + clock(p.e)) : (wf.t >= win.end ? ('Ended ' + clock(win.end)) : ('First period ' + clock(win.start))));
      }
    });
  }

  function drawDock(el) {
    el.innerHTML = (host().tiles || []).map(function (t) { return tile('', t.icon, t.title, t.sub, t.act); }).join('') || [
      tile('s', 'user-x', 'Cover a period', 'Assign a substitute', 'cover'),
      tile('f', 'search', 'Free slot', 'Teachers and rooms', 'free'),
      tile('n', 'plus', 'New entry', 'Open Matrix editor', 'new'),
      tile('a', 'sparkles', 'Auto Gen', 'Fill the draft', 'autogen'),
      tile('e', 'copy', 'Copy summary', 'Today at a glance', 'summary'),
      tile('c', 'calendar', 'Class view', 'Any section', 'classes')
    ].join('');
    $$('.key', el).forEach(function (k, i) { k.classList.add('in'); k.style.setProperty('--i', i); });
  }

  function buildRoomsList() {
    var d = cockpitData();
    var md = masterData();
    var byHall = new Map();
    var add = function (r, stateKind, extra) {
      var hall = String(r.hallNo || r.name || '').trim();
      if (!hall) return;
      var cur = byHall.get(hall.toLowerCase()) || { hallNo: hall, buildingName: r.buildingName || '', type: r.type || 'Theory', state: 'free', cls: '', boardStatus: 'online' };
      if (stateKind) cur.state = stateKind;
      if (extra && extra.cls) cur.cls = extra.cls;
      if (r.boardStatus) cur.boardStatus = r.boardStatus;
      byHall.set(hall.toLowerCase(), cur);
    };
    (md.rooms || []).filter(function (r) { return r && r.status !== 'Inactive'; }).forEach(function (r) { add(r); });
    (d.roomsMap && d.roomsMap.freeNow || []).forEach(function (r) { add(r, 'free'); });
    (d.roomsMap && d.roomsMap.occupiedNow || []).forEach(function (r) { add(r, 'busy', { cls: r.className || '' }); });
    (d.roomsMap && d.roomsMap.maintenance || []).forEach(function (r) { add(r, 'maint'); });
    return Array.from(byHall.values()).sort(function (a, b) { return a.hallNo.localeCompare(b.hallNo, 'en', { numeric: true }); });
  }

  function drawKpis(el) {
    var sets = getTimingSets();
    var P = (sets[0] && sets[0].teaching) || [];
    var pCount = Math.max(1, P.length || 9);
    var blocks = flattenTodayBlocks();
    var rowsCount = Math.max(1, visDeptClasses().length);
    var rooms = buildRoomsList();
    var mids = P.length ? P.map(function (tp) { return (tp.s + tp.e) / 2; }) : Array.from({ length: 9 }, function (_, i) { return 530 + i * 50; });

    var runningAt = function (t) { return new Set(blocks.filter(function (b) { return b.s <= t && t < b.e; }).map(function (b) { return b.classId; })).size; };
    var started = blocks.filter(function (b) { return b.type !== 'activity' && b.s <= wf.t; });
    var regPct = started.length ? Math.round(started.filter(function (b) { var st = slotStatus(b, wf.t); return st === 'done' || st === 'live'; }).length / started.length * 100) : null; // null: no class has started yet
    var gapsCount = blocks.filter(function (b) { return b.isGap && b.e > wf.t; }).length;
    var waitCount = blocks.filter(function (b) { var st = slotStatus(b, wf.t); return st === 'late' || st === 'open'; }).length;
    var freeRoomsCount = rooms.filter(function (r) { return r.state === 'free'; }).length;

    var data = [
      { k: 'live', label: 'Classes in session', v: runningAt(wf.t), of: visDeptClasses().length, series: mids.map(runningAt) },
      { k: 'done', label: 'Registers taken', v: regPct, suffix: '%', series: P.map(function (tp) { var l = blocks.filter(function (b) { return b.p === tp.p && b.type !== 'activity'; }); return l.length ? l.filter(function (b) { return b.isMarked || b.subT; }).length / l.length : 0; }) },
      { k: 'gap', label: 'Need a teacher', v: gapsCount, tone: 'bad', series: P.map(function (tp) { return blocks.filter(function (b) { return b.p === tp.p && b.isGap; }).length; }) },
      { k: 'late', label: 'Registers waiting', v: waitCount, tone: 'warn', series: P.map(function (tp) { return blocks.filter(function (b) { return b.p === tp.p && (slotStatus(b, wf.t) === 'late' || slotStatus(b, wf.t) === 'open'); }).length; }) },
      { k: 'rooms', label: 'Free rooms', v: freeRoomsCount, of: rooms.length, series: mids.map(function () { return freeRoomsCount; }) }
    ];

    if (!el.dataset.ready) {
      el.innerHTML = data.map(function (d, i) {
        return '<button type="button" class="kpi in" style="--i:' + i + '" data-act="kpi" data-k="' + d.k + '" aria-pressed="false">'
          + '<span class="l">' + esc(d.label) + '</span>'
          + '<span class="v"><span data-f="v">0</span>' + (d.of !== undefined ? '<small data-f="of"></small>' : '') + '</span>'
          + '<span class="spark" style="--sp-n:' + pCount + '">' + '<i></i>'.repeat(pCount) + '</span>'
          + '</button>';
      }).join('');
      el.dataset.ready = '1';
    }

    var cur = periodNow(sets[0], wf.t);
    data.forEach(function (d) {
      var card = $('[data-k="' + d.k + '"]', el);
      if (!card) return;
      var ser = d.series.length ? d.series : [0];
      var max = Math.max.apply(null, [1].concat(ser));
      card.classList.toggle('bad', d.tone === 'bad' && d.v > 0);
      card.classList.toggle('warn', d.tone === 'warn' && d.v > 0);
      card.setAttribute('aria-pressed', wf.hl === d.k ? 'true' : 'false');
      var vEl = $('[data-f="v"]', card);
      if (d.v === null) { vEl.dataset.v = 0; vEl.textContent = '–'; }
      else countUp(vEl, d.v, { suffix: d.suffix || '' });
      if (d.of !== undefined) {
        var ofEl = $('[data-f="of"]', card);
        if (ofEl) ofEl.textContent = 'of ' + d.of;
      }
      $$('.spark i', card).forEach(function (bar, i) {
        var val = ser[i] || 0;
        bar.style.height = Math.max(3, val / max * 24) + 'px';
        bar.className = (cur && cur.p === i + 1) ? 'now' : ((P[i] && P[i].s > wf.t) ? 'later' : '');
        bar.title = 'Period ' + (i + 1);
      });
    });
  }

  function drawLoom(el) {
    var sets = getTimingSets();
    var win = dayWindow(sets);
    var pct = function (m) { return Math.max(0, Math.min(100, (m - win.start) / Math.max(1, win.end - win.start) * 100)); };
    var rows = visDeptClasses();
    var blocks = flattenTodayBlocks();
    var blocksByClass = new Map();
    blocks.forEach(function (b) {
      if (!blocksByClass.has(b.classId)) blocksByClass.set(b.classId, []);
      blocksByClass.get(b.classId).push(b);
    });

    var axisMarks = [];
    for (var m = win.start; m <= win.end; m += 60) axisMarks.push(m);
    if (axisMarks[axisMarks.length - 1] !== win.end) axisMarks.push(win.end);

    // A background refresh keeps the board as it is, unless the classes, leave state or times changed
    var anyLeave = rows.some(isLeaveRow) || isAllLeaveDay(rows);
    var allLeave = isAllLeaveDay(rows);
    var leaveWhy = dayLeaveReason(rows);
    var shape = JSON.stringify([rows.map(function (c) { return [c.classId, isLeaveRow(c), c.leaveReason || '']; }), blocks.map(function (b) { return [b.key, b.s, b.e]; }), allLeave, leaveWhy]);
    if (el.dataset.shape !== shape) delete el.dataset.ready;
    el.dataset.shape = shape;
    if (!el.dataset.ready) {
      if (allLeave) {
        var leavePill = 'College Leave' + (leaveWhy ? ' · ' + leaveWhy : '');
        var leaveSub = leaveWhy
          ? (leaveWhy + ' · No classes are scheduled today.')
          : 'No classes are scheduled today.';
        el.innerHTML =
          '<div class="card-hd"><h2>' + ico('grid') + 'Today on the loom</h2>'
          + '<span class="pill leave" title="' + esc(leavePill) + '">' + esc(leavePill) + '</span>'
          + '<span class="sp"></span></div>'
          + '<div class="loom-leave-banner" role="status" aria-live="polite">'
          + '<span class="ll-ico">' + ico('calendar') + '</span>'
          + '<div class="ll-copy"><b>College Leave</b><p>' + esc(leaveSub) + '</p></div>'
          + '</div>';
        el.dataset.ready = '1';
        return;
      }
      var md = masterData();
      var classDocs = md.classes || [];
      var legendItems = [['done', 'Register taken'], ['live', 'Running'], ['open', 'Running, no register'], ['late', 'Overdue'], ['gap', 'No teacher'], ['sub', 'Substitute'], ['next', 'Upcoming'], ['next t-lab', 'Upcoming lab'], ['act', 'Activity']];
      if (anyLeave) legendItems.push(['leave', 'Leave']);
      el.innerHTML =
        '<div class="card-hd"><h2>' + ico('grid') + 'Today on the loom</h2><span class="pill">' + rows.length + ' classes</span>'
        + (anyLeave ? '<span class="pill leave" title="' + esc(leaveWhy || 'Leave') + '">Leave' + (leaveWhy ? ' · ' + esc(leaveWhy) : '') + '</span>' : '')
        + '<span class="sp"></span>'
        + '<div class="loom-tools">'
        + '<div class="seg" role="group" aria-label="Year groups">'
        + [['all', 'All years']].concat(sets.map(function (s) { return [s.code, s.name]; })).map(function (p) {
          return '<button type="button" data-act="years" data-v="' + esc(p[0]) + '">' + esc(p[1]) + '</button>';
        }).join('')
        + '</div>'
        + '<button type="button" class="btn sm" data-act="now">' + ico('clock') + 'Now</button>'
        + '</div></div>'
        + '<div class="loom-scroll"><div class="loom weaving">'
        + '<div class="axis">' + axisMarks.map(function (am) {
          return '<span class="mono" style="left:' + pct(am) + '%">' + ((am === win.start || am === win.end) ? '' : clock(am)) + '</span>';
        }).join('') + '</div>'
        + (rows.length ? rows.map(function (c, r) {
          var clsDoc = classDocs.find(function (cd) { return String(cd._id) === String(c.classId); }) || c;
          var setObj = setForClass(clsDoc, sets);
          var cBlocks = blocksByClass.get(String(c.classId)) || [];
          var rowLeave = isLeaveRow(c);
          var rowReason = cleanLeaveReason(c.leaveReason || leaveWhy);
          var trackBody = rowLeave
            ? '<div class="cell s-leave" role="status" aria-label="' + esc(c.className + ', Leave' + (rowReason ? ', ' + rowReason : '')) + '" data-slot-tip="' + esc(['Leave', c.className, rowReason, 'No classes scheduled'].filter(Boolean).join('\n')) + '"><b>Leave</b>' + (rowReason ? '<small>' + esc(rowReason) + '</small>' : '') + '</div>'
            : cBlocks.map(function (x) {
              return '<button type="button" class="cell" data-act="slot" data-k="' + esc(x.key) + '" style="left:' + pct(x.s) + '%;width:calc(' + Math.max(2, pct(x.e) - pct(x.s)) + '% - 3px);--x:' + (pct(x.s) / 100).toFixed(3) + ';--r:' + r + '"><b></b><small></small></button>';
            }).join('');
          return '<div class="lrow' + (rowLeave ? ' is-leave' : '') + '" data-set="' + esc(setObj.code) + '">'
            + '<button type="button" class="lname" data-act="class" data-c="' + esc(c.classId) + '">' + esc(c.className) + '</button>'
            + '<div class="track">' + trackBody + '</div></div>';
        }).join('') : '<div class="empty">' + ico('calendar') + 'No classes timetabled for this day or department.</div>')
        + '<div class="thread-wrap"><div class="thread"><span class="knot"></span></div></div>'
        + '</div></div>'
        + '<div class="scrub"><span class="mono">' + clock(win.start) + '</span><input type="range" id="wf-scrub" min="' + win.start + '" max="' + win.end + '" aria-label="Preview the day at another time"><span class="mono">' + clock(win.end) + '</span></div>'
        + '<div class="legend">'
        + legendItems.map(function (p) {
          return '<span><i class="cell s-' + p[0] + '"></i>' + esc(p[1]) + '</span>';
        }).join('')
        + '</div>';
      el.dataset.ready = '1';
      setTimeout(function () { var l = $('.loom', el); if (l) l.classList.remove('weaving'); }, 2200);
      bindThread(el, win);
      requestAnimationFrame(function () {
        var sc = $('.loom-scroll', el);
        if (sc) sc.scrollLeft = Math.max(0, (sc.scrollWidth - sc.clientWidth) * pct(wf.t) / 100 - 40);
      });
    }

    var blockMap = new Map(blocks.map(function (b) { return [b.key, b]; }));
    $$('.cell[data-k]', el).forEach(function (b) {
      var x = blockMap.get(b.dataset.k);
      if (!x) return;
      var st = slotStatus(x, wf.t);
      var who = x.subT || x.t;
      b.className = 'cell s-' + st + (x.type === 'lab' ? ' t-lab' : '') + (x.subT ? ' swapped' : '');
      b.children[0].textContent = x.shortSub;
      b.children[1].textContent = x.type === 'activity' ? '' : (x.isGap ? 'No teacher' : ((x.room ? x.room + ' · ' : '') + initials(who)));
      b.setAttribute('aria-label', x.className + ', ' + clock(x.s) + ' to ' + clock(x.e) + ', ' + x.sub + ', ' + statusText(x, st));
      b.setAttribute('data-slot-tip', slotTipText(x, st));
    });

    var loom = $('.loom', el);
    if (loom) {
      if (wf.hl && wf.hl !== 'rooms') loom.dataset.hl = wf.hl;
      else delete loom.dataset.hl;
    }
    $$('.lrow', el).forEach(function (r) { r.hidden = wf.years !== 'all' && r.dataset.set !== wf.years; });
    $$('[data-act="years"]', el).forEach(function (b) { b.classList.toggle('on', b.dataset.v === wf.years); });
    var th = $('.thread', el), kn = $('.knot', el), sc = $('#wf-scrub', el);
    if (th) th.style.left = pct(wf.t) + '%';
    if (kn) kn.textContent = clock(wf.t);
    $$('.axis span', el).forEach(function (s, i) {
      s.classList.toggle('hid', Math.abs(axisMarks[i] - wf.t) < 28);
    });
    if (sc) {
      sc.value = wf.t;
      sc.style.setProperty('--p', pct(wf.t) + '%');
    }
  }

  function setTime(t, live) {
    var sets = getTimingSets();
    var win = dayWindow(sets);
    wf.t = Math.min(win.end, Math.max(win.start, Math.round(t)));
    wf.live = Boolean(live);
    refreshAll();
  }

  function bindThread(el, win) {
    var wrap = $('.thread-wrap', el), loom = $('.loom', el);
    if (!wrap || !loom) return;
    var at = function (e) {
      var r = wrap.getBoundingClientRect();
      return win.start + (e.clientX - r.left) / Math.max(1, r.width) * (win.end - win.start);
    };
    wrap.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      try { e.target.setPointerCapture(e.pointerId); } catch (err) {}
      loom.classList.add('dragging');
      loom.classList.remove('weaving');
      var move = function (ev) { setTime(at(ev)); };
      var up = function () {
        loom.classList.remove('dragging');
        e.target.removeEventListener('pointermove', move);
        e.target.removeEventListener('pointerup', up);
        e.target.removeEventListener('pointercancel', up);
      };
      e.target.addEventListener('pointermove', move);
      e.target.addEventListener('pointerup', up);
      e.target.addEventListener('pointercancel', up);
    });
    var sc = $('#wf-scrub', el);
    if (sc) sc.addEventListener('input', function (e) { loom.classList.remove('weaving'); setTime(+e.target.value); });
  }

  function needItems() {
    var d = cockpitData();
    var out = [];
    (d.disruptions && d.disruptions.uncoveredSlots || []).forEach(function (us) {
      var k = String(us.classId) + '_P' + Number(us.periodNumber || us.period || 0);
      out.push({
        tab: 'gap',
        tone: 'bad',
        icon: 'user-x',
        title: (us.className || 'Class') + ' · P' + (us.periodNumber || us.period || '') + ' ' + (us.subject || ''),
        sub: (us.teacher || 'Faculty') + ' is away',
        acts: '<button type="button" class="btn sm pri" data-act="assign" data-k="' + esc(k) + '">Assign</button>'
      });
    });
    (d.unmarkedAlerts || []).forEach(function (ua) {
      var k = String(ua.className || '') + '_' + String(ua.period || '');
      var sent = wf.nudged.has(k);
      out.push({
        tab: 'late',
        tone: 'warn',
        icon: 'clock',
        title: (ua.className || '') + ' · ' + (ua.period || '') + ' register overdue',
        sub: (ua.teacherName || ua.teacher || 'Faculty') + ' · ' + (ua.endedMinutesAgo || 0) + ' min since it ended',
        acts: '<button type="button" class="btn sm" data-act="nudge" data-k="' + esc(k) + '"' + (sent ? ' disabled' : '') + '>' + (sent ? ico('check') + 'Nudged' : 'Nudge') + '</button>'
      });
    });
    (d.roomsMap && d.roomsMap.maintenance || []).forEach(function (mr) {
      out.push({
        tab: 'room',
        tone: 'warn',
        icon: 'tool',
        title: 'Room ' + (mr.hallNo || '') + ' in maintenance',
        sub: plural(mr.affectedSlots || 0, 'period', 'periods') + ' affected · ' + (mr.statusReason || 'Maintenance'),
        acts: '<button type="button" class="btn sm" data-act="move-room" data-r="' + esc(mr.hallNo || '') + '">Move</button>'
      });
    });
    var ignored = mainState().ignoredBoardIds || new Set();
    (d.smartBoardErrors || []).filter(function (b) { return !ignored.has(String(b.boardId)); }).forEach(function (b) {
      out.push({
        tab: 'room',
        tone: b.severity === 'critical' ? 'bad' : 'warn',
        icon: 'monitor',
        title: 'Smart board ' + (b.roomHallNo || b.boardName || ''),
        sub: b.message || 'Offline',
        acts: '<button type="button" class="btn sm" data-act="ignore-board" data-id="' + esc(b.boardId) + '">Ignore</button>'
      });
    });
    return out;
  }

  function drawNeeds(el) {
    var all = needItems();
    var list = all.filter(function (i) { return wf.needs === 'all' || i.tab === wf.needs; });
    var bellDot = $('#wf-bell-n');
    if (bellDot) { bellDot.textContent = all.length; bellDot.hidden = !all.length; }
    var sig = wf.needs + JSON.stringify(all.map(function (i) { return [i.title, i.sub, i.acts]; }));
    if (!changed(el, sig)) return;
    var count = function (k) { return all.filter(function (i) { return k === 'all' || i.tab === k; }).length; };
    var top = ($('.scroll', el) && $('.scroll', el).scrollTop) || 0;
    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('inbox') + 'Needs you</h2><span class="sp"></span>'
      + '<div class="seg">'
      + [['all', 'All'], ['gap', 'Teachers'], ['late', 'Registers'], ['room', 'Rooms']].map(function (p) {
        return '<button type="button" class="' + (wf.needs === p[0] ? 'on' : '') + '" data-act="needs" data-v="' + p[0] + '">' + esc(p[1]) + ' ' + count(p[0]) + '</button>';
      }).join('')
      + '</div></div>'
      + '<div class="scroll" style="flex:1">'
      + (list.length ? list.map(function (i, x) {
        return '<div class="item" style="--i:' + x + '"><span class="mark ' + esc(i.tone) + '">' + ico(i.icon) + '</span><div class="body"><b>' + esc(i.title) + '</b><small>' + esc(i.sub) + '</small></div><div class="acts">' + i.acts + '</div></div>';
      }).join('') : '<div class="empty">' + ico('check-circle') + 'Nothing waiting on you here.</div>')
      + '</div>';
    var sc = $('.scroll', el);
    if (sc) sc.scrollTop = top;
  }

  function drawRooms(el) {
    var rooms = buildRoomsList();
    if (!changed(el, JSON.stringify(rooms.map(function (r) { return [r.hallNo, r.state, r.cls, r.boardStatus]; })))) return;
    var freeCount = rooms.filter(function (r) { return r.state === 'free'; }).length;
    var groupsMap = new Map();
    rooms.forEach(function (r) {
      var g = r.type === 'Lab' || r.hallNo.toLowerCase().indexOf('lab') !== -1 ? 'Labs' : (r.buildingName || 'Campus halls');
      if (!groupsMap.has(g)) groupsMap.set(g, []);
      groupsMap.get(g).push(r);
    });
    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('arrow-door-in') + 'Rooms right now</h2><span class="sp"></span><span class="pill ok">' + freeCount + ' free</span></div>'
      + '<div class="card-bd">'
      + (rooms.length ? Array.from(groupsMap.entries()).map(function (pair) {
        var g = pair[0], list = pair[1];
        return '<div class="rooms-g">' + esc(g) + '</div><div class="rooms">'
          + list.map(function (r) {
            var isLab = r.hallNo.toLowerCase().indexOf('lab') !== -1;
            var dotOff = r.boardStatus === 'offline';
            var subLbl = r.state === 'busy' ? r.cls : (r.state === 'maint' ? 'Repair' : 'Free');
            return '<button type="button" class="room ' + (r.state === 'busy' ? 'busy' : r.state === 'maint' ? 'maint' : '') + '" data-act="room" data-r="' + esc(r.hallNo) + '" title="' + esc(r.hallNo) + ': ' + esc(subLbl) + '">'
              + '<b>' + esc(r.hallNo) + '</b><small>' + esc(subLbl) + '</small>'
              + (isLab ? '' : '<i class="sbd ' + (dotOff ? 'off' : '') + '"></i>')
              + '</button>';
          }).join('')
          + '</div>';
      }).join('') : '<div class="empty">No rooms configured.</div>')
      + '<p class="muted" style="font-size:11px;margin-top:10px">The dot is the smart board: green is online, red needs attention.</p>'
      + '</div>';
  }

  function drawLeave(el) {
    var d = cockpitData();
    var leaves = Array.isArray(d.absentCoverage) ? d.absentCoverage : [];
    if (!changed(el, JSON.stringify(leaves.map(function (l) { return [l.teacherName, l.uncoveredCount]; })))) return;
    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('user-x') + 'Away today</h2><span class="sp"></span><span class="pill warn">' + leaves.length + ' teachers</span></div>'
      + (leaves.length ? leaves.map(function (l, i) {
        return '<div class="item" style="--i:' + i + ';align-items:flex-start"><span class="mark">' + esc(initials(l.teacherName)) + '</span><div class="body"><b>' + esc(l.teacherName) + '</b><small>' + esc((l.leaveType || 'Leave') + ' · ' + (l.reason || '')) + '</small>'
          + '<div class="chips">' + (l.slots || []).map(function (s) {
            return '<button type="button" class="chip ' + (s.hasSubstitute ? 'cov' : 'gap') + '" data-act="assign" data-k="' + esc(s.classId + '_P' + s.periodNumber) + '" title="' + esc(s.hasSubstitute ? ('Covered by ' + s.substituteTeacher) : 'Needs a teacher') + '">P' + esc(s.periodNumber) + ' ' + esc(s.className) + '</button>';
          }).join('') + '</div></div></div>';
      }).join('') : '<div class="empty">' + ico('check-circle') + 'No teachers on leave today.</div>')
      + '<div class="card-bd muted" style="font-size:11px;padding-top:8px">Dashed chips are covered. Red chips need a teacher.</div>';
  }

  function drawTicker(el) {
    var d = cockpitData();
    var logs = Array.isArray(d.eventTicker) ? d.eventTicker : [];
    if (!changed(el, JSON.stringify(logs.slice(0, 12).map(function (l) { return [l.id, l.time, l.action]; })))) return;
    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('history') + 'Activity</h2><span class="sp"></span><button type="button" class="link" data-act="notifs">All ' + ico('arrow-right') + '</button></div>'
      + '<div class="scroll" style="max-height:300px;padding-bottom:8px">'
      + (logs.length ? logs.slice(0, 12).map(function (l, i) {
        return '<div class="tick ' + (i === 0 ? 'new' : '') + '" style="--i:' + i + '"><time class="mono">' + esc(l.time || '') + ' · ' + esc(l.actor || 'System') + '</time>' + esc([l.action, l.details].filter(Boolean).join(' — ')) + '</div>';
      }).join('') : '<div class="empty">' + ico('clipboard-list') + 'No recent events today.</div>')
      + '</div>';
  }

  function drawCal(el) {
    var d = cockpitData();
    var targetIso = d.targetDate || mainState().dashboardDate || (B().todayIST ? B().todayIST() : '');
    var dt = targetIso ? new Date(targetIso + 'T00:00:00') : new Date();
    var yr = dt.getFullYear(), mth = dt.getMonth(), todayD = dt.getDate();
    var lead = (new Date(yr, mth, 1).getDay() + 6) % 7;
    var daysInMonth = new Date(yr, mth + 1, 0).getDate();
    var calEvents = {};
    var calLeave = isAllLeaveDay();
    var calReason = dayLeaveReason();
    calEvents[todayD] = [calLeave ? ('College Leave' + (calReason ? ' · ' + calReason : '')) : 'Active date shown on loom'];

    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('calendar-days') + esc(MN[mth] + ' ' + yr) + '</h2></div>'
      + '<div class="card-bd"><div class="cal">'
      + ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(function (x) { return '<span>' + x + '</span>'; }).join('')
      + '<span></span>'.repeat(lead)
      + Array.from({ length: daysInMonth }, function (_, i) {
        var dayNum = i + 1;
        var cls = (dayNum === todayD ? 'today ' : '') + (dayNum === wf.calDay ? 'sel-d ' : '') + ((dayNum + lead) % 7 === 0 ? 'sun ' : '') + (calEvents[dayNum] && dayNum !== todayD ? 'ev' : '');
        return '<button type="button" data-act="day" data-d="' + dayNum + '" class="' + cls + '">' + dayNum + '</button>';
      }).join('')
      + '</div>'
      + '<p style="margin-top:10px;font-size:12px"><b>' + wf.calDay + ' ' + esc(MN[mth].slice(0, 3)) + '</b> <span class="muted">' + esc((calEvents[wf.calDay] || ['Click a date to switch']).join(', ')) + '</span></p>'
      + '</div>';
  }

  // ── Development Lens (Drafting Table) ──
  function getDevEntriesList() {
    if (wf.devEntries && wf.devEntries.length) return wf.devEntries;
    if (typeof B().getAllClassesEntries === 'function') return B().getAllClassesEntries() || [];
    return [];
  }

  function findDevClashes() {
    var entries = getDevEntriesList().filter(function (e) { return e.teacher && e.type !== 'activity'; });
    var md = masterData();
    var depts = md.departments || [];
    var deptObj = wf.dept !== 'all' ? depts.find(function (dp) { return String(dp._id) === String(wf.dept); }) : null;
    var classes = md.classes || [];
    var allowedClassIds = deptObj ? new Set(classes.filter(function (c) { return String(c.deptId) === String(deptObj._id); }).map(function (c) { return String(c._id); })) : null;

    var byTeacherDay = new Map();
    entries.forEach(function (e) {
      if (allowedClassIds && !allowedClassIds.has(String(e.classId))) return;
      var k = String(e.teacher).trim().toLowerCase() + '|' + String(e.day);
      if (!byTeacherDay.has(k)) byTeacherDay.set(k, []);
      byTeacherDay.get(k).push(e);
    });
    var clashes = [];
    byTeacherDay.forEach(function (list) {
      for (var i = 0; i < list.length; i++) {
        for (var j = i + 1; j < list.length; j++) {
          var a = list[i], b = list[j];
          if (String(a.classId) === String(b.classId)) continue;
          if (a.combinedGroupId && b.combinedGroupId && String(a.combinedGroupId) === String(b.combinedGroupId)) continue;
          var aCombList = Array.isArray(a.combinedWith) ? a.combinedWith.map(String) : [];
          var bCombList = Array.isArray(b.combinedWith) ? b.combinedWith.map(String) : [];
          if (aCombList.indexOf(String(b.classId)) !== -1 || bCombList.indexOf(String(a.classId)) !== -1) continue;
          var rA = String(a.roomId || a.room || '').trim().toLowerCase();
          var rB = String(b.roomId || b.room || '').trim().toLowerCase();
          if (rA && rB && rA === rB) continue; // Combined class: one staff, one hall
          var pA = parseInt(String(a.period).replace(/\D/g, ''), 10) || 0;
          var pB = parseInt(String(b.period).replace(/\D/g, ''), 10) || 0;
          var sA = Number(a.duration || a.span || 1);
          var sB = Number(b.duration || b.span || 1);
          if (pA < pB + sB && pB < pA + sA) {
            clashes.push({ a: a, b: b, d: a.day, t: a.teacher });
          }
        }
      }
    });
    return clashes;
  }

  function computeDevStats() {
    var md = masterData();
    var depts = md.departments || [];
    var deptObj = wf.dept !== 'all' ? depts.find(function (dp) { return String(dp._id) === String(wf.dept); }) : null;
    var classes = (md.classes || []).filter(function (c) {
      return c.status !== 'archived' && (!deptObj || String(c.deptId) === String(deptObj._id));
    });
    var entries = getDevEntriesList();
    var total = Math.max(1, classes.length) * 54;
    var classIdSet = new Set(classes.map(function (c) { return String(c._id); }));
    var filled = entries.filter(function (e) { return classIdSet.has(String(e.classId)); }).reduce(function (s, e) { return s + Number(e.duration || e.span || 1); }, 0);
    var empty = Math.max(0, total - filled);
    var clashes = findDevClashes();

    var loadMap = new Map();
    entries.forEach(function (e) {
      if (!e.teacher || e.type === 'activity') return;
      if (deptObj && !classIdSet.has(String(e.classId))) return;
      var k = String(e.teacher).trim();
      loadMap.set(k, (loadMap.get(k) || 0) + Number(e.duration || e.span || 1));
    });
    var teachers = (md.teachers || []).filter(function (t) { return !deptObj || String(t.deptId) === String(deptObj._id); });
    var loads = teachers.map(function (t) {
      var name = t.fullName || t.name || t.username || 'Teacher';
      var limit = 22;
      return { name: name, dept: t.deptCode || t.department || '', role: t.designation || '', load: loadMap.get(name) || 0, limit: limit };
    }).sort(function (a, b) { return (b.load / b.limit) - (a.load / a.limit); });
    var over = loads.filter(function (l) { return l.load > l.limit; });
    var submitted = (mainState().commitApprovals || []).some(function (c) { return c.status === 'pending_approval'; });
    var ready = Math.min(100, Math.round(50 * Math.min(1, filled / total) + (clashes.length ? Math.max(0, 14 - 4 * clashes.length) : 20) + (over.length ? Math.max(0, 10 - 3 * over.length) : 10) + 10 + (submitted ? 10 : 0)));
    return { classes: classes, filled: filled, total: total, empty: empty, clashes: clashes, loads: loads, over: over, ready: ready, submitted: submitted };
  }

  function drawDraft(el) {
    var s = computeDevStats();
    var first = !el.dataset.ready;
    var C = 2 * Math.PI * 56;
    var wsName = mainState().activeWorkspaceTrackId || 'Development Workspace';
    if (first) {
      el.innerHTML =
        '<div class="ready in"><svg viewBox="0 0 132 132"><circle class="bg" cx="66" cy="66" r="56"/><circle class="fg" cx="66" cy="66" r="56" stroke-dasharray="0 ' + C + '"/></svg><div><b data-f="ready">0%</b><small>ready to publish</small></div></div>'
        + '<div class="in" style="--i:1"><span class="pill">' + ico('git-branch') + esc(wsName) + '</span><h1 data-f="head"></h1><p data-f="sub"></p>'
        + '<div class="acts">'
        + '<button type="button" class="btn pri" data-act="submit">' + ico('rocket') + 'Open approvals</button>'
        + '<button type="button" class="btn" data-act="autogen">' + ico('sparkles') + 'Auto Gen</button>'
        + '<button type="button" class="btn" data-act="diff">' + ico('columns') + 'Compare with live</button>'
        + '</div></div>'
        + '<ul class="checks in" style="--i:2" data-f="checks"></ul>';
      el.dataset.ready = '1';
    }
    var f = function (k) { return $('[data-f="' + k + '"]', el); };
    countUp(f('ready'), s.ready, { suffix: '%' });
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        var fg = $('.ready .fg', el);
        if (fg) fg.setAttribute('stroke-dasharray', (s.ready / 100 * C) + ' ' + C);
      });
    });
    var parts = [];
    if (s.clashes.length) parts.push(plural(s.clashes.length, 'clash', 'clashes'));
    if (s.empty) parts.push(plural(s.empty, 'empty period', 'empty periods'));
    f('head').textContent = s.submitted ? 'Submitted. Waiting for the HoD.' : (parts.length ? (parts.join(' and ') + ' to clear before approval.') : 'This draft is ready for the HoD.');
    f('sub').textContent = s.filled + ' of ' + s.total + ' periods are placed. Nothing here reaches Production until the draft is approved.';
    var checks = [
      { ok: !s.empty, text: s.empty ? (plural(s.empty, 'period is', 'periods are') + ' still empty') : 'Every period is filled', act: 'autogen', label: 'Auto Gen' },
      { ok: !s.clashes.length, text: s.clashes.length ? plural(s.clashes.length, 'teacher clash', 'teacher clashes') : 'No teacher clashes', act: 'clashes', label: 'Resolve' },
      { ok: !s.over.length, text: s.over.length ? (plural(s.over.length, 'teacher is', 'teachers are') + ' over their weekly limit') : 'Weekly load within limits', act: 'load', label: 'Review' },
      { ok: true, text: 'Workspace synced with database' },
      { ok: s.submitted, text: s.submitted ? 'Pending HoD approval' : 'HoD approval not requested' }
    ];
    f('checks').innerHTML = checks.map(function (c) {
      return '<li class="' + (c.ok ? 'ok' : '') + '"><i>' + ico(c.ok ? 'check' : 'alert-triangle') + '</i><span>' + esc(c.text) + '</span>' + (!c.ok && c.act ? '<button type="button" class="link" data-act="' + c.act + '">' + esc(c.label) + '</button>' : '') + '</li>';
    }).join('');
  }

  function drawDevDock(el) {
    el.innerHTML = [
      tile('c', 'calendar', 'Class view', 'Edit any section', 'classes'),
      tile('a', 'sparkles', 'Auto Gen', 'Fill empty periods', 'autogen'),
      tile('n', 'plus', 'New entry', 'Open Matrix editor', 'new'),
      tile('x', 'alert-triangle', 'Clashes', 'Guided fixes', 'clashes'),
      tile('f', 'search', 'Free slot', 'Teachers and rooms', 'free'),
      tile('e', 'copy', 'Copy summary', 'Today at a glance', 'summary')
    ].join('');
    $$('.key', el).forEach(function (k, i) { k.classList.add('in'); k.style.setProperty('--i', i); });
  }

  function drawSwatches(el) {
    var s = computeDevStats();
    var rows = s.classes;
    var entries = getDevEntriesList();
    var first = !el.dataset.ready;
    var sig = JSON.stringify(rows.map(function (c) { return c._id; })) + '|' + entries.length + '|' + s.clashes.length;
    if (!changed(el, sig)) return;
    el.dataset.ready = '1';
    var sets = getTimingSets();

    var byClassDayPeriod = new Map();
    entries.forEach(function (e) {
      var pStart = parseInt(String(e.period).replace(/\D/g, ''), 10) || 0;
      var span = Math.max(1, Number(e.duration || e.span || 1));
      var dName = String(e.day || '').slice(0, 3).toLowerCase();
      for (var o = 0; o < span; o++) {
        byClassDayPeriod.set(String(e.classId) + '|' + dName + '|' + (pStart + o), e);
      }
    });
    var clashCellSet = new Set();
    s.clashes.forEach(function (k) {
      [k.a, k.b].forEach(function (e) {
        var pStart = parseInt(String(e.period).replace(/\D/g, ''), 10) || 0;
        var span = Math.max(1, Number(e.duration || e.span || 1));
        var dName = String(e.day || '').slice(0, 3).toLowerCase();
        for (var o = 0; o < span; o++) clashCellSet.add(String(e.classId) + '|' + dName + '|' + (pStart + o));
      });
    });

    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('layers') + 'Class weave</h2><span class="muted" style="font-size:11.5px">Rows are Mon to Sat, columns are periods 1 to 9</span><span class="sp"></span>'
      + '<span class="muted hide-s" style="font-size:11px">Solid: theory, strongest: lab · faint: activity · outline: empty · coral: clash</span></div>'
      + '<div class="card-bd"><div class="swatches ' + (first ? 'weaving' : '') + '">'
      + rows.map(function (c, r) {
        var cid = String(c._id);
        var setObj = setForClass(c, sets);
        var filled = 0, cellsHtml = '', k = 0;
        var badKeys = new Set();
        s.clashes.forEach(function (cl) {
          if (String(cl.a.classId) === cid) badKeys.add(String(cl.a.day || '').slice(0, 3).toLowerCase() + '|' + cl.a.period);
          if (String(cl.b.classId) === cid) badKeys.add(String(cl.b.day || '').slice(0, 3).toLowerCase() + '|' + cl.b.period);
        });
        var bad = badKeys.size;
        for (var d = 0; d < 6; d++) {
          var dShort = DAYS[d].toLowerCase();
          for (var p = 1; p <= 9; p++) {
            var ck = cid + '|' + dShort + '|' + p;
            var hit = byClassDayPeriod.get(ck);
            if (hit) filled++;
            var cls = !hit ? 'none' : (clashCellSet.has(ck) ? 'clash' : (hit.isLab ? 'lab' : (hit.type === 'activity' ? 'act' : '')));
            cellsHtml += '<i class="' + cls + '" style="--k:' + (k++) + '"></i>';
          }
        }
        var shortSetName = String(setObj.name || setObj.code || '').replace(/\s*\(.*?\)\s*/g, '').replace(/^Timing\s+/i, '').trim() || setObj.code;
        var pill = bad ? '<span class="pill bad">' + plural(bad, 'clash', 'clashes') + '</span>' : (filled < 54 ? '<span class="pill warn">' + (54 - filled) + ' empty</span>' : '<span class="pill ok">' + ico('check') + 'Full</span>');
        return '<button type="button" class="sw ' + (first ? 'in' : '') + '" style="--i:' + (r % 6) + '" data-act="class" data-c="' + esc(cid) + '">'
          + '<div class="h"><span>' + esc(c.name) + '</span>' + pill + '</div>'
          + '<div class="weave-g" aria-hidden="true">' + cellsHtml + '</div>'
          + '<div class="f"><span>' + filled + '/54 periods</span><span>' + esc(shortSetName) + '</span></div>'
          + '</button>';
      }).join('')
      + '</div></div>';
  }

  function drawClashes(el) {
    var s = computeDevStats();
    if (!changed(el, JSON.stringify(s.clashes.map(function (k) { return [k.a.classId, k.a.period, k.b.classId, k.b.period, k.d, k.t]; })))) return;
    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('alert-triangle') + 'Clashes to resolve</h2><span class="sp"></span><span class="pill ' + (s.clashes.length ? 'bad' : 'ok') + '">' + s.clashes.length + '</span></div>'
      + '<div class="scroll" style="flex:1">'
      + (s.clashes.length ? s.clashes.map(function (k, i) {
        return '<div class="item" style="--i:' + i + '"><span class="mark bad">' + ico('user') + '</span><div class="body"><b>' + esc(k.t) + '</b><small>' + esc(k.d + ' ' + k.a.period + ' · ' + k.a.className + ' and ' + k.b.className) + '</small></div>'
          + '<div class="acts"><button type="button" class="btn sm pri" data-act="open-matrix" data-c="' + esc(k.a.classId) + '">Fix in Matrix</button></div></div>';
      }).join('') : '<div class="empty">' + ico('check-circle') + 'No teacher is booked twice.</div>')
      + '</div>';
  }

  function drawLoad(el) {
    var s = computeDevStats();
    var top = s.loads.slice(0, 8);
    if (!changed(el, JSON.stringify(top.map(function (t) { return [t.name, t.load]; })))) return;
    var max = Math.max.apply(null, [26].concat(top.map(function (t) { return t.load; })));
    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('users') + 'Faculty load</h2><span class="muted" style="font-size:11.5px">periods a week</span><span class="sp"></span><span class="muted" style="font-size:11.5px">top ' + top.length + ' of ' + s.loads.length + '</span></div>'
      + '<div style="padding-bottom:10px">'
      + (top.length ? top.map(function (t) {
        return '<button type="button" class="load" data-act="teacher" data-t="' + esc(t.name) + '"><span class="n">' + esc(t.name) + '<small>' + esc(t.role || t.dept) + '</small></span>'
          + '<span class="bar ' + (t.load > t.limit ? 'over' : '') + '" title="' + t.load + ' of ' + t.limit + '"><i style="width:' + (t.load / max * 100) + '%"></i><u style="left:' + (t.limit / max * 100) + '%"></u></span>'
          + '<span class="mono">' + t.load + '/' + t.limit + '</span></button>';
      }).join('') : '<div class="empty">No faculty workload data yet.</div>')
      + '</div>'
      + '<div class="card-bd muted" style="font-size:11px">The upright mark is each teacher’s weekly limit.</div>';
  }

  function drawAutogen(el) {
    var s = computeDevStats();
    if (!changed(el, String(s.empty))) return;
    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('sparkles') + 'Auto Gen</h2><span class="sp"></span><span class="pill">' + plural(s.empty, 'empty period', 'empty periods') + '</span></div>'
      + '<div class="card-bd">'
      + '<div class="steps"><span class="on">1 Set up</span><span>2 Generate</span><span>3 Choose</span></div>'
      + '<p class="muted" style="font-size:12.5px;margin-bottom:12px">Fills empty periods cleanly using the Auto Gen engine while preserving pinned lessons and avoiding clashes.</p>'
      + '<button type="button" class="btn pri" data-act="go-autogen">' + ico('play') + 'Open Auto Gen engine</button>'
      + '</div>';
  }

  function drawApprovals(el) {
    var approvals = (mainState().commitApprovals || []).filter(function (a) { return a.status === 'pending_approval'; });
    var versions = mainState().versions || [];
    if (!changed(el, JSON.stringify([approvals.length, versions.length]))) return;
    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('check-circle') + 'Approvals &amp; history</h2><span class="sp"></span><span class="pill ' + (approvals.length ? 'warn' : 'ok') + '">' + approvals.length + ' waiting</span></div>'
      + approvals.slice(0, 4).map(function (a, i) {
        return '<div class="item" style="--i:' + i + '"><div class="body"><b>' + esc(a.workspaceName || a.title || 'Submission') + '</b><small>' + esc((a.submittedByName || 'Coordinator') + ' · ' + (a.effectiveDate || '')) + '</small></div>'
          + '<div class="acts"><button type="button" class="btn sm pri" data-act="go-approvals">Review</button></div></div>';
      }).join('')
      + '<div class="scroll" style="max-height:230px;padding-block:6px;border-top:1px solid var(--br)">'
      + (versions.length ? versions.slice(0, 8).map(function (h, i) {
        return '<div class="tick" style="--i:' + i + '"><time class="mono">v' + esc(h.version || (versions.length - i)) + ' · ' + esc(h.publishedAt ? new Date(h.publishedAt).toLocaleDateString() : 'Draft') + '</time>' + esc(h.label || h.summary || 'Timetable snapshot') + (i === 0 ? ' <span class="pill">current</span>' : '') + '</div>';
      }).join('') : '<div class="empty">No version history yet.</div>')
      + '</div>';
  }

  function drawRecent(el) {
    var md = masterData();
    var recentIds = localStore.get('weft-recent-ids', []).filter(function (id) {
      return (md.classes || []).some(function (c) { return String(c._id) === String(id); });
    });
    if (!recentIds.length && md.classes && md.classes.length) {
      recentIds = md.classes.slice(0, 4).map(function (c) { return String(c._id); });
    }
    el.innerHTML =
      '<div class="card-hd"><h2>' + ico('history') + 'Recently opened</h2><span class="sp"></span><button type="button" class="link" data-act="classes">All classes ' + ico('arrow-right') + '</button></div>'
      + '<div class="card-bd" style="display:flex;gap:8px;flex-wrap:wrap">'
      + (recentIds.length ? recentIds.map(function (id) {
        var c = (md.classes || []).find(function (x) { return String(x._id) === String(id); });
        return c ? '<button type="button" class="btn" data-act="class" data-c="' + esc(c._id) + '">' + ico('calendar') + esc(c.name) + '</button>' : '';
      }).join('') : '<span class="muted">Open any class above to pin it here.</span>')
      + '</div>';
  }

  // ── Drawers ──
  function weekGrid(cellFn) {
    return '<div class="scroll-x"><table class="week"><thead><tr><th></th>' + [1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (p) { return '<th>P' + p + '</th>'; }).join('') + '</tr></thead><tbody>'
      + DAYS.map(function (day, d) {
        var cells = '';
        for (var p = 1; p <= 9;) {
          var c = cellFn(d, p);
          cells += c.html;
          p += c.span || 1;
        }
        return '<tr><th>' + day + '</th>' + cells + '</tr>';
      }).join('') + '</tbody></table></div>';
  }

  function classDrawer(classId) {
    var md = masterData();
    var c = (md.classes || []).find(function (x) { return String(x._id) === String(classId); });
    if (!c) return;
    var rec = localStore.get('weft-recent-ids', []);
    localStore.set('weft-recent-ids', [String(c._id)].concat(rec.filter(function (x) { return x !== String(c._id); })).slice(0, 5));
    var dev = wf.lens === 'development';
    var entries = (dev ? wf.devEntries : wf.prodEntries).filter(function (e) { return String(e.classId) === String(c._id); });
    var sets = getTimingSets();
    var setObj = setForClass(c, sets);
    var grid = weekGrid(function (d, p) {
      var dShort = DAYS[d].toLowerCase();
      var x = entries.find(function (y) {
        var yp = parseInt(String(y.period).replace(/\D/g, ''), 10) || 0;
        return String(y.day || '').slice(0, 3).toLowerCase() === dShort && yp === p;
      });
      if (!x) return { html: '<td class="none"></td>' };
      var span = Math.max(1, Number(x.duration || x.span || 1));
      return { span: span, html: '<td colspan="' + span + '" class="' + (x.isLab ? 'lab' : (x.type === 'activity' ? 'act' : '')) + '" title="' + esc(x.subject) + (x.teacher ? ', ' + esc(x.teacher) : '') + '"><b>' + esc(x.subject) + '</b><small>' + esc(x.teacher || '') + '</small></td>' };
    });
    var o = drawer({
      title: c.name,
      width: 760,
      sub: (dev ? 'Development draft' : 'Live timetable') + ' · ' + setObj.name,
      body: grid + '<p class="muted" style="font-size:11.5px;margin-top:10px">Open in Timetable Matrix to edit individual periods or drag slots.</p>',
      foot: '<button type="button" class="btn" data-x="copy">' + ico('copy') + 'Copy as text</button><button type="button" class="btn pri" data-x="matrix">' + ico('calendar') + 'Open in Matrix</button>'
    });
    o.addEventListener('click', function (e) {
      if (e.target.closest('[data-x="copy"]')) {
        var txt = DAYS.map(function (day) {
          var list = entries.filter(function (x) { return String(x.day || '').slice(0, 3).toLowerCase() === day.toLowerCase(); });
          return day + ': ' + list.map(function (x) { return x.period + ' ' + x.subject; }).join(', ');
        }).join('\n');
        copyText(txt, c.name + ' week copied');
      }
      if (e.target.closest('[data-x="matrix"]')) {
        closeOverlay();
        if (typeof B().openClassInMatrix === 'function') B().openClassInMatrix(String(c._id), c.name);
        else if (typeof B().switchTab === 'function') B().switchTab('grid');
      }
    });
  }

  function teacherDrawer(name) {
    var dev = wf.lens === 'development';
    var entries = (dev ? wf.devEntries : wf.prodEntries).filter(function (e) { return String(e.teacher || '').trim() === String(name).trim(); });
    var totalHrs = entries.reduce(function (s, e) { return s + Number(e.duration || e.span || 1); }, 0);
    var grid = weekGrid(function (d, p) {
      var dShort = DAYS[d].toLowerCase();
      var x = entries.find(function (y) {
        var yp = parseInt(String(y.period).replace(/\D/g, ''), 10) || 0;
        return String(y.day || '').slice(0, 3).toLowerCase() === dShort && yp === p;
      });
      if (!x) return { html: '<td class="act"></td>' };
      var span = Math.max(1, Number(x.duration || x.span || 1));
      return { span: span, html: '<td colspan="' + span + '" class="' + (x.isLab ? 'lab' : '') + '"><b>' + esc(x.className || '') + '</b><small>' + esc(x.subject || '') + '</small></td>' };
    });
    drawer({ title: name, width: 760, sub: totalHrs + ' periods this week', body: grid });
  }

  function slotDrawer(key) {
    var x = flattenTodayBlocks().find(function (b) { return b.key === key; });
    if (!x) return;
    var st = slotStatus(x, wf.t);
    var rows = [
      ['When', 'Period ' + x.p + (x.len > 1 ? '–' + (x.p + x.len - 1) : '') + ', ' + clock(x.s) + ' to ' + clock(x.e)],
      ['Room', x.room || 'Unassigned'],
      ['Teacher', x.t ? (x.subT ? (x.subT + ' (covering ' + x.t + ')') : x.t) : 'None needed']
    ];
    var acts = [];
    if (x.isGap) acts.push('<button type="button" class="btn pri" data-act="assign" data-k="' + esc(x.classId + '_P' + x.p) + '">' + ico('user') + 'Assign a substitute</button>');
    if (st === 'late' || st === 'open') acts.push('<button type="button" class="btn pri" data-act="nudge" data-k="' + esc(x.className + '_P' + x.p) + '">' + ico('bell') + 'Nudge the teacher</button>');
    acts.push('<button type="button" class="btn" data-act="class" data-c="' + esc(x.classId) + '">' + ico('calendar') + 'Class week</button>');
    drawer({
      title: x.sub,
      sub: x.className,
      body: '<div class="note ' + ((st === 'gap' || st === 'late') ? 'bad' : '') + '">' + ico('info-circle') + '<span>' + esc(STATUS_TEXT[st] || '') + '</span></div>'
        + rows.map(function (r) { return '<div class="item"><div class="body"><small>' + esc(r[0]) + '</small><b>' + esc(r[1]) + '</b></div></div>'; }).join(''),
      foot: acts.join('')
    });
  }

  function assignDrawer(key) {
    var parts = String(key).split('_P');
    var cid = parts[0], pNum = Number(parts[1] || 1);
    var d = cockpitData();
    var us = (d.disruptions && d.disruptions.uncoveredSlots || []).find(function (u) {
      return String(u.classId) === String(cid) && Number(u.periodNumber || u.period) === pNum;
    });
    if (!us) return toast('Period is already covered');
    var cands = [];
    (d.absentCoverage || []).forEach(function (ac) {
      (ac.slots || []).forEach(function (sl) {
        if (String(sl.classId) === String(cid) && Number(sl.periodNumber) === pNum) {
          cands = (sl.candidates || []).map(function (c) {
            return Object.assign({}, c, { origId: ac.teacherId, origName: ac.teacherName, room: sl.room || us.room });
          });
        }
      });
    });
    var o = drawer({
      title: 'Assign a substitute',
      sub: (us.className || '') + ' · P' + pNum + ' ' + (us.subject || ''),
      body: cands.length ? cands.map(function (t) {
        return '<div class="item"><span class="mark">' + esc(initials(t.teacherName)) + '</span><div class="body"><b>' + esc(t.teacherName) + '</b><small>Free now · ' + esc(t.deptCode || '') + '</small></div>'
          + '<div class="acts"><button type="button" class="btn sm pri" data-give="' + esc(t.teacherId) + '" data-gname="' + esc(t.teacherName) + '" data-oid="' + esc(t.origId) + '" data-oname="' + esc(t.origName) + '">Assign</button></div></div>';
      }).join('') : '<div class="empty">No free candidates listed. Use Find Substitute to search all staff.</div>',
      foot: '<button type="button" class="btn" data-x="finder">' + ico('search') + 'Open Substitute Finder</button>'
    });
    $('[data-x="finder"]', o).onclick = function () {
      closeOverlay();
      if (typeof B().openSubstituteFinderModal === 'function') {
        B().openSubstituteFinderModal({ classId: cid, section: cid, day: d.currentDay, period: 'P' + pNum, teacher: us.teacher, subject: us.subject }, { day: d.currentDay, period: 'P' + pNum });
      }
    };
    o.addEventListener('click', function (e) {
      var b = e.target.closest('[data-give]');
      if (!b) return;
      B().apiCall('POST', '/timetable/dashboard/quick-assign-substitute', {
        date: d.targetDate || mainState().dashboardDate,
        periodNumber: pNum,
        classId: cid,
        className: us.className,
        originalTeacherId: b.dataset.oid || '',
        originalTeacherName: b.dataset.oname || us.teacher || '',
        substituteTeacherId: b.dataset.give,
        substituteTeacherName: b.dataset.gname,
        subject: us.subject,
        room: us.room || ''
      }).then(function () {
        closeOverlay();
        var covLabel = us.className || '';
        toast(b.dataset.gname + ' now covers ' + covLabel + ' P' + pNum);
        B().reloadCockpit();
      }).catch(function () { toast('Could not assign substitute'); });
    });
  }

  function coverDrawer() {
    var d = cockpitData();
    var list = (d.disruptions && d.disruptions.uncoveredSlots) || [];
    if (!list.length) return toast('Every period already has a teacher');
    assignDrawer(String(list[0].classId) + '_P' + Number(list[0].periodNumber || list[0].period || 1));
  }

  function freeDrawer() {
    var sets = getTimingSets();
    var md = masterData();
    var teachers = md.teachers || [];
    var rooms = md.rooms || [];
    var entries = wf.lens === 'development' ? wf.devEntries : wf.prodEntries;
    var curP = periodNow(sets[0], wf.t);
    var o = drawer({
      title: 'Free slot finder',
      sub: 'Teachers and rooms with nothing timetabled',
      body: '<div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px">'
        + field('ff-d', 'Day', DAYS.map(function (d, i) { return opt(d, FULL_DAYS[i], DAYS[Math.max(0, new Date().getDay() - 1)] || 'Mon'); }).join(''))
        + field('ff-p', 'Period', [1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (p) { return opt('P' + p, 'P' + p, 'P' + ((curP && curP.p) || 1)); }).join(''))
        + '</div><div id="ff-out"></div>'
    });
    var paint = function () {
      var dayShort = $('#ff-d', o).value.toLowerCase();
      var pCode = $('#ff-p', o).value;
      var pNum = parseInt(pCode.replace(/\D/g, ''), 10) || 1;
      var busyT = new Set(), busyR = new Set();
      entries.forEach(function (e) {
        if (String(e.day || '').slice(0, 3).toLowerCase() !== dayShort) return;
        var sP = parseInt(String(e.period).replace(/\D/g, ''), 10) || 0;
        var sp = Math.max(1, Number(e.duration || e.span || 1));
        if (pNum >= sP && pNum < sP + sp) {
          if (e.teacher) busyT.add(String(e.teacher).trim().toLowerCase());
          if (e.room) busyR.add(String(e.room).trim().toLowerCase());
        }
      });
      var freeR = rooms.filter(function (r) { return r && r.status !== 'Inactive' && !busyR.has(String(r.hallNo || r.name).trim().toLowerCase()); });
      var freeT = teachers.filter(function (t) { return !busyT.has(String(t.fullName || t.name || '').trim().toLowerCase()); });
      $('#ff-out', o).innerHTML =
        '<h4 style="margin:12px 0 6px;font-size:13px">' + plural(freeR.length, 'free room', 'free rooms') + '</h4>'
        + '<div class="chips">' + freeR.slice(0, 24).map(function (r) { return '<span class="chip">' + esc(r.hallNo || r.name) + '</span>'; }).join('') + '</div>'
        + '<h4 style="margin:16px 0 0;font-size:13px">' + plural(freeT.length, 'free teacher', 'free teachers') + '</h4>'
        + freeT.slice(0, 20).map(function (t) {
          var tn = t.fullName || t.name || 'Teacher';
          return '<div class="item"><span class="mark">' + esc(initials(tn)) + '</span><div class="body"><b>' + esc(tn) + '</b><small>' + esc(t.deptCode || t.department || '') + '</small></div>'
            + '<div class="acts"><button type="button" class="btn sm" data-act="teacher" data-t="' + esc(tn) + '">Week</button></div></div>';
        }).join('');
    };
    $$('select', o).forEach(function (s) { s.onchange = paint; });
    paint();
  }

  function roomDrawer(hallNo) {
    var rooms = buildRoomsList();
    var rObj = rooms.find(function (r) { return r.hallNo === hallNo; }) || { hallNo: hallNo, state: 'free' };
    var blocks = flattenTodayBlocks().filter(function (b) { return b.room && b.room.toLowerCase() === hallNo.toLowerCase(); }).sort(function (a, b) { return a.s - b.s; });
    drawer({
      title: 'Room ' + hallNo,
      sub: rObj.state === 'busy' ? ('In use by ' + rObj.cls) : (rObj.state === 'maint' ? 'Under maintenance' : 'Free right now'),
      body: blocks.length ? blocks.map(function (x) {
        return '<div class="item"><span class="mark mono" style="width:52px;font-size:11px">' + clock(x.s) + '</span><div class="body"><b>' + esc(x.className + ' · ' + x.sub) + '</b><small>' + esc(x.subT || x.t || 'Activity') + '</small></div></div>';
      }).join('') : '<div class="empty">Nothing is timetabled here today.</div>'
    });
  }

  function diffDrawer() {
    var md = masterData();
    var prod = wf.prodEntries || [], dev = wf.devEntries || [];
    var sig = function (x) { return [x.day, x.period, x.subject, x.teacher].join('-'); };
    var rows = (md.classes || []).map(function (c) {
      var cid = String(c._id);
      var pSet = new Set(prod.filter(function (x) { return String(x.classId) === cid; }).map(sig));
      var dSet = new Set(dev.filter(function (x) { return String(x.classId) === cid; }).map(sig));
      var add = Array.from(dSet).filter(function (x) { return !pSet.has(x); }).length;
      var cut = Array.from(pSet).filter(function (x) { return !dSet.has(x); }).length;
      return { c: c, add: add, cut: cut };
    });
    drawer({
      title: 'Draft compared with live',
      sub: 'Entries that differ from Production, by class',
      body: rows.map(function (r) {
        return '<div class="item"><div class="body"><b>' + esc(r.c.name) + '</b><small>' + ((r.add || r.cut) ? '' : 'Same as live') + '</small></div>'
          + '<div class="acts">' + (r.add ? '<span class="pill ok">+' + r.add + ' new</span>' : '') + (r.cut ? '<span class="pill bad">−' + r.cut + ' removed</span>' : '')
          + '<button type="button" class="btn sm" data-act="class" data-c="' + esc(r.c._id) + '">Open</button></div></div>';
      }).join('')
    });
  }

  function notifDrawer() {
    var items = needItems();
    var d = cockpitData();
    drawer({
      title: 'Notifications',
      sub: items.length + ' need you',
      body: (items.length ? items.map(function (i) {
        return '<div class="item"><span class="mark ' + esc(i.tone) + '">' + ico(i.icon) + '</span><div class="body"><b>' + esc(i.title) + '</b><small>' + esc(i.sub) + '</small></div><div class="acts">' + i.acts + '</div></div>';
      }).join('') : '<div class="empty">Nothing urgent right now.</div>')
        + '<h4 style="margin:14px 0 4px;font-size:13px">Earlier</h4>'
        + (d.eventTicker || []).slice(0, 8).map(function (l) {
          return '<div class="item"><div class="body"><b>' + esc([l.action, l.details].filter(Boolean).join(' — ')) + '</b><small>' + esc((l.time || '') + ' · ' + (l.actor || '')) + '</small></div></div>';
        }).join('')
    });
  }

  function copySummary() {
    var d = cockpitData();
    var sets = getTimingSets();
    var win = dayWindow(sets);
    var blocks = flattenTodayBlocks();
    var uncov = (d.disruptions && d.disruptions.uncoveredSlots) || [];
    copyText(
      'Timetable, ' + (d.targetDate || '') + ', ' + clock(wf.t) + '\n'
      + headline(sets, win) + ' ' + subline(blocks) + '\n'
      + uncov.map(function (x) { return '- ' + (x.className || '') + ' P' + (x.periodNumber || x.period || '') + ' ' + (x.subject || '') + ': needs a teacher'; }).join('\n'),
      'Summary copied'
    );
  }

  // ── Command Palette & Shortcuts ──
  var SHORTCUTS = [];
  function shortcut(key, label, run) { SHORTCUTS.push({ key: key, label: label, run: run }); }

  function commandSource() {
    var md = masterData();
    var raw = [];
    if (wf.lens === 'production') {
      raw.push(['Cover uncovered periods', 'user-x', 'S', coverDrawer]);
    } else {
      raw.push(['Resolve clashes', 'alert-triangle', 'X', function () { ACT.clashes(); }]);
    }
    raw.push(
      ['Find a free slot', 'search', 'F', freeDrawer],
      ['New entry in Matrix', 'plus', 'N', function () { if (typeof B().switchTab === 'function') B().switchTab('grid'); }],
      ['Run Auto Gen', 'sparkles', 'A', function () { if (typeof B().switchTab === 'function') B().switchTab('autogen'); }],
      ['Copy today’s summary', 'copy', 'E', copySummary],
      wf.lens === 'production'
        ? ['Go to Development', 'settings', 'D', function () { setLens('development'); }]
        : ['Go to Production', 'check-circle', 'P', function () { setLens('production'); }],
      ['Keyboard shortcuts', 'key', '?', showKeys]
    );
    var list = raw.map(function (r) { return { group: 'Actions', label: r[0], icon: r[1], hint: r[2], run: r[3] }; });
    (md.classes || []).slice(0, 50).forEach(function (c) {
      list.push({ group: 'Classes', label: c.name, icon: 'calendar', hint: 'class', run: function () { classDrawer(c._id); } });
    });
    (md.teachers || []).slice(0, 50).forEach(function (t) {
      var tn = t.fullName || t.name || 'Teacher';
      list.push({ group: 'Teachers', label: tn, icon: 'teacher', hint: t.deptCode || t.department || '', run: function () { teacherDrawer(tn); } });
    });
    (md.rooms || []).slice(0, 50).forEach(function (r) {
      var hn = r.hallNo || r.name;
      list.push({ group: 'Rooms', label: hn, icon: 'arrow-door-in', hint: 'room', run: function () { roomDrawer(hn); } });
    });
    return list;
  }

  function palette(prefill) {
    var o = mountOverlay(
      '<div class="pal" role="dialog" aria-modal="true" aria-label="Search and commands">'
      + '<input id="wf-pal-q" placeholder="Search or run a command" autocomplete="off" aria-label="Search">'
      + '<div class="pal-list" role="listbox"></div>'
      + '<div class="pal-ft"><span><kbd>↑</kbd> <kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div>'
      + '</div>'
    );
    var input = $('#wf-pal-q', o), listEl = $('.pal-list', o), all = commandSource();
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
      }).join('') : '<div class="empty">Nothing matches. Try a class, a teacher or a room.</div>';
      mark();
    }
    var run = function (i) { var c = hits[i]; if (!c) return; closeOverlay(); c.run(); };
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
        + SHORTCUTS.map(function (s) {
          var kLbl = s.key === 'ArrowLeft' ? '←' : s.key === 'ArrowRight' ? '→' : s.key.toUpperCase();
          return '<span>' + esc(s.label) + '</span><span><kbd>' + esc(kLbl) + '</kbd></span>';
        }).join('')
        + '<span>This list</span><span><kbd>?</kbd></span><span>Close a panel</span><span><kbd>Esc</kbd></span></div>'
    });
  }

  // ── Plans & Render ──
  var PROD = {
    skeleton: function () {
      return ''
        + '<section class="hero" data-slot="hero"><div>' + sk('30%', 12) + sk('72%', 34, 'margin:14px 0') + sk('90%', 12) + sk('55%', 36, 'margin-top:18px') + '</div><div class="sets">' + sk('100%', 72) + sk('100%', 72) + '</div></section>'
        + '<div class="dock" data-slot="dock">' + sk('100%', 60).repeat(6) + '</div>'
        + '<div class="kpis" data-slot="kpis">' + ('<div class="kpi">' + sk('60%', 11) + sk('40%', 28, 'margin:8px 0') + sk('100%', 20) + '</div>').repeat(5) + '</div>'
        + '<section class="card" id="wf-loom" data-slot="loom"><div class="card-hd">' + sk('180px', 18) + '</div><div class="card-bd" style="display:grid;gap:9px">'
        + Array.from({ length: 8 }, function (_, i) {
          return '<div style="display:flex;gap:6px">' + sk('84px', 34, 'max-width:22%') + [13, 11, 14, 9, 16, 12].map(function (w, j) { return sk('auto', 34, 'flex:' + (w + (i + j) % 3) + ' 1 0;min-width:0'); }).join('') + '</div>';
        }).join('') + '</div></section>'
        + '<div class="row r2"><section class="card tall" id="wf-needs" data-slot="needs">' + listSk(5) + '</section><section class="card" id="wf-rooms" data-slot="rooms"><div class="card-hd">' + sk('150px', 18) + '</div><div class="card-bd"><div class="rooms">' + sk('100%', 46).repeat(12) + '</div></div></section></div>'
        + '<div class="row r3"><section class="card" data-slot="leave">' + listSk(3) + '</section><section class="card" data-slot="ticker">' + listSk(4) + '</section><section class="card" data-slot="cal">' + listSk(4) + '</section></div>';
    },
    steps: [['hero', 80, drawHero], ['dock', 150, drawDock], ['kpis', 230, drawKpis], ['loom', 330, drawLoom], ['needs', 420, drawNeeds], ['rooms', 490, drawRooms], ['leave', 560, drawLeave], ['ticker', 620, drawTicker], ['cal', 680, drawCal]]
  };

  var DEV = {
    skeleton: function () {
      return ''
        + '<section class="draft" data-slot="draft">' + sk('132px', 132, 'border-radius:50%') + '<div style="width:100%">' + sk('45%', 14) + sk('90%', 28, 'margin:14px 0') + sk('70%', 12) + sk('60%', 36, 'margin-top:14px') + '</div><div style="display:grid;gap:10px;width:100%">' + sk('100%', 18).repeat(5) + '</div></section>'
        + '<div class="dock" data-slot="ddock">' + sk('100%', 60).repeat(6) + '</div>'
        + '<section class="card" data-slot="swatches"><div class="card-hd">' + sk('150px', 18) + '</div><div class="card-bd"><div class="swatches">' + sk('100%', 112).repeat(12) + '</div></div></section>'
        + '<div class="row req"><section class="card tall" data-slot="clashes">' + listSk(3) + '</section><section class="card" data-slot="load">' + listSk(6) + '</section></div>'
        + '<div class="row req"><section class="card" id="wf-autogen" data-slot="autogen">' + listSk(2) + '</section><section class="card" id="wf-approvals" data-slot="approvals">' + listSk(4) + '</section></div>'
        + '<section class="card" data-slot="recent">' + listSk(1) + '</section>';
    },
    steps: [['draft', 80, drawDraft], ['ddock', 150, drawDevDock], ['swatches', 260, drawSwatches], ['clashes', 360, drawClashes], ['load', 440, drawLoad], ['autogen', 520, drawAutogen], ['approvals', 600, drawApprovals], ['recent', 660, drawRecent]]
  };

  function chrome() {
    var prod = wf.lens === 'production';
    var chipText = document.querySelector('#mode-status-chip .mode-status-text');
    if (chipText) {
      chipText.textContent = prod ? (wf.live ? 'Live timetable' : ('Previewing ' + clock(wf.t))) : (computeDevStats().submitted ? 'Waiting for approval' : 'Draft, unpublished');
    }
    var dashTools = document.getElementById('tt-dash-topbar-tools');
    if (dashTools) dashTools.style.display = isWeftActive() ? 'inline-flex' : 'none';
    var deptSel = document.getElementById('wf-dept');
    if (deptSel) {
      var u = mainState().user || (typeof window.getUser === 'function' ? window.getUser() : null);
      var isPrivileged = Boolean(u && (u.role === 'admin' || u.role === 'sudo' || u.isSudoAdmin || u.isAdmin || u.isPrincipal));
      var isTtcOnly = Boolean(u && u.isTimeTableCoordinator && !isPrivileged);
      if (isTtcOnly) {
        deptSel.style.display = 'none';
        wf.dept = 'all';
      } else {
        deptSel.style.display = '';
        var depts = masterData().departments || [];
        var html = opt('all', 'All departments', wf.dept) + depts.map(function (d) { return opt(d._id, d.code || d.name, wf.dept); }).join('');
        if (deptSel.dataset.opts !== html) { deptSel.dataset.opts = html; deptSel.innerHTML = html; }
        deptSel.value = wf.dept;
      }
    }
  }

  function render() {
    var mine = ++_generation;
    var page = $('#wf-page');
    if (!page) return;
    wf.lens = mainState().env === 'production' ? 'production' : 'development';
    var plan = wf.lens === 'production' ? PROD : DEV;
    page.dataset.lens = wf.lens;
    page.innerHTML = plan.skeleton();
    page.setAttribute('aria-busy', 'true');
    var refBtn = $('#wf-refresh');
    if (refBtn) refBtn.classList.add('spin');

    var d = cockpitData();
    if (d.currentTimeStr) {
      wf.now = hm(d.currentTimeStr);
      if (wf.live) wf.t = wf.now;
    }

    var dataPromise = Promise.resolve();
    if (wf.lens === 'development') {
      dataPromise = Promise.all([
        typeof B().loadSlotSource === 'function' ? B().loadSlotSource(true).then(function () {
          if (typeof B().getAllClassesEntries === 'function') wf.devEntries = B().getAllClassesEntries() || [];
        }).catch(function () {}) : Promise.resolve(),
        typeof B().loadCommitApprovals === 'function' ? B().loadCommitApprovals().catch(function () {}) : Promise.resolve(),
        typeof B().loadVersions === 'function' ? B().loadVersions().catch(function () {}) : Promise.resolve()
      ]);
    } else if (typeof B().getAllClassesEntries === 'function') {
      B().loadSlotSource(false).then(function () {
        wf.prodEntries = B().getAllClassesEntries() || [];
      }).catch(function () {});
    }

    dataPromise.then(function () {
      if (mine !== _generation) return;
      chrome();
      plan.steps.forEach(function (step, i) {
        var slot = step[0], delay = step[1], draw = step[2];
        setTimeout(function () {
          if (mine !== _generation) return;
          var el = $('[data-slot="' + slot + '"]', page);
          if (!el) return;
          delete el.dataset.ready;
          delete el.dataset.sig;
          el.classList.remove('noanim');
          draw(el);
          el.dataset.drawn = '1';
          if (i === plan.steps.length - 1) {
            page.removeAttribute('aria-busy');
            if (refBtn) refBtn.classList.remove('spin');
            chrome();
          }
        }, delay);
      });
    });
    chrome();
  }

  function refreshAll() {
    var page = $('#wf-page');
    if (!page) return;
    var plan = wf.lens === 'production' ? PROD : DEV;
    plan.steps.forEach(function (step) {
      var slot = step[0], draw = step[2];
      var el = $('[data-slot="' + slot + '"]', page);
      if (el && el.dataset.drawn && slot !== 'dock' && slot !== 'ddock') draw(el);
    });
    chrome();
  }

  function setLens(next) {
    if (wf.lens === next && mainState().env === next) return;
    if (typeof B().switchEnv === 'function' && mainState().env !== next) {
      B().switchEnv(next);
      return;
    }
    wf.lens = next;
    render();
  }

  function goTab(view) {
    closeOverlay();
    if (typeof B().switchTab === 'function') B().switchTab(view);
  }

  function openClassTab(classId) {
    closeOverlay();
    var md = masterData();
    var c = (md.classes || []).find(function (x) { return String(x._id) === String(classId); });
    if (classId && typeof B().openClassInMatrix === 'function') {
      B().openClassInMatrix(String(classId), c ? c.name : '');
    } else if (typeof B().switchTab === 'function') {
      B().switchTab('grid');
    }
  }

  var ACT = {
    cover: function () { goTab('attendance'); },
    free: function () { goTab('rooms'); },
    new: function () { goTab('grid'); },
    summary: copySummary,
    notifs: function () { goTab('approvals'); },
    diff: function () { goTab('approvals'); },
    classes: function () { goTab('grid'); },
    autogen: function () {
      if (wf.lens === 'development') { flashTo('#wf-autogen'); return; }
      setLens('development');
      setTimeout(function () { flashTo('#wf-autogen'); }, 700);
    },
    'go-autogen': function () { goTab('autogen'); },
    'go-approvals': function () { goTab('approvals'); },
    submit: function () { goTab('approvals'); },
    clashes: function () {
      if (wf.lens === 'development') { flashTo('[data-slot="clashes"]'); return; }
      setLens('development');
      setTimeout(function () { flashTo('[data-slot="clashes"]'); }, 700);
    },
    load: function () { goTab('workload'); },
    class: function (d) { openClassTab(d.c); },
    'open-matrix': function (d) { openClassTab(d.c); },
    teacher: function () { goTab('mxm'); },
    slot: function (d) {
      var x = flattenTodayBlocks().find(function (b) { return b.key === d.k; });
      if (x && x.classId) openClassTab(x.classId);
      else goTab('grid');
    },
    assign: function () { goTab('attendance'); },
    room: function () { goTab('rooms'); },
    'move-room': function () { goTab('rooms'); },
    nudge: function (d) {
      var alerts = cockpitData().unmarkedAlerts || [];
      var ua = alerts.find(function (u) { return (u.className + '_' + u.period) === d.k; }) || {};
      (host().nudge ? host().nudge(ua) : B().apiCall('POST', '/timetable/dashboard/nudge-attendance', {
        className: ua.className || String(d.k).split('_')[0],
        period: ua.period || String(d.k).split('_')[1] || 'P1',
        teacherTrackId: ua.teacherTrackId || '',
        subject: ua.subject || '',
        teacherName: ua.teacherName || ua.teacher || 'Teacher'
      })).then(function () {
        wf.nudged.add(d.k);
        closeOverlay();
        refreshAll();
        toast('Reminder sent to ' + (ua.teacherName || 'teacher'));
      }).catch(function () { toast('Could not send reminder'); });
    },
    'ignore-board': function (d) {
      if (!mainState().ignoredBoardIds) mainState().ignoredBoardIds = new Set();
      mainState().ignoredBoardIds.add(String(d.id));
      refreshAll();
      toast('Board alert muted for this session');
    },
    kpi: function (d) {
      if (d.k === 'rooms') return flashTo('#wf-rooms');
      wf.hl = wf.hl === d.k ? null : d.k;
      refreshAll();
      if (wf.hl) flashTo('#wf-loom');
    },
    years: function (d) { wf.years = d.v; refreshAll(); },
    needs: function (d) { wf.needs = d.v; refreshAll(); },
    now: function () { wf.hl = null; setTime(wf.now, true); },
    day: function (d) {
      var dayNum = +d.d;
      if (!dayNum) return;
      wf.calDay = dayNum;
      var curIso = (cockpitData().targetDate) || mainState().dashboardDate || (B().todayIST ? B().todayIST() : '');
      var base = curIso ? new Date(curIso + 'T00:00:00') : new Date();
      var nextIso = base.getFullYear() + '-' + String(base.getMonth() + 1).padStart(2, '0') + '-' + String(dayNum).padStart(2, '0');
      mainState().dashboardDate = nextIso;
      var c = $('.wf-dash [data-slot="cal"]');
      if (c) drawCal(c);
      if (typeof B().reloadCockpit === 'function') {
        B().reloadCockpit();
      } else {
        render();
      }
    }
  };

  function runAct(b) {
    var name = b.dataset.act;
    var run = (host().actions || {})[name] || ACT[name];
    if (run && !b.disabled) run(b.dataset, b);
  }

  function bindGlobalOnce() {
    if (_boundGlobal) return;
    _boundGlobal = true;

    shortcut('s', 'Cover a period', function () { setLens('production'); coverDrawer(); });
    shortcut('f', 'Find a free slot', freeDrawer);
    shortcut('n', 'Open Matrix editor', ACT.new);
    shortcut('c', 'Open a class', function () { palette('class '); });
    shortcut('a', 'Auto Gen', ACT.autogen);
    shortcut('x', 'Resolve clashes', ACT.clashes);
    shortcut('e', 'Copy today’s summary', copySummary);
    shortcut('d', 'Development view', function () { setLens('development'); });
    shortcut('p', 'Production view', function () { setLens('production'); });
    shortcut('r', 'Refresh', function () { if (typeof B().reloadCockpit === 'function') B().reloadCockpit(); });
    shortcut('t', 'Jump to now', function () { setTime(wf.now, true); });
    shortcut('ArrowLeft', 'Back 15 minutes', function () { if (wf.lens === 'production') setTime(wf.t - 15); });
    shortcut('ArrowRight', 'Forward 15 minutes', function () { if (wf.lens === 'production') setTime(wf.t + 15); });

    document.addEventListener('click', function (e) {
      if (!_overlay) return;
      var b = e.target.closest('[data-act]');
      if (b && _overlay.contains(b)) runAct(b);
    });

    document.addEventListener('keydown', function (e) {
      if (!isWeftActive()) return;
      if (host().shortcuts === false) { if (e.key === 'Escape') closeOverlay(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        palette();
        return;
      }
      if (e.key === 'Escape') { closeOverlay(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey || _overlay) return;
      if (e.target.closest('input,select,textarea,[contenteditable]')) return;
      if (e.key === '?') { showKeys(); return; }
      var s = SHORTCUTS.find(function (x) { return x.key.toLowerCase() === e.key.toLowerCase(); });
      if (s) {
        e.preventDefault();
        s.run();
        var tileEl = $('.wf-dash .key[data-key="' + s.key + '"]');
        if (tileEl) { tileEl.classList.remove('flash'); void tileEl.offsetWidth; tileEl.classList.add('flash'); }
      }
    }, true);

    if (_tickTimer) clearInterval(_tickTimer);
    _tickTimer = setInterval(function () {
      if (!isWeftActive()) return;
      wf.now = Math.min(990, wf.now + 1);
      if (wf.live) { wf.t = wf.now; refreshAll(); }
    }, 60000);
  }

  function bindRoot() {
    var root = $('.wf-dash');
    if (!root || _boundRoot === root) return;
    _boundRoot = root;

    root.addEventListener('click', function (e) {
      var envBtn = e.target.closest('.env button[data-env]');
      if (envBtn) { setLens(envBtn.dataset.env); return; }
      var b = e.target.closest('[data-act]');
      if (b) runAct(b);
    });

    var sb = document.getElementById('wf-search-btn');
    if (sb) sb.onclick = function () { palette(); };
    var deptSel = document.getElementById('wf-dept');
    if (deptSel) {
      deptSel.onchange = function (e) {
        wf.dept = e.target.value;
        mainState().dashboardDeptFilter = wf.dept;
        if (typeof B().reloadCockpit === 'function') B().reloadCockpit();
        else render();
      };
    }
  }

  window.WeftTimetableDashboard = {
    skeletonHtml: function () {
      return '<div class="wf-dash">'
        + '<div class="wf-page" data-lens="production" aria-busy="true">'
        + PROD.skeleton()
        + '</div></div>';
    },
    viewHtml: function () {
      var lens = mainState().env === 'production' ? 'production' : 'development';
      return '<div class="wf-dash">'
        + '<div class="wf-page" id="wf-page" data-lens="' + lens + '"></div>'
        + '</div>';
    },
    bind: function () {
      bindGlobalOnce();
      bindRoot();
      wf.dept = mainState().dashboardDeptFilter || 'all';
      render();
    },
    // New data for a dashboard that is already on screen: no skeleton, and nothing is moved while someone drags the time
    refresh: function () {
      if ($('.wf-dash .dragging')) return;
      var d = cockpitData();
      if (d.currentTimeStr) {
        wf.now = hm(d.currentTimeStr);
        if (wf.live) wf.t = wf.now;
      }
      refreshAll();
    },
    showRooms: function () { flashTo('#wf-rooms'); }
  };
})();
