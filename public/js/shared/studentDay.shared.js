/**
 * public/js/shared/studentDay.shared.js
 * Student dashboard day logic: merge consecutive periods into blocks, work out each block's
 * status against a clock, pick the "next class", and format times.
 * UMD: window.StudentDay in the browser, require() on the server (services/studentPortal).
 *
 * Pure functions. No clock of its own: every function takes `nowMin` (minutes after midnight in
 * the institution timezone, from the SERVER) so the answer never depends on the device clock.
 * Nothing here knows about any particular college: period times, staff and subjects all come in
 * as data.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.StudentDay = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** Reasons a student may give for a self-absence (the design's four chips). */
  var SELF_ABSENT_REASONS = ['Unwell', 'Personal work', 'Travel', 'Other'];

  function toMin(hhmm) {
    var m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm == null ? '' : hhmm));
    if (!m) return NaN;
    return (Number(m[1]) % 24) * 60 + Number(m[2]);
  }

  /** 525 -> '8:45 AM' */
  function fmt12(min) {
    if (!isFinite(min)) return '';
    var h = Math.floor(min / 60), mm = min % 60, h12 = ((h + 11) % 12) + 1;
    return h12 + ':' + (mm < 10 ? '0' : '') + mm + ' ' + (h % 24 < 12 ? 'AM' : 'PM');
  }

  /** 85 -> '1 h 25 min', 120 -> '2 h', 45 -> '45 min' */
  function dur(min) {
    min = Math.max(0, Math.round(min));
    var h = Math.floor(min / 60), r = min % 60;
    return h ? h + ' h' + (r ? ' ' + r + ' min' : '') : r + ' min';
  }

  function greeting(nowMin) {
    return nowMin < 720 ? 'Good morning' : nowMin < 960 ? 'Good afternoon' : 'Good evening';
  }

  /** [1,2] -> 'P1–P2', [7,8,9] -> 'P7–P9', [3] -> 'P3' */
  function periodLabel(periods) {
    if (!periods || !periods.length) return '';
    var a = periods[0], b = periods[periods.length - 1];
    return a === b ? 'P' + a : 'P' + a + '–P' + b;
  }

  /**
   * Turn today's schedule rows into blocks.
   * Rows are what services/studentPortal/todayPlan.js returns as todaySchedule, each one
   * { period, span, start, end, code, name, teacher, teacherTrackId, isLab, isCancelled }.
   * A row with span > 1 covers period..period+span-1 (its end comes from periodTimes).
   * Consecutive periods are merged into one block when subject and staff are the same and the
   * second starts exactly when the first ends (a break in between keeps them apart).
   *
   * @param {Array} rows
   * @param {Object<number,{start:string,end:string}>} periodTimes  period number -> times
   */
  function mergeBlocks(rows, periodTimes) {
    var times = periodTimes || {};
    var periods = [];
    (rows || []).forEach(function (r) {
      var first = Number(r.period);
      if (!first) return;
      var span = Math.max(1, Number(r.span) || 1);
      for (var i = 0; i < span; i++) {
        var n = first + i;
        var t = times[n] || {};
        var start = t.start || (i === 0 ? r.start : '');
        var end = t.end || (i === span - 1 ? r.end : '');
        periods.push({
          period: n, start: start, end: end,
          code: r.code || r.subject || '', name: r.name || r.subject || '',
          staff: r.teacher || '', staffKey: r.teacherTrackId || r.teacher || '',
          isLab: !!r.isLab, cancelled: !!r.isCancelled,
          note: r.note || ''
        });
      }
    });
    periods.sort(function (a, b) { return a.period - b.period; });

    var blocks = [];
    periods.forEach(function (p) {
      var last = blocks[blocks.length - 1];
      var lastP = last && last.periods[last.periods.length - 1];
      var canMerge = last && p.period === lastP + 1 &&
        last.code === p.code && last.name === p.name && last.staffKey === p.staffKey &&
        last.cancelled === p.cancelled && last.end === p.start && last.end !== '';
      if (canMerge) {
        last.periods.push(p.period);
        last.end = p.end;
        last.isLab = last.isLab || p.isLab;
      } else {
        blocks.push({
          periods: [p.period], start: p.start, end: p.end,
          code: p.code, name: p.name, staff: p.staff, staffKey: p.staffKey,
          isLab: p.isLab, cancelled: p.cancelled, note: p.note
        });
      }
    });

    blocks.forEach(function (b) {
      b.id = 'p' + b.periods[0] + (b.periods.length > 1 ? '-' + b.periods[b.periods.length - 1] : '');
      b.p = periodLabel(b.periods);
      b.periodCount = b.periods.length;
      b.startMin = toMin(b.start);
      b.endMin = toMin(b.end);
      b.lab = b.isLab && b.periodCount >= 2; // the "Lab · 3 periods" tag
      b.hasName = !!b.name && b.name !== b.code;
    });
    return blocks;
  }

  /**
   * Breaks between blocks, taken from the timing set (rows flagged isBreak), falling back to a plain
   * "Break" for any other gap. Returns [{ beforeBlockId, label, start, end }].
   * @param {Array} blocks
   * @param {Array<{start:string,end:string,label?:string,isBreak?:boolean}>} timingPeriods
   */
  function breaksBetween(blocks, timingPeriods) {
    var out = [];
    var breaks = (timingPeriods || []).filter(function (p) { return p && p.isBreak && p.start && p.end; });
    for (var i = 1; i < blocks.length; i++) {
      var prev = blocks[i - 1], cur = blocks[i];
      if (!(cur.startMin > prev.endMin)) continue;
      var hit = null;
      for (var k = 0; k < breaks.length; k++) {
        var bs = toMin(breaks[k].start), be = toMin(breaks[k].end);
        if (bs >= prev.endMin && be <= cur.startMin) { hit = breaks[k]; break; }
      }
      out.push({
        beforeBlockId: cur.id,
        label: (hit && hit.label) || 'Break',
        start: hit ? hit.start : prev.end,
        end: hit ? hit.end : cur.start
      });
    }
    return out;
  }

  /**
   * Status of every block against the clock.
   * ctx.records:     { [periodNumber]: 'P' | 'AB' }  the student's attendance for today
   * ctx.selfAbsent:  array / Set of period numbers the student marked themselves absent for
   * Returns new objects (blocks are not mutated):
   *   status: present | absent | absent_self | partial | unmarked | live | next | upcoming | self_absent | cancelled
   *   canUndo (self_absent only), progress (live only), inMin (next only)
   */
  function withStatus(blocks, nowMin, ctx) {
    ctx = ctx || {};
    var records = ctx.records || {};
    var self = ctx.selfAbsent instanceof Set ? ctx.selfAbsent : new Set(ctx.selfAbsent || []);
    var nextTaken = false;
    return blocks.map(function (b) {
      var o = {}; for (var k in b) o[k] = b[k];
      var started = b.startMin <= nowMin, ended = b.endMin <= nowMin;
      var isSelf = b.periods.every(function (p) { return self.has(p); });
      o.selfAbsent = isSelf; o.started = started; o.ended = ended;
      o.canUndo = false; o.progress = 0; o.inMin = 0;
      if (b.cancelled) { o.status = 'cancelled'; return o; }
      if (isSelf) {
        if (!started) { o.status = 'self_absent'; o.canUndo = true; } else { o.status = 'absent_self'; }
        return o;
      }
      if (ended) {
        var marks = b.periods.map(function (p) { return records[p]; });
        var allP = marks.every(function (m) { return m === 'P'; });
        var allAB = marks.every(function (m) { return m === 'AB'; });
        var none = marks.every(function (m) { return !m; });
        o.status = allP ? 'present' : allAB ? 'absent' : none ? 'unmarked' : 'partial';
        return o;
      }
      if (started) {
        o.status = 'live';
        o.progress = Math.max(0, Math.min(100, Math.round((nowMin - b.startMin) / (b.endMin - b.startMin) * 100)));
        return o;
      }
      if (!nextTaken) { nextTaken = true; o.status = 'next'; o.inMin = b.startMin - nowMin; }
      else o.status = 'upcoming';
      return o;
    });
  }

  /**
   * What the "Next class" card and the header need.
   * dayState: 'upcoming' (there is a next class) | 'rest_absent' | 'last_class' | 'day_over' | 'no_classes'
   */
  function summarize(statusBlocks) {
    var live = null, next = null, future = 0, done = 0, markable = 0;
    statusBlocks.forEach(function (b) {
      if (b.cancelled) return;
      if (b.ended) done++;
      if (b.status === 'live') live = live || b;
      if (b.status === 'next') next = next || b;
      if (!b.started) { future++; if (!b.selfAbsent) markable++; }
    });
    var state;
    if (!statusBlocks.length) state = 'no_classes';
    else if (next) state = 'upcoming';
    else if (future > 0) state = 'rest_absent';
    else if (live) state = 'last_class';
    else state = 'day_over';
    return {
      next: next, live: live, dayState: state,
      doneCount: done, slotCount: statusBlocks.filter(function (b) { return !b.cancelled; }).length,
      canMarkSelfAbsent: markable > 0
    };
  }

  return {
    SELF_ABSENT_REASONS: SELF_ABSENT_REASONS,
    toMin: toMin, fmt12: fmt12, dur: dur, greeting: greeting, periodLabel: periodLabel,
    mergeBlocks: mergeBlocks, breaksBetween: breaksBetween, withStatus: withStatus, summarize: summarize
  };
}));
