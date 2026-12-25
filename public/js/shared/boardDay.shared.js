/**
 * public/js/shared/boardDay.shared.js
 * The day of a classroom board: its periods as blocks, and what is on at a given minute.
 * Used by the board page (window.BoardDay) and by the tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./taLogic.shared.js'));
  else root.BoardDay = factory(root.TaLogic);
}(typeof self !== 'undefined' ? self : this, function (TaLogic) {
  'use strict';

  var toMin = TaLogic.toMin;

  function samePlan(a, b) {
    return a.slot && b.slot && String(a.slot.classId || a.slot.className) === String(b.slot.classId || b.slot.className) &&
      a.slot.subjectName === b.slot.subjectName && a.slot.teacherName === b.slot.teacherName;
  }

  /**
   * Periods and breaks of the day in time order. A double or back-to-back periods of one class are one block.
   * block: { first, last, label, start, end (minutes), isBreak, slot (null when the room is free), cancelled (the class that would be there) }
   */
  function blocksOf(ctx) {
    var byNumber = {}, rows = [];
    ((ctx && ctx.schedule) || []).forEach(function (p) { byNumber[p.period] = p; });
    function add(number, label, start, end, isBreak) {
      var entry = isBreak ? null : byNumber[number];
      if (entry) delete byNumber[number];
      var slot = (entry && entry.slot) || null;
      var cancelled = Boolean(slot && slot.status === 'cancelled');
      // The class in the room can follow other timings than the room
      var from = toMin((slot && slot.start) || start), to = toMin((slot && slot.end) || end);
      if (!(to > from)) return;
      rows.push({ first: number, last: number, label: label, start: from, end: to, isBreak: isBreak, slot: cancelled ? null : slot, cancelled: cancelled ? slot : null });
    }
    ((ctx && ctx.timingSet && ctx.timingSet.periods) || []).forEach(function (p) {
      var n = Number(p.periodNumber || p.number) || 0;
      add(n, p.label || (p.isBreak ? 'Break' : 'Period ' + n), p.start, p.end, Boolean(p.isBreak));
    });
    Object.keys(byNumber).forEach(function (n) {
      var p = byNumber[n];
      if (p) add(Number(n), p.periodLabel || 'Period ' + n, p.start, p.end, false);
    });
    rows.sort(function (a, b) { return a.start - b.start || a.end - b.end; });

    return rows.reduce(function (blocks, r) {
      var prev = blocks[blocks.length - 1];
      if (prev && samePlan(prev, r) && r.start <= prev.end) {
        prev.last = Math.max(prev.last, r.last);
        prev.end = Math.max(prev.end, r.end);
        prev.label = prev.last > prev.first ? 'Periods ' + prev.first + '–' + prev.last : prev.label;
      } else {
        blocks.push(r);
      }
      return blocks;
    }, []);
  }

  /**
   * state: class | break | free | pre (before the first period) | ended | holiday
   * next: the next block with a class in this room
   */
  function at(ctx, blocks, min) {
    var block = blocks.find(function (b) { return min >= b.start && min < b.end; }) || null;
    var next = blocks.find(function (b) { return b.slot && b.start > min; }) || null;
    var state;
    if (ctx && ctx.state === 'holiday') state = 'holiday';
    else if (block) state = block.isBreak ? 'break' : (block.slot ? 'class' : 'free');
    else if (!blocks.length) state = 'free';
    else if (min < blocks[0].start) state = 'pre';
    else state = min >= blocks[blocks.length - 1].end ? 'ended' : 'break'; // a gap between two periods
    return { state: state, block: block, next: state === 'holiday' ? null : next };
  }

  /** Where the class in the room goes after this block, or null. */
  function nextOfClass(ctx, block) {
    return ((ctx && ctx.occupantUpcoming) || []).find(function (u) {
      return u.status !== 'cancelled' && toMin(u.start) >= block.end;
    }) || null;
  }

  return { blocksOf: blocksOf, at: at, nextOfClass: nextOfClass };
}));
