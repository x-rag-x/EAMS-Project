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
const { WEEKDAYS, spanOf, roomIdOf, isPinned, homeHallIdOf, personName, pushTo } = require('./slotKit');

const WEEKDAYS_6 = [...WEEKDAYS, 'Saturday'];
const addTo = (map, key, amount) => map.set(key, (map.get(key) || 0) + amount);

function makeClassDisplayName(cls) {
  if (!cls) return 'Class';
  if (cls.name) return String(cls.name);
  return [cls.batch, cls.deptCode || '', cls.section || ''].filter(Boolean).join(' ') || String(cls._id || cls.id || 'Class');
}

function getWorkingDays(saturdayMode) {
  return (saturdayMode === 'separate' || saturdayMode === 'Mode 2') ? WEEKDAYS_6 : WEEKDAYS;
}

/** Fills the by-id and by-class lookups a snapshot may be missing; lookups it already has are kept. */
function normalizeSnapshotMaps(rawSnap) {
  const listOf = (v) => (Array.isArray(v) ? v : []);
  const classes = listOf(rawSnap?.classes);
  const teachers = listOf(rawSnap?.teachers);
  const halls = Array.isArray(rawSnap?.halls) ? rawSnap.halls : listOf(rawSnap?.rooms);
  const configs = (rawSnap && rawSnap.classConfigs && typeof rawSnap.classConfigs === 'object') ? rawSnap.classConfigs : {};
  const indexed = (known, docs) => {
    const map = { ...(known || {}) };
    for (const doc of docs) {
      const id = String(doc._id || doc.id || '');
      if (id && !map[id]) map[id] = doc;
    }
    return map;
  };

  const timingSetByClass = { ...(rawSnap?.timingSetByClass || {}) };
  for (const c of classes) {
    const cid = String(c._id || c.id || '');
    if (cid && !timingSetByClass[cid]) timingSetByClass[cid] = c.timingSetCode || 'SET_1';
  }
  const subjectsByClass = { ...(rawSnap?.subjectsByClass || {}) };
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
    classesById: indexed(rawSnap?.classesById, classes),
    teachersById: indexed(rawSnap?.teachersById, teachers),
    roomsById: indexed(rawSnap?.roomsById, halls),
    timingSetByClass,
    subjectsByClass,
    staffLinksByClass,
    gridsByClass
  };
}

function resolveSlotTeacherIds(slot) {
  const co = Array.isArray(slot.coTeacherIds) ? slot.coTeacherIds : [];
  return [...new Set([slot.teacherId, ...co].filter(Boolean).map(String))];
}

function resolveSlotRoomId(slot, cls) {
  const explicit = slot.roomId || slot.hallId || '';
  if (explicit) return String(explicit);
  return slot.isLab ? '' : homeHallIdOf(cls);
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
  if (Array.isArray(timingSets) && timingSets.length) TTTime.applyTimingSets(timingSets);
  const teacherByDay = new Map(); // teacherId -> Map<day, Entry[]>
  const roomByDay = new Map();    // roomId -> Map<day, Entry[]>
  const classDayPeriods = new Map(); // classId -> Map<day, Set<period>>
  const frozenTeacherIds = new Set();
  const frozenRoomIds = new Set();

  const innerOf = (map, key, make) => {
    if (!map.has(key)) map.set(key, make());
    return map.get(key);
  };
  const newMap = () => new Map();
  const addEntry = (map, id, entry) => {
    if (id && entry.day) pushTo(innerOf(map, id, newMap), entry.day, entry);
  };

  for (const raw of slots || []) {
    if (!raw || !raw.day || !raw.period) continue;
    const cid = String(raw.classId || '');
    const cls = classesById[cid] || null;
    const tsCode = timingSetByClass[cid] || raw.timingSetCode || 'SET_1';
    const { span, startMin, endMin } = TTTime.getSlotInterval({ day: raw.day, period: Number(raw.period), span: spanOf(raw), timingSetCode: tsCode }, tsCode);
    const entry = {
      classId: cid,
      className: makeClassDisplayName(cls) || raw.className || cid,
      day: String(raw.day),
      period: Number(raw.period),
      span,
      startMin,
      endMin,
      subjectId: raw.subjectId ? String(raw.subjectId) : String(raw.subject || ''),
      roomId: resolveSlotRoomId(raw, cls),
      slot: raw
    };

    if (cid) {
      const periods = innerOf(innerOf(classDayPeriods, cid, newMap), entry.day, () => new Set());
      for (let k = 0; k < span; k++) periods.add(entry.period + k);
    }
    for (const tid of resolveSlotTeacherIds(raw)) {
      frozenTeacherIds.add(tid);
      addEntry(teacherByDay, tid, entry);
    }
    if (entry.roomId) {
      frozenRoomIds.add(entry.roomId);
      addEntry(roomByDay, entry.roomId, entry);
    }
  }

  const overlapIn = (map) => (key, day, startMin, endMin, excludeClassId = null) => {
    const entries = map.get(String(key))?.get(String(day)) || [];
    return entries.find(e => !(excludeClassId && e.classId === String(excludeClassId))
      && TTTime.overlaps([startMin, endMin], [e.startMin, e.endMin])) || null;
  };

  return {
    teacherByDay,
    roomByDay,
    classDayPeriods,
    frozenTeacherIds,
    frozenRoomIds,
    isTeacherBusy: overlapIn(teacherByDay),
    isRoomBusy: overlapIn(roomByDay),
    isClassPeriodBusy: (classId, day, period) => Boolean(classDayPeriods.get(String(classId))?.get(String(day))?.has(Number(period)))
  };
}

/** Pairs of classes holding one teacher or room at the same time, one entry per resource, day and pair. */
function detectIndexClashes(entriesByResourceDay, { type, verb, labelOf }, workingDaysSet) {
  const clashes = [];
  const seen = new Set();
  for (const [resourceId, dayMap] of entriesByResourceDay) {
    for (const [day, list] of dayMap) {
      if (day === 'Saturday' && !workingDaysSet.has('Saturday')) continue;
      const sorted = [...list].sort((a, b) => a.startMin - b.startMin || a.classId.localeCompare(b.classId));
      for (let i = 0; i < sorted.length; i++) {
        const a = sorted[i];
        for (let j = i + 1; j < sorted.length && sorted[j].startMin < a.endMin; j++) {
          const b = sorted[j];
          if (a.classId === b.classId || isCombinedPair(a.slot, b.slot)) continue;
          const dedupKey = `${resourceId}|${day}|${a.classId < b.classId ? `${a.classId}|${b.classId}` : `${b.classId}|${a.classId}`}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          const period = Math.max(a.period, b.period);
          const resourceName = labelOf(resourceId, a.slot, b.slot);
          clashes.push({
            type,
            resourceId,
            resourceName,
            day,
            period,
            classAId: a.classId,
            classAName: a.className,
            classBId: b.classId,
            classBName: b.className,
            message: `${resourceName}, ${day.slice(0, 3)} · Period ${period} is ${verb} ${a.className} and ${b.className}.`
          });
        }
      }
    }
  }
  return clashes;
}

/** Weekly periods the target classes need, by teacher, subject and class, and how many their pins already cover. */
function computeTargetCurriculumRequirements(snap, workingDays, pinnedTargetSlots) {
  const teacherTargetNeed = new Map();
  const teacherPinnedFixed = new Map();
  const subjectStats = new Map(); // subjectId -> { subjectId, name, shortName, need, fixed }
  const classStats = new Map();   // classId -> { classId, className, need, fixed, items: [] }
  const targetTeacherIds = new Set();
  const targetRoomIds = new Set();
  const uniqueIds = (links, field) => [...new Set(links.map(l => String(l[field] || '')).filter(Boolean))];

  for (const cidRaw of snap.targetClassIds || []) {
    const cid = String(cidRaw);
    const cls = snap.classesById[cid] || {};
    const className = makeClassDisplayName(cls);
    const links = snap.staffLinksByClass[cid] || [];
    if (homeHallIdOf(cls)) targetRoomIds.add(homeHallIdOf(cls));

    const linksByPart = new Map();
    for (const l of links) {
      if (!l || !l.subjectId) continue;
      if (l.teacherId) targetTeacherIds.add(String(l.teacherId));
      if (l.roomId) targetRoomIds.add(String(l.roomId));
      pushTo(linksByPart, `${String(l.subjectId)}|${l.part || 'theory'}`, l);
    }

    const stat = { classId: cid, className, need: 0, fixed: 0, items: [] };
    for (const s of snap.subjectsByClass[cid] || []) {
      const sid = String(s.id || s._id);
      const label = String(s.shortForm || s.shortName || s.code || s.name || sid);
      const isLabType = String(s.type || '').toLowerCase() === 'lab';
      const labBlock = Math.max(2, Number(s.blockLength) || 3);
      const pushNeed = (part, hrs) => {
        if (hrs <= 0) return;
        stat.need += hrs;
        if (!subjectStats.has(sid)) {
          const isLab = isLabType || s.isLab === true;
          subjectStats.set(sid, {
            subjectId: sid,
            code: s.courseCode || s.code || label,
            courseCode: s.courseCode || '',
            name: String(s.name || label),
            shortName: label,
            isLab,
            type: isLab ? 'Lab' : 'Theory',
            min: s.slotsMin != null ? Number(s.slotsMin) : hrs,
            target: s.slotsTarget != null ? Number(s.slotsTarget) : hrs,
            max: s.slotsMax != null ? Number(s.slotsMax) : hrs,
            need: 0,
            fixed: 0
          });
        }
        subjectStats.get(sid).need += hrs;

        const partLinks = linksByPart.get(`${sid}|${part}`) || links.filter(l => String(l.subjectId) === sid);
        const teacherIds = uniqueIds(partLinks, 'teacherId');
        for (const tid of teacherIds) {
          targetTeacherIds.add(tid);
          addTo(teacherTargetNeed, tid, hrs);
        }
        stat.items.push({
          classId: cid,
          className,
          subjectId: sid,
          subjectName: label,
          part,
          isLab: part === 'lab',
          blockLength: part === 'lab' ? labBlock : 1,
          need: hrs,
          teacherIds,
          preferredRoomIds: uniqueIds(partLinks, 'roomId')
        });
      };

      if (s.isBlend) {
        pushNeed('theory', Number(s.blendTheorySlots) || 0);
        pushNeed('lab', Number(s.blendLabSlots) || 0);
      } else {
        pushNeed(isLabType ? 'lab' : 'theory', Number(s.slotsTarget || s.slotsMin || 0) || 0);
      }
    }
    classStats.set(cid, stat);
  }

  for (const slot of pinnedTargetSlots) {
    if (!workingDays.includes(slot.day)) continue;
    const cid = String(slot.classId);
    const span = spanOf(slot);
    const sid = String(slot.subjectId || '');
    if (classStats.has(cid)) classStats.get(cid).fixed += span;
    if (sid && subjectStats.has(sid)) subjectStats.get(sid).fixed += span;
    const rid = resolveSlotRoomId(slot, snap.classesById[cid] || null);
    if (rid) targetRoomIds.add(rid);
    for (const tid of resolveSlotTeacherIds(slot)) {
      targetTeacherIds.add(tid);
      addTo(teacherPinnedFixed, tid, span);
    }
  }

  return { teacherTargetNeed, teacherPinnedFixed, subjectStats, classStats, targetTeacherIds, targetRoomIds };
}

const SHORTAGE_FALLBACK_PERIODS = [1, 2, 3, 4, 5, 6, 7, 8];

/** Adds what the frozen index makes impossible (blockers) or tight (warnings) to the certifier's own findings. */
function checkConsecutiveAndCapacityFeasibility(snap, index, workingDays, pinnedTargetSlots, targetReq, accountTeacherFixed, blockers, warnings) {
  const anyLabRoomIds = (snap.rooms || []).filter(r => String(r.type || '').toLowerCase() === 'lab').map(r => String(r._id || r.id));
  const teacherName = (tid, fallback = 'Faculty') => personName(snap.teachersById[tid]) || fallback;

  // Pinned periods per (classId, subjectId, part), to know the exact remaining items
  const pinnedPeriods = new Map();
  for (const ps of pinnedTargetSlots) {
    if (workingDays.includes(ps.day)) addTo(pinnedPeriods, `${ps.classId}|${ps.subjectId}|${ps.isLab ? 'lab' : 'theory'}`, spanOf(ps));
  }

  for (const [cid, { className, need, fixed, items }] of targetReq.classStats) {
    const tsCode = snap.timingSetByClass[cid] || 'SET_1';
    const ts = TTTime.getTimingSet(tsCode) || (snap.timingSets || []).find(t => t.code === tsCode) || { periods: [] };
    const ownPeriods = (ts.periods || []).filter(p => !p.isBreak).map(p => Number(p.periodNumber || p.number)).filter(Boolean);
    const periodList = ownPeriods.length ? ownPeriods : SHORTAGE_FALLBACK_PERIODS;
    const remainingOf = (item) => Math.max(0, item.need - (pinnedPeriods.get(`${cid}|${item.subjectId}|${item.part}`) || 0));
    const intervalOf = (day, period, span) => TTTime.getSlotInterval({ day, period, span, timingSetCode: tsCode }, tsCode);

    // 1. Total free class slots vs remaining periods
    const freeCells = [];
    for (const day of workingDays) {
      for (const p of periodList) if (!index.isClassPeriodBusy(cid, day, p)) freeCells.push({ day, p });
    }
    const remClassPeriods = Math.max(0, need - fixed);
    if (remClassPeriods > freeCells.length) {
      blockers.push({
        code: 'CAPACITY_SHORTAGE',
        classId: cid,
        className,
        message: `${className} needs ${remClassPeriods} more periods, but only ${freeCells.length} open slots remain.`
      });
    }

    // 2. Consecutive lab block feasibility against frozen occupancy index
    for (const item of items) {
      const len = item.blockLength;
      if (!item.isLab || len < 2) continue;
      const sessionsNeeded = Math.ceil(remainingOf(item) / len);
      if (sessionsNeeded <= 0) continue;

      const starts = periodList.filter(p => TTTime.isAllowedBlock(tsCode, len >= 3 ? 'lab' : 'double', p, len) && periodList.includes(p + len - 1));
      const rooms = item.preferredRoomIds.length ? item.preferredRoomIds : anyLabRoomIds;
      const candidateWindows = workingDays.length * starts.length;
      const blockedByTeacher = new Map();
      let freeWindows = 0;
      let blockedByRoom = 0;
      let blockedByClassPin = 0;

      for (const day of workingDays) {
        for (const p of starts) {
          if (Array.from({ length: len }, (_, k) => p + k).some(cell => index.isClassPeriodBusy(cid, day, cell))) {
            blockedByClassPin += 1;
            continue;
          }
          const { startMin, endMin } = intervalOf(day, p, len);
          const busyTeachers = item.teacherIds.filter(tid => index.isTeacherBusy(tid, day, startMin, endMin));
          for (const tid of busyTeachers) addTo(blockedByTeacher, tid, 1);
          if (busyTeachers.length) continue;
          if (rooms.length && !rooms.some(rid => !index.isRoomBusy(rid, day, startMin, endMin))) blockedByRoom += 1;
          else freeWindows += 1;
        }
      }
      if (freeWindows >= sessionsNeeded) continue;

      let reason = `, but only ${freeWindows} free window(s) remain (need ${sessionsNeeded}).`;
      if (blockedByTeacher.size > 0) {
        const [[tid, count]] = [...blockedByTeacher].sort((a, b) => b[1] - a[1]);
        const name = teacherName(tid, 'Assigned faculty');
        reason = freeWindows === 0 && count >= candidateWindows - blockedByClassPin
          ? `, but ${name} is fixed in every available slot.`
          : `, and ${name} is fixed in ${count} of ${candidateWindows} candidate windows (${freeWindows} open).`;
      } else if (blockedByRoom > 0) {
        reason = `, but lab rooms are locked in ${blockedByRoom} candidate windows.`;
      }
      blockers.push({
        code: 'LAB_WINDOW_BLOCKED',
        classId: cid,
        className,
        subjectId: item.subjectId,
        message: `${className} ${item.subjectName} needs ${len} consecutive periods${reason}`
      });
    }

    // 3. Per-teacher mutual free slot check in this class
    const teacherNeedInClass = new Map();
    for (const item of items) {
      const rem = item.isLab ? 0 : remainingOf(item);
      if (rem > 0) for (const tid of item.teacherIds) addTo(teacherNeedInClass, tid, rem);
    }
    for (const [tid, needInClass] of teacherNeedInClass) {
      const mutualFree = freeCells.filter(({ day, p }) => {
        const { startMin, endMin } = intervalOf(day, p, 1);
        return !index.isTeacherBusy(tid, day, startMin, endMin);
      }).length;
      if (mutualFree >= needInClass) continue;
      blockers.push({
        code: 'FACULTY_NO_MUTUAL_SLOTS',
        classId: cid,
        className,
        teacherId: tid,
        message: `${className} needs ${needInClass} theory periods from ${teacherName(tid)}, but only ${mutualFree} mutually free slots remain.`
      });
    }
  }

  // 4. Total remaining faculty hours vs weekly available periods across working days
  for (const [tid, tNeed] of targetReq.teacherTargetNeed) {
    const pinnedFixed = targetReq.teacherPinnedFixed.get(tid) || 0;
    const remNeed = Math.max(0, tNeed - pinnedFixed);
    const approxFree = Math.max(0, workingDays.length * 8 - (accountTeacherFixed.get(tid) || 0) - pinnedFixed);
    if (remNeed <= approxFree || blockers.some(b => b.teacherId === tid)) continue;
    warnings.push({
      code: 'FACULTY_TIGHT_CAPACITY',
      teacherId: tid,
      message: `${teacherName(tid)} needs ${remNeed} remaining periods with ~${approxFree} free weekly periods.`
    });
  }
  return { blockers, warnings };
}

/** Pinned slots of the classes being generated: these stay frozen whatever else is accounted for (Req #6). */
function pinnedSlotsOf(snap, targetClassIds) {
  const pinned = [];
  for (const classId of targetClassIds) {
    for (const s of snap.gridsByClass[classId] || []) if (s && isPinned(s)) pinned.push({ ...s, classId });
  }
  return pinned;
}

/** Req #2: staff clashes, room clashes and missing assignments among the frozen slots, plus each teacher's fixed periods. */
function verifyFrozenSlots(snap, accountedSlots, pinnedTargetSlots, workingDaysSet) {
  const index = buildOccupancyIndex([...accountedSlots, ...pinnedTargetSlots], snap.timingSetByClass, snap.classesById, snap.timingSets);
  const facultyClashes = detectIndexClashes(index.teacherByDay, {
    type: 'faculty_clash',
    verb: 'scheduled in',
    labelOf: (tid, a, b) => personName(snap.teachersById[tid]) || a.teacher || b.teacher || 'Faculty'
  }, workingDaysSet);
  const roomClashes = detectIndexClashes(index.roomByDay, {
    type: 'room_clash',
    verb: 'held by',
    labelOf: (rid, a, b) => {
      const room = snap.roomsById[rid];
      return room?.hallNo || room?.roomNo || room?.name || a.room || b.room || 'Room';
    }
  }, workingDaysSet);

  const missingAssignments = [];
  const accountTeacherFixed = new Map();
  for (const slot of accountedSlots) {
    const classId = String(slot.classId || '');
    const cls = snap.classesById[classId] || {};
    const isActivity = Boolean(slot.activityId || slot.kind === 'activity' || slot.type === 'Special');
    if (!isActivity && (slot.subjectId || slot.subject)) {
      const className = makeClassDisplayName(cls);
      const report = (type, what) => missingAssignments.push({
        type,
        classId,
        className,
        day: slot.day,
        period: slot.period,
        message: `${className} (${String(slot.day).slice(0, 3)} · P${slot.period}) has no ${what} assigned.`
      });
      if (!slot.teacherId && !String(slot.teacher || '').trim()) report('missing_faculty', 'faculty');
      if (!resolveSlotRoomId(slot, cls) && !String(slot.room || slot.hallNo || '').trim()) report('missing_room', 'room');
    }
    if (workingDaysSet.has(slot.day)) {
      for (const tid of resolveSlotTeacherIds(slot)) addTo(accountTeacherFixed, tid, spanOf(slot));
    }
  }
  return {
    index,
    facultyClashes,
    roomClashes,
    missingAssignments,
    accountTeacherFixed,
    errorCount: facultyClashes.length + roomClashes.length + missingAssignments.length
  };
}

/** Req #4: feasibility only runs once the frozen slots verify cleanly. */
function checkRunFeasibility(snap, frozen, workingDays, pinnedTargetSlots, targetReq, conditions) {
  if (frozen.errorCount > 0) return { ran: false, ok: false, blockers: [], warnings: [] };
  const cert = certifySvc.checkFeasibility(snap, conditionsSvc.buildConditionPolicy(conditions, snap.enabledRules || null));
  const { blockers, warnings } = checkConsecutiveAndCapacityFeasibility(
    snap, frozen.index, workingDays, pinnedTargetSlots, targetReq, frozen.accountTeacherFixed, [...(cert.blockers || [])], [...(cert.warnings || [])]
  );
  return { ran: true, ok: blockers.length === 0, blockers, warnings };
}

/**
 * Verifies a pre-built snapshot directly (used on POST /api/autogen/runs hard gate).
 */
async function verifySnapshotForRun(rawSnap, { conditions = [] } = {}) {
  const targetIds = new Set(((rawSnap && rawSnap.targetClassIds) || []).map(String));
  const snap = normalizeSnapshotMaps(rawSnap);
  const workingDays = getWorkingDays(snap.saturdayMode);
  const pinnedTargetSlots = pinnedSlotsOf(snap, targetIds);
  const frozen = verifyFrozenSlots(snap, snap.productionSlots || [], pinnedTargetSlots, new Set(workingDays));
  const targetReq = computeTargetCurriculumRequirements(snap, workingDays, pinnedTargetSlots);
  return {
    verification: {
      errorCount: frozen.errorCount,
      facultyClashes: frozen.facultyClashes,
      roomClashes: frozen.roomClashes,
      missingAssignments: frozen.missingAssignments,
      overPlacedSubjects: []
    },
    feasibility: checkRunFeasibility(snap, frozen, workingDays, pinnedTargetSlots, targetReq, conditions)
  };
}

/** Every class not being generated, with its Production slots and whether it is accounted for or skipped. */
function collectNonTargetEntries(snap, preview, depts, targetSet, workingDaysSet, { skippedClassIds, accountedClassIds }) {
  const previewClasses = (preview && preview.classes) || [];
  const deptById = new Map();
  for (const d of depts || []) deptById.set(String(d._id), { name: d.name || d.code || 'Department', code: d.code || '' });
  for (const c of previewClasses) {
    if (c.deptId && !deptById.has(String(c.deptId))) deptById.set(String(c.deptId), { name: c.deptName || 'Department', code: '' });
  }
  const slotsByClass = new Map();
  for (const s of snap.productionSlots || []) if (s.classId) pushTo(slotsByClass, String(s.classId), s);

  const previewByClass = new Map(previewClasses.map(c => [String(c.classId), c]));
  const skipped = Array.isArray(skippedClassIds) ? new Set(skippedClassIds.map(String)) : null;
  const accounted = Array.isArray(accountedClassIds) ? new Set(accountedClassIds.map(String)) : null;

  const entries = [];
  for (const cls of snap.classes || []) {
    const classId = String(cls._id || cls.id);
    if (targetSet.has(classId)) continue;
    const meta = previewByClass.get(classId) || {};
    const slots = slotsByClass.get(classId) || [];
    const hasMatrix = slots.length > 0 || Boolean(meta.hasMatrix);
    const tsCode = snap.timingSetByClass[classId] || 'SET_1';
    const ts = TTTime.getTimingSet(tsCode) || (snap.timingSets || []).find(t => t.code === tsCode);
    const periodsPerDay = (ts && Array.isArray(ts.periods) ? ts.periods : []).filter(p => !p.isBreak).length || 8;

    // Req #1: every non-empty Production/source class is accounted for unless the caller says otherwise
    const isAccounted = !(skipped && skipped.has(classId)) && (accounted ? accounted.has(classId) : hasMatrix);
    const deptId = String(cls.deptId || cls.departmentId || meta.deptId || 'other');
    const dept = deptById.get(deptId) || { name: meta.deptName || 'Other Department', code: '' };

    entries.push({
      classId,
      className: makeClassDisplayName(cls),
      deptId,
      deptName: dept.name,
      deptCode: dept.code,
      source: meta.source || (slots.length ? 'Production' : 'None'),
      headTrackId: meta.headTrackId || '',
      filled: slots.reduce((sum, s) => (workingDaysSet.has(s.day) ? sum + spanOf(s) : sum), 0),
      capacity: workingDaysSet.size * periodsPerDay,
      hasMatrix,
      mode: isAccounted ? 'account' : 'skip',
      slots
    });
  }
  return entries;
}

/** Req #1: warns when a skipped non-empty class shares faculty or rooms with the target classes. */
function findSkippedShared(entries, snap, { targetTeacherIds, targetRoomIds }) {
  const warnings = [];
  for (const { mode, hasMatrix, classId, className, slots } of entries) {
    if (mode !== 'skip' || !hasMatrix) continue;
    const cls = snap.classesById[classId] || {};
    const teachers = new Set(slots.flatMap(resolveSlotTeacherIds).filter(tid => targetTeacherIds.has(tid)));
    const rooms = new Set(slots.map(s => resolveSlotRoomId(s, cls)).filter(rid => rid && targetRoomIds.has(rid)));
    if (!teachers.size && !rooms.size) continue;
    const parts = [];
    if (teachers.size) parts.push(`${teachers.size} faculty`);
    if (rooms.size) parts.push(`${rooms.size} room${rooms.size === 1 ? '' : 's'}`);
    warnings.push({
      classId,
      className,
      sharedFacultyCount: teachers.size,
      sharedRoomCount: rooms.size,
      message: `${className} shares ${parts.join(' and ')} with the classes being generated.`
    });
  }
  return warnings;
}

const ERROR_STATUSES = ['room_clash', 'faculty_clash', 'missing'];

/** Per-class status badges, grouped by department with the workspace's own department first. */
function groupByDepartment(entries, frozen, skippedShared, workspaceDeptId) {
  const classesIn = (clashes) => new Set(clashes.flatMap(c => [c.classAId, c.classBId]));
  const roomClash = classesIn(frozen.roomClashes);
  const facultyClash = classesIn(frozen.facultyClashes);
  const missing = new Set(frozen.missingAssignments.map(m => m.classId));
  const shared = new Set(skippedShared.map(w => w.classId));
  const statusOf = ({ classId, mode, hasMatrix }) => {
    if (mode === 'skip') return hasMatrix ? (shared.has(classId) ? 'skipped_shared' : 'skipped') : 'empty';
    if (roomClash.has(classId)) return 'room_clash';
    if (facultyClash.has(classId)) return 'faculty_clash';
    if (missing.has(classId)) return 'missing';
    return hasMatrix ? 'verified' : 'empty';
  };

  const groups = new Map();
  for (const entry of entries) {
    const { deptId, deptName, deptCode, mode, hasMatrix } = entry;
    if (!groups.has(deptId)) {
      groups.set(deptId, {
        deptId,
        deptName,
        deptCode,
        isWorkspaceDept: Boolean(workspaceDeptId && deptId === workspaceDeptId),
        totalClasses: 0,
        matrixClasses: 0,
        accountedCount: 0,
        skippedCount: 0,
        errorCount: 0,
        warningCount: 0,
        classes: []
      });
    }
    const status = statusOf(entry);
    const g = groups.get(deptId);
    g.totalClasses += 1;
    if (hasMatrix) g.matrixClasses += 1;
    if (mode === 'account') g.accountedCount += 1;
    else if (hasMatrix) g.skippedCount += 1;
    if (ERROR_STATUSES.includes(status)) g.errorCount += 1;
    if (status === 'skipped_shared') g.warningCount += 1;
    g.classes.push({
      classId: entry.classId,
      className: entry.className,
      deptId,
      deptName,
      deptCode,
      filled: entry.filled,
      capacity: entry.capacity,
      source: entry.source,
      headTrackId: entry.headTrackId,
      hasMatrix,
      mode,
      status
    });
  }

  const departments = [...groups.values()].sort((a, b) =>
    (b.isWorkspaceDept - a.isWorkspaceDept) || a.deptName.localeCompare(b.deptName));
  for (const d of departments) d.classes.sort((a, b) => a.className.localeCompare(b.className));
  return departments;
}

/** Req #3: periods still to place, seen by faculty, subject, class and room. */
function summarizeRemainingWorkload(snap, targetReq, accountTeacherFixed, accountedSlots, workingDays) {
  const byFaculty = [];
  for (const teacherId of targetReq.targetTeacherIds) {
    const teacher = snap.teachersById[teacherId] || {};
    const accounted = accountTeacherFixed.get(teacherId) || 0;
    const need = accounted + (targetReq.teacherTargetNeed.get(teacherId) || 0);
    const fixed = accounted + (targetReq.teacherPinnedFixed.get(teacherId) || 0);
    if (need === 0 && fixed === 0) continue;
    const policies = snap.workloadPolicy || {};
    const designation = String(teacher.designation || '').trim();
    const policy = policies[designation] || policies[designation.toLowerCase()] || policies.default || null;
    const maxLoad = Number((policy && (policy.maxWeeklyPeriods ?? policy.maxPeriodsPerWeek ?? policy.maxLoad)) ?? teacher.maxPeriodsPerWeek ?? 18);
    byFaculty.push({
      teacherId,
      name: personName(teacher) || 'Faculty',
      need,
      fixed,
      toPlace: Math.max(0, need - fixed),
      maxLoad: Number.isFinite(maxLoad) && maxLoad > 0 ? maxLoad : 18
    });
  }
  byFaculty.sort((a, b) => (b.toPlace - a.toPlace) || (b.need - a.need) || a.name.localeCompare(b.name));

  const bySubject = [...targetReq.subjectStats.values()]
    .map(s => ({ ...s, toPlace: Math.max(0, s.need - s.fixed) }))
    .sort((a, b) => (b.toPlace - a.toPlace) || a.shortName.localeCompare(b.shortName));

  const byClass = [...targetReq.classStats.values()]
    .map(({ classId, className, need, fixed }) => ({ classId, className, need, fixed, toPlace: Math.max(0, need - fixed) }))
    .sort((a, b) => a.className.localeCompare(b.className));

  // Free room slots per week after accounted fixed classes
  const capacity = (workingDays.length || 5) * 9;
  const usedByRoom = new Map();
  for (const s of accountedSlots) {
    const rid = roomIdOf(s);
    if (rid) addTo(usedByRoom, rid, Math.max(1, Number(s.span || 1)));
  }
  const byRoom = snap.halls
    .filter(h => h && h._id && (!h.departmentId || !snap.deptId || String(h.departmentId) === String(snap.deptId) || usedByRoom.has(String(h._id))))
    .map(h => {
      const roomId = String(h._id);
      const used = usedByRoom.get(roomId) || 0;
      return { roomId, name: h.hallNo || h.name || roomId, type: h.type || 'Classroom', used, free: Math.max(0, capacity - used), capacity };
    })
    .sort((a, b) => (b.used - a.used) || a.name.localeCompare(b.name, undefined, { numeric: true }));

  return { byFaculty, bySubject, byClass, byRoom };
}

/**
 * Full pre-run modal payload for POST /api/autogen/verify-matrices.
 */
async function verifyMatricesForWorkspace({
  workspaceId,
  scope = 'batch',
  targetClassId = null,
  targetClassIds = null,
  accountedClassIds = null,
  skippedClassIds = null,
  saturdayMode = 'Mode 1',
  conditions = []
} = {}) {
  const [rawSnap, preview, depts] = await Promise.all([
    snapshotSvc.buildWorkspaceSnapshot({
      workspaceId,
      scope,
      targetClassId,
      targetClassIds: Array.isArray(targetClassIds) && targetClassIds.length ? targetClassIds : null,
      referenceClassIds: null,
      saturdayMode
    }),
    snapshotSvc.getReferenceClassesPreview(workspaceId),
    ttAccess.isModelQueryable(M.Department, 'find') ? M.Department.find({}, { name: 1, code: 1 }).lean() : []
  ]);

  const targetSet = new Set((rawSnap.targetClassIds || []).map(String));
  const snap = normalizeSnapshotMaps(rawSnap);
  const workingDays = getWorkingDays(snap.saturdayMode || saturdayMode);
  const workingDaysSet = new Set(workingDays);

  const entries = collectNonTargetEntries(snap, preview, depts, targetSet, workingDaysSet, { skippedClassIds, accountedClassIds });
  const accounted = entries.filter(e => e.mode === 'account');
  const accountedIds = accounted.map(e => e.classId);
  const accountedSlots = accounted.flatMap(e => e.slots);
  const pinnedTargetSlots = pinnedSlotsOf(snap, targetSet);

  // Req #8: one occupancy index, built once for the accounted classes and the target pins
  const frozen = verifyFrozenSlots(snap, accountedSlots, pinnedTargetSlots, workingDaysSet);
  const targetReq = computeTargetCurriculumRequirements(snap, workingDays, pinnedTargetSlots);
  const skippedSharedWarnings = findSkippedShared(entries, snap, targetReq);

  const selectedClasses = [...targetSet].map(classId => ({
    classId,
    className: makeClassDisplayName(snap.classesById[classId]),
    subjectSetTrackId: snap.classConfigs?.[classId]?.subjectSetTrackId || ''
  }));

  return {
    selectedClasses,
    subjectSetTrackIds: [...new Set(selectedClasses.map(c => c.subjectSetTrackId).filter(Boolean))],
    currentStaffLinks: (Array.isArray(snap.staffLinks) ? snap.staffLinks : []).filter(l => l && targetSet.has(String(l.classId))),
    accountedClassIds: accountedIds,
    summary: {
      accountedCount: accountedIds.length,
      totalClasses: entries.filter(e => e.hasMatrix).length || entries.length,
      totalWithEmpty: entries.length,
      frozenFacultyCount: frozen.index.frozenTeacherIds.size,
      frozenRoomCount: frozen.index.frozenRoomIds.size,
      pinnedTargetSlotCount: pinnedTargetSlots.length
    },
    departments: groupByDepartment(entries, frozen, skippedSharedWarnings, String(snap.deptId || '')),
    verification: {
      errorCount: frozen.errorCount,
      warningCount: skippedSharedWarnings.length,
      facultyClashes: frozen.facultyClashes,
      roomClashes: frozen.roomClashes,
      missingAssignments: frozen.missingAssignments,
      overPlacedSubjects: [],
      skippedSharedWarnings
    },
    remainingWorkload: summarizeRemainingWorkload(snap, targetReq, frozen.accountTeacherFixed, accountedSlots, workingDays),
    // The certifier only sees the accounted classes
    feasibility: checkRunFeasibility(
      { ...snap, referenceClassIds: accountedIds, productionSlots: accountedSlots }, frozen, workingDays, pinnedTargetSlots, targetReq, conditions
    )
  };
}

module.exports = {
  buildOccupancyIndex,
  verifySnapshotForRun,
  verifyMatricesForWorkspace
};
