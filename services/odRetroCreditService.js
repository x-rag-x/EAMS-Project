const crypto = require('crypto');
const mongoose = require('mongoose');
const M = require('../models');
const { computeStudentAttendance } = require('../utils/attendanceCalculator');
const { whyFrozen } = require('./terms/termOf');
const { logAction } = require('../utils/logAction');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Expands an inclusive [startDate, endDate] range into sorted YYYY-MM-DD strings.
 * Enforces valid dates and a maximum span of 31 days.
 */
function expandDateRange(startDate, endDate) {
  if (!DATE_RE.test(String(startDate || '')) || !DATE_RE.test(String(endDate || ''))) {
    throw Object.assign(new Error('startDate and endDate must be valid YYYY-MM-DD dates'), { status: 400 });
  }
  const start = new Date(`${startDate}T00:00:00.000Z`);
  const end = new Date(`${endDate}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    throw Object.assign(new Error('endDate must be on or after startDate'), { status: 400 });
  }
  const dates = [];
  const cur = new Date(start.getTime());
  while (cur <= end) {
    dates.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
    if (dates.length > 31) {
      throw Object.assign(new Error('A single bulk claim cannot span more than 31 days'), { status: 400 });
    }
  }
  return dates;
}

function generateRetroClaimId() {
  const { nextTrackId } = require('../utils/requestIds');
  return nextTrackId('RET');
}

/**
 * Resolves candidate student identifiers & classId aliases so ClassAttendance matches
 * regardless of whether classId was stored as Mongo _id or classTrackId.
 */
async function buildClassIdSet(classIds) {
  const raw = [...new Set((classIds || []).map(v => String(v || '').trim()).filter(Boolean))];
  if (!raw.length) return [];
  const objIds = raw.filter(v => mongoose.isValidObjectId(v));
  const classes = await M.Class.find({
    $or: [
      ...(objIds.length ? [{ _id: { $in: objIds } }] : []),
      { classTrackId: { $in: raw } },
      { trackId: { $in: raw } }
    ]
  }).select('_id classTrackId trackId').lean();
  const out = new Set(raw);
  for (const c of classes) {
    if (c._id) out.add(String(c._id));
    if (c.classTrackId) out.add(String(c.classTrackId));
    if (c.trackId) out.add(String(c.trackId));
  }
  return [...out];
}

/**
 * Dry-run preview of how many marked AB periods and subjects will be converted
 * if a retro claim is approved.
 */
async function previewRetroImpact({ students, dates, periodNumbers = [] }) {
  if (!Array.isArray(students) || !students.length || !Array.isArray(dates) || !dates.length) {
    return { studentsAffected: 0, periodsToConvert: 0, affectedSubjects: [], byStudent: [] };
  }
  const sortedDates = [...dates].sort();
  const rangeStart = new Date(`${sortedDates[0]}T00:00:00.000Z`);
  const rangeEnd = new Date(`${sortedDates[sortedDates.length - 1]}T23:59:59.999Z`);
  const dateSet = new Set(sortedDates);

  const studentTrackIds = [...new Set(students.map(s => s.studentTrackId).filter(Boolean))];
  const classIds = await buildClassIdSet(students.map(s => s.classId));

  const queryOr = [{ 'periods.records.studentTrackId': { $in: studentTrackIds } }];
  if (classIds.length) queryOr.push({ classId: { $in: classIds } });

  const attDocs = await M.ClassAttendance.find({
    date: { $gte: rangeStart, $lte: rangeEnd },
    $or: queryOr
  }).lean();

  const perStudent = new Map();
  for (const s of students) {
    perStudent.set(s.studentTrackId, {
      studentTrackId: s.studentTrackId,
      studentName: s.studentName || s.studentTrackId,
      periodsToConvert: 0
    });
  }
  const subjectSet = new Set();
  const frozenDates = new Set();
  let periodsToConvert = 0;

  for (const doc of attDocs) {
    const docDate = doc.date ? new Date(doc.date).toISOString().slice(0, 10) : '';
    if (!dateSet.has(docDate)) continue;
    if (await whyFrozen(doc.classId, docDate)) { frozenDates.add(docDate); continue; }
    for (const period of (doc.periods || [])) {
      const pNum = period.periodNumber || (Array.isArray(period.periodNumbers) ? period.periodNumbers[0] : null);
      if (periodNumbers.length > 0 && !periodNumbers.includes(pNum)) continue;
      for (const rec of (period.records || [])) {
        const entry = perStudent.get(rec.studentTrackId);
        if (!entry) continue;
        if (rec.status === 'AB') {
          entry.periodsToConvert += 1;
          periodsToConvert += 1;
          if (period.subjectTrackId) subjectSet.add(period.subjectTrackId);
        }
      }
    }
  }

  const byStudent = [...perStudent.values()];
  return {
    studentsAffected: byStudent.filter(x => x.periodsToConvert > 0).length,
    periodsToConvert,
    affectedSubjects: [...subjectSet],
    frozenDates: [...frozenDates].sort(),
    byStudent
  };
}

/**
 * Applies retroactive OD / Medical attendance credit across all ClassAttendance
 * documents in the claim's date range, upserts AttendanceEntitlements for unmarked
 * or future slots in that window, recalculates StudentAttendance totals, and logs
 * an audit trail entry.
 */
async function applyRetroactiveCredit({ claim, actorTrackId, actorName, actorRole }) {
  const dates = Array.isArray(claim.dates) && claim.dates.length
    ? claim.dates
    : expandDateRange(claim.startDate, claim.endDate);
  const periodNumbers = Array.isArray(claim.periodNumbers) ? claim.periodNumbers : [];
  const sourceType = claim.claimType === 'MEDICAL' ? 'LEAVE_REQUEST' : 'OD_REQUEST';
  const labelPrefix = claim.claimType === 'MEDICAL' ? 'Medical Credit' : 'OD Credit';

  const sortedDates = [...dates].sort();
  const rangeStart = new Date(`${sortedDates[0]}T00:00:00.000Z`);
  const rangeEnd = new Date(`${sortedDates[sortedDates.length - 1]}T23:59:59.999Z`);
  const dateSet = new Set(sortedDates);

  const studentTrackIds = [...new Set(claim.students.map(s => s.studentTrackId).filter(Boolean))];
  const classIds = await buildClassIdSet(claim.students.map(s => s.classId));

  const queryOr = [{ 'periods.records.studentTrackId': { $in: studentTrackIds } }];
  if (classIds.length) queryOr.push({ classId: { $in: classIds } });

  const attDocs = await M.ClassAttendance.find({
    date: { $gte: rangeStart, $lte: rangeEnd },
    $or: queryOr
  });

  const statsByStudent = new Map();
  for (const s of claim.students) {
    statsByStudent.set(s.studentTrackId, {
      studentTrackId: s.studentTrackId,
      studentName: s.studentName || s.studentTrackId,
      classId: s.classId || '',
      periodsConverted: 0,
      entitlementsUpserted: 0,
      newOverallPercentage: null
    });
  }

  const affectedSubjects = new Set();
  const frozenDates = new Set();
  let totalPeriodsConverted = 0;

  for (const doc of attDocs) {
    const docDate = doc.date ? new Date(doc.date).toISOString().slice(0, 10) : '';
    if (!dateSet.has(docDate)) continue;
    if (await whyFrozen(doc.classId, docDate)) { frozenDates.add(docDate); continue; } // that semester is final
    let docModified = false;

    for (const period of (doc.periods || [])) {
      const pNum = period.periodNumber || (Array.isArray(period.periodNumbers) ? period.periodNumbers[0] : null);
      if (periodNumbers.length > 0 && !periodNumbers.includes(pNum)) continue;

      for (const rec of (period.records || [])) {
        const st = statsByStudent.get(rec.studentTrackId);
        if (!st) continue;
        const prevStatus = rec.status;
        if (prevStatus === 'AB' || rec.reason !== 'od') {
          rec.status = 'P';
          rec.reason = 'od';
          rec.source = { type: sourceType, id: claim.claimId };
          rec.locked = true;
          if (!Array.isArray(rec.history)) rec.history = [];
          rec.history.push({
            status: 'P',
            reason: 'od',
            by: actorTrackId || 'system',
            role: actorRole || 'hod',
            at: new Date(),
            note: `Retroactive ${labelPrefix} (${claim.claimId} - ${claim.title}): ${prevStatus} -> P`
          });
          docModified = true;
          if (prevStatus === 'AB') {
            st.periodsConverted += 1;
            totalPeriodsConverted += 1;
            if (period.subjectTrackId) affectedSubjects.add(period.subjectTrackId);
          }
        }
      }
    }

    if (docModified) {
      doc.updatedAt = new Date();
      await doc.save();
    }
  }

  // Upsert AttendanceEntitlements for every (student, date) in window
  let totalEntitlements = 0;
  for (const s of claim.students) {
    const st = statsByStudent.get(s.studentTrackId);
    for (const dateStr of sortedDates) {
      await M.AttendanceEntitlement.findOneAndUpdate(
        {
          studentTrackId: s.studentTrackId,
          sourceId: claim.claimId,
          date: dateStr
        },
        {
          $set: {
            studentTrackId: s.studentTrackId,
            classId: s.classId || claim.classId || 'UNKNOWN',
            date: dateStr,
            periodNumbers,
            countsAs: 'present',
            reason: 'od',
            locked: true,
            pending: false,
            sourceType,
            sourceId: claim.claimId,
            label: `${labelPrefix}: ${claim.title}`.slice(0, 120),
            status: 'active'
          }
        },
        { upsert: true, new: true }
      );
      if (st) st.entitlementsUpserted += 1;
      totalEntitlements += 1;
    }

    // Recalculate live StudentAttendance & Student.attendancePercentage
    try {
      const calc = await computeStudentAttendance(s.studentTrackId, s.classId || claim.classId);
      if (calc && st) {
        st.newOverallPercentage = calc.overallPercentage;
      }
    } catch (calcErr) {
      console.warn('[OdRetroCredit] computeStudentAttendance failed for', s.studentTrackId, calcErr.message);
    }
  }

  const details = [...statsByStudent.values()].map(x => ({
    studentTrackId: x.studentTrackId,
    studentName: x.studentName,
    periodsConverted: x.periodsConverted,
    entitlementsUpserted: x.entitlementsUpserted,
    newOverallPercentage: x.newOverallPercentage
  }));

  const summary = {
    studentsCredited: details.length,
    periodsConverted: totalPeriodsConverted,
    affectedSubjects: [...affectedSubjects],
    frozenDates: [...frozenDates].sort(),
    entitlementsUpserted: totalEntitlements,
    details,
    creditedAt: new Date()
  };

  try {
    await logAction({
      action: 'RETRO_CREDIT_CLAIM_APPROVED',
      category: 'attendance',
      userId: actorTrackId || 'system',
      userName: actorName || 'Approver',
      role: actorRole || 'hod',
      targetId: claim.claimId,
      targetType: 'OdRetroClaim',
      deptCode: claim.deptCode || '',
      details: {
        claimId: claim.claimId,
        claimType: claim.claimType,
        title: claim.title,
        dateRange: `${claim.startDate} to ${claim.endDate}`,
        studentsCredited: summary.studentsCredited,
        periodsConverted: summary.periodsConverted,
        affectedSubjects: summary.affectedSubjects
      }
    });
  } catch (logErr) {
    console.warn('[OdRetroCredit] logAction warning:', logErr.message);
  }

  return summary;
}

module.exports = {
  expandDateRange,
  generateRetroClaimId,
  previewRetroImpact,
  applyRetroactiveCredit
};
