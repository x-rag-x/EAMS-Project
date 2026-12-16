/**
 * public/js/shared/ttViews.shared.js
 * Phase 7 Task 7.2: Clock-time hall & free-teacher view helpers (TIM-2, FEAT-15, FEAT-17, ENV-8).
 *
 * Pure UMD module shared by Express routes, browser views (timetable.page.js), and unit tests.
 * Judges occupancy strictly by clock minutes using TTTime.getSlotInterval and TTTime.overlaps,
 * putting Set 1 and Set 2 on ONE timeline where "busy" means ANY overlapping minute.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./ttTime.shared'));
  } else {
    root.TTViews = factory(root.TTTime);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (TTTime) {
  'use strict';

  const DEFAULT_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const TEACHING_PERIODS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

  function to24h(minutes) {
    if (TTTime && typeof TTTime.fromMinutes === 'function') {
      return TTTime.fromMinutes(minutes);
    }
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }

  function to12h(minutes) {
    const h24 = Math.floor(minutes / 60);
    const m = minutes % 60;
    const suffix = h24 >= 12 ? 'PM' : 'AM';
    const h12 = (h24 % 12) || 12;
    return h12 + ':' + String(m).padStart(2, '0') + ' ' + suffix;
  }

  function formatRange12h(startMin, endMin) {
    return to12h(startMin) + ' – ' + to12h(endMin);
  }

  function formatRange24h(startMin, endMin) {
    return to24h(startMin) + '–' + to24h(endMin);
  }

  function parsePeriodNum(period) {
    if (typeof period === 'number' && Number.isFinite(period)) return period;
    const m = String(period || '').match(/(\d+)/);
    return m ? parseInt(m[1], 10) : null;
  }

  function getTimingSetsMap(timingSets) {
    if (!timingSets) return (TTTime && TTTime.TIMING_SETS) || {};
    if (Array.isArray(timingSets)) {
      const out = {};
      for (const s of timingSets) {
        if (s && s.code) out[TTTime.normalizeSetCode(s.code)] = s;
      }
      return Object.keys(out).length ? out : ((TTTime && TTTime.TIMING_SETS) || {});
    }
    return timingSets;
  }

  function findClassDoc(classRef, classesList) {
    if (!classRef) return null;
    if (typeof classRef === 'object' && (classRef.timingSetCode || classRef.year !== undefined)) {
      return classRef;
    }
    if (!classesList) return null;
    if (classesList instanceof Map) {
      return classesList.get(String(classRef)) || null;
    }
    if (Array.isArray(classesList)) {
      const key = String(classRef).trim().toLowerCase();
      return classesList.find(c =>
        c && (
          String(c._id || '') === String(classRef) ||
          String(c.id || '') === String(classRef) ||
          (c.name && String(c.name).trim().toLowerCase() === key)
        )
      ) || null;
    }
    if (typeof classesList === 'object') {
      return classesList[String(classRef)] || null;
    }
    return null;
  }

  /**
   * Resolves a class's timing set code ('SET_1' or 'SET_2') from class doc or classes lookup.
   */
  function resolveClassTimingSet(classRef, classesList, timingSets) {
    if (typeof classRef === 'string') {
      const up = classRef.trim().toUpperCase();
      if (up === 'SET_1' || up === 'SET1' || up === 'SET_2' || up === 'SET2') {
        return TTTime.normalizeSetCode(up);
      }
    }
    const cls = findClassDoc(classRef, classesList);
    if (!cls) return 'SET_1';
    if (cls.timingSetCode || cls.timingSet) return TTTime.normalizeSetCode(cls.timingSetCode || cls.timingSet);
    if (TTTime && typeof TTTime.selectTimingSet === 'function') {
      const setsArr = Object.values(getTimingSetsMap(timingSets));
      const selected = TTTime.selectTimingSet(cls, setsArr);
      if (selected && selected.code) return TTTime.normalizeSetCode(selected.code);
    }
    if (TTTime && typeof TTTime.timingSetForYear === 'function' && cls.year !== undefined) {
      const byYear = TTTime.timingSetForYear(cls.year);
      if (byYear) return TTTime.normalizeSetCode(byYear);
    }
    return 'SET_1';
  }

  /**
   * Resolves the timingSetCode for a timetable entry/slot.
   */
  function resolveEntryTimingSet(entry, classesList, timingSets) {
    if (!entry) return 'SET_1';
    if (entry.timingSetCode) return TTTime.normalizeSetCode(entry.timingSetCode);
    const ref = entry.classId || entry.section || entry.className;
    if (ref) return resolveClassTimingSet(ref, classesList, timingSets);
    return 'SET_1';
  }

  /**
   * Returns exact clock interval { day, period, periodCode, span, timingSetCode, startMin, endMin, startTime, endTime }
   * for a slot using TTTime.getSlotInterval.
   */
  function resolveEntryClockInterval(entry, classesList, timingSets) {
    if (!entry || !entry.day) return null;
    const setMap = getTimingSetsMap(timingSets);
    const timingSetCode = resolveEntryTimingSet(entry, classesList, setMap);
    const periodNum = parsePeriodNum(entry.period);
    if (!periodNum) return null;
    const span = Math.max(1, Number(entry.span || entry.duration || 1));
    const slotInput = {
      day: entry.day,
      period: periodNum,
      span,
      timingSetCode
    };
    const iv = TTTime.getSlotInterval(slotInput, setMap[timingSetCode] || setMap);
    if (!iv) return null;
    return {
      day: entry.day,
      period: periodNum,
      periodCode: 'P' + periodNum,
      span,
      timingSetCode,
      startMin: iv.startMin,
      endMin: iv.endMin,
      startTime: iv.startTime || to24h(iv.startMin),
      endTime: iv.endTime || to24h(iv.endMin)
    };
  }

  function findSegmentMeta(setObj, startMin, endMin) {
    const periods = (setObj && Array.isArray(setObj.periods)) ? setObj.periods : [];
    const mid = (startMin + endMin) / 2;
    const match = periods.find(p => p && Number(p.startMin) <= mid && Number(p.endMin) >= mid);
    if (!match) {
      return { label: '', shortLabel: '', isBreak: false, periodNumber: null, fullStartMin: null, fullEndMin: null, isPartial: false };
    }
    const isBreak = Boolean(match.isBreak || match.type !== 'period');
    const pNum = !isBreak ? Number(match.periodNumber || match.number || 0) : null;
    const shortLabel = isBreak
      ? (match.type === 'lunch' ? 'Lunch' : (match.type === 'tea' ? 'Tea' : 'Break'))
      : ('P' + pNum);
    const fullStartMin = Number(match.startMin);
    const fullEndMin = Number(match.endMin);
    const isPartial = !(fullStartMin === startMin && fullEndMin === endMin);
    return {
      label: match.label || shortLabel,
      shortLabel,
      isBreak,
      type: match.type || (isBreak ? 'break' : 'period'),
      periodNumber: pNum,
      fullStartMin,
      fullEndMin,
      isPartial
    };
  }

  /**
   * Builds the unified Set 1 + Set 2 clock-time segments across one timeline.
   * Each segment [startMin, endMin) is an atomic non-overlapping clock slice bounded by all
   * Set 1 & Set 2 period/break edges.
   */
  function buildUnifiedTimeline(timingSets) {
    const sets = getTimingSetsMap(timingSets);
    const set1 = sets.SET_1 || TTTime.TIMING_SETS.SET_1;
    const set2 = sets.SET_2 || TTTime.TIMING_SETS.SET_2;
    const boundaries = new Set();
    [set1, set2].forEach(s => {
      if (!s || !Array.isArray(s.periods)) return;
      s.periods.forEach(p => {
        if (Number.isFinite(Number(p.startMin))) boundaries.add(Number(p.startMin));
        if (Number.isFinite(Number(p.endMin))) boundaries.add(Number(p.endMin));
      });
    });
    const sorted = Array.from(boundaries).sort((a, b) => a - b);
    const segments = [];
    for (let i = 0; i < sorted.length - 1; i++) {
      const startMin = sorted[i];
      const endMin = sorted[i + 1];
      if (endMin <= startMin) continue;
      const m1 = findSegmentMeta(set1, startMin, endMin);
      const m2 = findSegmentMeta(set2, startMin, endMin);
      segments.push({
        id: startMin + '-' + endMin,
        index: segments.length,
        startMin,
        endMin,
        durationMin: endMin - startMin,
        startTime: to24h(startMin),
        endTime: to24h(endMin),
        timeLabel12h: formatRange12h(startMin, endMin),
        timeLabel24h: formatRange24h(startMin, endMin),
        set1: m1,
        set2: m2,
        isBothBreak: Boolean(m1.isBreak && m2.isBreak),
        isEitherBreak: Boolean(m1.isBreak || m2.isBreak)
      });
    }
    return segments;
  }

  function mergeRanges(ranges) {
    if (!ranges.length) return [];
    const sorted = ranges.slice().sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
    const merged = [{ startMin: sorted[0].startMin, endMin: sorted[0].endMin }];
    for (let i = 1; i < sorted.length; i++) {
      const prev = merged[merged.length - 1];
      const cur = sorted[i];
      if (cur.startMin <= prev.endMin) {
        prev.endMin = Math.max(prev.endMin, cur.endMin);
      } else {
        merged.push({ startMin: cur.startMin, endMin: cur.endMin });
      }
    }
    return merged.map(r => ({
      startMin: r.startMin,
      endMin: r.endMin,
      startTime: to24h(r.startMin),
      endTime: to24h(r.endMin),
      minutes: r.endMin - r.startMin
    }));
  }

  function computeFreeSubRanges(queryStart, queryEnd, mergedOverlaps) {
    const free = [];
    let cursor = queryStart;
    for (const ov of mergedOverlaps) {
      if (ov.startMin > cursor) {
        free.push({
          startMin: cursor,
          endMin: ov.startMin,
          startTime: to24h(cursor),
          endTime: to24h(ov.startMin),
          minutes: ov.startMin - cursor
        });
      }
      cursor = Math.max(cursor, ov.endMin);
    }
    if (cursor < queryEnd) {
      free.push({
        startMin: cursor,
        endMin: queryEnd,
        startTime: to24h(cursor),
        endTime: to24h(queryEnd),
        minutes: queryEnd - cursor
      });
    }
    return free;
  }

  function normalizeRoomKey(val) {
    return String(val || '').trim().toLowerCase();
  }

  /**
   * Evaluates whether `roomName` is busy or free during `queryInterval` on `day`.
   * Busy means ANY overlapping minute (TTTime.overlaps), across both timing sets.
   */
  function evaluateRoomIntervalStatus(entries, roomName, day, queryInterval, classesList, timingSets) {
    const rKey = normalizeRoomKey(roomName);
    const qStart = Number(queryInterval && queryInterval.startMin);
    const qEnd = Number(queryInterval && queryInterval.endMin);
    if (!rKey || !day || !Number.isFinite(qStart) || !Number.isFinite(qEnd) || qEnd <= qStart) {
      return {
        busy: false,
        free: true,
        overlapMinutes: 0,
        conflicts: [],
        overlappingRanges: [],
        freeSubRanges: []
      };
    }

    const qWindow = { startMin: qStart, endMin: qEnd };
    const conflicts = [];
    const rawOverlaps = [];

    for (const entry of (entries || [])) {
      if (!entry || entry.day !== day) continue;
      if (entry.isSpanContinuation || Number(entry.spanIndex) > 0) continue;
      const eRoom = normalizeRoomKey(entry.room || entry.hallNo);
      if (!eRoom || eRoom !== rKey) continue;

      const iv = resolveEntryClockInterval(entry, classesList, timingSets);
      if (!iv) continue;
      if (!TTTime.overlaps(iv, qWindow)) continue;

      const ovStart = Math.max(iv.startMin, qStart);
      const ovEnd = Math.min(iv.endMin, qEnd);
      rawOverlaps.push({ startMin: ovStart, endMin: ovEnd });
      conflicts.push({
        entry,
        interval: iv,
        overlapStartMin: ovStart,
        overlapEndMin: ovEnd,
        overlapStartTime: to24h(ovStart),
        overlapEndTime: to24h(ovEnd),
        overlapMinutes: ovEnd - ovStart,
        section: entry.section || entry.className || '',
        subject: entry.subject || '',
        teacher: entry.teacher || '',
        timingSetCode: iv.timingSetCode,
        periodCode: iv.periodCode,
        source: entry.source || entry._source || 'production'
      });
    }

    const overlappingRanges = mergeRanges(rawOverlaps);
    const overlapMinutes = overlappingRanges.reduce((sum, r) => sum + r.minutes, 0);
    const freeSubRanges = computeFreeSubRanges(qStart, qEnd, overlappingRanges);

    return {
      busy: overlapMinutes > 0,
      free: overlapMinutes === 0,
      overlapMinutes,
      conflicts,
      overlappingRanges,
      freeSubRanges
    };
  }

  /**
   * Builds per-day unified clock timeline rows for a single room (Mon..Sat × 14 atomic segments).
   * Consecutive segments belonging to the same occupying session are merged (`colspan`).
   */
  function buildRoomWeeklyTimeline(entries, roomName, classesList, timingSets, options = {}) {
    const days = Array.isArray(options.days) && options.days.length ? options.days : DEFAULT_DAYS;
    const segments = buildUnifiedTimeline(timingSets);

    const rows = days.map(day => {
      const segStatuses = segments.map(seg => {
        const status = evaluateRoomIntervalStatus(entries, roomName, day, seg, classesList, timingSets);
        return { seg, status };
      });

      const cells = [];
      let idx = 0;
      while (idx < segStatuses.length) {
        const cur = segStatuses[idx];
        const firstConflict = cur.status.conflicts[0] || null;
        if (firstConflict) {
          const conflictSig = cur.status.conflicts
            .map(c => String(c.entry.id || c.entry._id || (c.section + ':' + c.periodCode + ':' + c.subject)))
            .join('|');
          let spanCount = 1;
          while (idx + spanCount < segStatuses.length) {
            const nxt = segStatuses[idx + spanCount];
            const nxtSig = nxt.status.conflicts
              .map(c => String(c.entry.id || c.entry._id || (c.section + ':' + c.periodCode + ':' + c.subject)))
              .join('|');
            if (nxtSig !== conflictSig) break;
            spanCount += 1;
          }
          const lastSeg = segStatuses[idx + spanCount - 1].seg;
          cells.push({
            kind: cur.status.conflicts.length > 1 ? 'clash' : 'occupied',
            colspan: spanCount,
            startMin: cur.seg.startMin,
            endMin: lastSeg.endMin,
            startTime: cur.seg.startTime,
            endTime: lastSeg.endTime,
            conflicts: cur.status.conflicts,
            primary: firstConflict,
            segments: segStatuses.slice(idx, idx + spanCount).map(x => x.seg)
          });
          idx += spanCount;
        } else if (cur.seg.isBothBreak) {
          cells.push({
            kind: 'break',
            colspan: 1,
            startMin: cur.seg.startMin,
            endMin: cur.seg.endMin,
            startTime: cur.seg.startTime,
            endTime: cur.seg.endTime,
            label: cur.seg.set1.shortLabel || 'Break',
            segments: [cur.seg]
          });
          idx += 1;
        } else {
          cells.push({
            kind: 'free',
            colspan: 1,
            startMin: cur.seg.startMin,
            endMin: cur.seg.endMin,
            startTime: cur.seg.startTime,
            endTime: cur.seg.endTime,
            segment: cur.seg,
            segments: [cur.seg]
          });
          idx += 1;
        }
      }

      return { day, cells };
    });

    return { segments, rows };
  }

  /**
   * Builds Hall Occupancy Map (Halls × unified clock segments for one day).
   */
  function buildHallOccupancyMap(entries, roomsList, day, classesList, timingSets) {
    const segments = buildUnifiedTimeline(timingSets);
    const targetDay = day || 'Monday';

    const rows = (roomsList || []).map(r => {
      const roomObj = typeof r === 'string' ? { name: r } : (r || {});
      const roomName = roomObj.hallNo || roomObj.name || '';
      const segStatuses = segments.map(seg => ({
        seg,
        status: evaluateRoomIntervalStatus(entries, roomName, targetDay, seg, classesList, timingSets)
      }));

      const cells = [];
      let idx = 0;
      while (idx < segStatuses.length) {
        const cur = segStatuses[idx];
        const firstConflict = cur.status.conflicts[0] || null;
        if (firstConflict) {
          const sig = cur.status.conflicts
            .map(c => String(c.entry.id || c.entry._id || (c.section + ':' + c.periodCode + ':' + c.subject)))
            .join('|');
          let spanCount = 1;
          while (idx + spanCount < segStatuses.length) {
            const nxt = segStatuses[idx + spanCount];
            const nxtSig = nxt.status.conflicts
              .map(c => String(c.entry.id || c.entry._id || (c.section + ':' + c.periodCode + ':' + c.subject)))
              .join('|');
            if (nxtSig !== sig) break;
            spanCount += 1;
          }
          const lastSeg = segStatuses[idx + spanCount - 1].seg;
          cells.push({
            kind: cur.status.conflicts.length > 1 ? 'clash' : 'occupied',
            colspan: spanCount,
            startMin: cur.seg.startMin,
            endMin: lastSeg.endMin,
            startTime: cur.seg.startTime,
            endTime: lastSeg.endTime,
            conflicts: cur.status.conflicts,
            primary: firstConflict
          });
          idx += spanCount;
        } else if (cur.seg.isBothBreak) {
          cells.push({
            kind: 'break',
            colspan: 1,
            startMin: cur.seg.startMin,
            endMin: cur.seg.endMin,
            startTime: cur.seg.startTime,
            endTime: cur.seg.endTime,
            label: cur.seg.set1.shortLabel || 'Break'
          });
          idx += 1;
        } else {
          cells.push({
            kind: 'free',
            colspan: 1,
            startMin: cur.seg.startMin,
            endMin: cur.seg.endMin,
            startTime: cur.seg.startTime,
            endTime: cur.seg.endTime,
            segment: cur.seg
          });
          idx += 1;
        }
      }

      const busyMinutes = segStatuses.reduce((sum, x) => sum + x.status.overlapMinutes, 0);
      return {
        room: roomName,
        capacity: roomObj.capacity || '—',
        type: roomObj.type || (roomName.toLowerCase().includes('lab') ? 'Lab' : 'Classroom'),
        building: roomObj.buildingName || roomObj.building || 'Academic Block',
        status: roomObj.status || 'Available',
        busyMinutes,
        cells
      };
    });

    return { day: targetDay, segments, rows };
  }

  /**
   * Evaluates every teaching period P1..P9 of `targetTimingSet` across Mon..Sat for `roomName`,
   * judging occupancy strictly by clock-time overlap across BOTH Set 1 and Set 2 (TIM-2).
   */
  function evaluateRoomPeriodMatrix(entries, roomName, targetTimingSet, classesList, timingSets, options = {}) {
    const sets = getTimingSetsMap(timingSets);
    const setCode = TTTime.normalizeSetCode(targetTimingSet || 'SET_1');
    const span = Math.max(1, Number(options.span || 1));
    const days = Array.isArray(options.days) && options.days.length ? options.days : DEFAULT_DAYS;
    const freeSlots = [];
    const occupiedSlots = [];

    for (const day of days) {
      for (const pNum of TEACHING_PERIODS) {
        if (pNum + span - 1 > 9) continue;
        if (span > 1 && TTTime && typeof TTTime.isAllowedBlock === 'function') {
          if (!TTTime.isAllowedBlock(setCode, pNum, span, sets)) continue;
        }
        const qInterval = TTTime.getSlotInterval({ day, period: pNum, span, timingSetCode: setCode }, sets[setCode] || sets);
        if (!qInterval) continue;
        const evalRes = evaluateRoomIntervalStatus(entries, roomName, day, qInterval, classesList, sets);
        const rec = {
          day,
          period: 'P' + pNum,
          periodNumber: pNum,
          span,
          timingSetCode: setCode,
          room: roomName,
          startMin: qInterval.startMin,
          endMin: qInterval.endMin,
          startTime: qInterval.startTime,
          endTime: qInterval.endTime,
          time12: formatRange12h(qInterval.startMin, qInterval.endMin),
          overlapMinutes: evalRes.overlapMinutes,
          overlappingRanges: evalRes.overlappingRanges,
          freeSubRanges: evalRes.freeSubRanges,
          conflicts: evalRes.conflicts
        };
        if (evalRes.free) {
          freeSlots.push(rec);
        } else {
          const primary = evalRes.conflicts[0] || {};
          occupiedSlots.push({
            ...rec,
            section: primary.section || '',
            subject: primary.subject || '',
            teacher: primary.teacher || '',
            conflictTimingSetCode: primary.timingSetCode || '',
            conflictPeriodCode: primary.periodCode || '',
            partialFree: evalRes.freeSubRanges.length > 0,
            isCrossSetOverlap: Boolean(primary.timingSetCode && primary.timingSetCode !== setCode)
          });
        }
      }
    }

    return { roomName, timingSetCode: setCode, span, freeSlots, occupiedSlots };
  }

  /**
   * Computes clock-time busy minutes & period-equivalent weekly hours for a room across Mon..Sat.
   * Merges duplicate/overlapping intervals so combined classes in the same hall aren't double-counted.
   */
  function computeRoomClockStats(entries, roomName, classesList, timingSets, options = {}) {
    const rKey = normalizeRoomKey(roomName);
    const days = Array.isArray(options.days) && options.days.length ? options.days : DEFAULT_DAYS;
    const sections = new Set();
    let totalBusyMinutes = 0;

    for (const day of days) {
      const dayIntervals = [];
      for (const entry of (entries || [])) {
        if (!entry || entry.day !== day) continue;
        if (entry.isSpanContinuation || Number(entry.spanIndex) > 0) continue;
        if (normalizeRoomKey(entry.room || entry.hallNo) !== rKey) continue;
        const iv = resolveEntryClockInterval(entry, classesList, timingSets);
        if (!iv) continue;
        dayIntervals.push({ startMin: iv.startMin, endMin: iv.endMin });
        if (entry.section || entry.className) sections.add(entry.section || entry.className);
      }
      const merged = mergeRanges(dayIntervals);
      totalBusyMinutes += merged.reduce((sum, r) => sum + r.minutes, 0);
    }

    return {
      busyMinutes: totalBusyMinutes,
      equivalentPeriods: Math.round((totalBusyMinutes / 45) * 10) / 10,
      sections
    };
  }

  /**
   * Finds matching teaching segment's periodNumber inside targetSetCode for opening a new slot at [startMin, endMin).
   */
  function pickPeriodForSegment(segment, timingSetCode, timingSets) {
    if (!segment) return 'P1';
    const sets = getTimingSetsMap(timingSets);
    const setCode = TTTime.normalizeSetCode(timingSetCode || 'SET_1');
    const meta = setCode === 'SET_2' ? segment.set2 : segment.set1;
    if (meta && !meta.isBreak && meta.periodNumber) {
      return 'P' + meta.periodNumber;
    }
    const other = setCode === 'SET_2' ? segment.set1 : segment.set2;
    if (other && !other.isBreak && other.periodNumber) {
      return 'P' + other.periodNumber;
    }
    // Nearest period containing segment startMin
    const setObj = sets[setCode] || TTTime.TIMING_SETS[setCode];
    const p = setObj && Array.isArray(setObj.periods)
      ? setObj.periods.find(x => !x.isBreak && Number(x.endMin) > segment.startMin)
      : null;
    return p ? ('P' + (p.periodNumber || p.number || 1)) : 'P1';
  }

  function resolveSubjectDocForEntry(entry, subjectsList) {
    if (!entry || !Array.isArray(subjectsList) || !subjectsList.length) return null;
    if (entry.subjectId) {
      const byId = subjectsList.find(s => s && String(s._id || s.id || '') === String(entry.subjectId));
      if (byId) return byId;
    }
    const sTxt = String(entry.subject || '').trim().toLowerCase();
    if (!sTxt) return null;
    return subjectsList.find(s => {
      if (!s) return false;
      const code = String(s.code || '').trim().toLowerCase();
      const shortN = String(s.shortName || '').trim().toLowerCase();
      const name = String(s.name || '').trim().toLowerCase();
      const disp = (code + ' ' + shortN).trim();
      return sTxt === code || sTxt === shortN || sTxt === name || (disp && sTxt === disp);
    }) || null;
  }

  function blendGroupKeyForEntry(entry, subjDoc) {
    const classKey = String(entry.classId || entry.section || '').trim().toLowerCase();
    if (subjDoc) {
      if (subjDoc.blendGroupId) return classKey + '|bg:' + String(subjDoc.blendGroupId);
      const code = String(subjDoc.code || '').trim().toLowerCase();
      if (subjDoc.isBlend && code) return classKey + '|code:' + code;
      if (subjDoc.isBlend && subjDoc.name) {
        const baseName = String(subjDoc.name).replace(/\s+laboratory\s*$/i, '').replace(/\s+lab\s*$/i, '').trim().toLowerCase();
        return classKey + '|name:' + baseName;
      }
    }
    const rawSub = String(entry.subject || '').trim();
    const baseSub = rawSub.replace(/(?:\s*[-–]?\s*(?:laboratory|lab)|\s*\(lab\)|-L)$/i, '').trim().toLowerCase();
    if (subjDoc && subjDoc.isBlend && baseSub) return classKey + '|raw:' + baseSub;
    return null;
  }

  /**
   * PER-11: Annotates blend subject entries with BOTH the Theory and Lab teachers' names
   * whenever the subject is a blend subject in its class.
   */
  function enrichBlendTeachers(entries = [], subjectsList = []) {
    const groups = new Map();
    const metas = (entries || []).map(e => {
      if (!e) return null;
      const subjDoc = resolveSubjectDocForEntry(e, subjectsList);
      const isBlend = Boolean((subjDoc && subjDoc.isBlend) || e.isBlend || e.part === 'theory' || e.part === 'lab');
      const isLabPart = Boolean(
        e.part === 'lab' ||
        e.isLab === true ||
        e.kind === 'lab' ||
        e.type === 'Lab' ||
        (subjDoc && (subjDoc.type === 'Lab' || subjDoc.component === 'lab')) ||
        /\b(?:lab|laboratory)\b|-L$/i.test(String(e.subject || ''))
      );
      const gKey = isBlend ? blendGroupKeyForEntry(e, subjDoc) : null;
      if (gKey && e.teacher) {
        if (!groups.has(gKey)) groups.set(gKey, { theory: new Set(), lab: new Set() });
        const bucket = groups.get(gKey);
        if (isLabPart) bucket.lab.add(String(e.teacher).trim());
        else bucket.theory.add(String(e.teacher).trim());
      }
      return { e, isBlend, isLabPart, gKey };
    });

    return metas.map(m => {
      if (!m) return m;
      const e = m.e;
      if (!m.isBlend || !m.gKey || !groups.has(m.gKey)) return e;
      const bucket = groups.get(m.gKey);
      const tList = Array.from(bucket.theory);
      const lList = Array.from(bucket.lab);
      const combined = Array.from(new Set([...tList, ...lList])).filter(Boolean);
      if (!combined.length) return e;
      const labelParts = [];
      if (tList.length) labelParts.push('Theory: ' + tList.join(', '));
      if (lList.length) labelParts.push('Lab: ' + lList.join(', '));
      const blendTeachersLabel = (tList.length && lList.length)
        ? labelParts.join(' · ')
        : combined.join(' & ');
      return {
        ...e,
        isBlend: true,
        blendTeachers: combined,
        blendTeachersLabel
      };
    });
  }

  /**
   * STF-5: Reads limits STRICTLY from the provided department policy map.
   * Returns { hasPolicy: false, weeklyMin: null, weeklyMax: null, floorLoad: null, allowedMax: null }
   * when no matching rule exists (NEVER falls back to || 24 or || 12).
   */
  function resolveTeacherPolicyFromMap(teacherDoc, policyMap) {
    const empty = { hasPolicy: false, desig: (teacherDoc && teacherDoc.designation) || 'Default', weeklyMin: null, weeklyMax: null, floorLoad: null, allowedMax: null };
    const ov = teacherDoc && teacherDoc.workloadOverride && typeof teacherDoc.workloadOverride === 'object' ? teacherDoc.workloadOverride : null;
    const hasCustomMax = Boolean(ov && ov.maxPerWeek !== null && ov.maxPerWeek !== undefined && Number(ov.maxPerWeek) > 0);
    const desig = String((teacherDoc && teacherDoc.designation) || '').trim();
    const pol = (policyMap && typeof policyMap === 'object')
      ? ((desig && (policyMap[desig] || policyMap[desig.toLowerCase()])) || policyMap['Default'] || policyMap['default'] || null)
      : null;

    if (hasCustomMax) {
      const ovMax = Number(ov.maxPerWeek);
      const polMin = pol ? (pol.weeklyMin !== undefined && pol.weeklyMin !== null ? Number(pol.weeklyMin) : Number(pol.minPerWeek)) : null;
      const polFloor = pol ? (pol.floor !== undefined && pol.floor !== null ? Number(pol.floor) : Number(pol.floorLoad)) : 0;
      const ovMin = (ov.minPerWeek !== null && ov.minPerWeek !== undefined && Number(ov.minPerWeek) > 0) ? Number(ov.minPerWeek) : (Number.isFinite(polMin) && polMin > 0 ? polMin : null);
      const ovFloor = (ov.floorLoad !== null && ov.floorLoad !== undefined && Number.isFinite(Number(ov.floorLoad))) ? Number(ov.floorLoad) : (Number.isFinite(polFloor) && polFloor >= 0 ? polFloor : 0);
      return {
        hasPolicy: true,
        desig: (desig || 'Custom') + ' · Custom',
        weeklyMin: ovMin,
        weeklyMax: ovMax,
        floorLoad: ovFloor,
        allowedMax: ovMax,
        isCustomOverride: true
      };
    }

    if (!policyMap || typeof policyMap !== 'object' || Object.keys(policyMap).length === 0) {
      return empty;
    }
    if (!pol || typeof pol !== 'object') return empty;
    const rawMax = pol.weeklyMax !== undefined && pol.weeklyMax !== null ? Number(pol.weeklyMax) : Number(pol.maxPerWeek);
    if (!Number.isFinite(rawMax) || rawMax <= 0) return empty;
    const rawMin = pol.weeklyMin !== undefined && pol.weeklyMin !== null ? Number(pol.weeklyMin) : Number(pol.minPerWeek);
    const rawFloor = pol.floor !== undefined && pol.floor !== null ? Number(pol.floor) : Number(pol.floorLoad);
    const deduction = (teacherDoc && Array.isArray(teacherDoc.responsibilities))
      ? teacherDoc.responsibilities.reduce((s, r) => s + (Number(r && r.workloadPeriodsPerWeek) || 0), 0)
      : 0;
    const floorVal = Number.isFinite(rawFloor) && rawFloor >= 0 ? rawFloor : 0;
    const allowedMax = Math.max(floorVal, rawMax - deduction);
    return {
      hasPolicy: true,
      desig: pol.designation || desig || 'Policy',
      weeklyMin: Number.isFinite(rawMin) && rawMin > 0 ? rawMin : null,
      weeklyMax: rawMax,
      floorLoad: floorVal,
      allowedMax
    };
  }

  /**
   * Task 7.1 (TCH-1..3, PER-11, STF-16, STF-5):
   * Computes a teacher's weekly workload, prep load, total load, unique sessions,
   * subject breakdown (with blend partner labels), and department policy limit.
   */
  function computeTeacherViewSummary(teacherName, allEntries = [], options = {}) {
    const tNameLower = String(teacherName || '').trim().toLowerCase();
    const tDoc = options.teacherDoc || null;
    const tIdStr = tDoc && (tDoc._id || tDoc.id) ? String(tDoc._id || tDoc.id) : '';
    const tTrackStr = tDoc && tDoc.trackId ? String(tDoc.trackId).trim() : '';
    const saturdayMode = options.saturdayMode || 'Mode 1';
    const subjectsList = options.subjectsList || [];
    const annotatedAll = options.skipBlendEnrich ? allEntries : enrichBlendTeachers(allEntries, subjectsList);

    const mine = (annotatedAll || []).filter(e => {
      if (!e || e.isSpanContinuation || Number(e.spanIndex) > 0) return false;
      if (tIdStr && e.teacherId && String(e.teacherId) === tIdStr) return true;
      if (tTrackStr && e.teacherTrackId && String(e.teacherTrackId).trim() === tTrackStr) return true;
      return Boolean(tNameLower && String(e.teacher || '').trim().toLowerCase() === tNameLower);
    });

    const uniqueSessions = new Map();
    const distinctSubjectParts = new Set();
    const sections = new Set();
    const rooms = new Set();
    const subjectDetails = new Map();
    let theoryHours = 0;
    let labHours = 0;
    let workload = 0;

    for (const e of mine) {
      if (e.section || e.className) sections.add(e.section || e.className);
      if (e.room || e.hallNo) rooms.add(e.room || e.hallNo);

      const dur = Math.max(1, Number(e.span || e.duration || 1));
      const pNum = parsePeriodNum(e.period) || 1;
      const setCode = resolveEntryTimingSet(e, options.classesList);
      const isSat = String(e.day || '').toLowerCase().startsWith('sat');
      const isActivity = Boolean(e.activityId || e.activityLabel || e.type === 'activity' || e.kind === 'activity');
      const isLab = Boolean(e.isLab === true || e.kind === 'lab' || e.type === 'Lab' || e.part === 'lab');

      const sessionKey = e.combinedGroupId
        ? ('comb_' + String(e.combinedGroupId))
        : (String(e.day || '') + '_' + pNum + '_' + setCode);

      if (!uniqueSessions.has(sessionKey)) {
        uniqueSessions.set(sessionKey, e);
        if (!(isSat && saturdayMode !== 'Mode 2')) {
          workload += dur;
          if (isLab) labHours += dur;
          else theoryHours += dur;
        }
        if (!isActivity && (e.subject || e.subjectId)) {
          const baseKey = String(e.subjectId || e.subject || '').trim().toLowerCase();
          const partKey = (isLab || e.part === 'lab') ? 'lab' : 'theory';
          distinctSubjectParts.add(baseKey + ':' + partKey);
        }
        const subjTitle = e.subject || e.activityLabel || 'Scheduled Slot';
        if (!subjectDetails.has(subjTitle)) {
          subjectDetails.set(subjTitle, {
            name: subjTitle,
            type: isActivity ? 'Activity' : (isLab ? 'Lab' : (dur === 2 ? 'Double' : 'Theory')),
            hours: 0,
            sections: new Set(),
            blendTeachersLabel: e.blendTeachersLabel || ''
          });
        }
        const sRec = subjectDetails.get(subjTitle);
        if (!(isSat && saturdayMode !== 'Mode 2')) {
          sRec.hours += dur;
        }
        if (e.section || e.className) sRec.sections.add(e.section || e.className);
        if (!sRec.blendTeachersLabel && e.blendTeachersLabel) sRec.blendTeachersLabel = e.blendTeachersLabel;
      } else {
        // Combined session covering another section: record section name on subject breakdown
        const subjTitle = e.subject || e.activityLabel || 'Scheduled Slot';
        const sRec = subjectDetails.get(subjTitle);
        if (sRec && (e.section || e.className)) sRec.sections.add(e.section || e.className);
      }
    }

    const prepLoad = distinctSubjectParts.size > 1 ? distinctSubjectParts.size - 1 : 0;
    const totalLoad = workload + prepLoad;
    const policy = resolveTeacherPolicyFromMap(tDoc, options.policyMap);

    return {
      teacherName: (tDoc && (tDoc.fullName || tDoc.name)) || teacherName,
      entries: mine,
      uniqueSessionsCount: uniqueSessions.size,
      workload,
      prepLoad,
      totalLoad,
      theoryHours,
      labHours,
      distinctSubjectsCount: distinctSubjectParts.size,
      sections,
      rooms,
      subjects: new Set(Array.from(subjectDetails.keys())),
      subjectDetails,
      hasPolicy: policy.hasPolicy,
      desig: policy.desig,
      weeklyMin: policy.weeklyMin,
      weeklyMax: policy.weeklyMax,
      allowedMax: policy.allowedMax,
      overLimit: Boolean(policy.hasPolicy && policy.allowedMax !== null && totalLoad > policy.allowedMax),
      belowMin: Boolean(policy.hasPolicy && policy.weeklyMin !== null && totalLoad < policy.weeklyMin)
    };
  }

  return {
    DEFAULT_DAYS,
    TEACHING_PERIODS,
    to12h,
    to24h,
    formatRange12h,
    formatRange24h,
    resolveClassTimingSet,
    resolveEntryTimingSet,
    resolveEntryClockInterval,
    buildUnifiedTimeline,
    evaluateRoomIntervalStatus,
    buildRoomWeeklyTimeline,
    buildHallOccupancyMap,
    evaluateRoomPeriodMatrix,
    computeRoomClockStats,
    pickPeriodForSegment,
    enrichBlendTeachers,
    resolveTeacherPolicyFromMap,
    computeTeacherViewSummary
  };
}));
