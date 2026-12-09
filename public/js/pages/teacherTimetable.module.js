/**
 * EAMS · Adaptive Teacher Timetable Module
 * ═══════════════════════════════════════════════════════════════════════
 * Handles SET_1 (Years I & IV) and SET_2 (Years II & III) together.
 * Header is built from the real time boundaries of the timing sets,
 * not from period numbers -> no duplicate P3 / P8 / P11.
 * Slots placed by time (start/end in minutes). TextContent-safe (no XSS).
 * API:
 *   TeacherTimetable.mount(container, {
 *     timingSets : [...],   // DB.get('timing-sets')
 *     slots      : [...],   // getMyTimetable
 *     days       : [['Mon','Monday'], ...],  // optional (default Mon-Sat)
 *     timeFormat : '24h' | '12h',            // default '24h'
 *     today      : 'Wed',                    // optional override
 *     onSlotClick: function(rawSlot, event)
 *   }) -> { update({timingSets, slots}), model }
 * ═══════════════════════════════════════════════════════════════════════
 */
(function (global) {
  'use strict';

  var DEFAULT_DAYS = [['Mon','Monday'],['Tue','Tuesday'],['Wed','Wednesday'],['Thu','Thursday'],['Fri','Friday'],['Sat','Saturday']];
  var LANE_COLORS  = ['#2e7d32', '#00796b', '#6d4c9f', '#b45309'];   // lane 0 = green, lane 1 = teal ...
  var ROMAN = { '1':'I', '2':'II', '3':'III', '4':'IV', '5':'V' };
  var ROMAN_ORDER = ['I','II','III','IV','V'];
  var PX_PER_MIN = 2.5;       // min column width = minutes x 2.5  (45 min -> 112 px)
  var BREAK_PX   = 34;        // fixed width of a break / lunch / tea column

  /* ── CLASS COLOR PALETTE & HELPERS ── */
  var CLASS_PALETTE = [
    { name: 'blue',    bg: '#eff6ff', border: '#2563eb', borderLight: '#bfdbfe', text: '#1e40af', badgeBg: '#dbeafe', badgeText: '#1d4ed8' },
    { name: 'purple',  bg: '#f5f3ff', border: '#7c3aed', borderLight: '#ddd6fe', text: '#5b21b6', badgeBg: '#ede9fe', badgeText: '#6d28d9' },
    { name: 'emerald', bg: '#f0fdf4', border: '#16a34a', borderLight: '#bbf7d0', text: '#166534', badgeBg: '#dcfce7', badgeText: '#15803d' },
    { name: 'amber',   bg: '#fffbeb', border: '#d97706', borderLight: '#fde68a', text: '#92400e', badgeBg: '#fef3c7', badgeText: '#b45309' },
    { name: 'rose',    bg: '#fff1f2', border: '#e11d48', borderLight: '#fecdd3', text: '#9f1239', badgeBg: '#ffe4e6', badgeText: '#be123c' },
    { name: 'cyan',    bg: '#ecfeff', border: '#0891b2', borderLight: '#a5f3fc', text: '#155e75', badgeBg: '#cffafe', badgeText: '#0e7490' },
    { name: 'orange',  bg: '#fff7ed', border: '#ea580c', borderLight: '#fed7aa', text: '#9a3412', badgeBg: '#ffedd5', badgeText: '#c2410c' },
    { name: 'indigo',  bg: '#eef2ff', border: '#4f46e5', borderLight: '#c7d2fe', text: '#3730a3', badgeBg: '#e0e7ff', badgeText: '#4338ca' },
    { name: 'fuchsia', bg: '#fdf4ff', border: '#c026d3', borderLight: '#f5d0fe', text: '#86198f', badgeBg: '#fae8ff', badgeText: '#a21caf' },
    { name: 'teal',    bg: '#f0fdfa', border: '#0d9488', borderLight: '#99f6e4', text: '#115e59', badgeBg: '#ccfbf1', badgeText: '#0f766e' },
    { name: 'lime',    bg: '#f7fee7', border: '#65a30d', borderLight: '#d9f99d', text: '#3f6212', badgeBg: '#ecfccb', badgeText: '#4d7c0f' },
    { name: 'slate',   bg: '#f8fafc', border: '#475569', borderLight: '#cbd5e1', text: '#1e293b', badgeBg: '#e2e8f0', badgeText: '#334155' }
  ];

  function getClassKey(raw) {
    if (!raw) return '';
    return String(raw.className || raw.class || raw.section || raw.classId || '').trim();
  }

  function buildClassColorMap(slots) {
    var map = new Map();
    var seen = [];
    (slots || []).forEach(function (s) {
      var raw = s.raw || s;
      var name = getClassKey(raw);
      if (name && seen.indexOf(name) === -1) {
        seen.push(name);
      }
    });
    seen.sort(function (a, b) {
      return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
    });
    seen.forEach(function (name, i) {
      map.set(name, CLASS_PALETTE[i % CLASS_PALETTE.length]);
    });
    return map;
  }

  function getClassColor(className, classColorMap) {
    var key = String(className || '').trim();
    if (!key) return null;
    if (classColorMap && classColorMap.has && classColorMap.has(key)) {
      return classColorMap.get(key);
    }
    var hash = 0;
    for (var i = 0; i < key.length; i++) {
      hash = ((hash << 5) - hash) + key.charCodeAt(i);
      hash |= 0;
    }
    return CLASS_PALETTE[Math.abs(hash) % CLASS_PALETTE.length];
  }

  /* ── time helpers ─── */
  function toMin(t) {
    if (typeof t === 'number') return t;
    var m = String(t == null ? '' : t).trim().match(/^(\d{1,2})[:.](\d{2})\s*(AM|PM)?$/i);
    if (!m) return NaN;
    var h = +m[1], mi = +m[2], ap = m[3] && m[3].toUpperCase();
    if (ap === 'PM' && h < 12) h += 12;
    if (ap === 'AM' && h === 12) h = 0;
    return h * 60 + mi;
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function fmt(min, f) {
    var h = Math.floor(min / 60), m = min % 60;
    if (f === '12h') return ((h % 12) || 12) + ':' + pad(m) + ' ' + (h >= 12 ? 'PM' : 'AM');
    return pad(h) + ':' + pad(m);
  }
  function range(s, e, f) { return fmt(s, f) + '–' + fmt(e, f); }

  /* ── normalise ONE timing set from the DB shape
     The DB stores breaks INSIDE periods[] with periodNumber:0, isBreak:true.
     We split them apart here.                                            */
  function isBreakEntry(p) {
    if (p.isBreak === true) return true;
    var t = String(p.type || '').toLowerCase();
    if (t === 'break' || t === 'lunch' || t === 'tea' || t === 'interval') return true;
    var bt = String(p.breakType || 'none').toLowerCase();
    return bt !== 'none' && bt !== '';
  }
  function breakKind(p) {
    var s = (String(p.breakType || '') + ' ' + String(p.type || '') + ' ' + String(p.label || '')).toLowerCase();
    if (/lunch/.test(s)) return 'Lunch';
    if (/tea|snack/.test(s)) return 'Tea';
    return 'Break';
  }
  function yearsLabel(arr) {
    var seen = {}, out = [];
    (arr || []).forEach(function (y) {
      var s = String(y).trim().toUpperCase(); s = ROMAN[s] || s;
      if (!seen[s]) { seen[s] = 1; out.push(s); }
    });
    out.sort(function (a, b) { return ROMAN_ORDER.indexOf(a) - ROMAN_ORDER.indexOf(b); });
    return out.join(' & ');
  }
  function normaliseSet(raw, idx) {
    var items = [], auto = 0;
    (raw.periods || []).forEach(function (p) {
      var s = toMin(p.start), e = toMin(p.end);
      if (isNaN(s) || isNaN(e) || e <= s) return;
      if (isBreakEntry(p)) {
        items.push({ kind: 'break', brk: breakKind(p), label: breakKind(p), s: s, e: e });
      } else {
        auto++;
        var n = Number(p.periodNumber || p.number) || auto;
        items.push({ kind: 'period', num: n, label: 'P' + n, s: s, e: e });
      }
    });
    items.sort(function (a, b) { return a.s - b.s; });
    // a gap between two items with no break stored -> synthesise one (never invent time, only fill it)
    var filled = [];
    items.forEach(function (it, i) {
      if (i > 0 && it.s > items[i - 1].e) {
        var big = (it.s - items[i - 1].e) >= 30;
        filled.push({ kind: 'break', brk: big ? 'Lunch' : 'Break', label: big ? 'Lunch' : 'Break', s: items[i - 1].e, e: it.s, synthetic: true });
      }
      filled.push(it);
    });
    var code = raw.code || raw.name || ('SET_' + (idx + 1));
    return {
      code: code,
      short: /^SET[_\s-]*\d+$/i.test(code) ? code.replace(/^SET[_\s-]*/i, 'Set ') : (raw.name || code),
      name: raw.name || code,
      years: yearsLabel(raw.applicableYears),
      isDefault: !!raw.isDefault,
      items: filled
    };
  }

  var CANONICAL_TIMING_SETS = [
    {
      code: 'SET_1',
      name: 'Timing Set 1 (Years I & IV)',
      applicableYears: ['1', '4', 'I', 'IV'],
      morningBreakAfter: 2,
      lunchAfter: 5,
      isDefault: true,
      periods: [
        { periodNumber: 1, number: 1, start: '08:30', end: '09:15', label: 'Period 1', isBreak: false, breakType: 'None' },
        { periodNumber: 2, number: 2, start: '09:15', end: '10:00', label: 'Period 2', isBreak: false, breakType: 'None' },
        { periodNumber: 0, number: 0, start: '10:00', end: '10:15', label: 'Morning Break', isBreak: true, breakType: 'Interval' },
        { periodNumber: 3, number: 3, start: '10:15', end: '11:00', label: 'Period 3', isBreak: false, breakType: 'None' },
        { periodNumber: 4, number: 4, start: '11:00', end: '11:45', label: 'Period 4', isBreak: false, breakType: 'None' },
        { periodNumber: 5, number: 5, start: '11:45', end: '12:30', label: 'Period 5', isBreak: false, breakType: 'None' },
        { periodNumber: 0, number: 0, start: '12:30', end: '13:15', label: 'Lunch Break', isBreak: true, breakType: 'Lunch' },
        { periodNumber: 6, number: 6, start: '13:15', end: '14:00', label: 'Period 6', isBreak: false, breakType: 'None' },
        { periodNumber: 7, number: 7, start: '14:00', end: '14:45', label: 'Period 7', isBreak: false, breakType: 'None' },
        { periodNumber: 0, number: 0, start: '14:45', end: '15:00', label: 'Tea Break', isBreak: true, breakType: 'Tea' },
        { periodNumber: 8, number: 8, start: '15:00', end: '15:45', label: 'Period 8', isBreak: false, breakType: 'None' },
        { periodNumber: 9, number: 9, start: '15:45', end: '16:30', label: 'Period 9', isBreak: false, breakType: 'None' }
      ]
    },
    {
      code: 'SET_2',
      name: 'Timing Set 2 (Years II & III)',
      applicableYears: ['2', '3', 'II', 'III'],
      morningBreakAfter: 3,
      lunchAfter: 6,
      isDefault: false,
      periods: [
        { periodNumber: 1, number: 1, start: '08:30', end: '09:15', label: 'Period 1', isBreak: false, breakType: 'None' },
        { periodNumber: 2, number: 2, start: '09:15', end: '10:00', label: 'Period 2', isBreak: false, breakType: 'None' },
        { periodNumber: 3, number: 3, start: '10:00', end: '10:45', label: 'Period 3', isBreak: false, breakType: 'None' },
        { periodNumber: 0, number: 0, start: '10:45', end: '11:00', label: 'Morning Break', isBreak: true, breakType: 'Interval' },
        { periodNumber: 4, number: 4, start: '11:00', end: '11:45', label: 'Period 4', isBreak: false, breakType: 'None' },
        { periodNumber: 5, number: 5, start: '11:45', end: '12:30', label: 'Period 5', isBreak: false, breakType: 'None' },
        { periodNumber: 6, number: 6, start: '12:30', end: '13:15', label: 'Period 6', isBreak: false, breakType: 'None' },
        { periodNumber: 0, number: 0, start: '13:15', end: '14:00', label: 'Lunch Break', isBreak: true, breakType: 'Lunch' },
        { periodNumber: 7, number: 7, start: '14:00', end: '14:45', label: 'Period 7', isBreak: false, breakType: 'None' },
        { periodNumber: 8, number: 8, start: '14:45', end: '15:30', label: 'Period 8', isBreak: false, breakType: 'None' },
        { periodNumber: 0, number: 0, start: '15:30', end: '15:45', label: 'Tea Break', isBreak: true, breakType: 'Tea' },
        { periodNumber: 9, number: 9, start: '15:45', end: '16:30', label: 'Period 9', isBreak: false, breakType: 'None' }
      ]
    }
  ];

  function sanitizeSets(rawSets) {
    var list = (Array.isArray(rawSets) && rawSets.length) ? rawSets.slice() : CANONICAL_TIMING_SETS.slice();
    var hasS1 = list.some(function(s) { return s && s.code === 'SET_1'; });
    var hasS2 = list.some(function(s) { return s && s.code === 'SET_2'; });
    if (!hasS1) list.unshift(CANONICAL_TIMING_SETS[0]);
    if (!hasS2) list.push(CANONICAL_TIMING_SETS[1]);

    // Check if SET_1 has stale lunchAfter: 6 (lacks 12:30 lunch break)
    return list.map(function(s) {
      if (s && s.code === 'SET_1') {
        var hasEarlyLunch = Array.isArray(s.periods) && s.periods.some(function(p) {
          return (p.isBreak || p.periodNumber === 0) && p.start === '12:30';
        });
        if (s.lunchAfter === 6 || !hasEarlyLunch) {
          return CANONICAL_TIMING_SETS[0];
        }
      }
      return s;
    });
  }

  /* ── resolve a slot -> { set, start, end } in minutes
     Preferred source = the slot's own timing set + periodNumber + span     */
  function dayKey(v) { return String(v || '').trim().slice(0, 3).toLowerCase(); }
  function escHtml(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function(c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function resolveSlot(raw, byCode, defCode) {
    var code = (raw.timingSetCode && byCode[raw.timingSetCode]) ? raw.timingSetCode : null;
    if (!code) {
      var cName = String(raw.className || raw.class || raw.section || '').toUpperCase();
      if (/\b(II|III|2ND|3RD|Y2|Y3|YEAR\s*[23]|SEM\s*[3456]|25-29|24-28)\b/i.test(cName)) {
        if (byCode['SET_2']) code = 'SET_2';
      } else if (/\b(I|IV|1ST|4TH|Y1|Y4|YEAR\s*[14]|SEM\s*[1278]|26-30|23-27)\b/i.test(cName)) {
        if (byCode['SET_1']) code = 'SET_1';
      }
      if (!code && typeof _masterData !== 'undefined' && Array.isArray(_masterData.classes)) {
        var foundCls = _masterData.classes.find(function(c) {
          return (raw.classId && String(c._id) === String(raw.classId)) || (c.name && String(c.name).toUpperCase() === cName);
        });
        if (foundCls && foundCls.year) {
          var yr = String(foundCls.year);
          if (yr === '2' || yr === '3' || yr === 'II' || yr === 'III') {
            if (byCode['SET_2']) code = 'SET_2';
          } else if (yr === '1' || yr === '4' || yr === 'I' || yr === 'IV') {
            if (byCode['SET_1']) code = 'SET_1';
          }
        }
      }
      if (!code && (raw.end === '10:45' || raw.start === '10:00')) {
        if (byCode['SET_2']) code = 'SET_2';
      }
      if (!code) code = defCode;
    }
    var set = byCode[code];
    var pRaw = raw.periodNumber != null ? raw.periodNumber : raw.period;
    var num = parseInt(String(pRaw == null ? '' : pRaw).replace(/\D/g, ''), 10);
    var span = Math.max(1, Number(raw.span || raw.duration || 1) || 1);
    var s = NaN, e = NaN;
    if (set && num) {
      var periods = set.items.filter(function (i) { return i.kind === 'period'; });
      var first = periods.filter(function (p) { return p.num === num; })[0];
      var last  = periods.filter(function (p) { return p.num === num + span - 1; })[0] ||
                  periods.filter(function (p) { return p.num >= num && p.num <= num + span - 1; }).pop();
      if (first && last) { s = first.s; e = last.e; }
    }
    if (isNaN(s) || isNaN(e)) { s = toMin(raw.start); e = toMin(raw.end); }
    if (isNaN(s) || isNaN(e) || e <= s) return null;
    var sub  = raw.role === 'substitute' || raw.isSubstitute === true;
    var isLab = raw.type === 'Lab' || raw.kind === 'lab' || raw.isLab === true;
    var isDouble = !isLab && (raw.kind === 'double' || raw.type === 'Double' || span === 2);
    var comb = (Array.isArray(raw.combinedWith) && raw.combinedWith.length > 0) || Boolean(raw.combinedGroupId) || raw.kind === 'combined' || raw.type === 'Combined';
    return { raw: raw, setCode: code, day: dayKey(raw.day || raw.dayFull), s: s, e: e, span: span, periodNum: num,
             isLab: isLab, isDouble: isDouble, isCombined: comb, isSub: sub,
             variant: sub ? 'sub' : isLab ? 'lab' : comb ? 'comb' : (isDouble ? 'lab' : 'theory'), clash: false };
  }

  /* ── build the shared time axis
     Every start/end of every visible set is a boundary; two boundaries
     enclose one grid column. A column is "common" when every visible set
     has the identical item there (same period/break, same start/end).
     Runs of non-common columns form a FORK ZONE with one header lane per
     set. With a single visible set nothing is ever a fork.                */
  function buildAxis(sets) {
    var b = {};
    sets.forEach(function (st) { st.items.forEach(function (i) { b[i.s] = 1; b[i.e] = 1; }); });
    var bounds = Object.keys(b).map(Number).sort(function (x, y) { return x - y; });
    var segs = [];
    for (var i = 0; i < bounds.length - 1; i++) {
      var s = bounds[i], e = bounds[i + 1];
      var covers = sets.map(function (st) {
        return st.items.filter(function (it) { return it.s <= s && it.e >= e; })[0] || null;
      });
      var keys = covers.map(function (c) { return c ? c.kind + '|' + c.label + '|' + c.s + '|' + c.e : '∅'; });
      var allSame = keys.every(function (k) { return k === keys[0]; });
      var empty = keys.every(function (k) { return k === '∅'; });
      var brks = covers.filter(function (c) { return c && c.kind === 'break'; }).length;
      segs.push({ i: i, s: s, e: e, covers: covers, empty: empty, common: allSame && !empty,
                  allBreak: brks === sets.length, someBreak: brks > 0 && brks < sets.length });
    }
    var groups = [];
    segs.forEach(function (sg) {
      var last = groups[groups.length - 1];
      if (sg.empty) { groups.push({ type: 'gap', segs: [sg] }); }
      else if (sg.common) { groups.push({ type: 'common', segs: [sg], item: sg.covers[0] }); }
      else if (last && last.type === 'fork') { last.segs.push(sg); }
      else { groups.push({ type: 'fork', segs: [sg] }); }
    });
    return { segs: segs, groups: groups, lanes: sets,
             hasFork: groups.some(function (g) { return g.type === 'fork'; }) };
  }

  /* ── the pure model (no DOM) – also handy for unit tests ─── */
  function colAtStart(axis, t) {
    var sg = axis.segs, k;
    for (k = 0; k < sg.length; k++) if (sg[k].s === t) return { c: k, exact: true };
    for (k = 0; k < sg.length; k++) if (sg[k].s < t && t < sg[k].e) return { c: k, exact: false };
    for (k = 0; k < sg.length; k++) if (sg[k].s >= t) return { c: k, exact: false };
    return { c: sg.length - 1, exact: false };
  }
  function colAtEnd(axis, t) {            // returns EXCLUSIVE column index
    var sg = axis.segs, k;
    for (k = 0; k < sg.length; k++) if (sg[k].e === t) return { c: k + 1, exact: true };
    for (k = 0; k < sg.length; k++) if (sg[k].s < t && t < sg[k].e) return { c: k + 1, exact: false };
    for (k = sg.length - 1; k >= 0; k--) if (sg[k].e <= t) return { c: k + 1, exact: false };
    return { c: 1, exact: false };
  }
  function computeModel(rawSets, rawSlots, days) {
    var cleanSets = sanitizeSets(rawSets);
    var sets = (cleanSets || []).map(normaliseSet).filter(function (s) { return s.items.length; });
    sets.sort(function (a, b) {                 // Set 1 = first row, Set 2 = second row
      var x = parseInt((String(a.code).match(/\d+/) || [0])[0], 10), y = parseInt((String(b.code).match(/\d+/) || [0])[0], 10);
      return x - y;
    });
    if (!sets.length) return { empty: true };
    var byCode = {}; sets.forEach(function (s) { byCode[s.code] = s; });
    var defCode = (sets.filter(function (s) { return s.isDefault; })[0] || sets[0]).code;

    // Filter out continuation slots so multi-period blocks are not treated as overlapping self-clashes
    var nonContinuationSlots = (rawSlots || []).filter(function (s) {
      return !s.isSpanContinuation && !(Number(s.spanIndex) > 0);
    });

    var resolved = [], unplaced = [];
    nonContinuationSlots.forEach(function (raw) {
      var r = resolveSlot(raw, byCode, defCode);
      if (r) resolved.push(r); else unplaced.push(raw);
    });

    var visible = sets;            // always both (all) timing sets
    var shown = resolved;
    var axis = buildAxis(visible);

    shown.forEach(function (r) {
      var a = colAtStart(axis, r.s), z = colAtEnd(axis, r.e);
      r.c0 = a.c; r.c1 = Math.max(z.c, a.c + 1); r.snapped = !(a.exact && z.exact);
    });

    var rows = days.map(function (d) {
      var k = dayKey(d[0]);
      var list = shown.filter(function (r) { return r.day === k; }).sort(function (a, b) { return a.s - b.s || a.e - b.e; });
      // real clashes (time overlap), regardless of how they are drawn
      list.forEach(function (a, i) {
        for (var j = i + 1; j < list.length; j++) {
          if (list[j].s < a.e && a.s < list[j].e) { a.clash = true; list[j].clash = true; }
        }
      });
      // greedy lane packing on columns -> overlapping cards stack instead of hiding each other
      var laneEnds = [];
      list.forEach(function (r) {
        var l = 0; while (l < laneEnds.length && laneEnds[l] > r.c0) l++;
        laneEnds[l] = r.c1; r.lane = l;
      });
      return { day: d, slots: list, laneCount: Math.max(1, laneEnds.length) };
    });

    var classColorMap = buildClassColorMap(nonContinuationSlots);

    return { empty: false, sets: sets, visible: visible, axis: axis, rows: rows, unplaced: unplaced,
             clashes: shown.filter(function (r) { return r.clash; }).length,
             classColorMap: classColorMap };
  }

  /* ── DOM helpers (textContent only – no innerHTML with data) ─── */
  function h(tag, cls, text, style) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    if (style) el.style.cssText = style;
    return el;
  }
  function place(el, c0, c1, r0, r1) {      // columns/rows are 1-based grid lines
    el.style.gridColumn = c0 + ' / ' + c1;
    el.style.gridRow = r0 + ' / ' + r1;
    return el;
  }
  var BRK_ICON = { Break: '☕', Lunch: '🍱', Tea: '🍵' };

  /* ── render  */
  function mount(root, opts) {
    opts = opts || {};
    var state = { timingSets: opts.timingSets || [], slots: opts.slots || [] };
    var days = opts.days || DEFAULT_DAYS;
    var tf = opts.timeFormat || '24h';
    var todayKey = dayKey(opts.today || ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][(typeof todayIST === 'function' ? new Date(todayIST() + 'T00:00:00') : new Date()).getDay()]);
    var model = null;

    function render() {
      model = computeModel(state.timingSets, state.slots, days);
      root.replaceChildren();
      var wrap = h('div', 'ttx');
      root.appendChild(wrap);
      if (model.empty) { wrap.appendChild(h('div', 'ttx-empty', 'No timing sets are configured yet, so the timetable cannot be drawn.')); return; }

      var tb = buildToolbar();
      if (tb) wrap.appendChild(tb);
      wrap.appendChild(buildLegend());
      wrap.appendChild(buildGrid());
    }

    function buildToolbar() {
      var bar = h('div', 'ttx-bar');
      if (model.clashes) bar.appendChild(h('span', 'ttx-pill bad', '⚠ ' + model.clashes + ' slots overlap in time (marked in red)'));
      if (model.unplaced.length) bar.appendChild(h('span', 'ttx-pill warn', model.unplaced.length + ' slot(s) have no valid time and are not drawn'));
      return bar.children.length ? bar : null;
    }

    function buildLegend() {
      var lg = h('div', 'ttx-legend');
      [['theory', 'Theory'], ['lab', 'Lab / multi-period'], ['comb', 'Combined'], ['sub', 'Substitute']].forEach(function (x) {
        var s = h('span'); s.appendChild(h('i', 'ttx-sw ' + x[0])); s.appendChild(document.createTextNode(x[1])); lg.appendChild(s);
      });
      if (model.visible.length > 1) {
        model.visible.forEach(function (st, i) {
          var s = h('span');
          s.appendChild(h('i', 'ttx-dot', null, '--lane:' + LANE_COLORS[i % LANE_COLORS.length]));
          s.appendChild(document.createTextNode(st.short + (st.years ? ' (Yr ' + st.years + ')' : '')));
          lg.appendChild(s);
        });
      }
      if (model.classColorMap && model.classColorMap.size > 0) {
        var sep = h('span', 'ttx-legend-sep');
        lg.appendChild(sep);
        var labelSpan = h('span', 'ttx-legend-cls-label', 'Classes:');
        lg.appendChild(labelSpan);
        model.classColorMap.forEach(function (col, clsName) {
          var s = h('span', 'ttx-legend-cls-chip');
          s.style.setProperty('--cls-bg', col.bg);
          s.style.setProperty('--cls-border', col.border);
          s.style.setProperty('--cls-text', col.text);
          var dot = h('i', 'ttx-dot');
          dot.style.setProperty('--lane', col.border);
          s.appendChild(dot);
          s.appendChild(document.createTextNode(clsName));
          lg.appendChild(s);
        });
      }
      return lg;
    }

    function buildGrid() {
      var axis = model.axis, L = axis.lanes.length, laneColor = function (i) { return LANE_COLORS[i % LANE_COLORS.length]; };
      var forkHdr = axis.hasFork;
      var headerRows = forkHdr ? 1 + L : 1;

      /* column tracks */
      var tracks = ['76px'], minW = 76;
      axis.segs.forEach(function (sg) {
        var m = sg.e - sg.s;
        if (sg.empty) { tracks.push('8px'); minW += 8; }
        else if (sg.allBreak) { tracks.push(BREAK_PX + 'px'); minW += BREAK_PX; }
        else { var mn = Math.round(m * PX_PER_MIN); tracks.push('minmax(' + mn + 'px,' + (m / 15) + 'fr)'); minW += mn; }
      });
      /* row tracks */
      var rowT = forkHdr ? ['24px'].concat(axis.lanes.map(function () { return '38px'; })) : ['52px'];
      model.rows.forEach(function (r) { for (var k = 0; k < r.laneCount; k++) rowT.push('minmax(76px,auto)'); });

      var scroller = h('div', 'ttx-wrap');
      var grid = h('div', 'ttx-grid');
      grid.style.gridTemplateColumns = tracks.join(' ');
      grid.style.gridTemplateRows = rowT.join(' ');
      grid.style.minWidth = minW + 'px';
      scroller.appendChild(grid);

      /* ── header ── */
      grid.appendChild(place(h('div', 'ttx-h ttx-h--corner', 'Day'), 1, 2, 1, headerRows + 1));
      axis.groups.forEach(function (g) {
        var c0 = g.segs[0].i + 2, c1 = g.segs[g.segs.length - 1].i + 3;
        if (g.type === 'gap') { grid.appendChild(place(h('div', 'ttx-h ttx-h--gap'), c0, c1, 1, headerRows + 1)); return; }
        if (g.type === 'common') {
          var it = g.item, sg = g.segs[0], cell;
          if (it.kind === 'break') {
            cell = h('div', 'ttx-h ttx-h--break'); cell.title = it.label + ' · ' + range(sg.s, sg.e, tf);
            cell.appendChild(h('span', 'ttx-vt', (BRK_ICON[it.brk] || '') + ' ' + it.label));
          } else {
            cell = h('div', 'ttx-h'); cell.appendChild(document.createTextNode(it.label));
            cell.appendChild(h('small', null, range(it.s, it.e, tf)));
          }
          grid.appendChild(place(cell, c0, c1, 1, headerRows + 1)); return;
        }
        /* fork zone: title row + one lane per set */
        var zs = g.segs[0].s, ze = g.segs[g.segs.length - 1].e;
        var zone = h('div', 'ttx-h ttx-h--zone', 'Differs by set'); zone.appendChild(h('small', null, range(zs, ze, tf)));
        grid.appendChild(place(zone, c0, c1, 1, 2));
        axis.lanes.forEach(function (st, li) {
          var k = 0;
          while (k < g.segs.length) {
            var item = g.segs[k].covers[li], span = 1;
            while (k + span < g.segs.length && g.segs[k + span].covers[li] === item) span++;
            var cc0 = g.segs[k].i + 2, cc1 = cc0 + span;
            var lc = h('div', 'ttx-h ttx-h--lane', null, '--lane:' + laneColor(li));
            if (!item) { lc.classList.add('is-break'); }
            else if (item.kind === 'break') {
              lc.classList.add('is-break');
              if ((g.segs[k + span - 1].e - g.segs[k].s) >= 30) {      // wide enough -> name + time, else icon only
                lc.appendChild(h('b', null, (BRK_ICON[item.brk] || '') + ' ' + item.label));
                lc.appendChild(h('small', null, range(item.s, item.e, tf)));
              } else {
                lc.textContent = BRK_ICON[item.brk] || '·';
              }
              lc.title = st.short + ' · ' + item.label + ' ' + range(item.s, item.e, tf);
            } else {
              lc.appendChild(h('b', null, st.short.replace('Set ', 'S') + ' · ' + item.label));
              lc.appendChild(h('small', null, range(item.s, item.e, tf)));
              lc.title = st.short + ' · ' + item.label + ' ' + range(item.s, item.e, tf);
            }
            grid.appendChild(place(lc, cc0, cc1, 2 + li, 3 + li));
            k += span;
          }
        });
      });

      /* ── body ── */
      var r0 = headerRows + 1;
      var groupOfSeg = {}; axis.groups.forEach(function (g) { g.segs.forEach(function (sg) { groupOfSeg[sg.i] = g; }); });
      model.rows.forEach(function (row) {
        var rEnd = r0 + row.laneCount;
        var isToday = dayKey(row.day[0]) === todayKey;
        var dl = h('div', 'ttx-day' + (isToday ? ' is-today' : ''));
        dl.appendChild(h('div', 'ttx-day-name', row.day[0]));
        if (opts.dayDates && opts.dayDates[row.day[0]]) {
          dl.appendChild(h('div', 'ttx-day-date', opts.dayDates[row.day[0]]));
        }
        if (isToday) dl.appendChild(h('em', null, 'Today'));
        grid.appendChild(place(dl, 1, 2, r0, rEnd));

        axis.segs.forEach(function (sg) {
          var cls = 'ttx-bg';
          if (sg.empty) cls += ' is-gap'; else if (sg.allBreak) cls += ' is-break'; else if (sg.someBreak) cls += ' is-partial';
          grid.appendChild(place(h('div', cls), sg.i + 2, sg.i + 3, r0, rEnd));
        });

        row.slots.forEach(function (r) {
          var raw = r.raw, multi = model.visible.length > 1;
          var card = h('button', 'ttx-card ' + r.variant + (r.clash ? ' clash' : '')); card.type = 'button';

          var cKey = getClassKey(raw);
          var col = getClassColor(cKey, model.classColorMap);
          if (col) {
            card.classList.add('has-class-color');
            card.style.setProperty('--cls-bg', col.bg);
            card.style.setProperty('--cls-border', col.border);
            card.style.setProperty('--cls-border-light', col.borderLight);
            card.style.setProperty('--cls-text', col.text);
            card.style.setProperty('--cls-badge-bg', col.badgeBg);
            card.style.setProperty('--cls-badge-text', col.badgeText);
          }

          var pLabel = r.periodNum ? ('P' + r.periodNum + (r.span > 1 ? '–P' + (r.periodNum + r.span - 1) : '')) : '';
          var top = h('div', 'ttx-card-top');
          top.appendChild(h('div', 'ttx-title', raw.subjectName || raw.subject || 'Subject'));
          if (multi || pLabel) {
            var li = model.visible.map(function (s) { return s.code; }).indexOf(r.setCode);
            var chipTxt = [multi ? r.setCode.replace(/^SET[_\s-]*/i, 'S') : '', pLabel].filter(Boolean).join(' · ');
            top.appendChild(h('span', 'ttx-chip', chipTxt, '--lane:' + laneColor(Math.max(0, li))));
          }
          card.appendChild(top);

          var meta = h('div', 'ttx-meta');
          var room = raw.hallNo || raw.room;
          var stuCount = (opts.getStudentCount && opts.getStudentCount(raw));
          var stuText = stuCount ? (' · ' + stuCount + (stuCount === 1 ? ' student' : ' students')) : '';
          var clsWrap = h('span', 'ttx-cls-wrap');
          var clsSpan = h('span', 'ttx-cls-name', (raw.className || raw.section || '') + stuText);
          if (col) {
            clsSpan.style.color = col.text;
            clsSpan.style.fontWeight = '700';
          }
          clsWrap.appendChild(clsSpan);
          if (room) {
            clsWrap.appendChild(h('span', 'ttx-room', ' • ' + room));
          }
          meta.appendChild(clsWrap);

          if (r.isSub) meta.appendChild(h('span', 'ttx-badge sub', 'Sub'));
          if (r.isLab) {
            var lbBadge = h('span', 'ttx-badge lab-badge', 'Lab · ' + r.span + 'p');
            if (col) {
              lbBadge.style.background = col.badgeBg;
              lbBadge.style.color = col.badgeText;
              lbBadge.style.border = '1px solid ' + col.borderLight;
            }
            meta.appendChild(lbBadge);
          } else if (r.isDouble) {
            meta.appendChild(h('span', 'ttx-badge lab-badge', 'Double · 2p'));
          }
          if (r.isCombined) {
            var combTxt = (Array.isArray(raw.combinedWith) && raw.combinedWith.length) ? ('Comb: ' + raw.combinedWith.join('+')) : 'Combined';
            meta.appendChild(h('span', 'ttx-badge comb', combTxt));
          }
          if (r.clash) meta.appendChild(h('span', 'ttx-badge clash', '⚠ Clash'));
          card.appendChild(meta);

          var blendLabel = (opts && opts.blendEnabled === false) ? '' : (raw.blendTeachersLabel || (Array.isArray(raw.blendTeachers) && raw.blendTeachers.length > 1 ? raw.blendTeachers.join(' & ') : ''));
          if (blendLabel) {
            card.appendChild(h('div', 'ttx-blend-teachers', 'Blend: ' + blendLabel, 'font-size:10.5px;color:#6d28d9;font-weight:600;margin-top:2px;'));
          }

          var timeEl = h('div', 'ttx-time', range(r.s, r.e, tf) + (r.snapped ? ' ⚠' : ''));
          if (col) {
            timeEl.style.color = col.text;
          }
          card.appendChild(timeEl);

          if (isToday && opts.onTakeAttendance) {
            var isMarked = opts.isMarked && opts.isMarked(raw);
            if (!isMarked && raw.status !== 'cancelled' && raw.status !== 'leave') {
              var actBtn = h('button', 'ttx-card-act-btn', 'Take Attendance');
              actBtn.type = 'button';
              actBtn.addEventListener('click', function(ev) {
                ev.stopPropagation();
                opts.onTakeAttendance(raw, ev);
              });
              card.appendChild(actBtn);
            }
          }

      var md = (typeof window !== 'undefined' && window._masterData) ? window._masterData : null;
      var slotPayload = Object.assign({}, raw, {
        subjectName: raw.subjectName || resolveSubjectName(raw),
        className: raw.className || raw.class || raw.section || '',
        room: room || raw.hallNo || raw.room || '',
        day: raw.day || row.day || '',
        period: r.periodNum || raw.period,
        span: r.span || raw.span || 1,
        clockRange: range(r.s, r.e, tf),
        timingSetCode: r.setCode || raw.timingSetCode || '',
        isSub: r.isSub,
        isLab: r.isLab,
        isDouble: r.isDouble,
        isCombined: r.isCombined,
        clash: r.clash,
        snapped: r.snapped,
        masters: opts.masters || md
      });
      var hoverId = registerHoverSlot(slotPayload);
      if (hoverId) card.setAttribute('data-slot-hover', hoverId);

          card.setAttribute('aria-label', (raw.subjectName || raw.subject || 'Subject') + ' · ' + (raw.className || raw.section || '') + ' · ' + range(r.s, r.e, tf));
          card.addEventListener('click', function (ev) { if (opts.onSlotClick) opts.onSlotClick(raw, ev); });
          grid.appendChild(place(card, r.c0 + 2, r.c1 + 2, r0 + r.lane, r0 + r.lane + 1));
        });
        r0 = rEnd;
      });
      return scroller;
    }

    var api = {
      update: function (p) {
        p = p || {};
        if (p.timingSets) state.timingSets = p.timingSets;
        if (p.slots) state.slots = p.slots;
        render();
      },
      model: function () { return model; }
    };
    render();
    return api;
  }

  function buildTtxChromeHtml(axis, visible, opts, cornerLabel, rowTracks) {
    opts = opts || {};
    var tf = opts.timeFormat || '12h';
    var theme = opts.theme || 'light';
    var L = axis.lanes.length;
    var laneColor = function (i) { return LANE_COLORS[i % LANE_COLORS.length]; };
    var forkHdr = axis.hasFork;
    var headerRows = forkHdr ? 1 + L : 1;

    var colWidthFirst = opts.firstColWidth || '115px';
    var tracks = [colWidthFirst], minW = parseInt(colWidthFirst, 10) || 115;
    axis.segs.forEach(function (sg) {
      var m = sg.e - sg.s;
      if (sg.empty) { tracks.push('8px'); minW += 8; }
      else if (sg.allBreak) { tracks.push(BREAK_PX + 'px'); minW += BREAK_PX; }
      else { var mn = Math.round(m * PX_PER_MIN); tracks.push('minmax(' + mn + 'px,' + (m / 15) + 'fr)'); minW += mn; }
    });

    var rowT = (forkHdr ? ['30px'].concat(axis.lanes.map(function () { return '34px'; })) : ['52px']).concat(rowTracks || []);
    var html = '<div class="ttx ttx-theme-' + escHtml(theme) + '">';

    if (opts.showLegend !== false) {
      html += '<div class="ttx-legend">';
      html += '<span><i class="ttx-sw theory"></i> Theory</span>';
      html += '<span><i class="ttx-sw lab"></i> Lab / multi-period</span>';
      html += '<span><i class="ttx-sw comb"></i> Combined</span>';
      html += '<span><i class="ttx-sw sub"></i> Substitute</span>';
      if (visible.length > 1) {
        visible.forEach(function (st, i) {
          html += '<span><i class="ttx-dot" style="--lane:' + laneColor(i) + '"></i> ' + escHtml(st.short + (st.years ? ' (Yr ' + st.years + ')' : '')) + '</span>';
        });
      }
      html += '</div>';
    }

    html += '<div class="ttx-wrap">';
    html += '<div class="ttx-grid" style="grid-template-columns:' + tracks.join(' ') + ';grid-template-rows:' + rowT.join(' ') + ';min-width:' + minW + 'px;">';
    html += '<div class="ttx-h ttx-h--corner" style="grid-column:1/2;grid-row:1/' + (headerRows + 1) + ';">';
    html += '<div class="day-time-head"><span>' + escHtml(cornerLabel || 'Day / Period') + '</span></div>';
    html += '</div>';

    axis.groups.forEach(function (g) {
      var c0 = g.segs[0].i + 2, c1 = g.segs[g.segs.length - 1].i + 3;
      if (g.type === 'gap') {
        html += '<div class="ttx-h ttx-h--gap" style="grid-column:' + c0 + '/' + c1 + ';grid-row:1/' + (headerRows + 1) + ';"></div>';
        return;
      }
      if (g.type === 'common') {
        var it = g.item, sg = g.segs[0];
        if (it.kind === 'break') {
          html += '<div class="ttx-h ttx-h--break" style="grid-column:' + c0 + '/' + c1 + ';grid-row:1/' + (headerRows + 1) + ';" title="' + escHtml(it.label + ' · ' + range(sg.s, sg.e, tf)) + '">';
          html += '<span class="ttx-vt">' + (BRK_ICON[it.brk] || '') + ' ' + escHtml(it.label) + '</span>';
          html += '</div>';
        } else {
          html += '<div class="ttx-h" style="grid-column:' + c0 + '/' + c1 + ';grid-row:1/' + (headerRows + 1) + ';">';
          html += '<div class="period-head"><span class="p-name">' + escHtml(it.label) + '</span>';
          html += '<span class="p-time">' + escHtml(range(it.s, it.e, tf)) + '</span></div>';
          html += '</div>';
        }
        return;
      }

      var zs = g.segs[0].s, ze = g.segs[g.segs.length - 1].e;
      html += '<div class="ttx-h ttx-h--zone" style="grid-column:' + c0 + '/' + c1 + ';grid-row:1/2;">';
      html += '<span>Differs by set</span><small>' + escHtml(range(zs, ze, tf)) + '</small>';
      html += '</div>';

      axis.lanes.forEach(function (st, li) {
        var k = 0;
        while (k < g.segs.length) {
          var item = g.segs[k].covers[li], span = 1;
          while (k + span < g.segs.length && g.segs[k + span].covers[li] === item) span++;
          var cc0 = g.segs[k].i + 2, cc1 = cc0 + span;
          var rStart = 2 + li, rEnd = 3 + li;
          var isBreak = !item || item.kind === 'break';
          var colVar = '--lane:' + laneColor(li);

          if (isBreak) {
            var bLabel = item ? (item.label || item.brk) : 'Break';
            var bIcon = item ? (BRK_ICON[item.brk] || '') : '☕';
            var isWide = (g.segs[k + span - 1].e - g.segs[k].s) >= 30;
            html += '<div class="ttx-h ttx-h--lane is-break" style="' + colVar + ';grid-column:' + cc0 + '/' + cc1 + ';grid-row:' + rStart + '/' + rEnd + ';" title="' + escHtml(st.short + ' · ' + bLabel + ' ' + (item ? range(item.s, item.e, tf) : '')) + '">';
            if (isWide) {
              html += '<b>' + bIcon + ' ' + escHtml(bLabel) + '</b><small>' + escHtml(range(g.segs[k].s, g.segs[k + span - 1].e, tf)) + '</small>';
            } else {
              html += bIcon || '·';
            }
            html += '</div>';
          } else {
            html += '<div class="ttx-h ttx-h--lane" style="' + colVar + ';grid-column:' + cc0 + '/' + cc1 + ';grid-row:' + rStart + '/' + rEnd + ';" title="' + escHtml(st.short + ' · ' + item.label + ' ' + range(item.s, item.e, tf)) + '">';
            html += '<b>' + escHtml(st.short.replace('Set ', 'S') + ' · ' + item.label) + '</b>';
            html += '<small>' + escHtml(range(item.s, item.e, tf)) + '</small>';
            html += '</div>';
          }
          k += span;
        }
      });
    });

    return { html: html, headerRows: headerRows };
  }

  function resolveSubjectName(raw) {
    var subName = raw.subjectName || raw.subject || 'Subject';
    if (/^[0-9a-fA-F]{24}$/.test(subName)) {
      var allSubs = (window._masterData && window._masterData.subjects) || window.allSubjects || [];
      var matchSub = allSubs.find(function (s) { return String(s._id) === subName; });
      if (matchSub) {
        subName = [matchSub.code || matchSub.courseCode, matchSub.shortForm || matchSub.name].filter(Boolean).join(' ') || matchSub.name || 'Subject';
      } else {
        subName = 'Subject';
      }
    }
    return subName;
  }

  /* ── renderHtml (Synchronous HTML String Generator) ─── */
  function renderHtml(opts) {
    opts = opts || {};
    var rawSets = (opts.timingSets && opts.timingSets.length)
      ? opts.timingSets
      : (typeof TIMING_SETS !== 'undefined' && Array.isArray(TIMING_SETS) && TIMING_SETS.length
          ? TIMING_SETS
          : ((typeof DB !== 'undefined' && DB.get && DB.get('timing-sets')) || CANONICAL_TIMING_SETS));

    var slots = opts.slots || [];
    var days = opts.days || DEFAULT_DAYS;
    var tf = opts.timeFormat || '12h';
    var theme = opts.theme || 'light';
    var todayKey = dayKey(opts.today || ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][(typeof todayIST === 'function' ? new Date(todayIST() + 'T00:00:00') : new Date()).getDay()]);
    var model = computeModel(rawSets, slots, days);

    if (model.empty) {
      return '<div class="ttx ttx-theme-' + escHtml(theme) + '"><div class="ttx-empty">No timing sets are configured yet, so the timetable matrix cannot be drawn.</div></div>';
    }

    var axis = model.axis;
    var laneColor = function (i) { return LANE_COLORS[i % LANE_COLORS.length]; };
    var bodyRowTracks = [];
    model.rows.forEach(function (r) { for (var k = 0; k < r.laneCount; k++) bodyRowTracks.push('minmax(76px,auto)'); });
    var chrome = buildTtxChromeHtml(axis, model.visible, opts, 'Day / Period', bodyRowTracks);
    var html = chrome.html;
    var r0 = chrome.headerRows + 1;
    model.rows.forEach(function (row) {
      var rEnd = r0 + row.laneCount;
      var isToday = dayKey(row.day[0]) === todayKey;

      /* Day Cell */
      html += '<div class="ttx-day' + (isToday ? ' is-today' : '') + '" style="grid-column:1/2;grid-row:' + r0 + '/' + rEnd + ';">';
      html += '<div class="day-label">' + escHtml(row.day[1] || row.day[0]) + '</div>';
      html += '<div class="day-date">' + (isToday ? '<span class="today-badge">TODAY</span>' : 'Weekly Matrix') + '</div>';
      html += '</div>';

      /* Background Pattern Cells */
      axis.segs.forEach(function (sg) {
        var cls = 'ttx-bg';
        if (sg.empty) cls += ' is-gap';
        else if (sg.allBreak) cls += ' is-break';
        else if (sg.someBreak) cls += ' is-partial';
        html += '<div class="' + cls + '" style="grid-column:' + (sg.i + 2) + '/' + (sg.i + 3) + ';grid-row:' + r0 + '/' + rEnd + ';"></div>';
      });

      /* Slot Cards */
      row.slots.forEach(function (r) {
        var raw = r.raw;
        var room = raw.hallNo || raw.room || '';
        var subName = resolveSubjectName(raw);
        var clsName = raw.className || raw.class || raw.section || '';
        if ((!clsName || clsName === 'General') && raw.classId && Array.isArray(opts.classes)) {
          var cid = typeof raw.classId === 'object' ? (raw.classId._id || raw.classId.id || '') : raw.classId;
          var matchedCls = opts.classes.find(function (c) { return String(c._id || c.id) === String(cid); });
          if (matchedCls && matchedCls.name) clsName = matchedCls.name;
        }
        if (!clsName && raw.classId && typeof raw.classId === 'object' && raw.classId.name) {
          clsName = raw.classId.name;
        }
        var isLab = r.variant === 'lab' || (subName || '').toLowerCase().includes('lab') || (raw.type === 'Lab');
        var cardCls = 'ttx-card-wrap faculty-slot-card ' + r.variant + (isLab ? ' lab' : '') + (r.clash ? ' clash' : '');

        var li = model.visible.map(function (s) { return s.code; }).indexOf(r.setCode);
        var setChipColor = laneColor(Math.max(0, li));
        var setLabel = (r.setCode || '').replace(/^SET[_\s-]*/i, 'S');
        var pLabel = r.periodNum ? ('P' + r.periodNum + (r.span > 1 ? '–P' + (r.periodNum + r.span - 1) : '')) : '';
        var chipText = [setLabel, pLabel].filter(Boolean).join(' · ');
        var blendLabel = (opts && opts.blendEnabled === false) ? '' : (raw.blendTeachersLabel || (Array.isArray(raw.blendTeachers) && raw.blendTeachers.length > 1 ? raw.blendTeachers.join(' & ') : ''));

        var hoverId = registerHoverSlot(Object.assign({}, raw, {
          subjectName: subName,
          className: clsName || raw.section || '',
          room: room || '',
          day: raw.day || row.day || '',
          period: r.periodNum || raw.period,
          span: r.span || raw.span || 1,
          clockRange: range(r.s, r.e, tf),
          timingSetCode: r.setCode || raw.timingSetCode || '',
          isSub: r.isSub,
          isLab: r.isLab,
          isDouble: r.isDouble,
          isCombined: r.isCombined,
          clash: r.clash,
          snapped: r.snapped,
          blendTeachersLabel: blendLabel,
          source: opts.source || raw.source || '',
          status: raw.status || '',
          masters: opts.masters || (typeof window !== 'undefined' ? window._masterData : null)
        }));
        var hoverAttr = hoverId ? ' data-slot-hover="' + escHtml(hoverId) + '"' : '';

        html += '<div class="' + cardCls + '" data-ttx-subject="' + escHtml(subName) + '" data-ttx-section="' + escHtml(clsName || raw.section || '') + '" data-ttx-room="' + escHtml(room) + '"' + hoverAttr + ' style="grid-column:' + (r.c0 + 2) + '/' + (r.c1 + 2) + ';grid-row:' + (r0 + r.lane) + '/' + (r0 + r.lane + 1) + ';">';
        html += '<div class="faculty-slot-top">';
        html += '<b class="faculty-slot-sub" title="' + escHtml(subName) + '">' + escHtml(subName) + '</b>';
        if (chipText) {
          html += '<span class="ttx-chip" style="--lane:' + setChipColor + '">' + escHtml(chipText) + '</span>';
        }
        html += '</div>';

        html += '<div class="faculty-slot-meta">';
        if (clsName || raw.section) {
          html += '<span class="faculty-slot-cls" style="font-size:11px;font-weight:700;color:var(--gD,#1b5e20);background:var(--gLt,#e8f5e9);padding:1px 6px;border-radius:4px;display:inline-flex;align-items:center;gap:3px;"><re-icon icon="chalkboard"></re-icon> ' + escHtml(clsName || raw.section) + '</span>';
        }
        if (room) {
          html += '<span style="font-size:11px;color:var(--tmu);"><re-icon icon="pin"></re-icon> ' + escHtml(room) + '</span>';
        }
        if (r.isSub) {
          html += '<span class="pill warn" style="font-size:9.5px;padding:1px 4px;">Sub</span>';
        }
        if (r.isLab) {
          html += '<span class="pill warn ttx-span-pill" style="font-size:9.5px;padding:1px 4px;">Lab · ' + r.span + 'p</span>';
        } else if (r.isDouble) {
          html += '<span class="pill ttx-span-pill" style="font-size:9.5px;padding:1px 4px;background:#fef3c7;color:#92400e;">Double · 2p</span>';
        }
        if (r.isCombined) {
          var combText = (Array.isArray(raw.combinedWith) && raw.combinedWith.length) ? ('Comb: ' + raw.combinedWith.join('+')) : 'Combined';
          html += '<span class="pill" style="font-size:9.5px;padding:1px 4px;background:#ede9fe;color:#5b21b6;">' + escHtml(combText) + '</span>';
        }
        if (r.clash) {
          html += '<span class="pill red" style="font-size:9.5px;padding:1px 4px;">⚠ Clash</span>';
        }
        html += '</div>';

        if (blendLabel) {
          html += '<div style="font-size:10px;color:#6d28d9;font-weight:600;margin-top:2px;">Blend: ' + escHtml(blendLabel) + '</div>';
        }

        html += '<div class="faculty-slot-time">' + escHtml(range(r.s, r.e, tf)) + '</div>';
        html += '</div>';
      });

      r0 = rEnd;
    });

    html += '</div>'; // ttx-grid
    html += '</div>'; // ttx-wrap
    html += '</div>'; // ttx

    return html;
  }

  /* ── renderRoomMatrixHtml (Hall Occupancy & Single-Room Weekly Matrix in Img2 ttx format) ─── */
  function renderRoomMatrixHtml(opts) {
    opts = opts || {};
    var rawSets = (opts.timingSets && opts.timingSets.length)
      ? opts.timingSets
      : (typeof TIMING_SETS !== 'undefined' && Array.isArray(TIMING_SETS) && TIMING_SETS.length
          ? TIMING_SETS
          : ((typeof DB !== 'undefined' && DB.get && DB.get('timing-sets')) || CANONICAL_TIMING_SETS));
    var tf = opts.timeFormat || '12h';
    var theme = opts.theme || 'light';
    var cleanSets = sanitizeSets(rawSets);
    var sets = (cleanSets || []).map(normaliseSet).filter(function (s) { return s.items.length; });
    sets.sort(function (a, b) {
      var x = parseInt((String(a.code).match(/\d+/) || [0])[0], 10), y = parseInt((String(b.code).match(/\d+/) || [0])[0], 10);
      return x - y;
    });
    if (!sets.length) {
      return '<div class="ttx ttx-theme-' + escHtml(theme) + '"><div class="ttx-empty">No timing sets are configured yet, so the room matrix cannot be drawn.</div></div>';
    }

    var byCode = {}; sets.forEach(function (s) { byCode[s.code] = s; });
    var defCode = (sets.filter(function (s) { return s.isDefault; })[0] || sets[0]).code;
    var axis = buildAxis(sets);
    var nonContinuationSlots = (opts.slots || []).filter(function (s) {
      return s && !s.isSpanContinuation && !(Number(s.spanIndex) > 0);
    });

    var resolved = [];
    nonContinuationSlots.forEach(function (raw) {
      var r = resolveSlot(raw, byCode, defCode);
      if (!r) return;
      var a = colAtStart(axis, r.s), z = colAtEnd(axis, r.e);
      r.c0 = a.c; r.c1 = Math.max(z.c, a.c + 1); r.snapped = !(a.exact && z.exact);
      resolved.push(r);
    });

    var isWeeklyRoom = Boolean(opts.days);
    var rowItems = isWeeklyRoom
      ? (opts.days || DEFAULT_DAYS).map(function (d) {
          var dFull = Array.isArray(d) ? d[0] : d;
          var list = resolved.filter(function (r) { return r.day === dayKey(dFull); });
          return { key: dFull, label: dFull, meta: 'Weekly Matrix', roomName: opts.roomName || '', status: 'Available', slots: list };
        })
      : (opts.rooms || []).map(function (rm) {
          var rKey = String(rm.hallNo || rm.name || '').trim();
          var targetDay = dayKey(opts.day || 'Monday');
          var list = resolved.filter(function (r) {
            return r.day === targetDay && String(r.raw.hallNo || r.raw.room || '').trim().toLowerCase() === rKey.toLowerCase();
          });
          var isUnavailable = rm.status && String(rm.status).toLowerCase() !== 'available' && String(rm.status).toLowerCase() !== 'active';
          var meta = (rm.type || 'Hall') + ' · ' + (rm.capacity != null ? rm.capacity : '—') + ' seats' + (isUnavailable ? (' · ' + rm.status) : '');
          return { key: rKey, label: rKey, meta: meta, roomName: rKey, status: rm.status || 'Available', isUnavailable: isUnavailable, slots: list };
        });

    rowItems.forEach(function (row) {
      row.slots.sort(function (a, b) { return a.s - b.s || a.e - b.e; });
      row.slots.forEach(function (a, i) {
        for (var j = i + 1; j < row.slots.length; j++) {
          if (row.slots[j].s < a.e && a.s < row.slots[j].e) { a.clash = true; row.slots[j].clash = true; }
        }
      });
      var laneEnds = [];
      row.slots.forEach(function (r) {
        var l = 0; while (l < laneEnds.length && laneEnds[l] > r.c0) l++;
        laneEnds[l] = r.c1; r.lane = l;
      });
      row.laneCount = Math.max(1, laneEnds.length);
    });

    var laneColor = function (i) { return LANE_COLORS[i % LANE_COLORS.length]; };
    var bodyRowTracks = [];
    rowItems.forEach(function (r) { for (var k = 0; k < r.laneCount; k++) bodyRowTracks.push('minmax(76px,auto)'); });
    var chrome = buildTtxChromeHtml(axis, sets, { ...opts, firstColWidth: isWeeklyRoom ? '115px' : '140px' }, isWeeklyRoom ? 'Day / Period' : 'Hall / Period', bodyRowTracks);
    var html = chrome.html;
    var r0 = chrome.headerRows + 1;
    var selSlot = opts.selectedSlot || null;
    var roMode = Boolean(opts.roMode);

    rowItems.forEach(function (row) {
      var rEnd = r0 + row.laneCount;
      var dayForFree = isWeeklyRoom ? row.key : (opts.day || 'Monday');

      html += '<div class="ttx-day" style="grid-column:1/2;grid-row:' + r0 + '/' + rEnd + ';">';
      html += '<div class="day-label">' + escHtml(row.label) + '</div>';
      html += '<div class="day-date">' + escHtml(row.meta) + '</div>';
      html += '</div>';

      /* Track which columns are occupied on lane 0 so unbooked non-break columns show clickable Free slots */
      var occupiedCols = {};
      row.slots.forEach(function (r) {
        if (r.lane === 0) {
          for (var c = r.c0; c < r.c1; c++) occupiedCols[c] = true;
        }
      });

      axis.segs.forEach(function (sg) {
        var cls = 'ttx-bg';
        if (sg.empty) cls += ' is-gap';
        else if (sg.allBreak) cls += ' is-break';
        else if (sg.someBreak) cls += ' is-partial';
        html += '<div class="' + cls + '" style="grid-column:' + (sg.i + 2) + '/' + (sg.i + 3) + ';grid-row:' + r0 + '/' + rEnd + ';"></div>';

        if (!sg.empty && !sg.allBreak && !occupiedCols[sg.i] && !roMode && !row.isUnavailable && row.roomName) {
          var s1It = sg.covers[0], s2It = sg.covers[1];
          var pS1 = (s1It && s1It.kind === 'period') ? ('P' + s1It.num) : '';
          var pS2 = (s2It && s2It.kind === 'period') ? ('P' + s2It.num) : '';
          var matchesTarget = Boolean(
            selSlot && selSlot.entry && selSlot.interval &&
            dayKey(selSlot.entry.day) === dayKey(dayForFree) &&
            selSlot.interval.startMin < sg.e && selSlot.interval.endMin > sg.s
          );
          html += '<button type="button" class="ttx-free-btn tt-hall-free-btn' + (matchesTarget ? ' is-target' : '') + '" data-hall="' + escHtml(row.roomName) + '" data-day="' + escHtml(dayForFree) + '" data-start-min="' + sg.s + '" data-end-min="' + sg.e + '" data-period-s1="' + escHtml(pS1) + '" data-period-s2="' + escHtml(pS2) + '" style="grid-column:' + (sg.i + 2) + '/' + (sg.i + 3) + ';grid-row:' + r0 + '/' + (r0 + 1) + ';" title="' + escHtml(selSlot ? ('Assign ' + row.roomName + ' to ' + (selSlot.entry?.subject || 'selected slot')) : ('Schedule in ' + row.roomName + ' (' + range(sg.s, sg.e, tf) + ')')) + '">';
          html += matchesTarget ? '+ Take' : '+';
          html += '</button>';
        }
      });

      row.slots.forEach(function (r) {
        var raw = r.raw;
        var subName = resolveSubjectName(raw);
        var clsName = raw.className || raw.class || raw.section || '';
        var teacher = raw.teacher || '';
        var isLab = r.variant === 'lab' || (subName || '').toLowerCase().includes('lab') || (raw.type === 'Lab');
        var cardCls = 'ttx-card-wrap faculty-slot-card ' + r.variant + (isLab ? ' lab' : '') + (r.clash ? ' clash' : '') + (!isWeeklyRoom && row.roomName ? ' is-clickable-room' : '');
        var li = sets.map(function (s) { return s.code; }).indexOf(r.setCode);
        var setChipColor = laneColor(Math.max(0, li));
        var setLabel = (r.setCode || '').replace(/^SET[_\s-]*/i, 'S');
        var pLabel = r.periodNum ? ('P' + r.periodNum + (r.span > 1 ? '–P' + (r.periodNum + r.span - 1) : '')) : '';
        var chipText = [setLabel, pLabel].filter(Boolean).join(' · ');
        var hoverId = registerHoverSlot(Object.assign({}, raw, {
          subjectName: subName,
          className: clsName || '',
          teacher: teacher,
          room: row.roomName || raw.room || raw.hallNo || '',
          day: raw.day || row.day || '',
          period: r.periodNum || raw.period,
          span: r.span || raw.span || 1,
          clockRange: range(r.s, r.e, tf),
          timingSetCode: r.setCode || raw.timingSetCode || '',
          isSub: r.isSub,
          isLab: r.isLab,
          isDouble: r.isDouble,
          isCombined: r.isCombined,
          clash: r.clash,
          snapped: r.snapped,
          actionHint: (!isWeeklyRoom && row.roomName) ? 'Click to filter this room' : '',
          masters: opts.masters || (typeof window !== 'undefined' ? window._masterData : null)
        }));
        var hoverAttr = hoverId ? ' data-slot-hover="' + escHtml(hoverId) + '"' : '';
        var clickAttr = (!isWeeklyRoom && row.roomName) ? ' onclick="event.stopPropagation(); selectRoom(\'' + escHtml(row.roomName) + '\');"' : '';

        html += '<div class="' + cardCls + '"' + hoverAttr + ' style="grid-column:' + (r.c0 + 2) + '/' + (r.c1 + 2) + ';grid-row:' + (r0 + r.lane) + '/' + (r0 + r.lane + 1) + ';"' + clickAttr + '>';
        html += '<div class="faculty-slot-top">';
        html += '<b class="faculty-slot-sub" title="' + escHtml(subName) + '">' + escHtml(subName) + '</b>';
        if (chipText) {
          html += '<span class="ttx-chip" style="--lane:' + setChipColor + '">' + escHtml(chipText) + '</span>';
        }
        html += '</div>';

        html += '<div class="faculty-slot-meta">';
        if (clsName) {
          html += '<span style="font-size:11px;font-weight:600;color:var(--td,#1e293b);display:inline-flex;align-items:center;gap:3px;"><re-icon icon="chalkboard"></re-icon> ' + escHtml(clsName) + '</span>';
        }
        if (teacher) {
          html += '<span style="font-size:11px;color:var(--tmu);">' + escHtml(teacher) + '</span>';
        }
        if (r.isSub) {
          html += '<span class="pill warn" style="font-size:9.5px;padding:1px 4px;">Sub</span>';
        }
        if (r.isLab) {
          html += '<span class="pill warn ttx-span-pill" style="font-size:9.5px;padding:1px 4px;">Lab · ' + r.span + 'p</span>';
        } else if (r.isDouble) {
          html += '<span class="pill ttx-span-pill" style="font-size:9.5px;padding:1px 4px;background:#fef3c7;color:#92400e;">Double · 2p</span>';
        }
        if (r.isCombined) {
          var combText = (Array.isArray(raw.combinedWith) && raw.combinedWith.length) ? ('Comb: ' + raw.combinedWith.join('+')) : 'Combined';
          html += '<span class="pill" style="font-size:9.5px;padding:1px 4px;background:#ede9fe;color:#5b21b6;">' + escHtml(combText) + '</span>';
        }
        if (r.clash) {
          html += '<span class="pill red" style="font-size:9.5px;padding:1px 4px;">⚠ Clash</span>';
        }
        html += '</div>';
        html += '<div class="faculty-slot-time">' + escHtml(range(r.s, r.e, tf)) + '</div>';
        html += '</div>';
      });

      r0 = rEnd;
    });

    html += '</div>';
    html += '</div>';
    html += '</div>';
    return html;
  }

  /* ── Shared Floating Slot Hover Inspector (TTSlotHover) ─────────────── */
  var _hoverStore = new Map();
  var _hoverSeq = 0;
  var _hoverMax = 2000;
  var _hoverCardEl = null;
  var _hoverActiveTarget = null;
  var _hoverOpenTimer = null;
  var _hoverCloseTimer = null;
  var _hoverEventsBound = false;

  function resolveGlobalMasters() {
    if (typeof window !== 'undefined' && window._masterData) return window._masterData;
    return null;
  }

  function enrichHoverData(raw, explicitMasters) {
    var d = Object.assign({}, raw || {});
    var md = explicitMasters || d.masters || resolveGlobalMasters() || {};
    var subs = Array.isArray(md.subjects) ? md.subjects : [];
    var teachers = Array.isArray(md.teachers) ? md.teachers : [];
    var rooms = Array.isArray(md.rooms) ? md.rooms : [];
    var classes = Array.isArray(md.classes) ? md.classes : [];

    var subjId = d.subjectId ? String(typeof d.subjectId === 'object' ? (d.subjectId._id || d.subjectId.id || '') : d.subjectId) : '';
    var subjNeedle = String(d.subjectName || d.subject || d.courseCode || d.subjectCode || '').trim().toLowerCase();
    var sDoc = subs.find(function (s) {
      if (!s) return false;
      if (subjId && String(s._id || s.id) === subjId) return true;
      var c = String(s.code || s.courseCode || '').trim().toLowerCase();
      var sn = String(s.shortForm || s.shortName || '').trim().toLowerCase();
      var n = String(s.name || '').trim().toLowerCase();
      var combo = (c && sn) ? (c + ' ' + sn) : '';
      return Boolean(subjNeedle && (c === subjNeedle || sn === subjNeedle || n === subjNeedle || (combo && combo === subjNeedle)));
    }) || null;

    if (sDoc) {
      if (!d.courseCode && (sDoc.code || sDoc.courseCode)) d.courseCode = sDoc.code || sDoc.courseCode;
      if (!d.subjectFull && sDoc.name) d.subjectFull = sDoc.name;
      if (!d.shortName && (sDoc.shortForm || sDoc.shortName)) d.shortName = sDoc.shortForm || sDoc.shortName;
      if (!d.subjectType && sDoc.type) d.subjectType = sDoc.type;
      if (d.credits == null && sDoc.credits != null) d.credits = sDoc.credits;
      if (d.isBlend == null && sDoc.isBlend != null) d.isBlend = Boolean(sDoc.isBlend);
    }

    var tid = d.teacherId ? String(typeof d.teacherId === 'object' ? (d.teacherId._id || d.teacherId.id || '') : d.teacherId) : '';
    var tNameNeedle = String(d.teacherName || d.teacher || '').trim().toLowerCase();
    var tDoc = teachers.find(function (t) {
      if (!t) return false;
      if (tid && String(t._id || t.id) === tid) return true;
      var fn = String(t.fullName || t.name || '').trim().toLowerCase();
      return Boolean(tNameNeedle && (fn === tNameNeedle || String(t.username || '').trim().toLowerCase() === tNameNeedle));
    }) || null;

    if (tDoc) {
      if (!d.teacherName && !d.teacher && (tDoc.fullName || tDoc.name)) d.teacherName = tDoc.fullName || tDoc.name;
      if (!d.teacherDesignation && tDoc.designation) d.teacherDesignation = tDoc.designation;
      if (!d.teacherTrackId && tDoc.trackId) d.teacherTrackId = tDoc.trackId;
      if (!d.teacherDept && (tDoc.deptCode || (tDoc.deptId && tDoc.deptId.code))) {
        d.teacherDept = tDoc.deptCode || tDoc.deptId.code;
      }
    }

    var rid = (d.roomId || d.hallId) ? String(typeof (d.roomId || d.hallId) === 'object' ? ((d.roomId || d.hallId)._id || '') : (d.roomId || d.hallId)) : '';
    var rNeedle = String(d.room || d.hallNo || d.hallName || '').trim().toLowerCase();
    var rDoc = rooms.find(function (rm) {
      if (!rm) return false;
      if (rid && String(rm._id || rm.id) === rid) return true;
      var h = String(rm.hallNo || '').trim().toLowerCase();
      var rn = String(rm.name || '').trim().toLowerCase();
      return Boolean(rNeedle && (h === rNeedle || rn === rNeedle));
    }) || null;

    if (rDoc) {
      if (!d.room && (rDoc.hallNo || rDoc.name)) d.room = rDoc.hallNo || rDoc.name;
      if (!d.roomType && rDoc.type) d.roomType = rDoc.type;
      if (!d.roomBuilding && (rDoc.buildingName || rDoc.block)) d.roomBuilding = rDoc.buildingName || rDoc.block;
      if (d.roomFloor == null && rDoc.floor != null && rDoc.floor !== '') d.roomFloor = rDoc.floor;
      if (d.roomCapacity == null && rDoc.capacity != null) d.roomCapacity = rDoc.capacity;
    }

    var cid = d.classId ? String(typeof d.classId === 'object' ? (d.classId._id || d.classId.id || '') : d.classId) : '';
    var cNeedle = String(d.className || d.section || '').trim().toLowerCase();
    var cDoc = classes.find(function (c) {
      if (!c) return false;
      if (cid && String(c._id || c.id) === cid) return true;
      return Boolean(cNeedle && (String(c.name || '').trim().toLowerCase() === cNeedle || String(c.code || '').trim().toLowerCase() === cNeedle));
    }) || null;

    if (cDoc) {
      if ((!d.className || d.className === 'General') && cDoc.name) d.className = cDoc.name;
      if (!d.classBatch && cDoc.batch) d.classBatch = cDoc.batch;
      if (!d.classDept && (cDoc.deptCode || (cDoc.deptId && cDoc.deptId.code))) d.classDept = cDoc.deptCode || cDoc.deptId.code;
      if (!d.timingSetCode && cDoc.timingSetCode) d.timingSetCode = cDoc.timingSetCode;
    }

    delete d.masters;
    return d;
  }

  function buildHoverCardModel(rawInput) {
    var d = enrichHoverData(rawInput);
    var span = Math.max(1, Number(d.span || d.duration || 1) || 1);
    var isExam = Boolean(d.isExamOverlay);
    var isActivity = Boolean(d.kind === 'activity' || d.type === 'activity' || d.activityId || d.activityLabel);
    var isLab = Boolean(d.isLab || d.kind === 'lab' || d.type === 'Lab' || span >= 3);
    var isDouble = Boolean(!isLab && (d.isDouble || d.kind === 'double' || span === 2));
    var combList = Array.isArray(d.combinedWith) ? d.combinedWith.filter(Boolean) : [];
    var isCombined = Boolean(d.isCombined || d.kind === 'combined' || d.type === 'Combined' || d.combinedGroupId || combList.length);

    var kindLabel = 'Theory';
    var kindTone = 'is-theory';
    if (isExam) { kindLabel = 'Exam Session'; kindTone = 'is-exam'; }
    else if (isActivity) { kindLabel = 'Activity'; kindTone = 'is-activity'; }
    else if (isLab) { kindLabel = 'Lab \u00B7 ' + span + 'p'; kindTone = 'is-lab'; }
    else if (isCombined) { kindLabel = 'Combined'; kindTone = 'is-comb'; }
    else if (isDouble) { kindLabel = 'Double \u00B7 ' + span + 'p'; kindTone = 'is-double'; }

    var code = String(d.courseCode || d.subjectCode || '').trim();
    var shortName = String(d.shortName || d.subjectShortName || d.shortForm || '').trim();
    var subjectFull = String(d.subjectFull || d.activityLabel || d.subjectName || d.subject || 'Scheduled Session').trim();
    if (/^[0-9a-fA-F]{24}$/.test(subjectFull)) {
      subjectFull = shortName || code || 'Subject';
    }

    var subParts = [];
    if (shortName && subjectFull.toLowerCase().indexOf(shortName.toLowerCase()) === -1) {
      subParts.push('Short: ' + shortName);
    }
    if (d.isBlend) subParts.push('Blend (Theory + Lab)');
    if (d.credits != null && d.credits !== '') subParts.push(String(d.credits) + ' Credits');
    if (isExam && d.examTitle) subParts.push(d.examTitle);

    var pStr = String(d.period != null ? d.period : '').replace(/^P/i, '');
    var pNum = parseInt(pStr, 10) || 0;
    var periodText = pNum
      ? ('Period ' + pNum + (span > 1 ? '\u2013' + (pNum + span - 1) : '') + ' (' + span + (span === 1 ? ' hr' : ' hrs') + ')')
      : (span > 1 ? span + ' periods' : '1 period');

    var timePieces = [];
    if (d.day) timePieces.push(String(d.day));
    timePieces.push(periodText);
    if (d.clockRange) timePieces.push(String(d.clockRange));
    var timeHeadline = timePieces.join(' \u00B7 ');

    var flags = [];
    if (d.pinned) flags.push({ text: 'Pinned \u00B7 PER-12', tone: 'is-pin' });
    if (d.isSub || d.substituteTeacher) flags.push({ text: 'Substituted', tone: 'is-warn' });
    if (d.needsSubstitute || d.teacherOnLeave) flags.push({ text: 'Needs Sub', tone: 'is-danger' });
    if (d.clash) flags.push({ text: 'Clash', tone: 'is-danger' });
    if (d.diffState === 'diff') flags.push({ text: 'Differs vs other option', tone: 'is-diff' });
    else if (d.diffState === 'same') flags.push({ text: 'Same in both options', tone: 'is-pin' });
    if (d.snapped) flags.push({ text: 'Off-grid timing', tone: 'is-warn' });

    var rows = [];

    var teacherDisplay = d.substituteTeacher
      ? (String(d.substituteTeacher) + ' (Sub)')
      : String(d.teacherName || d.teacher || (isActivity ? 'Unstaffed Activity' : 'Unassigned')).trim();
    var tMetaParts = [];
    if (d.substituteTeacher && (d.teacherName || d.teacher)) {
      tMetaParts.push('Original faculty: ' + (d.teacherName || d.teacher));
    }
    if (d.teacherTrackId) tMetaParts.push(d.teacherTrackId);
    if (d.teacherDesignation) tMetaParts.push(d.teacherDesignation);
    if (d.teacherDept) tMetaParts.push(d.teacherDept);
    if (d.blendTeachersLabel) tMetaParts.push('Blend team: ' + d.blendTeachersLabel);
    rows.push({ label: 'Faculty', value: teacherDisplay, meta: tMetaParts.join(' \u00B7 ') });

    var roomDisplay = String(d.room || d.hallNo || d.hallName || (d.pinned ? 'Pinned Venue' : 'Unassigned')).trim();
    var rMetaParts = [];
    if (d.roomType) rMetaParts.push(d.roomType);
    if (d.roomBuilding) rMetaParts.push(d.roomBuilding);
    if (d.roomFloor != null && d.roomFloor !== '') {
      var fl = String(d.roomFloor);
      rMetaParts.push(/^\d+$/.test(fl) ? ('Floor ' + fl) : fl);
    }
    if (d.roomCapacity) rMetaParts.push('Cap ' + d.roomCapacity);
    rows.push({ label: 'Venue', value: roomDisplay, meta: rMetaParts.join(' \u00B7 ') });

    var clsDisplay = String(d.className || d.section || 'Class').trim();
    var cMetaParts = [];
    if (d.classBatch) cMetaParts.push('Batch ' + d.classBatch);
    if (d.classDept) cMetaParts.push(d.classDept);
    if (combList.length) cMetaParts.push('Combined with: ' + combList.join(', '));
    else if (isCombined) cMetaParts.push('Combined multi-class session');
    if (d.combinedGroupId) cMetaParts.push('Group ' + d.combinedGroupId);
    rows.push({ label: 'Class', value: clsDisplay, meta: cMetaParts.join(' \u00B7 ') });

    if (d.notes || d.activityLabel) {
      var noteVal = [d.activityLabel && d.activityLabel !== subjectFull ? d.activityLabel : '', d.notes || ''].filter(Boolean).join(' \u2014 ');
      if (noteVal) rows.push({ label: 'Notes', value: noteVal, meta: '' });
    }

    var alerts = [];
    if (isExam && d.examTitle) {
      alerts.push({ text: 'Exam Overlay: ' + d.examTitle + (d.examWindow ? ' (' + d.examWindow + ')' : ''), tone: 'is-danger' });
    }
    if (d.substituteTeacher) {
      alerts.push({ text: 'Active Substitution: ' + d.substituteTeacher + ((d.teacherName || d.teacher) ? ' covering for ' + (d.teacherName || d.teacher) : ''), tone: 'is-warn' });
    } else if (d.needsSubstitute || d.teacherOnLeave) {
      alerts.push({ text: 'Scheduled faculty is on approved leave \u2014 substitute needed.', tone: 'is-danger' });
    }
    if (d.clash) {
      alerts.push({ text: 'Schedule overlap detected at this clock window.', tone: 'is-danger' });
    }
    if (d.attendanceSummary) {
      alerts.push({
        text: 'Attendance: ' + d.attendanceSummary,
        tone: d.attendanceTone || 'is-info'
      });
    }

    var envLabel = '';
    if (d.sourceLabel) envLabel = String(d.sourceLabel);
    else if (d.source === 'development' || d.status === 'draft') envLabel = 'Development Draft';
    else if (d.source === 'production' || d.status === 'published') envLabel = 'Production Live';
    else envLabel = 'Weekly Schedule';

    return {
      code: code,
      kindLabel: kindLabel,
      kindTone: kindTone,
      flags: flags,
      title: subjectFull,
      subline: subParts.join(' \u00B7 '),
      timeHeadline: timeHeadline,
      timingSet: String(d.timingSetCode || '').trim(),
      rows: rows,
      alerts: alerts,
      footLeft: envLabel,
      footRight: String(d.actionHint || '').trim()
    };
  }

  function registerHoverSlot(payload) {
    if (!payload) return '';
    _hoverSeq += 1;
    var key = 'sh_' + _hoverSeq;
    if (_hoverStore.size >= _hoverMax) {
      var oldest = _hoverStore.keys().next().value;
      if (oldest) _hoverStore.delete(oldest);
    }
    _hoverStore.set(key, payload);
    return key;
  }

  function makeHoverEl(tag, cls, txt) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (txt != null && txt !== '') el.textContent = String(txt);
    return el;
  }

  function ensureHoverCardEl() {
    if (typeof document === 'undefined') return null;
    if (_hoverCardEl && document.body.contains(_hoverCardEl)) return _hoverCardEl;
    _hoverCardEl = document.getElementById('tt-slot-hover-card');
    if (!_hoverCardEl) {
      _hoverCardEl = document.createElement('div');
      _hoverCardEl.id = 'tt-slot-hover-card';
      _hoverCardEl.className = 'tt-shc';
      _hoverCardEl.setAttribute('role', 'tooltip');
      _hoverCardEl.setAttribute('aria-hidden', 'true');
      document.body.appendChild(_hoverCardEl);
    }
    return _hoverCardEl;
  }

  function renderHoverCardDom(model) {
    var card = ensureHoverCardEl();
    if (!card) return null;
    while (card.firstChild) card.removeChild(card.firstChild);

    var head = makeHoverEl('div', 'tt-shc-head');
    var badges = makeHoverEl('div', 'tt-shc-badges');
    if (model.code) badges.appendChild(makeHoverEl('span', 'tt-shc-code', model.code));
    badges.appendChild(makeHoverEl('span', 'tt-shc-kind ' + model.kindTone, model.kindLabel));
    (model.flags || []).forEach(function (f) {
      badges.appendChild(makeHoverEl('span', 'tt-shc-flag ' + (f.tone || 'is-pin'), f.text));
    });
    head.appendChild(badges);
    head.appendChild(makeHoverEl('h4', 'tt-shc-title', model.title));
    if (model.subline) head.appendChild(makeHoverEl('div', 'tt-shc-subline', model.subline));

    var timeBar = makeHoverEl('div', 'tt-shc-timebar');
    timeBar.appendChild(makeHoverEl('span', '', model.timeHeadline));
    if (model.timingSet) {
      timeBar.appendChild(makeHoverEl('span', 'tt-shc-setchip', model.timingSet.replace(/_/g, ' ')));
    }
    head.appendChild(timeBar);
    card.appendChild(head);

    var body = makeHoverEl('div', 'tt-shc-body');
    (model.rows || []).forEach(function (r) {
      var row = makeHoverEl('div', 'tt-shc-row');
      row.appendChild(makeHoverEl('span', 'tt-shc-lbl', r.label));
      var vb = makeHoverEl('div', 'tt-shc-valbox');
      vb.appendChild(makeHoverEl('span', 'tt-shc-val', r.value));
      if (r.meta) vb.appendChild(makeHoverEl('span', 'tt-shc-meta', r.meta));
      row.appendChild(vb);
      body.appendChild(row);
    });

    if (model.alerts && model.alerts.length) {
      var alertsWrap = makeHoverEl('div', 'tt-shc-alerts');
      model.alerts.forEach(function (a) {
        alertsWrap.appendChild(makeHoverEl('div', 'tt-shc-alert ' + (a.tone || 'is-info'), a.text));
      });
      body.appendChild(alertsWrap);
    }
    card.appendChild(body);

    if (model.footLeft || model.footRight) {
      var foot = makeHoverEl('div', 'tt-shc-foot');
      foot.appendChild(makeHoverEl('span', '', model.footLeft));
      if (model.footRight) foot.appendChild(makeHoverEl('span', '', model.footRight));
      card.appendChild(foot);
    }
    return card;
  }

  function positionHoverCard(anchorEl, card) {
    if (!anchorEl || !card || typeof window === 'undefined') return;
    var rect = anchorEl.getBoundingClientRect();
    var vw = window.innerWidth || 1280;
    var vh = window.innerHeight || 720;
    var pad = 12;
    var gap = 10;
    var w = card.offsetWidth || 356;
    var h = card.offsetHeight || 260;

    var left = rect.left + (rect.width / 2) - (w / 2);
    if (left < pad) left = pad;
    if (left + w > vw - pad) left = Math.max(pad, vw - w - pad);

    var top = rect.bottom + gap;
    if (top + h > vh - pad) {
      var above = rect.top - h - gap;
      if (above >= pad) {
        top = above;
      } else {
        // Side placement when very tall card & mid-screen anchor
        var rightPos = rect.right + gap;
        var leftPos = rect.left - w - gap;
        if (rightPos + w <= vw - pad) left = rightPos;
        else if (leftPos >= pad) left = leftPos;
        top = Math.max(pad, Math.min(vh - h - pad, rect.top));
      }
    }
    card.style.left = Math.round(left) + 'px';
    card.style.top = Math.round(top) + 'px';
  }

  function restoreNativeTitle(el) {
    if (!el || !el.getAttribute) return;
    var orig = el.getAttribute('data-tt-orig-title');
    if (orig !== null) {
      el.setAttribute('title', orig);
      el.removeAttribute('data-tt-orig-title');
    }
  }

  function hideHoverCardNow() {
    clearTimeout(_hoverOpenTimer);
    clearTimeout(_hoverCloseTimer);
    if (_hoverActiveTarget) {
      restoreNativeTitle(_hoverActiveTarget);
      _hoverActiveTarget = null;
    }
    if (_hoverCardEl) {
      _hoverCardEl.classList.remove('is-open');
      _hoverCardEl.setAttribute('aria-hidden', 'true');
    }
  }

  function showHoverForTarget(el) {
    if (!el) return;
    var id = el.getAttribute('data-slot-hover');
    var data = id ? _hoverStore.get(id) : null;
    if (!data) return;

    var nativeTitle = el.getAttribute('title');
    if (nativeTitle) {
      el.setAttribute('data-tt-orig-title', nativeTitle);
      el.removeAttribute('title');
    }

    var card = renderHoverCardDom(buildHoverCardModel(data));
    if (!card) return;
    positionHoverCard(el, card);
    card.classList.add('is-open');
    card.setAttribute('aria-hidden', 'false');
  }

  function initHoverDelegate() {
    if (_hoverEventsBound || typeof document === 'undefined') return;
    _hoverEventsBound = true;

    document.addEventListener('mouseover', function (e) {
      var target = e.target && e.target.closest ? e.target.closest('[data-slot-hover]') : null;
      if (!target) return;
      if (_hoverActiveTarget && _hoverActiveTarget !== target) {
        restoreNativeTitle(_hoverActiveTarget);
      }
      var wasOpen = Boolean(_hoverCardEl && _hoverCardEl.classList.contains('is-open'));
      _hoverActiveTarget = target;
      clearTimeout(_hoverCloseTimer);
      clearTimeout(_hoverOpenTimer);
      if (wasOpen) {
        showHoverForTarget(target);
      } else {
        _hoverOpenTimer = setTimeout(function () {
          if (_hoverActiveTarget === target) showHoverForTarget(target);
        }, 90);
      }
    });

    document.addEventListener('mouseout', function (e) {
      if (!_hoverActiveTarget) return;
      var leaving = e.target && e.target.closest ? e.target.closest('[data-slot-hover]') : null;
      if (!leaving || leaving !== _hoverActiveTarget) return;
      var toEl = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('[data-slot-hover]') : null;
      if (toEl === _hoverActiveTarget) return;
      restoreNativeTitle(_hoverActiveTarget);
      if (!toEl) {
        clearTimeout(_hoverOpenTimer);
        clearTimeout(_hoverCloseTimer);
        _hoverCloseTimer = setTimeout(hideHoverCardNow, 80);
      }
    });

    document.addEventListener('mousedown', hideHoverCardNow);
    document.addEventListener('dragstart', hideHoverCardNow);
    document.addEventListener('scroll', hideHoverCardNow, true);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') hideHoverCardNow();
    });
  }

  initHoverDelegate();

  var SlotHoverApi = {
    register: registerHoverSlot,
    get: function (id) { return _hoverStore.get(id) || null; },
    buildCardModel: buildHoverCardModel,
    enrichData: enrichHoverData,
    hide: hideHoverCardNow
  };
  global.TTSlotHover = SlotHoverApi;

  global.TeacherTimetable = {
    mount: mount,
    renderHtml: renderHtml,
    renderRoomMatrixHtml: renderRoomMatrixHtml,
    computeModel: computeModel,
    normaliseSet: normaliseSet,
    CANONICAL_TIMING_SETS: CANONICAL_TIMING_SETS,
    CLASS_PALETTE: CLASS_PALETTE,
    getClassKey: getClassKey,
    getClassColor: getClassColor,
    buildClassColorMap: buildClassColorMap,
    SlotHover: SlotHoverApi
  };
})(typeof window !== 'undefined' ? window : globalThis);
