/**
 * public/js/shared/ttRules.shared.js
 *
 * Universal UMD Rule Engine for EAMS Timetable (Phase 3 of Modernization).
 * Single authoritative source of truth for Timetable validation across browser and server.
 * Implements Rulebook sections: Time & Periods (TIM, PER), Staffing & Load (STF), Halls (HALL),
 * Saturday (SAT), and Multi-draft coordination (ENV-10).
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    let TTTime = null;
    let RulebookShared = null;
    try {
      TTTime = require('./ttTime.shared.js');
    } catch (_) {
      try {
        TTTime = require('../public/js/shared/ttTime.shared.js');
      } catch (__) {
        TTTime = null;
      }
    }
    try {
      RulebookShared = require('./timetableRulebook.shared.js');
    } catch (_) {
      try {
        RulebookShared = require('../public/js/shared/timetableRulebook.shared.js');
      } catch (__) {
        RulebookShared = null;
      }
    }
    module.exports = factory(TTTime, RulebookShared);
  } else {
    root.TTRules = factory(root.TTTime, root.MusterTimetableRulebook || null);
  }
}(typeof self !== 'undefined' ? self : this, function (TTTime, RulebookShared) {
  'use strict';

  const LOCKED_RULE_SET = new Set(
    (RulebookShared && Array.isArray(RulebookShared.LOCKED_RULE_IDS))
      ? RulebookShared.LOCKED_RULE_IDS
      : [
          'ROLE-1', 'ROLE-2', 'ROLE-3', 'ROLE-5',
          'VIEW-1', 'VIEW-2', 'VIEW-3', 'VIEW-4', 'VIEW-5',
          'ENV-1', 'ENV-2', 'ENV-11', 'SCR-8', 'HIS-3',
          'STF-4', 'HALL-2', 'ROLE-4', 'HALL-1', 'PER-6', 'PUB-9', 'PUB-2', 'PUB-8', 'PUB-3', 'PUB-10',
          'ENV-7', 'ENV-8', 'ENV-9', 'SHR-1', 'SHR-3', 'SHR-5', 'SHR-6', 'SHR-10', 'VIEW-6',
          'TIM-1', 'TIM-6', 'GEN-1', 'GEN-3', 'GEN-7', 'GEN-8', 'TCH-1', 'TCH-2', 'TCH-3',
          'PUB-5', 'PUB-6', 'PUB-11', 'PUB-12', 'PUB-14', 'PUB-16', 'PUB-21', 'PUB-24', 'PUB-25',
          'ATT-1', 'ATT-3', 'ATT-4', 'HIS-4', 'HIS-5', 'HIS-6', 'HIS-7',
          'SAT-2', 'SAT-3', 'SAT-7', 'SCR-1', 'SCR-5', 'SCR-7'
        ]
  );
  const DEFAULT_RULE_FLAGS = (RulebookShared && RulebookShared.DEFAULT_RULES_MAP) || { 'TIM-9': false };

  function isRuleActive(ruleId, enabledRules = null, extraOpts = null) {
    const id = String(ruleId || '').trim().toUpperCase();
    if (!id) return true;
    if (LOCKED_RULE_SET.has(id)) return true;
    if (id === 'TIM-9' && extraOpts && extraOpts.enforceNoEmptyWeekdaySlots !== undefined) {
      return Boolean(extraOpts.enforceNoEmptyWeekdaySlots);
    }
    if (enabledRules && typeof enabledRules === 'object' && Object.prototype.hasOwnProperty.call(enabledRules, id)) {
      return Boolean(enabledRules[id]);
    }
    if (Object.prototype.hasOwnProperty.call(DEFAULT_RULE_FLAGS, id)) {
      return Boolean(DEFAULT_RULE_FLAGS[id]);
    }
    return true;
  }

  // Fallback overlap check if TTTime not yet loaded
  const overlapsHalfOpen = (a, b) => {
    if (!a || !b) return false;
    const a0 = a.startMin !== undefined ? a.startMin : (a.start !== undefined ? a.start : (a[0] !== undefined ? a[0] : 0));
    const a1 = a.endMin !== undefined ? a.endMin : (a.end !== undefined ? a.end : (a[1] !== undefined ? a[1] : 0));
    const b0 = b.startMin !== undefined ? b.startMin : (b.start !== undefined ? b.start : (b[0] !== undefined ? b[0] : 0));
    const b1 = b.endMin !== undefined ? b.endMin : (b.end !== undefined ? b.end : (b[1] !== undefined ? b[1] : 0));
    return a0 < b1 && b0 < a1;
  };

  // ── Rule Catalog Definitions ──

  const RULE_DEFS = {
    // Timing & Periods
    'TIM-3': { id: 'TIM-3', level: 'Hard', when: 'both', section: 'periods', name: 'Subject Weekly Quota Bounds' },
    'TIM-4': { id: 'TIM-4', level: 'Hard', when: 'edit', section: 'periods', name: 'No Filler Sessions' },
    'TIM-5': { id: 'TIM-5', level: 'Warning', when: 'submit', section: 'periods', name: 'Subject Below Target Warning' },
    'TIM-7': { id: 'TIM-7', level: 'Hard', when: 'edit', section: 'periods', name: 'Fixed Activities Count in Class Total' },
    'TIM-9': { id: 'TIM-9', level: 'Hard', when: 'both', section: 'periods', name: 'No Empty Weekday Slots (AutoGen)' },
    'PER-1': { id: 'PER-1', level: 'Hard', when: 'edit', section: 'periods', name: 'Double Is Two Back-to-Back Periods' },
    'PER-2': { id: 'PER-2', level: 'Hard', when: 'both', section: 'periods', name: 'Theory Exactly One Double a Week' },
    'PER-3': { id: 'PER-3', level: 'Hard', when: 'edit', section: 'periods', name: 'Lab Block Is Continuous 3 Periods' },
    'PER-4': { id: 'PER-4', level: 'Hard', when: 'edit', section: 'periods', name: 'Lab Block Never Crosses Lunch' },
    'PER-5': { id: 'PER-5', level: 'Hard', when: 'edit', section: 'periods', name: 'Class At Most One Lab Per Day' },
    'PER-6': { id: 'PER-6', level: 'Hard', when: 'edit', section: 'periods', name: 'Combined Class Uniformity' },
    'PER-7': { id: 'PER-7', level: 'Hard', when: 'edit', section: 'periods', name: 'Double Never Crosses Lunch' },
    'PER-8': { id: 'PER-8', level: 'Hard', when: 'edit', section: 'periods', name: 'Combined Sections Share Timing Set' },
    'PER-9': { id: 'PER-9', level: 'Hard', when: 'edit', section: 'periods', name: 'Theory At Most Once a Day Apart from Double' },
    'PER-10': { id: 'PER-10', level: 'Hard', when: 'edit', section: 'periods', name: 'Class Never Split' },
    'PER-11': { id: 'PER-11', level: 'Hard', when: 'both', section: 'periods', name: 'Blend Subject Structure and Staffing' },
    'PER-12': { id: 'PER-12', level: 'Hard', when: 'edit', section: 'periods', name: 'Fixed Activities Pinned by Coordinator' },
    'PER-13': { id: 'PER-13', level: 'Warning', when: 'both', section: 'periods', name: 'Double Fallback to Singles Warning' },
    'PER-14': { id: 'PER-14', level: 'Hard', when: 'edit', section: 'periods', name: 'Combined Sessions Owned by Subject Dept' },
    'PER-15': { id: 'PER-15', level: 'Hard', when: 'edit', section: 'periods', name: 'Combined Session Duration Cap' },
    'PER-16': { id: 'PER-16', level: 'Hard', when: 'edit', section: 'periods', name: 'At Most Two Doubles a Day' },
    'PER-17': { id: 'PER-17', level: 'Preference', when: 'both', section: 'periods', name: 'Balanced Morning & Afternoon Lab Placement' },
    'SAT-4': { id: 'SAT-4', level: 'Hard', when: 'edit', section: 'periods', name: 'Mode 2 Saturday Does Not Count to Weekday Quota' },

    // Staffing & Workload
    'STF-1': { id: 'STF-1', level: 'Hard', when: 'edit', section: 'staffing', name: 'One Teacher Per Subject Part' },
    'STF-2': { id: 'STF-2', level: 'Hard', when: 'edit', section: 'staffing', name: 'Max 2 Subjects Per Teacher in Class' },
    'STF-3': { id: 'STF-3', level: 'Hard', when: 'submit', section: 'staffing', name: 'Class Advisor Teaches 1 or 2 Subjects' },
    'STF-4': { id: 'STF-4', level: 'Hard', when: 'edit', section: 'staffing', name: 'Zero Teacher Clock Overlap' },
    'STF-5': { id: 'STF-5', level: 'Hard', when: 'edit', section: 'staffing', name: 'Teacher Weekly Workload Limits' },
    'STF-6': { id: 'STF-6', level: 'Preference', when: 'both', section: 'staffing', name: 'Same-Subject Teaching Preference' },
    'STF-7': { id: 'STF-7', level: 'Hard', when: 'edit', section: 'staffing', name: 'Combined Class Counts Once in Workload' },
    'STF-8': { id: 'STF-8', level: 'Hard', when: 'edit', section: 'staffing', name: 'Teacher Daily and In-a-Row Caps' },
    'STF-9': { id: 'STF-9', level: 'Hard', when: 'edit', section: 'staffing', name: 'Responsibilities Cut Max Load Above Floor' },
    'STF-10': { id: 'STF-10', level: 'Warning', when: 'submit', section: 'staffing', name: 'Teacher Below Weekly Minimum Load' },
    'STF-11': { id: 'STF-11', level: 'Preference', when: 'both', section: 'staffing', name: 'Senior Staff Given Priority' },
    'STF-12': { id: 'STF-12', level: 'Warning', when: 'both', section: 'staffing', name: 'Teacher Unavailability / Preference' },
    'STF-13': { id: 'STF-13', level: 'Hard', when: 'edit', section: 'staffing', name: 'Fixed Activity Workload When Assigned' },
    'STF-14': { id: 'STF-14', level: 'Hard', when: 'edit', section: 'staffing', name: 'Guaranteed Free Lunch Window' },
    'STF-15': { id: 'STF-15', level: 'Preference', when: 'both', section: 'staffing', name: 'P1 and P9 Shared Fairly' },
    'STF-16': { id: 'STF-16', level: 'Hard', when: 'edit', section: 'staffing', name: 'Prep Load Beyond First Subject' },
    'STF-17': { id: 'STF-17', level: 'Preference', when: 'both', section: 'staffing', name: 'Strong Subjects First' },
    'STF-18': { id: 'STF-18', level: 'Hard', when: 'both', section: 'staffing', name: 'Approved Unavailable Slots' },

    // Halls & Physical Space
    'HALL-1': { id: 'HALL-1', level: 'Hard', when: 'submit', section: 'halls', name: 'Every Placed Session Has a Hall' },
    'HALL-2': { id: 'HALL-2', level: 'Hard', when: 'edit', section: 'halls', name: 'Zero Hall Clock Overlap' },
    'HALL-3': { id: 'HALL-3', level: 'Hard', when: 'edit', section: 'halls', name: 'Labs Restricted to Lab Rooms' },
    'HALL-4': { id: 'HALL-4', level: 'Hard', when: 'edit', section: 'halls', name: 'Combined Class Hall Capacity' },
    'HALL-5': { id: 'HALL-5', level: 'Hard', when: 'edit', section: 'halls', name: 'No Use of Unavailable Halls' },
    'HALL-6': { id: 'HALL-6', level: 'Hard', when: 'edit', section: 'halls', name: 'Theory in Home Hall' },
    'HALL-7': { id: 'HALL-7', level: 'Preference', when: 'both', section: 'halls', name: 'Back-to-Back in Same Building' },

    // Completeness (Service Dept / Roles)
    'ROLE-4': { id: 'ROLE-4', level: 'Hard', when: 'submit', section: 'completeness', name: 'Every Session Has Subject and Teacher' },

    // Multi-Draft Coordination
    'ENV-10': { id: 'ENV-10', level: 'Warning', when: 'both', section: 'coordination', name: 'Other Department Draft Clash Warning' }
  };

  // ── Helper Lookup Builders ──

  function toMap(items, idKey = 'id') {
    const map = new Map();
    if (!items) return map;
    if (items instanceof Map) return items;
    if (Array.isArray(items)) {
      for (const item of items) {
        if (!item) continue;
        const id = item[idKey] || item._id || item.code;
        if (id !== undefined && id !== null) map.set(String(id), item);
        if (item.code && !map.has(String(item.code))) map.set(String(item.code), item);
      }
    } else if (typeof items === 'object') {
      for (const [k, v] of Object.entries(items)) {
        map.set(String(k), v);
        if (v && v.id && !map.has(String(v.id))) map.set(String(v.id), v);
        if (v && v.code && !map.has(String(v.code))) map.set(String(v.code), v);
      }
    }
    return map;
  }

  function normalizeDay(day) {
    if (!day) return '';
    const d = String(day).trim().toLowerCase();
    if (d.startsWith('mon')) return 'Monday';
    if (d.startsWith('tue')) return 'Tuesday';
    if (d.startsWith('wed')) return 'Wednesday';
    if (d.startsWith('thu')) return 'Thursday';
    if (d.startsWith('fri')) return 'Friday';
    if (d.startsWith('sat')) return 'Saturday';
    if (d.startsWith('sun')) return 'Sunday';
    return day;
  }

  function isWeekday(day) {
    const d = normalizeDay(day);
    return ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].includes(d);
  }

  function getSlotSpan(slot) {
    if (!slot) return 1;
    if (typeof slot.span === 'number' && slot.span > 0) return slot.span;
    if (typeof slot.duration === 'number' && slot.duration > 0) return slot.duration;
    if (slot.kind === 'lab' || slot.type === 'Lab' || slot.isLab) return 3;
    if (slot.kind === 'double' || slot.type === 'Double') return 2;
    return 1;
  }

  // A session's kind: what the record says; only when it says nothing, a guess from its length. A block the record
  // calls Theory that runs 3 periods is a malformed theory block (see the period types table), not a lab, so it
  // must not count as one for PER-3, PER-4, PER-5 or the quota counts.
  function deriveKind(slot, span) {
    if (slot.kind) return slot.kind;
    if (slot.isLab || slot.type === 'Lab') return 'lab';
    if (slot.type || typeof slot.isLab === 'boolean') return span === 2 ? 'double' : 'single';
    return span === 3 ? 'lab' : (span === 2 ? 'double' : 'single');
  }

  // A slot is part of a combined class only when it names a group or lists member sections. combinedWith: []
  // (what ordinary slots carry) is not a combined class.
  function hasCombinedMembers(slot, kind) {
    if (kind === 'combined' || slot.combinedGroupId) return true;
    return Array.isArray(slot.combinedWith) ? slot.combinedWith.length > 0 : Boolean(slot.combinedWith);
  }

  function isSameCombinedPair(a, b) {
    if (!a || !b) return false;
    if (a.combinedGroupId && b.combinedGroupId && String(a.combinedGroupId) === String(b.combinedGroupId)) {
      return true;
    }
    const aComb = hasCombinedMembers(a, a.kind);
    const bComb = hasCombinedMembers(b, b.kind);
    if (!aComb || !bComb) return false;
    const tA = String(a.teacherId || a.teacher || '').trim().toLowerCase();
    const tB = String(b.teacherId || b.teacher || '').trim().toLowerCase();
    const rA = String(a.roomId || a.hallId || a.room || '').trim().toLowerCase();
    const rB = String(b.roomId || b.hallId || b.room || '').trim().toLowerCase();
    const sA = String(a.subjectId || a.shortName || a.subjectCode || a.subject || '').trim().toLowerCase();
    const sB = String(b.subjectId || b.shortName || b.subjectCode || b.subject || '').trim().toLowerCase();
    return Boolean(tA && tA === tB && rA && rA === rB && sA && sA === sB && Number(a.period) === Number(b.period));
  }

  function getSlotTimingSet(slot, classDoc) {
    if (slot && slot.timingSetCode) return slot.timingSetCode;
    if (classDoc && classDoc.timingSetCode) return classDoc.timingSetCode;
    // TIM-1: a class not yet given a set follows its year (II and III are Set 2)
    const fromYear = classDoc && TTTime && typeof TTTime.timingSetForYear === 'function' ? TTTime.timingSetForYear(classDoc.year) : null;
    return fromYear || 'SET_1';
  }

  function getSlotClockInterval(slot, timingSet) {
    if (TTTime && typeof TTTime.getSlotInterval === 'function') {
      return TTTime.getSlotInterval(slot, timingSet);
    }
    // Fallback if TTTime not present
    const setNum = (String(timingSet).toUpperCase().includes('2') || timingSet === 2) ? 2 : 1;
    const period = Number(slot.period) || 1;
    const span = getSlotSpan(slot);
    // Simple 45-min approximation starting at 8:30 (510 min)
    const startMin = 510 + (period - 1) * 45;
    const endMin = startMin + span * 45;
    return { startMin, endMin, span };
  }

  function checkClockOverlap(slotA, setA, slotB, setB, options = null) {
    const enabledRules = options && (options.enabledRules || options);
    if (!isRuleActive('TIM-2', enabledRules)) {
      const pA = Number(slotA && slotA.period) || 1;
      const pB = Number(slotB && slotB.period) || 1;
      return overlapsHalfOpen(
        { startMin: pA, endMin: pA + getSlotSpan(slotA) },
        { startMin: pB, endMin: pB + getSlotSpan(slotB) }
      );
    }
    const ivA = getSlotClockInterval(slotA, setA);
    const ivB = getSlotClockInterval(slotB, setB);
    return overlapsHalfOpen(ivA, ivB);
  }

  function isAllowedBlock(kind, period, timingSet) {
    if (TTTime && typeof TTTime.isAllowedBlock === 'function') {
      return TTTime.isAllowedBlock(kind, period, timingSet);
    }
    const p = Number(period);
    const setNum = (String(timingSet).toUpperCase().includes('2') || timingSet === 2) ? 2 : 1;
    if (kind === 'lab') {
      return setNum === 1 ? [1, 2, 3, 6, 7].includes(p) : [1, 2, 3, 4, 7].includes(p);
    }
    if (kind === 'double') {
      return setNum === 1 ? [1, 2, 3, 4, 6, 7, 8].includes(p) : [1, 2, 3, 4, 5, 7, 8].includes(p);
    }
    return true;
  }

  // Lunch inside the block's real periods (not a nominal 3 or 2)
  function blockCrossesLunch(period, span, timingSet) {
    if (TTTime && typeof TTTime.blockCrossesLunch === 'function') {
      return TTTime.blockCrossesLunch(timingSet, period, span);
    }
    const lunchAfter = (String(timingSet).toUpperCase().includes('2') || timingSet === 2) ? 6 : 5;
    const first = Number(period) || 1;
    return first <= lunchAfter && first + Math.max(1, Number(span) || 1) - 1 > lunchAfter;
  }

  // ── Unified Internal Workload Engine ──

  function computeWorkloadForTeacher(teacherId, allSlots, classMap, policies, options = {}) {
    const tId = String(teacherId);
    const saturdayMode = options.saturdayMode || 'Mode 1';
    const enabledRules = (options && options.enabledRules) || null;
    const useStf7 = isRuleActive('STF-7', enabledRules);
    const useStf13 = isRuleActive('STF-13', enabledRules);
    const useStf16 = isRuleActive('STF-16', enabledRules);
    const useSat1 = isRuleActive('SAT-1', enabledRules);
    const useSat8 = isRuleActive('SAT-8', enabledRules);

    // Unique sessions deduplicating combined classes (when STF-7 enabled)
    const uniqueSessions = new Map();
    const distinctSubjects = new Set();
    const perDayCounts = { Monday: 0, Tuesday: 0, Wednesday: 0, Thursday: 0, Friday: 0, Saturday: 0 };
    const dayIntervals = { Monday: [], Tuesday: [], Wednesday: [], Thursday: [], Friday: [], Saturday: [] };

    for (const slot of allSlots) {
      if (!slot) continue;
      const slotTeacherId = String(slot.teacherId || slot.teacherTrackId || slot.teacher || '');
      if (slotTeacherId !== tId) continue;

      // STF-13: Fixed activity counts in workload ONLY when enabled & assigned to a teacher
      const isActivity = Boolean(slot.activityId || slot.activityLabel || slot.type === 'activity' || slot.kind === 'activity');
      if (isActivity && (!slotTeacherId || !useStf13)) continue;

      // Skip continuation cells
      if (slot.isSpanContinuation === true || (typeof slot.spanIndex === 'number' && slot.spanIndex > 0)) continue;

      const day = normalizeDay(slot.day);
      const period = Number(slot.period);
      if (!day || isNaN(period)) continue;

      const span = getSlotSpan(slot);
      const classDoc = classMap.get(String(slot.classId));
      const setCode = getSlotTimingSet(slot, classDoc);

      const sessionKey = (useStf7 && slot.combinedGroupId)
        ? `comb_${slot.combinedGroupId}`
        : `${useStf7 ? '' : String(slot.classId || '') + '_'}${day}_${period}_${setCode}`;

      if (!uniqueSessions.has(sessionKey)) {
        const interval = getSlotClockInterval(slot, setCode);
        uniqueSessions.set(sessionKey, {
          day,
          period,
          span,
          kind: deriveKind(slot, span),
          subjectId: slot.subjectId ? String(slot.subjectId) : (slot.subject || ''),
          part: slot.part || (deriveKind(slot, span) === 'lab' ? 'lab' : 'theory'),
          isActivity,
          setCode,
          interval
        });
      }
    }

    let workload = 0;
    let saturdayLoad = 0;

    for (const session of uniqueSessions.values()) {
      const isSat = session.day === 'Saturday';
      if (isSat && ((saturdayMode !== 'Mode 2' && useSat1) || (saturdayMode === 'Mode 2' && !useSat8))) {
        // SAT-1 (Mode 1) or STF/SAT-8 disabled: Saturday does not add to weekly workload
      } else {
        workload += session.span;
        perDayCounts[session.day] = (perDayCounts[session.day] || 0) + session.span;
        if (isSat) saturdayLoad += session.span;
        if (dayIntervals[session.day] && session.interval) {
          dayIntervals[session.day].push({
            startMin: session.interval.startMin,
            endMin: session.interval.endMin,
            start: session.interval.startMin,
            end: session.interval.endMin,
            span: session.span
          });
        }
      }

      // STF-16: Prep load tracking
      if (!session.isActivity && session.subjectId) {
        const subPart = session.part === 'lab' || session.kind === 'lab' ? 'lab' : 'theory';
        distinctSubjects.add(`${session.subjectId}:${subPart}`);
      }
    }

    const prepLoad = (useStf16 && distinctSubjects.size > 1) ? distinctSubjects.size - 1 : 0;
    const totalLoad = workload + prepLoad;

    // STF-8: Consecutive periods in a row
    const maxInRowPerDay = {};
    for (const [day, list] of Object.entries(dayIntervals)) {
      if (list.length === 0) {
        maxInRowPerDay[day] = 0;
        continue;
      }
      const sorted = list.slice().sort((a, b) => a.start - b.start || a.end - b.end);
      let longest = 0;
      let currentRun = 0;
      let runEnd = null;
      let isSingleLabRun = false;

      for (const iv of sorted) {
        if (runEnd !== null && iv.start <= runEnd) {
          currentRun += iv.span;
          runEnd = Math.max(runEnd, iv.end);
          isSingleLabRun = false;
        } else {
          currentRun = iv.span;
          runEnd = iv.end;
          isSingleLabRun = (iv.span === 3);
        }
        if (currentRun > longest && !(isSingleLabRun && currentRun === 3)) {
          longest = currentRun;
        }
      }
      maxInRowPerDay[day] = longest;
    }

    // STF-14: Lunch windows check
    // Set 1 lunch [750, 795), Set 2 lunch [795, 840)
    const lunchWindow1 = { startMin: 750, endMin: 795 };
    const lunchWindow2 = { startMin: 795, endMin: 840 };
    const freeLunchDays = {};
    for (const [day, list] of Object.entries(dayIntervals)) {
      if (day === 'Saturday' && saturdayMode !== 'Mode 2') continue;
      const overlapsW1 = list.some(iv => overlapsHalfOpen(iv, lunchWindow1));
      const overlapsW2 = list.some(iv => overlapsHalfOpen(iv, lunchWindow2));
      // Free lunch exists if at least one window is free
      freeLunchDays[day] = !(overlapsW1 && overlapsW2);
    }

    return {
      workload,
      prepLoad,
      totalLoad,
      saturdayLoad,
      subjectCount: distinctSubjects.size,
      perDayCounts,
      maxInRowPerDay,
      freeLunchDays
    };
  }

  // ── Evaluator Sections ──

  // 1. Periods & Timetable Structure (TIM, PER, SAT)
  function evaluatePeriods(when, ctx, findings) {
    const isEdit = when === 'edit' || when === 'both';
    const isSubmit = when === 'submit' || when === 'both';

    const classes = ctx.classes || [];
    const subjects = ctx.subjects || [];
    const staffLinks = ctx.staffLinks || [];
    const slots = ctx.slots || [];

    const classMap = toMap(classes);
    const subjectMap = toMap(subjects);

    // Group slots by class
    const slotsByClass = new Map();
    for (const s of slots) {
      if (!s) continue;
      const cId = String(s.classId || ctx.classId || '');
      if (!slotsByClass.has(cId)) slotsByClass.set(cId, []);
      slotsByClass.get(cId).push(s);
    }

    // Evaluate each class
    const allowTim9Overflow = Boolean(ctx.options && ctx.options.enforceNoEmptyWeekdaySlots && ctx.options.allowTim9Overflow);
    for (const [classId, classSlots] of slotsByClass.entries()) {
      const classDoc = classMap.get(classId) || { id: classId, name: classId, timingSetCode: 'SET_1' };
      const timingSet = getSlotTimingSet(null, classDoc);

      // Track per-subject placements and per-day slots
      const subjectPlacements = new Map();
      const slotsByDay = new Map();
      const doubleCountBySubject = new Map();

      for (const slot of classSlots) {
        if (!slot) continue;
        if (slot.isSpanContinuation === true || (typeof slot.spanIndex === 'number' && slot.spanIndex > 0)) continue;

        const day = normalizeDay(slot.day);
        const period = Number(slot.period);
        const span = getSlotSpan(slot);
        const kind = deriveKind(slot, span);
        const isLab = kind === 'lab' || slot.isLab || slot.type === 'Lab';
        const isDouble = kind === 'double' || span === 2;
        const isActivity = Boolean(slot.activityId || slot.activityLabel || slot.type === 'activity' || slot.kind === 'activity');
        const subjectId = slot.subjectId ? String(slot.subjectId) : (slot.subject || '');
        const subjectDoc = subjectMap.get(subjectId);
        const isTim9OverflowSlot = Boolean(allowTim9Overflow && slot.tim9Fill === true);

        if (!slotsByDay.has(day)) slotsByDay.set(day, []);
        slotsByDay.get(day).push({ slot, span, kind, isLab, isDouble, isActivity, isTim9OverflowSlot, subjectId, subjectDoc, period });

        // TIM-4: No filler sessions; must be known subject or activity
        if (isEdit && !isActivity && subjectId) {
          if (!subjectDoc && !slot.subject && !slot.subjectCode) {
            findings.push({
              id: 'TIM-4',
              level: 'Hard',
              when: 'edit',
              message: `Unknown subject session on ${day} P${period}`,
              slot
            });
          }
        }

        // Period types (rulebook): a session is a single, a double, a lab, a combined class or a fixed activity.
        // A theory block that runs more than 2 periods is none of them. Combined theory has its own cap (PER-15).
        if (isEdit && !isLab && !isActivity && !isDouble && span > 2
            && !hasCombinedMembers(slot, kind)) {
          findings.push({
            id: 'PER-1',
            level: 'Hard',
            when: 'edit',
            message: `Theory block on ${day} P${period} must be a single or a double (found ${span} periods)`,
            slot
          });
        }

        // PER-1 & PER-7: Double duration and lunch window
        if (isEdit && isDouble) {
          if (span !== 2) {
            findings.push({
              id: 'PER-1',
              level: 'Hard',
              when: 'edit',
              message: `Double must be exactly 2 continuous periods (found ${span})`,
              slot
            });
          }
          // A block of the right length must start where a double may start; any other length is PER-1's finding
          // and is only a lunch problem if lunch really falls inside its periods.
          if (blockCrossesLunch(period, span, timingSet) || (span === 2 && !isAllowedBlock('double', period, timingSet))) {
            findings.push({
              id: 'PER-7',
              level: 'Hard',
              when: 'edit',
              message: `Double session on ${day} P${period} spans lunch break`,
              slot
            });
          }
          if (subjectId) {
            doubleCountBySubject.set(subjectId, (doubleCountBySubject.get(subjectId) || 0) + 1);
          }
        }

        // PER-3 & PER-4: Lab duration and lunch window
        if (isEdit && isLab) {
          if (span !== 3) {
            findings.push({
              id: 'PER-3',
              level: 'Hard',
              when: 'edit',
              message: `Lab block must be exactly 3 continuous periods (found ${span})`,
              slot
            });
          }
          // Same for labs: a lab of any length other than 3 is PER-3's finding; it only breaks PER-4 when lunch
          // really falls inside its periods (a one-period block at P9 does not).
          if (blockCrossesLunch(period, span, timingSet) || (span === 3 && !isAllowedBlock('lab', period, timingSet))) {
            findings.push({
              id: 'PER-4',
              level: 'Hard',
              when: 'edit',
              message: `Lab session on ${day} P${period} spans lunch break`,
              slot
            });
          }
        }

        // PER-15: Combined session duration cap
        if (isEdit && hasCombinedMembers(slot, kind)) {
          if (!isLab && span > 2) {
            findings.push({
              id: 'PER-15',
              level: 'Hard',
              when: 'edit',
              message: `Combined theory class cannot exceed 2 periods (found ${span})`,
              slot
            });
          }
        }

        // Accumulate quota counts (SAT-4: weekdays only unless both disabled in Mode 2)
        const countSatInQuota = (day === 'Saturday') &&
          !isRuleActive('SAT-4', ctx.enabledRules);
        if (!isActivity && subjectId && (isWeekday(day) || countSatInQuota)) {
          if (!subjectPlacements.has(subjectId)) {
            subjectPlacements.set(subjectId, { count: 0, baseCount: 0, doubles: 0, labs: 0, theorySlots: 0 });
          }
          const rec = subjectPlacements.get(subjectId);
          rec.count += span;
          if (!isTim9OverflowSlot) rec.baseCount += span;
          if (isDouble) rec.doubles++;
          if (isLab) rec.labs++;
          if (!isLab) rec.theorySlots += span;
        }
      }

      // PER-2: Double rule for theory subjects (hard/important/combined allow up to 2 doubles/week)
      for (const [sId, dblCount] of doubleCountBySubject.entries()) {
        const sDoc = subjectMap.get(sId);
        const sName = sDoc ? (sDoc.code || sDoc.name) : sId;
        const cat = String((sDoc && sDoc.category) || '').trim().toLowerCase();
        const isCombSubj = slots.some(sl =>
          sl && String(sl.subjectId || '') === sId && hasCombinedMembers(sl, deriveKind(sl, getSlotSpan(sl)))
        );
        const maxDoubles = (isCombSubj || cat === 'hard' || cat === 'important') ? 2 : 1;
        if (isEdit && dblCount > maxDoubles) {
          findings.push({
            id: 'PER-2',
            level: 'Hard',
            when: 'edit',
            message: maxDoubles === 2
              ? `Theory subject ${sName} exceeds 2 doubles this week (found ${dblCount})`
              : `Theory subject ${sName} already has a double this week`,
            details: { subjectId: sId, count: dblCount, maxDoubles }
          });
        }
      }

      // PER-5 & PER-9: Day-level checks
      for (const [day, daySlots] of slotsByDay.entries()) {
        const labSlotsOnDay = daySlots.filter(s => s.isLab);
        if (isEdit && labSlotsOnDay.length > 1) {
          findings.push({
            id: 'PER-5',
            level: 'Hard',
            when: 'edit',
            message: `Class ${classDoc.name || classId} already has a lab on ${day}`,
            details: { classId, day, labCount: labSlotsOnDay.length }
          });
        }

        // PER-9: Theory subject appears at most once a day apart from its double
        // Group theory entries on this day by subject
        const theorySlotsBySubj = new Map();
        for (const item of daySlots) {
          if (!item.isLab && !item.isActivity && !item.isTim9OverflowSlot && item.subjectId) {
            if (!theorySlotsBySubj.has(item.subjectId)) theorySlotsBySubj.set(item.subjectId, []);
            theorySlotsBySubj.get(item.subjectId).push(item);
          }
        }

        if (isEdit) {
          for (const [sId, items] of theorySlotsBySubj.entries()) {
            const sDoc = subjectMap.get(sId);
            const sName = sDoc ? (sDoc.code || sDoc.name) : sId;
            const hasDouble = items.some(i => i.isDouble || i.span === 2);

            if (hasDouble && items.length > 1) {
              findings.push({
                id: 'PER-9',
                level: 'Hard',
                when: 'edit',
                message: `Theory subject ${sName} cannot appear in any other period on the day of its double (${day})`,
                details: { subjectId: sId, day }
              });
            } else if (!hasDouble && items.length > 1) {
              findings.push({
                id: 'PER-9',
                level: 'Hard',
                when: 'edit',
                message: `Theory subject ${sName} can appear at most once per day on ${day}`,
                details: { subjectId: sId, day, count: items.length }
              });
            }
          }
        }
      }

      // Check each subject's quota against subject definition (TIM-3, TIM-5, PER-2 submit)
      for (const sDoc of subjects) {
        if (!sDoc) continue;
        const sId = String(sDoc.id || sDoc._id || sDoc.code);
        const sName = sDoc.code || sDoc.name || sId;
        const stats = subjectPlacements.get(sId) || { count: 0, baseCount: 0, doubles: 0, labs: 0, theorySlots: 0 };
        const maxCheckCount = allowTim9Overflow ? (stats.baseCount ?? stats.count) : stats.count;

        // TIM-3: Edit over maximum
        if (isEdit && typeof sDoc.slotsMax === 'number' && maxCheckCount > sDoc.slotsMax) {
          findings.push({
            id: 'TIM-3',
            level: 'Hard',
            when: 'edit',
            message: `${sName}: ${maxCheckCount} periods exceeds maximum of ${sDoc.slotsMax}`,
            details: { subjectId: sId, count: maxCheckCount, max: sDoc.slotsMax }
          });
        }

        // TIM-3: Submit below minimum (only checked if subject belongs to this class or was placed)
        const isClassSubject = staffLinks.some(l => String(l.classId) === String(classId) && String(l.subjectId) === sId);
        if (isSubmit && isClassSubject && typeof sDoc.slotsMin === 'number' && stats.count < sDoc.slotsMin) {
          findings.push({
            id: 'TIM-3',
            level: 'Hard',
            when: 'submit',
            message: `${sName}: ${stats.count} periods is below minimum of ${sDoc.slotsMin}`,
            details: { subjectId: sId, count: stats.count, min: sDoc.slotsMin }
          });
        }

        // TIM-5: Warning below target
        if (isSubmit && isClassSubject && typeof sDoc.slotsTarget === 'number' && stats.count >= sDoc.slotsMin && stats.count < sDoc.slotsTarget) {
          findings.push({
            id: 'TIM-5',
            level: 'Warning',
            when: 'submit',
            message: `${sName}: placed ${stats.count} of target ${sDoc.slotsTarget}`,
            details: { subjectId: sId, count: stats.count, target: sDoc.slotsTarget }
          });
        }

        // PER-2 Submit: Missing required double for theory subject
        const isTheory = sDoc.type === 'Theory' || !sDoc.type || (sDoc.isBlend && sDoc.blendTheorySlots >= 2);
        const needsDouble = isTheory && (sDoc.slotsTarget >= 2 || sDoc.slotsMin >= 2);
        if (isSubmit && isClassSubject && needsDouble && stats.doubles === 0 && stats.count > 0) {
          findings.push({
            id: 'PER-2',
            level: 'Hard',
            when: 'submit',
            message: `Theory subject ${sName} is missing its required double`,
            details: { subjectId: sId }
          });
        }

        // PER-11 Submit: Blend subject requires both theory and lab teachers
        if (isSubmit && sDoc.isBlend && isClassSubject) {
          const classLinks = staffLinks.filter(l => String(l.classId) === String(classId) && String(l.subjectId) === sId);
          const hasTheoryTeacher = classLinks.some(l => l.part === 'theory' && l.teacherId);
          const hasLabTeacher = classLinks.some(l => l.part === 'lab' && l.teacherId);
          if (!hasTheoryTeacher || !hasLabTeacher) {
            findings.push({
              id: 'PER-11',
              level: 'Hard',
              when: 'submit',
              message: `Blend subject ${sName} requires both a theory teacher and a lab teacher`,
              details: { subjectId: sId, hasTheoryTeacher, hasLabTeacher }
            });
          }
        }
      }

      // PER-8: Combined sections must follow same timing set
      if (isEdit) {
        for (const slot of classSlots) {
          if (slot.combinedWith && Array.isArray(slot.combinedWith)) {
            for (const otherClassId of slot.combinedWith) {
              const otherClass = classMap.get(String(otherClassId));
              if (otherClass && getSlotTimingSet(null, otherClass) !== timingSet) {
                findings.push({
                  id: 'PER-8',
                  level: 'Hard',
                  when: 'edit',
                  message: `Combined sections must follow the same timing set (${classDoc.name || classId} vs ${otherClass.name || otherClassId})`,
                  slot
                });
              }
            }
          }
        }
      }
    }
  }

  // 2. Staffing and Load Rules (STF, ENV-10)
  function evaluateStaffing(when, ctx, findings) {
    const isEdit = when === 'edit' || when === 'both';
    const isSubmit = when === 'submit' || when === 'both';

    const teachers = ctx.teachers || [];
    const classes = ctx.classes || [];
    const subjects = ctx.subjects || [];
    const staffLinks = ctx.staffLinks || [];
    const slots = ctx.slots || [];
    const productionSlots = ctx.productionSlots || [];
    const draftSlots = ctx.draftSlots || [];
    const policyMap = ctx.workloadPolicy || {};

    const teacherMap = toMap(teachers);
    const classMap = toMap(classes);
    const subjectMap = toMap(subjects);

    // STF-1: One teacher per subject part in a class
    if (isEdit && Array.isArray(staffLinks)) {
      const seenLinks = new Set();
      for (const link of staffLinks) {
        if (!link) continue;
        const key = `${link.classId}|${link.subjectId}|${link.part || 'single'}`;
        if (seenLinks.has(key)) {
          findings.push({
            id: 'STF-1',
            level: 'Hard',
            when: 'edit',
            message: `Duplicate teacher assignment for class ${link.classId} subject ${link.subjectId} part ${link.part || 'single'}`,
            details: link
          });
        }
        seenLinks.add(key);
      }
    }

    // STF-2: Max 2 subjects per teacher in same class
    if (isEdit) {
      const teacherClassSubjects = new Map();
      for (const link of staffLinks) {
        if (!link || !link.teacherId) continue;
        const key = `${link.teacherId}|${link.classId}`;
        if (!teacherClassSubjects.has(key)) teacherClassSubjects.set(key, new Set());
        // A theory subject and its lab count as two (STF-2)
        const subKey = `${link.subjectId}:${link.part === 'lab' ? 'lab' : 'theory'}`;
        teacherClassSubjects.get(key).add(subKey);
      }

      for (const [key, subSet] of teacherClassSubjects.entries()) {
        if (subSet.size > 2) {
          const [tId, cId] = key.split('|');
          const tDoc = teacherMap.get(tId);
          const cDoc = classMap.get(cId);
          const tName = tDoc ? tDoc.name : tId;
          const cName = cDoc ? cDoc.name : cId;
          findings.push({
            id: 'STF-2',
            level: 'Hard',
            when: 'edit',
            message: `${tName}: assigned ${subSet.size} subjects in ${cName} (limit 2)`,
            details: { teacherId: tId, classId: cId, count: subSet.size }
          });
        }
      }
    }

    // STF-3 Submit: Class advisor teaches 1 or 2 subjects in advised class
    if (isSubmit) {
      for (const tDoc of teachers) {
        if (!tDoc) continue;
        const advisedClassId = tDoc.isAdvisorOf || tDoc.advisedClassId;
        if (advisedClassId) {
          const cDoc = classMap.get(String(advisedClassId));
          const cName = cDoc ? cDoc.name : advisedClassId;
          const assignedInClass = staffLinks.filter(l => String(l.teacherId) === String(tDoc.id || tDoc._id) && String(l.classId) === String(advisedClassId));
          const distinctParts = new Set(assignedInClass.map(l => `${l.subjectId}:${l.part === 'lab' ? 'lab' : 'theory'}`));
          const count = distinctParts.size;
          if (count < 1 || count > 2) {
            findings.push({
              id: 'STF-3',
              level: 'Hard',
              when: 'submit',
              message: `Advisor ${tDoc.name} teaches ${count} subjects in advised class ${cName} (must be 1 or 2)`,
              details: { teacherId: tDoc.id || tDoc._id, classId: advisedClassId, count }
            });
          }
        }
      }
    }

    // STF-4: Teacher clock clashes (within active slots and against Production)
    if (isEdit) {
      // Group active slots by teacher and day
      const teacherSlotsByDay = new Map();
      for (const s of slots) {
        if (!s) continue;
        const tId = String(s.teacherId || s.teacherTrackId || s.teacher || '');
        if (!tId) continue;
        if (s.isSpanContinuation === true || (typeof s.spanIndex === 'number' && s.spanIndex > 0)) continue;

        const day = normalizeDay(s.day);
        const key = `${tId}|${day}`;
        if (!teacherSlotsByDay.has(key)) teacherSlotsByDay.set(key, []);
        teacherSlotsByDay.get(key).push(s);
      }

      // Check within draft clashes
      for (const [key, tSlots] of teacherSlotsByDay.entries()) {
        const [tId, day] = key.split('|');
        const tDoc = teacherMap.get(tId);
        const tName = tDoc ? tDoc.name : tId;

        for (let i = 0; i < tSlots.length; i++) {
          for (let j = i + 1; j < tSlots.length; j++) {
            const a = tSlots[i];
            const b = tSlots[j];

            // Same combined group is one session (STF-4 / STF-7)
            if (isSameCombinedPair(a, b)) continue;

            const classA = classMap.get(String(a.classId));
            const classB = classMap.get(String(b.classId));
            const setA = getSlotTimingSet(a, classA);
            const setB = getSlotTimingSet(b, classB);

            if (checkClockOverlap(a, setA, b, setB, ctx.enabledRules)) {
              const satBlocked = day === 'Saturday' && !isRuleActive('SAT-5', ctx.enabledRules);
              if (!satBlocked) {
                findings.push({
                  id: 'STF-4',
                  level: 'Hard',
                  when: 'edit',
                  message: `${tName}: clock clash on ${day} between P${a.period} (${classA?.name || a.classId}) and P${b.period} (${classB?.name || b.classId})`,
                  slot: a,
                  details: { teacherId: tId, day, slotA: a, slotB: b }
                });
              }
            }
          }
        }
      }

      // Check against Production slots (Hard block)
      for (const prodSlot of productionSlots) {
        if (!prodSlot) continue;
        const tId = String(prodSlot.teacherId || prodSlot.teacher || '');
        if (!tId) continue;
        const day = normalizeDay(prodSlot.day);
        const key = `${tId}|${day}`;
        const draftMatches = teacherSlotsByDay.get(key) || [];

        for (const draftSlot of draftMatches) {
          if (isSameCombinedPair(prodSlot, draftSlot)) continue;
          const classProd = classMap.get(String(prodSlot.classId));
          const classDraft = classMap.get(String(draftSlot.classId));
          const setProd = getSlotTimingSet(prodSlot, classProd);
          const setDraft = getSlotTimingSet(draftSlot, classDraft);

          if (checkClockOverlap(prodSlot, setProd, draftSlot, setDraft, ctx.enabledRules)) {
            const satBlocked = day === 'Saturday' && !isRuleActive('SAT-5', ctx.enabledRules);
            if (!satBlocked) {
              const tDoc = teacherMap.get(tId);
              const tName = tDoc ? tDoc.name : tId;
              const draftLabel = classDraft?.name || draftSlot.className || 'Draft';
              const prodLabel = classProd?.name || prodSlot.className || 'Production';
              findings.push({
                id: 'STF-4',
                level: 'Hard',
                when: 'edit',
                message: `${tName}: ${draftLabel} (${draftSlot.subject || 'Subject'}) clashes with ${prodLabel} on ${day} P${prodSlot.period}`,
                slot: draftSlot,
                details: { teacherId: tId, day, prodSlot, draftSlot }
              });
            }
          }
        }
      }

      // ENV-10: Check against other departments' open drafts (Warning only)
      for (const otherDraftSlot of draftSlots) {
        if (!otherDraftSlot) continue;
        const tId = String(otherDraftSlot.teacherId || otherDraftSlot.teacher || '');
        if (!tId) continue;
        const day = normalizeDay(otherDraftSlot.day);
        const key = `${tId}|${day}`;
        const draftMatches = teacherSlotsByDay.get(key) || [];

        for (const draftSlot of draftMatches) {
          if (isSameCombinedPair(otherDraftSlot, draftSlot)) continue;
          const classOther = classMap.get(String(otherDraftSlot.classId));
          const classDraft = classMap.get(String(draftSlot.classId));
          const setOther = getSlotTimingSet(otherDraftSlot, classOther);
          const setDraft = getSlotTimingSet(draftSlot, classDraft);

          if (checkClockOverlap(otherDraftSlot, setOther, draftSlot, setDraft, ctx.enabledRules)) {
            const tDoc = teacherMap.get(tId);
            const tName = tDoc ? tDoc.name : tId;
            const otherDept = otherDraftSlot.departmentCode || classOther?.departmentId || 'another department';
            findings.push({
              id: 'ENV-10',
              level: 'Warning',
              when: 'edit',
              message: `${tName} may be taken on ${day} P${draftSlot.period} by ${otherDept}'s draft`,
              slot: draftSlot,
              details: { teacherId: tId, day, otherDraftSlot }
            });
          }
        }
      }
    }

    // Workload & Load Limits (STF-5, STF-8, STF-10, STF-14, STF-16)
    for (const tDoc of teachers) {
      if (!tDoc) continue;
      const tId = String(tDoc.id || tDoc._id);
      const tName = tDoc.name || tId;
      const desig = tDoc.designation || '';
      const policy = policyMap[desig] || policyMap[desig.toLowerCase()] || {};

      // A teacher's load counts every class they teach: callers that hold more than the edited class pass `workloadSlots`
      const load = computeWorkloadForTeacher(tId, ctx.workloadSlots || slots, classMap, policyMap, { ...(ctx.options || {}), enabledRules: ctx.enabledRules });

      const ov = tDoc.workloadOverride && typeof tDoc.workloadOverride === 'object' ? tDoc.workloadOverride : null;
      const hasCustomMax = Boolean(ov && ov.maxPerWeek !== null && ov.maxPerWeek !== undefined && Number(ov.maxPerWeek) > 0);
      const weeklyMax = hasCustomMax ? Number(ov.maxPerWeek) : (policy.weeklyMax || policy.maxPerWeek || 24);
      const weeklyMin = (ov && ov.minPerWeek !== null && ov.minPerWeek !== undefined && Number.isFinite(Number(ov.minPerWeek)))
        ? Number(ov.minPerWeek)
        : (policy.weeklyMin || policy.minPerWeek || 12);
      const maxPerDay = (ov && ov.maxPerDay !== null && ov.maxPerDay !== undefined && Number.isFinite(Number(ov.maxPerDay)))
        ? Number(ov.maxPerDay)
        : (policy.perDay || policy.maxPerDay || 6);
      const maxInRow = (ov && ov.maxInRow !== null && ov.maxInRow !== undefined && Number.isFinite(Number(ov.maxInRow)))
        ? Number(ov.maxInRow)
        : (policy.inARow || policy.maxInRow || 3);
      const floorLoad = (ov && ov.floorLoad !== null && ov.floorLoad !== undefined && Number.isFinite(Number(ov.floorLoad)))
        ? Number(ov.floorLoad)
        : (policy.floor || policy.floorLoad || 8);

      // STF-9: Responsibilities deduction (skipped when explicit staff workload override is set)
      let totalDeduction = 0;
      if (!hasCustomMax && isRuleActive('STF-9', ctx.enabledRules) && Array.isArray(tDoc.responsibilities)) {
        for (const r of tDoc.responsibilities) {
          if (r && typeof r === 'object') totalDeduction += (Number(r.workloadPeriodsPerWeek) || 0);
        }
      }
      const allowedMax = hasCustomMax ? weeklyMax : Math.max(floorLoad, weeklyMax - totalDeduction);

      // STF-5 & STF-16: Total load (workload + prep load) must not exceed weekly limit
      if (isEdit && load.totalLoad > allowedMax) {
        findings.push({
          id: 'STF-5',
          level: 'Hard',
          when: 'edit',
          message: `${tName}: total ${load.totalLoad} of ${allowedMax}`,
          details: { teacherId: tId, totalLoad: load.totalLoad, allowedMax, workload: load.workload, prepLoad: load.prepLoad }
        });
      }

      // STF-10 Warning: Below weekly minimum
      if (isSubmit && load.totalLoad > 0 && load.totalLoad < weeklyMin) {
        findings.push({
          id: 'STF-10',
          level: 'Warning',
          when: 'submit',
          message: `${tName}: total load ${load.totalLoad} below minimum ${weeklyMin}`,
          details: { teacherId: tId, totalLoad: load.totalLoad, weeklyMin }
        });
      }

      // STF-8: Daily cap & in-a-row cap
      if (isEdit) {
        for (const [day, count] of Object.entries(load.perDayCounts)) {
          if (count > maxPerDay) {
            findings.push({
              id: 'STF-8',
              level: 'Hard',
              when: 'edit',
              message: `${tName}: ${count} periods on ${day} (cap ${maxPerDay})`,
              details: { teacherId: tId, day, count, cap: maxPerDay }
            });
          }
        }

        for (const [day, run] of Object.entries(load.maxInRowPerDay)) {
          // A 3-period lab is always allowed and counts as one run
          if (run > maxInRow) {
            findings.push({
              id: 'STF-8',
              level: 'Hard',
              when: 'edit',
              message: `${tName}: ${run} consecutive periods on ${day} (cap ${maxInRow})`,
              details: { teacherId: tId, day, run, cap: maxInRow }
            });
          }
        }
      }

      // STF-14: Guaranteed lunch window
      if (isEdit) {
        for (const [day, hasLunch] of Object.entries(load.freeLunchDays)) {
          if (!hasLunch) {
            findings.push({
              id: 'STF-14',
              level: 'Hard',
              when: 'edit',
              message: `${tName}: no free lunch window on ${day}`,
              details: { teacherId: tId, day }
            });
          }
        }
      }
    }
  }

  // 3. Halls & Rooms (HALL, ENV-10)
  function evaluateHalls(when, ctx, findings) {
    const isEdit = when === 'edit' || when === 'both';
    const isSubmit = when === 'submit' || when === 'both';

    const halls = ctx.halls || [];
    const classes = ctx.classes || [];
    const slots = ctx.slots || [];
    const productionSlots = ctx.productionSlots || [];
    const draftSlots = ctx.draftSlots || [];

    const hallMap = toMap(halls);
    const classMap = toMap(classes);

    // Group active slots by hall and day
    const hallSlotsByDay = new Map();

    for (const slot of slots) {
      if (!slot) continue;
      if (slot.isSpanContinuation === true || (typeof slot.spanIndex === 'number' && slot.spanIndex > 0)) continue;

      const hallId = slot.roomId || slot.hallId || slot.room;
      const day = normalizeDay(slot.day);
      const period = Number(slot.period);
      const span = getSlotSpan(slot);
      const kind = deriveKind(slot, span);
      const isLab = kind === 'lab' || slot.isLab || slot.type === 'Lab';
      const isCombined = hasCombinedMembers(slot, kind);
      const isActivity = Boolean(slot.activityId || slot.activityLabel || slot.type === 'activity' || slot.kind === 'activity');

      const classDoc = classMap.get(String(slot.classId));
      const hallDoc = hallId ? hallMap.get(String(hallId)) : null;
      const hallName = hallDoc ? hallDoc.name : (hallId || 'Unknown');

      // HALL-1 Submit: Every placed session has a hall
      if (isSubmit && !hallId) {
        findings.push({
          id: 'HALL-1',
          level: 'Hard',
          when: 'submit',
          message: `Session on ${day} P${period} has no hall assigned`,
          slot
        });
        continue;
      }

      if (!hallId) continue;

      // Register for clash checks
      const key = `${hallId}|${day}`;
      if (!hallSlotsByDay.has(key)) hallSlotsByDay.set(key, []);
      hallSlotsByDay.get(key).push(slot);

      if (isEdit) {
        // HALL-5: Unavailable hall blocked
        if (hallDoc && hallDoc.status && hallDoc.status !== 'Available') {
          findings.push({
            id: 'HALL-5',
            level: 'Hard',
            when: 'edit',
            message: `Hall ${hallName} is unavailable (${hallDoc.status})`,
            slot,
            details: { hallId, status: hallDoc.status }
          });
        }

        // HALL-3: Labs restricted to Lab rooms
        if (isLab && hallDoc && hallDoc.type !== 'Lab') {
          findings.push({
            id: 'HALL-3',
            level: 'Hard',
            when: 'edit',
            message: `Lab session on ${day} P${period} placed in non-lab room ${hallName}`,
            slot,
            details: { hallId, roomType: hallDoc.type }
          });
        }

        // HALL-4: Combined class hall capacity (uses enrolled strength, fallback 60, +15 margin)
        // Note: rule applies ONLY to combined classes; ordinary classes may exceed capacity
        const COMBINED_ROOM_TOLERANCE = 15;
        if (isCombined && hallDoc && typeof hallDoc.capacity === 'number') {
          let combinedStrength = 0;
          if (Array.isArray(slot.combinedWith) && slot.combinedWith.length > 0) {
            const memberIds = [slot.classId, ...slot.combinedWith];
            for (const mId of memberIds) {
              const mClass = classMap.get(String(mId));
              combinedStrength += (Number(mClass?.strength || mClass?.studentCount || 0) || 60);
            }
          } else if (classDoc) {
            combinedStrength = Number(classDoc.strength || classDoc.studentCount || 0) || 60;
          }

          if (combinedStrength > hallDoc.capacity + COMBINED_ROOM_TOLERANCE) {
            findings.push({
              id: 'HALL-4',
              level: 'Hard',
              when: 'edit',
              message: `Combined class (${combinedStrength} students) exceeds hall ${hallName} capacity (${hallDoc.capacity}, margin +${COMBINED_ROOM_TOLERANCE})`,
              slot,
              details: { hallId, capacity: hallDoc.capacity, tolerance: COMBINED_ROOM_TOLERANCE, combinedStrength }
            });
          }
        }

        // HALL-6: every theory session is in the class's home hall, with no fallback (an unavailable home
        // hall blocks the session; HALL-5 also flags it if the session is placed there). Labs and combined
        // classes are exempt until a later rule says where combined classes are held.
        if (!isLab && !isCombined && !isActivity && classDoc && classDoc.roomId) {
          const homeHallId = String(classDoc.roomId);
          const homeHallDoc = hallMap.get(homeHallId);
          const homeIsAvailable = !homeHallDoc || !homeHallDoc.status || homeHallDoc.status === 'Available';

          if (String(hallId) !== homeHallId) {
            const homeName = homeHallDoc ? homeHallDoc.name : homeHallId;
            findings.push({
              id: 'HALL-6',
              level: 'Hard',
              when: 'edit',
              message: `Theory session on ${day} P${period} must use home hall ${homeName}, not ${hallName}` +
                (homeIsAvailable ? '' : ` (home hall is unavailable: ${homeHallDoc.status})`),
              slot,
              details: { homeHallId, assignedHallId: hallId, homeUnavailable: !homeIsAvailable }
            });
          }
        }
      }
    }

    // HALL-2: Zero hall clock overlap within draft and against Production
    if (isEdit) {
      for (const [key, hSlots] of hallSlotsByDay.entries()) {
        const [hallId, day] = key.split('|');
        const hallDoc = hallMap.get(hallId);
        const hallName = hallDoc ? hallDoc.name : hallId;

        for (let i = 0; i < hSlots.length; i++) {
          for (let j = i + 1; j < hSlots.length; j++) {
            const a = hSlots[i];
            const b = hSlots[j];

            if (isSameCombinedPair(a, b)) continue;

            const classA = classMap.get(String(a.classId));
            const classB = classMap.get(String(b.classId));
            const setA = getSlotTimingSet(a, classA);
            const setB = getSlotTimingSet(b, classB);

            if (checkClockOverlap(a, setA, b, setB, ctx.enabledRules)) {
              const satBlocked = day === 'Saturday' && !isRuleActive('SAT-5', ctx.enabledRules);
              if (!satBlocked) {
                findings.push({
                  id: 'HALL-2',
                  level: 'Hard',
                  when: 'edit',
                  message: `Hall ${hallName}: clock clash on ${day} between P${a.period} (${classA?.name || a.classId}) and P${b.period} (${classB?.name || b.classId})`,
                  slot: a,
                  details: { hallId, day, slotA: a, slotB: b }
                });
              }
            }
          }
        }
      }

      // Check against Production slots (Hard block)
      for (const prodSlot of productionSlots) {
        if (!prodSlot) continue;
        const hallId = prodSlot.roomId || prodSlot.hallId || prodSlot.room;
        if (!hallId) continue;
        const day = normalizeDay(prodSlot.day);
        const key = `${hallId}|${day}`;
        const draftMatches = hallSlotsByDay.get(key) || [];

        for (const draftSlot of draftMatches) {
          if (isSameCombinedPair(prodSlot, draftSlot)) continue;
          const classProd = classMap.get(String(prodSlot.classId));
          const classDraft = classMap.get(String(draftSlot.classId));
          const setProd = getSlotTimingSet(prodSlot, classProd);
          const setDraft = getSlotTimingSet(draftSlot, classDraft);

          if (checkClockOverlap(prodSlot, setProd, draftSlot, setDraft, ctx.enabledRules)) {
            const satBlocked = day === 'Saturday' && !isRuleActive('SAT-5', ctx.enabledRules);
            if (!satBlocked) {
              const hallDoc = hallMap.get(String(hallId));
              const hallName = hallDoc ? hallDoc.name : hallId;
              const draftLabel = classDraft?.name || draftSlot.className || 'Draft';
              const prodLabel = classProd?.name || prodSlot.className || 'Production';
              findings.push({
                id: 'HALL-2',
                level: 'Hard',
                when: 'edit',
                message: `Hall ${hallName}: ${draftLabel} (${draftSlot.subject || 'Subject'}) clashes with ${prodLabel} on ${day} P${prodSlot.period}`,
                slot: draftSlot,
                details: { hallId, day, prodSlot, draftSlot }
              });
            }
          }
        }
      }

      // ENV-10: Check against other drafts (Warning only)
      for (const otherDraftSlot of draftSlots) {
        if (!otherDraftSlot) continue;
        const hallId = otherDraftSlot.roomId || otherDraftSlot.hallId || otherDraftSlot.room;
        if (!hallId) continue;
        const day = normalizeDay(otherDraftSlot.day);
        const key = `${hallId}|${day}`;
        const draftMatches = hallSlotsByDay.get(key) || [];

        for (const draftSlot of draftMatches) {
          if (isSameCombinedPair(otherDraftSlot, draftSlot)) continue;
          const classOther = classMap.get(String(otherDraftSlot.classId));
          const classDraft = classMap.get(String(draftSlot.classId));
          const setOther = getSlotTimingSet(otherDraftSlot, classOther);
          const setDraft = getSlotTimingSet(draftSlot, classDraft);

          if (checkClockOverlap(otherDraftSlot, setOther, draftSlot, setDraft, ctx.enabledRules)) {
            const hallDoc = hallMap.get(String(hallId));
            const hallName = hallDoc ? hallDoc.name : hallId;
            const otherDept = otherDraftSlot.departmentCode || classOther?.departmentId || 'another department';
            findings.push({
              id: 'ENV-10',
              level: 'Warning',
              when: 'edit',
              message: `Hall ${hallName} may be taken on ${day} P${draftSlot.period} by ${otherDept}'s draft`,
              slot: draftSlot,
              details: { hallId, day, otherDraftSlot }
            });
          }
        }
      }
    }
  }

  // ── Master Evaluator ──

  /**
   * Main evaluation entrypoint.
   *
   * @param {'edit'|'submit'|'both'} when
   * @param {Object} context
   * @param {Object} [options]
   * @returns {Object} { ok, hardBlocks, warnings, preferences, all }
   */
  // ── 4. Rules that read across the whole class or across classes (TIM-7, PER-6, PER-10, PER-16,
  //        STF-6, STF-11, STF-12, STF-15, HALL-7) ──
  const WEEK_CAPACITY = 45; // 5 weekdays x 9 periods (TIM-7, SAT-4)

  function isContinuation(s) {
    return s.isSpanContinuation === true || (typeof s.spanIndex === 'number' && s.spanIndex > 0);
  }
  function teacherKey(s) { return String(s.teacherId || s.teacherTrackId || s.teacher || ''); }
  function subjectKey(s) { return String(s.subjectId || s.subject || ''); }
  function slotRoomKey(s) { return String(s.roomId || s.hallId || s.room || ''); }

  function evaluateExtras(when, ctx, findings) {
    const isEdit = when === 'edit' || when === 'both';
    const isSubmit = when === 'submit' || when === 'both';
    const slots = (ctx.slots || []).filter(s => s && !isContinuation(s));
    const classMap = toMap(ctx.classes || []);
    const teacherMap = toMap(ctx.teachers || []);
    const subjectMap = toMap(ctx.subjects || []);
    const className = id => (classMap.get(String(id)) || {}).name || String(id);

    // ROLE-4 Submit: Every placed session has subject and teacher (including service-dept slots)
    // Opted in at submit/readiness gate (enforceCompleteness: true) so GEN-10 Autogen can leave
    // service-dept slots unstaffed during generation before service coordinator staffing.
    if (isSubmit && ctx.options && ctx.options.enforceCompleteness === true) {
      for (const s of slots) {
        const day = normalizeDay(s.day);
        const period = Number(s.period);
        const isActivity = Boolean(s.activityId || s.activityLabel || s.type === 'activity' || s.kind === 'activity');
        const subjText = String(s.subject || '').trim();
        const isReservedText = /^reserved[:\s-]/i.test(subjText);
        const hasSubject = Boolean(s.subjectId || s.subjectCode || (subjText && !isReservedText));
        const teacherText = String(s.teacher || '').trim();
        const hasTeacher = Boolean(
          s.teacherId ||
          s.teacherTrackId ||
          (teacherText && !/^(tba|unassigned|reserved)$/i.test(teacherText))
        );

        if (!isActivity && !hasSubject) {
          findings.push({
            id: 'ROLE-4',
            level: 'Hard',
            when: 'submit',
            message: `Session on ${day} P${period} has no subject assigned${s.reservedForDeptId || isReservedText ? ' (service-dept slot reserved)' : ''}`,
            slot: s,
            details: { day, period, missing: 'subject' }
          });
        } else if (!isActivity && !hasTeacher) {
          findings.push({
            id: 'ROLE-4',
            level: 'Hard',
            when: 'submit',
            message: `Session on ${day} P${period} (${subjText || 'Subject'}) has no teacher assigned`,
            slot: s,
            details: { day, period, missing: 'teacher' }
          });
        }
      }
    }

    const byClass = new Map();
    for (const s of slots) {
      const cId = String(s.classId || ctx.classId || '');
      if (!byClass.has(cId)) byClass.set(cId, []);
      byClass.get(cId).push(s);
    }

    if (isEdit) {
      for (const [cId, list] of byClass.entries()) {
        // TIM-7: fixed activities count toward the class's weekly total when enabled
        const includeFixedInTotal = isRuleActive('TIM-7', ctx.enabledRules);
        const total = list
          .filter(s => isWeekday(normalizeDay(s.day)))
          .filter(s => includeFixedInTotal || !(s.activityId || s.activityLabel || s.type === 'activity' || s.kind === 'activity'))
          .reduce((n, s) => n + getSlotSpan(s), 0);
        if (total > WEEK_CAPACITY) {
          findings.push({
            id: 'TIM-7', level: 'Hard', when: 'edit',
            message: `${className(cId)}: ${total} periods placed, the week has ${WEEK_CAPACITY} (fixed activities count too)`,
            details: { classId: cId, total, capacity: WEEK_CAPACITY }
          });
        }

        // PER-10: a class is never split into batches or elective groups
        for (const s of list) {
          const split = s.batch || s.batchId || s.group || s.electiveGroup || s.splitGroup;
          if (split) {
            findings.push({
              id: 'PER-10', level: 'Hard', when: 'edit',
              message: `${className(cId)}: ${normalizeDay(s.day)} P${s.period} is for a batch or group; every session is for the whole class`,
              slot: s
            });
          }
        }

        // PER-16: at most 2 doubles on one day
        const doublesByDay = new Map();
        for (const s of list) {
          const isDouble = (s.kind === 'double' || getSlotSpan(s) === 2) && !(s.kind === 'lab' || s.isLab);
          if (!isDouble) continue;
          const d = normalizeDay(s.day);
          doublesByDay.set(d, (doublesByDay.get(d) || 0) + 1);
        }
        for (const [d, n] of doublesByDay.entries()) {
          if (n > 2) {
            findings.push({
              id: 'PER-16', level: 'Hard', when: 'edit',
              message: `${className(cId)}: ${n} doubles on ${d} (limit 2)`,
              details: { classId: cId, day: d, count: n }
            });
          }
        }
      }

      // PER-6: a combined session is the same in every member section
      const members = [...slots, ...(ctx.productionSlots || []).filter(s => s && !isContinuation(s))];
      const groups = new Map();
      for (const s of members) {
        if (!s.combinedGroupId) continue;
        const g = String(s.combinedGroupId);
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(s);
      }
      const mineIds = new Set(slots.map(s => String(s.classId || ctx.classId || '')));
      for (const [g, list] of groups.entries()) {
        const mine = list.find(s => mineIds.has(String(s.classId || ctx.classId || '')));
        if (!mine) continue;
        for (const other of list) {
          if (other === mine || String(other.classId) === String(mine.classId)) continue;
          const diffs = [];
          if (normalizeDay(other.day) !== normalizeDay(mine.day)) diffs.push('day');
          if (Number(other.period) !== Number(mine.period)) diffs.push('period');
          if (getSlotSpan(other) !== getSlotSpan(mine)) diffs.push('length');
          if (subjectKey(other) !== subjectKey(mine)) diffs.push('subject');
          if (teacherKey(other) !== teacherKey(mine)) diffs.push('teacher');
          if (slotRoomKey(other) !== slotRoomKey(mine)) diffs.push('hall');
          if (diffs.length) {
            findings.push({
              id: 'PER-6', level: 'Hard', when: 'edit',
              message: `Combined session ${normalizeDay(mine.day)} P${mine.period}: ${className(other.classId)} differs in ${diffs.join(', ')}`,
              slot: mine,
              details: { combinedGroupId: g, day: mine.day, subjectId: mine.subjectId, classId: other.classId, differs: diffs }
            });
          }
        }
      }
    }

    // STF-18 (Hard while the rule is on): a slot the HOD approved as unavailable; STF-12 (Warning): one not approved yet
    for (const s of slots) {
      const tId = teacherKey(s);
      const tDoc = tId ? teacherMap.get(tId) : null;
      if (!tDoc || !Array.isArray(tDoc.unavailableSlots)) continue;
      const block = { day: s.day, period: s.period, span: getSlotSpan(s), setCode: getSlotTimingSet(s, classMap.get(String(s.classId || ctx.classId || ''))) };
      const approved = TTTime.unavailableHit(tDoc.unavailableSlots, block, { approvedOnly: true });
      const hit = approved || TTTime.unavailableHit(tDoc.unavailableSlots, block);
      if (!hit) continue;
      const who = tDoc.name || tDoc.fullName || tId;
      findings.push({
        id: approved ? 'STF-18' : 'STF-12', level: approved ? 'Hard' : 'Warning', when: 'both',
        message: approved
          ? `${who} is unavailable on ${normalizeDay(s.day)} P${s.period} (approved by the HOD). Choose a replacement teacher.`
          : `${who} marked ${normalizeDay(s.day)} P${hit.period} unavailable`,
        slot: s, details: { teacherId: tId, day: s.day, classId: s.classId || ctx.classId || '', needsReplacement: Boolean(approved) }
      });
    }

    // STF-15 (Preference): P1 and P9 shared among a class's teachers
    for (const [cId, list] of byClass.entries()) {
      for (const edge of [1, 9]) {
        const at = list.filter(s => Number(s.period) === edge && teacherKey(s));
        if (at.length >= 3 && new Set(at.map(teacherKey)).size === 1) {
          const tId = teacherKey(at[0]);
          const tDoc = teacherMap.get(tId);
          findings.push({
            id: 'STF-15', level: 'Preference', when: 'both',
            message: `${className(cId)}: ${(tDoc && tDoc.name) || tId} has P${edge} on every one of ${at.length} days; share it among the teachers`,
            details: { classId: cId, teacherId: tId, period: edge }
          });
        }
      }
    }

    // STF-6 (Preference): a teacher's subject elsewhere should go to them here first
    const everything = ctx.workloadSlots || null;
    if (everything) {
      const taughtBy = new Map(); // teacher -> Set(subject) in all classes
      for (const s of everything) {
        if (!s || isContinuation(s) || !teacherKey(s) || !subjectKey(s)) continue;
        if (!taughtBy.has(teacherKey(s))) taughtBy.set(teacherKey(s), new Set());
        taughtBy.get(teacherKey(s)).add(subjectKey(s));
      }
      for (const [cId, list] of byClass.entries()) {
        const holder = new Map(); // subject here -> teacher here
        for (const s of list) if (teacherKey(s) && subjectKey(s)) holder.set(subjectKey(s), teacherKey(s));
        const reported = new Set();
        for (const [subj, teacher] of holder.entries()) {
          for (const [other, subjects] of taughtBy.entries()) {
            if (other === teacher || !subjects.has(subj)) continue;
            // `other` takes subj in another class but was not given it here, and has a different subject here
            const key = `${other}|${subj}`;
            const otherHere = [...holder.entries()].find(([sb, tc]) => tc === other && sb !== subj);
            const otherClassesSubject = everything.some(s => s && String(s.classId) !== cId && teacherKey(s) === other && subjectKey(s) === subj);
            if (otherHere && otherClassesSubject && !reported.has(key)) {
              reported.add(key);
              const o = teacherMap.get(other);
              const sd = subjectMap.get(subj);
              findings.push({
                id: 'STF-6', level: 'Preference', when: 'both',
                message: `${(o && o.name) || other} already takes ${(sd && (sd.code || sd.name)) || subj} in another class; give it to them here before another subject`,
                details: { classId: cId, teacherId: other, subjectId: subj }
              });
            }
          }
        }
      }
    }

    // STF-11 (Preference): hard and important subjects go to senior staff. Needs ctx.teacherSeniority.
    const seniority = ctx.teacherSeniority;
    if (seniority) {
      for (const [cId, list] of byClass.entries()) {
        const subjTeacher = new Map();
        for (const s of list) if (teacherKey(s) && subjectKey(s)) subjTeacher.set(subjectKey(s), teacherKey(s));
        for (const [subj, teacher] of subjTeacher.entries()) {
          const sd = subjectMap.get(subj);
          if (!sd || !['hard', 'important'].includes(sd.category)) continue;
          const mine = Number(seniority[teacher]);
          if (!Number.isFinite(mine)) continue;
          for (const [subj2, teacher2] of subjTeacher.entries()) {
            const sd2 = subjectMap.get(subj2);
            if (teacher2 === teacher || !sd2 || ['hard', 'important'].includes(sd2.category)) continue;
            if (Number(seniority[teacher2]) > mine) {
              const t1 = teacherMap.get(teacher), t2 = teacherMap.get(teacher2);
              findings.push({
                id: 'STF-11', level: 'Preference', when: 'both',
                message: `${sd.code || sd.name} is a ${sd.category} subject taken by ${(t1 && t1.name) || teacher}; ${(t2 && t2.name) || teacher2} is more senior`,
                details: { classId: cId, subjectId: subj, teacherId: teacher }
              });
              break;
            }
          }
        }
      }
    }

    // HALL-7 (Preference): a teacher's and students' (class's) back-to-back sessions in one building
    const hallMap = new Map();
    for (const h of ctx.halls || []) {
      if (!h) continue;
      const building = String(h.buildingId || h.buildingName || '');
      for (const k of [h._id, h.id, h.hallNo, h.name]) if (k) hallMap.set(String(k), { building, label: h.buildingName || building });
    }
    const perTeacherDay = new Map();
    const perClassDay = new Map();
    for (const s of slots) {
      if (!slotRoomKey(s)) continue;
      const dayKey = normalizeDay(s.day);
      if (teacherKey(s)) {
        const tk = `${teacherKey(s)}|${dayKey}`;
        if (!perTeacherDay.has(tk)) perTeacherDay.set(tk, []);
        perTeacherDay.get(tk).push(s);
      }
      if (s.classId || ctx.classId) {
        const ck = `${String(s.classId || ctx.classId)}|${dayKey}`;
        if (!perClassDay.has(ck)) perClassDay.set(ck, []);
        perClassDay.get(ck).push(s);
      }
    }
    for (const [k, list] of perTeacherDay.entries()) {
      list.sort((a, b) => Number(a.period) - Number(b.period));
      for (let i = 0; i + 1 < list.length; i++) {
        const a = list[i], b = list[i + 1];
        if (Number(a.period) + getSlotSpan(a) !== Number(b.period)) continue;
        const ha = hallMap.get(slotRoomKey(a)), hb = hallMap.get(slotRoomKey(b));
        if (ha && hb && ha.building && hb.building && ha.building !== hb.building) {
          const [tId, day] = k.split('|');
          const tDoc = teacherMap.get(tId);
          findings.push({
            id: 'HALL-7', level: 'Preference', when: 'both',
            message: `${(tDoc && tDoc.name) || tId}: ${day} P${a.period} in ${ha.label}, then P${b.period} in ${hb.label}`,
            slot: b, details: { teacherId: tId, day, scope: 'teacher' }
          });
        }
      }
    }
    for (const [k, list] of perClassDay.entries()) {
      list.sort((a, b) => Number(a.period) - Number(b.period));
      for (let i = 0; i + 1 < list.length; i++) {
        const a = list[i], b = list[i + 1];
        if (Number(a.period) + getSlotSpan(a) !== Number(b.period)) continue;
        const ha = hallMap.get(slotRoomKey(a)), hb = hallMap.get(slotRoomKey(b));
        if (ha && hb && ha.building && hb.building && ha.building !== hb.building) {
          const [cId, day] = k.split('|');
          const clsLabel = a.className || b.className || cId;
          findings.push({
            id: 'HALL-7', level: 'Preference', when: 'both',
            message: `Students (${clsLabel}): ${day} P${a.period} in ${ha.label}, then P${b.period} in ${hb.label}`,
            slot: b, details: { classId: cId, day, scope: 'students' }
          });
        }
      }
    }

    // PER-17 (Preference): balance weekly lab blocks ~50/50 before and after lunch (|morning - afternoon| <= 1)
    if (isRuleActive('PER-17', ctx.enabledRules, ctx.options)) {
      for (const [cId, list] of byClass.entries()) {
        const clsDoc = classMap.get(cId) || null;
        let morningLabs = 0;
        let afternoonLabs = 0;
        let sampleLabSlot = null;
        for (const s of list) {
          if (!s) continue;
          const span = getSlotSpan(s);
          const isLab = deriveKind(s, span) === 'lab' || Boolean(s.isLab || s.kind === 'lab' || s.type === 'Lab');
          if (!isLab) continue;
          const ts = getSlotTimingSet(s, clsDoc);
          const lunchAfter = (TTTime && TTTime.LUNCH_AFTER_PERIOD && TTTime.LUNCH_AFTER_PERIOD[ts])
            ? Number(TTTime.LUNCH_AFTER_PERIOD[ts])
            : ((String(ts).toUpperCase().includes('2') || ts === 2) ? 6 : 5);
          const p0 = Number(s.period) || 0;
          const pEnd = p0 + span - 1;
          if (pEnd <= lunchAfter) {
            morningLabs++;
            if (!sampleLabSlot) sampleLabSlot = s;
          } else if (p0 > lunchAfter) {
            afternoonLabs++;
            if (!sampleLabSlot) sampleLabSlot = s;
          }
        }
        const totalLabs = morningLabs + afternoonLabs;
        if (totalLabs >= 2 && Math.abs(morningLabs - afternoonLabs) > 1) {
          findings.push({
            id: 'PER-17',
            level: 'Preference',
            when: 'both',
            message: `${className(cId)}: labs are unbalanced (${morningLabs} before lunch, ${afternoonLabs} after lunch) — prefer ~50/50 split when clash-free (PER-17).`,
            slot: sampleLabSlot,
            details: { classId: cId, morningLabs, afternoonLabs, totalLabs }
          });
        }
      }
    }

    // TIM-9 (AutoGen opt-in / Rule Book flag): Forbids leaving empty weekday periods (Mon-Fri P1..maxPeriod)
    if (isRuleActive('TIM-9', ctx.enabledRules, ctx.options)) {
      const targetClassIds = ctx.classId ? [String(ctx.classId)] : [...byClass.keys()];
      const rawDays = Array.isArray(ctx.options.workingDays) && ctx.options.workingDays.length
        ? ctx.options.workingDays
        : ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
      const weekdayList = rawDays.map(normalizeDay).filter(d => isWeekday(d));
      const maxP = Math.max(1, Number(ctx.options.maxPeriod || 9) || 9);
      for (const cId of targetClassIds) {
        const list = byClass.get(cId) || [];
        const covered = new Set();
        for (const s of list) {
          const d = normalizeDay(s.day);
          if (!isWeekday(d)) continue;
          const p0 = Number(s.period);
          const sp = getSlotSpan(s);
          for (let p = p0; p <= p0 + sp - 1; p++) {
            covered.add(`${d}:${p}`);
          }
        }
        const missingCells = [];
        for (const d of weekdayList) {
          for (let p = 1; p <= maxP; p++) {
            if (!covered.has(`${d}:${p}`)) missingCells.push({ day: d, period: p });
          }
        }
        if (missingCells.length > 0) {
          const preview = missingCells.slice(0, 4).map(c => `${c.day.slice(0, 3)} P${c.period}`).join(', ') +
            (missingCells.length > 4 ? ` (+${missingCells.length - 4} more)` : '');
          findings.push({
            id: 'TIM-9',
            level: 'Hard',
            when: 'both',
            message: `${className(cId)}: ${missingCells.length} empty weekday slot(s) remain (${preview}) — AutoGen fills leftover weekday periods (TIM-9)`,
            details: { classId: cId, emptyCount: missingCells.length, missingCells }
          });
        }
      }
    }
  }

  function evaluate(when = 'edit', context = {}, options = {}) {
    const findings = [];
    const enabledRules = (options && options.enabledRules) || context.enabledRules || (context.options && context.options.enabledRules) || null;
    const ctx = {
      ...context,
      enabledRules,
      options: { ...(context.options || {}), ...(options || {}), enabledRules }
    };

    evaluatePeriods(when, ctx, findings);
    evaluateStaffing(when, ctx, findings);
    evaluateHalls(when, ctx, findings);
    evaluateExtras(when, ctx, findings);

    const activeFindings = findings.filter(f => !f || !f.id || isRuleActive(f.id, enabledRules, ctx.options));
    const hardBlocks = activeFindings.filter(f => f.level === 'Hard');
    const warnings = activeFindings.filter(f => f.level === 'Warning');
    const preferences = activeFindings.filter(f => f.level === 'Preference');

    return {
      ok: hardBlocks.length === 0,
      hardBlocks,
      warnings,
      preferences,
      all: activeFindings
    };
  }

  /**
   * Does a finding concern this cell? A whole-class evaluation reports every break in the grid; a cell
   * should only show the ones it is part of. A finding names its slot, or the day / subject / teacher
   * it is about (in details); the cell shows it when everything the finding names matches the cell.
   */
  function findingConcerns(finding, slot) {
    if (!finding || !slot) return false;
    const sameCell = s => s && normalizeDay(s.day) === normalizeDay(slot.day) && Number(s.period) === Number(slot.period);
    if (finding.slot) return sameCell(finding.slot);
    const d = finding.details || {};
    if (sameCell(d.slotA) || sameCell(d.slotB) || sameCell(d.draftSlot) || sameCell(d.otherDraftSlot) || sameCell(d.prodSlot)) return true;
    let named = 0;
    if (d.day) { named++; if (normalizeDay(d.day) !== normalizeDay(slot.day)) return false; }
    if (d.subjectId) { named++; if (String(d.subjectId) !== String(slot.subjectId || slot.subject || '')) return false; }
    if (d.teacherId) { named++; if (String(d.teacherId) !== String(slot.teacherId || slot.teacher || '')) return false; }
    // One lab a day is about the labs, not the other sessions of that day
    if (finding.id === 'PER-5' && deriveKind(slot, getSlotSpan(slot)) !== 'lab' && !slot.isLab && slot.type !== 'Lab') return false;
    return named > 0;
  }

  /**
   * Quick check for a single candidate slot against existing context.
   * Useful in modal previews and pre-drop indicators.
   */
  function checkSlot(slot, context = {}, options = {}) {
    const testSlots = [...(context.slots || []), slot];
    return evaluate('edit', { ...context, slots: testSlots }, options);
  }

  return {
    RULE_DEFS,
    isRuleActive,
    evaluate,
    checkSlot,
    evaluatePeriods,
    evaluateStaffing,
    evaluateHalls,
    evaluateExtras,
    findingConcerns,
    computeWorkloadForTeacher,
    isAllowedBlock,
    deriveKind,
    isCombined: hasCombinedMembers
  };
}));
