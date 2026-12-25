/**
 * services/autogen/slotMatch.js
 * When two timetable slots use the same staff, the same room, or are one combined session, and how such a
 * clash is described. Slots edited by hand may carry only a name, so names are compared when ids are missing.
 */
'use strict';

const TTTime = require('../../public/js/shared/ttTime.shared');
const { idOf, spanOf, roomIdOf, personName, classTimingMap, pushTo } = require('./slotKit');

const normKey = (val) => String(val || '').trim().toLowerCase();
const nameFrom = (map, id) => (map && id ? map.get(String(id)) : '');

function slotInt(slot, tsCode) {
  return TTTime.getSlotInterval({ day: slot.day, period: Number(slot.period), span: spanOf(slot) }, tsCode || 'SET_1');
}

function getSlotLabel(s) {
  return String(s.shortName || s.subjectShortName || s.subjectCode || s.subject || 'Subject');
}

function sameName(a, b) {
  const key = normKey(a);
  return Boolean(key && key === normKey(b));
}

function slotTeachersMatch(a, b, teacherNames = null) {
  if (!a || !b) return false;
  if (a.teacherId && b.teacherId && String(a.teacherId) === String(b.teacherId)) return true;
  return sameName(
    a.teacherName || a.teacher || nameFrom(teacherNames, a.teacherId),
    b.teacherName || b.teacher || nameFrom(teacherNames, b.teacherId)
  );
}

function slotRoomsMatch(a, b, hallNames = null) {
  if (!a || !b) return false;
  const hA = roomIdOf(a);
  const hB = roomIdOf(b);
  if (hA && hA === hB) return true;
  return sameName(a.room || a.hallNo || nameFrom(hallNames, hA), b.room || b.hallNo || nameFrom(hallNames, hB));
}

const isCombined = (s) => (Array.isArray(s.combinedWith) && s.combinedWith.length > 0) || s.kind === 'combined';
const subjectKey = (s) => normKey(s.subjectId || s.shortName || s.subjectShortName || s.subjectCode || s.subject);

/** One staff member teaching one subject to several classes in one room: a combined session, not a clash. */
function isSameCombinedSession(a, b, teacherNames = null, hallNames = null) {
  if (a.combinedGroupId && b.combinedGroupId && String(a.combinedGroupId) === String(b.combinedGroupId)) return true;
  if (!isCombined(a) || !isCombined(b) || Number(a.period) !== Number(b.period)) return false;
  if (!slotTeachersMatch(a, b, teacherNames) || !slotRoomsMatch(a, b, hallNames)) return false;
  const key = subjectKey(a);
  return Boolean(key && key === subjectKey(b));
}

/** Lookups every clash check needs, read off a workspace snapshot. */
function lookupsOf(snapshot) {
  const teachers = snapshot.teachers || [];
  return {
    timing: new Map(Object.entries(classTimingMap(snapshot))),
    teacherById: new Map(teachers.map(t => [idOf(t), t])),
    teacherNames: new Map(teachers.map(t => [idOf(t), personName(t)])),
    hallNames: new Map((snapshot.halls || []).map(h => [idOf(h), h.hallNo || h.name || '']))
  };
}

/** Calls `visit(a, b)` for every two sides of different classes that overlap on one day, in list order. */
function eachOverlap(sides, visit) {
  const byDay = new Map();
  for (const side of sides) pushTo(byDay, side.slot.day, side);
  const seen = new Map();
  for (const a of sides) {
    const day = a.slot.day;
    const sameDay = byDay.get(day);
    const next = (seen.get(day) || 0) + 1;
    seen.set(day, next);
    for (let j = next; j < sameDay.length; j++) {
      const b = sameDay[j];
      if (a.classId !== b.classId && TTTime.overlaps(a.interval, b.interval)) visit(a, b);
    }
  }
}

function teacherNameOf(a, b, teacherNames) {
  return a.teacherName || a.teacher || teacherNames.get(String(a.teacherId || ''))
    || b.teacherName || b.teacher || teacherNames.get(String(b.teacherId || '')) || 'Faculty';
}

function hallNameOf(a, b, hallNames) {
  return a.room || a.hallNo || b.room || b.hallNo || hallNames.get(roomIdOf(a) || roomIdOf(b)) || 'Room';
}

/**
 * The staff and room clashes between two overlapping sides `{ slot, classId, className, option }`.
 * `extra(ruleId, resourceKey)` may add fields: `head` goes first, `tail` goes before the reason.
 */
function pairClashes(a, b, { teacherNames, hallNames }, periodOf = (slot) => slot.period, extra = () => ({})) {
  const clashes = [];
  const add = (ruleId, type, resource, resourceKey, lead) => {
    const { head, tail } = extra(ruleId, resourceKey);
    const describe = (s) => `${s.className} (${getSlotLabel(s.slot)}, Option ${s.option}, P${s.slot.period})`;
    clashes.push({
      ...head,
      ruleId,
      type,
      day: a.slot.day,
      ...resource,
      classIdA: a.classId,
      classIdB: b.classId,
      classA: a.className,
      classB: b.className,
      optionA: a.option,
      optionB: b.option,
      subjectA: getSlotLabel(a.slot),
      subjectB: getSlotLabel(b.slot),
      periodA: periodOf(a.slot),
      periodB: periodOf(b.slot),
      ...tail,
      reason: `${lead} ${describe(a)} and ${describe(b)} on ${a.slot.day}.`
    });
  };
  if (slotTeachersMatch(a.slot, b.slot, teacherNames)) {
    const teacherId = String(a.slot.teacherId || b.slot.teacherId || '');
    const teacherName = teacherNameOf(a.slot, b.slot, teacherNames);
    add('STF-4', 'teacher', { teacherId, teacherName }, teacherId || normKey(teacherName), `${teacherName} is scheduled in`);
  }
  if (slotRoomsMatch(a.slot, b.slot, hallNames)) {
    const hallId = roomIdOf(a.slot) || roomIdOf(b.slot);
    const hallName = hallNameOf(a.slot, b.slot, hallNames);
    add('HALL-2', 'hall', { hallId, hallName }, hallId || normKey(hallName), `Classroom ${hallName} is assigned to both`);
  }
  return clashes;
}

module.exports = {
  normKey, slotInt, getSlotLabel, slotTeachersMatch, slotRoomsMatch, isSameCombinedSession,
  lookupsOf, eachOverlap, teacherNameOf, hallNameOf, pairClashes
};
