const mongoose = require('mongoose');
const M = require('../models');
const { getTimetable } = require('../services/timetableEffective');
const { resolveSaturdayWeekday } = require('../utils/timetableResolver');
const { hasOwnSaturday, readOverrideSlot } = require('../utils/teacherSchedule');
const { calendarForClass } = require('../services/deptHolidays');
const { timingSetCodeForYear } = require('../utils/timingSet');
const jobTimer = require('../utils/jobTimer');

const DAY_MAP = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const FULL_DAY_MAP = {
  Sun: 'Sunday',
  Mon: 'Monday',
  Tue: 'Tuesday',
  Wed: 'Wednesday',
  Thu: 'Thursday',
  Fri: 'Friday',
  Sat: 'Saturday'
};

/**
 * Extract slots matching a given day from various slot storage formats
 */
function extractSlotsForDay(slotsData, dayName) {
  if (!slotsData || typeof slotsData !== 'object') return [];

  const dayShort = (dayName || '').slice(0, 3).toLowerCase();
  const dayFull = (FULL_DAY_MAP[dayName] || dayName).toLowerCase();

  // If already keyed by day (array or map of periods)
  const direct = slotsData[dayName] || slotsData[FULL_DAY_MAP[dayName]] || slotsData[dayShort] || slotsData[dayFull];
  if (Array.isArray(direct)) return direct;
  if (direct && typeof direct === 'object') {
    return Object.entries(direct).map(([k, val]) => {
      if (!val || typeof val !== 'object') return val;
      const period = val.period !== undefined ? val.period : parseInt(String(k).replace(/\D/g, ''), 10);
      return { ...val, period: Number(period) };
    }).filter(Boolean);
  }

  // If array of slot objects
  if (Array.isArray(slotsData)) {
    return slotsData.filter(s => {
      const sDay = String(s.day || '').toLowerCase();
      return sDay.startsWith(dayShort) || sDay === dayFull;
    });
  }

  // Key-value map (e.g. { "Mon_1": { ... }, "Monday_P1": { ... } })
  const result = [];
  for (const [key, raw] of Object.entries(slotsData)) {
    if (!raw || typeof raw !== 'object') continue;
    const keyLower = key.toLowerCase();
    const rawDay = String(raw.day || '').toLowerCase();
    if (rawDay.startsWith(dayShort) || rawDay === dayFull || keyLower.startsWith(dayShort) || keyLower.startsWith(dayFull)) {
      let period = raw.period;
      if (period === undefined || period === null) {
        const parts = key.split('_');
        if (parts[1]) period = parseInt(parts[1].replace(/\D/g, ''), 10);
      }
      result.push({ ...raw, period: Number(period) });
    }
  }
  return result;
}

const parsePeriodNumber = (p) => (typeof p === 'number' ? p : parseInt(String(p || '').replace(/\D/g, ''), 10));

/** Older overrides name the substitute by id only. */
async function trackIdOfTeacher(id) {
  if (!id || !mongoose.isValidObjectId(id)) return '';
  const doc = await M.Teacher.findById(id).select('trackId').lean();
  return (doc && doc.trackId) || '';
}

/**
 * Bootstrap ClassSessions for a date via getTimetable, Overrides, and Calendar.
 *
 * @param {string} [targetDate] - YYYY-MM-DD IST (defaults to today IST)
 * @returns {Promise<{ created: number, updated: number, skipped: number }>}
 */
async function generateDailyClassSessions(targetDate = null, options = {}) {
  let dateStr = targetDate;
  if (!dateStr) {
    const d = new Date();
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(d);
    dateStr = `${parts.find(p => p.type === 'year').value}-${parts.find(p => p.type === 'month').value}-${parts.find(p => p.type === 'day').value}`;
  }

  const dObj = new Date(dateStr + 'T00:00:00.000Z');
  const dayName = DAY_MAP[dObj.getUTCDay()];

  // Sunday has no scheduled classes
  if (dayName === 'Sun') {
    return { created: 0, updated: 0, skipped: 0, reason: 'Sunday' };
  }

  const startOfDay = new Date(dateStr + 'T00:00:00.000Z');
  const endOfDay = new Date(dateStr + 'T23:59:59.999Z');

  // Check if calendar declares a holiday for today
  const CalendarModel = M.CalendarDay || M.AcademicCalendar || M.Calendar;
  const calendarDay = CalendarModel
    ? await CalendarModel.findOne({
        date: { $gte: startOfDay, $lte: endOfDay }
      }).lean()
    : null;

  const isGlobalHoliday = !!(
    calendarDay?.details?.some(d => {
      if (!['leave', 'holiday', 'vacation', 'exam', 'event'].includes(String(d.dayType || '').toLowerCase())) return false;
      return !d.year;
    }) ||
    ['leave', 'holiday', 'vacation', 'exam', 'event'].includes(String(calendarDay?.type || calendarDay?.dayType || '').toLowerCase())
  );

  // A working Saturday runs one weekday's timetable, unless a class has its own Saturday column (Rules SAT-1, SAT-2).
  // My Schedule and the month timetable follow the same rule.
  const followedDay = dayName === 'Sat' && !isGlobalHoliday
    ? String(await resolveSaturdayWeekday(dateStr, calendarDay) || '').slice(0, 3)
    : '';

  // The periods of each class: its own timing set, else the one of its year, else the default one
  const timingSets = ((M.TimingSet ? await M.TimingSet.find({}).lean() : null) || []).map(set => ({
    ...set,
    times: new Map((set.periods || []).map(p => [Number(p.periodNumber || p.number), { start: p.start || '09:00', end: p.end || '09:50' }]).filter(([n]) => n))
  }));
  const defaultSet = timingSets.find(s => s.isDefault) || timingSets[0] || null;
  const timingSetOf = cls => timingSets.find(s => s.code && s.code === cls.timingSetCode)
    || timingSets.find(s => s.code && s.code === timingSetCodeForYear(cls.year)) || defaultSet;

  // Fallback period timings if not configured in DB (all 9 periods)
  const defaultTimings = {
    1: { start: '08:30', end: '09:15' },
    2: { start: '09:15', end: '10:00' },
    3: { start: '10:15', end: '11:00' },
    4: { start: '11:00', end: '11:45' },
    5: { start: '11:45', end: '12:30' },
    6: { start: '13:15', end: '14:00' },
    7: { start: '14:00', end: '14:45' },
    8: { start: '15:00', end: '15:45' },
    9: { start: '15:45', end: '16:30' }
  };

  const classFilter = {};
  if (options && Array.isArray(options.classIds)) {
    classFilter._id = { $in: options.classIds };
  }
  if (options && Array.isArray(options.deptCodes) && !options.deptCodes.includes('ALL')) {
    const upperDepts = options.deptCodes.map(d => String(d).trim().toUpperCase()).filter(Boolean);
    const deptDocs = M.Department && typeof M.Department.find === 'function'
      ? await M.Department.find({ code: { $in: upperDepts } }).select('_id').lean()
      : [];
    const deptIds = (deptDocs || []).map(d => d._id).filter(Boolean);
    classFilter.$or = [
      { departmentCode: { $in: upperDepts } },
      { deptCode: { $in: upperDepts } },
      ...(deptIds.length ? [{ deptId: { $in: deptIds } }] : [])
    ];
  }
  const candidateClasses = M.Class && typeof M.Class.find === 'function' ? await M.Class.find(classFilter).lean() : [];
  let created = 0;
  let updated = 0;
  let skipped = 0;

  for (const classDoc of candidateClasses) {
    const classId = classDoc._id;
    const resolved = await getTimetable(classId, dateStr);
    if (!resolved || !resolved.slots || Object.keys(resolved.slots).length === 0) continue;
    const st = {
      classId,
      className: classDoc.name || resolved.className,
      slots: resolved.slots,
      headVersion: resolved.headVersion || 0,
      headTrackId: resolved.headTrackId || null
    };

    // Check class-level holiday from calendar
    const clsYear = classDoc ? (classDoc.year ? String(classDoc.year).trim().toUpperCase() : '') : '';
    const TO_ROMAN_MAP = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV' };
    const clsYearRoman = TO_ROMAN_MAP[clsYear] || clsYear;

    let isHoliday = isGlobalHoliday;
    const classCalendar = await calendarForClass(calendarDay, classDoc, dateStr);
    if (!isHoliday && classCalendar?.details?.length) {
      const hol = classCalendar.details.find(d => {
        if (!['leave', 'holiday', 'vacation', 'exam', 'event'].includes(String(d.dayType || '').toLowerCase())) return false;
        if (!d.year) return true;
        const dYear = String(d.year).trim().toUpperCase();
        return dYear === clsYear || dYear === clsYearRoman;
      });
      if (hol) isHoliday = true;
    }

    const slotDay = followedDay && !isHoliday && !hasOwnSaturday(st.slots) ? followedDay : dayName;
    const daySlots = extractSlotsForDay(st.slots, slotDay);

    // Overrides for this class and date
    const overrides = M.Override
      ? await M.Override.find({
          classId: st.classId,
          date: { $gte: startOfDay, $lte: endOfDay },
          status: { $nin: ['released', 'cancelled'] }
        }).lean()
      : [];

    const timingSet = timingSetOf(classDoc);
    const periodTimes = timingSet ? timingSet.times : new Map();
    const maxPeriodsCount = Math.max(9, periodTimes.size);
    for (let pNum = 1; pNum <= maxPeriodsCount; pNum++) {
      const slot = Array.isArray(daySlots)
        ? daySlots.find(s => {
            const pVal = parsePeriodNumber(s.period);
            const span = Number(s.span || 1);
            return pVal === pNum || (pVal <= pNum && pNum < pVal + span);
          })
        : (daySlots[pNum] || daySlots[`P${pNum}`]);

      if (!slot) continue;

      const timing = periodTimes.get(pNum) || defaultTimings[pNum] || { start: '09:00', end: '09:50' };

      const slotType = slot.isLab ? 'lab' : (slot.slotType || 'theory');
      const teacherTrackId = slot.teacherTrackId || '';
      const teacherName = slot.teacher || '';

      // A lab over several periods has one override, on its first period
      const isFor = (o, p) => o.period === p || o.periodNumber === p;
      const blockStart = parsePeriodNumber(slot.period);
      const ov = overrides.find(o => isFor(o, pNum)) || (Number(slot.span) > 1 ? overrides.find(o => isFor(o, blockStart)) : undefined);

      let sessionStatus = isHoliday ? 'holiday' : 'scheduled';
      let sessionSource = 'timetable';
      let actualTeacher = {
        trackId: teacherTrackId,
        name: teacherName
      };
      let room = slot.room || '';
      let roomId = slot.roomId || null;

      if (ov) {
        if (ov.type === 'cancelled') {
          sessionStatus = 'cancelled';
        } else if (ov.type === 'holiday') {
          sessionStatus = 'holiday';
        } else if (ov.type === 'substitute') {
          sessionSource = 'substitution';
          const sub = ov.substituteTeacher || {};
          const subSlot = readOverrideSlot(ov.newSlot);
          actualTeacher = {
            trackId: sub.trackId || subSlot.teacherTrackId || await trackIdOfTeacher(subSlot.teacherId),
            name: sub.name || subSlot.teacher || ''
          };
          if (ov.newSlot?.room) room = ov.newSlot.room;
        } else if (ov.type === 'room_change') {
          room = ov.newSlot?.room || ov.reason || room;
        }
        if (room !== (slot.room || '')) roomId = ov.newSlot?.roomId || null;
      }

      const sessionData = {
        date: dateStr,
        classId: String(classDoc._id),
        className: classDoc.name || `${classDoc.departmentCode || ''} Year ${classDoc.year || ''}`,
        deptCode: (classDoc.departmentCode || classDoc.deptCode || 'GEN').toUpperCase(),
        year: classDoc.year || 1,
        section: classDoc.section || 'A',
        periodNumber: pNum,
        span: slot.span || 1,
        start: timing.start,
        end: timing.end,
        timingSetId: timingSet ? String(timingSet._id) : null,
        slotType,
        subjectId: slot.subjectId ? String(slot.subjectId) : null,
        subjectName: slot.subject || '',
        room,
        scheduledTeacher: {
          trackId: teacherTrackId,
          name: teacherName
        },
        actualTeacher,
        source: sessionSource,
        status: sessionStatus,
        slotKey: `${slotDay}_${pNum}`,
        slotHash: `${slotDay}_${pNum}_${slot.subjectId || slot.subject || ''}_${teacherTrackId}_${room}`,
        timetableTrackId: (options && options.commitTrackId) || st.timetableTrackId || st.headTrackId || '',
        timetableVersion: Number(st.headVersion || 1),
        // Rule ATT-1: stamp per-class immutable Production version ID on generated ClassSession
        productionVersionId: st.headTrackId ? `${st.headTrackId}_v${st.headVersion || 1}` : `v${st.headVersion || 1}`,
        roomId,
        timetableDrift: false
      };

      const existing = await M.ClassSession.findOne({
        date: dateStr,
        classId: String(classDoc._id),
        periodNumber: pNum
      });

      if (!existing) {
        await M.ClassSession.create(sessionData);
        created++;
      } else {
        // Do not overwrite completed attendance
        if (!existing.attendance?.savedAt) {
          // An exam set on the class stays until a day off or a cancellation replaces it
          if (existing.status !== 'exam' || sessionData.status !== 'scheduled') existing.status = sessionData.status;
          existing.scheduledTeacher = sessionData.scheduledTeacher;
          if (existing.source === 'timetable' || sessionSource === 'substitution') {
            existing.actualTeacher = sessionData.actualTeacher;
            existing.source = sessionData.source;
          }
          existing.room = sessionData.room;
          existing.span = sessionData.span;
          existing.start = sessionData.start;
          existing.end = sessionData.end;
          existing.subjectName = sessionData.subjectName;
          existing.subjectId = sessionData.subjectId;
          existing.slotType = sessionData.slotType;
          existing.slotKey = sessionData.slotKey;
          existing.slotHash = sessionData.slotHash;
          existing.timetableTrackId = sessionData.timetableTrackId;
          if (sessionData.roomId || ov) existing.roomId = sessionData.roomId;
          await existing.save();
          updated++;
        } else {
          skipped++;
        }
      }
    }
  }

  return { created, updated, skipped, date: dateStr };
}

const timer = jobTimer(phase => {
  generateDailyClassSessions().catch(err => console.warn(`[Day Start Job ${phase} Error]:`, err.message));
}, 60 * 60 * 1000, { needsDb: true, runAtStart: true });

module.exports = {
  generateDailyClassSessions,
  ...timer
};
