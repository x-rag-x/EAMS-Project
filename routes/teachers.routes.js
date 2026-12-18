const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const mongoose = require('mongoose');
const bcrypt = require('@node-rs/bcrypt');
const M = require('../models');
const cfg = require('../config');
const { authMiddleware, requirePage, scopeFilter, assertInScope, isSudo, invalidateUserStatusCache } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/teachers.schema');
const { logAction } = require('../utils/logAction');
const countService = require('../services/countService');
const { isSudoAdmin, isSuperAdmin, isSubAdmin, isPrincipalUser, isAdminUser, isSuperAdminForDept, canGrant, sanitizeTeacherPrivileges, hasSpecial, hasInstitutionReach } = require('../utils/access');
const { validatePassword } = require('../utils/passwordValidator');
const { assertNotLastSudoAdmin } = require('../utils/adminGuards');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { sanitizeFullName, splitFirstLastName } = require('../utils/nameFormat');
const crypto = require('crypto');
const { getTeacherIdentity, resolveTeacherRange } = require('../utils/teacherSchedule');
const { todayInInstitutionTz } = require('../utils/institutionTime');
const { setPassword, syncPasswordUsername, terminateUserSessions } = require('../utils/passwordService');

function cleanDeptText(val) {
  const s = String(val || '').trim();
  return (!s || /^[-—\s]*select[-—\s]*$/i.test(s)) ? '' : s;
}

// Compute next available Employee Track ID (e.g. TR-EMP-001, TR-EMP-002, ...)
function buildTeacherTrackId(rawEmpNo) {
  const clean = String(rawEmpNo || '').trim().toUpperCase();
  if (!clean) return 'TR-EMP-' + Date.now();
  const match = clean.match(/^(?:TR[-_]?)?EMP[-_]?([A-Z0-9]+)$/i);
  if (match) return `TR-EMP-${match[1]}`;
  if (clean.startsWith('TR-')) return clean;
  return `TR-EMP-${clean.replace(/^TR[-_]?/, '')}`;
}

router.get('/next-emp-id', authMiddleware, validate(S['GET /next-emp-id']), asyncHandler(async (req, res, next) => {
  try {
    const teachers = await M.Teacher.find({}, 'employeeNo trackId').lean();
    let maxNum = 0;
    for (const t of teachers) {
      const raw = (t.employeeNo || t.trackId || '').trim();
      const empMatch = raw.match(/EMP[-_]?(\d+)/i);
      if (empMatch) {
        const n = parseInt(empMatch[1], 10);
        if (n > maxNum && n < 100000) maxNum = n;
      } else {
        const numMatch = raw.match(/\b(\d+)\b/);
        if (numMatch) {
          const n = parseInt(numMatch[1], 10);
          if (n > maxNum && n < 100000) maxNum = n;
        }
      }
    }
    const nextNum = maxNum + 1;
    const nextEmpId = `TR-EMP-${String(nextNum).padStart(3, '0')}`;
    const nextTrackId = nextEmpId;
    return res.json({ ok: true, data: { nextEmpId, nextTrackId, maxNum, nextNum } });
  } catch (err) {
    return next(err);
  }
}));

router.get('/trackid/:trackId', authMiddleware, validate(S['GET /trackid/:trackId']), asyncHandler(async (req, res, next) => {
  try {
    const teacher = await M.Teacher.findOne(
      { trackId: req.params.trackId.trim() },
      'fullName specials trackId'
    ).lean();
    if (!teacher) return res.status(404).json({ error: 'TrackID not found' });

    let respLoad = 0;
    if (Array.isArray(teacher.responsibilities)) {
      respLoad = teacher.responsibilities.reduce((s, r) => s + (Number(r && r.workloadPeriodsPerWeek) || 0), 0);
    }
    let baseLoad = 24;
    let floorLoad = 10;
    if (teacher.deptId) {
      try {
        const policy = await M.WorkloadPolicy.findOne({ deptId: teacher.deptId }).lean();
        if (policy && Array.isArray(policy.designationRules)) {
          const match = policy.designationRules.find(r => (r.designation || '').toLowerCase() === (teacher.designation || '').toLowerCase()) ||
                        policy.designationRules.find(r => (r.designation || '').toLowerCase() === 'default');
          if (match) {
            baseLoad = match.maxPerWeek || 24;
            floorLoad = match.floorLoad || 10;
          }
        }
      } catch (_) {}
    }
    const allowedLoad = Math.max(floorLoad, baseLoad - respLoad);

    const isHodVal = teacher.specials?.some(s => s.option === 'isHod');
    res.json({ fullName: teacher.fullName, isHod: isHodVal, trackId: teacher.trackId });
  } catch (err) {
    return next(err);
  }
}));

// GET /api/teacher/me/roster or /api/teachers/me/roster
// Returns classes, subjects, students and today's slots with ETag support
router.get('/me/roster', authMiddleware, validate(S['GET /me/roster']), asyncHandler(async (req, res, next) => {
  try {
    if (!['teacher', 'admin'].includes(req.user?.role)) {
      return res.status(403).json({ error: 'Access denied. Teacher or admin role required.' });
    }

    const idn = await getTeacherIdentity(req.user);
    if (!idn) {
      return res.status(404).json({ error: 'Teacher record not found for the current identity.' });
    }

    const myTeacherIds = [
      String(idn._id || ''),
      String(idn.trackId || ''),
      String(idn.employeeNo || '')
    ].filter(Boolean);

    // Fetch this teacher's assignments
    const assignments = await M.Assignment.find({
      teacherId: { $in: myTeacherIds }
    }).lean();

    const classIdsSet = new Set();
    const subjectIdsSet = new Set();
    assignments.forEach(a => {
      if (a.classId) classIdsSet.add(String(a.classId));
      if (a.subjectId) subjectIdsSet.add(String(a.subjectId));
    });

    // Also include classes where this teacher is advisor or subjectTeacher
    const advisedClasses = await M.Class.find({
      $or: [
        { advisorTeacherId: { $in: myTeacherIds.filter(id => mongoose.isValidObjectId(id)) } },
        { advisorTeacherTrackId: { $in: myTeacherIds } },
        { 'subjectTeachers.teacherId': { $in: myTeacherIds.filter(id => mongoose.isValidObjectId(id)) } },
        { 'subjectTeachers.teacherTrackId': { $in: myTeacherIds } }
      ]
    }).select('_id classTrackId name department deptCode section year semester batch batchTrackId').lean();

    advisedClasses.forEach(c => {
      classIdsSet.add(String(c._id));
      if (c.classTrackId) classIdsSet.add(c.classTrackId);
    });

    const classIds = Array.from(classIdsSet);
    const subjectIds = Array.from(subjectIdsSet);

    // Resolve Class documents
    const classObjIds = classIds.filter(id => mongoose.isValidObjectId(id));
    const classes = await M.Class.find({
      $or: [
        { _id: { $in: classObjIds } },
        { classTrackId: { $in: classIds } },
        { name: { $in: classIds } }
      ]
    }).select('_id classTrackId name department deptCode section year semester batch batchTrackId').lean();

    const allValidClassIds = new Set();
    const classNames = new Set();
    classes.forEach(c => {
      allValidClassIds.add(String(c._id));
      if (c.classTrackId) allValidClassIds.add(c.classTrackId);
      if (c.name) classNames.add(c.name);
    });
    classIds.forEach(id => allValidClassIds.add(id));

    // Resolve Subject documents
    const subjectObjIds = subjectIds.filter(id => mongoose.isValidObjectId(id));
    const subjects = await M.Subject.find({
      $or: [
        { _id: { $in: subjectObjIds } },
        { subjectTrackId: { $in: subjectIds } },
        { subjectCode: { $in: subjectIds } },
        { name: { $in: subjectIds } }
      ]
    }).select('_id subjectTrackId subjectCode name deptId').lean();

    // Resolve Students for all assigned/advised classes
    const validStudentClassObjIds = Array.from(allValidClassIds).filter(id => mongoose.isValidObjectId(id));
    const studentQuery = [];
    if (validStudentClassObjIds.length > 0) {
      studentQuery.push({ classId: { $in: validStudentClassObjIds } });
    }
    const rawClassStrings = Array.from(allValidClassIds);
    if (rawClassStrings.length > 0) {
      studentQuery.push({ class: { $in: rawClassStrings } });
    }
    if (classNames.size > 0) {
      studentQuery.push({ class: { $in: Array.from(classNames) } });
    }

    const studentDocs = studentQuery.length > 0
      ? await M.Student.find({ $or: studentQuery }).select('-password').lean()
      : [];

    const studentTrackIds = studentDocs.map(s => s.trackId).filter(Boolean);
    const shadowUsers = studentTrackIds.length
      ? await M.User.find({ trackId: { $in: studentTrackIds } }).select('trackId status').lean()
      : [];
    const shadowMap = new Map(shadowUsers.map(u => [u.trackId, u]));

    const students = studentDocs.map(s => {
      const shadow = shadowMap.get(s.trackId);
      return {
        ...s,
        id: String(s._id),
        name: s.fullName,
        regNo: s.registerNo,
        deptName: s.department,
        academicYear: s.admissionYear,
        className: s.class,
        gender: s.gender || 'Male',
        residency: s.residency || 'dayscholar',
        admissionType: s.admissionType || 'Regular',
        active: shadow ? shadow.status === 'active' : true,
        status: shadow ? shadow.status : 'active'
      };
    });

    // Resolve today's slots
    let todaySlots = [];
    try {
      const todayStr = await todayInInstitutionTz();
      const days = await resolveTeacherRange(idn, todayStr, todayStr);
      todaySlots = (days && days[0] && Array.isArray(days[0].slots)) ? days[0].slots : [];
    } catch (schedErr) {
      console.warn('[teacher/me/roster] Failed resolving today slots:', schedErr.message);
    }

    const payload = {
      ok: true,
      data: {
        classes,
        subjects,
        students,
        todaySlots
      }
    };

    const body = JSON.stringify(payload);
    const etag = `"${crypto.createHash('sha1').update(body).digest('hex')}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, must-revalidate');

    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }

    res.setHeader('Content-Type', 'application/json');
    return res.status(200).send(body);
  } catch (err) {
    return next(err);
  }
}));

router.get('/:id', authMiddleware, validate(S['GET /:id']), asyncHandler(async (req, res, next) => {
  try {
    const id = req.params.id;
    let teacher = null;
    if (mongoose.isValidObjectId(id)) {
      teacher = await M.Teacher.findById(id, '-password').populate('responsibilities').lean();
    }
    if (!teacher) {
      teacher = await M.Teacher.findOne({ trackId: id }, '-password').populate('responsibilities').lean();
    }
    if (!teacher) return res.status(404).json({ error: 'Teacher not found' });
    const activeAssignments = await M.RoleAssignment.find({
      teacherId: teacher._id,
      active: true
    }).select('role').lean();
    const tRoles = activeAssignments.map(a => a.role);
    const isHodVal = teacher.specials?.some(s => s.option === 'isHod') || tRoles.includes('hod');
    const isClassAdvisorVal = teacher.specials?.some(s => s.option === 'isClassAdvisor') || tRoles.includes('classAdvisor');
    const isTTCoordVal = teacher.specials?.some(s => s.option === 'isTimeTableCoordinator') || tRoles.includes('ttCoordinator');
    const isPrincipalVal = hasSpecial(teacher, 'isPrincipal') || tRoles.includes('principal');

    let adminTier = null;
    let isSudoAdminVal = false;
    let isSuperAdminVal = false;
    let isSubAdminVal = false;

    const hasSudoRole = tRoles.includes('sudoAdmin') || teacher.pageRights?.accessRole === 'sudoAdmin' || teacher.role === 'sudo' || isSudoAdmin(teacher);
    const hasSuperRole = tRoles.includes('superAdmin') || teacher.pageRights?.accessRole === 'superAdmin' || isSuperAdmin(teacher);
    const hasSubRole = tRoles.includes('subAdmin') || teacher.pageRights?.accessRole === 'subAdmin' || isSubAdmin(teacher);

    if (hasSudoRole) {
      isSudoAdminVal = true;
      adminTier = 'sudo';
    } else if (hasSuperRole) {
      isSuperAdminVal = true;
      adminTier = 'super';
    } else if (hasSubRole) {
      isSubAdminVal = true;
      adminTier = 'sub';
    } else if (hasSpecial(teacher, 'isAdmin') || teacher.isAdmin) {
      if (teacher.username === 'admin' || !teacher.deptId || teacher.designation?.toLowerCase().includes('system admin')) {
        isSudoAdminVal = true;
        adminTier = 'sudo';
      } else {
        isSudoAdminVal = true;
        adminTier = 'sudo';
      }
    }

    const cleanFullName = sanitizeFullName(teacher.fullName || teacher.name || '');
    const nameSplit = splitFirstLastName(cleanFullName);

    if (req.user.role === 'student') {
      const cleanStuDept = cleanDeptText(teacher.department);
      return res.json({
        _id: teacher._id,
        name: cleanFullName,
        fullName: cleanFullName,
        dept: cleanStuDept,
        department: cleanStuDept,
        deptCode: teacher.deptCode,
        desig: teacher.designation,
        designation: teacher.designation,
        displayName: teacher.displayName || ''
      });
    }

    const isCallerSudo = isSudo(req);
    const hasAdminScope = req.access && (req.access.flags?.isSuper || req.access.pages?.admin || req.access.flags?.isHod);
    if (!isCallerSudo && hasAdminScope && !assertInScope(req, teacher.deptId || teacher.department)) {
      return res.status(403).json({ error: 'Access denied: cannot query teacher outside assigned department' });
    }

    const callerDeptId = (req.access?.pages?.admin?.deptId ? String(req.access.pages.admin.deptId) : '') || (req.user.deptId ? String(req.user.deptId) : '');
    const callerDeptName = req.access?.pages?.admin?.dept || req.user.department || req.user.deptName || '';
    const isSameDept = isCallerSudo ||
      (callerDeptId && String(teacher.deptId) === callerDeptId) ||
      (callerDeptName && teacher.department && String(teacher.department).toLowerCase().trim() === callerDeptName.toLowerCase().trim());

    const cleanDetailDept = cleanDeptText(teacher.department);
    res.json({
      _id: teacher._id,
      name: cleanFullName,
      fullName: cleanFullName,
      firstName: teacher.firstName ? sanitizeFullName(teacher.firstName) : nameSplit.firstName,
      lastName: (teacher.lastName !== undefined && teacher.lastName !== null && String(teacher.lastName).trim() !== '')
        ? sanitizeFullName(teacher.lastName)
        : nameSplit.lastName,
      empId: isSameDept ? teacher.employeeNo : '',
      employeeNo: isSameDept ? teacher.employeeNo : '',
      dept: cleanDetailDept,
      department: cleanDetailDept,
      deptId: teacher.deptId,
      deptCode: teacher.deptCode,
      desig: teacher.designation,
      designation: teacher.designation,
      displayName: teacher.displayName || '',
      email: isSameDept ? teacher.email : '',
      username: isSameDept ? teacher.username : '',
      trackId: teacher.trackId,
      isHOD: isHodVal,
      isClassAdvisor: isClassAdvisorVal,
      isTimeTableCoordinator: isTTCoordVal,
      isPrincipal: isPrincipalVal,
      specials: isSameDept ? (teacher.specials || []) : [],
      isAdmin: hasSpecial(teacher, 'isAdmin') || isSudoAdminVal || isSuperAdminVal || isSubAdminVal,
      isSudoAdmin: isSudoAdminVal,
      isSuperAdmin: isSuperAdminVal,
      isSubAdmin: isSubAdminVal,
      adminTier: adminTier,
      pageRights: isSameDept ? teacher.pageRights : undefined,
      active: true,
      status: 'active',
      mustChangePassword: isSameDept ? teacher.mustChangePassword : undefined,
    });
  } catch (err) {
    return next(err);
  }
}));

router.get('/', authMiddleware, validate(S['GET /']), asyncHandler(async (req, res, next) => {
  try {
    const teacherFilter = {};

    // ── R2.4 / A5 Scope Enforcement ──
    const isStudent = req.user.role === 'student';
    const isCallerSudo = isSudo(req);
    const hasAdminScope = req.access && (req.access.flags?.isSuper || req.access.pages?.admin || req.access.flags?.isHod);

    const andClauses = [];

    // Resolve caller department id and name
    let userDeptId = req.access?.pages?.admin?.deptId || req.user.deptId || null;
    let userDeptName = req.access?.pages?.admin?.dept || req.user.department || req.user.deptName || '';

    if (!isCallerSudo && hasAdminScope) {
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
    }

    if (isStudent) {
      // Students only see teachers of classes they are enrolled in
      const studentDoc = await M.Student.findOne({
        $or: [{ _id: req.user._id }, { trackId: req.user.trackId }]
      }).select('classId').lean();
      let enrolledTeacherIds = [];
      if (studentDoc && studentDoc.classId) {
        const cls = await M.Class.findById(studentDoc.classId).lean();
        if (cls) {
          if (cls.advisorTeacherId) enrolledTeacherIds.push(cls.advisorTeacherId);
          if (Array.isArray(cls.subjectTeachers)) {
            cls.subjectTeachers.forEach(st => { if (st.teacherId) enrolledTeacherIds.push(st.teacherId); });
          }
        }
      }
      andClauses.push({ _id: { $in: enrolledTeacherIds } });
    } else if (!isCallerSudo && hasAdminScope) {
      if (req.query.deptId) {
        const qDeptId = sanitizeToString(req.query.deptId);
        const isMatch = (userDeptId && String(qDeptId) === String(userDeptId)) ||
                        (userDeptName && qDeptId.toLowerCase() === userDeptName.toLowerCase());
        if ((userDeptId || userDeptName) && !isMatch) {
          return res.status(403).json({ error: 'Access denied: cannot query teachers outside assigned department' });
        }
      }

      const deptMatchOr = [];
      if (userDeptId) {
        deptMatchOr.push({ deptId: userDeptId });
        if (mongoose.Types.ObjectId.isValid(userDeptId)) {
          deptMatchOr.push({ deptId: new mongoose.Types.ObjectId(userDeptId) });
        }
      }
      if (userDeptName) {
        const escapedDept = userDeptName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        deptMatchOr.push({ department: { $regex: new RegExp(`^${escapedDept}$`, 'i') } });
      }
      if (deptMatchOr.length > 0) {
        andClauses.push({ $or: deptMatchOr });
      }
    } else if (!isCallerSudo) {
      if (req.query.deptId) {
        const qDeptId = sanitizeToString(req.query.deptId);
        const regDeptOr = [{ deptId: qDeptId }];
        if (mongoose.Types.ObjectId.isValid(qDeptId)) {
          regDeptOr.push({ deptId: new mongoose.Types.ObjectId(qDeptId) });
        }
        andClauses.push({ $or: regDeptOr });
      }
    } else {
      // Sudo Admin
      if (req.query.deptId) {
        const qDeptId = sanitizeToString(req.query.deptId);
        const sudoDeptOr = [{ deptId: qDeptId }];
        if (mongoose.Types.ObjectId.isValid(qDeptId)) {
          sudoDeptOr.push({ deptId: new mongoose.Types.ObjectId(qDeptId) });
        }
        andClauses.push({ $or: sudoDeptOr });
      }
    }

    if (req.query.dept) {
      const qDept = sanitizeToString(req.query.dept);
      const escapedQDept = qDept.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      andClauses.push({ department: { $regex: new RegExp(`^${escapedQDept}$`, 'i') } });
    }
    if (req.query.q) {
      const q = sanitizeToString(req.query.q);
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');  // LOOP-07: prevent ReDoS
      andClauses.push({
        $or: [
          { fullName: { $regex: escaped, $options: 'i' } },
          { employeeNo: { $regex: escaped, $options: 'i' } },
          { email: { $regex: escaped, $options: 'i' } },
          { username: { $regex: escaped, $options: 'i' } },
        ]
      });
    }

    if (andClauses.length === 1) {
      Object.assign(teacherFilter, andClauses[0]);
    } else if (andClauses.length > 1) {
      teacherFilter.$and = andClauses;
    }
    
    const teachers = await M.Teacher.find(teacherFilter, '-password').sort({ fullName: 1 }).lean();
    const callerDeptId = (userDeptId ? String(userDeptId) : '') || (req.user.deptId ? String(req.user.deptId) : '');
    const callerDeptName = userDeptName || req.user.department || req.user.deptName || '';
    const teacherIds = teachers.map(t => t._id);
    const activeAssignments = await M.RoleAssignment.find({
      teacherId: { $in: teacherIds },
      active: true
    }).select('teacherId role').lean();

    const mapped = teachers.map(t => {
      const isSameDept = isCallerSudo ||
        (callerDeptId && String(t.deptId) === callerDeptId) ||
        (callerDeptName && t.department && String(t.department).toLowerCase().trim() === callerDeptName.toLowerCase().trim());
      const tRoles = activeAssignments.filter(a => String(a.teacherId) === String(t._id)).map(a => a.role);
      const isHodVal = t.specials?.some(s => s.option === 'isHod') || tRoles.includes('hod');
      const isClassAdvisorVal = t.specials?.some(s => s.option === 'isClassAdvisor') || tRoles.includes('classAdvisor');
      const isTTCoordVal = t.specials?.some(s => s.option === 'isTimeTableCoordinator') || tRoles.includes('ttCoordinator');
      const isPrincipalVal = hasSpecial(t, 'isPrincipal') || tRoles.includes('principal');

      let adminTier = null;
      let isSudoAdminVal = false;
      let isSuperAdminVal = false;
      let isSubAdminVal = false;

      const hasSudoRole = tRoles.includes('sudoAdmin') || t.pageRights?.accessRole === 'sudoAdmin' || t.role === 'sudo' || isSudoAdmin(t);
      const hasSuperRole = tRoles.includes('superAdmin') || t.pageRights?.accessRole === 'superAdmin' || isSuperAdmin(t);
      const hasSubRole = tRoles.includes('subAdmin') || t.pageRights?.accessRole === 'subAdmin' || isSubAdmin(t);

      if (hasSudoRole) {
        isSudoAdminVal = true;
        adminTier = 'sudo';
      } else if (hasSuperRole) {
        isSuperAdminVal = true;
        adminTier = 'super';
      } else if (hasSubRole) {
        isSubAdminVal = true;
        adminTier = 'sub';
      } else if (hasSpecial(t, 'isAdmin') || t.isAdmin) {
        if (t.username === 'admin' || !t.deptId || t.designation?.toLowerCase().includes('system admin')) {
          isSudoAdminVal = true;
          adminTier = 'sudo';
        } else {
          isSudoAdminVal = true;
          adminTier = 'sudo';
        }
      }

      const cleanListDept = cleanDeptText(t.department);
      if (isStudent) {
        return {
          _id: t._id,
          name: t.fullName,
          fullName: t.fullName,
          dept: cleanListDept,
          department: cleanListDept,
          desig: t.designation,
          designation: t.designation,
          displayName: t.displayName || ''
        };
      }

      return {
        _id: t._id,
        name: t.fullName,
        fullName: t.fullName,
        empId: isSameDept ? t.employeeNo : '',
        employeeNo: isSameDept ? t.employeeNo : '',
        dept: cleanListDept,
        department: cleanListDept,
        deptId: t.deptId,
        deptCode: t.deptCode,
        desig: t.designation,
        designation: t.designation,
        displayName: t.displayName || '',
        email: isSameDept ? t.email : '',
        username: isSameDept ? t.username : '',
        trackId: t.trackId,
        isHOD: isHodVal,
        isClassAdvisor: isClassAdvisorVal,
        isTimeTableCoordinator: isTTCoordVal,
        isPrincipal: isPrincipalVal,
        specials: isSameDept ? (t.specials || []) : [],
        isAdmin: hasSpecial(t, 'isAdmin') || isSudoAdminVal || isSuperAdminVal || isSubAdminVal,
        isSudoAdmin: isSudoAdminVal,
        isSuperAdmin: isSuperAdminVal,
        isSubAdmin: isSubAdminVal,
        adminTier: adminTier,
        pageRights: isSameDept ? t.pageRights : undefined,
        active: true,
        status: 'active',
        mustChangePassword: t.mustChangePassword,
      };
    });
    res.json(mapped);
  } catch (err) { return next(err); }
}));

router.post('/', authMiddleware, requirePage('admin', 'create', { tab: 'teachers' }), validate(S['POST /']), asyncHandler(async (req, res, next) => {
  try {
    if (req.scope && req.scope.type === 'department' && req.scope.deptId) {
      if (req.body.deptId && String(req.body.deptId) !== String(req.scope.deptId)) {
        return res.status(403).json({ error: 'Access denied: cannot create teacher for another department' });
      }
      req.body.deptId = req.scope.deptId;
      if (!req.body.department && req.scope.deptName) {
        req.body.department = req.scope.deptName;
      }
    }
    const { fullName, firstName, lastName, employeeNo, department, deptId, deptCode, designation, displayName, username, password, email, gender, specials } = req.body;

    if (!fullName || !username || !password || !email) {
      return res.status(400).json({
        error: 'fullName, email, username, password required'
      });
    }
    const cleanFullName = sanitizeFullName(fullName);
    const splitNames = splitFirstLastName(cleanFullName);
    const finalFirstName = (firstName ? sanitizeFullName(firstName) : splitNames.firstName) || '';
    const finalLastName = (lastName !== undefined && lastName !== null && String(lastName).trim() !== '') ? sanitizeFullName(lastName) : splitNames.lastName;

    const hash = await bcrypt.hash(password, cfg.BCRYPT_ROUNDS);
    const normalizedUsername = String(username).replace(/\s+/g, '').toLowerCase();
    const RESERVED_USERNAMES = ['admin', 'administrator', 'system', 'root', 'sudo', 'superuser'];
    if (RESERVED_USERNAMES.includes(normalizedUsername)) {
      return res.status(400).json({ error: `Username '${normalizedUsername}' is reserved by the system.` });
    }
    if (normalizedUsername.startsWith('sb-') || normalizedUsername.startsWith('tr-')) {
      return res.status(400).json({ error: "Username prefixes 'SB-' and 'TR-' are reserved for smart board device IDs" });
    }

    const normalizedEmail = String(email || '').replace(/\s+/g, '').toLowerCase();
    const emailClash = normalizedEmail
      ? await M.Teacher.findOne({ email: { $regex: new RegExp('^' + normalizedEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') } }).select('fullName').lean()
      : null;
    if (emailClash) {
      return res.status(400).json({ error: `Email "${normalizedEmail}" is already registered to ${emailClash.fullName || 'another teacher'}. Please use a different email.` });
    }

    const [usernameClash, shadowClash] = await Promise.all([
      M.Teacher.findOne({ username: { $regex: new RegExp('^' + String(normalizedUsername).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') } }),
      M.User.findOne({ username: { $regex: new RegExp('^' + String(normalizedUsername).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') } })
    ]);

    if (usernameClash) {
      return res.status(400).json({ error: `Username "@${normalizedUsername}" is already taken by ${usernameClash.fullName || 'another teacher'}. Please choose a different username.` });
    }
    if (shadowClash) {
      return res.status(400).json({ error: `Username "@${normalizedUsername}" is already in use (${shadowClash.role}). Please choose a different username.` });
    }

    // Track ID generation (fallback if not provided)
    const generatedTrackId = req.body.trackId ? String(req.body.trackId).trim() : buildTeacherTrackId(employeeNo);

    const trackClash = await M.Teacher.findOne({ trackId: generatedTrackId });
    if (trackClash) {
      return res.status(400).json({ error: `Employee ID / Track ID "${generatedTrackId}" is already assigned to ${trackClash.fullName}.` });
    }

    let initialSpecials = specials || [];
    let initialPageRights = req.body.pageRights || [];

    const sanitized = sanitizeTeacherPrivileges(req.user, null, initialSpecials, initialPageRights);
    const finalSpecials = sanitized.specials;
    const finalPageRights = sanitized.pageRights;

    const isPrincipalAssigned = finalSpecials.some(s => s && s.option === 'isPrincipal');
    if (isPrincipalAssigned) {
      await M.Teacher.updateMany(
        { 'specials.option': 'isPrincipal' },
        { $pull: { specials: { option: 'isPrincipal' } } }
      );
    }

    let finalDeptId = req.body.deptId || deptId;
    if (!finalDeptId) {
      return res.status(400).json({ error: 'Department must be selected' });
    }
    let finalDept = cleanDeptText(department || req.body.department || '');
    let finalDeptCode = deptCode || req.body.deptCode || '';
    if ((!finalDept || !finalDeptCode) && finalDeptId) {
      const dDoc = await M.Department.findById(finalDeptId).lean();
      if (dDoc) {
        if (!finalDept) finalDept = dDoc.name;
        if (!finalDeptCode) finalDeptCode = dDoc.code || dDoc.threeLetterCode || '';
      }
    }

    const teacher = await M.Teacher.create({
      fullName: cleanFullName, firstName: finalFirstName, lastName: finalLastName, employeeNo: (employeeNo || '').trim(),
      department: finalDept || '', deptId: finalDeptId || null, deptCode: finalDeptCode || '',
      designation: designation || '', displayName: String(displayName || '').trim(), email: (email || '').replace(/\s+/g, '').toLowerCase(), gender: gender || 'unspecified', username: normalizedUsername, password: hash,
      trackId: generatedTrackId,
      specials: finalSpecials,
      pageRights: finalPageRights,
      mustChangePassword: true
    });
    await M.User.findOneAndUpdate(
      { username: normalizedUsername },
      { username: normalizedUsername, role: 'teacher', trackId: teacher.trackId, status: 'active' },
      { upsert: true, returnDocument: 'after' }
    );

    const { password: _, ...teacherData } = teacher.toObject();
    await countService.modifyCount('teachers', 1).catch(() => {});
    await countService.modifyCount('activeTeachers', 1).catch(() => {});
    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Teacher Added',
      `${cleanFullName} (${normalizedUsername}) — initial password set`,
      'data',
      'info',
      req.ip,
      req.user.sessionId,
      {
        module: 'admin',
        subType: 'entry-create',
        trackId: req.user.trackId,
        actingWithAdminRights: req.user.actingWithAdminRights,
        changes: { before: null, after: teacherData }
      }
    );
    res.status(201).json({ ...teacherData, name: teacher.fullName, empId: teacher.employeeNo, dept: teacher.department, deptId: teacher.deptId, deptCode: teacher.deptCode, desig: teacher.designation });
  } catch (err) {
    if (err.code === 11000) {
      const field = Object.keys(err.keyPattern || err.keyValue || {})[0] || 'field';
      const val = err.keyValue ? err.keyValue[field] : '';
      return res.status(400).json({ error: `${field === 'email' ? 'Email' : (field === 'username' ? 'Username' : (field === 'trackId' ? 'Employee / Track ID' : field))} "${val}" is already registered. Please choose another.` });
    }
    return next(err);
  }
}));

router.put('/:id', authMiddleware, requirePage('admin', 'edit', { tab: 'teachers' }), validate(S['PUT /:id']), asyncHandler(async (req, res, next) => {
  try {
    const { password, name, empId, dept, deptId, deptCode, desig, displayName, email, username, specials, active, status, firstName, lastName } = req.body;
    let teacher = null;
    if (mongoose.isValidObjectId(req.params.id)) {
      teacher = await M.Teacher.findById(req.params.id);
    }
    if (!teacher) {
      teacher = await M.Teacher.findOne({ trackId: req.params.id });
    }
    if (!teacher) return res.status(404).json({ error: 'Teacher not found' });
    if (!assertInScope(req, teacher.deptId || teacher.department)) {
      return res.status(403).json({ error: 'Access denied: teacher is outside your department scope' });
    }
    if ((deptId !== undefined || dept !== undefined) && !isSudo(req) && !isSudoAdmin(req.user) && !hasInstitutionReach(req.user)) {
      const targetDept = deptId || dept;
      if (targetDept && !assertInScope(req, targetDept)) {
        return res.status(403).json({ error: 'Access denied: cannot reassign teacher to another department' });
      }
    }

    const isSelf = String(req.user._id) === String(teacher._id) || (req.user.trackId && req.user.trackId === teacher.trackId);
    const isTargetAdminTier = isSudoAdmin(teacher) || isSuperAdmin(teacher) || isSubAdmin(teacher) || isAdminUser(teacher) || isPrincipalUser(teacher);
    const isTargetHod = hasSpecial(teacher, 'isHod') || teacher.isHod;

    if (!isSelf && isTargetAdminTier && !canGrant(req.user, teacher.trackId || teacher._id)) {
      return res.status(403).json({
        error: 'Access denied: Only Sudo Admin can modify admin-tier or Principal accounts'
      });
    }

    const before = teacher.toObject();
    delete before.password;
    delete before.passwordHistory;

    const oldUsername = teacher.username;

    if (name) {
      teacher.fullName = sanitizeFullName(name);
      const computed = splitFirstLastName(teacher.fullName);
      teacher.firstName = (firstName ? sanitizeFullName(firstName) : computed.firstName) || '';
      teacher.lastName = (lastName !== undefined && lastName !== null && String(lastName).trim() !== '') ? sanitizeFullName(lastName) : computed.lastName;
    } else {
      if (firstName !== undefined) teacher.firstName = sanitizeFullName(firstName);
      if (lastName !== undefined) teacher.lastName = sanitizeFullName(lastName);
    }
    if (empId !== undefined) teacher.employeeNo = empId;
    if (dept !== undefined) teacher.department = cleanDeptText(dept);
    if (deptId !== undefined) teacher.deptId = deptId || null;
    if (deptCode !== undefined) teacher.deptCode = deptCode || '';
    if ((dept !== undefined || deptId !== undefined) && !teacher.department && teacher.deptId) {
      const dDoc = await M.Department.findById(teacher.deptId).lean();
      if (dDoc) {
        teacher.department = dDoc.name || '';
        if (!teacher.deptCode) teacher.deptCode = dDoc.code || dDoc.threeLetterCode || '';
      }
    }
    if (desig !== undefined) teacher.designation = desig;
    if (displayName !== undefined) teacher.displayName = String(displayName || '').trim();
    if (email !== undefined) teacher.email = (email || '').replace(/\s+/g, '').toLowerCase();
    if (req.body.joiningDate !== undefined) teacher.joiningDate = req.body.joiningDate ? new Date(req.body.joiningDate) : null;
    if (username) {
      const newUsername = (username || '').replace(/\s+/g, '').toLowerCase();
      if (newUsername.startsWith('sb-') || newUsername.startsWith('tr-')) {
        return res.status(400).json({ error: "Username prefixes 'SB-' and 'TR-' are reserved for smart board device IDs" });
      }
      if (newUsername !== teacher.username) {
        const clash = await M.Teacher.findOne({ username: newUsername, _id: { $ne: teacher._id } })
          .collation({ locale: 'en', strength: 2 });
        if (clash) {
          return res.status(400).json({ error: `Username "@${newUsername}" is already taken by ${clash.fullName}` });
        }
        teacher.username = newUsername;
      }
    }

    let passwordChanged = false;
    if (password) {
      if (!isSelf && isTargetHod && !isSudoAdmin(req.user) && !isSuperAdminForDept(req.user, teacher.deptId)) {
        return res.status(403).json({
          error: 'Access denied: Department administrators cannot reset passwords for HOD accounts outside their authority'
        });
      }
      const pwCheck = validatePassword(password, true, teacher.username);
      if (!pwCheck.isValid) {
        return res.status(400).json({ error: pwCheck.error });
      }
      await setPassword(teacher, password, {
        mustChangePassword: req.body.mustChangePassword !== undefined ? Boolean(req.body.mustChangePassword) : true,
        saveRoleDoc: false,
        terminateSessions: false,
        migratedFrom: 'teacher'
      });
      passwordChanged = true;
    }

    if (specials !== undefined || req.body.pageRights !== undefined) {
      let candidateSpecials = specials !== undefined ? specials : teacher.specials;
      let candidatePageRights = req.body.pageRights !== undefined ? req.body.pageRights : teacher.pageRights;
      const sanitized = sanitizeTeacherPrivileges(req.user, teacher, candidateSpecials, candidatePageRights);

      const willRemainSudo = isSudoAdmin({ specials: sanitized.specials, pageRights: sanitized.pageRights });
      const willBeActive = (active !== undefined ? !!active : true) && (status ? status === 'active' : true);
      if (!willRemainSudo || !willBeActive) {
        const check = await assertNotLastSudoAdmin(teacher.trackId || teacher._id);
        if (!check.allowed) {
          return res.status(403).json({ error: check.error });
        }
      }

      teacher.specials = sanitized.specials;
      teacher.pageRights = sanitized.pageRights;
      teacher.accessVersion = (teacher.accessVersion || 0) + 1;

      const isPrincipalAssigned = sanitized.specials.some(s => s && s.option === 'isPrincipal');
      if (isPrincipalAssigned) {
        await M.Teacher.updateMany(
          { _id: { $ne: teacher._id }, 'specials.option': 'isPrincipal' },
          { $pull: { specials: { option: 'isPrincipal' } } }
        );
      }
    } else if (active !== undefined || status !== undefined) {
      const willBeActive = (active !== undefined ? !!active : true) && (status ? status === 'active' : true);
      if (!willBeActive) {
        const check = await assertNotLastSudoAdmin(teacher.trackId || teacher._id);
        if (!check.allowed) {
          return res.status(403).json({ error: check.error });
        }
      }
    }

    if (active !== undefined) teacher.active = Boolean(active);
    if (status !== undefined) teacher.active = status !== 'inactive';

    await teacher.save();

    if (username && teacher.username !== oldUsername && teacher.trackId) {
      await syncPasswordUsername(teacher.trackId, teacher.username);
    }

    // Sync shadow user
    let shadowUser = await M.User.findOne({ username: oldUsername, role: 'teacher' });
    let prevShadowStatus = null;
    let effectiveStatus = status || (active !== undefined ? (active ? 'active' : 'inactive') : null);
    if (shadowUser) {
      prevShadowStatus = shadowUser.status;
      if (username && teacher.username !== shadowUser.username) {
        const shadowClash = await M.User.findOne({ username: teacher.username, _id: { $ne: shadowUser._id } });
        if (shadowClash) {
          return res.status(400).json({ error: `Username "@${teacher.username}" is already taken (${shadowClash.role})` });
        }
        shadowUser.username = teacher.username;
      }
      if (active !== undefined) shadowUser.status = active ? 'active' : 'inactive';
      if (status) shadowUser.status = status;
      effectiveStatus = shadowUser.status;
      if (effectiveStatus === 'active') {
        shadowUser.failedLogins = 0;
        shadowUser.lockedUntil = null;
      }
      await shadowUser.save();
      if (effectiveStatus === 'active' && (shadowUser.trackId || teacher.trackId)) {
        await M.LoginHistory.updateOne(
          { trackId: shadowUser.trackId || teacher.trackId },
          { $set: { failedLogins: 0, lockedUntil: null } }
        ).catch(() => {});
      }
      if (prevShadowStatus !== effectiveStatus) {
        if (prevShadowStatus !== 'active' && effectiveStatus === 'active') {
          await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', 1)).catch(() => {});
        } else if (prevShadowStatus === 'active' && effectiveStatus !== 'active') {
          await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', -1)).catch(() => {});
        }
      }
    }

    if (teacher.trackId) {
      if (passwordChanged || (effectiveStatus && effectiveStatus !== 'active')) {
        invalidateUserStatusCache(teacher.trackId);
        const logoutReason = (effectiveStatus && effectiveStatus !== 'active')
          ? 'account_deactivated'
          : (isSelf ? 'password_change' : 'admin_reset');
        await terminateUserSessions(teacher.trackId, logoutReason, {
          excludeSessionId: (isSelf && (!effectiveStatus || effectiveStatus === 'active')) ? req.user.sessionId : null
        });
      } else if (effectiveStatus === 'active') {
        invalidateUserStatusCache(teacher.trackId);
      }
    }

    const { password: _, passwordHistory: _ph, ...safeTeacher } = teacher.toObject();
    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Teacher Updated',
      teacher.fullName,
      'data',
      'info',
      req.ip,
      req.user.sessionId,
      {
        module: 'admin',
        subType: 'field-edit',
        trackId: req.user.trackId,
        actingWithAdminRights: req.user.actingWithAdminRights,
        changes: { before, after: safeTeacher }
      }
    );
    if (prevShadowStatus && effectiveStatus && prevShadowStatus !== effectiveStatus) {
      const restrictedSet = ['restricted', 'locked', 'suspended'];
      const enteredRestricted = restrictedSet.includes(effectiveStatus);
      const exitedRestricted = restrictedSet.includes(prevShadowStatus) && effectiveStatus === 'active';
      if (enteredRestricted || exitedRestricted) {
        const customReason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
        const secAction = enteredRestricted
          ? (effectiveStatus === 'locked' ? 'Account Locked' : 'Account Restricted')
          : (prevShadowStatus === 'restricted' ? 'Account Unrestricted' : 'Account Unlocked');
        const reasonText = customReason || (enteredRestricted
          ? `Status changed to ${effectiveStatus} in Teachers portal`
          : `${prevShadowStatus === 'restricted' ? 'Restriction lifted' : 'Unlocked'} in Teachers portal`);
        await logAction(
          req.user.trackId || req.user._id,
          req.user.name,
          req.user.role,
          secAction,
          `${secAction} for user: ${teacher.username} · ${reasonText}`,
          'security',
          enteredRestricted ? 'warning' : 'info',
          req.ip,
          req.user.sessionId,
          {
            module: 'admin',
            subType: 'status-change',
            trackId: req.user.trackId,
            targetTrackId: teacher.trackId || (shadowUser && shadowUser.trackId) || '',
            targetUsername: teacher.username,
            targetName: teacher.fullName || teacher.username,
            targetRole: 'teacher',
            reason: reasonText,
            changes: { before: { status: prevShadowStatus }, after: { status: effectiveStatus } }
          }
        );
      }
    }
    res.json({ ...safeTeacher, name: teacher.fullName, empId: teacher.employeeNo, dept: teacher.department, deptId: teacher.deptId, deptCode: teacher.deptCode, desig: teacher.designation });
  } catch (err) {
    if (err.code === 11000) {
      const field = Object.keys(err.keyPattern || err.keyValue || {})[0] || 'field';
      const val = err.keyValue ? err.keyValue[field] : '';
      return res.status(400).json({ error: `Duplicate error: ${field === 'username' ? 'Username' : (field === 'trackId' ? 'Employee / Track ID' : field)} "${val}" is already taken.` });
    }
    return next(err);
  }
}));

router.delete('/:id', authMiddleware, requirePage('admin', 'delete', { tab: 'teachers' }), validate(S['DELETE /:id']), asyncHandler(async (req, res, next) => {
  try {
    let teacher = null;
    if (mongoose.isValidObjectId(req.params.id)) {
      teacher = await M.Teacher.findById(req.params.id).select('-password');
    }
    if (!teacher) {
      teacher = await M.Teacher.findOne({ trackId: req.params.id }).select('-password');
    }
    if (!teacher) return res.status(404).json({ error: 'Teacher not found' });
    if (!assertInScope(req, teacher.deptId || teacher.department)) {
      return res.status(403).json({ error: 'Access denied: teacher is outside your department scope' });
    }

    const guard = await assertNotLastSudoAdmin(teacher.trackId || teacher._id);
    if (!guard.allowed) return res.status(403).json({ error: guard.error });

    const isTargetAdminTier = isSudoAdmin(teacher) || isSuperAdmin(teacher) || isSubAdmin(teacher) || isAdminUser(teacher) || isPrincipalUser(teacher);
    const isTargetHod = hasSpecial(teacher, 'isHod') || teacher.isHod;

    if (isTargetAdminTier && !canGrant(req.user, teacher.trackId || teacher._id)) {
      return res.status(403).json({
        error: 'Access denied: Only Sudo Admin can delete admin-tier or Principal accounts'
      });
    }
    if (isTargetHod && !isSudoAdmin(req.user) && !isSuperAdminForDept(req.user, teacher.deptId)) {
      return res.status(403).json({
        error: 'Access denied: Insufficient authority to delete this HOD account'
      });
    }
    
    const snapshot = teacher.toObject();
    delete snapshot.password;

    await M.UndoLog.create({
      collectionName: 'teachers', label: `Teacher: ${teacher.fullName} (@${teacher.username})`,
      snapshot, deletedBy: req.user.name, expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
    });
    
    const shadowUser = teacher.username
      ? await M.User.findOne({ username: teacher.username, role: 'teacher' }).select('status').lean().catch(() => null)
      : null;

    const deletedTeacher = await M.Teacher.findByIdAndDelete(teacher._id);
    if (deletedTeacher !== null) {
      await Promise.resolve(countService.modifyCount && countService.modifyCount('teachers', -1)).catch(() => {});
      if (!shadowUser || shadowUser.status === 'active') {
        await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', -1)).catch(() => {});
      }
    }
    
    // Also delete shadow user & terminate active sessions
    await M.User.deleteOne({ username: teacher.username, role: 'teacher' });
    if (teacher.trackId) {
      invalidateUserStatusCache(teacher.trackId);
      await terminateUserSessions(teacher.trackId, 'account_deactivated');
    }
    
    // Also delete assignments
    await M.Assignment.deleteMany({ $or: [{ teacherId: teacher._id }, { teacherTrackId: teacher.trackId }] });
    
    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Teacher Deleted',
      teacher.fullName,
      'data',
      'warning',
      req.ip,
      req.user.sessionId,
      {
        module: 'admin',
        subType: 'entry-delete',
        trackId: req.user.trackId,
        actingWithAdminRights: req.user.actingWithAdminRights,
        changes: { before: snapshot, after: null }
      }
    );
    res.json({ deleted: true });
  } catch (err) { return next(err); }
}));

module.exports = router;