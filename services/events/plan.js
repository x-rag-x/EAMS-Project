'use strict';

/**
 * Pure planning engine for Campus Events.
 * ZERO writes: preview and apply both call planEvent() so they can never disagree.
 */
const M = require('../../models');
const { periodsForCoverage } = require('../odEntitlements');
const { forenoonPeriods, staffAwayOn } = require('../../utils/staffLeave');
const { getTeacherIdentity, resolveTeacherRange } = require('../../utils/teacherSchedule');
const { standingsOf } = require('../students/standing');
const { whyFrozen } = require('../terms/termOf');
const { getTodayIST } = require('../../middleware/scope');
const { isExcludedLeadershipRole } = require('./access');
const { savedPeriodKeys } = require('../../utils/reconcileAttendance');

const MAX_PERIOD = 9;
const RANGE_CHUNK_DAYS = 14;

function parseYearNum(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const s = String(val || '').trim().toUpperCase();
  const romans = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 };
  if (romans[s]) return romans[s];
  const n = parseInt(s, 10);
  return Number.isFinite(n) ? n : 0;
}

function slotKeyOf(date, classIds, startOrPeriod) {
  const sorted = [...new Set((classIds || []).map(String))].sort().join(',');
  return `${date}|${sorted}|${String(startOrPeriod)}`;
}

function chunkDates(dates, size = RANGE_CHUNK_DAYS) {
  const sorted = [...new Set((dates || []).map(String).filter(Boolean))].sort();
  if (!sorted.length) return [];
  const chunks = [];
  let start = sorted[0];
  let end = sorted[0];
  for (const d of sorted.slice(1)) {
    const diffDays = Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000);
    if (diffDays < size) {
      end = d;
    } else {
      chunks.push([start, end]);
      start = d;
      end = d;
    }
  }
  chunks.push([start, end]);
  return chunks;
}

/**
 * Does a block's classRule cancel a given class & period?
 * Returns true if the period is cancelled by the rule.
 */
function classRuleCancels(rule, cls, periodNum, blockPeriods) {
  if (!rule || rule.mode !== 'cancel') return false;
  if (Array.isArray(blockPeriods) && blockPeriods.length > 0 && !blockPeriods.includes(Number(periodNum))) {
    return false;
  }
  if (Array.isArray(rule.periods) && rule.periods.length > 0 && !rule.periods.map(Number).includes(Number(periodNum))) {
    return false;
  }
  if (rule.all) return true;
  const dept = String(cls?.deptCode || '').toUpperCase();
  const yr = parseYearNum(cls?.year);
  const id = String(cls?._id || cls?.id || '');
  if ((rule.deptCodes || []).map(c => String(c).toUpperCase()).includes(dept)) return true;
  if ((rule.years || []).map(Number).includes(yr)) return true;
  if ((rule.classIds || []).map(String).includes(id)) return true;
  return false;
}

/** Returns true if a block's classRule could cancel ANY class (used for approval dept discovery). */
function ruleTouchesClass(rule, cls) {
  if (!rule || rule.mode !== 'cancel') return false;
  if (rule.all) return true;
  const dept = String(cls?.deptCode || '').toUpperCase();
  const yr = parseYearNum(cls?.year);
  const id = String(cls?._id || cls?.id || '');
  if ((rule.deptCodes || []).map(c => String(c).toUpperCase()).includes(dept)) return true;
  if ((rule.years || []).map(Number).includes(yr)) return true;
  if ((rule.classIds || []).map(String).includes(id)) return true;
  return false;
}

/**
 * Pure core planner. Takes event, active members, classes, and preloaded schedule/clash maps.
 */
function buildPlan({
  event,
  members = [],
  classes = [],
  fn = 4,
  teacherSchedules = new Map(), // trackId -> Map<date, Slot[]>
  existingSlots = [],
  freeByDate = new Map(),       // date -> Map<period, Teacher[]>
  frozenByKey = new Set(),      // `${classId}|${date}`
  examByKey = new Set(),        // `${classId}|${date}`
  savedRegByKey = new Set(),    // `${classId}|${date}|${period}`
  belowMinIds = new Set(),      // studentTrackId
  leaveClashTeachers = new Set(), // `${trackId}|${date}|${period}`
  odClashStudents = new Set(),    // `${studentTrackId}|${date}`
  eventClashStudents = new Set(), // `${studentTrackId}|${date}`
  allPeriods = [1, 2, 3, 4, 5, 6, 7, 8, 9],
  today = getTodayIST()
}) {
  const blocks = event.blocks || [];
  const grid = event.grid || [];
  const blockByKey = new Map(blocks.map(b => [b.key, b]));
  const classById = new Map(classes.map(c => [String(c._id || c.id), c]));

  // groupKey -> Set<blockKey>
  const blocksForGroup = new Map();
  for (const cell of grid) {
    if (!blockByKey.has(cell.blockKey)) continue;
    if (!blocksForGroup.has(cell.groupKey)) blocksForGroup.set(cell.groupKey, new Set());
    blocksForGroup.get(cell.groupKey).add(cell.blockKey);
  }

  const activeMembers = members.filter(m => m.status === 'active');
  const studentMembers = activeMembers.filter(m => m.kind === 'student');
  const teacherMembers = activeMembers.filter(m => m.kind === 'teacher');

  const existingSlotMap = new Map(existingSlots.map(s => [s.slotKey, s]));

  // 1. Cancelled class slots (per block, date, class, period)
  const cancelledSlotMap = new Map();
  const cancelledByDeptYear = new Map();
  const skipped = [];
  const affectedDepts = new Set((event.hostDepts || []).map(c => String(c).toUpperCase()).filter(Boolean));
  const peopleDepts = new Set();

  for (const block of blocks) {
    if (block.afterHours || !block.classRule || block.classRule.mode !== 'cancel') continue;
    const blockPeriods = periodsForCoverage(block.coverage, block.periods, fn);
    const effectivePeriods = blockPeriods.length > 0 ? blockPeriods : allPeriods.filter(p => p <= MAX_PERIOD);

    for (const date of (block.dates || [])) {
      for (const cls of classes) {
        const cid = String(cls._id || cls.id);
        const dept = String(cls.deptCode || '').toUpperCase();
        const yr = parseYearNum(cls.year);
        if (!ruleTouchesClass(block.classRule, cls)) continue;

        const matchingPeriods = effectivePeriods.filter(p => classRuleCancels(block.classRule, cls, p, blockPeriods));
        if (!matchingPeriods.length) continue;

        if (dept) {
          affectedDepts.add(dept);
          peopleDepts.add(dept);
        }

        const key = `${dept}|Y${yr}`;
        cancelledByDeptYear.set(key, (cancelledByDeptYear.get(key) || 0) + matchingPeriods.length);

        for (const p of matchingPeriods) {
          const isFrozen = frozenByKey.has(`${cid}|${date}`);
          const isExam = examByKey.has(`${cid}|${date}`);
          const hasReg = savedRegByKey.has(`${cid}|${date}|${p}`);
          const sKey = slotKeyOf(date, [cid], p);
          if (cancelledSlotMap.has(sKey)) continue;

          let skip = false;
          let skipReason = '';
          if (isFrozen) { skip = true; skipReason = 'closed_semester'; }
          else if (isExam) { skip = true; skipReason = 'exam'; }
          else if (hasReg) { skip = true; skipReason = 'register_saved'; }

          if (skip) {
            skipped.push({ slotKey: sKey, date, classId: cid, className: cls.name, period: p, reason: skipReason });
          }

          cancelledSlotMap.set(sKey, {
            slotKey: sKey,
            blockKey: block.key,
            date,
            classIds: [cid],
            classNames: [cls.name || ''],
            deptCode: dept,
            start: String(p),
            periods: [p],
            starts: [],
            subject: '',
            room: '',
            teacher: { trackId: '', name: '', id: null },
            action: 'cancel',
            substitute: { trackId: '', name: '', id: null },
            status: skip ? 'skipped' : 'planned',
            skipReason
          });
        }
      }
    }
  }

  // Helper: check if a class+date+period is cancelled by this event
  const isPeriodCancelled = (classId, date, periodNum) => {
    const cls = classById.get(String(classId));
    if (!cls) return false;
    for (const block of blocks) {
      if (block.afterHours || !(block.dates || []).includes(date)) continue;
      const bp = periodsForCoverage(block.coverage, block.periods, fn);
      if (classRuleCancels(block.classRule, cls, periodNum, bp)) return true;
    }
    return false;
  };

  // 2. Student OD plan (R4, R5, R8, R9)
  const studentMap = new Map();
  const belowMinStudents = [];
  const odClashes = [];
  const eventClashes = [];
  const examClashes = [];

  for (const m of studentMembers) {
    const dept = String(m.deptCode || '').toUpperCase();
    if (dept) { affectedDepts.add(dept); peopleDepts.add(dept); }

    const bKeys = blocksForGroup.get(m.groupKey);
    if (!bKeys || !bKeys.size) continue;

    if (!studentMap.has(m.trackId)) {
      studentMap.set(m.trackId, {
        trackId: m.trackId,
        name: m.name,
        regNo: m.regNo,
        classId: m.classId,
        className: m.className,
        deptCode: dept,
        belowMin: belowMinIds.has(m.trackId),
        skipDates: new Set(m.skipDates || []),
        byKey: new Map()
      });
      if (belowMinIds.has(m.trackId)) {
        belowMinStudents.push({ trackId: m.trackId, name: m.name, regNo: m.regNo, className: m.className });
      }
    }
    const entry = studentMap.get(m.trackId);
    for (const d of (m.skipDates || [])) entry.skipDates.add(d);

    for (const bKey of bKeys) {
      const block = blockByKey.get(bKey);
      if (!block || block.afterHours) continue; // R9: afterHours writes nothing
      const bp = periodsForCoverage(block.coverage, block.periods, fn);
      const basePeriods = bp.length > 0 ? bp : allPeriods.filter(p => p <= MAX_PERIOD);

      for (const date of (block.dates || [])) {
        if (examByKey.has(`${m.classId}|${date}`)) {
          examClashes.push({ studentTrackId: m.trackId, name: m.name, date, blockKey: bKey });
        }
        if (odClashStudents.has(`${m.trackId}|${date}`)) {
          odClashes.push({ studentTrackId: m.trackId, name: m.name, date, blockKey: bKey });
        }
        if (eventClashStudents.has(`${m.trackId}|${date}`)) {
          eventClashes.push({ studentTrackId: m.trackId, name: m.name, date, blockKey: bKey });
        }

        // Remove periods in which the student's class is cancelled by this event (R5)
        const remaining = basePeriods.filter(p => !isPeriodCancelled(m.classId, date, p));
        if (!remaining.length) continue;

        const key = `${bKey}|${date}`;
        const prev = entry.byKey.get(key) || { blockKey: bKey, date, periods: new Set(), isPast: date < today, skipped: entry.skipDates.has(date), frozen: frozenByKey.has(`${m.classId}|${date}`) };
        for (const p of remaining) prev.periods.add(p);
        entry.byKey.set(key, prev);
      }
    }
  }

  const students = [...studentMap.values()].map(s => {
    const plannedBlocks = [...s.byKey.values()].map(b => ({
      blockKey: b.blockKey,
      date: b.date,
      periods: [...b.periods].sort((a, b2) => a - b2),
      isPast: b.isPast,
      skipped: b.skipped,
      frozen: b.frozen
    }));
    const odPeriodsTotal = plannedBlocks.reduce((acc, b) => acc + (b.skipped ? 0 : b.periods.length), 0);
    return {
      trackId: s.trackId,
      name: s.name,
      regNo: s.regNo,
      classId: s.classId,
      className: s.className,
      deptCode: s.deptCode,
      belowMin: s.belowMin,
      odPeriodsTotal,
      blocks: plannedBlocks
    };
  });

  // 3. Teacher missed classes & substitute slots (T7 combined classes grouped)
  const teachersMap = new Map();
  const subSlotMap = new Map();
  const leaveClashes = [];

  for (const m of teacherMembers) {
    const dept = String(m.deptCode || '').toUpperCase();
    if (dept) { affectedDepts.add(dept); peopleDepts.add(dept); }

    const bKeys = blocksForGroup.get(m.groupKey);
    if (!bKeys || !bKeys.size) continue;

    if (!teachersMap.has(m.trackId)) {
      teachersMap.set(m.trackId, {
        trackId: m.trackId,
        name: m.name,
        deptCode: dept,
        missedSlots: []
      });
    }
    const tEntry = teachersMap.get(m.trackId);
    const byDate = teacherSchedules.get(m.trackId) || new Map();

    for (const bKey of bKeys) {
      const block = blockByKey.get(bKey);
      if (!block || block.afterHours) continue;
      const bp = periodsForCoverage(block.coverage, block.periods, fn);
      const effectivePeriods = bp.length > 0 ? bp : allPeriods.filter(p => p <= MAX_PERIOD);

      for (const date of (block.dates || [])) {
        const daySlots = byDate.get(date) || [];
        // Group combined classes taught by the same teacher at the same period/start (T7)
        const grouped = new Map();
        for (const s of daySlots) {
          const pNum = Number(s.periodNumber || s.period);
          if (!effectivePeriods.includes(pNum)) continue;
          if (s.status === 'cancelled' || s.status === 'holiday') continue;
          if (isPeriodCancelled(s.classId, date, pNum)) continue; // slot cancelled by this event needs no substitute

          if (leaveClashTeachers.has(`${m.trackId}|${date}|${pNum}`)) {
            leaveClashes.push({ teacherTrackId: m.trackId, name: m.name, date, period: pNum });
          }

          const gKey = `${s.start || pNum}|${pNum}`;
          if (!grouped.has(gKey)) {
            grouped.set(gKey, {
              period: pNum,
              periods: Array.isArray(s.periodNumbers) && s.periodNumbers.length ? s.periodNumbers.map(Number) : [pNum],
              start: s.start || String(pNum),
              subject: s.subjectName || s.subject || '',
              room: s.room || '',
              classIds: [],
              classNames: [],
              deptCode: s.deptCode || dept
            });
          }
          const g = grouped.get(gKey);
          const cid = String(s.classId || '');
          if (cid && !g.classIds.includes(cid)) {
            g.classIds.push(cid);
            g.classNames.push(s.className || '');
          }
        }

        for (const g of grouped.values()) {
          const sKey = slotKeyOf(date, g.classIds, g.start || g.period);
          if (subSlotMap.has(sKey)) continue;
          const isFrozen = g.classIds.some(cid => frozenByKey.has(`${cid}|${date}`));
          const isExam = g.classIds.some(cid => examByKey.has(`${cid}|${date}`));
          const existing = existingSlotMap.get(sKey);
          const freeCandidates = ((freeByDate.get(date) || new Map()).get(g.period) || [])
            .filter(c => !isExcludedLeadershipRole(c) && c.trackId !== m.trackId);

          const slotObj = {
            slotKey: sKey,
            blockKey: bKey,
            date,
            classIds: g.classIds,
            classNames: g.classNames,
            deptCode: g.deptCode,
            start: g.start,
            periods: g.periods,
            starts: g.start ? [g.start] : [],
            subject: g.subject,
            room: g.room,
            teacher: { trackId: m.trackId, name: m.name, id: m.personId || null },
            action: existing?.action === 'substitute' && existing.substitute?.trackId ? 'substitute' : 'open',
            substitute: existing?.substitute?.trackId ? existing.substitute : { trackId: '', name: '', id: null },
            status: (isFrozen || isExam) ? 'skipped' : 'planned',
            skipReason: isFrozen ? 'closed_semester' : isExam ? 'exam' : '',
            freeCount: freeCandidates.length
          };
          subSlotMap.set(sKey, slotObj);
          tEntry.missedSlots.push(slotObj);
        }
      }
    }
  }

  const cancelledSlots = [...cancelledSlotMap.values()];
  const substituteSlots = [...subSlotMap.values()];
  const openSlots = substituteSlots.filter(s => s.status !== 'skipped' && (!s.substitute || !s.substitute.trackId) && s.freeCount === 0);

  return {
    students,
    teachers: [...teachersMap.values()],
    cancelledSlots,
    substituteSlots,
    allSlots: [...cancelledSlots, ...substituteSlots],
    warnings: {
      cancelledByDeptYear: [...cancelledByDeptYear.entries()].map(([key, periods]) => {
        const [deptCode, year] = key.split('|');
        return { deptCode, year, periods };
      }),
      openSlots: openSlots.map(s => ({ slotKey: s.slotKey, date: s.date, periods: s.periods, classNames: s.classNames, teacherName: s.teacher.name })),
      belowMinStudents,
      clashes: {
        exams: examClashes,
        events: eventClashes,
        leave: leaveClashes,
        od: odClashes
      },
      skipped,
      crossesSemester: false
    },
    depts: {
      host: [...new Set((event.hostDepts || []).map(c => String(c).toUpperCase()).filter(Boolean))],
      people: [...peopleDepts],
      affected: [...affectedDepts]
    }
  };
}

/**
 * Loads all inputs from MongoDB (read-only) and calls buildPlan().
 */
async function planEvent(event, options = {}) {
  const members = options.members || await M.CampusEventMember.find({
    eventTrackId: event.trackId,
    status: 'active'
  }).lean();
  const existingSlots = options.existingSlots || await M.CampusEventSlot.find({
    eventTrackId: event.trackId
  }).lean();

  const allDates = [...new Set((event.blocks || []).flatMap(b => b.dates || []).filter(Boolean))].sort();
  const fn = await forenoonPeriods();
  const today = options.today || getTodayIST();

  // Classes with deptCode
  const [rawClasses, depts] = await Promise.all([
    M.Class.find({ archived: { $ne: true } }).select('_id name year section deptId deptCode').lean(),
    M.Department.find({}).select('_id code shortCode').lean()
  ]);
  const deptCodeById = new Map(depts.map(d => [String(d._id), String(d.code || d.shortCode || '').toUpperCase()]));
  const classes = rawClasses.map(c => ({
    ...c,
    deptCode: String(c.deptCode || deptCodeById.get(String(c.deptId)) || '').toUpperCase()
  }));

  // Teacher schedules in <=14-day chunks (plan §3)
  const teacherSchedules = new Map();
  const chunks = chunkDates(allDates, RANGE_CHUNK_DAYS);
  const teacherTrackIds = [...new Set(members.filter(m => m.kind === 'teacher' && m.status === 'active').map(m => m.trackId))];
  for (const tid of teacherTrackIds) {
    const byDate = new Map();
    const ident = await getTeacherIdentity({ trackId: tid }).catch(() => null);
    if (ident) {
      for (const [start, end] of chunks) {
        const days = await resolveTeacherRange(ident, start, end).catch(() => []);
        for (const day of (days || [])) {
          byDate.set(day.date, day.slots || []);
        }
      }
    }
    teacherSchedules.set(tid, byDate);
  }

  // Frozen semester checks & semester crossing warning (T11)
  const frozenByKey = new Set();
  const termsSeen = new Set();
  const relevantClassIds = new Set(members.filter(m => m.kind === 'student' && m.classId).map(m => String(m.classId)));
  for (const b of (event.blocks || [])) {
    if (b.classRule?.mode === 'cancel') {
      for (const c of classes) {
        if (ruleTouchesClass(b.classRule, c)) relevantClassIds.add(String(c._id));
      }
    }
  }

  if (allDates.length > 0 && relevantClassIds.size > 0) {
    for (const cid of [...relevantClassIds].slice(0, 200)) {
      for (const date of allDates) {
        try {
          const frozen = await whyFrozen(cid, date);
          if (frozen) frozenByKey.add(`${cid}|${date}`);
        } catch (_) {}
      }
    }
    try {
      const termDocs = await M.Term.find({
        startDate: { $lte: allDates[allDates.length - 1] },
        endDate: { $gte: allDates[0] }
      }).select('_id').lean();
      for (const t of termDocs) termsSeen.add(String(t._id));
    } catch (_) {}
  }

  // Exams on those dates
  const examByKey = new Set();
  if (allDates.length > 0) {
    const exams = await M.Exam.find({
      date: { $gte: new Date(`${allDates[0]}T00:00:00.000Z`), $lte: new Date(`${allDates[allDates.length - 1]}T23:59:59.999Z`) }
    }).select('date classId classIds').lean().catch(() => []);
    for (const ex of exams) {
      const d = ex.date instanceof Date ? ex.date.toISOString().slice(0, 10) : String(ex.date || '').slice(0, 10);
      const ids = Array.isArray(ex.classIds) && ex.classIds.length ? ex.classIds : (ex.classId ? [ex.classId] : []);
      for (const id of ids) examByKey.add(`${id}|${d}`);
    }
  }

  // Saved registers on those dates (skip cancelling slots with a saved register)
  const savedRegByKey = (allDates.length > 0 && relevantClassIds.size > 0)
    ? await savedPeriodKeys([...relevantClassIds], allDates[0], allDates[allDates.length - 1])
    : new Set();

  // Below-minimum standing warning (R6)
  const belowMinIds = new Set();
  const studentTrackIds = [...new Set(members.filter(m => m.kind === 'student' && m.status === 'active').map(m => m.trackId))];
  if (studentTrackIds.length > 0) {
    const stuDocs = await M.Student.find({ trackId: { $in: studentTrackIds } }).select('_id trackId batch classId').lean();
    if (stuDocs.length) {
      const standings = await standingsOf(stuDocs).catch(() => new Map());
      for (const s of stuDocs) {
        const st = standings.get(String(s._id));
        if (st && st.below) belowMinIds.add(s.trackId);
      }
    }
  }

  // Leave clashes for teachers
  const leaveClashTeachers = new Set();
  if (teacherTrackIds.length > 0) {
    for (const date of allDates) {
      const away = await staffAwayOn(date).catch(() => null);
      if (!away) continue;
      for (const tid of teacherTrackIds) {
        for (let p = 1; p <= MAX_PERIOD; p++) {
          if (away(tid, p)) leaveClashTeachers.add(`${tid}|${date}|${p}`);
        }
      }
    }
  }

  // OD clashes for students
  const odClashStudents = new Set();
  if (studentTrackIds.length > 0 && allDates.length > 0) {
    const ods = await M.ODRequest.find({
      studentTrackId: { $in: studentTrackIds },
      status: { $in: ['approved', 'completed'] },
      dates: { $in: allDates }
    }).select('studentTrackId dates').lean().catch(() => []);
    for (const od of ods) {
      for (const d of (od.dates || [])) odClashStudents.add(`${od.studentTrackId}|${d}`);
    }
  }

  // Clashes with other approved events
  const eventClashStudents = new Set();
  if (studentTrackIds.length > 0 && allDates.length > 0) {
    const otherEvents = await M.CampusEvent.find({
      trackId: { $ne: event.trackId },
      status: 'approved',
      firstDate: { $lte: allDates[allDates.length - 1] },
      lastDate: { $gte: allDates[0] }
    }).select('trackId blocks.dates').lean().catch(() => []);
    if (otherEvents.length) {
      const otherIds = otherEvents.map(e => e.trackId);
      const otherMembers = await M.CampusEventMember.find({
        eventTrackId: { $in: otherIds },
        trackId: { $in: studentTrackIds },
        status: 'active'
      }).select('eventTrackId trackId').lean();
      const eventDatesById = new Map(otherEvents.map(e => [e.trackId, (e.blocks || []).flatMap(b => b.dates || [])]));
      for (const om of otherMembers) {
        for (const d of (eventDatesById.get(om.eventTrackId) || [])) {
          if (allDates.includes(d)) eventClashStudents.add(`${om.trackId}|${d}`);
        }
      }
    }
  }

  const plan = buildPlan({
    event,
    members,
    classes,
    fn,
    teacherSchedules,
    existingSlots,
    frozenByKey,
    examByKey,
    savedRegByKey,
    belowMinIds,
    leaveClashTeachers,
    odClashStudents,
    eventClashStudents,
    today
  });
  plan.warnings.crossesSemester = termsSeen.size > 1;
  return plan;
}

module.exports = {
  parseYearNum,
  slotKeyOf,
  chunkDates,
  classRuleCancels,
  ruleTouchesClass,
  buildPlan,
  planEvent
};
