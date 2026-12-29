const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const mongoose = require('mongoose');
const bcrypt = require('@node-rs/bcrypt');
const M = require('../models');
const cfg = require('../config');
const { authMiddleware, requirePage, assertInScope, isSudo } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/students.schema');
const { checkModuleGuard } = require('../middleware/portalGuard');
const { sendError } = require('../utils/sendError');
const { isSudoAdmin, hasInstitutionReach } = require('../utils/access');
const { logAction } = require('../utils/logAction');
const countService = require('../services/countService');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { targetInScope, adminFilter } = require('../services/students/scope');
const { trackIdsInBand } = require('../services/students/attendance');
const { standingsOf, standingOf } = require('../services/students/standing');
const { activeTerm } = require('../services/terms/termOf');
const { withOpenTerms } = require('../services/terms/assignments');
const account = require('../services/students/account');
const { overview } = require('../services/students/overview');
const { semestersOf } = require('../services/terms/results');
const { studentAccessLimiter, studentResetLimiter } = require('../utils/rateLimiters');
const { normalizeYearRange, toBatchTrackId, buildStudentTrackId } = require('../utils/yearFormat');
const { sanitizeFullName, splitFirstLastName } = require('../utils/nameFormat');
const escapeRegex = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const toGender = value => {
  const v = String(value || '').toLowerCase();
  return v === 'female' ? 'Female' : v === 'other' ? 'Other' : 'Male';
};

/** `status` and `att` list filters; both narrow by track id. */
async function signInAndAttendanceClauses(query) {
  const clauses = [];
  if (query.status && query.status !== 'all') {
    const restricted = await M.User.find({ role: 'student', status: { $ne: 'active' } }).select('trackId').lean();
    const ids = restricted.map(u => u.trackId).filter(Boolean);
    clauses.push({ trackId: query.status === 'restricted' ? { $in: ids } : { $nin: ids } });
  }
  if (query.att && query.att !== 'all') clauses.push({ trackId: { $in: await trackIdsInBand(query.att) } });
  return clauses;
}

// Quiet: an HOD who is refused here is let in by the controller guard, which logs its own refusals
const canViewAdmin = requirePage('admin', 'view', { tab: 'students', quiet: true });
const canViewController = requirePage('controller', 'view', { tab: 'students' });
const canView = (req, res, next) => {
  let settled = false;
  const fallback = () => {
    if (settled) return;
    settled = true;
    return canViewController(req, res, next);
  };
  const probeRes = {
    status() { return probeRes; },
    json() { return fallback(); },
    send() { return fallback(); },
    setHeader: res.setHeader.bind(res)
  };
  Promise.resolve(canViewAdmin(req, probeRes, (err) => {
    if (settled) return;
    if (err) return fallback();
    settled = true;
    return next();
  })).catch(fallback);
};

// GET /api/students -> Fetch students (paginated, sortable)
router.get('/', authMiddleware, validate(S['GET /']), async (req, res) => {
  try {
    const filter = {};
    let isRegularStaff = false;

    // ── R2.4 / A5 Scope Enforcement ──
    if (req.user.role === 'student') {
      filter.$or = [
        { _id: req.user._id },
        { trackId: req.user.trackId },
        { registerNo: req.user.registerNo }
      ];
    } else if (isSudo(req) || isSudoAdmin(req.user) || hasInstitutionReach(req.user) || req.user.role === 'admin') {
      if (req.query.deptId) {
        const qDeptId = sanitizeToString(req.query.deptId);
        if (mongoose.Types.ObjectId.isValid(qDeptId)) {
          filter.$or = [{ deptId: qDeptId }, { deptId: new mongoose.Types.ObjectId(qDeptId) }];
        } else {
          filter.deptId = qDeptId;
        }
      }
    } else if ((req.access && (req.access.flags?.isSuper || req.access.pages?.admin || req.access.flags?.isHod)) || req.user.isHod) {
      let userDeptId = req.access.pages?.admin?.deptId || req.user.deptId || null;
      let userDeptName = req.access.pages?.admin?.dept || req.user.department || req.user.deptName || '';

      if (!userDeptId && userDeptName) {
        const deptDoc = await M.Department.findOne({
          $or: [
            { name: userDeptName },
            { code: userDeptName }
          ]
        }).select('_id name').lean();
        if (deptDoc) {
          userDeptId = String(deptDoc._id);
          userDeptName = deptDoc.name;
        }
      } else if (userDeptId && !userDeptName) {
        const deptDoc = await M.Department.findById(userDeptId).select('_id name').lean();
        if (deptDoc) {
          userDeptName = deptDoc.name;
        }
      }

      if (!userDeptId && !userDeptName) {
        return res.status(403).json({ error: 'Access denied: department scope is required to list students' });
      }

      if (req.query.deptId) {
        const qDeptId = sanitizeToString(req.query.deptId);
        const isMatch = (userDeptId && String(qDeptId) === String(userDeptId)) ||
                        (userDeptName && qDeptId.toLowerCase() === userDeptName.toLowerCase());
        if ((userDeptId || userDeptName) && !isMatch) {
          return res.status(403).json({ error: 'Access denied: cannot query students outside assigned department' });
        }
      }

      if (req.query.classId) {
        const qClassId = sanitizeToString(req.query.classId);
        const clsDoc = await M.Class.findOne({
          $or: [
            ...(mongoose.Types.ObjectId.isValid(qClassId) ? [{ _id: qClassId }] : []),
            { trackId: qClassId },
            { classTrackId: qClassId },
            { name: qClassId }
          ]
        }).select('_id trackId classTrackId deptId deptName deptCode').lean();
        if (clsDoc) {
          const matchDept = (userDeptId && String(clsDoc.deptId) === String(userDeptId)) ||
                            (userDeptName && (clsDoc.deptName?.toLowerCase() === userDeptName.toLowerCase() || clsDoc.deptCode?.toLowerCase() === userDeptName.toLowerCase()));
          if ((userDeptId || userDeptName) && !matchDept) {
            return res.status(403).json({ error: 'Class is outside your department assignments' });
          }
        }
      }

      const deptConditions = [];
      if (userDeptId) {
        deptConditions.push({ deptId: userDeptId });
        if (mongoose.Types.ObjectId.isValid(userDeptId)) {
          deptConditions.push({ deptId: new mongoose.Types.ObjectId(userDeptId) });
        }
      }
      if (userDeptName) {
        const escapedDept = userDeptName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        deptConditions.push({ department: { $regex: new RegExp(`^${escapedDept}$`, 'i') } });
      }

      if (deptConditions.length > 0) {
        if (filter.$or) {
          filter.$and = filter.$and || [];
          filter.$and.push({ $or: filter.$or }, { $or: deptConditions });
          delete filter.$or;
        } else {
          filter.$or = deptConditions;
        }
      }
    } else {
      // Regular staff: only students in classes taught or advised by this teacher (S1 fix)
      isRegularStaff = true;
      const teacherCandidates = [
        req.user._id,
        String(req.user._id),
        req.user.trackId,
        req.user.roleId,
        req.user.username
      ].filter(Boolean);

      const [staffClasses, assignedRows] = await Promise.all([
        M.Class.find({
          $or: [
            { advisorTeacherId: req.user._id },
            { advisorTeacherTrackId: req.user.trackId },
            { 'subjectTeachers.teacherId': req.user._id },
            { 'subjectTeachers.teacherTrackId': req.user.trackId }
          ]
        }).select('_id classTrackId name').lean(),
        M.Assignment.find(await withOpenTerms({
          $or: [
            { teacherId: { $in: teacherCandidates } },
            { teacherTrackId: { $in: teacherCandidates } }
          ]
        })).select('classId').lean()
      ]);

      const assignedClassIds = assignedRows.map(a => a.classId).filter(Boolean);
      let extraClasses = [];
      if (assignedClassIds.length > 0) {
        const objIds = assignedClassIds.filter(id => mongoose.isValidObjectId(id));
        extraClasses = await M.Class.find({
          $or: [
            ...(objIds.length > 0 ? [{ _id: { $in: objIds } }] : []),
            { trackId: { $in: assignedClassIds } },
            { classTrackId: { $in: assignedClassIds } },
            { name: { $in: assignedClassIds } }
          ]
        }).select('_id trackId classTrackId name').lean();
      }

      const combinedClasses = [...staffClasses, ...extraClasses];
      const uniqueClassMap = new Map();
      combinedClasses.forEach(c => uniqueClassMap.set(String(c._id), c));
      const allStaffClasses = Array.from(uniqueClassMap.values());
      const staffClassIds = allStaffClasses.map(c => c._id);

      if (staffClassIds.length === 0) {
        const isRoster = req.query.roster === '1' || req.query.roster === true;
        return res.json(isRoster ? [] : { data: [], students: [], total: 0, page: 1, totalPages: 0, hasMore: false });
      }

      const allowed = new Set();
      allStaffClasses.forEach(c => {
        allowed.add(String(c._id));
        if (c.trackId) allowed.add(String(c.trackId));
        if (c.classTrackId) allowed.add(String(c.classTrackId));
        if (c.name) allowed.add(String(c.name));
      });
      assignedClassIds.forEach(id => allowed.add(String(id)));

      if (req.query.classId) {
        const requestedClassId = sanitizeToString(req.query.classId);
        if (!allowed.has(String(requestedClassId))) {
          return res.status(403).json({ error: 'Class is outside your assignments' });
        }
        const matched = allStaffClasses.find(c => String(c._id) === requestedClassId || c.trackId === requestedClassId || c.classTrackId === requestedClassId || c.name === requestedClassId);
        filter.classId = matched ? matched._id : (mongoose.isValidObjectId(requestedClassId) ? new mongoose.Types.ObjectId(requestedClassId) : requestedClassId);
      } else {
        filter.classId = { $in: staffClassIds };
      }
      if (req.query.deptId) filter.deptId = sanitizeToString(req.query.deptId);
    }

    if (!isRegularStaff && req.query.classId)      filter.classId      = sanitizeToString(req.query.classId);
    if (req.query.academicYear) {
      const yr = sanitizeToString(req.query.academicYear);
      const normYr = normalizeYearRange(yr);
      const altYr = normYr.includes('-') && normYr.length === 9
        ? normYr.replace(/-(\d{4})$/, function (_, y) { return '-' + y.slice(-2); })
        : normYr;
      filter.admissionYear = { $in: [normYr, yr, altYr].filter(Boolean) };
    }
    if (req.query.batch) {
      const b = sanitizeToString(req.query.batch);
      const normB = normalizeYearRange(b);
      const altB = normB.includes('-') && normB.length === 9
        ? normB.replace(/-(\d{4})$/, function (_, y) { return '-' + y.slice(-2); })
        : normB;

      const trackId = toBatchTrackId(normB);
      const batchValues = [normB, b, altB, trackId].filter(Boolean);

      const matchingClasses = await M.Class.find({ batch: { $in: [normB, b, altB] } }).select('_id').lean();
      const matchingClassIds = matchingClasses.map(function (c) { return c._id; });

      const batchConditions = [
        { batchTrackId: { $in: batchValues } },
        { batch: { $in: [normB, b, altB] } }
      ];
      if (matchingClassIds.length > 0) {
        batchConditions.push({ classId: { $in: matchingClassIds } });
      }

      if (filter.$or) {
        filter.$and = filter.$and || [];
        filter.$and.push({ $or: filter.$or }, { $or: batchConditions });
        delete filter.$or;
      } else {
        filter.$or = batchConditions;
      }
    }
    if (req.query.courseType)   filter.courseType   = sanitizeToString(req.query.courseType);
    if (req.query.admissionType) {
      const atVal = sanitizeToString(req.query.admissionType).toLowerCase().trim();
      filter.admissionType = atVal.includes('lateral') ? 'Lateral Entry' : 'Regular';
    }
    if (req.query.residency) {
      const resVal = sanitizeToString(req.query.residency).toLowerCase().trim();
      filter.residency = resVal.includes('hostel') ? 'hostel' : 'dayscholar';
    }
    if (req.query.gender) {
      const gVal = sanitizeToString(req.query.gender).toLowerCase().trim();
      if (gVal !== 'all') filter.gender = toGender(gVal);
    }
    const extra = await signInAndAttendanceClauses(req.query);
    if (extra.length) filter.$and = [...(filter.$and || []), ...extra];

    // ── Respective Search Query for Name or Register Number ──
    const rawSearch = sanitizeToString(req.query.q || req.query.search || '').trim();
    if (rawSearch) {
      const escaped = escapeRegex(rawSearch);
      const searchRegex = new RegExp(escaped, 'i');
      const searchConditions = [
        { fullName: searchRegex },
        { firstName: searchRegex },
        { lastName: searchRegex },
        { registerNo: searchRegex },
        { rollNo: searchRegex },
        { roll: searchRegex },
        { email: searchRegex },
        { username: searchRegex },
        { trackId: searchRegex }
      ];

      if (filter.$or) {
        filter.$and = filter.$and || [];
        filter.$and.push({ $or: filter.$or }, { $or: searchConditions });
        delete filter.$or;
      } else if (filter.$and) {
        filter.$and.push({ $or: searchConditions });
      } else {
        filter.$or = searchConditions;
      }
    }

    // Lightweight roster mode — demographics & basic student fields, no shadow user join
    if (req.query.roster === '1' || req.query.roster === true) {
      const roster = await M.Student.find(filter).sort({ registerNo: 1 })
        .select('fullName registerNo roll rollNo gender residency admissionType').lean();
      return res.json(roster.map(function (s) {
        return {
          name: s.fullName,
          regNo: s.registerNo,
          rollNo: s.rollNo || s.roll || '',
          gender: s.gender || 'Male',
          residency: s.residency || 'dayscholar',
          admissionType: s.admissionType || 'Regular'
        };
      }));
    }

    // Parse pagination & sorting
    var page    = Math.max(1, parseInt(req.query.page, 10) || 1);
    var limit   = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 60));
    var sortBy  = req.query.sortBy === 'fullName' ? 'fullName' : 'registerNo';
    var sortDir = req.query.sortDir === 'desc' ? -1 : 1;

    var total = await M.Student.countDocuments(filter);
    var list  = await M.Student.find(filter)
      .sort({ [sortBy]: sortDir })
      .skip((page - 1) * limit)
      .limit(limit)
      .select('_id trackId registerNo rollNo fullName firstName lastName class classId department deptId batch batchTrackId admissionYear courseType branch gender residency admissionType isRep attendancePercentage email username')
      .lean();

    var trackIds = list.map(function (s) { return s.trackId; });
    var shadowUsers = trackIds.length
      ? await M.User.find({ trackId: { $in: trackIds } }).select('trackId status').lean()
      : [];
    var shadowMap = new Map(shadowUsers.map(function (u) { return [u.trackId, u]; }));
    var standings = await standingsOf(list);

    var students = list.map(function (s) {
      var shadow = shadowMap.get(s.trackId);
      return {
        _id: s._id,
        trackId: s.trackId,
        name: s.fullName || '',
        fullName: s.fullName || '',
        firstName: s.firstName || '',
        lastName: s.lastName || '',
        regNo: s.registerNo || '',
        registerNo: s.registerNo || '',
        rollNo: s.rollNo || s.roll || '',
        email: s.email || '',
        username: s.username || (shadow ? shadow.username : '') || '',
        class: s.class || '',
        className: s.class || '',
        classId: s.classId || '',
        department: s.department || '',
        deptName: s.department || '',
        deptId: s.deptId || '',
        batch: s.batch || '',
        batchTrackId: s.batchTrackId || '',
        academicYear: s.admissionYear || '',
        admissionYear: s.admissionYear || '',
        courseType: s.courseType || 'None',
        branch: s.branch || 'None',
        gender: s.gender || 'Male',
        residency: s.residency || 'dayscholar',
        admissionType: s.admissionType || 'Regular',
        isRep: Boolean(s.isRep),
        attendancePercentage: standings.get(String(s._id))?.pct ?? null,
        active: shadow ? shadow.status === 'active' : true,
        status: shadow ? shadow.status : 'active'
      };
    });

    res.json({ data: students, students: students, total: total, page: page, hasMore: page * limit < total });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to fetch students');
  }
});

router.get('/count', authMiddleware, canView, validate(S['GET /count']), async (req, res) => {
  try {
    res.json({ count: await M.Student.countDocuments(await adminFilter(req)) });
  } catch (err) {
    return sendError(res, err, 500, 'Failed to retrieve student count');
  }
});

/** The KPI tiles. Counts only what the caller may see; the filters narrow it further. */
router.get('/summary', authMiddleware, canView, validate(S['GET /summary']), asyncHandler(async (req, res) => {
  const clauses = [await adminFilter(req)];
  const { deptId, batch, courseType, classId } = req.query;
  if (deptId && deptId !== 'all') clauses.push({ deptId });
  if (classId && classId !== 'all') clauses.push({ classId });
  if (courseType) clauses.push({ courseType });
  if (batch) {
    const norm = normalizeYearRange(batch);
    clauses.push({ $or: [{ batch: { $in: [norm, batch] } }, { batchTrackId: { $in: [norm, batch, toBatchTrackId(norm)].filter(Boolean) } }] });
  }
  const rows = await M.Student.find({ $and: clauses }).select('trackId residency admissionType createdAt deptId classId').lean();
  const trackIds = rows.map(r => r.trackId).filter(Boolean);
  const [standings, shadows] = await Promise.all([
    standingsOf(rows),
    M.User.find({ role: 'student', status: { $ne: 'active' }, trackId: { $in: trackIds } }).select('trackId').lean()
  ]);
  const WEEK = 7 * 24 * 60 * 60 * 1000;
  const now = Date.now();
  const spark = Array.from({ length: 8 }, (_, i) => {
    const until = now - (7 - i) * WEEK;
    return rows.filter(r => !r.createdAt || new Date(r.createdAt).getTime() <= until).length;
  });
  res.json({
    ok: true,
    data: {
      total: rows.length,
      newThisWeek: rows.filter(r => r.createdAt && now - new Date(r.createdAt).getTime() < WEEK).length,
      hostellers: rows.filter(r => r.residency === 'hostel').length,
      lateral: rows.filter(r => r.admissionType === 'Lateral Entry').length,
      below75: [...standings.values()].filter(s => s.pct !== null && s.pct < 75).length,
      restricted: shadows.length,
      departments: new Set(rows.map(r => String(r.deptId || '')).filter(Boolean)).size,
      classes: new Set(rows.map(r => String(r.classId || '')).filter(Boolean)).size,
      spark
    }
  });
}));

/** One student inside the caller's scope; anything else reads as not there. */
async function loadInScope(req, id = req.params.id, select = '') {
  const query = M.Student.findOne({ $and: [{ _id: id }, await adminFilter(req)] });
  return select ? query.select(select) : query;
}

router.get('/:id/overview', authMiddleware, canView, validate(S['GET /:id/overview']), asyncHandler(async (req, res) => {
  const found = await loadInScope(req);
  const stu = found && (found.toObject ? found.toObject() : found);
  if (!stu) return res.status(404).json({ error: 'Student not found', code: 'NOT_FOUND' });
  res.json({ ok: true, data: await overview(stu) });
}));

// GET /api/students/exam-search -> Search students for exam hall assignment (staff + scoped + capped; M14)
router.get('/exam-search', authMiddleware, validate(S['GET /exam-search']), async (req, res) => {
  try {
    if (!req.user || req.user.role === 'student') {
      return res.status(403).json({ error: 'Access denied: Students cannot search exam hall rosters' });
    }
    const isInstStaff = isSudo(req) || isSudoAdmin(req.user) || hasInstitutionReach(req.user) ||
      req.user.isPrincipal || req.user.role === 'principal' || req.user.role === 'admin' ||
      req.user.isExamController || req.user.role === 'teacher';
    if (!isInstStaff) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const { q, depts, year } = req.query;
    if (!q || q.trim().length < 3) {
      return res.json([]);
    }

    const filter = {
      $or: [
        { fullName: new RegExp(escapeRegex(q), 'i') },
        { registerNo: new RegExp(escapeRegex(q), 'i') }
      ]
    };

    const hasInstSearch = isSudo(req) || isSudoAdmin(req.user) || hasInstitutionReach(req.user) ||
      req.user.isPrincipal || req.user.role === 'principal' ||
      Boolean(req.access?.pages?.exams && req.access.pages.exams.scope === 'institution');

    if (!hasInstSearch) {
      if (depts) {
        const deptList = depts.split(',').map(d => d.trim()).filter(Boolean);
        if (deptList.some(d => !assertInScope(req, d))) {
          return res.status(403).json({ error: 'Access denied: Requested department is outside your scope' });
        }
        filter.department = { $in: deptList.map(d => new RegExp('^' + escapeRegex(d) + '$', 'i')) };
      } else if (req.user.deptId) {
        filter.deptId = req.user.deptId;
      } else if (req.user.department || req.user.deptName) {
        filter.department = new RegExp('^' + escapeRegex(String(req.user.department || req.user.deptName)) + '$', 'i');
      } else {
        return res.json([]);
      }
    } else if (depts) {
      // Filter by departments if provided
      const deptList = depts.split(',').map(d => d.trim()).filter(Boolean);
      if (deptList.length > 0) {
        filter.department = { $in: deptList.map(d => new RegExp(escapeRegex(d), 'i')) };
      }
    }

    // Fetch students and populate classId to filter by year
    let students = await M.Student.find(filter).select('-password -passwordHistory').populate('classId').limit(50).lean();

    // Filter by year if provided
    if (year) {
      // Map year (I, II, III, IV) to class year or match directly
      const romanToWord = { 'I': 'I Year', 'II': 'II Year', 'III': 'III Year', 'IV': 'IV Year' };
      const targetYearWord = romanToWord[year.toUpperCase()] || year;
      students = students.filter(s => {
        const classYear = s.classId?.year || '';
        return classYear.toLowerCase().includes(targetYearWord.toLowerCase()) || 
               classYear.toLowerCase().includes(year.toLowerCase());
      });
    }

    // Map to frontend expected structure
    const mapped = students.map(s => ({
      _id: s._id,
      trackId: s.trackId,
      name: s.fullName,
      regNo: s.registerNo,
      deptName: s.department,
      year: s.classId?.year || s.class || '',
      className: s.class
    }));

    delete mapped.password;
    delete mapped.passwordHistory;
    res.json(mapped);
  } catch (err) {
    return sendError(res, err, 500, 'Failed to process student request');
  }
});

// GET /api/students/:id -> Fetch single student by ID, trackId, or registerNo
/** Why this person may not read this student, or ''. Students read themselves, staff their department, advisors their class. */
async function whyNotReadable(req, student) {
  if (req.user.role === 'student') {
    const isSelf = Boolean(
      (student.trackId && req.user.trackId && student.trackId === req.user.trackId) ||
      (student.registerNo && req.user.registerNo && student.registerNo === req.user.registerNo) ||
      (req.user._id && String(student._id) === String(req.user._id))
    );
    return isSelf ? '' : 'Access denied: You may only view your own student profile';
  }
  if (isSudo(req) || isSudoAdmin(req.user) || hasInstitutionReach(req.user) || req.user.role === 'admin' || req.user.role === 'principal' || req.user.isPrincipal) return '';
  const studentDeptId = student.deptId && student.deptId._id ? student.deptId._id : student.deptId;
  if (assertInScope(req, studentDeptId || student.department)) return '';
  const rawClassId = student.classId && student.classId._id ? student.classId._id : student.classId;
  if (rawClassId && req.user.trackId) {
    const cls = await M.Class.findById(rawClassId).select('advisorTeacherTrackId secondaryAdvisorTeacherTrackId').lean();
    if (cls && (cls.advisorTeacherTrackId === req.user.trackId || cls.secondaryAdvisorTeacherTrackId === req.user.trackId)) return '';
  }
  return 'Access denied: Student is outside your assigned department or class scope';
}

// GET /api/students/:id/terms: every semester with its percentage, the running one first
router.get('/:id/terms', authMiddleware, validate(S['GET /:id/terms']), asyncHandler(async (req, res) => {
  const ref = req.params.id;
  const student = await M.Student.findOne({ $or: [...(mongoose.isValidObjectId(ref) ? [{ _id: ref }] : []), { trackId: ref }, { registerNo: ref }] }).select('trackId registerNo classId batch deptId department').lean();
  if (!student) return res.status(404).json({ error: 'Student not found' });
  const refused = await whyNotReadable(req, student);
  if (refused) return res.status(403).json({ error: refused });
  return res.json({ ok: true, data: await semestersOf(student) });
}));

router.get('/:id', authMiddleware, validate(S['GET /:id']), async (req, res) => {
  try {
    const rawId = sanitizeToString(req.params.id);
    let student = null;
    if (mongoose.isValidObjectId(rawId)) {
      student = await M.Student.findById(rawId)
        .populate('classId')
        .populate('deptId')
        .populate('hostelId')
        .select('-password')
        .lean();
    }
    if (!student) {
      student = await M.Student.findOne({ $or: [{ trackId: rawId }, { registerNo: rawId }] })
        .populate('classId')
        .populate('deptId')
        .populate('hostelId')
        .select('-password')
        .lean();
    }
    if (!student) return res.status(404).json({ error: 'Student not found' });

    // Authorization & IDOR Guard
    const refused = await whyNotReadable(req, student);
    if (refused) return res.status(403).json({ error: refused });

    const shadow = await M.User.findOne({
      $or: [
        { trackId: student.trackId },
        { username: student.username },
        { registerNo: student.registerNo }
      ]
    }).lean();
    const cleanFullName = sanitizeFullName(student.fullName || student.name || '');
    const nameSplit = splitFirstLastName(cleanFullName);
    const sFn = sanitizeFullName(student.firstName || '');
    const sLn = sanitizeFullName(student.lastName || '');
    const isInverted = sLn && nameSplit.firstName && (sLn.toLowerCase() === nameSplit.firstName.toLowerCase() || sFn.toLowerCase().includes(nameSplit.lastName.toLowerCase()));
    const finalFn = (!sFn || isInverted) ? nameSplit.firstName : sFn;
    const finalLn = (!sLn || isInverted) ? nameSplit.lastName : sLn;

    // ── Monthly Attendance Breakdown ──
    let monthlyAttendance = [];
    const ownClass = student.classId && student.classId._id ? student.classId._id : student.classId;
    const term = ownClass ? await activeTerm(String(ownClass)) : null;
    const inTerm = term ? { termId: term.trackId } : {}; // months and subjects are those of the running semester
    try {
      const studentIdentifiers = [student.trackId, student.registerNo, String(student._id)].filter(Boolean);
      const rawClassId = student.classId && student.classId._id ? student.classId._id : student.classId;
      const attQueries = [{ 'periods.records.studentTrackId': { $in: studentIdentifiers } }];
      if (rawClassId) attQueries.push({ classId: rawClassId });

      const attDocs = await M.ClassAttendance.find({ $or: attQueries, ...inTerm })
        .select('date periods.records')
        .lean()
        .maxTimeMS(3000);

      const monthMap = {};
      for (const doc of (attDocs || [])) {
        if (!doc.date) continue;
        const d = new Date(doc.date);
        if (isNaN(d.getTime())) continue;
        const mKey = d.toLocaleString('en-US', { month: 'short' });
        const mOrder = d.getFullYear() * 12 + d.getMonth();
        if (!monthMap[mKey]) {
          monthMap[mKey] = { month: mKey, order: mOrder, present: 0, absent: 0, total: 0 };
        }
        for (const period of (doc.periods || [])) {
          const rec = (period.records || []).find(r => studentIdentifiers.includes(r.studentTrackId));
          if (rec) {
            monthMap[mKey].total++;
            if (rec.status === 'P' || rec.status === 'present') monthMap[mKey].present++;
            else monthMap[mKey].absent++;
          }
        }
      }

      const oddSemesterMonths = ['Jul', 'Aug', 'Sep', 'Oct', 'Nov'];
      const evenSemesterMonths = ['Dec', 'Jan', 'Feb', 'Mar', 'Apr'];
      const recordedKeys = Object.keys(monthMap);
      if (recordedKeys.length > 0) {
        const isEven = recordedKeys.some(k => ['Jan', 'Feb', 'Mar', 'Apr', 'May'].includes(k));
        const termMonths = isEven ? evenSemesterMonths : oddSemesterMonths;

        monthlyAttendance = termMonths.map(m => {
          if (monthMap[m]) {
            const mData = monthMap[m];
            return {
              month: m,
              present: mData.present,
              absent: mData.absent,
              total: mData.total,
              pct: mData.total > 0 ? Math.round((mData.present / mData.total) * 100) : 0
            };
          }
          return {
            month: m,
            present: 0,
            absent: 0,
            total: 0,
            pct: 0
          };
        });

        for (const k of recordedKeys) {
          if (!termMonths.includes(k) && monthMap[k]) {
            const mData = monthMap[k];
            monthlyAttendance.push({
              month: k,
              present: mData.present,
              absent: mData.absent,
              total: mData.total,
              pct: mData.total > 0 ? Math.round((mData.present / mData.total) * 100) : 0
            });
          }
        }
      }
    } catch (_) {}

    // ── Additional Student Subsystems: Attendance Registry, Academic Participation, Leaves, Trust & Devices ──
    let attendanceRegistry = { subjects: [], totalPresent: 0, totalAbsent: 0, totalClasses: 0, overall: null };
    let academicParticipation = [];
    let studentLeaves = [];
    let trustAndDevices = { trustScore: 100, trustBand: 'Tier 1 (High Trust)', isLocked: false, lockedUntil: null, devices: [], ledger: [] };

    try {
      const studentIdentifiers = [student.trackId, student.registerNo, String(student._id)].filter(Boolean);
      const rawClassId = student.classId && student.classId._id ? student.classId._id : student.classId;
      const attQueries = [{ 'periods.records.studentTrackId': { $in: studentIdentifiers } }];
      if (rawClassId) attQueries.push({ classId: rawClassId });

      const [classAttDocs, allSubs] = await Promise.all([
        M.ClassAttendance.find({ $or: attQueries, ...inTerm }).lean().maxTimeMS(3000),
        M.Subject.find().lean().maxTimeMS(3000)
      ]).catch(() => [[], []]);

      const subLookup = new Map();
      allSubs.forEach(sub => {
        subLookup.set(String(sub._id), sub);
        if (sub.subjectTrackId) subLookup.set(sub.subjectTrackId, sub);
        if (sub.subjectCode) subLookup.set(sub.subjectCode, sub);
      });

      const subjectMap = {};
      for (const doc of (classAttDocs || [])) {
        for (const period of (doc.periods || [])) {
          const sid = period.subjectTrackId || period.subjectId;
          if (!sid) continue;
          const subObj = subLookup.get(String(sid)) || subLookup.get(String(period.subjectCode));
          const subKey = subObj ? String(subObj._id) : String(sid);
          if (!subjectMap[subKey]) {
            subjectMap[subKey] = {
              subjectCode: (subObj && subObj.subjectCode) || (subObj && subObj.code) || 'SUB',
              subjectName: (subObj && subObj.name) || String(sid),
              teacherName: period.markedBy || (subObj && subObj.teacherName) || 'Faculty',
              present: 0,
              absent: 0,
              total: 0
            };
          }
          const rec = (period.records || []).find(r => studentIdentifiers.includes(r.studentTrackId));
          if (rec) {
            subjectMap[subKey].total++;
            if (rec.status === 'P' || rec.status === 'present') subjectMap[subKey].present++;
            else subjectMap[subKey].absent++;
          }
        }
      }

      let subList = Object.values(subjectMap).map(s => {
        const pct = s.total > 0 ? Math.round((s.present / s.total) * 100) : null;
        return {
          ...s,
          percentage: pct,
          standing: pct === null ? 'No classes' : pct >= 75 ? 'Good' : (pct >= 65 ? 'Warning' : 'Critical')
        };
      });

      const totalP = subList.reduce((acc, s) => acc + s.present, 0);
      const totalA = subList.reduce((acc, s) => acc + s.absent, 0);
      const totalC = subList.reduce((acc, s) => acc + s.total, 0);
      const ovPct = totalC > 0 ? Math.round((totalP / totalC) * 100) : null;

      attendanceRegistry = {
        subjects: subList,
        totalPresent: totalP,
        totalAbsent: totalA,
        totalClasses: totalC,
        overall: ovPct
      };

      // Academic Participation (OD Requests)
      const odDocs = await M.ODRequest.find({
        $or: [
          { studentId: student._id },
          { studentTrackId: student.trackId },
          { studentRegNo: student.registerNo }
        ]
      }).sort({ createdAt: -1 }).limit(20).lean().maxTimeMS(3000);

      academicParticipation = (odDocs || []).map(od => ({
        id: String(od._id),
        name: od.eventDetails?.name || od.eventName || 'Academic Event Participation',
        organizer: od.eventDetails?.organizer || od.eventDetails?.hostCollege || 'Institution Partner',
        type: od.eventDetails?.type || 'Technical Symposium / Workshop',
        level: od.eventDetails?.level || 'State Level',
        dates: (Array.isArray(od.dates) && od.dates.length) ? od.dates.join(', ') : (od.eventDetails?.startDate ? `${od.eventDetails.startDate} - ${od.eventDetails.endDate || ''}` : '—'),
        daysCount: od.daysCount || 1,
        status: od.status || 'Approved',
        currentStage: od.currentStage || 'Completed',
        mentorName: od.mentorName || 'Faculty In-Charge',
        description: od.eventDetails?.description || 'Approved academic on-duty participation'
      }));

      // Leaves & Absences (LeaveRequest & HostelLeave)
      const [leaveDocs, hostelLeaves] = await Promise.all([
        M.LeaveRequest.find({
          $or: [
            { studentId: student._id },
            { studentTrackId: student.trackId },
            { studentRegNo: student.registerNo }
          ]
        }).sort({ createdAt: -1 }).limit(20).lean().maxTimeMS(3000),
        M.HostelLeave.find({ studentTrackId: student.trackId }).sort({ createdAt: -1 }).limit(10).lean().maxTimeMS(3000)
      ]);

      studentLeaves = [
        ...(leaveDocs || []).map(lr => ({
          id: String(lr._id),
          type: lr.leaveType || lr.leaveCategory || 'Leave',
          category: lr.leaveCategory || 'Academic',
          dates: (Array.isArray(lr.dates) && lr.dates.length) ? lr.dates.join(', ') : (lr.fromDate ? `${lr.fromDate} - ${lr.toDate}` : '—'),
          periods: Array.isArray(lr.periods) ? lr.periods : [],
          daysCount: lr.daysCount || 1,
          reason: lr.reason || 'Personal reasons',
          status: lr.status || lr.advisorStatus || 'Approved',
          reviewedBy: lr.advisorName || lr.reviewedBy || 'Advisor',
          createdAt: lr.createdAt ? new Date(lr.createdAt).toISOString().split('T')[0] : '—'
        })),
        ...(hostelLeaves || []).map(hl => ({
          id: String(hl._id),
          type: hl.type ? ('Hostel ' + hl.type) : 'Hostel Leave',
          category: 'Hostel Accommodation',
          dates: hl.from ? `${new Date(hl.from).toISOString().split('T')[0]} - ${new Date(hl.to).toISOString().split('T')[0]}` : '—',
          periods: [],
          daysCount: 1,
          reason: hl.reason || hl.destination || 'Hostel weekend outing',
          status: hl.status || 'Approved',
          reviewedBy: hl.decidedBy || 'Hostel Warden',
          createdAt: hl.createdAt ? new Date(hl.createdAt).toISOString().split('T')[0] : '—'
        }))
      ];

      // Trust & Devices
      const [devDocs, ledgerDocs] = await Promise.all([
        M.StudentDevice.find({
          $or: [
            { studentId: student._id },
            { trackId: student.trackId },
            { studentTrackId: student.trackId }
          ]
        }).sort({ createdAt: -1 }).lean().maxTimeMS(3000),
        M.TrustEvent.find({
          $or: [
            { studentId: student._id },
            { studentTrackId: student.trackId }
          ]
        }).sort({ createdAt: -1 }).limit(15).lean().maxTimeMS(3000)
      ]);

      const tScore = (student.trust && typeof student.trust.score === 'number') ? student.trust.score : 100;
      const tLockedUntil = student.trust?.lockedUntil ? new Date(student.trust.lockedUntil) : null;
      const isDevLocked = Boolean(tLockedUntil && tLockedUntil > new Date());

      trustAndDevices = {
        trustScore: tScore,
        trustBand: student.trust?.band || (tScore >= 90 ? 'Tier 1 (High Trust)' : (tScore >= 75 ? 'Tier 2 (Normal Trust)' : 'Tier 3 (Under Scrutiny)')),
        isLocked: isDevLocked,
        lockedUntil: tLockedUntil,
        lockReason: student.trust?.lockReason || '',
        devices: (devDocs || []).map(d => ({
          id: String(d._id),
          deviceId: d.deviceId || String(d._id),
          deviceName: d.deviceName || d.model || 'Registered Mobile Device',
          model: d.model || 'Smartphone / Laptop',
          os: d.os || d.platform || 'Android / ChromeOS',
          browser: d.browser || 'Chrome Mobile',
          ipAddress: d.ipAddress || d.ip || '10.0.4.12',
          status: d.status || 'TRUSTED',
          isTrusted: d.status === 'TRUSTED' || d.trusted !== false,
          boundAt: d.createdAt ? new Date(d.createdAt).toISOString().split('T')[0] : '—',
          lastSeen: d.lastSeen ? new Date(d.lastSeen).toISOString().split('T')[0] : 'Today'
        })),
        ledger: (ledgerDocs || []).map(le => ({
          id: String(le._id),
          eventType: le.eventType || le.type || 'Trust Verification',
          scoreDelta: le.scoreDelta != null ? le.scoreDelta : 0,
          reason: le.reason || le.note || 'Regular cryptographic verification',
          date: le.createdAt ? new Date(le.createdAt).toISOString().split('T')[0] : '—'
        }))
      };
    } catch (err) {
      console.warn('[Muster] Subsystem enrichment warning:', err.message);
    }

    const mapped = {
      ...student,
      name: cleanFullName,
      fullName: cleanFullName,
      firstName: finalFn,
      lastName: finalLn,
      regNo: student.registerNo,
      registerNo: student.registerNo,
      rollNo: student.rollNo || student.roll || '',
      email: student.email || '',
      username: student.username || (shadow && shadow.username) || '',
      deptName: (student.deptId && student.deptId.name) || student.department || '',
      department: (student.deptId && student.deptId.name) || student.department || '',
      deptCode: (student.deptId && student.deptId.code) || '',
      academicYear: student.admissionYear,
      admissionYear: student.admissionYear,
      className: (student.classId && student.classId.name) || student.class || '',
      class: (student.classId && student.classId.name) || student.class || '',
      section: (student.classId && student.classId.section) || '',
      sem: (student.classId && student.classId.sem) || '',
      hallNo: (student.classId && student.classId.hallNo) || '',
      advisorName: (student.classId && student.classId.advisorTeacherName) || '',
      deptId: (student.deptId && student.deptId._id) ? String(student.deptId._id) : (student.deptId || ''),
      classId: (student.classId && student.classId._id) ? String(student.classId._id) : (student.classId || ''),
      gender: student.gender || 'Male',
      residency: student.residency || 'dayscholar',
      admissionType: student.admissionType || 'Regular',
      isRep: Boolean(student.isRep),
      attendancePercentage: (await standingOf(student))?.pct ?? null,
      monthlyAttendance,
      attendanceRegistry,
      academicParticipation,
      leaves: studentLeaves,
      trustAndDevices,
      hostelName: (student.hostelId && student.hostelId.name) || '',
      hostelCode: (student.hostelId && student.hostelId.code) || '',
      guardians: Array.isArray(student.guardians) ? student.guardians : [],
      active: shadow ? (shadow.status === 'active') : true,
      status: shadow ? shadow.status : 'active'
    };

    delete mapped.password;
    delete mapped.passwordHistory;
    res.json(mapped);
  } catch (err) {
    return sendError(res, err, 500, 'Failed to process student request');
  }
});

router.post('/', authMiddleware, checkModuleGuard('modelAddStudent', 'Manual Student Adder'), requirePage('admin', 'create', { tab: 'students' }), validate(S['POST /']), asyncHandler(async (req, res) => {
  if (req.scope && req.scope.type === 'department' && req.scope.deptId) {
    if (req.body.deptId && String(req.body.deptId) !== String(req.scope.deptId)) {
      return res.status(403).json({ error: 'Access denied: cannot create student for another department' });
    }
    req.body.deptId = req.scope.deptId;
    if (!req.body.deptName && req.scope.deptName) {
      req.body.deptName = req.scope.deptName;
    }
    if (req.body.classId) {
      const clsDoc = await M.Class.findById(req.body.classId).lean();
      if (clsDoc && clsDoc.deptId && String(clsDoc.deptId) !== String(req.scope.deptId)) {
        return res.status(403).json({ error: 'Access denied: cannot assign student to a class in another department' });
      }
    }
  }
  const { name, regNo, rollNo, trackId, academicYear, courseType, branch, deptId, deptName, classId, className, email, username, password, isRep, batch, batchTrackId, firstName, lastName, residency, gender, admissionType } = req.body;
  const cleanFullName = sanitizeFullName(name);
  const splitNames = splitFirstLastName(cleanFullName);
  const finalFirstName = (firstName ? sanitizeFullName(firstName) : splitNames.firstName) || '';
  const finalLastName = (lastName !== undefined && lastName !== null && String(lastName).trim() !== '') ? sanitizeFullName(lastName) : splitNames.lastName;
  
  const cleanUsername = (username || regNo || '').toLowerCase().trim();
  if (!cleanUsername) return res.status(400).json({ error: 'Username or Register No is required' });
  if (cleanUsername.startsWith('sb-') || cleanUsername.startsWith('tr-')) {
    return res.status(400).json({ error: "Username prefixes 'SB-' and 'TR-' are reserved for smart board device IDs" });
  }

  // Check if student with registerNo or username already exists
  const [existsRegNo, existsUser] = await Promise.all([
    M.Student.findOne({ registerNo: regNo }).lean(),
    M.User.findOne({ username: cleanUsername }).lean()
  ]);
  if (existsRegNo) return res.status(400).json({ error: 'Student with this Register No already exists' });
  if (existsUser) return res.status(400).json({ error: `Username "${cleanUsername}" is already taken` });

  const oneTimePassword = password ? null : account.generatePassword();
  const hash = await bcrypt.hash(password || oneTimePassword, cfg.BCRYPT_ROUNDS);

  let resolvedBatch = normalizeYearRange(batch);
  let resolvedAcademicYear = normalizeYearRange(academicYear);
  let resolvedBatchTrackId = (batchTrackId || '').trim();
  if (!resolvedBatch && classId) {
    const clsDoc = await M.Class.findById(classId).lean();
    if (clsDoc && clsDoc.batch) resolvedBatch = normalizeYearRange(clsDoc.batch);
  }
  if (!resolvedBatchTrackId && resolvedBatch) {
    resolvedBatchTrackId = toBatchTrackId(resolvedBatch);
  }

  let finalDeptId = req.body.deptId || deptId;
  let finalDeptName = deptName || req.body.deptName || '';
  if (!finalDeptName && finalDeptId) {
    const dDoc = await M.Department.findById(finalDeptId).lean();
    if (dDoc) finalDeptName = dDoc.name;
  }

  const allDepts = await M.Department.find({}).lean();
  const generatedTrackId = (trackId && !trackId.startsWith('TRSTU_') && !trackId.startsWith('STU'))
    ? trackId.trim()
    : buildStudentTrackId(regNo, finalDeptId || finalDeptName, resolvedBatch, resolvedAcademicYear, allDepts);

  let stu;
  try {
    stu = await M.Student.create({
      fullName: cleanFullName,
      firstName: finalFirstName,
      lastName: finalLastName,
      registerNo: regNo,
      rollNo: (rollNo !== undefined && rollNo !== null) ? String(rollNo).trim() : '',
      class: className || '',
      classId,
      courseType: courseType || 'UG',
      branch: branch || 'None',
      department: finalDeptName || '',
      deptId: finalDeptId || null,
      admissionYear: resolvedAcademicYear || '',
      batch: resolvedBatch,
      batchTrackId: resolvedBatchTrackId,
      gender: toGender(gender),
      residency: (residency && String(residency).toLowerCase().includes('hostel')) ? 'hostel' : 'dayscholar',
      admissionType: (admissionType && String(admissionType).toLowerCase().includes('lateral')) ? 'Lateral Entry' : 'Regular',
      email: email || '',
      username: cleanUsername,
      password: hash,
      trackId: generatedTrackId,
      isRep: !!isRep,
      mustChangePassword: true
    });
    await M.User.create({
      username: cleanUsername,
      role: 'student',
      trackId: generatedTrackId,
      status: 'active'
    });
  } catch (createErr) {
    if (stu) await M.Student.findByIdAndDelete(stu._id).catch(() => {});
    throw createErr;
  }

  const studentObj = stu.toObject();
  delete studentObj.password;

  await Promise.resolve(countService.modifyCount && countService.modifyCount('students', 1)).catch(() => {});

  await logAction(
    req.user.trackId || req.user._id,
    req.user.name,
    req.user.role,
    'Student Added',
    `${stu.fullName} (${stu.registerNo})`,
    'data',
    'info',
    req.ip,
    req.user.sessionId,
    {
      module: 'admin',
      subType: 'entry-create',
      trackId: req.user.trackId,
      actingWithAdminRights: req.user.actingWithAdminRights,
      changes: { before: null, after: studentObj }
    }
  );
  res.status(201).json({ ...studentObj, name: stu.fullName, regNo: stu.registerNo, firstName: stu.firstName, lastName: stu.lastName, gender: stu.gender || 'Male', residency: stu.residency || 'dayscholar', admissionType: stu.admissionType || 'Regular', ...(oneTimePassword ? { oneTimePassword } : {}) });
}));

router.put('/:id', authMiddleware, requirePage('admin', 'edit', { tab: 'students' }), validate(S['PUT /:id']), asyncHandler(async (req, res) => {
  const stu = await M.Student.findById(req.params.id);
  if (!stu) return res.status(404).json({ error: 'Student not found' });
  if (!assertInScope(req, stu.deptId)) {
    return res.status(403).json({ error: 'Access denied: student is outside your department scope' });
  }
  if (!(await targetInScope(req, req.body))) {
    return res.status(403).json({ error: 'Access denied: the target department or class is outside your scope' });
  }

  const before = stu.toObject();
  delete before.password;
  delete before.passwordHistory;

  // password, username and track id are not edited here (ST-S2): they have their own actions.
  const { name, regNo, rollNo, className, classId, courseType, branch, deptName, deptId, academicYear, batch, batchTrackId, email, isRep, firstName, lastName, residency, gender, admissionType } = req.body;

  if (name) {
    stu.fullName = sanitizeFullName(name);
    const computed = splitFirstLastName(stu.fullName);
    stu.firstName = (firstName ? sanitizeFullName(firstName) : computed.firstName) || '';
    stu.lastName = (lastName !== undefined && lastName !== null && String(lastName).trim() !== '') ? sanitizeFullName(lastName) : computed.lastName;
  } else {
    if (firstName !== undefined) stu.firstName = sanitizeFullName(firstName);
    if (lastName !== undefined) stu.lastName = sanitizeFullName(lastName);
  }

  if (regNo) {
    const cleanRegNo = String(regNo).trim();
    if (cleanRegNo !== String(stu.registerNo || '').trim()) {
      const dupReg = await M.Student.findOne({ _id: { $ne: stu._id }, registerNo: cleanRegNo }).select('_id fullName').lean();
      if (dupReg) {
        return res.status(409).json({ error: `Register number "${cleanRegNo}" is already assigned to another student (${dupReg.fullName || 'existing student'}).` });
      }
    }
    stu.registerNo = cleanRegNo;
  }
  if (rollNo !== undefined) stu.rollNo = String(rollNo).trim();
  if (className !== undefined) stu.class = className;
  if (classId !== undefined) stu.classId = classId;
  if (courseType !== undefined) stu.courseType = courseType;
  if (branch !== undefined) stu.branch = branch;
  if (deptName !== undefined) stu.department = deptName;
  if (deptId !== undefined) stu.deptId = deptId;
  if (academicYear !== undefined) stu.admissionYear = normalizeYearRange(academicYear);
  if (batch !== undefined) {
    stu.batch = normalizeYearRange(batch);
    stu.batchTrackId = toBatchTrackId(stu.batch);
  }
  if (batchTrackId !== undefined) {
    stu.batchTrackId = batchTrackId.trim();
  } else if (batch !== undefined && !stu.batchTrackId) {
    stu.batchTrackId = toBatchTrackId(stu.batch);
  }
  if (email !== undefined) stu.email = email;
  if (isRep !== undefined) stu.isRep = isRep;
  if (gender !== undefined) {
    stu.gender = toGender(gender);
  }
  if (residency !== undefined) {
    stu.residency = (String(residency).toLowerCase().includes('hostel')) ? 'hostel' : 'dayscholar';
  }
  if (admissionType !== undefined) {
    stu.admissionType = (String(admissionType).toLowerCase().includes('lateral')) ? 'Lateral Entry' : 'Regular';
  }

  try {
    await stu.save();
  } catch (saveErr) {
    if (saveErr && saveErr.code === 11000) {
      const key = Object.keys(saveErr.keyPattern || {})[0] || 'record';
      if (key === 'registerNo') {
        return res.status(409).json({ error: `Register number "${stu.registerNo}" is already assigned to another student.` });
      }
      if (key === 'trackId') {
        return res.status(409).json({ error: `Track ID "${stu.trackId}" is already assigned to another student.` });
      }
      return res.status(409).json({ error: `A student with this ${key} already exists.` });
    }
    throw saveErr;
  }

  const after = stu.toObject();
  delete after.password;
  delete after.passwordHistory;

  await logAction(
    req.user.trackId || req.user._id,
    req.user.name,
    req.user.role,
    'Student Updated',
    stu.fullName,
    'data',
    'info',
    req.ip,
    req.user.sessionId,
    {
      module: 'admin',
      subType: 'field-edit',
      trackId: req.user.trackId,
      actingWithAdminRights: req.user.actingWithAdminRights,
      changes: { before, after }
    }
  );
  res.json({ ...after, name: stu.fullName, regNo: stu.registerNo, firstName: stu.firstName, lastName: stu.lastName });
}));

// Sign-in access has its own routes (ST-S3): scoped, logged, and restricting ends the sessions.
const notFound = res => res.status(404).json({ error: 'Student not found', code: 'NOT_FOUND' });

function setSignInAccess(status) {
  return asyncHandler(async (req, res) => {
    const stu = await M.Student.findById(req.params.id);
    if (!stu || !assertInScope(req, stu.deptId)) return notFound(res);
    const reason = String((req.body && req.body.reason) || '').trim();
    if (!(await account.setSignInStatus(req, stu, status, reason))) {
      return res.status(404).json({ error: 'Student sign-in not found', code: 'NOT_FOUND' });
    }
    res.json({ ok: true, data: { status } });
  });
}

const signInGuard = [authMiddleware, studentAccessLimiter, requirePage('admin', 'edit', { tab: 'students' })];
router.post('/:id/restrict', ...signInGuard, validate(S['POST /:id/restrict']), setSignInAccess('restricted'));
router.post('/:id/allow', ...signInGuard, validate(S['POST /:id/allow']), setSignInAccess('active'));

const resetGuard = [authMiddleware, studentResetLimiter, requirePage('admin', 'edit', { tab: 'students' })];

/** A random one-time password, shown once to the admin and never stored in plain text (ST-S4). */
router.post('/:id/reset-password', ...resetGuard, validate(S['POST /:id/reset-password']), asyncHandler(async (req, res) => {
  const stu = await M.Student.findById(req.params.id).select('+password +passwordHistory');
  if (!stu || !assertInScope(req, stu.deptId)) return notFound(res);
  const password = await account.resetPassword(req, stu);
  const emailed = req.body.email ? await account.mailPassword(stu, password) : false;
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, data: { password, emailed } });
}));

/** "Email it" on the password the admin is looking at: only sent if it really is the current one. */
router.post('/:id/email-password', ...resetGuard, validate(S['POST /:id/email-password']), asyncHandler(async (req, res) => {
  const stu = await M.Student.findById(req.params.id).select('+password');
  if (!stu || !assertInScope(req, stu.deptId)) return notFound(res);
  if (!stu.password || !(await bcrypt.compare(req.body.password, stu.password))) {
    return res.status(400).json({ error: 'That is no longer the current password', code: 'STALE_PASSWORD' });
  }
  if (!(await account.mailPassword(stu, req.body.password))) {
    return res.status(503).json({ error: 'The email could not be sent', code: 'MAIL_FAILED' });
  }
  res.json({ ok: true, data: { emailed: true } });
}));

/** Restrict, allow or delete several. Every id is checked against the caller's scope on its own. */
router.post('/bulk', ...signInGuard, validate(S['POST /bulk']), asyncHandler(async (req, res) => {
  const { op, confirm } = req.body;
  const ids = [...new Set(req.body.ids)];
  if (op === 'delete') {
    if (!isSudo(req)) return res.status(403).json({ error: 'Only a Sudo Admin can delete several students at once', code: 'FORBIDDEN' });
    if (req.body.ids.length > 50) return res.status(400).json({ error: 'Delete at most 50 students at a time', code: 'TOO_MANY' });
    if (confirm !== String(ids.length)) return res.status(400).json({ error: 'Type the number of students to confirm', code: 'CONFIRM' });
  }
  let changed = 0;
  for (const id of ids) {
    const stu = await M.Student.findById(id);
    if (!stu || !assertInScope(req, stu.deptId)) continue;
    if (op === 'delete') {
      await account.deleteStudent(req, stu);
      changed++;
    } else if (await account.setSignInStatus(req, stu, op === 'restrict' ? 'restricted' : 'active', String(req.body.reason || '').trim())) {
      changed++;
    }
  }
  res.json({ ok: true, data: { changed, skipped: ids.length - changed } });
}));

router.delete('/:id', authMiddleware, requirePage('admin', 'delete', { tab: 'students' }), validate(S['DELETE /:id']), async (req, res) => {
  try {
    const stu = await M.Student.findById(req.params.id);
    if (!stu) return res.status(404).json({ error: 'Student not found' });
    if (!assertInScope(req, stu.deptId)) {
      return res.status(403).json({ error: 'Access denied: student is outside your department scope' });
    }
    await account.deleteStudent(req, stu);
    res.json({ deleted: true });
  } catch (err) { return sendError(res, err, 500, 'Failed to process student request'); }
});

module.exports = router;