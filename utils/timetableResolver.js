/**
 * utils/timetableResolver.js
 * Shared timetable resolver for both Teacher Portal and Smart Board.
 * Resolves authoritative daily schedule for a given room/date.
 * Priority: Calendar Holiday → Override (room_change/substitute/cancelled) → Week Instance → Published Template
 */

const mongoose = require('mongoose');
const M = require('../models');
const TTBlocks = require('./spanBlocks');
const { nowParts, getUtcDayBounds, todayInInstitutionTz } = require('./institutionTime');
const { getTimetable, getBatchTimetables } = require('../services/timetableEffective');
const { logAction } = require('./logAction');

const loggedRoomConflicts = new Set();

function isModelQueryable(model, method = 'find') {
  if (!model || typeof model[method] !== 'function') return false;
  if (mongoose.connection && mongoose.connection.readyState === 1) return true;
  if (Object.prototype.hasOwnProperty.call(model, method)) return true;
  if (mongoose.Model && model[method] !== mongoose.Model[method]) return true;
  return false;
}

async function execQuery(q) {
  if (!q) return null;
  if (typeof q.lean === 'function') return q.lean();
  return q;
}

const DAY_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const TO_ROMAN = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV' };
const FROM_ROMAN = { 'I': '1', 'II': '2', 'III': '3', 'IV': '4' };

function normalizeYear(yr) {
  if (!yr) return '';
  const s = String(yr).trim().toUpperCase();
  const romanMatch = s.match(/\b(IV|III|II|I)\b/);
  if (romanMatch) return romanMatch[1];
  const numMatch = s.match(/\b([1-4])\b/);
  if (numMatch && TO_ROMAN[numMatch[1]]) return TO_ROMAN[numMatch[1]];
  if (TO_ROMAN[s]) return TO_ROMAN[s];
  return s;
}

function dayFull(d) {
  if (!d) return 'Monday';
  const map = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };
  const key = String(d).trim().toLowerCase().slice(0, 3);
  return map[key] || 'Monday';
}

/**
 * Get the applicable TimingSet for a class
 */
async function getTimingSetForClass(classDoc) {
  if (!classDoc) {
    const sets = await M.TimingSet.find({}).lean();
    return sets.find(ts => ts.isDefault) || sets[0] || null;
  }
  // Check if class has an active template with timingSetId
  if (classDoc._id) {
    const template = await M.SemesterTemplate.findOne({
      classId: classDoc._id,
      timingSetId: { $ne: null }
    }).sort({ status: 1, updatedAt: -1 }).lean();
    if (template && template.timingSetId) {
      const ts = await M.TimingSet.findById(template.timingSetId).lean();
      if (ts) return ts;
    }
  }

  // Check by applicableYears matching classDoc.year
  const sets = await M.TimingSet.find({}).lean();
  if (!sets || !sets.length) return null;
  if (classDoc && classDoc.year) {
    const yrStr = String(classDoc.year).trim();
    const yrRoman = normalizeYear(yrStr);
    const yrArabic = FROM_ROMAN[yrRoman] || (yrStr.match(/[1-4]/) ? yrStr.match(/[1-4]/)[0] : '');
    const match = sets.find(ts => {
      const app = (ts.applicableYears || []).map(y => String(y).trim().toUpperCase());
      return app.includes(yrStr.toUpperCase()) ||
        app.includes(yrRoman) ||
        (yrArabic && app.includes(yrArabic));
    });
    if (match) return match;
  }
  return sets.find(ts => ts.isDefault) || sets[0] || null;
}

/**
 * Get the published WeekInstance for a room/date (per-week snapshot with modifications)
 * Priority: Published WeekInstance → Published Template
 */
async function getPublishedWeekInstanceSlot(roomId, hallNo, dayName, periodNumber, dateStr) {
  // Find the week start date for the given date
  const { start: weekStart } = await getUtcDayBounds(dateStr);
  const dayOfWeek = new Date(weekStart).getUTCDay();
  const weekStartDate = new Date(weekStart);
  weekStartDate.setUTCDate(weekStartDate.getUTCDate() - dayOfWeek); // Start of week (Sunday)

  // Find published WeekInstance for this week
  const weekInstance = await M.WeekInstance.findOne({
    weekStartDate: weekStartDate,
    status: 'Published'
  }).populate('semesterTemplateId').lean();

  if (!weekInstance) return null;

  // Check modifiedSlots first (week-specific modifications)
  const modifiedSlot = weekInstance.modifiedSlots?.find(g => {
    if (g.day !== dayName) return false;
    const roomMatch = (String(g.roomId) === String(roomId) || g.room === hallNo);
    if (!roomMatch) return false;
    const span = Math.max(1, Number(g.span || 1));
    return g.period === periodNumber || (g.period <= periodNumber && periodNumber < g.period + span);
  });

  if (modifiedSlot) {
    const template = weekInstance.semesterTemplateId;
    return {
      template,
      slot: modifiedSlot,
      classId: template.classId?._id,
      className: template.classId?.name || modifiedSlot.section || '',
      subjectId: modifiedSlot.subjectId,
      subjectName: modifiedSlot.subject,
      teacherTrackId: modifiedSlot.teacherTrackId,
      teacherName: modifiedSlot.teacher,
      type: modifiedSlot.type || 'Theory',
      isLab: modifiedSlot.isLab || false,
      span: modifiedSlot.span || 1,
      combinedWith: modifiedSlot.combinedWith || [],
      originalRoom: modifiedSlot.room,
      originalRoomId: modifiedSlot.roomId,
      fromWeekInstance: true
    };
  }

  // Fall back to the base template's slots for this week instance
  const template = weekInstance.semesterTemplateId;
  if (!template) return null;

  const slot = template.grid?.find(g => {
    if (g.day !== dayName) return false;
    const roomMatch = (String(g.roomId) === String(roomId) || g.room === hallNo);
    if (!roomMatch) return false;
    const span = Math.max(1, Number(g.span || 1));
    return g.period === periodNumber || (g.period <= periodNumber && periodNumber < g.period + span);
  });

  if (!slot) return null;

  return {
    template,
    slot,
    classId: template.classId?._id,
    className: template.classId?.name || slot.section || '',
    subjectId: slot.subjectId,
    subjectName: slot.subject,
    teacherTrackId: slot.teacherTrackId,
    teacherName: slot.teacher,
    type: slot.type || 'Theory',
    isLab: slot.isLab || false,
    span: slot.span || 1,
    combinedWith: slot.combinedWith || [],
    originalRoom: slot.room,
    originalRoomId: slot.roomId,
    fromWeekInstance: true
  };
}

/**
 * Helper: Check if slot matches room (by roomId or hallNo/room name).
 * Home class fallback applies ONLY when the slot has no room set.
 */
function slotMatchesRoom(g, roomId, hallNo, linkedClass, slotClassId = null) {
  if (!g) return false;
  const sRoomId = g.roomId ? String(g.roomId?._id || g.roomId) : '';
  const tRoomId = roomId ? String(roomId) : '';
  const sRoom = String(g.room || g.hallNo || '').trim();
  const tHall = String(hallNo || '').trim();
  const effectiveClassId = slotClassId || (g.classId ? String(g.classId?._id || g.classId) : null);

  // Exact roomId match
  if (sRoomId && tRoomId && sRoomId === tRoomId) return true;

  // Exact or case-insensitive hallNo match (e.g. 'LH-39' === 'lh-39')
  if (sRoom && tHall && sRoom.toLowerCase() === tHall.toLowerCase()) return true;

  // Normalized alphanumeric match (e.g. 'LH 39' vs 'LH-39')
  const clean = str => String(str || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  if (sRoom && tHall && clean(sRoom) === clean(tHall)) return true;

  // Lab room shorthand (e.g. room '2' or 'LAB 2' for hallNo 'LAB 2')
  if (sRoom && tHall) {
    if (clean(tHall) === 'lab' + clean(sRoom) || clean(sRoom) === 'lab' + clean(tHall)) return true;
  }

  // Only fall back to the home class when the slot has NO explicit room set
  if (!sRoom && !sRoomId && linkedClass) {
    const isLinkedClassSlot = (effectiveClassId && String(effectiveClassId) === String(linkedClass._id)) ||
                              (g.section && clean(g.section) === clean(linkedClass.section)) ||
                              (g.section && clean(g.section) === clean(linkedClass.name));
    if (isLinkedClassSlot) return true;
  }

  return false;
}

/**
 * Helper: Check if a slot covers a specific period (accounting for span)
 */
function slotCoversPeriod(g, periodNum) {
  if (!g) return false;
  const p = Number(g.period || g.periodNumber || 0);
  const span = Math.max(1, Number(g.span || 1));
  return p === periodNum || (p <= periodNum && periodNum < p + span);
}

/**
 * Resolve the published template slot for a room on a given day/period
 * (fallback when no WeekInstance exists)
 */
async function getPublishedTemplateSlot(roomId, hallNo, dayName, periodNumber) {
  const linkedClass = await M.Class.findOne({
    $or: [
      { roomId },
      ...(hallNo ? [{ hallNo }] : [])
    ]
  }).lean();

  const templates = await M.SemesterTemplate.find({
    status: 'published',
    'grid.day': dayName,
    $or: [
      { 'grid.roomId': roomId },
      ...(hallNo ? [{ 'grid.room': hallNo }] : []),
      ...(linkedClass ? [{ classId: linkedClass._id }] : [])
    ]
  }).populate('classId').lean();

  for (const template of templates) {
    const slot = (template.grid || []).find(g => {
      if (g.day !== dayName) return false;
      if (!slotCoversPeriod(g, periodNumber)) return false;
      return slotMatchesRoom(g, roomId, hallNo, linkedClass, template.classId?._id || template.classId);
    });
    if (slot) {
      return {
        template,
        slot,
        classId: template.classId?._id || linkedClass?._id,
        className: template.classId?.name || slot.section || linkedClass?.name || '',
        subjectId: slot.subjectId,
        subjectName: slot.subject,
        teacherTrackId: slot.teacherTrackId,
        teacherName: slot.teacher,
        type: slot.type || (slot.isLab ? 'Lab' : 'Theory'),
        isLab: Boolean(slot.isLab || slot.type === 'Lab'),
        span: slot.span || 1,
        spanRootPeriod: slot.period,
        combinedWith: slot.combinedWith || [],
        originalRoom: slot.room,
        originalRoomId: slot.roomId
      };
    }
  }

  // Fallback to date-aware getTimetable
  if (linkedClass && linkedClass._id) {
    try {
      const secTt = await getTimetable(linkedClass._id);
      if (secTt && secTt.slots) {
        // Whole blocks: a continuation cell carrying the block's span used to "cover" periods past the block.
        const secSlots = TTBlocks.blocksOf(secTt.slots).filter(s => s && s.day === dayName);
        const slot = secSlots.find(s => slotCoversPeriod(s, periodNumber) && slotMatchesRoom(s, roomId, hallNo, linkedClass, secTt.classId));
        if (slot) {
          return {
            template: null,
            slot,
            classId: linkedClass._id,
            className: linkedClass.name || slot.section || '',
            subjectId: slot.subjectId,
            subjectName: slot.subject,
            teacherTrackId: slot.teacherTrackId,
            teacherName: slot.teacher,
            type: slot.type || (slot.isLab ? 'Lab' : 'Theory'),
            isLab: Boolean(slot.isLab || slot.type === 'Lab'),
            span: slot.span || 1,
            spanRootPeriod: slot.spanRootPeriod || slot.period,
            combinedWith: slot.combinedWith || [],
            originalRoom: slot.room,
            originalRoomId: slot.roomId
          };
        }
      }
    } catch (e) {
      // Ignore fallback error
    }
  }

  return null;
}

/**
 * Get active overrides for a room/date
 */
async function getOverridesForRoomDate(roomId, hallNo, dateStr) {
  const { start, end } = await getUtcDayBounds(dateStr);

  return M.Override.find({
    date: { $gte: start, $lte: end },
    status: 'confirmed',
    $or: [
      { 'originalSlot.roomId': roomId },
      { 'newSlot.roomId': roomId },
      { 'originalSlot.room': hallNo },
      { 'newSlot.room': hallNo }
    ]
  }).lean();
}

/**
 * Get calendar day details for a date
 */
async function getCalendarDay(dateStr) {
  const { start, end } = await getUtcDayBounds(dateStr);
  return M.CalendarDay.findOne({
    date: { $gte: start, $lte: end }
  }).lean();
}

/**
 * Check if a class has a holiday or half-day on a given date (Rule TIM-6).
 * Half-day: a class runs up to its lunch, P1-P5 in Set 1 (lunch at 12:30) and P1-P6 in Set 2 (lunch at 13:15).
 * The typed end time goes (TIM-6).
 */
function checkClassHoliday(calDay, classDoc, timingSet = null) {
  if (!calDay?.details?.length || !classDoc) return { isHoliday: false, reason: null, isHalfDay: false, halfDayEnd: null, maxPeriod: null };

  const clsYear = normalizeYear(classDoc.year);

  // Class-specific holiday
  const classHol = calDay.details.find(d => {
    if (!['leave', 'holiday', 'vacation', 'exam', 'event'].includes(d.dayType)) return false;
    return !d.year || normalizeYear(d.year) === clsYear;
  });
  if (classHol) {
    return { isHoliday: true, reason: classHol.comments || `Academic Calendar: ${classHol.dayType.toUpperCase()}`, isHalfDay: false, halfDayEnd: null, maxPeriod: null };
  }

  // Class-specific or Global half-day (TIM-6)
  const halfDay = calDay.details.find(d => d.dayType === 'half-day' && (!d.year || normalizeYear(d.year) === clsYear));
  if (halfDay) {
    const isSet2 = timingSet?.code === 'SET_2' || ['2', '3', 'II', 'III'].includes(clsYear);
    const maxPeriod = isSet2 ? 6 : 5;
    const lunchCutoff = isSet2 ? '13:15' : '12:30';
    return {
      isHoliday: false,
      reason: halfDay.comments || 'Half-day schedule: afternoon classes cancelled',
      isHalfDay: true,
      maxPeriod,
      halfDayEnd: lunchCutoff
    };
  }

  // Global holiday
  const globalHol = calDay.details.find(d => !d.year && ['leave', 'holiday', 'vacation', 'exam', 'event'].includes(d.dayType));
  if (globalHol) {
    return { isHoliday: true, reason: globalHol.comments || `Academic Calendar: ${globalHol.dayType.toUpperCase()}`, isHalfDay: false, halfDayEnd: null, maxPeriod: null };
  }

  return { isHoliday: false, reason: null, isHalfDay: false, halfDayEnd: null, maxPeriod: null };
}

/**
 * Resolves the followed weekday for a Mode 1 working Saturday (Rules SAT-1, SAT-2, SAT-7).
 * Mode 1 picks the weekday in one of four ways:
 * 1. Rotation: rotating Mon to Fri across working Saturdays (default)
 * 2. Fixed day
 * 3. Make-up (the weekday lost to holiday)
 * 4. Chosen per date by the admin
 * Adding or cancelling a working Saturday mid-term shifts the rotation (SAT-7).
 */
async function resolveSaturdayWeekday(dateStr, calDay = null, options = {}) {
  // 1. Direct explicit day on CalendarDay detail
  if (calDay?.details?.length) {
    const satDetail = calDay.details.find(d => d.dayType === 'working_saturday' || d.followsWeekday || d.dayName);
    if (satDetail?.followsWeekday) return satDetail.followsWeekday;
  }

  // 2. Direct override from options or settings
  if (options.dateWeekdayMap && options.dateWeekdayMap[dateStr]) {
    return options.dateWeekdayMap[dateStr];
  }

  let satSettings = options.settings || null;
  if (!satSettings) {
    try {
      const { getSettings } = require('./settingsCache');
      const s = await getSettings(['academic']);
      satSettings = s.academic;
    } catch (_) {}
  }

  if (satSettings?.saturdayPlanner && satSettings.saturdayPlanner[dateStr]) {
    return satSettings.saturdayPlanner[dateStr];
  }

  const mode = options.mode || satSettings?.saturdaySubMode || 'rotation';
  if (mode === 'fixed') {
    return options.fixedWeekday || satSettings?.fixedSaturdayWeekday || 'Monday';
  }

  // 3. Rotation (SAT-2, SAT-7): count working Saturdays in the semester/year up to this date
  const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
  let workingSatIndex = 0;

  if (Array.isArray(options.workingSaturdays) && options.workingSaturdays.length > 0) {
    const sorted = options.workingSaturdays.slice().sort();
    const idx = sorted.indexOf(dateStr);
    workingSatIndex = idx !== -1 ? idx : sorted.length - 1;
  } else if (M.CalendarDay && typeof M.CalendarDay.find === 'function') {
    try {
      const yearStr = dateStr.slice(0, 4);
      const isMocked = Object.prototype.hasOwnProperty.call(M.CalendarDay, 'find') || (mongoose.Model && M.CalendarDay.find !== mongoose.Model.find);
      if (mongoose.connection?.readyState === 1 || isMocked) {
        const allDays = await M.CalendarDay.find({
          date: { $gte: new Date(`${yearStr}-01-01T00:00:00.000Z`), $lte: new Date(`${dateStr}T23:59:59.999Z`) }
        }).sort({ date: 1 }).lean();

        const workingSats = (allDays || []).filter(d => {
          const dObj = new Date(d.date);
          if (dObj.getUTCDay() !== 6) return false;
          const isOff = d.details?.some(det => ['leave', 'holiday', 'vacation'].includes(det.dayType));
          return !isOff;
        });

        if (workingSats.length > 0) {
          const idx = workingSats.findIndex(d => {
            const s = new Date(d.date).toISOString().slice(0, 10);
            return s === dateStr;
          });
          workingSatIndex = idx !== -1 ? idx : workingSats.length - 1;
        }
      }
    } catch (_) {}
  }

  return weekdays[workingSatIndex % 5];
}

/**
 * Apply override to a base slot
 */
function applyOverride(baseSlot, override, timingSet) {
  if (override.type === 'cancelled') {
    return { ...baseSlot, status: 'cancelled', note: override.reason || 'Period cancelled', overrideId: override._id };
  }
  if (override.type === 'substitute' && override.newSlot) {
    const sub = override.newSlot;
    return {
      ...baseSlot,
      status: 'substituted',
      teacherTrackId: sub.teacherTrackId || baseSlot.teacherTrackId,
      teacherName: sub.teacher || sub.teacherName || 'Substitute Faculty',
      note: override.reason || `Substitute assigned: ${sub.teacher || sub.teacherName || 'Substitute Faculty'}`,
      originalTeacher: baseSlot.teacherName,
      overrideId: override._id,
      isSubstitute: true
    };
  }
  if (override.type === 'room_change' && override.newSlot) {
    const roomInfo = override.newSlot;
    return {
      ...baseSlot,
      room: roomInfo.room || roomInfo.hallNo || baseSlot.room,
      roomId: roomInfo.roomId || baseSlot.roomId,
      note: override.reason || 'Room relocated',
      overrideId: override._id
    };
  }
  return baseSlot;
}

/**
 * Build the resolved slot object for the board context contract
 */
function buildResolvedSlot(baseSlot, timingSet, classDoc, overrideApplied = false) {
  const periodNum = baseSlot.periodNumber || baseSlot.period;
  const span = Math.max(1, Number(baseSlot.span || 1));
  const rootPeriod = Number(baseSlot.spanRootPeriod || baseSlot.period || periodNum);

  // Get period timing from timing set
  let start = '08:30';
  let end = '09:15';
  let label = `Period ${periodNum}`;
  if (timingSet && Array.isArray(timingSet.periods)) {
    const pStartObj = timingSet.periods.find(p => (p.periodNumber || p.number) === rootPeriod);
    const pEndObj = timingSet.periods.find(p => (p.periodNumber || p.number) === (rootPeriod + span - 1));
    if (pStartObj?.start) start = pStartObj.start;
    if (pEndObj?.end) end = pEndObj.end;
    const curP = timingSet.periods.find(p => (p.periodNumber || p.number) === periodNum);
    if (curP?.label) label = curP.label;
    else if (pStartObj?.label) label = pStartObj.label;
  }

  const to12h = (timeStr) => {
    if (!timeStr) return '';
    const parts = String(timeStr).split(':');
    let h = parseInt(parts[0], 10);
    if (isNaN(h)) return timeStr;
    const m = (parts[1] || '00').slice(0, 2);
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${h}:${m} ${ampm}`;
  };

  return {
    classId: baseSlot.classId ? String(baseSlot.classId) : '',
    className: baseSlot.className || '',
    subjectId: baseSlot.subjectId ? String(baseSlot.subjectId) : '',
    subjectName: baseSlot.subjectName || baseSlot.subject || '',
    teacherTrackId: baseSlot.teacherTrackId || '',
    teacherName: baseSlot.teacherName || baseSlot.teacher || '',
    isSubstitute: baseSlot.isSubstitute || false,
    originalTeacherName: baseSlot.originalTeacher || null,
    period: periodNum,
    span,
    start,
    end,
    time12: `${to12h(start)} – ${to12h(end)}`,
    label,
    type: baseSlot.type || (baseSlot.isLab ? 'Lab' : 'Theory'),
    status: baseSlot.status || 'scheduled',
    note: baseSlot.note || '',
    overrideId: baseSlot.overrideId || null
  };
}

/**
 * Main resolver: Get resolved schedule for a room on a specific date.
 * Matches slots by room across all published class timetables; keeps home class fallback only when a slot has no room set.
 * Period timings are taken from each occupant class's timing set, and room double-bookings are logged.
 */
async function resolveRoomDaySchedule(roomId, dateStr = null) {
  const targetDateStr = dateStr || await todayInInstitutionTz();

  const [year, month, day] = targetDateStr.split('-').map(Number);
  const dateObj = new Date(Date.UTC(year, month - 1, day));
  const dayIndex = dateObj.getUTCDay();
  let dayNameFromDate = DAY_FULL[dayIndex];

  const roomQ = M.Room.findById(roomId);
  const room = await (roomQ && typeof roomQ.populate === 'function' ? execQuery(roomQ.populate('buildingId')) : execQuery(roomQ));
  if (!room) return { date: targetDateStr, day: dayNameFromDate, periods: [], room: null };

  const hallNo = room.hallNo || room.roomNumber || room.name || '';
  const calDay = await getCalendarDay(targetDateStr);

  // Mode 1 Saturday: follow assigned weekday if not a holiday
  if (dayIndex === 6) {
    const isSatHoliday = calDay?.details?.some(d => ['leave', 'holiday', 'vacation'].includes(d.dayType));
    if (!isSatHoliday) {
      const followed = await resolveSaturdayWeekday(targetDateStr, calDay);
      if (followed) dayNameFromDate = followed;
    }
  }

  // Home class designated to this room (fallback only for slots with no explicit room)
  const linkedClass = isModelQueryable(M.Class, 'findOne')
    ? await execQuery(M.Class.findOne({
        $or: [
          { roomId: room._id },
          ...(hallNo ? [{ hallNo: hallNo }] : [])
        ]
      }))
    : null;

  // Load overrides for the day across all classes so we catch both room_change INTO and OUT OF this room
  const { start: dayStart, end: dayEnd } = await getUtcDayBounds(targetDateStr);
  const allDayOverrides = isModelQueryable(M.Override, 'find')
    ? (await execQuery(M.Override.find({ date: { $gte: dayStart, $lte: dayEnd } })) || [])
    : [];

  // Timing sets
  const timingSets = isModelQueryable(M.TimingSet, 'find')
    ? (await execQuery(M.TimingSet.find({})) || [])
    : [];
  const defaultTimingSet = timingSets.find(ts => ts.isDefault) || timingSets[0] || null;
  const linkedTimingSet = linkedClass ? await getTimingSetForClass(linkedClass) : null;
  const applicableTimingSet = linkedTimingSet || defaultTimingSet;

  // Published WeekInstances for this week
  let weekInstances = [];
  if (isModelQueryable(M.WeekInstance, 'find')) {
    const wiQ = M.WeekInstance.find({
      weekStartDate: {
        $gte: new Date(dateObj.getTime() - 6 * 24 * 60 * 60 * 1000),
        $lte: dateObj
      },
      status: 'Published'
    });
    weekInstances = (await (typeof wiQ?.populate === 'function' ? execQuery(wiQ.populate('semesterTemplateId')) : execQuery(wiQ))) || [];
  } else if (isModelQueryable(M.WeekInstance, 'findOne')) {
    const singleWi = await execQuery(M.WeekInstance.findOne({
      weekStartDate: {
        $gte: new Date(dateObj.getTime() - 6 * 24 * 60 * 60 * 1000),
        $lte: dateObj
      },
      status: 'Published'
    }));
    if (singleWi) {
      if (singleWi.semesterTemplateId && isModelQueryable(M.SemesterTemplate, 'findById')) {
        const tplQ = M.SemesterTemplate.findById(singleWi.semesterTemplateId);
        singleWi.semesterTemplateId = await (typeof tplQ?.populate === 'function' ? execQuery(tplQ.populate('classId')) : execQuery(tplQ));
      }
      weekInstances = [singleWi];
    }
  }

  // Candidate classes (all active classes in DB when queryable, plus linkedClass, templates, overrides, weekInstances)
  const classMap = new Map();
  if (linkedClass && linkedClass._id) classMap.set(String(linkedClass._id), linkedClass);

  if (isModelQueryable(M.Class, 'find')) {
    const activeClasses = await execQuery(M.Class.find({ status: { $ne: 'Inactive' } })) || [];
    for (const c of activeClasses) {
      if (c && c._id) classMap.set(String(c._id), c);
    }
  }

  // Published SemesterTemplates
  let templates = [];
  if (isModelQueryable(M.SemesterTemplate, 'find')) {
    const tplQ = M.SemesterTemplate.find({
      status: 'published',
      $or: [
        { 'grid.roomId': roomId },
        ...(hallNo ? [{ 'grid.room': hallNo }] : []),
        ...(linkedClass ? [{ classId: linkedClass._id }] : [])
      ]
    });
    templates = (await (typeof tplQ?.populate === 'function' ? execQuery(tplQ.populate('classId')) : execQuery(tplQ))) || [];
    for (const t of templates) {
      if (t?.classId && typeof t.classId === 'object' && t.classId._id) {
        classMap.set(String(t.classId._id), t.classId);
      }
    }
  }

  // Ensure override classes are in classMap
  const missingClassIds = new Set();
  for (const ov of allDayOverrides) {
    if (ov.classId && !classMap.has(String(ov.classId))) missingClassIds.add(String(ov.classId));
  }
  if (missingClassIds.size > 0 && isModelQueryable(M.Class, 'find')) {
    const extraClasses = await execQuery(M.Class.find({ _id: { $in: Array.from(missingClassIds) } })) || [];
    for (const c of extraClasses) {
      if (c && c._id) classMap.set(String(c._id), c);
    }
  }

  const candidateClassIds = Array.from(classMap.keys());

  // Batch-load production timetables (respecting findOne test stubs when find is not stubbed)
  let batchTtMap = {};
  if (candidateClassIds.length > 0) {
    const isSecFindOneMocked = M.SectionTimetable && (
      Object.prototype.hasOwnProperty.call(M.SectionTimetable, 'findOne') ||
      (mongoose.Model && M.SectionTimetable.findOne !== mongoose.Model.findOne)
    );
    if (isSecFindOneMocked) {
      for (const cid of candidateClassIds) {
        try {
          batchTtMap[cid] = await getTimetable(cid, targetDateStr, { now: new Date() });
        } catch (_) {}
      }
    } else if (isModelQueryable(M.SectionTimetable, 'find')) {
      try {
        batchTtMap = await getBatchTimetables(candidateClassIds, targetDateStr);
      } catch (_) {
        batchTtMap = {};
      }
    } else if (isModelQueryable(M.SectionTimetable, 'findOne')) {
      for (const cid of candidateClassIds) {
        try {
          batchTtMap[cid] = await getTimetable(cid, targetDateStr);
        } catch (_) {}
      }
    }
  }

  // Manage x Matrix calendar slots for this date (Production, highest priority when present)
  const mxmDayMap = new Map();
  if (isModelQueryable(M.MxmDay, 'find') && candidateClassIds.length > 0) {
    try {
      const mxmDocs = await execQuery(M.MxmDay.find({ date: targetDateStr, env: 'production', classId: { $in: candidateClassIds } })) || [];
      for (const md of mxmDocs) {
        if (md && md.classId) mxmDayMap.set(String(md.classId), md);
      }
    } catch (_) {}
  }

  // DayInstances for this date (if queryable)
  const dayInstanceMap = new Map();
  if (isModelQueryable(M.DayInstance, 'find') && candidateClassIds.length > 0) {
    try {
      const dayDocs = await execQuery(M.DayInstance.find({ date: targetDateStr, classId: { $in: candidateClassIds } })) || [];
      for (const dd of dayDocs) {
        if (dd && dd.classId) dayInstanceMap.set(String(dd.classId), dd);
      }
    } catch (_) {}
  }

  // Cache timing set per class
  const timingSetCache = new Map();
  async function timingFor(cls) {
    if (!cls || !cls._id) return applicableTimingSet;
    const key = String(cls._id);
    if (timingSetCache.has(key)) return timingSetCache.get(key);
    const ts = (await getTimingSetForClass(cls)) || applicableTimingSet;
    timingSetCache.set(key, ts);
    return ts;
  }

  // Collect matching slots per period across all candidate classes
  const periodCandidates = new Map(); // periodNum -> Array<{ slot, classDoc, timingSet, priority }>
  function addCandidate(periodNum, resolvedSlot, classDoc, timingSet, priority) {
    if (!periodNum) return;
    if (!periodCandidates.has(periodNum)) periodCandidates.set(periodNum, []);
    periodCandidates.get(periodNum).push({ slot: resolvedSlot, classDoc, timingSet, priority });
  }

  // 1) WeekInstances (highest base priority when published for this week, unless Manage x Matrix has this class/date)
  const weekClassIds = new Set();
  for (const wi of weekInstances) {
    const wt = wi.semesterTemplateId && typeof wi.semesterTemplateId === 'object' ? wi.semesterTemplateId : null;
    const wiClass = (wt?.classId && typeof wt.classId === 'object') ? wt.classId : (wt?.classId ? classMap.get(String(wt.classId)) : null) || linkedClass;
    const wiClassId = wiClass?._id ? String(wiClass._id) : null;
    if (wiClassId && mxmDayMap.has(wiClassId)) continue;
    if (wiClassId) weekClassIds.add(wiClassId);
    const wiTiming = await timingFor(wiClass);

    const modList = Array.isArray(wi.modifiedSlots) ? wi.modifiedSlots : [];
    const gridList = Array.isArray(wt?.grid) ? wt.grid : [];
    const dayMods = modList.filter(g => g && g.day === dayNameFromDate);
    const dayGrid = gridList.filter(g => g && g.day === dayNameFromDate);

    // Determine periods covered in WeekInstance
    const seenWinPeriods = new Set();
    for (const g of [...dayMods, ...dayGrid]) {
      const pStart = Number(g.period || g.periodNumber || 0);
      const span = Math.max(1, Number(g.span || 1));
      for (let off = 0; off < span; off++) {
        const pNum = pStart + off;
        if (seenWinPeriods.has(pNum)) continue;
        // modifiedSlots take precedence over base grid for this period
        const raw = dayMods.find(m => slotCoversPeriod(m, pNum)) || dayGrid.find(m => slotCoversPeriod(m, pNum));
        if (!raw) continue;
        seenWinPeriods.add(pNum);

        let base = {
          classId: wiClass?._id,
          className: wiClass?.name || raw.section || '',
          subjectId: raw.subjectId,
          subjectName: raw.subject || raw.subjectName,
          teacherTrackId: raw.teacherTrackId,
          teacherName: raw.teacher || raw.teacherName,
          type: raw.type || (raw.isLab ? 'Lab' : 'Theory'),
          isLab: Boolean(raw.isLab || raw.type === 'Lab'),
          span: raw.span || 1,
          spanRootPeriod: raw.period,
          periodNumber: pNum,
          status: 'scheduled',
          room: raw.room || '',
          roomId: raw.roomId || null,
          combinedWith: raw.combinedWith || []
        };
        const ov = allDayOverrides.find(o => o.period === pNum && wiClassId && (String(o.classId) === wiClassId || String(o.originalSlot?.classId) === wiClassId));
        if (ov) base = applyOverride(base, ov, wiTiming);
        if (!slotMatchesRoom(base, roomId, hallNo, linkedClass, wiClassId)) continue;

        const hChk = checkClassHoliday(calDay, wiClass, wiTiming);
        if (hChk.isHoliday) continue;
        if (hChk.isHalfDay && ((hChk.maxPeriod && pNum > hChk.maxPeriod))) {
          base = { ...base, status: 'cancelled', note: 'Half-day schedule: afternoon classes cancelled' };
        }
        const resolved = buildResolvedSlot(base, wiTiming, wiClass, Boolean(ov));
        resolved.room = base.room || hallNo;
        resolved.roomId = base.roomId || roomId;
        resolved.combinedWith = base.combinedWith || [];
        addCandidate(pNum, resolved, wiClass, wiTiming, 3);
      }
    }
  }

  // 2) Candidate classes via Manage x Matrix (MxmDay) / DayInstance / SectionTimetable / SemesterTemplate
  for (const cid of candidateClassIds) {
    if (weekClassIds.has(cid)) continue;
    const cls = classMap.get(cid);
    const clsTiming = await timingFor(cls);
    const hChk = checkClassHoliday(calDay, cls, clsTiming);

    const classOverrides = allDayOverrides.filter(ov =>
      String(ov.classId) === cid || String(ov.originalSlot?.classId) === cid
    );

    const mxmDoc = mxmDayMap.get(cid);
    if (mxmDoc) {
      if (mxmDoc.dayType === 'leave') continue;
      const mxmSlots = Array.isArray(mxmDoc.slots) ? mxmDoc.slots : [];
      const handledMxmPeriods = new Set();
      for (const s of mxmSlots) {
        const pNum = Number(s.period || 0);
        if (!pNum || handledMxmPeriods.has(pNum)) continue;
        handledMxmPeriods.add(pNum);

        const isExam = s.state === 'exam' && s.exam;
        const slotData = (s.now && (s.now.subject || s.now.hall || s.now.teacher || s.now.roomId))
          ? s.now
          : (s.base || {});
        const isFreeSlot = !isExam && s.state !== 'cancelled' && (s.kind === 'free' || !slotData.subject);
        if (isFreeSlot) continue;

        const isSub = s.state === 'sub' && s.sub && s.sub.status !== 'cancelled' && s.sub.toName;
        let base = {
          classId: cls._id,
          className: cls.name || mxmDoc.className || '',
          subjectId: slotData.subjectId || null,
          subjectName: isExam ? (s.exam.title || slotData.subject || 'Exam') : (slotData.subject || ''),
          teacherTrackId: isSub ? (s.sub.toTrackId || slotData.teacherTrackId || '') : (slotData.teacherTrackId || ''),
          teacherName: isExam ? (s.exam.invigilator || slotData.teacher || '') : (isSub ? s.sub.toName : (slotData.teacher || '')),
          type: isExam ? 'Exam' : (s.kind === 'lab' || slotData.isLab ? 'Lab' : 'Theory'),
          isLab: Boolean(s.kind === 'lab' || slotData.isLab),
          span: s.span || slotData.span || 1,
          spanRootPeriod: s.spanRootPeriod || pNum,
          periodNumber: pNum,
          status: s.state === 'cancelled' ? 'cancelled' : 'scheduled',
          room: isExam ? (s.exam.hall || slotData.hall || '') : (slotData.hall || ''),
          roomId: slotData.roomId || null,
          isSubstituted: Boolean(isSub),
          combinedWith: []
        };

        const ov = classOverrides.find(o => Number(o.period) === pNum);
        if (ov) base = applyOverride(base, ov, clsTiming);

        if (!slotMatchesRoom(base, roomId, hallNo, linkedClass, cid)) continue;

        if (hChk.isHalfDay && hChk.maxPeriod && pNum > hChk.maxPeriod) {
          base = { ...base, status: 'cancelled', note: 'Half-day schedule: afternoon classes cancelled' };
        }

        const resolved = buildResolvedSlot(base, clsTiming, cls, Boolean(ov));
        resolved.room = base.room || hallNo;
        resolved.roomId = base.roomId || roomId;
        resolved.combinedWith = base.combinedWith || [];
        addCandidate(pNum, resolved, cls, clsTiming, 4);
      }
      continue;
    }

    if (hChk.isHoliday) continue;

    const dayDoc = dayInstanceMap.get(cid);
    const secTt = batchTtMap[cid] || null;
    let rawSlotsForDay = [];
    let sourcePriority = 2;

    if (dayDoc && Array.isArray(dayDoc.slots) && dayDoc.slots.length > 0) {
      rawSlotsForDay = dayDoc.slots;
      sourcePriority = 3;
    } else if (secTt && secTt.slots) {
      rawSlotsForDay = TTBlocks.blocksOf(secTt.slots).filter(s => s && dayFull(s.day) === dayNameFromDate);
      sourcePriority = 2;
    } else if (!secTt || !secTt.hasSectionTimetable) {
      const tpl = templates.find(t => String(t.classId?._id || t.classId) === cid);
      if (tpl && Array.isArray(tpl.grid)) {
        rawSlotsForDay = tpl.grid.filter(g => g && dayFull(g.day) === dayNameFromDate);
        sourcePriority = 1;
      }
    }

    const handledPeriods = new Set();
    for (const raw of rawSlotsForDay) {
      const pStart = Number(raw.period || raw.periodNumber || 0);
      const span = Math.max(1, Number(raw.span || raw.duration || 1));
      for (let off = 0; off < span; off++) {
        const pNum = pStart + off;
        if (handledPeriods.has(pNum)) continue;
        handledPeriods.add(pNum);

        let base = {
          classId: cls._id,
          className: cls.name || raw.section || '',
          subjectId: raw.subjectId,
          subjectName: raw.subject || raw.subjectName,
          teacherTrackId: raw.teacherTrackId,
          teacherName: raw.teacher || raw.teacherName,
          type: raw.type || (raw.isLab ? 'Lab' : 'Theory'),
          isLab: Boolean(raw.isLab || raw.type === 'Lab'),
          span: raw.span || 1,
          spanRootPeriod: raw.spanRootPeriod || raw.period || pStart,
          periodNumber: pNum,
          status: raw.isCancelled ? 'cancelled' : 'scheduled',
          room: raw.room || raw.hallNo || '',
          roomId: raw.roomId || null,
          combinedWith: Array.isArray(raw.combinedWith) ? raw.combinedWith : []
        };

        const ov = classOverrides.find(o => Number(o.period) === pNum);
        if (ov) base = applyOverride(base, ov, clsTiming);

        if (!slotMatchesRoom(base, roomId, hallNo, linkedClass, cid)) continue;

        if (hChk.isHalfDay && hChk.maxPeriod && pNum > hChk.maxPeriod) {
          base = { ...base, status: 'cancelled', note: 'Half-day schedule: afternoon classes cancelled' };
        }

        const resolved = buildResolvedSlot(base, clsTiming, cls, Boolean(ov));
        resolved.room = base.room || hallNo;
        resolved.roomId = base.roomId || roomId;
        resolved.combinedWith = base.combinedWith || [];
        addCandidate(pNum, resolved, cls, clsTiming, sourcePriority);
      }
    }

    // Check incoming room_change overrides into this room for periods where class had no base slot in rawSlotsForDay
    for (const ov of classOverrides) {
      if (ov.type === 'room_change' && ov.newSlot && !handledPeriods.has(Number(ov.period))) {
        const pNum = Number(ov.period);
        const candidateNew = {
          classId: cls._id,
          className: cls.name || '',
          subjectId: ov.newSlot.subjectId,
          subjectName: ov.newSlot.subject || ov.newSlot.subjectName || '',
          teacherTrackId: ov.newSlot.teacherTrackId || '',
          teacherName: ov.newSlot.teacher || ov.newSlot.teacherName || '',
          type: ov.newSlot.type || 'Theory',
          isLab: Boolean(ov.newSlot.isLab || ov.newSlot.type === 'Lab'),
          span: 1,
          spanRootPeriod: pNum,
          periodNumber: pNum,
          status: 'scheduled',
          room: ov.newSlot.room || ov.newSlot.hallNo || '',
          roomId: ov.newSlot.roomId || null,
          overrideId: ov._id,
          note: ov.reason || 'Room relocated'
        };
        if (slotMatchesRoom(candidateNew, roomId, hallNo, linkedClass, cid)) {
          const resolved = buildResolvedSlot(candidateNew, clsTiming, cls, true);
          resolved.room = candidateNew.room || hallNo;
          resolved.roomId = candidateNew.roomId || roomId;
          addCandidate(pNum, resolved, cls, clsTiming, 4);
        }
      }
    }
  }

  // Build union of period numbers from applicableTimingSet and any occupied periods
  const allPeriods = new Set();
  const validPeriodNumbers = new Set(
    (applicableTimingSet?.periods || [])
      .filter(p => !p.isBreak && (p.periodNumber || p.number))
      .map(p => Number(p.periodNumber || p.number))
  );
  if (validPeriodNumbers.size > 0) {
    validPeriodNumbers.forEach(p => allPeriods.add(p));
  } else {
    for (let p = 1; p <= 8; p++) allPeriods.add(p);
  }
  for (const pNum of periodCandidates.keys()) {
    allPeriods.add(pNum);
  }

  const to12h = (timeStr) => {
    if (!timeStr) return '';
    const parts = String(timeStr).split(':');
    let h = parseInt(parts[0], 10);
    if (isNaN(h)) return timeStr;
    const m = (parts[1] || '00').slice(0, 2);
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${h}:${m} ${ampm}`;
  };

  const linkedHoliday = linkedClass ? checkClassHoliday(calDay, linkedClass, applicableTimingSet) : { isHoliday: dayIndex === 0 };
  const periods = [];
  const sortedPeriodNums = Array.from(allPeriods).sort((a, b) => a - b);

  for (const periodNum of sortedPeriodNums) {
    const candidates = periodCandidates.get(periodNum) || [];

    // Detect & log double-booking if multiple distinct classes claim this room & period (excluding cancelled and combined partners)
    const activeCandidates = candidates.filter(c => c.slot.status !== 'cancelled');
    if (activeCandidates.length > 1) {
      const distinctByClass = new Map();
      for (const c of activeCandidates) {
        const key = String(c.slot.classId || c.slot.className || '');
        if (key && !distinctByClass.has(key)) distinctByClass.set(key, c);
      }
      if (distinctByClass.size > 1) {
        const list = Array.from(distinctByClass.values());
        const isCombinedGroup = list.every((c, i) => {
          const partners = (c.slot.combinedWith || []).map(x => String(x).trim().toLowerCase());
          return list.some((other, j) => i !== j && partners.includes(String(other.slot.className || '').trim().toLowerCase()));
        });
        if (!isCombinedGroup) {
          const classNames = list.map(c => c.slot.className || c.slot.classId).join(' vs ');
          const dedupeKey = `${targetDateStr}:${String(room._id)}:${periodNum}:${classNames}`;
          console.warn(`[TimetableResolver] Room conflict on ${targetDateStr} in ${hallNo || room._id} Period ${periodNum}: ${classNames}`);
          if (!loggedRoomConflicts.has(dedupeKey)) {
            loggedRoomConflicts.add(dedupeKey);
            if (loggedRoomConflicts.size > 500) loggedRoomConflicts.clear();
            if (mongoose.connection && mongoose.connection.readyState === 1) {
              logAction(
                'SYSTEM', 'Timetable Resolver', 'system',
                'Room Double-Booking Detected',
                `Multiple classes scheduled in Room ${hallNo || room._id} on ${targetDateStr} Period ${periodNum}: ${classNames}`,
                'timetable', 'warn', '127.0.0.1', 'RESOLVER',
                { module: 'timetable', subType: 'room-conflict', roomId: room._id, hallNo, date: targetDateStr, period: periodNum, classes: list.map(c => c.slot.className) }
              ).catch(() => {});
            }
          }
        }
      }
    }

    // Pick winner deterministically: highest priority, then linkedClass if tied
    candidates.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      const aHome = linkedClass && String(a.slot.classId) === String(linkedClass._id) ? 1 : 0;
      const bHome = linkedClass && String(b.slot.classId) === String(linkedClass._id) ? 1 : 0;
      return bHome - aHome;
    });

    const winner = candidates[0] || null;
    const baseTp = applicableTimingSet?.periods?.find(p => (p.periodNumber || p.number) === periodNum);
    const pLabel = winner ? winner.slot.label : (baseTp?.label || `Period ${periodNum}`);
    const pStart = winner ? winner.slot.start : (baseTp?.start || '');
    const pEnd = winner ? winner.slot.end : (baseTp?.end || '');
    const pTime12 = winner ? winner.slot.time12 : (pStart && pEnd ? `${to12h(pStart)} – ${to12h(pEnd)}` : '');

    if (!winner) {
      periods.push({
        period: periodNum,
        periodLabel: pLabel,
        start: pStart,
        end: pEnd,
        time12: pTime12,
        isHoliday: Boolean(linkedHoliday.isHoliday),
        holidayReason: linkedHoliday.reason || undefined,
        slot: null
      });
      continue;
    }

    periods.push({
      period: periodNum,
      periodLabel: pLabel,
      start: pStart,
      end: pEnd,
      time12: pTime12,
      timingSetId: winner.timingSet?._id || null,
      timingSetCode: winner.timingSet?.code || '',
      timingSetName: winner.timingSet?.name || '',
      isHoliday: false,
      slot: winner.slot
    });
  }

  periods.sort((a, b) => a.period - b.period);

  return {
    date: targetDateStr,
    day: dayNameFromDate,
    room: {
      id: room._id,
      hallNo: hallNo,
      name: room.name,
      buildingName: room.buildingName || room.buildingId?.name || '',
      floor: room.floor,
      capacity: room.capacity
    },
    linkedClass: linkedClass ? {
      id: linkedClass._id,
      name: linkedClass.name,
      section: linkedClass.section,
      batch: linkedClass.batch,
      year: linkedClass.year,
      deptName: linkedClass.deptName
    } : null,
    timingSet: applicableTimingSet,
    periods
  };
}

/**
 * Get current/next period context for a room (for board display)
 */
async function resolveRoomCurrentContext(roomId, customTime = null) {
  const { dateStr, hhmm: currentTime24 } = await nowParts(customTime || new Date());

  const schedule = await resolveRoomDaySchedule(roomId, dateStr);

  const timingSets = isModelQueryable(M.TimingSet, 'find')
    ? (await execQuery(M.TimingSet.find({})) || [])
    : [];
  const defaultTimingSet = timingSets.find(ts => ts.isDefault) || timingSets[0] || null;
  let applicableTimingSet = schedule.timingSet || defaultTimingSet;
  let periods = applicableTimingSet?.periods || [];

  const to12h = (timeStr) => {
    if (!timeStr) return '';
    const parts = String(timeStr).split(':');
    let h = parseInt(parts[0], 10);
    if (isNaN(h)) return timeStr;
    const m = (parts[1] || '00').slice(0, 2);
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${h}:${m} ${ampm}`;
  };

  // First check if an occupied room slot covers currentTime24 under its occupant class's timing set
  let currentSlot = null;
  let currentPeriod = null;
  let scheduleStatus = 'free';

  const activePeriodMatch = schedule.periods.find(p =>
    p.slot && p.slot.status !== 'cancelled' && p.slot.start && p.slot.end &&
    currentTime24 >= p.slot.start && currentTime24 <= p.slot.end
  );

  if (activePeriodMatch) {
    currentSlot = activePeriodMatch.slot;
    scheduleStatus = 'in_class';
    if (activePeriodMatch.timingSetId) {
      const occTs = timingSets.find(ts => String(ts._id) === String(activePeriodMatch.timingSetId));
      if (occTs) {
        applicableTimingSet = occTs;
        periods = occTs.periods || [];
      }
    }
    currentPeriod = {
      periodNumber: activePeriodMatch.period,
      number: activePeriodMatch.period,
      label: activePeriodMatch.periodLabel || `Period ${activePeriodMatch.period}`,
      start: activePeriodMatch.slot.start,
      end: activePeriodMatch.slot.end,
      isBreak: false
    };
  } else {
    const firstSlot = periods.find(p => !p.isBreak && p.start);
    const lastSlot = [...periods].reverse().find(p => !p.isBreak && p.end);

    if (firstSlot && currentTime24 < firstSlot.start) {
      scheduleStatus = 'pre_class';
      currentPeriod = firstSlot;
    } else if (lastSlot && currentTime24 > lastSlot.end) {
      scheduleStatus = 'day_ended';
    } else {
      for (const p of periods) {
        if (currentTime24 >= p.start && currentTime24 <= p.end) {
          currentPeriod = p;
          scheduleStatus = p.isBreak ? 'break' : 'free';
          break;
        }
      }
    }

    if (currentPeriod && !currentPeriod.isBreak) {
      const pNum = currentPeriod.periodNumber || currentPeriod.number;
      const pEntry = schedule.periods.find(p => p.period === pNum);
      if (pEntry && pEntry.slot) {
        currentSlot = pEntry.slot;
        scheduleStatus = 'in_class';
      }
    }
  }

  // Find next non-break period
  let nextPeriod = null;
  const curPeriodNum = currentPeriod ? (currentPeriod.periodNumber || currentPeriod.number) : null;
  if (currentPeriod) {
    const currentIndex = periods.findIndex(p => (p.periodNumber || p.number) === curPeriodNum);
    if (currentIndex >= 0) {
      for (let j = currentIndex + 1; j < periods.length; j++) {
        if (!periods[j].isBreak) {
          nextPeriod = periods[j];
          break;
        }
      }
    }
  } else if (scheduleStatus === 'pre_class') {
    nextPeriod = periods.find(p => !p.isBreak && p.start);
  }

  let nextSlot = null;
  if (nextPeriod) {
    const nextPeriodNum = nextPeriod.periodNumber || nextPeriod.number;
    const p = schedule.periods.find(x => x.period === nextPeriodNum);
    if (p && p.slot) nextSlot = p.slot;
  }

  // Find next time this room is actually occupied today (after current period, or from start if pre_class)
  const nextOccupiedEntry = schedule.periods.find(p =>
    p.slot && p.slot.status !== 'cancelled' &&
    (curPeriodNum == null || scheduleStatus === 'pre_class' ? p.period >= (curPeriodNum || 1) : p.period > curPeriodNum)
  ) || null;
  const nextRoomUse = nextOccupiedEntry ? {
    period: nextOccupiedEntry.period,
    time12: nextOccupiedEntry.slot.time12,
    subject: nextOccupiedEntry.slot.subjectName,
    teacher: nextOccupiedEntry.slot.teacherName,
    className: nextOccupiedEntry.slot.className,
    type: nextOccupiedEntry.slot.type
  } : null;

  // Determine state for frozen contract
  let state = scheduleStatus;
  if (currentSlot && !currentPeriod?.isBreak) state = 'in_class';
  else if (currentPeriod?.isBreak) state = 'break';
  else if (schedule.periods.some(p => p.isHoliday) && !schedule.periods.some(p => p.slot)) state = 'holiday';

  // Upcoming slots for the current occupant class (using resolveClassDaySchedule, with room names)
  let occupantUpcoming = [];
  if (state === 'in_class' && currentSlot && currentSlot.classId) {
    try {
      const classDay = await resolveClassDaySchedule(currentSlot.classId, dateStr);
      const occPeriods = classDay?.timingSet?.periods || applicableTimingSet?.periods || [];
      if (classDay && classDay.slots instanceof Map) {
        const sortedSlots = Array.from(classDay.slots.values())
          .filter(s => s && !s.isSpanContinuation && Number(s.period) >= Number(curPeriodNum || 1))
          .sort((a, b) => Number(a.period) - Number(b.period));

        occupantUpcoming = sortedSlots.slice(0, 4).map(s => {
          const pNum = Number(s.period);
          const span = Math.max(1, Number(s.span || 1));
          const pStartObj = occPeriods.find(tp => (tp.periodNumber || tp.number) === pNum);
          const pEndObj = occPeriods.find(tp => (tp.periodNumber || tp.number) === (pNum + span - 1));
          const start = pStartObj?.start || '';
          const end = pEndObj?.end || '';
          const time12 = start && end ? `${to12h(start)} – ${to12h(end)}` : '';
          return {
            period: pNum,
            label: pStartObj?.label || `Period ${pNum}`,
            start,
            end,
            time12,
            classId: String(currentSlot.classId),
            className: classDay.className || currentSlot.className || '',
            subjectName: s.subject || '',
            teacherName: s.teacher || '',
            room: s.room || schedule.room?.hallNo || '',
            roomId: s.roomId ? String(s.roomId) : '',
            type: s.type || (s.isLab ? 'Lab' : 'Theory'),
            status: s.isCancelled ? 'cancelled' : (s.isSubstituted ? 'substituted' : 'scheduled'),
            isCurrent: pNum === Number(curPeriodNum)
          };
        });
      }
    } catch (_) {
      occupantUpcoming = [];
    }
  }

  return {
    state,
    room: {
      ...schedule.room,
      linkedClass: schedule.linkedClass
    },
    linkedClass: schedule.linkedClass,
    timingSet: applicableTimingSet ? {
      id: applicableTimingSet._id,
      name: applicableTimingSet.name,
      code: applicableTimingSet.code,
      periods: applicableTimingSet.periods
    } : null,
    schedule: schedule.periods,
    occupantUpcoming,
    nextRoomUse,
    period: currentPeriod ? {
      periodNumber: currentPeriod.periodNumber || currentPeriod.number,
      label: currentPeriod.label,
      start: currentPeriod.start,
      end: currentPeriod.end,
      time12: `${to12h(currentPeriod.start)} – ${to12h(currentPeriod.end)}`,
      isBreak: currentPeriod.isBreak || false
    } : null,
    slot: currentSlot,
    next: nextSlot ? {
      period: nextSlot.period,
      time12: nextSlot.time12,
      subject: nextSlot.subjectName,
      teacher: nextSlot.teacherName,
      section: nextSlot.className || schedule.linkedClass?.name || '',
      className: nextSlot.className || '',
      room: nextSlot.room || schedule.room?.hallNo || '',
      type: nextSlot.type,
      isFree: false
    } : (nextPeriod ? {
      period: nextPeriod.periodNumber || nextPeriod.number,
      time12: `${to12h(nextPeriod.start)} – ${to12h(nextPeriod.end)}`,
      subject: 'Room free',
      teacher: nextRoomUse ? `Next used ${nextRoomUse.time12} · ${nextRoomUse.className}` : 'No more classes today',
      section: '',
      type: 'Free',
      isFree: true,
      nextUsed: nextRoomUse
    } : null),
    session: (isModelQueryable(M.QuickPassSession, 'findOne') || isModelQueryable(M.LiveSession, 'findOne'))
      ? await require('./boardSessionBuilder').buildBoardSessionPayload(roomId).catch(() => null)
      : null,
    serverTime: new Date().toISOString()
  };
}

/**
 * Resolves authoritative daily timetable schedule for a given class and date.
 * Priority:
 * DayInstance (resolved authoritative per-date daily schedule)
 * Published SemesterTemplate (with fallback to approved or draft)
 * getTimetable (production section timetable slots)
 * Timetable (core timetable slots)
 * Applies Overrides (cancellations, substitute teachers, room changes).
 */
async function resolveClassDaySchedule(classId, dateStr = null, dateBounds = null, classDoc = null) {
  const targetDateStr = dateStr || await todayInInstitutionTz();
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const dayAbbrs = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const [qY, qM, qD] = targetDateStr.split('-').map(Number);
  const dateUtc = new Date(Date.UTC(qY, qM - 1, qD, 12, 0, 0));
  const dayOfWeekIndex = dateUtc.getUTCDay();
  let dayName = dayNames[dayOfWeekIndex];
  let dayAbbr = dayAbbrs[dayOfWeekIndex];

  // Resolve Class document
  let cls = classDoc;
  if (!cls && classId) {
    cls = await M.Class.findById(classId).lean();
  }

  // Check Holiday
  const calDay = await getCalendarDay(targetDateStr);

  // Timing Set
  const timingSet = await getTimingSetForClass(cls);

  // Mode 1 Saturday: follows a weekday (SAT-1, SAT-2, SAT-7)
  if (dayOfWeekIndex === 6) {
    const isHoliday = calDay?.details?.some(d => ['leave', 'holiday', 'vacation'].includes(d.dayType));
    if (!isHoliday) {
      const followedWeekday = await resolveSaturdayWeekday(targetDateStr, calDay);
      if (followedWeekday) {
        dayName = followedWeekday;
        dayAbbr = followedWeekday.slice(0, 3);
      }
    }
  }

  const holidayCheck = cls
    ? checkClassHoliday(calDay, cls, timingSet)
    : { isHoliday: dayOfWeekIndex === 0, reason: dayOfWeekIndex === 0 ? 'Sunday' : null };

  const resolvedSlots = new Map();

  if (cls && cls._id) {
    const cId = cls._id;

    // 0. Manage x Matrix calendar slots (MxmDay, Production)
    let mxmHandled = false;
    if (isModelQueryable(M.MxmDay, 'findOne')) {
      const mxmDoc = await execQuery(M.MxmDay.findOne({ classId: cId, date: targetDateStr, env: 'production' }));
      if (mxmDoc) {
        mxmHandled = true;
        if (mxmDoc.dayType !== 'leave' && Array.isArray(mxmDoc.slots)) {
          mxmDoc.slots.forEach(s => {
            const p = Number(s.period || 0);
            if (!p) return;
            const isExam = s.state === 'exam' && s.exam;
            const slotData = (s.now && (s.now.subject || s.now.hall || s.now.teacher || s.now.roomId))
              ? s.now
              : (s.base || {});
            const isFreeSlot = !isExam && s.state !== 'cancelled' && (s.kind === 'free' || !slotData.subject);
            if (isFreeSlot) return;
            const isSub = s.state === 'sub' && s.sub && s.sub.status !== 'cancelled' && s.sub.toName;
            resolvedSlots.set(p, {
              period: p,
              span: Math.max(1, Number(s.span || slotData.span || 1)),
              spanRootPeriod: s.spanRootPeriod || p,
              spanIndex: s.isSpanContinuation && s.spanRootPeriod ? Math.max(0, p - s.spanRootPeriod) : 0,
              isSpanContinuation: Boolean(s.isSpanContinuation),
              subject: isExam ? (s.exam.title || slotData.subject || 'Exam') : (slotData.subject || ''),
              subjectCode: slotData.subjectCode || '',
              subjectId: slotData.subjectId || null,
              teacher: isExam ? (s.exam.invigilator || slotData.teacher || '') : (isSub ? s.sub.toName : (slotData.teacher || '')),
              teacherId: isSub ? (s.sub.toId || slotData.teacherId || null) : (slotData.teacherId || null),
              teacherTrackId: isSub ? (s.sub.toTrackId || slotData.teacherTrackId || '') : (slotData.teacherTrackId || ''),
              room: isExam ? (s.exam.hall || slotData.hall || '') : (slotData.hall || ''),
              roomId: slotData.roomId || null,
              isLab: Boolean(s.kind === 'lab' || slotData.isLab),
              type: isExam ? 'Exam' : (s.kind === 'lab' || slotData.isLab ? 'Lab' : 'Theory'),
              isCancelled: s.state === 'cancelled',
              isSubstituted: Boolean(isSub),
              substituteTeacher: isSub ? s.sub.toName : '',
              substituteTeacherTrackId: isSub ? (s.sub.toTrackId || '') : '',
              note: slotData.note || '',
              source: 'MxmDay'
            });
          });
        }
      }
    }

    // DayInstance
    const dayDoc = !mxmHandled ? await M.DayInstance.findOne({ classId: cId, date: targetDateStr }).lean() : null;
    if (dayDoc && Array.isArray(dayDoc.slots) && dayDoc.slots.length > 0) {
      dayDoc.slots.forEach(s => {
        const p = Number(s.period || s.periodNumber || 1);
        const span = Math.max(1, Number(s.span || 1));
        for (let offset = 0; offset < span; offset++) {
          const currentP = p + offset;
          resolvedSlots.set(currentP, {
            period: currentP,
            span,
            spanRootPeriod: p,
            spanIndex: offset,
            isSpanContinuation: offset > 0,
            subject: s.subject || s.subjectName || '',
            subjectCode: s.subjectCode || '',
            subjectId: s.subjectId || null,
            teacher: s.teacher || s.teacherName || '',
            teacherId: s.teacherId || null,
            teacherTrackId: s.teacherTrackId || '',
            room: s.room || '',
            roomId: s.roomId || null,
            isLab: Boolean(s.isLab),
            type: s.type || (s.isLab ? 'Lab' : 'Theory'),
            isCancelled: Boolean(s.isCancelled),
            isSubstituted: Boolean(s.isSubstituted),
            substituteTeacher: s.substituteTeacher || '',
            substituteTeacherTrackId: s.substituteTeacherTrackId || '',
            note: s.note || '',
            source: 'DayInstance'
          });
        }
      });
    }

    // Date-aware getTimetable (Primary source: versioned Production / preview commit)
    if (!mxmHandled && resolvedSlots.size === 0) {
      const secDoc = await getTimetable(cId, targetDateStr);
      if (secDoc && secDoc.slots && typeof secDoc.slots === 'object') {
        Object.entries(TTBlocks.toSlotsObj(secDoc.slots)).forEach(([k, raw]) => {
          if (!raw) return;
          const sDay = raw.day ? String(raw.day).trim().toLowerCase() : '';
          if (sDay === dayName.toLowerCase() || sDay === dayAbbr.toLowerCase()) {
            const p = typeof raw.period === 'number'
              ? raw.period
              : (parseInt(String(raw.period || k).replace(/\D/g, ''), 10) || 1);
            const span = Math.max(1, Number(raw.span || raw.duration || 1));
            const rootP = Number(raw.spanRootPeriod || p);
            const isCont = Boolean(raw.isSpanContinuation || (raw.spanIndex > 0));
            const spanIdx = Number(raw.spanIndex || (p - rootP) || 0);

            resolvedSlots.set(p, {
              period: p,
              span,
              spanRootPeriod: rootP,
              spanIndex: spanIdx,
              isSpanContinuation: isCont,
              subject: raw.subject || raw.subjectName || '',
              subjectCode: raw.subjectCode || '',
              subjectId: raw.subjectId || null,
              teacher: raw.teacher || raw.teacherName || '',
              teacherId: raw.teacherId || null,
              teacherTrackId: raw.teacherTrackId || '',
              room: raw.room || raw.hallNo || '',
              roomId: raw.roomId || null,
              isLab: Boolean(raw.isLab || raw.type === 'Lab'),
              type: raw.type || (raw.isLab ? 'Lab' : 'Theory'),
              combinedWith: Array.isArray(raw.combinedWith) ? raw.combinedWith : [],
              activityLabel: raw.activityLabel || '',
              note: raw.note || '',
              source: secDoc.source || 'SectionTimetable'
            });
          }
        });
      }
    }

    // Published SemesterTemplate fallback only if getTimetable returned nothing (e.g. unmigrated class)
    // Never fall back if a SectionTimetable exists for this class, so deleted sessions are never resurrected
    let hasLiveSection = false;
    if (M.SectionTimetable && typeof M.SectionTimetable.exists === 'function') {
      try {
        hasLiveSection = Boolean(await M.SectionTimetable.exists({ classId: cId }));
      } catch (_) {}
    }
    if (resolvedSlots.size === 0 && !hasLiveSection) {
      const qTpl = M.SemesterTemplate.findOne({
        classId: cId,
        status: 'published'
      });
      const template = await (
        typeof qTpl?.sort === 'function'
          ? qTpl.sort({ version: -1, createdAt: -1 }).lean()
          : (typeof qTpl?.lean === 'function' ? qTpl.lean() : qTpl)
      );

      if (template && Array.isArray(template.grid) && template.grid.length > 0) {
        const dayGrid = template.grid.filter(s => {
          const sDay = s.day ? String(s.day).trim().toLowerCase() : '';
          return sDay === dayName.toLowerCase() || sDay === dayAbbr.toLowerCase();
        });

        dayGrid.forEach(s => {
          const p = Number(s.period || s.periodNumber || 1);
          const span = Math.max(1, Number(s.span || s.duration || 1));
          for (let offset = 0; offset < span; offset++) {
            const currentP = p + offset;
            resolvedSlots.set(currentP, {
              period: currentP,
              span,
              spanRootPeriod: p,
              spanIndex: offset,
              isSpanContinuation: offset > 0,
              subject: s.subject || s.subjectName || '',
              subjectCode: s.subjectCode || '',
              subjectId: s.subjectId || null,
              teacher: s.teacher || s.teacherName || '',
              teacherId: s.teacherId || null,
              teacherTrackId: s.teacherTrackId || '',
              room: s.room || s.hallNo || '',
              roomId: s.roomId || null,
              isLab: Boolean(s.isLab || s.type === 'Lab'),
              type: s.type || (s.isLab ? 'Lab' : 'Theory'),
              combinedWith: Array.isArray(s.combinedWith) ? s.combinedWith : [],
              activityLabel: s.activityLabel || '',
              note: s.note || '',
              source: 'SemesterTemplate'
            });
          }
        });
      }
    }

    // Timetable (core model)
    if (resolvedSlots.size === 0) {
      const rawTimetables = await M.Timetable.find({
        classId: cId,
        day: { $in: [dayAbbr, dayName] }
      }).sort({ start: 1 }).lean();

      if (rawTimetables && rawTimetables.length > 0) {
        rawTimetables.forEach((s, idx) => {
          const p = idx + 1;
          resolvedSlots.set(p, {
            period: p,
            span: 1,
            spanRootPeriod: p,
            spanIndex: 0,
            isSpanContinuation: false,
            subject: s.subjectName || '',
            subjectId: s.subjectId || null,
            teacher: s.teacherName || '',
            teacherTrackId: s.trackId || '',
            activityLabel: s.activityLabel || '',
            room: '',
            type: 'Theory',
            isLab: false,
            source: 'Timetable'
          });
        });
      }
    }

    // Overrides for this date
    const bounds = dateBounds || await getUtcDayBounds(targetDateStr);
    const overrides = await M.Override.find({
      classId: cId,
      date: { $gte: bounds.start, $lte: bounds.end }
    }).lean();

    if (overrides && overrides.length > 0) {
      overrides.forEach(ov => {
        const p = Number(ov.period);
        const existing = resolvedSlots.get(p) || {
          period: p,
          span: 1,
          spanRootPeriod: p,
          spanIndex: 0,
          isSpanContinuation: false
        };

        if (ov.type === 'cancelled') {
          existing.isCancelled = true;
          existing.status = 'cancelled';
          existing.note = ov.reason || 'Period cancelled';
          existing.overrideId = ov._id;
        } else if (ov.type === 'substitute') {
          const newSlot = ov.newSlot || {};
          existing.isSubstituted = true;
          existing.status = 'substituted';
          existing.originalTeacher = existing.teacher;
          existing.substituteTeacher = newSlot.teacher || newSlot.teacherName || '';
          existing.substituteTeacherTrackId = newSlot.teacherTrackId || '';
          existing.teacher = newSlot.teacher || newSlot.teacherName || existing.teacher;
          existing.teacherTrackId = newSlot.teacherTrackId || existing.teacherTrackId;
          if (newSlot.subject) existing.subject = newSlot.subject;
          if (newSlot.room) existing.room = newSlot.room;
          existing.note = ov.reason || `Substitute: ${existing.teacher}`;
          existing.overrideId = ov._id;
        } else if (ov.type === 'room_change') {
          const newSlot = ov.newSlot || {};
          existing.room = newSlot.room || newSlot.hallNo || existing.room;
          existing.note = ov.reason || 'Room relocated';
          existing.overrideId = ov._id;
        }
        resolvedSlots.set(p, existing);
      });
    }
  }

  // Handle half-day schedule: cancel afternoon slots past lunch (TIM-6)
  if (holidayCheck.isHalfDay) {
    resolvedSlots.forEach((slot, p) => {
      const pNum = Number(slot.periodNumber || slot.period || p);
      if (holidayCheck.maxPeriod && pNum > holidayCheck.maxPeriod) {
        slot.isCancelled = true;
        slot.status = 'cancelled';
        slot.note = 'Half-day schedule: afternoon classes cancelled';
      }
    });
  }

  // Calculate max period
  let maxPeriod = 0;
  resolvedSlots.forEach((slot, p) => {
    if (p > maxPeriod) maxPeriod = p;
    const endP = (slot.spanRootPeriod || slot.period || p) + (slot.span || 1) - 1;
    if (endP > maxPeriod) maxPeriod = endP;
  });

  if (timingSet && Array.isArray(timingSet.periods)) {
    timingSet.periods.forEach(tp => {
      if (!tp.isBreak) {
        const pNum = Number(tp.periodNumber || tp.number || 0);
        if (pNum > maxPeriod) maxPeriod = pNum;
      }
    });
  }

  return {
    classId: cls ? cls._id : classId,
    className: cls ? cls.name : '',
    date: targetDateStr,
    dayName,
    dayAbbr,
    isHoliday: holidayCheck.isHoliday,
    holidayReason: holidayCheck.reason || '',
    isHalfDay: holidayCheck.isHalfDay || false,
    halfDayEnd: holidayCheck.halfDayEnd || null,
    halfDayMaxPeriod: holidayCheck.maxPeriod || null,
    timingSet,
    slots: resolvedSlots,
    maxPeriod
  };
}


/**
 * Resolves the HoD Teacher document for a given department ID.
 * Follows the 3-step resolution:
 * Direct Teacher ID on dept.hodId
 * Shadow User ID on dept.hodId -> match Teacher by username or trackId
 * Fallback via deptId & isHod or department name & isHod
 */
async function resolveHodTeacher(deptId) {
  if (!deptId) return null;
  const dept = await M.Department.findById(deptId).lean();
  if (!dept) return null;

  if (dept.hodId) {
    // Direct Teacher lookup
    const teacher = await M.Teacher.findById(dept.hodId).lean();
    if (teacher) return teacher;

    // Shadow User lookup
    const user = await M.User.findById(dept.hodId).lean();
    if (user) {
      const orClauses = [];
      if (user.username) orClauses.push({ username: user.username });
      if (user.trackId) orClauses.push({ trackId: user.trackId });
      if (orClauses.length > 0) {
        const hodFromUser = await M.Teacher.findOne({ $or: orClauses }).lean();
        if (hodFromUser) return hodFromUser;
      }
    }
  }

  // Fallback via deptId & isHod or department name & isHod
  const fallbackQuery = {
    $or: [
      { deptId: dept._id, isHod: true },
      { department: dept.name, isHod: true }
    ]
  };
  const fallbackHod = await M.Teacher.findOne(fallbackQuery).lean();
  return fallbackHod || null;
}

module.exports = {
  resolveRoomDaySchedule,
  resolveRoomCurrentContext,
  getTimingSetForClass,
  getPublishedTemplateSlot,
  getOverridesForRoomDate,
  getCalendarDay,
  checkClassHoliday,
  applyOverride,
  buildResolvedSlot,
  normalizeYear,
  dayFull,
  resolveClassDaySchedule,
  resolveSaturdayWeekday,
  resolveHodTeacher
};