const express = require('express');
const { getSetting } = require('../utils/settingsCache');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const notify = require('../services/notify');
const { buildSessionClassFilter } = require('../utils/combinedClasses');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/studentPortal.schema');
const { checkMaintenance } = require('../middleware/maintenance');
const { todayIST, nowParts } = require('../utils/institutionTime');
const { sendError } = require('../utils/sendError');
const { loadTodayPlan } = require('../services/studentPortal/todayPlan');
const { getDashboard, getAttendanceSummary, createSelfAbsent, undoSelfAbsent } = require('../services/studentPortal/studentData');
const { marginOf } = require('../services/studentPortal/attendanceSummary');
const { standingOf, getAcademicConfig } = require('../services/students/standing');
const { semestersOf } = require('../services/terms/results');
const { toRoman } = require('../utils/semester');
const { getTimetable } = require('../services/timetableEffective');
const { attendanceUpdateLimiter } = require('../utils/rateLimiters');
const { logAction } = require('../utils/logAction');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { createPwChangeToken } = require('../utils/passwordService');
const { normalizeYearRange } = require('../utils/yearFormat');

const YEAR_ROMAN = ['I', 'II', 'III', 'IV'];
const SEM_ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];

function parseYearIndex(val) {
  const s = String(val == null ? '' : val).trim().toUpperCase().replace(/^YEAR\s+|\s+YEAR$/g, '');
  if (s === 'IV' || s === '4' || s === '4TH' || s === 'FINAL') return 4;
  if (s === 'III' || s === '3' || s === '3RD' || s === 'THIRD') return 3;
  if (s === 'II' || s === '2' || s === '2ND' || s === 'SECOND') return 2;
  if (s === 'I' || s === '1' || s === '1ST' || s === 'FIRST') return 1;
  return null;
}

function parseStartYear(student) {
  if (!student) return null;
  const sources = [student.batch, student.admissionYear];
  for (const raw of sources) {
    const norm = normalizeYearRange(raw);
    const m = /^(\d{4})/.exec(norm || String(raw || '').trim());
    if (m) return Number(m[1]);
  }
  return null;
}

function computeFourYearAttendance(student, cls, classAttDocs, adjustments, studentAttDoc, minRequired, studentIdentifiers, standing) {
  const currentYearNum = parseYearIndex(cls && cls.year) || parseYearIndex(student && student.currentYear) || 1;
  const startYear = parseStartYear(student);
  const isLateral = String((student && student.admissionType) || '').toLowerCase().includes('lateral');
  const ids = Array.isArray(studentIdentifiers) ? studentIdentifiers : [];

  const buckets = {
    1: { held: 0, present: 0 },
    2: { held: 0, present: 0 },
    3: { held: 0, present: 0 },
    4: { held: 0, present: 0 }
  };

  for (const doc of classAttDocs || []) {
    let yIdx = Number(doc.year);
    if (!(yIdx >= 1 && yIdx <= 4)) {
      const semNum = Number(doc.sem);
      if (semNum >= 1 && semNum <= 8) yIdx = Math.ceil(semNum / 2);
      else if (startYear && doc.date) {
        const dt = new Date(doc.date);
        if (!isNaN(dt.getTime())) {
          const acadStart = dt.getMonth() >= 5 ? dt.getFullYear() : dt.getFullYear() - 1;
          const derived = acadStart - startYear + 1;
          if (derived >= 1 && derived <= 4) yIdx = derived;
        }
      }
    }
    if (!(yIdx >= 1 && yIdx <= 4)) continue;

    for (const period of doc.periods || []) {
      const myRecord = (period.records || []).find(r => ids.includes(r.studentTrackId));
      if (!myRecord) continue;
      const weight = (Array.isArray(period.periodNumbers) && period.periodNumbers.length > 0)
        ? period.periodNumbers.length
        : 1;
      buckets[yIdx].held += weight;
      if (myRecord.status === 'P' || myRecord.status === 'PRESENT') {
        buckets[yIdx].present += weight;
      }
    }
  }

  const stuAttRecords = (studentAttDoc && Array.isArray(studentAttDoc.records)) ? studentAttDoc.records : [];
  const adjList = Array.isArray(adjustments) ? adjustments : [];

  return [1, 2, 3, 4].map(yearIndex => {
    const roman = YEAR_ROMAN[yearIndex - 1];
    const semesters = [yearIndex * 2 - 1, yearIndex * 2];
    const semLabel = 'Sem ' + SEM_ROMAN[semesters[0] - 1] + ' & ' + SEM_ROMAN[semesters[1] - 1];
    const academicYear = startYear ? `${startYear + yearIndex - 1}-${startYear + yearIndex}` : '';

    let { held, present } = buckets[yearIndex];
    if (held === 0 && stuAttRecords.length > 0) {
      for (const rec of stuAttRecords) {
        if (semesters.includes(Number(rec.sem))) {
          held += Number(rec.classesHeld) || 0;
          present += Number(rec.classesAttended) || 0;
        }
      }
    }

    const adjDelta = adjList
      .filter(a => semesters.includes(Number(a.semester)) || (academicYear && normalizeYearRange(a.academicYear) === academicYear))
      .reduce((sum, a) => sum + (Number(a.deltaPct) || 0), 0);

    const rawPct = held > 0 ? Math.round((present / held) * 1000) / 10 : null;
    const finalPct = rawPct !== null ? Math.min(100, Math.max(0, Math.round((rawPct + adjDelta) * 10) / 10)) : null;

    let status = 'no_records';
    if (isLateral && yearIndex === 1 && held === 0) {
      status = 'lateral_exempt';
    } else if (yearIndex > currentYearNum && held === 0) {
      status = 'upcoming';
    } else if (held === 0) {
      status = yearIndex === currentYearNum ? 'in_progress' : 'no_records';
    } else if (yearIndex === currentYearNum) {
      status = 'in_progress';
    } else {
      status = finalPct >= minRequired ? 'eligible' : 'below_threshold';
    }

    // The year that is running shows the same number as every other page
    if (yearIndex === currentYearNum && standing && standing.held) {
      return {
        yearIndex, roman, label: `Year ${roman}`, academicYear, semesters, semLabel,
        held: standing.held, present: standing.present, rawPct: standing.rawPct, adjustmentDelta: standing.correction,
        finalPct: standing.pct, eligible: !standing.below, status, isCurrent: true
      };
    }

    return {
      yearIndex,
      roman,
      label: `Year ${roman}`,
      academicYear,
      semesters,
      semLabel,
      held,
      present,
      rawPct,
      adjustmentDelta: adjDelta,
      finalPct,
      eligible: finalPct !== null ? finalPct >= minRequired : null,
      status,
      isCurrent: yearIndex === currentYearNum
    };
  });
}

router.get('/me', authMiddleware, checkMaintenance, validate(S['GET /me']), async (req, res) => {
  try {
    if (req.user.role !== 'student') return res.status(403).json({ error: 'Students only' });

    if (req.user.mustChangePassword && req.user.forcePasswordChange !== false) {
      return res.json({
        ok: true,
        mustChangePassword: true,
        code: 'PASSWORD_CHANGE_REQUIRED',
        pwChangeToken: createPwChangeToken(req.user),
        user: {
          _id: req.user._id,
          name: req.user.fullName || req.user.name || req.user.username || 'Student',
          username: req.user.username,
          role: 'student',
          mustChangePassword: true
        }
      });
    }

    // ── Student profile — look up by trackId, username, or _id
    let student = null;
    if (req.user.trackId) {
      student = await M.Student.findOne({ trackId: req.user.trackId }).select('-password').lean();
    }
    if (!student && req.user.username) {
      student = await M.Student.findOne({ username: req.user.username }).select('-password').lean();
    }
    if (!student && req.user._id) {
      student = await M.Student.findById(req.user._id).select('-password').lean();
    }

    // ── User shadow record (look up by trackId or username, fallback to req.user)
    let shadowUser = null;
    if (req.user.trackId) {
      shadowUser = await M.User.findOne({ trackId: req.user.trackId }).select('-password').lean();
    }
    if (!shadowUser && req.user.username) {
      shadowUser = await M.User.findOne({ username: req.user.username }).select('-password').lean();
    }

    const effectiveTrackId = req.user.trackId || (student && student.trackId) || (shadowUser && shadowUser.trackId) || '';

    // Fetch login history for lastLogin / firstLogin
    const loginHistory = effectiveTrackId ? await M.LoginHistory.findOne({ trackId: effectiveTrackId }).lean() : null;

    // Minimum attendance requirement from settings (supports regulation-specific thresholds)
    const academicCfg = (await getSetting('academic')) || {};
    const { minAttendance: minRequired, term } = await getAcademicConfig(student);

    if (!student) {
      // No Student profile record found — return safe fallback so portal loads
      const displayName = req.user.fullName || req.user.name || req.user.username || 'Student';
      return res.json({
        user: {
          _id: shadowUser?._id || req.user._id,
          name: displayName,
          username: req.user.username,
          email: req.user.email || '',
          lastLogin: loginHistory?.lastLogin || null,
          firstLogin: loginHistory?.firstLogin || null,
          loginCount: loginHistory?.totalLogins || 0,
          createdAt: req.user.createdAt || new Date(),
        },
        student: {
          name: displayName,
          firstName: req.user.firstName || '',
          lastName: req.user.lastName || '',
          regNo: req.user.registerNo || '—',
          deptName: req.user.department || '—',
          className: '—',
          year: '—',
          section: '—',
          academicYear: '—',
          courseType: '—',
          branch: '—',
          email: req.user.email || '—',
          bloodGroup: '—',
          isClassRep: false,
        },
        attendance: {
          subjects: [],
          totalPresent: 0,
          totalAbsent: 0,
          totalClasses: 0,
          overall: 0,
          minRequired,
          academicYears: computeFourYearAttendance(null, null, [], [], null, minRequired, [])
        },
      });
    }

    // Resolve class details if available
    let cls = null;
    if (student.classId) {
      cls = await M.Class.findById(student.classId).lean();
    }
    if (!cls && student.class) {
      cls = await M.Class.findOne({ name: student.class }).lean();
    }

    // Normalize student fields for frontend consumption
    const normalizedStudent = {
      ...student,
      name: student.fullName || req.user.name || req.user.username,
      firstName: student.firstName || '',
      lastName: student.lastName || '',
      regNo: student.registerNo || req.user.registerNo || '—',
      deptName: student.department || cls?.deptName || '—',
      className: student.class || cls?.name || '—',
      year: cls?.year || student.currentYear || '—',
      section: student.section || cls?.section || '—',
      academicYear: student.admissionYear || '—',
      courseType: student.courseType || 'UG',
      branch: student.branch || 'None',
      email: student.email || req.user.email || '',
      bloodGroup: student.bloodGroup || '—',
      isClassRep: !!student.isRep,
      residency: student.residency || 'dayscholar',
      admissionType: student.admissionType || 'Regular',
    };

    // ── Attendance query: search by all possible class identifiers and student identifiers
    const studentTrackId = student.trackId || String(student._id);
    const studentIdentifiers = [studentTrackId, student.registerNo, String(student._id)].filter(Boolean);

    const classQueries = [];
    if (student.classId) classQueries.push({ classId: String(student.classId) });
    if (cls) {
      if (cls._id) classQueries.push({ classId: String(cls._id) });
      if (cls.trackId) classQueries.push({ classId: cls.trackId });
      if (cls.name) classQueries.push({ classId: cls.name });
    }
    if (student.class) classQueries.push({ classId: student.class });
    classQueries.push({ 'periods.records.studentTrackId': { $in: studentIdentifiers } });

    // With terms, the subjects are those of the running semester; earlier ones come from their saved results
    const classAttDocs = await M.ClassAttendance.find({ $or: classQueries, ...(term ? { termId: term.trackId } : {}) }).lean();

    const allSubjects = await M.Subject.find().lean();
    const subjectMapLookup = new Map();
    allSubjects.forEach(sub => {
      subjectMapLookup.set(String(sub._id), sub);
      if (sub.subjectTrackId) subjectMapLookup.set(sub.subjectTrackId, sub);
      if (sub.subjectCode) subjectMapLookup.set(sub.subjectCode, sub);
    });

    // ── Aggregate per subject
    const subjectMap = {}; // subjectTrackId → { subjectId, subjectTrackId, subjectName, teacherName, present, absent, total, dates[] }

    for (const doc of classAttDocs) {
      const dateStr = doc.date ? (typeof doc.date === 'string' ? doc.date.split('T')[0] : todayIST(doc.date)) : '';
      for (const period of doc.periods || []) {
        const sid = period.subjectTrackId;
        const subObj = subjectMapLookup.get(sid);
        const subjectName = subObj ? subObj.name : sid;

        if (!subjectMap[sid]) {
          subjectMap[sid] = {
            subjectId: subObj ? String(subObj._id) : sid,
            subjectTrackId: sid,
            subjectName: subjectName,
            teacherName: period.markedBy || '—',
            present: 0,
            absent: 0,
            total: 0,
            dates: [],
          };
        }
        const entry = subjectMap[sid];
        const myRecord = (period.records || []).find(r => studentIdentifiers.includes(r.studentTrackId));
        if (myRecord) {
          entry.total++;
          if (myRecord.status === 'P') entry.present++;
          else entry.absent++;
          entry.dates.push({ date: dateStr, status: myRecord.status === 'P' ? 'present' : 'absent' });
        }
      }
    }

    const subjects = Object.values(subjectMap).map(s => ({
      ...s,
      percentage: s.total > 0 ? Math.round((s.present / s.total) * 100) : 0,
      dates: s.dates.sort((a, b) => a.date.localeCompare(b.date)),
    }));

    // ── Overall totals
    const standing = await standingOf(student);
    const totalPresent = standing.present;
    const totalClasses = standing.held;
    const totalAbsent = totalClasses - totalPresent;

    // ── Attendance adjustments & stored StudentAttendance fallback
    const [adjustments, studentAttDoc] = await Promise.all([
      M.AttendanceAdjustment.find({
        $or: [
          { studentId: student._id },
          { studentTrackId: effectiveTrackId }
        ]
      }).lean(),
      M.StudentAttendance.findOne({ studentTrackId: studentTrackId }).lean()
    ]);
    const semesters = (await semestersOf(student)).map(s => ({
      ...s, roman: toRoman(s.semester), label: `Sem ${toRoman(s.semester)}`,
      subjects: s.subjects.map(r => ({ name: subjectMapLookup.get(r.subjectTrackId)?.name || r.subjectTrackId, held: r.held, present: r.present }))
    }));
    const academicYears = semesters.length ? [] : computeFourYearAttendance(student, cls, classAttDocs, adjustments, studentAttDoc, minRequired, studentIdentifiers, standing);

    res.json({
      user: {
        _id: shadowUser?._id || student._id,
        name: normalizedStudent.name,
        username: student.username || req.user.username,
        email: normalizedStudent.email,
        lastLogin: loginHistory?.lastLogin || null,
        firstLogin: loginHistory?.firstLogin || null,
        loginCount: loginHistory?.totalLogins || 0,
        createdAt: student.createdAt || req.user.createdAt || new Date(),
      },
      student: normalizedStudent,
      attendance: {
        subjects,
        totalPresent,
        totalAbsent,
        totalClasses,
        rawOverall: standing.rawPct ?? 0,
        overall: standing.pct ?? 0,
        noClasses: !standing.held,
        semester: term ? `Sem ${toRoman(term.semester)}` : '',
        adjustmentDelta: standing.correction,
        ...marginOf(standing),
        adjustments: adjustments.filter(a => !term || a.termId === term.trackId).map(a => ({
          kind: a.kind,
          deltaPct: a.deltaPct,
          reason: a.reason,
          appliedAt: a.appliedAt
        })),
        minRequired,
        academicYears,
        semesters,
      },
    });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to fetch student details');
  }
});

// ── Consolidated Student Pulse ─
router.get('/pulse', authMiddleware, checkMaintenance, validate(S['GET /pulse']), async (req, res) => {
  try {
    if (req.user.role !== 'student') return res.status(403).json({ error: 'Students only' });

    let student = null;
    if (req.user.trackId) {
      student = await M.Student.findOne({ trackId: req.user.trackId }).select('classId class trackId registerNo isRep').lean();
    }
    if (!student && req.user.username) {
      student = await M.Student.findOne({ username: req.user.username }).select('classId class trackId registerNo isRep').lean();
    }
    if (!student && req.user._id) {
      student = await M.Student.findById(req.user._id).select('classId class trackId registerNo isRep').lean();
    }

    if (!student) {
      return res.json({
        ok: true,
        liveSession: { active: false },
        quickPass: { active: false },
        repShare: { hasPending: false },
        unreadNotifsCount: 0,
        mustChangePassword: !!req.user.mustChangePassword
      });
    }

    const studentClassId = student.classId || student.class;
    const studentIdentifiers = [student.trackId, student.registerNo, String(student._id)].filter(Boolean);

    // Live session (primary or combined)
    let liveSessionData = { active: false };
    if (studentClassId) {
      const liveSession = await M.LiveSession.findOne({
        ...buildSessionClassFilter(studentClassId),
        active: true,
        expiresAt: { $gt: new Date() }
      }).populate('subjectId', 'name').lean();

      if (liveSession) {
        const alreadyMarked = (liveSession.markedStudents || []).some(s =>
          studentIdentifiers.includes(s.studentTrackId) ||
          String(s.studentId) === String(student._id)
        );
        liveSessionData = {
          active: true,
          sessionId: liveSession._id,
          subjectName: liveSession.subjectId?.name || 'Subject',
          alreadyMarked
        };
      }
    }

    // Quick Pass session (primary or combined)
    let quickPassData = { active: false };
    if (studentClassId) {
      const qpSession = await M.QuickPassSession.findOne({
        ...buildSessionClassFilter(studentClassId),
        active: true
      }).populate('subjectId', 'name subjectCode').lean();

      if (qpSession) {
        const alreadyMarked = (qpSession.records || []).some(r =>
          String(r.studentId) === String(student._id) ||
          (student.trackId && r.studentTrackId === student.trackId)
        );
        quickPassData = {
          active: true,
          sessionId: qpSession._id,
          sessionTrackId: qpSession.sessionTrackId,
          subjectName: qpSession.subjectId?.name || 'Subject',
          periodNumber: qpSession.periodNumber,
          date: qpSession.date,
          currentRotation: qpSession.currentRotation || 1,
          totalRotations: qpSession.totalRotations || 2,
          alreadyMarked,
          session: {
            sessionId: qpSession._id,
            sessionTrackId: qpSession.sessionTrackId,
            subjectName: qpSession.subjectId?.name || 'Subject',
            periodNumber: qpSession.periodNumber,
            date: qpSession.date,
            currentRotation: qpSession.currentRotation || 1,
            totalRotations: qpSession.totalRotations || 2
          }
        };
      }
    }

    // Rep Share (also includes co-reps in reps[] and temporary substitute reps)
    let repShareData = { hasPending: false };
    const repOr = [
      { repStudentId: student._id },
      { repStudentId: req.user._id },
      { repStudentIds: student._id }
    ];
    if (student.trackId) {
      repOr.push({ repStudentTrackId: student.trackId });
      repOr.push({ 'reps.trackId': student.trackId });
    }
    const repSession = await M.RepShareSession.findOne({
      $or: repOr,
      status: { $in: ['pending', 'in-progress'] }
    }).sort({ createdAt: -1 }).lean();

    if (repSession) {
      repShareData = {
        hasPending: true,
        sessionId: repSession._id,
        session: repSession,
        subjectName: repSession.subjectName,
        status: repSession.status
      };
    }

    // Unread notifications count
    const unreadCount = await notify.unreadCount(student._id, 'Student');

    return res.json({
      ok: true,
      liveSession: liveSessionData,
      quickPass: quickPassData,
      repShare: repShareData,
      unreadNotifsCount: unreadCount,
      mustChangePassword: !!req.user.mustChangePassword
    });
  } catch (err) {
    console.error('[Student Pulse Exception]:', err);
    return res.status(500).json({ error: 'Failed to retrieve student pulse' });
  }
});


// ── TIMETABLE & SELF-PERIOD ABSENCE ──

// GET /api/student/timetable — Latest production timetable for student's class
router.get('/timetable', authMiddleware, checkMaintenance, validate(S['GET /timetable']), async (req, res) => {
  try {
    if (req.user.role !== 'student' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Students only' });
    }
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');

    const nowP = await nowParts();
    if (req.query.date) {
      nowP.dateStr = sanitizeToString(req.query.date);
    }
    const currentHhmm = nowP.hhmm;

    const plan = await loadTodayPlan(req.user, nowP);
    if (plan.error) {
      return res.status(plan.error.status).json({ error: plan.error.message });
    }
    const { student, cls, timingSet, periodsInfo, allSlots, isHoliday, holidayReason, currentDay, selfAbsences, todaySchedule, notice: planNotice } = plan;

    if (!cls) {
      return res.json({
        ok: true,
        data: {
          class: { name: student.class || 'General', year: student.currentYear || '—' },
          timingSet: null,
          slots: [],
          overrides: [],
          currentSlot: null,
          nextSlot: null,
          todaySchedule: [],
          selfAbsences: [],
          isHoliday: currentDay === 'Sunday',
          holidayReason: currentDay === 'Sunday' ? 'Sunday (Weekly Off)' : ''
        }
      });
    }

    // Ongoing Current Slot & Upcoming Slot
    let currentSlot = null;
    let nextSlot = null;

    if (!isHoliday && todaySchedule.length > 0) {
      for (let i = 0; i < todaySchedule.length; i++) {
        const item = todaySchedule[i];
        if (item.start && item.end) {
          if (currentHhmm >= item.start && currentHhmm < item.end) {
            currentSlot = { ...item, status: 'ongoing' };
            if (i + 1 < todaySchedule.length) {
              nextSlot = { ...todaySchedule[i + 1], status: 'upcoming' };
            }
            break;
          } else if (currentHhmm < item.start) {
            if (!nextSlot) {
              nextSlot = { ...item, status: 'upcoming' };
            }
          }
        }
      }

      if (!currentSlot) {
        for (const p of periodsInfo) {
          if (p.isBreak && p.start && p.end) {
            if (currentHhmm >= p.start && currentHhmm < p.end) {
              currentSlot = {
                period: null,
                label: p.label,
                start: p.start,
                end: p.end,
                subject: p.label,
                teacher: '—',
                room: 'Campus Commons',
                isBreak: true,
                status: 'break'
              };
              break;
            }
          }
        }
      }
    }

    const timetableNotice = planNotice || null;

    return res.json({
      ok: true,
      data: {
        dateStr: nowP.dateStr,
        class: {
          _id: cls._id,
          name: cls.name,
          year: cls.year,
          deptName: cls.deptName || student.department || ''
        },
        timingSet: {
          name: timingSet?.name || 'Standard College Timings',
          periods: periodsInfo
        },
        slots: allSlots,
        notice: timetableNotice,
        todaySchedule,
        currentSlot,
        nextSlot,
        isHoliday,
        holidayReason,
        currentDay,
        selfAbsences: selfAbsences.map(sa => ({
          _id: sa._id,
          periods: sa.periods || [],
          reason: sa.reason,
          date: sa.fromDate
        }))
      }
    });
  } catch (err) {
    console.error('[Student Timetable Error]:', err);
    return res.status(500).json({ error: 'Failed to load student timetable' });
  }
});

// GET /api/student/dashboard — today's classes (merged blocks with live status), next class, tiles
router.get('/dashboard', authMiddleware, checkMaintenance, validate(S['GET /dashboard']), async (req, res) => {
  try {
    if (req.user.role !== 'student') return res.status(403).json({ error: 'Students only' });
    const out = await getDashboard(req.user, await nowParts());
    if (out.error) return res.status(out.error.status).json({ error: out.error.message });
    return res.json({ ok: true, data: out.data });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to load the dashboard');
  }
});

// GET /api/student/attendance/summary — per-day summary of the academic year; the tiles are derived from the same days
router.get('/attendance/summary', authMiddleware, checkMaintenance, validate(S['GET /attendance/summary']), async (req, res) => {
  try {
    if (req.user.role !== 'student') return res.status(403).json({ error: 'Students only' });
    const out = await getAttendanceSummary(req.user, await nowParts());
    if (out.error) return res.status(out.error.status).json({ error: out.error.message });
    return res.json({ ok: true, data: out.data });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to load the attendance summary');
  }
});

// POST /api/student/self-absent — mark yourself absent for periods of TODAY that have not started.
// Rules (today only, before each period starts, own timetable, no overlap with leave/OD, idempotent) live in
// services/studentPortal/selfAbsent.js and are enforced here, not in the browser.
router.post('/self-absent', authMiddleware, checkMaintenance, validate(S['POST /self-absent']), attendanceUpdateLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'student') return res.status(403).json({ error: 'Students only' });
    const out = await createSelfAbsent(req.user, req.body || {}, await nowParts(), { warn: console.warn });
    if (out.error) return res.status(out.status || 400).json({ error: out.error });
    if (out.audit) {
      logAction(req.user.trackId || String(req.user._id), req.user.fullName || req.user.name || 'Student', 'student',
        'student.selfAbsent.mark', 'Self-absent for period(s) ' + out.audit.periods.join(', ') + (out.audit.reason ? ' (' + out.audit.reason + ')' : ''),
        'attendance', 'info', req.ip, req.user.sessionId, { req });
    }
    return res.status(out.status || 200).json({ ok: true, message: out.message, data: out.data });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to record self-absence');
  }
});


// GET /api/student/self-absent — List self-absence records for a date
router.get('/self-absent', authMiddleware, checkMaintenance, validate(S['GET /self-absent']), async (req, res) => {
  try {
    if (req.user.role !== 'student') {
      return res.status(403).json({ error: 'Students only' });
    }

    let student = null;
    if (req.user.trackId) student = await M.Student.findOne({ trackId: req.user.trackId }).lean();
    if (!student && req.user._id) student = await M.Student.findById(req.user._id).lean();

    const date = req.query.date ? String(req.query.date).trim() : todayIST();
    const records = await M.LeaveRequest.find({
      studentId: student?._id,
      dates: date,
      leaveType: 'Self-Declared Absence',
      status: 'Approved'
    }).lean();

    return res.json({ ok: true, data: records });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch self-absence records' });
  }
});

// DELETE /api/student/self-absent/:id[?periods=3,4] — undo a self-absence, only for periods that have not started
router.delete('/self-absent/:id', authMiddleware, checkMaintenance, validate(S['DELETE /self-absent/:id']), attendanceUpdateLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'student') return res.status(403).json({ error: 'Students only' });
    const raw = req.query.periods;
    const requested = raw == null || raw === '' ? [] : String(raw).split(',').map(s => s.trim()).filter(Boolean);
    const out = await undoSelfAbsent(req.user, req.params.id, requested, await nowParts(), { warn: console.warn });
    if (out.error) return res.status(out.status || 400).json({ error: out.error });
    if (out.audit) {
      logAction(req.user.trackId || String(req.user._id), req.user.fullName || req.user.name || 'Student', 'student',
        'student.selfAbsent.undo', 'Removed self-absent for period(s) ' + out.audit.periods.join(', '),
        'attendance', 'info', req.ip, req.user.sessionId, { req });
    }
    return res.status(out.status || 200).json({ ok: true, message: out.message, data: out.data });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to remove self-absence');
  }
});


module.exports = router;

