const M = require('../models');
const { getTimetable } = require('../services/timetableEffective');
const { blockRows } = require('./sessionBlocks');
const { staffAwayOn } = require('./staffLeave');
const { coverCounts, coverText, UNDECIDED } = require('../services/coverDuties');
const { addTeacherKeys, teacherMatchesSet } = require('./teacherMatch');

/**
 * Free-Teacher Finder Engine
 * Finds and ranks available faculty for a specific date and period.
 * Rules:
 * - Free = No active ClassSession at that period, not on approved faculty leave, not RESERVED.
 * - RESERVED = Holding an accepted-but-not-yet-approved substitution.
 * - Ranking:
 *   Can teach the subject (teaches subject in this or another section)
 *   Same department as the class
 *   Fewest cover duties this semester
 *   Schedule spacing: not teaching immediately adjacent periods (P-1 or P+1 today)
 * @param {Object} params
 * @param {string} params.dateStr - YYYY-MM-DD (IST)
 * @param {number} params.periodNumber - Period number (1..8)
 * @param {string} [params.deptCode] - Target class department code
 * @param {string|mongoose.Types.ObjectId} [params.classId] - Target class ID
 * @param {string|mongoose.Types.ObjectId} [params.subjectId] - Target subject ID
 * @param {string} [params.subjectCode] - Target subject code
 * @param {Array<string>} [params.excludeTeacherTrackIds] - Faculty to exclude
 * @returns {Promise<Array<Object>>} Ranked list of candidate teachers
 */
async function getFreeTeachers({
  dateStr,
  periodNumber,
  deptCode = null,
  classId = null,
  subjectId = null,
  subjectCode = null,
  excludeTeacherTrackIds = []
}) {
  const pNum = Number(periodNumber);
  const targetDate = dateStr;

  // Fetch all active teachers (optionally prioritize department)
  const teacherFilter = {
    // Exclude specified teachers
    trackId: { $nin: excludeTeacherTrackIds || [] }
  };

  const allTeachers = await M.Teacher.find(teacherFilter)
    .select('trackId fullName name department deptId deptCode')
    .lean();

  if (!allTeachers || allTeachers.length === 0) {
    return [];
  }

  // Fetch ClassSessions for this date to determine:
  //    a) Who is teaching period pNum (BUSY)
  //    b) Who is teaching pNum - 1 or pNum + 1 (adjacent period teaching)
  const dateSessions = await M.ClassSession.find({
    date: targetDate,
    status: { $ne: 'cancelled' }
  }).lean();

  const busyTeacherTrackIds = new Set();
  const adjacentTeacherTrackIds = new Set();
  const dailyLoadMap = new Map();

  for (const sess of dateSessions) {
    // A lab has one row per period; its span counts from the first of them
    const sessP = Number(blockRows(dateSessions, sess)[0].periodNumber);
    const teacherId = sess.actualTeacher?.trackId || sess.scheduledTeacher?.trackId;
    if (!teacherId) continue;

    const span = Math.max(1, Number(sess.span || 1));
    if (Number(sess.periodNumber) === sessP) dailyLoadMap.set(teacherId, (dailyLoadMap.get(teacherId) || 0) + span);
    const isBusyInPeriod = (sessP === pNum) || (sessP <= pNum && pNum < sessP + span);

    if (isBusyInPeriod) {
      busyTeacherTrackIds.add(teacherId);
    } else if (sessP === pNum - 1 || (sessP + span - 1) === (pNum - 1) || sessP === pNum + 1) {
      adjacentTeacherTrackIds.add(teacherId);
    }
  }

  // Fallback to date-aware timetable resolver (Production + visible committed push for targetDate, PUB-15/16)
  if (dateSessions.length === 0) {
    const dObj = new Date(targetDate + 'T00:00:00.000Z');
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const dName = dayNames[dObj.getUTCDay()];
    if (dName !== 'Sunday') {
      const classes = M.Class && typeof M.Class.find === 'function' ? await M.Class.find({}).select('_id').lean() : [];
      for (const cls of classes) {
        const resolved = cls && cls._id ? await getTimetable(cls._id, targetDate) : null;
        const slots = resolved?.slots || {};
        for (const slot of Object.values(slots)) {
          if (!slot || slot.day !== dName) continue;
          const sP = Number(slot.period);
          const span = Math.max(1, Number(slot.span || slot.duration || 1));
          if (!slot.teacherTrackId && !slot.teacherId) continue;
          if (sP <= pNum && pNum < sP + span) addTeacherKeys(busyTeacherTrackIds, slot);
          else if (sP === pNum - 1 || (sP + span - 1) === pNum - 1 || sP === pNum + 1) addTeacherKeys(adjacentTeacherTrackIds, slot);
        }
      }
    }
  }

  const [away, covers, covering] = await Promise.all([
    staffAwayOn(targetDate),
    coverCounts(targetDate),
    // Covering another class then. On a day whose sessions are not made yet, only the override knows
    M.Override.find({ date: new Date(targetDate + 'T00:00:00.000Z'), type: 'substitute', status: 'confirmed', period: pNum }).select('substituteTeacher newSlot').lean()
  ]);
  for (const ov of covering) {
    addTeacherKeys(busyTeacherTrackIds, ov.substituteTeacher);
    addTeacherKeys(busyTeacherTrackIds, ov.newSlot);
  }

  // Check for RESERVED teachers (holding an accepted-but-pending substitution)
  const pendingLeaves = await M.TeacherLeaveRequest.find({
    status: { $in: UNDECIDED },
    'substitutions.date': targetDate,
    'substitutions.periodNumber': pNum,
    'substitutions.status': 'accepted'
  }).lean();

  const reservedTeacherTrackIds = new Set();
  for (const pl of pendingLeaves) {
    for (const sub of pl.substitutions || []) {
      if (sub.date === targetDate && Number(sub.periodNumber) === pNum && sub.status === 'accepted') {
        reservedTeacherTrackIds.add(sub.substituteTeacherTrackId);
      }
    }
  }

  // Check subject familiarity if subjectId or subjectCode provided
  let familiarTeacherTrackIds = new Set();
  if (subjectId || subjectCode) {
    // Look up recent timetable slots or teacher qualifications for this subject
    const subjectMatches = await M.Subject.find({
      $or: [
        ...(subjectId ? [{ _id: subjectId }] : []),
        ...(subjectCode ? [{ code: subjectCode }] : [])
      ]
    }).lean();

    const subCodes = subjectMatches.map(s => s.code);
    if (subCodes.length > 0) {
      const matchTimetables = await M.Timetable.find({
        'grid.subjectCode': { $in: subCodes }
      }).lean();

      for (const tt of matchTimetables) {
        for (const row of tt.grid || []) {
          if (subCodes.includes(row.subjectCode) && row.teacherTrackId) {
            familiarTeacherTrackIds.add(row.teacherTrackId);
          }
        }
      }
    }
  }

  // Filter and Score Candidates
  const candidates = [];
  const isFree = t => !busyTeacherTrackIds.has(t.trackId) && !away(t.trackId, pNum);
  const fewest = Math.min(...allTeachers.filter(isFree).map(t => covers.get(t.trackId) || 0));

  for (const t of allTeachers) {
    if (!isFree(t)) continue;

    const isReserved = reservedTeacherTrackIds.has(t.trackId);
    const isSameDept = deptCode && (t.deptCode === deptCode || t.department?.toUpperCase().includes(deptCode.toUpperCase()));
    const canTeachSubject = familiarTeacherTrackIds.has(t.trackId);
    const hasAdjacentPeriod = adjacentTeacherTrackIds.has(t.trackId);
    const duties = covers.get(t.trackId) || 0;
    const dailyLoad = dailyLoadMap.get(t.trackId) || 0;

    // Score calculation (higher is better)
    let score = 100;

    if (canTeachSubject) score += 50;
    if (isSameDept) score += 30;
    score -= (duties - fewest) * 20; // Fair cover: those with the fewest duties this semester come first
    score -= dailyLoad * 4; // Fairness penalty for heavy teaching load today
    if (hasAdjacentPeriod) score -= 10; // Slight penalty for back-to-back periods
    if (isReserved) score -= 40; // Heavy penalty if reserved

    const tags = [];
    if (canTeachSubject) tags.push('Subject Match');
    if (isSameDept) tags.push('Same Dept');
    if (dailyLoad <= 2) tags.push('Light Day (' + dailyLoad + 'p)');
    tags.push(coverText(duties));
    if (isReserved) tags.push('RESERVED');
    if (hasAdjacentPeriod) tags.push('Adjacent Class');

    candidates.push({
      teacherId: t._id,
      trackId: t.trackId,
      fullName: t.fullName || t.name,
      name: t.name || t.fullName,
      department: t.department,
      deptCode: t.deptCode || deptCode || '',
      dailyLoad,
      covers: duties,
      matchScore: score,
      isReserved,
      isSameDept: Boolean(isSameDept),
      canTeachSubject: Boolean(canTeachSubject),
      hasAdjacentPeriod: Boolean(hasAdjacentPeriod),
      tags
    });
  }

  // Sort: Unreserved first, then highest score, then lowest workload
  candidates.sort((a, b) => {
    if (a.isReserved !== b.isReserved) return a.isReserved ? 1 : -1;
    if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
    return a.covers - b.covers;
  });

  return candidates;
}

module.exports = {
  getFreeTeachers
};
