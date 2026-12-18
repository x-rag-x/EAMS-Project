/**
 * services/autogen/verify.js
 * Single-pass occupancy index, pre-run Production matrix verification ("freeze, then fill"),
 * remaining workload accounting, and consecutive-block feasibility diagnostics.
 */
'use strict';

const M = require('../../models');
const ttAccess = require('../ttAccess');
const TTTime = require('../../public/js/shared/ttTime.shared');
const snapshotSvc = require('./snapshot');
const conditionsSvc = require('./conditions');
const certifySvc = require('./certify');

const WEEKDAYS_5 = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const WEEKDAYS_6 = [...WEEKDAYS_5, 'Saturday'];

function makeClassDisplayName(cls) {
  if (!cls) return 'Class';
  if (cls.name) return String(cls.name);
  return [cls.batch, cls.deptCode || '', cls.section || ''].filter(Boolean).join(' ') || String(cls._id || cls.id || 'Class');
}

function getWorkingDays(saturdayMode) {
  return (saturdayMode === 'separate' || saturdayMode === 'Mode 2') ? WEEKDAYS_6 : WEEKDAYS_5;
}

async function safeFindLean(Model, filter = {}, projection = null) {
  if (!ttAccess.isModelQueryable(Model, 'find')) return [];
  const q = projection ? Model.find(filter, projection) : Model.find(filter);
  return q && typeof q.lean === 'function' ? await q.lean() : await q;
}

async function loadNonTargetSubjectRequirements(classDocs = [], targetSet = new Set()) {
  const nonTargetIds = classDocs.map(c => String(c._id || c.id)).filter(cid => cid && !targetSet.has(cid));
  if (!nonTargetIds.length) return {};
  const [allSubjects, allAssignments, allCss] = await Promise.all([
    safeFindLean(M.Subject, {}, { name: 1, shortForm: 1, shortName: 1, code: 1, courseCode: 1, subjectCode: 1, type: 1, isBlend: 1, blendTheorySlots: 1, blendLabSlots: 1, slotsTarget: 1, slotsMax: 1, slotsMin: 1 }),
    safeFindLean(M.Assignment, { classId: { $in: nonTargetIds } }),
    safeFindLean(M.ClassSubjectSet, { classId: { $in: nonTargetIds } })
  ]);
  const subjById = new Map(allSubjects.map(s => [String(s._id), s]));
  const cssByClass = new Map(allCss.map(cs => [String(cs.classId), cs]));
  const asgnByClass = new Map();
  for (const a of allAssignments) {
    const cid = String(a.classId || '');
    if (!cid) continue;
    if (!asgnByClass.has(cid)) asgnByClass.set(cid, []);
    asgnByClass.get(cid).push(a);
  }
  const out = {};
  for (const cid of nonTargetIds) {
    const map = new Map();
    const css = cssByClass.get(cid);
    if (css && Array.isArray(css.items)) {
      for (const item of css.items) {
        const sid = String(item.subjectId || '');
        const base = subjById.get(sid);
        if (!base) continue;
        map.set(sid, {
          ...base,
          id: sid,
          slotsTarget: Number(item.periodsPerWeek || base.slotsTarget || 0) || 0,
          slotsMax: Math.max(Number(base.slotsMax || 0), Number(item.periodsPerWeek || base.slotsTarget || 0))
        });
      }
    }
    for (const a of asgnByClass.get(cid) || []) {
      const sid = String(a.subjectId || '');
      const base = subjById.get(sid);
      if (!base) continue;
      const req = Number(a.periodsPerWeek || base.slotsTarget || 0) || 0;
      const prev = map.get(sid);
      if (!prev) {
        map.set(sid, {
          ...base,
          id: sid,
          slotsTarget: req,
          slotsMax: Math.max(Number(base.slotsMax || 0), req)
        });
      }
    }
    out[cid] = [...map.values()];
  }
  return out;
}

function normalizeSnapshotMaps(rawSnap, extraSubjectsByClass = {}) {
  const classes = Array.isArray(rawSnap?.classes) ? rawSnap.classes : [];
  const teachers = Array.isArray(rawSnap?.teachers) ? rawSnap.teachers : [];
  const halls = Array.isArray(rawSnap?.halls) ? rawSnap.halls : (Array.isArray(rawSnap?.rooms) ? rawSnap.rooms : []);
  const configs = (rawSnap && rawSnap.classConfigs && typeof rawSnap.classConfigs === 'object') ? rawSnap.classConfigs : {};

  const classesById = { ...(rawSnap?.classesById || {}) };
  const timingSetByClass = { ...(rawSnap?.timingSetByClass || {}) };
  for (const c of classes) {
    const cid = String(c._id || c.id || '');
    if (!cid) continue;
    if (!classesById[cid]) classesById[cid] = c;
    if (!timingSetByClass[cid]) timingSetByClass[cid] = c.timingSetCode || 'SET_1';
  }

  const teachersById = { ...(rawSnap?.teachersById || {}) };
  for (const t of teachers) {
    const tid = String(t._id || t.id || '');
    if (tid && !teachersById[tid]) teachersById[tid] = t;
  }

  const roomsById = { ...(rawSnap?.roomsById || {}) };
  for (const r of halls) {
    const rid = String(r._id || r.id || '');
    if (rid && !roomsById[rid]) roomsById[rid] = r;
  }

  const subjectsByClass = { ...extraSubjectsByClass, ...(rawSnap?.subjectsByClass || {}) };
  const staffLinksByClass = { ...(rawSnap?.staffLinksByClass || {}) };
  const gridsByClass = { ...(rawSnap?.gridsByClass || {}) };
  for (const [cid, cfg] of Object.entries(configs)) {
    if (!cfg || typeof cfg !== 'object') continue;
    if (cfg.timingSetCode) timingSetByClass[cid] = cfg.timingSetCode;
    if (Array.isArray(cfg.subjects) && !subjectsByClass[cid]) subjectsByClass[cid] = cfg.subjects;
    if (Array.isArray(cfg.staffLinks) && !staffLinksByClass[cid]) staffLinksByClass[cid] = cfg.staffLinks;
    if (Array.isArray(cfg.draftGrid) && !gridsByClass[cid]) gridsByClass[cid] = cfg.draftGrid;
  }

  return {
    ...rawSnap,
    classes,
    teachers,
    halls,
    rooms: halls,
    classesById,
    teachersById,
    roomsById,
    timingSetByClass,
    subjectsByClass,
    staffLinksByClass,
    gridsByClass
  };
}

function getClassWeeklyCapacity(ts, workingDays) {
  const periods = (ts && Array.isArray(ts.periods) ? ts.periods : []).filter(p => !p.isBreak);
  const perDay = periods.length || 8;
  return workingDays.length * perDay;
}

function resolveSlotTeacherIds(slot) {
  const ids = [];
  if (slot && slot.teacherId) ids.push(String(slot.teacherId));
  if (slot && Array.isArray(slot.coTeacherIds)) {
    for (const cid of slot.coTeacherIds) {
      if (cid) ids.push(String(cid));
    }
  }
  return [...new Set(ids)];
}

function resolveSlotRoomId(slot, cls) {
  if (!slot) return '';
  const explicit = slot.roomId || slot.hallId || '';
  if (explicit) return String(explicit);
  if (!slot.isLab && cls && (cls.roomId || cls.hallId)) {
    return String(cls.roomId || cls.hallId);
  }
  return '';
}

function isCombinedPair(slotA, slotB) {
  if (!slotA || !slotB) return false;
  if (slotA.combinedGroupId && slotB.combinedGroupId && String(slotA.combinedGroupId) === String(slotB.combinedGroupId)) {
    return true;
  }
  const sA = String(slotA.subjectId || slotA.subject || '');
  const sB = String(slotB.subjectId || slotB.subject || '');
  if (!sA || sA !== sB) return false;
  const combA = Array.isArray(slotA.combinedWith) ? slotA.combinedWith.map(String) : [];
  const combB = Array.isArray(slotB.combinedWith) ? slotB.combinedWith.map(String) : [];
  return combA.includes(String(slotB.classId)) || combB.includes(String(slotA.classId));
}

/**
 * Req #8: Builds a single faculty x day x interval and room x day x interval occupancy index.
 */
function buildOccupancyIndex(slots, timingSetByClass = {}, classesById = {}, timingSets = null) {
  if (Array.isArray(timingSets) && timingSets.length) {
    TTTime.applyTimingSets(timingSets);
  }
  const teacherByDay = new Map(); // teacherId -> Map<day, Entry[]>
  const roomByDay = new Map();    // roomId -> Map<day, Entry[]>
  const classDayPeriods = new Map(); // classId -> Map<day, Set<period>>
  const frozenTeacherIds = new Set();
  const frozenRoomIds = new Set();

  function addEntry(map, id, day, entry) {
    if (!id || !day) return;
    if (!map.has(id)) map.set(id, new Map());
    const dayMap = map.get(id);
    if (!dayMap.has(day)) dayMap.set(day, []);
    dayMap.get(day).push(entry);
  }

  for (const raw of slots || []) {
    if (!raw || !raw.day || !raw.period) continue;
    const cid = String(raw.classId || '');
    const cls = classesById[cid] || null;
    const tsCode = timingSetByClass[cid] || raw.timingSetCode || 'SET_1';
    const interval = TTTime.getSlotInterval({
      day: raw.day,
      period: Number(raw.period),
      span: Math.max(1, Number(raw.span || 1) || 1),
      timingSetCode: tsCode
    }, tsCode);

    const entry = {
      classId: cid,
      className: makeClassDisplayName(cls) || raw.className || cid,
      day: String(raw.day),
      period: Number(raw.period),
      span: interval.span,
      startMin: interval.startMin,
      endMin: interval.endMin,
      subjectId: raw.subjectId ? String(raw.subjectId) : String(raw.subject || ''),
      roomId: resolveSlotRoomId(raw, cls),
      slot: raw
    };

    if (cid) {
      if (!classDayPeriods.has(cid)) classDayPeriods.set(cid, new Map());
      const cDayMap = classDayPeriods.get(cid);
      if (!cDayMap.has(entry.day)) cDayMap.set(entry.day, new Set());
      const pSet = cDayMap.get(entry.day);
      for (let k = 0; k < entry.span; k++) pSet.add(entry.period + k);
    }

    for (const tid of resolveSlotTeacherIds(raw)) {
      frozenTeacherIds.add(tid);
      addEntry(teacherByDay, tid, entry.day, entry);
    }
    if (entry.roomId) {
      frozenRoomIds.add(entry.roomId);
      addEntry(roomByDay, entry.roomId, entry.day, entry);
    }
  }

  function hasOverlap(map, key, day, startMin, endMin, excludeClassId = null) {
    const byDay = map.get(String(key));
    if (!byDay) return null;
    const entries = byDay.get(String(day));
    if (!entries || !entries.length) return null;
    const targetInt = [startMin, endMin];
    for (const e of entries) {
      if (excludeClassId && e.classId === String(excludeClassId)) continue;
      if (TTTime.overlaps(targetInt, [e.startMin, e.endMin])) {
        return e;
      }
    }
    return null;
  }

  return {
    teacherByDay,
    roomByDay,
    classDayPeriods,
    frozenTeacherIds,
    frozenRoomIds,
    isTeacherBusy(teacherId, day, startMin, endMin, excludeClassId = null) {
      return hasOverlap(teacherByDay, teacherId, day, startMin, endMin, excludeClassId);
    },
    isRoomBusy(roomId, day, startMin, endMin, excludeClassId = null) {
      return hasOverlap(roomByDay, roomId, day, startMin, endMin, excludeClassId);
    },
    isClassPeriodBusy(classId, day, period) {
      const cMap = classDayPeriods.get(String(classId));
      const pSet = cMap ? cMap.get(String(day)) : null;
      return Boolean(pSet && pSet.has(Number(period)));
    }
  };
}

function detectIndexClashes(entriesByResourceDay, getResourceLabel, teachersById, roomsById, isTeacherMode, workingDaysSet) {
  const clashes = [];
  const seen = new Set();
  for (const [resId, dayMap] of entriesByResourceDay.entries()) {
    for (const [day, list] of dayMap.entries()) {
      if (day === 'Saturday' && !workingDaysSet.has('Saturday')) continue;
      if (list.length < 2) continue;
      const sorted = [...list].sort((a, b) => a.startMin - b.startMin || a.classId.localeCompare(b.classId));
      for (let i = 0; i < sorted.length; i++) {
        const a = sorted[i];
        for (let j = i + 1; j < sorted.length; j++) {
          const b = sorted[j];
          if (b.startMin >= a.endMin) break;
          if (a.classId === b.classId) continue;
          if (isCombinedPair(a.slot, b.slot)) continue;
          const pair = a.classId < b.classId ? `${a.classId}|${b.classId}` : `${b.classId}|${a.classId}`;
          const periodKey = Math.max(a.period, b.period);
          const dedupKey = `${resId}|${day}|${pair}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          const label = getResourceLabel(resId, a.slot, b.slot, teachersById, roomsById);
          const shortDay = day.slice(0, 3);
          const classAName = a.className;
          const classBName = b.className;
          const msg = isTeacherMode
            ? `${label}, ${shortDay} · Period ${periodKey} is scheduled in ${classAName} and ${classBName}.`
            : `${label}, ${shortDay} · Period ${periodKey} is held by ${classAName} and ${classBName}.`;
          clashes.push({
            type: isTeacherMode ? 'faculty_clash' : 'room_clash',
            resourceId: resId,
            resourceName: label,
            day,
            period: periodKey,
            classAId: a.classId,
            classAName,
            classBId: b.classId,
            classBName,
            message: msg
          });
        }
      }
    }
  }
  return clashes;
}

function getSlotSubjectPeriodRequirement(subj, slot) {
  if (!subj) return 0;
  if (subj.isBlend) {
    const t = Number(subj.blendTheorySlots) || 0;
    const l = Number(subj.blendLabSlots) || 0;
    if (t + l > 0) return t + l;
  }
  return Number(subj.slotsTarget || subj.slotsMax || subj.slotsMin || 0) || 0;
}

function computeTargetCurriculumRequirements(snap, workingDays, pinnedTargetSlots) {
  const teacherTargetNeed = new Map();
  const teacherPinnedFixed = new Map();
  const subjectStats = new Map(); // subjectId -> { subjectId, name, shortName, need, fixed }
  const classStats = new Map();   // classId -> { classId, className, need, fixed, items: [] }
  const targetTeacherIds = new Set();
  const targetRoomIds = new Set();
  const workingDaysSet = new Set(workingDays);

  for (const cidRaw of snap.targetClassIds || []) {
    const cid = String(cidRaw);
    const cls = snap.classesById[cid] || {};
    const className = makeClassDisplayName(cls);
    const subjs = snap.subjectsByClass[cid] || [];
    const links = snap.staffLinksByClass[cid] || [];
    if (cls.roomId || cls.hallId) targetRoomIds.add(String(cls.roomId || cls.hallId));

    const linksBySubjPart = new Map();
    for (const l of links) {
      if (!l || !l.subjectId) continue;
      if (l.teacherId) targetTeacherIds.add(String(l.teacherId));
      if (l.roomId) targetRoomIds.add(String(l.roomId));
      const pKey = `${String(l.subjectId)}|${l.part || 'theory'}`;
      if (!linksBySubjPart.has(pKey)) linksBySubjPart.set(pKey, []);
      linksBySubjPart.get(pKey).push(l);
    }

    let classNeed = 0;
    const classItems = [];

    for (const s of subjs) {
      const sid = String(s.id || s._id);
      const label = String(s.shortForm || s.shortName || s.code || s.name || sid);
      const fullName = String(s.name || label);
      const pushNeed = (part, hrs, isLab, blockLen) => {
        if (hrs <= 0) return;
        classNeed += hrs;
        if (!subjectStats.has(sid)) {
          subjectStats.set(sid, { subjectId: sid, name: fullName, shortName: label, need: 0, fixed: 0 });
        }
        subjectStats.get(sid).need += hrs;

        const matchingLinks = linksBySubjPart.get(`${sid}|${part}`)
          || links.filter(l => String(l.subjectId) === sid);
        const teacherIds = [...new Set(matchingLinks.map(l => String(l.teacherId || '')).filter(Boolean))];
        for (const tid of teacherIds) {
          targetTeacherIds.add(tid);
          teacherTargetNeed.set(tid, (teacherTargetNeed.get(tid) || 0) + hrs);
        }
        const preferredRoomIds = [...new Set(matchingLinks.map(l => String(l.roomId || '')).filter(Boolean))];
        classItems.push({
          classId: cid,
          className,
          subjectId: sid,
          subjectName: label,
          part,
          isLab,
          blockLength: blockLen,
          need: hrs,
          teacherIds,
          preferredRoomIds
        });
      };

      if (s.isBlend) {
        const tHrs = Number(s.blendTheorySlots) || 0;
        const lHrs = Number(s.blendLabSlots) || 0;
        const labLen = Math.max(2, Number(s.blockLength) || 3);
        pushNeed('theory', tHrs, false, 1);
        pushNeed('lab', lHrs, true, labLen);
      } else {
        const isLab = s.type === 'Lab' || (Number(s.blockLength) || 1) >= 2;
        const hrs = Number(s.slotsTarget || s.slotsMin || 0) || 0;
        const len = isLab ? Math.max(2, Number(s.blockLength) || 3) : 1;
        pushNeed(isLab ? 'lab' : 'theory', hrs, isLab, len);
      }
    }

    classStats.set(cid, { classId: cid, className, need: classNeed, fixed: 0, items: classItems });
  }

  for (const slot of pinnedTargetSlots) {
    if (!workingDaysSet.has(slot.day)) continue;
    const cid = String(slot.classId);
    const span = Math.max(1, Number(slot.span || 1) || 1);
    if (classStats.has(cid)) {
      classStats.get(cid).fixed += span;
    }
    const sid = String(slot.subjectId || '');
    if (sid && subjectStats.has(sid)) {
      subjectStats.get(sid).fixed += span;
    }
    const cls = snap.classesById[cid] || null;
    const rid = resolveSlotRoomId(slot, cls);
    if (rid) targetRoomIds.add(rid);
    for (const tid of resolveSlotTeacherIds(slot)) {
      targetTeacherIds.add(tid);
      teacherPinnedFixed.set(tid, (teacherPinnedFixed.get(tid) || 0) + span);
    }
  }

  return {
    teacherTargetNeed,
    teacherPinnedFixed,
    subjectStats,
    classStats,
    targetTeacherIds,
    targetRoomIds
  };
}

function checkConsecutiveAndCapacityFeasibility(snap, index, workingDays, pinnedTargetSlots, targetReq, accountTeacherFixed, extraBlockers = [], extraWarnings = []) {
  const blockers = [...extraBlockers];
  const warnings = [...extraWarnings];
  const labRooms = (snap.rooms || []).filter(r => String(r.type || '').toLowerCase() === 'lab');
  const anyLabRoomIds = labRooms.map(r => String(r._id || r.id));

  // Pre-count pinned periods per (classId, subjectId, part) to know exact remaining items
  const pinnedPeriodsByKey = new Map();
  for (const ps of pinnedTargetSlots) {
    if (!workingDays.includes(ps.day)) continue;
    const part = ps.isLab ? 'lab' : 'theory';
    const k = `${ps.classId}|${ps.subjectId}|${part}`;
    pinnedPeriodsByKey.set(k, (pinnedPeriodsByKey.get(k) || 0) + Math.max(1, Number(ps.span || 1) || 1));
  }

  for (const [cid, cStat] of targetReq.classStats.entries()) {
    const cls = snap.classesById[cid] || {};
    const tsCode = snap.timingSetByClass[cid] || 'SET_1';
    const ts = TTTime.getTimingSet(tsCode) || (snap.timingSets || []).find(t => t.code === tsCode) || { periods: [] };
    const periods = (ts.periods || []).filter(p => !p.isBreak).map(p => Number(p.periodNumber || p.number)).filter(Boolean);
    const periodList = periods.length ? periods : [1, 2, 3, 4, 5, 6, 7, 8];

    // 1. Total free class slots vs remaining periods
    let freeClassSlots = 0;
    for (const day of workingDays) {
      for (const p of periodList) {
        if (!index.isClassPeriodBusy(cid, day, p)) freeClassSlots += 1;
      }
    }
    const remClassPeriods = Math.max(0, cStat.need - cStat.fixed);
    if (remClassPeriods > freeClassSlots) {
      blockers.push({
        code: 'CAPACITY_SHORTAGE',
        classId: cid,
        className: cStat.className,
        message: `${cStat.className} needs ${remClassPeriods} more periods, but only ${freeClassSlots} open slots remain.`
      });
    }

    // 2. Consecutive lab block feasibility against frozen occupancy index
    for (const item of cStat.items) {
      if (!item.isLab || item.blockLength < 2) continue;
      const pinnedAlready = pinnedPeriodsByKey.get(`${cid}|${item.subjectId}|${item.part}`) || 0;
      const remainingHrs = Math.max(0, item.need - pinnedAlready);
      const sessionsNeeded = Math.ceil(remainingHrs / item.blockLength);
      if (sessionsNeeded <= 0) continue;

      let totalCandidateWindows = 0;
      let freeWindows = 0;
      const blockedByTeacherCount = new Map();
      let blockedByRoomCount = 0;
      let blockedByClassPinCount = 0;

      for (const day of workingDays) {
        for (const p of periodList) {
          const kind = item.blockLength >= 3 ? 'lab' : 'double';
          if (!TTTime.isAllowedBlock(tsCode, kind, p, item.blockLength)) continue;
          if (!periodList.includes(p + item.blockLength - 1)) continue;
          totalCandidateWindows += 1;

          // Check class pinned occupancy across span
          let classBusy = false;
          for (let k = 0; k < item.blockLength; k++) {
            if (index.isClassPeriodBusy(cid, day, p + k)) {
              classBusy = true;
              break;
            }
          }
          if (classBusy) {
            blockedByClassPinCount += 1;
            continue;
          }

          const spanInt = TTTime.getSlotInterval({ day, period: p, span: item.blockLength, timingSetCode: tsCode }, tsCode);

          // Check assigned teachers across span on single occupancy index
          let blockingTeacher = null;
          for (const tid of item.teacherIds) {
            if (index.isTeacherBusy(tid, day, spanInt.startMin, spanInt.endMin)) {
              blockingTeacher = tid;
              blockedByTeacherCount.set(tid, (blockedByTeacherCount.get(tid) || 0) + 1);
            }
          }
          if (blockingTeacher) continue;

          // Check at least one eligible lab room is free across span
          const candidateRooms = item.preferredRoomIds.length ? item.preferredRoomIds : anyLabRoomIds;
          if (candidateRooms.length > 0) {
            const hasFreeRoom = candidateRooms.some(rid => !index.isRoomBusy(rid, day, spanInt.startMin, spanInt.endMin));
            if (!hasFreeRoom) {
              blockedByRoomCount += 1;
              continue;
            }
          }

          freeWindows += 1;
        }
      }

      if (freeWindows < sessionsNeeded) {
        let reason = `${cStat.className} ${item.subjectName} needs ${item.blockLength} consecutive periods`;
        if (blockedByTeacherCount.size > 0) {
          const [[topTid, topCount]] = [...blockedByTeacherCount.entries()].sort((a, b) => b[1] - a[1]);
          const tName = snap.teachersById[topTid]?.fullName || snap.teachersById[topTid]?.name || 'Assigned faculty';
          if (freeWindows === 0 && topCount >= totalCandidateWindows - blockedByClassPinCount) {
            reason += `, but ${tName} is fixed in every available slot.`;
          } else {
            reason += `, and ${tName} is fixed in ${topCount} of ${totalCandidateWindows} candidate windows (${freeWindows} open).`;
          }
        } else if (blockedByRoomCount > 0) {
          reason += `, but lab rooms are locked in ${blockedByRoomCount} candidate windows.`;
        } else {
          reason += `, but only ${freeWindows} free window(s) remain (need ${sessionsNeeded}).`;
        }
        blockers.push({
          code: 'LAB_WINDOW_BLOCKED',
          classId: cid,
          className: cStat.className,
          subjectId: item.subjectId,
          message: reason
        });
      }
    }

    // 3. Per-teacher mutual free slot check in this class
    const teacherNeedInClass = new Map();
    for (const item of cStat.items) {
      if (item.isLab) continue;
      const pinnedAlready = pinnedPeriodsByKey.get(`${cid}|${item.subjectId}|${item.part}`) || 0;
      const rem = Math.max(0, item.need - pinnedAlready);
      if (rem <= 0) continue;
      for (const tid of item.teacherIds) {
        teacherNeedInClass.set(tid, (teacherNeedInClass.get(tid) || 0) + rem);
      }
    }
    for (const [tid, needInClass] of teacherNeedInClass.entries()) {
      let mutualFree = 0;
      for (const day of workingDays) {
        for (const p of periodList) {
          if (index.isClassPeriodBusy(cid, day, p)) continue;
          const pInt = TTTime.getSlotInterval({ day, period: p, span: 1, timingSetCode: tsCode }, tsCode);
          if (!index.isTeacherBusy(tid, day, pInt.startMin, pInt.endMin)) mutualFree += 1;
        }
      }
      if (mutualFree < needInClass) {
        const tName = snap.teachersById[tid]?.fullName || snap.teachersById[tid]?.name || 'Faculty';
        blockers.push({
          code: 'FACULTY_NO_MUTUAL_SLOTS',
          classId: cid,
          className: cStat.className,
          teacherId: tid,
          message: `${cStat.className} needs ${needInClass} theory periods from ${tName}, but only ${mutualFree} mutually free slots remain.`
        });
      }
    }
  }

  // 4. Total remaining faculty hours vs weekly available periods across working days
  for (const [tid, tNeed] of targetReq.teacherTargetNeed.entries()) {
    const pinnedFixed = targetReq.teacherPinnedFixed.get(tid) || 0;
    const remNeed = Math.max(0, tNeed - pinnedFixed);
    if (remNeed <= 0) continue;
    const acctFixed = accountTeacherFixed.get(tid) || 0;
    const totalPerWeekCap = workingDays.length * 8;
    const approxFree = Math.max(0, totalPerWeekCap - acctFixed - pinnedFixed);
    if (remNeed > approxFree && !blockers.some(b => b.teacherId === tid)) {
      const tName = snap.teachersById[tid]?.fullName || snap.teachersById[tid]?.name || 'Faculty';
      warnings.push({
        code: 'FACULTY_TIGHT_CAPACITY',
        teacherId: tid,
        message: `${tName} needs ${remNeed} remaining periods with ~${approxFree} free weekly periods.`
      });
    }
  }

  return { blockers, warnings };
}

/**
 * Verifies a pre-built snapshot directly (used on POST /api/autogen/runs hard gate).
 */
async function verifySnapshotForRun(rawSnap, { conditions = [] } = {}) {
  const targetSet = new Set(((rawSnap && rawSnap.targetClassIds) || []).map(String));
  const extraSubjs = await loadNonTargetSubjectRequirements((rawSnap && rawSnap.classes) || [], targetSet);
  const snap = normalizeSnapshotMaps(rawSnap, extraSubjs);
  const workingDays = getWorkingDays(snap.saturdayMode);
  const workingDaysSet = new Set(workingDays);

  const accountedSlots = [];
  const pinnedTargetSlots = [];
  for (const s of snap.productionSlots || []) {
    accountedSlots.push(s);
  }
  for (const cid of targetSet) {
    const gSlots = snap.gridsByClass[cid] || [];
    for (const s of gSlots) {
      if (s && (s.pinned || s.isPinned)) pinnedTargetSlots.push({ ...s, classId: cid });
    }
  }

  const allFrozenSlots = [...accountedSlots, ...pinnedTargetSlots];
  const index = buildOccupancyIndex(allFrozenSlots, snap.timingSetByClass, snap.classesById, snap.timingSets);

  const facultyClashes = detectIndexClashes(
    index.teacherByDay,
    (tid, sA, sB, tMap) => tMap[tid]?.fullName || tMap[tid]?.name || sA.teacher || sB.teacher || 'Faculty',
    snap.teachersById,
    snap.roomsById,
    true,
    workingDaysSet
  );
  const roomClashes = detectIndexClashes(
    index.roomByDay,
    (rid, sA, sB, _t, rMap) => rMap[rid]?.hallNo || rMap[rid]?.roomNo || rMap[rid]?.name || sA.room || sB.room || 'Room',
    snap.teachersById,
    snap.roomsById,
    false,
    workingDaysSet
  );

  const missingAssignments = [];
  const overPlacedSubjects = [];
  const placedCountByClassSubj = new Map();
  const accountTeacherFixed = new Map();

  for (const slot of accountedSlots) {
    const cid = String(slot.classId || '');
    const cls = snap.classesById[cid] || {};
    const className = makeClassDisplayName(cls);
    const isActivity = Boolean(slot.activityId || slot.kind === 'activity' || slot.type === 'Special');
    if (!isActivity && (slot.subjectId || slot.subject)) {
      if (!slot.teacherId && !String(slot.teacher || '').trim()) {
        missingAssignments.push({
          type: 'missing_faculty',
          classId: cid,
          className,
          day: slot.day,
          period: slot.period,
          message: `${className} (${slot.day.slice(0, 3)} · P${slot.period}) has no faculty assigned.`
        });
      }
      if (!resolveSlotRoomId(slot, cls) && !String(slot.room || slot.hallNo || '').trim()) {
        missingAssignments.push({
          type: 'missing_room',
          classId: cid,
          className,
          day: slot.day,
          period: slot.period,
          message: `${className} (${slot.day.slice(0, 3)} · P${slot.period}) has no room assigned.`
        });
      }
    }
    if (workingDaysSet.has(slot.day)) {
      const span = Math.max(1, Number(slot.span || 1) || 1);
      if (slot.subjectId) {
        const key = `${cid}|${slot.subjectId}`;
        placedCountByClassSubj.set(key, (placedCountByClassSubj.get(key) || 0) + span);
      }
      for (const tid of resolveSlotTeacherIds(slot)) {
        accountTeacherFixed.set(tid, (accountTeacherFixed.get(tid) || 0) + span);
      }
    }
  }

  for (const cidRaw of snap.referenceClassIds || []) {
    const cid = String(cidRaw);
    if (targetSet.has(cid)) continue;
    const cls = snap.classesById[cid] || {};
    const className = makeClassDisplayName(cls);
    for (const s of snap.subjectsByClass[cid] || []) {
      const sid = String(s.id || s._id);
      const req = getSlotSubjectPeriodRequirement(s);
      const placed = placedCountByClassSubj.get(`${cid}|${sid}`) || 0;
      if (req > 0 && placed > req) {
        const label = s.shortForm || s.code || s.name || sid;
        overPlacedSubjects.push({
          type: 'over_placed',
          classId: cid,
          className,
          subjectId: sid,
          subjectName: label,
          placed,
          required: req,
          message: `${className} · ${label} placed ${placed} periods (required ${req}).`
        });
      }
    }
  }

  const verificationErrorCount =
    facultyClashes.length + roomClashes.length + missingAssignments.length + overPlacedSubjects.length;

  const targetReq = computeTargetCurriculumRequirements(snap, workingDays, pinnedTargetSlots);
  const policy = conditionsSvc.buildConditionPolicy(conditions, snap.enabledRules || null);
  const cert = certifySvc.checkFeasibility(snap, policy);

  let feasibility = { ran: false, ok: false, blockers: [], warnings: [] };
  if (verificationErrorCount === 0) {
    const diag = checkConsecutiveAndCapacityFeasibility(
      snap,
      index,
      workingDays,
      pinnedTargetSlots,
      targetReq,
      accountTeacherFixed,
      cert.blockers || [],
      cert.warnings || []
    );
    feasibility = {
      ran: true,
      ok: diag.blockers.length === 0,
      blockers: diag.blockers,
      warnings: diag.warnings
    };
  }

  return {
    verification: {
      errorCount: verificationErrorCount,
      facultyClashes,
      roomClashes,
      missingAssignments,
      overPlacedSubjects
    },
    feasibility
  };
}

/**
 * Full pre-run modal payload for POST /api/autogen/verify-matrices.
 */
async function verifyMatricesForWorkspace(params = {}) {
  const {
    workspaceId,
    scope = 'batch',
    targetClassId = null,
    targetClassIds: explicitTargetClassIds = null,
    accountedClassIds = null,
    skippedClassIds = null,
    saturdayMode = 'Mode 1',
    conditions = []
  } = params;

  const [rawSnapAll, preview, deptsRaw] = await Promise.all([
    snapshotSvc.buildWorkspaceSnapshot({
      workspaceId,
      scope,
      targetClassId,
      targetClassIds: Array.isArray(explicitTargetClassIds) && explicitTargetClassIds.length ? explicitTargetClassIds : null,
      referenceClassIds: null,
      saturdayMode
    }),
    snapshotSvc.getReferenceClassesPreview(workspaceId),
    ttAccess.isModelQueryable(M.Department, 'find') ? M.Department.find({}, { name: 1, code: 1 }).lean() : []
  ]);

  const targetSet = new Set((rawSnapAll.targetClassIds || []).map(String));
  const extraNonTargetSubjs = await loadNonTargetSubjectRequirements(rawSnapAll.classes || [], targetSet);
  const snapAll = normalizeSnapshotMaps(rawSnapAll, extraNonTargetSubjs);

  const deptById = new Map();
  for (const d of deptsRaw || []) {
    deptById.set(String(d._id), { id: String(d._id), name: d.name || d.code || 'Department', code: d.code || '' });
  }
  for (const c of (preview && preview.classes) || []) {
    if (c.deptId && !deptById.has(String(c.deptId))) {
      deptById.set(String(c.deptId), { id: String(c.deptId), name: c.deptName || 'Department', code: '' });
    }
  }

  const workingDays = getWorkingDays(snapAll.saturdayMode || saturdayMode);
  const workingDaysSet = new Set(workingDays);

  // Group all non-target slots from Production / sibling snapshot by classId
  const slotsByNonTargetClass = new Map();
  for (const s of snapAll.productionSlots || []) {
    const cid = String(s.classId || '');
    if (!cid || targetSet.has(cid)) continue;
    if (!slotsByNonTargetClass.has(cid)) slotsByNonTargetClass.set(cid, []);
    slotsByNonTargetClass.get(cid).push(s);
  }

  const previewByClassId = new Map(((preview && preview.classes) || []).map(c => [String(c.classId), c]));
  const explicitSkippedSet = Array.isArray(skippedClassIds) ? new Set(skippedClassIds.map(String)) : null;
  const explicitAccountedSet = Array.isArray(accountedClassIds) ? new Set(accountedClassIds.map(String)) : null;

  const nonTargetEntries = [];
  for (const cls of snapAll.classes || []) {
    const cid = String(cls._id || cls.id);
    if (targetSet.has(cid)) continue;
    const pMeta = previewByClassId.get(cid) || {};
    const classSlots = slotsByNonTargetClass.get(cid) || [];
    const filledPeriods = classSlots.reduce((sum, s) => {
      if (!workingDaysSet.has(s.day)) return sum;
      return sum + Math.max(1, Number(s.span || 1) || 1);
    }, 0);
    const hasMatrix = classSlots.length > 0 || Boolean(pMeta.hasMatrix);

    const tsCode = snapAll.timingSetByClass[cid] || 'SET_1';
    const ts = TTTime.getTimingSet(tsCode) || (snapAll.timingSets || []).find(t => t.code === tsCode);
    const capacity = getClassWeeklyCapacity(ts, workingDays);

    let mode;
    if (explicitSkippedSet && explicitSkippedSet.has(cid)) {
      mode = 'skip';
    } else if (explicitAccountedSet !== null) {
      mode = explicitAccountedSet.has(cid) ? 'account' : 'skip';
    } else {
      // Req #1: Default every non-empty Production/source class to Account
      mode = hasMatrix ? 'account' : 'skip';
    }

    const did = String(cls.deptId || cls.departmentId || pMeta.deptId || 'other');
    const dMeta = deptById.get(did) || { id: did, name: pMeta.deptName || 'Other Department', code: '' };

    nonTargetEntries.push({
      classId: cid,
      className: makeClassDisplayName(cls),
      deptId: did,
      deptName: dMeta.name,
      deptCode: dMeta.code,
      source: pMeta.source || (classSlots.length ? 'Production' : 'None'),
      headTrackId: pMeta.headTrackId || '',
      filled: filledPeriods,
      capacity,
      hasMatrix,
      mode,
      slots: classSlots
    });
  }

  // Target pinned slots remain frozen regardless of non-target toggles (Req #6)
  const pinnedTargetSlots = [];
  for (const cid of targetSet) {
    for (const s of snapAll.gridsByClass[cid] || []) {
      if (s && (s.pinned || s.isPinned)) pinnedTargetSlots.push({ ...s, classId: cid });
    }
  }

  const accountedSlots = [];
  const accountedClassIdsFinal = [];
  for (const entry of nonTargetEntries) {
    if (entry.mode === 'account') {
      accountedClassIdsFinal.push(entry.classId);
      for (const s of entry.slots) accountedSlots.push(s);
    }
  }

  // Req #8: Single occupancy index built once for accounted classes + target pins
  const allFrozenSlots = [...accountedSlots, ...pinnedTargetSlots];
  const index = buildOccupancyIndex(allFrozenSlots, snapAll.timingSetByClass, snapAll.classesById, snapAll.timingSets);

  // Req #2: 4 Hard Verification Checks
  const facultyClashes = detectIndexClashes(
    index.teacherByDay,
    (tid, sA, sB, tMap) => tMap[tid]?.fullName || tMap[tid]?.name || sA.teacher || sB.teacher || 'Faculty',
    snapAll.teachersById,
    snapAll.roomsById,
    true,
    workingDaysSet
  );
  const roomClashes = detectIndexClashes(
    index.roomByDay,
    (rid, sA, sB, _t, rMap) => rMap[rid]?.hallNo || rMap[rid]?.roomNo || rMap[rid]?.name || sA.room || sB.room || 'Room',
    snapAll.teachersById,
    snapAll.roomsById,
    false,
    workingDaysSet
  );

  const missingAssignments = [];
  const overPlacedSubjects = [];
  const placedCountByClassSubj = new Map();
  const accountTeacherFixed = new Map();

  for (const entry of nonTargetEntries) {
    if (entry.mode !== 'account') continue;
    const cls = snapAll.classesById[entry.classId] || {};
    for (const slot of entry.slots) {
      const isActivity = Boolean(slot.activityId || slot.kind === 'activity' || slot.type === 'Special');
      if (!isActivity && (slot.subjectId || slot.subject)) {
        if (!slot.teacherId && !String(slot.teacher || '').trim()) {
          missingAssignments.push({
            type: 'missing_faculty',
            classId: entry.classId,
            className: entry.className,
            day: slot.day,
            period: slot.period,
            message: `${entry.className} (${String(slot.day).slice(0, 3)} · P${slot.period}) has no faculty assigned.`
          });
        }
        if (!resolveSlotRoomId(slot, cls) && !String(slot.room || slot.hallNo || '').trim()) {
          missingAssignments.push({
            type: 'missing_room',
            classId: entry.classId,
            className: entry.className,
            day: slot.day,
            period: slot.period,
            message: `${entry.className} (${String(slot.day).slice(0, 3)} · P${slot.period}) has no room assigned.`
          });
        }
      }
      if (workingDaysSet.has(slot.day)) {
        const span = Math.max(1, Number(slot.span || 1) || 1);
        if (slot.subjectId) {
          const k = `${entry.classId}|${slot.subjectId}`;
          placedCountByClassSubj.set(k, (placedCountByClassSubj.get(k) || 0) + span);
        }
        for (const tid of resolveSlotTeacherIds(slot)) {
          accountTeacherFixed.set(tid, (accountTeacherFixed.get(tid) || 0) + span);
        }
      }
    }

    for (const s of snapAll.subjectsByClass[entry.classId] || []) {
      const sid = String(s.id || s._id);
      const req = getSlotSubjectPeriodRequirement(s);
      const placed = placedCountByClassSubj.get(`${entry.classId}|${sid}`) || 0;
      if (req > 0 && placed > req) {
        const label = s.shortForm || s.code || s.name || sid;
        overPlacedSubjects.push({
          type: 'over_placed',
          classId: entry.classId,
          className: entry.className,
          subjectId: sid,
          subjectName: label,
          placed,
          required: req,
          message: `${entry.className} · ${label} placed ${placed} periods (required ${req}).`
        });
      }
    }
  }

  // Req #3: Target curriculum & remaining workload
  const targetReq = computeTargetCurriculumRequirements(snapAll, workingDays, pinnedTargetSlots);

  // Req #1: Warn when a Skipped non-empty class shares faculty or rooms with target classes
  const skippedSharedWarnings = [];
  const skippedSharedByClass = new Map();
  for (const entry of nonTargetEntries) {
    if (entry.mode !== 'skip' || !entry.hasMatrix) continue;
    const sharedFaculty = new Set();
    const sharedRooms = new Set();
    const cls = snapAll.classesById[entry.classId] || {};
    for (const slot of entry.slots) {
      for (const tid of resolveSlotTeacherIds(slot)) {
        if (targetReq.targetTeacherIds.has(tid)) sharedFaculty.add(tid);
      }
      const rid = resolveSlotRoomId(slot, cls);
      if (rid && targetReq.targetRoomIds.has(rid)) sharedRooms.add(rid);
    }
    if (sharedFaculty.size > 0 || sharedRooms.size > 0) {
      const parts = [];
      if (sharedFaculty.size > 0) parts.push(`${sharedFaculty.size} faculty`);
      if (sharedRooms.size > 0) parts.push(`${sharedRooms.size} room${sharedRooms.size === 1 ? '' : 's'}`);
      const warn = {
        classId: entry.classId,
        className: entry.className,
        sharedFacultyCount: sharedFaculty.size,
        sharedRoomCount: sharedRooms.size,
        message: `${entry.className} shares ${parts.join(' and ')} with the classes being generated.`
      };
      skippedSharedWarnings.push(warn);
      skippedSharedByClass.set(entry.classId, warn);
    }
  }

  // Map per-class status badges & group by department
  const facultyClashClasses = new Set();
  for (const c of facultyClashes) {
    facultyClashClasses.add(c.classAId);
    facultyClashClasses.add(c.classBId);
  }
  const roomClashClasses = new Set();
  for (const c of roomClashes) {
    roomClashClasses.add(c.classAId);
    roomClashClasses.add(c.classBId);
  }
  const missingClasses = new Set(missingAssignments.map(m => m.classId));
  const overPlacedClasses = new Set(overPlacedSubjects.map(o => o.classId));

  const deptGroupsMap = new Map();
  const wsDeptStr = String(snapAll.deptId || '');
  for (const entry of nonTargetEntries) {
    let status = 'verified';
    if (entry.mode === 'skip') {
      status = entry.hasMatrix ? (skippedSharedByClass.has(entry.classId) ? 'skipped_shared' : 'skipped') : 'empty';
    } else if (roomClashClasses.has(entry.classId)) {
      status = 'room_clash';
    } else if (facultyClashClasses.has(entry.classId)) {
      status = 'faculty_clash';
    } else if (missingClasses.has(entry.classId)) {
      status = 'missing';
    } else if (overPlacedClasses.has(entry.classId)) {
      status = 'overplaced';
    } else if (!entry.hasMatrix) {
      status = 'empty';
    }

    if (!deptGroupsMap.has(entry.deptId)) {
      deptGroupsMap.set(entry.deptId, {
        deptId: entry.deptId,
        deptName: entry.deptName,
        deptCode: entry.deptCode,
        isWorkspaceDept: Boolean(wsDeptStr && entry.deptId === wsDeptStr),
        totalClasses: 0,
        matrixClasses: 0,
        accountedCount: 0,
        skippedCount: 0,
        errorCount: 0,
        warningCount: 0,
        classes: []
      });
    }
    const g = deptGroupsMap.get(entry.deptId);
    g.totalClasses += 1;
    if (entry.hasMatrix) g.matrixClasses += 1;
    if (entry.mode === 'account') g.accountedCount += 1;
    else if (entry.hasMatrix) g.skippedCount += 1;
    if (['room_clash', 'faculty_clash', 'missing', 'overplaced'].includes(status)) g.errorCount += 1;
    if (status === 'skipped_shared') g.warningCount += 1;

    g.classes.push({
      classId: entry.classId,
      className: entry.className,
      deptId: entry.deptId,
      deptName: entry.deptName,
      deptCode: entry.deptCode,
      filled: entry.filled,
      capacity: entry.capacity,
      source: entry.source,
      headTrackId: entry.headTrackId,
      hasMatrix: entry.hasMatrix,
      mode: entry.mode,
      status
    });
  }

  const departments = [...deptGroupsMap.values()].sort((a, b) => {
    if (a.isWorkspaceDept !== b.isWorkspaceDept) return a.isWorkspaceDept ? -1 : 1;
    return a.deptName.localeCompare(b.deptName);
  });
  for (const d of departments) {
    d.classes.sort((a, b) => a.className.localeCompare(b.className));
  }

  // Remaining workload views: Faculty, Subjects, Classes
  const byFaculty = [];
  for (const tid of targetReq.targetTeacherIds) {
    const tDoc = snapAll.teachersById[tid] || {};
    const tTarget = targetReq.teacherTargetNeed.get(tid) || 0;
    const tAcct = accountTeacherFixed.get(tid) || 0;
    const tPinned = targetReq.teacherPinnedFixed.get(tid) || 0;
    const need = tAcct + tTarget;
    const fixed = tAcct + tPinned;
    const toPlace = Math.max(0, need - fixed);
    if (need === 0 && fixed === 0) continue;
    byFaculty.push({
      teacherId: tid,
      name: tDoc.fullName || tDoc.name || 'Faculty',
      need,
      fixed,
      toPlace
    });
  }
  byFaculty.sort((a, b) => (b.toPlace - a.toPlace) || (b.need - a.need) || a.name.localeCompare(b.name));

  const bySubject = [...targetReq.subjectStats.values()].map(s => ({
    ...s,
    toPlace: Math.max(0, s.need - s.fixed)
  })).sort((a, b) => (b.toPlace - a.toPlace) || a.shortName.localeCompare(b.shortName));

  const byClass = [...targetReq.classStats.values()].map(c => ({
    classId: c.classId,
    className: c.className,
    need: c.need,
    fixed: c.fixed,
    toPlace: Math.max(0, c.need - c.fixed)
  })).sort((a, b) => a.className.localeCompare(b.className));

  const verificationErrorCount =
    facultyClashes.length + roomClashes.length + missingAssignments.length + overPlacedSubjects.length;
  const verificationWarningCount = skippedSharedWarnings.length;

  // Req #4: Feasibility check (only runs once hard verification passes)
  let feasibility = { ran: false, ok: false, blockers: [], warnings: [] };
  if (verificationErrorCount === 0) {
    const policy = conditionsSvc.buildConditionPolicy(conditions, snapAll.enabledRules || null);
    // Build a scoped snapshot with only the accounted referenceClassIds for certifySvc
    const scopedSnap = {
      ...snapAll,
      referenceClassIds: accountedClassIdsFinal,
      productionSlots: accountedSlots
    };
    const cert = certifySvc.checkFeasibility(scopedSnap, policy);
    const diag = checkConsecutiveAndCapacityFeasibility(
      scopedSnap,
      index,
      workingDays,
      pinnedTargetSlots,
      targetReq,
      accountTeacherFixed,
      cert.blockers || [],
      cert.warnings || []
    );
    feasibility = {
      ran: true,
      ok: diag.blockers.length === 0,
      blockers: diag.blockers,
      warnings: diag.warnings
    };
  }

  const selectedClasses = [...targetSet].map(cid => ({
    classId: cid,
    className: makeClassDisplayName(snapAll.classesById[cid])
  }));
  const withMatrixCount = nonTargetEntries.filter(e => e.hasMatrix).length;
  const totalNonTarget = nonTargetEntries.length;

  return {
    selectedClasses,
    accountedClassIds: accountedClassIdsFinal,
    summary: {
      accountedCount: accountedClassIdsFinal.length,
      totalClasses: withMatrixCount > 0 ? withMatrixCount : totalNonTarget,
      totalWithEmpty: totalNonTarget,
      frozenFacultyCount: index.frozenTeacherIds.size,
      frozenRoomCount: index.frozenRoomIds.size,
      pinnedTargetSlotCount: pinnedTargetSlots.length
    },
    departments,
    verification: {
      errorCount: verificationErrorCount,
      warningCount: verificationWarningCount,
      facultyClashes,
      roomClashes,
      missingAssignments,
      overPlacedSubjects,
      skippedSharedWarnings
    },
    remainingWorkload: {
      byFaculty,
      bySubject,
      byClass
    },
    feasibility
  };
}

module.exports = {
  buildOccupancyIndex,
  verifySnapshotForRun,
  verifyMatricesForWorkspace
};
