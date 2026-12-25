/**
 * services/autogen/slotKit.js
 * Small pure helpers every AutoGen module shares: slot shape, clock intervals, class timing, home halls.
 */
'use strict';

const TTTime = require('../../public/js/shared/ttTime.shared');

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

const idOf = (doc) => String(doc.id || doc._id);
const byId = (docs) => new Map((docs || []).map(d => [idOf(d), d]));

const spanOf = (slot) => Math.max(1, Number(slot.span || 1) || 1);
const endOf = (slot) => Number(slot.period) + spanOf(slot) - 1;
const roomIdOf = (slot) => String(slot.hallId || slot.roomId || '');
const isLabSlot = (slot) => Boolean(slot.isLab || slot.kind === 'lab');
const isActivity = (slot) => Boolean(slot.kind === 'activity' || slot.activityId);
const isPinned = (slot) => Boolean(slot.pinned || slot.isPinned);

/** 'lab' or 'theory': the half of a subject a slot belongs to. */
const partOf = (slot) => (isLabSlot(slot) || slot.part === 'lab' ? 'lab' : 'theory');
const partKeyOf = (slot) => `${slot.subjectId}:${partOf(slot)}`;

const isLabHall = (hall) => hall.type === 'Lab' || hall.rawType === 'Lab';
const isHallAvailable = (hall) => hall.status === 'Available' || !hall.status;
/** A class's home hall id, or '' when none is set. */
const homeHallIdOf = (cls) => String((cls && (cls.roomId || cls.hallId)) || '');
const personName = (doc) => (doc ? (doc.fullName || doc.name || '') : '');

/** The class's own working days, or Monday to Friday when none are set. */
const workingDaysOf = (cfg) => (cfg && Array.isArray(cfg.workingDays) && cfg.workingDays.length ? cfg.workingDays : WEEKDAYS);

/** Timing set of every class; a class config wins over the class document. */
function classTimingMap(snapshot) {
  const map = {};
  for (const c of snapshot.classes || []) map[idOf(c)] = c.timingSetCode || 'SET_1';
  for (const [cid, cfg] of Object.entries(snapshot.classConfigs || {})) map[cid] = cfg.timingSetCode || map[cid] || 'SET_1';
  return map;
}

function slotInterval(setCode, day, period, span) {
  return TTTime.getSlotInterval({ day, period: Number(period), span: spanOf({ span }) }, setCode);
}

/** slotInterval that remembers its answers. Use one per run: timing sets must not change while it is alive. */
function createIntervalCache() {
  const sets = new Map();
  return (setCode, period, span) => {
    let cells = sets.get(setCode);
    if (!cells) sets.set(setCode, cells = new Map());
    const key = (Number(period) || 1) * 100 + span;
    let hit = cells.get(key);
    if (!hit) cells.set(key, hit = slotInterval(setCode, 'Monday', period, span));
    return hit;
  };
}

const intervalsOverlap = (a, b) => Boolean(a && b && TTTime.overlaps(a, b));

/** STF-18: the block runs into a slot the HOD approved as unavailable for this teacher. */
function isTeacherOff(teacher, day, period, span, setCode, policy) {
  if (!teacher || (policy && !policy.isEnabled('STF-18'))) return false;
  return Boolean(TTTime.unavailableHit(teacher.unavailableSlots, { day, period, span, setCode }, { approvedOnly: true }));
}

/** Who teaches which half of which subject in which class, read off the slots; blended subjects fall back to their own teachers. */
function deriveStaffLinks(slots = [], subjects = []) {
  const links = [];
  const seen = new Set();
  const covered = new Set();
  const classIds = new Set();
  const add = (classId, subjectId, teacherId, part) => {
    if (!classId || !subjectId || !teacherId) return;
    const key = [classId, subjectId, teacherId, part].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    covered.add(`${classId}|${subjectId}|${part}`);
    links.push({ classId: String(classId), subjectId: String(subjectId), teacherId: String(teacherId), part });
  };
  for (const s of slots) {
    if (!s || s.isSpanContinuation === true || (typeof s.spanIndex === 'number' && s.spanIndex > 0)) continue;
    add(s.classId, s.subjectId || s.subject, s.teacherId || s.teacherTrackId, s.part || (isLabSlot(s) || Number(s.span) === 3 ? 'lab' : 'theory'));
    if (s.classId) classIds.add(String(s.classId));
  }
  for (const sub of subjects) {
    if (!sub || !sub.isBlend) continue;
    for (const cid of classIds) {
      if (!covered.has(`${cid}|${sub._id}|theory`)) add(cid, sub._id, sub.theoryTeacherId, 'theory');
      if (!covered.has(`${cid}|${sub._id}|lab`)) add(cid, sub._id, sub.labTeacherId, 'lab');
    }
  }
  return links;
}

function makeError(status, code, message, details = null) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  if (details !== null) err.details = details;
  return err;
}

/** Adds `value` to the list kept under `key`. */
function pushTo(map, key, value) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

module.exports = {
  WEEKDAYS, idOf, byId, spanOf, endOf, roomIdOf, isLabSlot, isActivity, isPinned, partOf, partKeyOf,
  isLabHall, isHallAvailable, homeHallIdOf, personName, workingDaysOf, classTimingMap,
  slotInterval, createIntervalCache, intervalsOverlap, isTeacherOff, deriveStaffLinks, makeError, pushTo
};
