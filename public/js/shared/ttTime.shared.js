/**
 * public/js/shared/ttTime.shared.js
 *
 * Universal UMD Clock Time Engine for EAMS Timetable (Rules TIM-2, PER-4, PER-7, STF-14).
 * Runs identically in the browser (window.TTTime) and on the server (require).
 *
 * Invariants:
 * 1. Clashes are judged strictly by clock-time overlap in minutes from midnight, never period numbers.
 * 2. Ranges use half-open intervals [startMin, endMin). Touching intervals [600, 645) and [645, 690) do NOT overlap.
 * 3. Exact 9-period bell schedule across 45-minute blocks from 08:30 to 16:30 for SET_1 and SET_2.
 * 4. Multi-period block validation ensures labs and doubles never intersect lunch.
 * 5. Free lunch window guarantee ensures faculty has at least one lunch window free each day.
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TTTime = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ── Helper: Minutes from Midnight ──

  function toMinutes(timeStr) {
    if (!timeStr || typeof timeStr !== 'string') return 0;
    const parts = timeStr.trim().split(':');
    if (parts.length < 2) return 0;
    const h = parseInt(parts[0], 10) || 0;
    const m = parseInt(parts[1], 10) || 0;
    return h * 60 + m;
  }

  function fromMinutes(mins) {
    const total = Math.max(0, Math.trunc(mins || 0));
    const h = Math.floor(total / 60);
    const m = total % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  // ── Canonical Timing Sets (TIM-1, TIM-2) ──

  const TIMING_SETS = {
    SET_1: {
      code: 'SET_1',
      name: 'Timing Set 1 (Years I & IV)',
      applicableYears: ['1', '4', 'I', 'IV'],
      morningBreakAfter: 2,
      lunchAfter: 5,
      teaBreakAfter: 7,
      periods: [
        { periodNumber: 1, number: 1, start: '08:30', end: '09:15', startMin: 510, endMin: 555, label: 'Period 1', isBreak: false, type: 'period' },
        { periodNumber: 2, number: 2, start: '09:15', end: '10:00', startMin: 555, endMin: 600, label: 'Period 2', isBreak: false, type: 'period' },
        { periodNumber: 0, number: 0, start: '10:00', end: '10:15', startMin: 600, endMin: 615, label: 'Morning Break', isBreak: true, type: 'break' },
        { periodNumber: 3, number: 3, start: '10:15', end: '11:00', startMin: 615, endMin: 660, label: 'Period 3', isBreak: false, type: 'period' },
        { periodNumber: 4, number: 4, start: '11:00', end: '11:45', startMin: 660, endMin: 705, label: 'Period 4', isBreak: false, type: 'period' },
        { periodNumber: 5, number: 5, start: '11:45', end: '12:30', startMin: 705, endMin: 750, label: 'Period 5', isBreak: false, type: 'period' },
        { periodNumber: 0, number: 0, start: '12:30', end: '13:15', startMin: 750, endMin: 795, label: 'Lunch Break', isBreak: true, type: 'lunch' },
        { periodNumber: 6, number: 6, start: '13:15', end: '14:00', startMin: 795, endMin: 840, label: 'Period 6', isBreak: false, type: 'period' },
        { periodNumber: 7, number: 7, start: '14:00', end: '14:45', startMin: 840, endMin: 885, label: 'Period 7', isBreak: false, type: 'period' },
        { periodNumber: 0, number: 0, start: '14:45', end: '15:00', startMin: 885, endMin: 900, label: 'Tea Break', isBreak: true, type: 'tea' },
        { periodNumber: 8, number: 8, start: '15:00', end: '15:45', startMin: 900, endMin: 945, label: 'Period 8', isBreak: false, type: 'period' },
        { periodNumber: 9, number: 9, start: '15:45', end: '16:30', startMin: 945, endMin: 990, label: 'Period 9', isBreak: false, type: 'period' }
      ],
      breaks: {
        morning: [600, 615],
        lunch: [750, 795],
        tea: [885, 900]
      }
    },
    SET_2: {
      code: 'SET_2',
      name: 'Timing Set 2 (Years II & III)',
      applicableYears: ['2', '3', 'II', 'III'],
      morningBreakAfter: 3,
      lunchAfter: 6,
      teaBreakAfter: 8,
      periods: [
        { periodNumber: 1, number: 1, start: '08:30', end: '09:15', startMin: 510, endMin: 555, label: 'Period 1', isBreak: false, type: 'period' },
        { periodNumber: 2, number: 2, start: '09:15', end: '10:00', startMin: 555, endMin: 600, label: 'Period 2', isBreak: false, type: 'period' },
        { periodNumber: 3, number: 3, start: '10:00', end: '10:45', startMin: 600, endMin: 645, label: 'Period 3', isBreak: false, type: 'period' },
        { periodNumber: 0, number: 0, start: '10:45', end: '11:00', startMin: 645, endMin: 660, label: 'Morning Break', isBreak: true, type: 'break' },
        { periodNumber: 4, number: 4, start: '11:00', end: '11:45', startMin: 660, endMin: 705, label: 'Period 4', isBreak: false, type: 'period' },
        { periodNumber: 5, number: 5, start: '11:45', end: '12:30', startMin: 705, endMin: 750, label: 'Period 5', isBreak: false, type: 'period' },
        { periodNumber: 6, number: 6, start: '12:30', end: '13:15', startMin: 750, endMin: 795, label: 'Period 6', isBreak: false, type: 'period' },
        { periodNumber: 0, number: 0, start: '13:15', end: '14:00', startMin: 795, endMin: 840, label: 'Lunch Break', isBreak: true, type: 'lunch' },
        { periodNumber: 7, number: 7, start: '14:00', end: '14:45', startMin: 840, endMin: 885, label: 'Period 7', isBreak: false, type: 'period' },
        { periodNumber: 8, number: 8, start: '14:45', end: '15:30', startMin: 885, endMin: 930, label: 'Period 8', isBreak: false, type: 'period' },
        { periodNumber: 0, number: 0, start: '15:30', end: '15:45', startMin: 930, endMin: 945, label: 'Tea Break', isBreak: true, type: 'tea' },
        { periodNumber: 9, number: 9, start: '15:45', end: '16:30', startMin: 945, endMin: 990, label: 'Period 9', isBreak: false, type: 'period' }
      ],
      breaks: {
        morning: [645, 660],
        lunch: [795, 840],
        tea: [930, 945]
      }
    }
  };

  // ── Multi-Period Allowed Windows (PER-4, PER-7) ──

  const ALLOWED_LABS = {
    SET_1: [1, 2, 3, 6, 7], // P1-3, P2-4, P3-5, P6-8, P7-9. (P4-6, P5-7 barred: lunch inside)
    SET_2: [1, 2, 3, 4, 7]  // P1-3, P2-4, P3-5, P4-6, P7-9. (P5-7, P6-8 barred: lunch inside)
  };

  const ALLOWED_DOUBLES = {
    SET_1: [1, 2, 3, 4, 6, 7, 8], // Adjacent pairs except P5-6 (lunch between 5 and 6)
    SET_2: [1, 2, 3, 4, 5, 7, 8]  // Adjacent pairs except P6-7 (lunch between 6 and 7)
  };

  // TIM-1: Years I and IV follow Set 1, Years II and III follow Set 2 (same mapping as utils/timingSet.js)
  const SET_1_YEARS = ['1', '1ST', 'I', 'FIRST', '4', '4TH', 'IV', 'FOURTH'];
  const SET_2_YEARS = ['2', '2ND', 'II', 'SECOND', '3', '3RD', 'III', 'THIRD'];
  function timingSetForYear(year) {
    if (year === null || year === undefined) return null;
    const tokens = String(year).trim().toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
    for (const tok of tokens) {
      if (SET_1_YEARS.includes(tok)) return 'SET_1';
      if (SET_2_YEARS.includes(tok)) return 'SET_2';
    }
    return null;
  }

  /**
   * TIM-1: which of the given timing sets a class follows. Its own explicit code wins, otherwise the set for its
   * year (timingSetForYear understands "II Year", "2nd", "second", "2", ...). Returns the matching entry of `sets`
   * (objects with a `code`), or null when neither is known. The page and the rule engine both use this, so the
   * column headers a coordinator sees are the same clock times the rules judge.
   */
  function selectTimingSet(classDoc, sets) {
    if (!classDoc || !Array.isArray(sets)) return null;
    const explicit = classDoc.timingSetCode || classDoc.timingSet;
    if (explicit) {
      const direct = sets.find(s => s && (s.code === explicit || s.name === explicit));
      if (direct) return direct;
    }
    const code = timingSetForYear(classDoc.year);
    return code ? (sets.find(s => s && s.code === code) || null) : null;
  }

  // Lunch Windows (STF-14)
  const LUNCH_WINDOWS = {
    SET_1: { startMin: 750, endMin: 795, label: '12:30–13:15' },
    SET_2: { startMin: 795, endMin: 840, label: '13:15–14:00' }
  };

  // ── Timing Set Resolver ──

  function normalizeSetCode(raw) {
    if (!raw) return 'SET_1';
    if (typeof raw === 'object' && raw.code) return normalizeSetCode(raw.code);
    const s = String(raw).trim().toUpperCase();
    if (s === '2' || s === 'SET_2' || s === 'SET2') return 'SET_2';
    return 'SET_1';
  }

  function getTimingSet(codeOrDoc) {
    const code = normalizeSetCode(codeOrDoc);
    return TIMING_SETS[code] || TIMING_SETS.SET_1;
  }

  // ── Clock Interval & Overlap Logic ──

  /**
   * Half-open range overlap check: [aStart, aEnd) and [bStart, bEnd).
   * Touching boundaries do not overlap: [600, 645) and [645, 690) -> false.
   */
  function overlaps(a, b) {
    if (!a || !b) return false;
    const aStart = a.startMin !== undefined ? a.startMin : a[0];
    const aEnd = a.endMin !== undefined ? a.endMin : a[1];
    const bStart = b.startMin !== undefined ? b.startMin : b[0];
    const bEnd = b.endMin !== undefined ? b.endMin : b[1];
    return aStart < bEnd && bStart < aEnd;
  }

  /**
   * Converts slot or period range into half-open interval in minutes from midnight.
   */
  function getSlotInterval(slot, timingSetRef) {
    const setCode = normalizeSetCode(slot?.timingSetCode || timingSetRef);
    const set = TIMING_SETS[setCode] || TIMING_SETS.SET_1;
    const periodNum = parseInt(String(slot?.period || 1).replace(/\D/g, ''), 10) || 1;
    const span = Math.max(1, parseInt(String(slot?.span || slot?.duration || 1), 10) || 1);
    const day = String(slot?.day || 'Monday').trim();

    const periods = set.periods.filter(p => !p.isBreak);
    const startP = periods.find(p => p.periodNumber === periodNum);
    const endPeriodNum = periodNum + span - 1;
    const endP = periods.find(p => p.periodNumber === endPeriodNum);

    let startMin = 510;
    let endMin = 555;

    if (startP) {
      startMin = startP.startMin;
    } else {
      startMin = 510 + (periodNum - 1) * 50;
    }

    if (endP) {
      endMin = endP.endMin;
    } else {
      endMin = startMin + span * 45;
    }

    return {
      day,
      period: periodNum,
      span,
      startMin,
      endMin,
      startTime: fromMinutes(startMin),
      endTime: fromMinutes(endMin),
      timingSetCode: setCode
    };
  }

  /**
   * Validates if a multi-period block is permissible under the class's timing set.
   * Supports both signatures: (timingSetRef, kind, startPeriod, span) and (kind, startPeriod, timingSetRef, span).
   */
  function isAllowedBlock(arg1, arg2, arg3, arg4) {
    let timingSetRef = arg1;
    let kind = arg2;
    let startPeriod = arg3;
    let span = arg4;

    if (typeof arg1 === 'string' && ['lab', 'double', 'single'].includes(arg1.toLowerCase())) {
      kind = arg1;
      startPeriod = arg2;
      timingSetRef = arg3;
      span = arg4;
    }

    const code = normalizeSetCode(timingSetRef);
    const p = parseInt(String(startPeriod).replace(/\D/g, ''), 10) || 1;
    const len = span || (kind === 'lab' ? 3 : (kind === 'double' ? 2 : 1));

    if (len === 1 || kind === 'single') return true;

    if (kind === 'lab' || len === 3) {
      const allowedStarts = ALLOWED_LABS[code] || [];
      return allowedStarts.includes(p);
    }

    if (kind === 'double' || len === 2) {
      const allowedStarts = ALLOWED_DOUBLES[code] || [];
      return allowedStarts.includes(p);
    }

    return true;
  }

  // Lunch falls between this period and the next (rulebook "Timings and periods": Set 1 after P5, Set 2 after P6)
  const LUNCH_AFTER_PERIOD = { SET_1: 5, SET_2: 6 };

  /**
   * Does a block of `span` continuous periods starting at `startPeriod` have lunch inside it?
   * Judged from the block's real length, not a nominal one: a one-period block at P9 never crosses lunch.
   */
  function blockCrossesLunch(timingSetRef, startPeriod, span) {
    const code = normalizeSetCode(timingSetRef);
    const first = parseInt(String(startPeriod).replace(/\D/g, ''), 10) || 1;
    const len = Math.max(1, Number(span) || 1);
    const lunchAfter = LUNCH_AFTER_PERIOD[code];
    return first <= lunchAfter && first + len - 1 > lunchAfter;
  }

  function isAllowedLab(timingSetRef, startPeriod) {
    return isAllowedBlock(timingSetRef, 'lab', startPeriod, 3);
  }

  function isAllowedDouble(timingSetRef, startPeriod) {
    return isAllowedBlock(timingSetRef, 'double', startPeriod, 2);
  }

  /**
   * Verifies that faculty keeps at least one lunch window free each day (STF-14).
   * @param {Array<Object|Array>} intervalsOnDay - List of occupied intervals [startMin, endMin)
   * @returns {boolean} True if at least one institutional lunch window is completely free
   */
  function hasFreeLunchWindow(intervalsOnDay = []) {
    if (!Array.isArray(intervalsOnDay) || intervalsOnDay.length === 0) return true;

    // Window 1: Set 1 Lunch (12:30–13:15, [750, 795])
    const w1 = [750, 795];
    // Window 2: Set 2 Lunch (13:15–14:00, [795, 840])
    const w2 = [795, 840];

    let w1Occupied = false;
    let w2Occupied = false;

    for (const int of intervalsOnDay) {
      if (overlaps(int, w1)) w1Occupied = true;
      if (overlaps(int, w2)) w2Occupied = true;
      if (w1Occupied && w2Occupied) return false;
    }

    return !w1Occupied || !w2Occupied;
  }

  /**
   * Checks whether two slots conflict in time and resource (teacher, room, or section).
   */
  function detectSlotClash(slotA, timingSetA, slotB, timingSetB) {
    if (!slotA || !slotB) return { clash: false };

    // Same day check
    const dayA = String(slotA.day || '').trim().toLowerCase();
    const dayB = String(slotB.day || '').trim().toLowerCase();
    if (dayA !== dayB) return { clash: false };

    // Combined sessions sharing combinedGroupId or combinedSessionId are exempt
    if (slotA.combinedGroupId && slotB.combinedGroupId && String(slotA.combinedGroupId) === String(slotB.combinedGroupId)) {
      return { clash: false };
    }
    if (slotA.combinedSessionId && slotB.combinedSessionId && String(slotA.combinedSessionId) === String(slotB.combinedSessionId)) {
      return { clash: false };
    }

    const intA = getSlotInterval(slotA, timingSetA);
    const intB = getSlotInterval(slotB, timingSetB);

    if (!overlaps(intA, intB)) {
      return { clash: false };
    }

    // Teacher clash
    const teacherA = String(slotA.teacherId || slotA.teacherTrackId || slotA.teacher || '').trim();
    const teacherB = String(slotB.teacherId || slotB.teacherTrackId || slotB.teacher || '').trim();
    if (teacherA && teacherB && (teacherA === teacherB || (slotA.teacher && slotB.teacher && slotA.teacher.toLowerCase() === slotB.teacher.toLowerCase()))) {
      return {
        clash: true,
        kind: 'faculty',
        resource: 'teacher',
        resourceId: slotA.teacherId || slotB.teacherId,
        resourceName: slotA.teacher || slotB.teacher,
        message: `Faculty clash: ${slotA.teacher || 'Faculty'} is double-booked between ${intA.startTime}–${intA.endTime} and ${intB.startTime}–${intB.endTime}`,
        intervalA: intA,
        intervalB: intB
      };
    }

    // Room clash
    const roomA = String(slotA.roomId || slotA.hallId || slotA.room || slotA.hallNo || '').trim();
    const roomB = String(slotB.roomId || slotB.hallId || slotB.room || slotB.hallNo || '').trim();
    if (roomA && roomB && (roomA === roomB || (slotA.room && slotB.room && slotA.room.toLowerCase() === slotB.room.toLowerCase()))) {
      return {
        clash: true,
        kind: 'room',
        resource: 'room',
        resourceId: slotA.roomId || slotB.roomId,
        resourceName: slotA.room || slotB.room,
        message: `Room clash: ${slotA.room || 'Room'} is double-booked between ${intA.startTime}–${intA.endTime} and ${intB.startTime}–${intB.endTime}`,
        intervalA: intA,
        intervalB: intB
      };
    }

    // Section clash
    const secA = String(slotA.classId || slotA.section || slotA.className || '').trim();
    const secB = String(slotB.classId || slotB.section || slotB.className || '').trim();
    if (secA && secB && secA === secB) {
      return {
        clash: true,
        kind: 'section',
        resource: 'class',
        resourceId: slotA.classId || slotB.classId,
        resourceName: slotA.section || slotA.className,
        message: `Section clash: Class ${slotA.section || slotA.className || ''} already has session between ${intA.startTime}–${intA.endTime}`,
        intervalA: intA,
        intervalB: intB
      };
    }

    return { clash: false };
  }

  return {
    toMinutes,
    fromMinutes,
    overlaps,
    TIMING_SETS,
    ALLOWED_LABS,
    ALLOWED_DOUBLES,
    LUNCH_WINDOWS,
    normalizeSetCode,
    timingSetForYear,
    selectTimingSet,
    getTimingSet,
    getSlotInterval,
    isAllowedBlock,
    blockCrossesLunch,
    isAllowedLab,
    isAllowedDouble,
    hasFreeLunchWindow,
    detectSlotClash
  };
}));
