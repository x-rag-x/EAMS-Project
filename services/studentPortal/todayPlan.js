'use strict';
/**
 * services/studentPortal/todayPlan.js
 * Resolves a student's class timetable for "today": class, timing set, period times,
 * week slots, day overrides, holiday check, self-absent periods and the resolved
 * schedule of today. Moved out of GET /api/student/timetable (logic unchanged) so the
 * dashboard endpoint reads exactly the same schedule as the timetable page.
 */
const mongoose = require('mongoose');
const M = require('../../models');
const { getTimetable } = require('../timetableEffective');
const { calendarForClass } = require('../deptHolidays');
const { resolveSaturdayWeekday } = require('../../utils/timetableResolver');

/**
 * @param {object} reqUser  req.user of an authenticated student (or admin previewing)
 * @param {{dateStr:string, day:string, hhmm:string}} nowP  result of utils/institutionTime.nowParts()
 * @returns {Promise<object>} { error } | { student, cls:null, noClass:true, ... } | full plan
 */
async function loadTodayPlan(reqUser, nowP) {
  const todayDateStr = nowP.dateStr;
  const currentDay = nowP.day;

  // Resolve student
  let student = null;
  if (reqUser.trackId) {
    student = await M.Student.findOne({ trackId: reqUser.trackId }).select('-password').lean();
  }
  if (!student && reqUser._id) {
    student = await M.Student.findById(reqUser._id).select('-password').lean();
  }
  if (!student && reqUser.username) {
    student = await M.Student.findOne({ username: reqUser.username }).select('-password').lean();
  }

  if (!student) {
    return { error: { status: 404, message: 'Student record not found' } };
  }

  // Resolve class
  let cls = null;
  if (student.classId) {
    cls = await M.Class.findById(student.classId).lean();
  }
  if (!cls && student.class) {
    cls = await M.Class.findOne({ name: student.class }).lean();
  }

  if (!cls) {
    return { student, cls: null, noClass: true, currentDay, todayDateStr, isHoliday: currentDay === 'Sunday', holidayReason: currentDay === 'Sunday' ? 'Sunday (Weekly Off)' : '' };
  }

  const classId = cls._id;

  // Fetch timing set (prefer class timingSetId, then published/archived template, then applicableYears, then timingSets service / default)
  let template = null;
  const isTplQueryable = (mongoose.connection && mongoose.connection.readyState === 1) || (M.SemesterTemplate && M.SemesterTemplate.findOne !== mongoose.Model.findOne);
  if (isTplQueryable && typeof M.SemesterTemplate?.findOne === 'function' && mongoose.isValidObjectId(classId)) {
    try {
      template = await M.SemesterTemplate.findOne({ classId, status: 'published' }).lean();
      if (!template) {
        template = await M.SemesterTemplate.findOne({ classId, status: 'archived' }).sort({ updatedAt: -1 }).lean();
      }
    } catch (_) {}
  }

  let timingSet = null;
  const isTimingQueryable = (mongoose.connection && mongoose.connection.readyState === 1) || (M.TimingSet && M.TimingSet.findOne !== mongoose.Model.findOne);
  if (isTimingQueryable && typeof M.TimingSet?.findOne === 'function') {
    try {
      const targetTsId = cls.timingSetId || template?.timingSetId || null;
      if (targetTsId && mongoose.isValidObjectId(targetTsId) && typeof M.TimingSet.findById === 'function') {
        timingSet = await M.TimingSet.findById(targetTsId).lean();
      }
      if (!timingSet && cls.timingSetCode) {
        timingSet = await M.TimingSet.findOne({ code: String(cls.timingSetCode).trim() }).lean();
      }
      if (!timingSet && cls.year) {
        const clsYear = String(cls.year).trim().toUpperCase();
        const TO_ROMAN_MAP = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV' };
        const clsYearRoman = TO_ROMAN_MAP[clsYear] || clsYear;
        timingSet = await M.TimingSet.findOne({ applicableYears: { $in: [clsYear, clsYearRoman] } }).lean();
      }
      if (!timingSet) {
        timingSet = await M.TimingSet.findOne({ isDefault: true }).lean();
      }
    } catch (_) {}
  }
  if (!timingSet) {
    try {
      const timingSetsSvc = require('../timingSets.service');
      const sets = await timingSetsSvc.getTimingSets();
      if (Array.isArray(sets) && sets.length > 0) {
        const clsYear = cls.year ? String(cls.year).trim().toUpperCase() : '';
        const TO_ROMAN_MAP = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV' };
        const clsYearRoman = TO_ROMAN_MAP[clsYear] || clsYear;
        timingSet = sets.find(s => cls.timingSetCode && s.code === cls.timingSetCode) ||
          (clsYear ? sets.find(s => Array.isArray(s.applicableYears) && (s.applicableYears.includes(clsYear) || s.applicableYears.includes(clsYearRoman))) : null) ||
          sets.find(s => s.isDefault) ||
          sets[0];
      }
    } catch (_) {}
  }

  const periodsInfo = (timingSet && timingSet.periods && timingSet.periods.length > 0)
    ? timingSet.periods.map(p => ({
        periodNumber: p.periodNumber || p.number,
        start: p.start,
        end: p.end,
        label: p.label || `Period ${p.periodNumber || p.number}`,
        isBreak: !!p.isBreak,
        type: p.type || (p.isBreak ? 'break' : 'period')
      }))
    : [
        { periodNumber: 1, start: '08:30', end: '09:15', label: 'Period 1', isBreak: false, type: 'period' },
        { periodNumber: 2, start: '09:15', end: '10:00', label: 'Period 2', isBreak: false, type: 'period' },
        { periodNumber: null, start: '10:00', end: '10:15', label: 'Morning Interval', isBreak: true, type: 'break' },
        { periodNumber: 3, start: '10:15', end: '11:00', label: 'Period 3', isBreak: false, type: 'period' },
        { periodNumber: 4, start: '11:00', end: '11:45', label: 'Period 4', isBreak: false, type: 'period' },
        { periodNumber: 5, start: '11:45', end: '12:30', label: 'Period 5', isBreak: false, type: 'period' },
        { periodNumber: null, start: '12:30', end: '13:15', label: 'Lunch Break', isBreak: true, type: 'lunch' },
        { periodNumber: 6, start: '13:15', end: '14:00', label: 'Period 6', isBreak: false, type: 'period' },
        { periodNumber: 7, start: '14:00', end: '14:45', label: 'Period 7', isBreak: false, type: 'period' },
        { periodNumber: 8, start: '14:45', end: '15:30', label: 'Period 8', isBreak: false, type: 'period' }
      ];

  // Compile slots for the entire week from canonical date-aware resolver (ENV-7, PUB-15)
  const normalizeDayName = (rawDay, fallbackKey = '') => {
    const map = {
      mon: 'Monday', monday: 'Monday',
      tue: 'Tuesday', tuesday: 'Tuesday',
      wed: 'Wednesday', wednesday: 'Wednesday',
      thu: 'Thursday', thursday: 'Thursday',
      fri: 'Friday', friday: 'Friday',
      sat: 'Saturday', saturday: 'Saturday',
      sun: 'Sunday', sunday: 'Sunday'
    };
    const cand = String(rawDay || '').trim().toLowerCase();
    if (map[cand]) return map[cand];
    const keyPart = String(fallbackKey || '').split('_')[0].trim().toLowerCase();
    if (map[keyPart]) return map[keyPart];
    return String(rawDay || '').trim();
  };

  let allSlots = [];
  const resolved = await getTimetable(classId, todayDateStr);
  const planNotice = resolved?.notice || null;
  if (resolved && resolved.slots && Object.keys(resolved.slots).length > 0) {
    Object.entries(resolved.slots).forEach(([k, raw]) => {
      if (!raw || raw.isSpanContinuation) return;
      const sDay = normalizeDayName(raw.day, k);
      const pNum = typeof raw.period === 'number' ? raw.period : (parseInt(String(raw.period || k).replace(/\D/g, ''), 10) || 1);
      allSlots.push({
        day: sDay,
        period: pNum,
        subject: raw.subject || raw.subjectName || raw.activityLabel || '',
        subjectId: raw.subjectId || null,
        teacher: raw.teacher || raw.teacherName || '',
        teacherId: raw.teacherId || null,
        teacherTrackId: raw.teacherTrackId || '',
        room: raw.room || raw.hallNo || raw.hallName || raw.roomName || '',
        type: raw.type || (raw.isLab ? 'Lab' : 'Theory'),
        isLab: Boolean(raw.isLab || raw.type === 'Lab'),
        span: raw.span || raw.duration || 1
      });
    });
  } else if (M.TimetableVersion && typeof M.TimetableVersion.findOne === 'function') {
    let prodVer = null;
    try {
      const isMocked = Object.prototype.hasOwnProperty.call(M.TimetableVersion, 'findOne') || (mongoose.Model && M.TimetableVersion.findOne !== mongoose.Model.findOne);
      if (mongoose.isValidObjectId(classId) || isMocked) {
        prodVer = await M.TimetableVersion.findOne({ classId, type: 'production' }).sort({ version: -1 }).lean();
      }
    } catch (_) {}
    if (prodVer && prodVer.snapshot) {
      const rawEntries = Array.isArray(prodVer.snapshot.slots)
        ? prodVer.snapshot.slots.map((r, i) => [String(i), r])
        : (prodVer.snapshot.slots && typeof prodVer.snapshot.slots === 'object'
          ? Object.entries(prodVer.snapshot.slots)
          : (Array.isArray(prodVer.snapshot.grid) ? prodVer.snapshot.grid.map((r, i) => [String(i), r]) : []));
      rawEntries.forEach(([k, raw]) => {
        if (!raw || raw.isSpanContinuation) return;
        const sDay = normalizeDayName(raw.day, k);
        const pNum = typeof raw.period === 'number' ? raw.period : (parseInt(String(raw.period || k).replace(/\D/g, ''), 10) || 1);
        allSlots.push({
          day: sDay,
          period: pNum,
          subject: raw.subject || raw.subjectName || raw.activityLabel || '',
          subjectId: raw.subjectId || null,
          teacher: raw.teacher || raw.teacherName || '',
          teacherId: raw.teacherId || null,
          teacherTrackId: raw.teacherTrackId || '',
          room: raw.room || raw.hallNo || raw.hallName || raw.roomName || '',
          type: raw.type || (raw.isLab ? 'Lab' : 'Theory'),
          isLab: Boolean(raw.isLab || raw.type === 'Lab'),
          span: raw.span || raw.duration || 1
        });
      });
    }
  }

  // F6: Ensure no raw ObjectIds display as subject names on student screen
  const subOidsToResolve = new Set();
  for (const s of allSlots) {
    if (s.subject && /^[0-9a-fA-F]{24}$/.test(String(s.subject).trim())) {
      subOidsToResolve.add(String(s.subject).trim());
    } else if (s.subjectId && /^[0-9a-fA-F]{24}$/.test(String(s.subjectId).trim()) && (!s.subject || /^[0-9a-fA-F]{24}$/.test(String(s.subject).trim()))) {
      subOidsToResolve.add(String(s.subjectId).trim());
    }
  }
  if (subOidsToResolve.size > 0 && M.Subject && typeof M.Subject.find === 'function') {
    try {
      const sDocs = await M.Subject.find({ _id: { $in: Array.from(subOidsToResolve) } }).lean();
      const sMap = new Map(sDocs.map(sd => [String(sd._id), sd.name || sd.subjectName || sd.shortForm || sd.code || 'Subject']));
      for (const s of allSlots) {
        const key = String(s.subject || s.subjectId || '').trim();
        if (sMap.has(key)) s.subject = sMap.get(key);
      }
    } catch (_) {}
  }

  // Day Overrides for today
  const startOfDay = new Date(todayDateStr + 'T00:00:00.000Z');
  const endOfDay = new Date(todayDateStr + 'T23:59:59.999Z');
  let overrides = [];
  const isOvQueryable = (mongoose.connection && mongoose.connection.readyState === 1) || (M.Override && M.Override.find !== mongoose.Model.find);
  if (isOvQueryable && typeof M.Override?.find === 'function' && mongoose.isValidObjectId(classId)) {
    try {
      overrides = await M.Override.find({
        classId,
        date: { $gte: startOfDay, $lte: endOfDay },
        status: { $nin: ['released', 'cancelled'] }
      }).lean();
    } catch (_) {}
  }

  // Calendar Holiday check
  let calendarDay = null;
  const isCalQueryable = (mongoose.connection && mongoose.connection.readyState === 1) || (M.CalendarDay && M.CalendarDay.findOne !== mongoose.Model.findOne);
  if (isCalQueryable && typeof M.CalendarDay?.findOne === 'function') {
    try {
      calendarDay = await M.CalendarDay.findOne({ date: { $gte: startOfDay, $lte: endOfDay } }).lean();
    } catch (_) {}
  }
  calendarDay = await calendarForClass(calendarDay, cls, todayDateStr);
  let isHoliday = currentDay === 'Sunday';
  let holidayReason = isHoliday ? 'Sunday (Weekly Off)' : '';
  if (calendarDay?.details?.length) {
    const clsYear = cls?.year ? String(cls.year).trim().toUpperCase() : '';
    const TO_ROMAN_MAP = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV' };
    const clsYearRoman = TO_ROMAN_MAP[clsYear] || clsYear;
    const clsDeptId = cls?.deptId ? String(cls.deptId) : '';
    const clsDeptCode = cls?.deptCode ? String(cls.deptCode).trim().toUpperCase() : '';
    const hol = calendarDay.details.find(d => {
      if (!['holiday', 'vacation', 'exam', 'event', 'leave'].includes(d.dayType)) return false;
      // BUG-074: Department-scoped exam/event entries only apply to that department
      if (d.deptId && clsDeptId && String(d.deptId) !== clsDeptId) return false;
      if (d.deptCode && clsDeptCode && String(d.deptCode).trim().toUpperCase() !== clsDeptCode) return false;
      if (!d.year) return true;
      const dYear = String(d.year).trim().toUpperCase();
      return dYear === clsYear || dYear === clsYearRoman;
    });
    if (hol) {
      isHoliday = true;
      holidayReason = hol.comments || `Academic Calendar: ${hol.dayType.toUpperCase()}`;
    }
  }

  // BUG-066: On a working Saturday, follow the weekday assigned by the college calendar unless the class has its own Saturday slots
  const hasOwnSat = allSlots.some(s => s.day === 'Saturday');
  let effectiveDay = currentDay;
  if (currentDay === 'Saturday' && !isHoliday && !hasOwnSat) {
    const followed = await resolveSaturdayWeekday(todayDateStr, calendarDay).catch(() => null);
    if (followed) effectiveDay = followed;
  }

  // Student self-absent declarations for today
  let selfAbsences = [];
  const isLeaveQueryable = (mongoose.connection && mongoose.connection.readyState === 1) || (M.LeaveRequest && M.LeaveRequest.find !== mongoose.Model.find);
  if (isLeaveQueryable && typeof M.LeaveRequest?.find === 'function') {
    try {
      selfAbsences = await M.LeaveRequest.find({
        studentId: student._id,
        dates: todayDateStr,
        status: 'Approved'
      }).lean();
    } catch (_) {}
  }

  const selfAbsentPeriods = new Set();
  selfAbsences.forEach(sa => {
    (sa.periods || []).forEach(p => selfAbsentPeriods.add(Number(p)));
  });

  // Resolved Today's Schedule (uses effectiveDay so working Saturdays show the followed weekday's classes)
  const todayBaseSlots = allSlots.filter(s => s.day === effectiveDay).sort((a, b) => a.period - b.period);
  const todaySchedule = [];

  todayBaseSlots.forEach(s => {
    const p = s.period;
    const ov = overrides.find(o => o.period === p || o.periodNumber === p);
    const isSelfAbsent = selfAbsentPeriods.has(p);

    const periodTime = periodsInfo.find(pi => pi.periodNumber === p) || {
      start: '—', end: '—', label: `Period ${p}`
    };

    let slotItem = {
      period: p,
      label: periodTime.label,
      start: periodTime.start,
      end: periodTime.end,
      subject: s.subject,
      teacher: s.teacher,
      teacherTrackId: s.teacherTrackId,
      room: s.room,
      isLab: s.isLab,
      type: s.type,
      span: s.span,
      isSelfAbsent,
      isSubstituted: false,
      isCancelled: false,
      isRoomChanged: false,
      substituteTeacher: null,
      note: ''
    };

    if (ov) {
      if (ov.type === 'cancelled') {
        slotItem.isCancelled = true;
        slotItem.note = ov.reason || 'Lecture cancelled';
      } else if (ov.type === 'substitute') {
        slotItem.isSubstituted = true;
        const sub = ov.newSlot || {};
        slotItem.substituteTeacher = sub.teacherName || sub.teacher || ov.substituteTeacher?.name || 'Substitute';
        slotItem.teacher = slotItem.substituteTeacher;
        slotItem.note = ov.reason || `Substitute: ${slotItem.substituteTeacher}`;
      } else if (ov.type === 'room_change') {
        slotItem.isRoomChanged = true;
        const roomVal = ov.newSlot?.room || ov.newSlot?.hallNo || ov.reason || '';
        if (roomVal) slotItem.room = roomVal;
        slotItem.note = `Room moved to ${slotItem.room}`;
      }
    }

    todaySchedule.push(slotItem);
  });

  return {
    student, cls, classId, timingSet, periodsInfo, allSlots, overrides,
    isHoliday, holidayReason, currentDay, todayDateStr,
    selfAbsences, selfAbsentPeriods, todaySchedule,
    notice: planNotice
  };
}

module.exports = { loadTodayPlan };
