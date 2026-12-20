const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const mongoose = require('mongoose');
const M = require('../models');
const { sendNotice } = require('../services/notify/legacy');
const { getEffective, getTimetable, getBatchTimetables, toIstDateKey } = require('../services/timetableEffective');
const workspaceRoutes = require('./timetableWorkspace.routes');
const { authMiddleware, requirePage, requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/timetable.schema');
const { isSudo, isSudoAdmin, isAdminUser, hasPageRight, hasInstitutionReach } = require('../utils/access');
const { matchesUserDept } = require('../utils/leaveAuth');
const { hashBoardApiKey, verifyBoardApiKey, stripBoardSecrets } = require('../utils/boardKey');
const { logAction, getNextLogTrackId } = require('../utils/logAction');
const { decryptLog } = require('../utils/logCrypto');
const { sanitizeToString, sanitizeToObjectId } = require('../utils/sanitizeQuery');
const { buildSearch, escapeRegex } = require('../utils/search');
const { getClientIp } = require('../utils/clientIp');
const { normalizeYearRange } = require('../utils/yearFormat');
const jwt = require('jsonwebtoken');
const cfg = require('../config');
const { getSettings } = require('../utils/settingsCache');
const { todayInInstitutionTz, todayIST, nowParts } = require('../utils/institutionTime');
const {
  generateBoardApiKey,
  issueWsTicket,
  issueMonitorTicket,
  resolveRoomTimetableContext,
  sendCommandToBoard,
  pushContextToRoomBoards,
  notifyBoardUnlinked,
  notifyBoardDeleted,
  broadcastToMonitors,
  activeBoardSockets,
  issueTempBoardCode,
  verifyTempBoardCode,
  pushScopedBoardBroadcast,
  bulkCommandBoards
} = require('../services/board.socket');
const { verifySessionOwner } = require('../utils/assignmentAuth');
const { forcePushRoomContext } = require('../services/bellScheduler');
const { boardHandshakeLimiter, boardStatusPollLimiter, boardSelfRegisterLimiter, boardPairCodeLimiter } = require('../utils/rateLimiters');
const { signBoardSelfCookie, verifyBoardSelfCookie, setBoardSelfCookie } = require('../utils/boardCookie');
const { computeTeacherLoad, getTeacherAllowedLoad } = require('../services/workload');
const {
  getProductionSections,
  invalidateProductionCache,
  getTimingSets,
  timingForClass,
  sessionOfPeriod,
  getTeacherIdentity,
  buildWeeklyTemplate,
  resolveTeacherRange,
  resolveTeacherCurrentSlotAndRoom,
  getTeacherActiveNotices,
  getTeacherCommitChanges,
  dayFull
} = require('../utils/teacherSchedule');
const { getEligibleRooms, checkRoomEligibility } = require('../services/roomEligibility');
const { computeRowsHash, syncClassSubjectSet, verifySubjectSetGate } = require('../services/subjectSetService');
const { resolveHodTeacher } = require('../utils/timetableResolver');
const TTBlocks = require('../utils/spanBlocks');
const TTViews = require('../public/js/shared/ttViews.shared');
const { findFreeTeachersByClock } = require('../services/freeTeachersClock');
const { findFreeRoomSlotsByClock } = require('../services/freeRoomsClock');
const ttAccess = require('../services/ttAccess');
const commitApproval = require('../services/commitApproval');
const TTTime = require('../public/js/shared/ttTime.shared');
const timingSetsService = require('../services/timingSets.service');

// ── User Timetable Scratchpad & Clipboard History (Notes, Stash & Win+V) ──
// Mounted before parameterized /:id routes so PUT/GET /user-scratchpad is never swallowed.
router.use('/user-scratchpad', require('./scratchpad.routes'));

// ── Default institutional timing sets (seeded on first request) ──

const TIMING_SEED = [
  {
    code: 'SET_1',
    name: 'Timing Set 1 (Years I & IV)',
    applicableYears: ['1', '4', 'I', 'IV'],
    morningBreakAfter: 2,
    lunchAfter: 5,
    isDefault: true,
    periods: [
      { periodNumber: 1, number: 1, start: '08:30', end: '09:15', label: 'Period 1', isBreak: false, breakType: 'None' },
      { periodNumber: 2, number: 2, start: '09:15', end: '10:00', label: 'Period 2', isBreak: false, breakType: 'None' },
      { periodNumber: 0, number: 0, start: '10:00', end: '10:15', label: 'Morning Break', isBreak: true, breakType: 'Interval' },
      { periodNumber: 3, number: 3, start: '10:15', end: '11:00', label: 'Period 3', isBreak: false, breakType: 'None' },
      { periodNumber: 4, number: 4, start: '11:00', end: '11:45', label: 'Period 4', isBreak: false, breakType: 'None' },
      { periodNumber: 5, number: 5, start: '11:45', end: '12:30', label: 'Period 5', isBreak: false, breakType: 'None' },
      { periodNumber: 0, number: 0, start: '12:30', end: '13:15', label: 'Lunch Break', isBreak: true, breakType: 'Lunch' },
      { periodNumber: 6, number: 6, start: '13:15', end: '14:00', label: 'Period 6', isBreak: false, breakType: 'None' },
      { periodNumber: 7, number: 7, start: '14:00', end: '14:45', label: 'Period 7', isBreak: false, breakType: 'None' },
      { periodNumber: 0, number: 0, start: '14:45', end: '15:00', label: 'Tea Break', isBreak: true, breakType: 'Tea' },
      { periodNumber: 8, number: 8, start: '15:00', end: '15:45', label: 'Period 8', isBreak: false, breakType: 'None' },
      { periodNumber: 9, number: 9, start: '15:45', end: '16:30', label: 'Period 9', isBreak: false, breakType: 'None' }
    ]
  },
  {
    code: 'SET_2',
    name: 'Timing Set 2 (Years II & III)',
    applicableYears: ['2', '3', 'II', 'III'],
    morningBreakAfter: 3,
    lunchAfter: 6,
    isDefault: false,
    periods: [
      { periodNumber: 1, number: 1, start: '08:30', end: '09:15', label: 'Period 1', isBreak: false, breakType: 'None' },
      { periodNumber: 2, number: 2, start: '09:15', end: '10:00', label: 'Period 2', isBreak: false, breakType: 'None' },
      { periodNumber: 3, number: 3, start: '10:00', end: '10:45', label: 'Period 3', isBreak: false, breakType: 'None' },
      { periodNumber: 0, number: 0, start: '10:45', end: '11:00', label: 'Morning Break', isBreak: true, breakType: 'Interval' },
      { periodNumber: 4, number: 4, start: '11:00', end: '11:45', label: 'Period 4', isBreak: false, breakType: 'None' },
      { periodNumber: 5, number: 5, start: '11:45', end: '12:30', label: 'Period 5', isBreak: false, breakType: 'None' },
      { periodNumber: 6, number: 6, start: '12:30', end: '13:15', label: 'Period 6', isBreak: false, breakType: 'None' },
      { periodNumber: 0, number: 0, start: '13:15', end: '14:00', label: 'Lunch Break', isBreak: true, breakType: 'Lunch' },
      { periodNumber: 7, number: 7, start: '14:00', end: '14:45', label: 'Period 7', isBreak: false, breakType: 'None' },
      { periodNumber: 8, number: 8, start: '14:45', end: '15:30', label: 'Period 8', isBreak: false, breakType: 'None' },
      { periodNumber: 0, number: 0, start: '15:30', end: '15:45', label: 'Tea Break', isBreak: true, breakType: 'Tea' },
      { periodNumber: 9, number: 9, start: '15:45', end: '16:30', label: 'Period 9', isBreak: false, breakType: 'None' }
    ]
  }
];


// ── Authorization helpers ──

function canViewTimetable(req) {
  const u = req.user;
  if (!u) return false;
  if (isSudo(req || u)) return true;
  if (u.isHod === true || u.isTimeTableCoordinator === true || u.isPrincipal === true) return true;
  if (Array.isArray(u.specials) && u.specials.some(s => s && (s.option === 'isHod' || s.option === 'isTimeTableCoordinator' || s.option === 'isPrincipal') && s.value !== false)) return true;
  if (req.access?.pages?.timetable || req.access?.pages?.rooms) return true;
  if (hasPageRight(u, 'timetable', 'view')) return true;
  return false;
}

function canManage(req) {
  const u = req.user;
  if (!u) return false;
  if (isSudo(req || u)) return true;
  if (u.isHod === true || u.isTimeTableCoordinator === true || u.isPrincipal === true) return true;
  if (Array.isArray(u.specials) && u.specials.some(s => s && (s.option === 'isHod' || s.option === 'isTimeTableCoordinator' || s.option === 'isPrincipal') && s.value !== false)) return true;
  // S8: View-only right must NOT grant management/edit rights
  if (req.access?.pages?.timetable?.actions?.some(a => ['edit', 'create', 'publish', 'delete'].includes(a))) return true;
  if (hasPageRight(u, 'timetable', 'edit') || hasPageRight(u, 'timetable', 'create')) return true;
  return false;
}

function canAccessDev(req) {
  const u = req ? (req.user || req) : null;
  if (!u) return false;

  // Sudo Admins are strictly restricted to Production only (deny first)
  if (isSudo(req || u) || isSudoAdmin(u) || u.isSudo === true || u.isSudoAdmin === true || u.role === 'sudo' || u.role === 'admin') {
    return false;
  }

  // HOD, TT Coordinator, and Principal have full access to Development drafts and Production
  if (u.isHod === true || u.isTimeTableCoordinator === true || u.isPrincipal === true) return true;
  if (Array.isArray(u.specials) && u.specials.some(s => s && (s.option === 'isHod' || s.option === 'isTimeTableCoordinator' || s.option === 'isPrincipal') && s.value !== false)) return true;

  return false;
}

function isHodUser(u) {
  if (!u) return false;
  if (u.isHod === true || u.isHOD === true || u.role === 'hod') return true;
  if (Array.isArray(u.roles) && (u.roles.includes('hod') || u.roles.includes('HOD'))) return true;
  if (Array.isArray(u.specials) && u.specials.some(s => s && (s.option === 'isHod' || s.option === 'isHOD') && s.value !== false)) return true;
  return false;
}

function isTTCoordinatorUser(u) {
  if (!u) return false;
  if (u.isTimeTableCoordinator === true || u.isTTC === true || u.role === 'ttc') return true;
  if (Array.isArray(u.roles) && (u.roles.includes('ttCoordinator') || u.roles.includes('ttc') || u.roles.includes('timetableCoordinator'))) return true;
  if (Array.isArray(u.specials) && u.specials.some(s => s && (s.option === 'isTimeTableCoordinator' || s.option === 'isTTC') && s.value !== false)) return true;
  return false;
}

function canAccessApprovals(u) {
  // Only Timetable Coordinators and Department HoDs can see or access Timetable Verification Requests / Approvals.
  // Admins who are not TT Coordinators or HoDs do not have access.
  return isHodUser(u) || isTTCoordinatorUser(u);
}

function isTimetableWriteForbidden(req) {
  const u = req?.user;
  if (!u) return true;
  return Boolean(
    isSudo(req || u) ||
    isSudoAdmin(u) ||
    isAdminUser(u) ||
    ttAccess.isRealSudoUser(u) ||
    ttAccess.isPrincipalUser(u)
  );
}

function requireTimetableContentWrite(req, res, next) {
  if (isTimetableWriteForbidden(req)) {
    return res.status(403).json({
      error: 'Admins and Principal have read-only access to timetable content (Rule ROLE-2)'
    });
  }
  next();
}

async function resolveClassAndCheckDept(req, res, classIdOrName) {
  let classDoc = null;
  if (classIdOrName && mongoose.isValidObjectId(classIdOrName)) {
    classDoc = await M.Class.findById(sanitizeToObjectId(classIdOrName)).lean();
  } else if (typeof classIdOrName === 'string' && classIdOrName.trim()) {
    classDoc = await M.Class.findOne({ name: sanitizeToString(classIdOrName) }).lean();
  } else {
    res.status(400).json({ error: 'Valid classId or className is required.' });
    return null;
  }
  if (!classDoc) {
    res.status(404).json({ error: 'Target class not found.' });
    return null;
  }
  if (classDoc.deptId) {
    const caller = await ttAccess.resolveCallerContext(req);
    const callerDeptId = caller?.deptId ? String(caller.deptId) : (req.user?.deptId ? String(req.user.deptId) : '');
    const classDeptId = String(classDoc.deptId);
    const isCoord = await ttAccess.isCoordinatorForDept(classDeptId, req.user, caller);
    const isDeptHod = isHodUser(req.user) && callerDeptId && callerDeptId === classDeptId;
    if (!isCoord && !isDeptHod) {
      res.status(403).json({ error: 'Access denied: class belongs to another department.' });
      return null;
    }
  }
  return classDoc;
}

async function assertDeptScopeForEntity(req, res, targetDeptId, targetDeptObj = null, entityLabel = 'resource') {
  if (isInstPrivilegedReader(req)) return true;
  const caller = await ttAccess.resolveCallerContext(req);
  const effectiveDeptId = targetDeptId ? String(targetDeptId) : '';
  if (effectiveDeptId) {
    const isCoord = await ttAccess.isCoordinatorForDept(effectiveDeptId, req.user, caller);
    const callerDeptId = caller?.deptId ? String(caller.deptId) : (req.user?.deptId ? String(req.user.deptId) : '');
    const isDeptHod = isHodUser(req.user) && callerDeptId && callerDeptId === effectiveDeptId;
    if (isCoord || isDeptHod) return true;
  } else if (targetDeptObj && matchesUserDept(req.user, targetDeptObj)) {
    return true;
  }
  res.status(403).json({
    error: `Access denied: ${entityLabel} belongs to another department or requires institution-level permission.`
  });
  return false;
}

async function assertBoardRoomDeptScope(req, res, boardOrRoomId, entityLabel = 'smart board') {
  if (isInstPrivilegedReader(req)) return true;
  const rId = boardOrRoomId && typeof boardOrRoomId === 'object' && boardOrRoomId.roomId !== undefined
    ? boardOrRoomId.roomId
    : boardOrRoomId;
  if (!rId) return true;
  const roomQuery = M.Room.findById(rId);
  const room = roomQuery && typeof roomQuery.select === 'function'
    ? await roomQuery.select('deptId deptName').lean()
    : await roomQuery;
  if (room && room.deptId) {
    return assertDeptScopeForEntity(req, res, room.deptId, room, entityLabel);
  }
  return true;
}

async function isSelfSubstitution(user, { teacherId, trackId, name } = {}) {
  if (!user) return false;
  const userIds = [user._id, user.teacherId, user.roleId].filter(Boolean).map(String);
  const userTracks = [user.trackId].filter(Boolean).map(s => String(s).trim().toLowerCase());
  const userNames = [user.fullName, user.name, user.username].filter(Boolean).map(s => String(s).trim().toLowerCase());

  if (teacherId && (userIds.includes(String(teacherId)) || userTracks.includes(String(teacherId).trim().toLowerCase()))) {
    return true;
  }
  if (trackId && userTracks.includes(String(trackId).trim().toLowerCase())) {
    return true;
  }
  if (name && userNames.includes(String(name).trim().toLowerCase())) {
    return true;
  }
  if (teacherId && mongoose.isValidObjectId(teacherId) && ttAccess.isModelQueryable(M.Teacher, 'findById')) {
    const subDoc = await M.Teacher.findById(teacherId).select('_id trackId fullName name username').lean();
    if (subDoc) {
      if (userIds.includes(String(subDoc._id))) return true;
      if (subDoc.trackId && userTracks.includes(String(subDoc.trackId).trim().toLowerCase())) return true;
    }
  }
  return false;
}

/**
 * Resolves all combined-class partners (current and former live holders) that
 * syncCombinedSlotsAcrossClasses('production') would write or clear, and returns
 * any partner class whose deptId is outside the caller's authorized departments.
 */
async function findCrossDeptCombinedPartners(sourceClassId, sourceClassName, normalizedSlots, isHod, caller, hodDeptIds, user) {
  const allClasses = await M.Class.find().lean();
  const classByName = new Map();
  const classById = new Map();
  (allClasses || []).forEach(c => {
    if (c.name) classByName.set(c.name.trim().toLowerCase(), c);
    classById.set(String(c._id), c);
  });

  const sourceCls = classById.get(String(sourceClassId)) || { name: sourceClassName, _id: sourceClassId };
  const sourceName = sourceCls.name || sourceClassName;
  const sourceBlocks = TTBlocks.blocksOf(normalizedSlots || []);

  const targetIds = new Set();
  TTBlocks.combinedPartners(sourceBlocks, sourceName, sourceClassId).forEach(n => {
    const c = classByName.get(String(n).trim().toLowerCase());
    if (c && String(c._id) !== String(sourceClassId)) targetIds.add(String(c._id));
  });

  const holderQuery = {
    classId: { $ne: sourceClassId },
    $or: [{ 'grid.primaryClassId': sourceClassId }, { 'grid.primaryClassName': sourceName }]
  };
  const pubTmpls = await M.SemesterTemplate.find({ ...holderQuery, status: 'published' }).select('classId').lean();
  (pubTmpls || []).forEach(t => targetIds.add(String(t.classId)));

  const secDocs = await M.SectionTimetable.find({ classId: { $ne: sourceClassId } }).select('classId slots').lean();
  (secDocs || []).forEach(st => {
    const holds = Object.values(st.slots || {}).some(x => x && (
      (x.primaryClassId && String(x.primaryClassId) === String(sourceClassId)) ||
      (x.primaryClassName && x.primaryClassName === sourceName)
    ));
    if (holds) targetIds.add(String(st.classId));
  });

  const blocked = [];
  for (const targetClassId of targetIds) {
    const targetCls = classById.get(targetClassId);
    if (!targetCls || !targetCls.deptId) {
      blocked.push(targetCls?.name || targetClassId);
      continue;
    }
    const targetDeptId = String(targetCls.deptId);
    let ok = false;
    if (isHod) {
      ok = hodDeptIds.has(targetDeptId);
    } else {
      ok = await ttAccess.isCoordinatorForDept(targetCls.deptId, user, caller);
    }
    if (!ok) {
      blocked.push(targetCls.name || targetClassId);
    }
  }
  return blocked;
}

/**
 * Enforces Rule ROLE-2 (Admins and Principal read-only) and department scoping on
 * pre-11.5 direct Production write endpoints (PUT /section/:classId*, POST /save-production).
 */
async function authorizeDirectProductionWrite(req, classId) {
  if (isTimetableWriteForbidden(req)) {
    const perm = {
      code: 'ROLE-2',
      status: 403,
      reason: 'Admins and Principal are read-only on timetable writes (Rule ROLE-2)'
    };
    await ttAccess.logPermissionRefusal(req, 'direct-production-write', perm, { classId });
    return { allowed: false, status: 403, error: perm.reason, cls: null };
  }

  const caller = await ttAccess.resolveCallerContext(req);
  const isHod = ttAccess.isHodUserRole(req.user, caller);
  if (!isHod) {
    const modelsSetting = await M.Settings.findOne({ key: 'models' }).lean();
    const requireApproval = modelsSetting?.value?.requireHodApproval !== false;
    if (requireApproval) {
      return {
        allowed: false,
        status: 403,
        error: 'Direct live publishing is disabled. Timetable changes must be submitted for HOD approval.',
        cls: null
      };
    }
  }

  const cls = await M.Class.findById(classId).lean();
  if (!cls) {
    return { allowed: false, status: 404, error: 'Class not found', cls: null };
  }
  const targetDeptId = cls.deptId ? String(cls.deptId) : '';
  if (!targetDeptId) {
    return { allowed: false, status: 403, error: 'Class department is missing; direct write denied', cls: null };
  }

  let deptAllowed = false;
  let hodDeptIds = new Set();
  if (isHod) {
    hodDeptIds = await commitApproval.resolveCallerHodDeptIds(req.user, caller);
    deptAllowed = hodDeptIds.has(targetDeptId);
  } else {
    deptAllowed = await ttAccess.isCoordinatorForDept(cls.deptId, req.user, caller);
  }

  if (!deptAllowed) {
    const perm = {
      code: 'SCOPE-DEPT',
      status: 403,
      reason: 'You may only modify or publish timetables for your own department'
    };
    await ttAccess.logPermissionRefusal(req, 'direct-production-write', perm, { classId: cls._id });
    return { allowed: false, status: 403, error: perm.reason, cls: null };
  }

  return { allowed: true, cls, caller, isHod, hodDeptIds };
}

function requireManager(req, res, next) {
  if (!canManage(req)) {
    return res.status(403).json({ error: 'Timetable Coordinator access required' });
  }
  next();
}

function requireDevAccess(req, res, next) {
  const env = sanitizeToString(req.query.env || req.body?.env || 'production').toLowerCase();
  if (env !== 'development') return next();

  if (!canAccessDev(req)) {
    return res.status(403).json({
      error: 'Development environment access is restricted to HODs and Timetable Coordinators. Sudo Admins have Production access only.'
    });
  }

  // Server-side department scoping: Non-admin HODs, TT coordinators, and teachers are scoped to their own department
  if (req.user && !isSudoAdmin(req.user)) {
    const userDeptId = req.user.deptId || req.user.departmentId || req.user.department;
    if (userDeptId && !req.query.deptId) {
      req.query.deptId = String(userDeptId);
    }
  }

  next();
}

// ── Environment, SemesterTemplate & Slot Resolution Helpers ──

async function getActiveAcademicYears() {
  const activeYear = await M.Year.findOne({ isCurrent: true }).lean();
  if (!activeYear || !activeYear.academicYear) {
    console.warn('[Timetable:Dev] No current academic year found (Year.isCurrent: true is unset). Stale-term drafts may appear.');
    return [];
  }
  const yr = normalizeYearRange(String(activeYear.academicYear).trim());
  const altYr = yr.includes('-') && yr.length === 9
    ? yr.replace(/-(\d{4})$/, (_, y) => '-' + y.slice(-2))
    : yr;
  return [yr, altYr].filter(Boolean);
}

function gridToSlotsObj(grid = [], className = '') {
  // Collapse, then expand once: safe whether the grid holds blocks, cells, or a legacy mix.
  return TTBlocks.toSlotsObj(grid);
}

function isLabText(text) {
  if (!text) return false;
  const s = String(text).trim();
  if (/\b(?:lab|laboratory|practicals?)\b/i.test(s)) return true;
  if (/(?:[-_]|\s|\/|\()l(?:ab)?(?:\)|\b|$)/i.test(s)) return true;
  return false;
}

function normalizeGridSlots(rawSlots = []) {
  if (!Array.isArray(rawSlots)) return [];

  // Lab detection keeps the old subject-name check, then the block engine collapses any mix of
  // roots and continuation cells and expands it exactly once (root + flagged continuations).
  const prepared = rawSlots.filter(Boolean).map(slot => {
    const plain = typeof slot.toObject === 'function' ? slot.toObject() : slot;
    const span = Math.max(1, Number(plain.span ?? plain.duration ?? 1) || 1);
    const explicitLab = plain.isLab === true || plain.type === 'Lab' || isLabText(plain.subject);
    return {
      ...plain,
      period: TTBlocks.toPeriod(plain.period) || 1,
      span,
      isLab: explicitLab || (plain.isLab !== false && span >= 3),
      state: plain.state || plain.comment || ''
    };
  });

  return TTBlocks.toCells(prepared);
}

function buildOverrideSlot(data = {}) {
  const teacher = data.teacher || data.teacherName || '';
  const teacherName = teacher;
  const teacherId = data.teacherId || null;
  const teacherTrackId = data.teacherTrackId || data.trackId || '';
  const subject = data.subject || data.subjectName || '';
  const subjectName = subject;
  const room = data.room || data.hallNo || '';
  const hallNo = room;
  return {
    teacher,
    teacherName,
    teacherId,
    teacherTrackId,
    subject,
    subjectName,
    room,
    hallNo
  };
}

function readOverrideSlot(slot = {}) {
  if (!slot) return {};
  const teacher = slot.teacher || slot.teacherName || '';
  const teacherName = teacher;
  const teacherId = slot.teacherId || null;
  const teacherTrackId = slot.teacherTrackId || slot.trackId || '';
  const subject = slot.subject || slot.subjectName || '';
  const subjectName = subject;
  const room = slot.room || slot.hallNo || '';
  const hallNo = room;
  return {
    teacher,
    teacherName,
    teacherId,
    teacherTrackId,
    subject,
    subjectName,
    room,
    hallNo
  };
}

async function attachClassTimingSets(rows = []) {
  if (!Array.isArray(rows) || !rows.length) return rows;
  const isStubbed = M.Class && typeof M.Class.find === 'function' && M.Class.find !== mongoose.Model.find;
  if (mongoose.connection?.readyState !== 1 && !isStubbed) return rows;
  try {
    const classQuery = M.Class.find({});
    const classDocs = typeof classQuery.select === 'function'
      ? await classQuery.select('_id timingSetCode year name').lean()
      : (typeof classQuery.lean === 'function' ? await classQuery.lean() : await classQuery);

    const byId = new Map();
    for (const c of (classDocs || [])) {
      if (c && c._id) byId.set(String(c._id), c);
    }

    const shouldQuerySubjects = mongoose.connection?.readyState === 1 || (M.Subject && M.Subject.find !== mongoose.Model.find);
    let subDocs = [];
    if (shouldQuerySubjects && M.Subject && typeof M.Subject.find === 'function') {
      const subQuery = M.Subject.find({});
      subDocs = typeof subQuery.select === 'function'
        ? await subQuery.select('_id name code shortForm courseCode').lean()
        : (typeof subQuery.lean === 'function' ? await subQuery.lean() : await subQuery);
    }
    const subById = new Map();
    for (const s of (subDocs || [])) {
      if (s && s._id) {
        const label = [s.courseCode || s.code, s.shortForm || s.name].filter(Boolean).join(' ') || s.name || s.code || 'Subject';
        subById.set(String(s._id), label);
      }
    }
    return rows.map(r => {
      let rCopy = r;
      if (!r || !r.timingSetCode) {
        const cls = byId.get(String(r.classId || ''));
        rCopy = {
          ...r,
          timingSetCode: cls ? TTViews.resolveClassTimingSet(cls, classDocs) : 'SET_1'
        };
      }
      if (rCopy && rCopy.slots && typeof rCopy.slots === 'object' && subById.size) {
        const cleanedSlots = Array.isArray(rCopy.slots) ? [...rCopy.slots] : { ...rCopy.slots };
        const keys = Object.keys(cleanedSlots);
        for (const k of keys) {
          const sl = cleanedSlots[k];
          if (!sl) continue;
          const subVal = String(sl.subject || sl.subjectName || '');
          if (/^[0-9a-fA-F]{24}$/.test(subVal)) {
            const resolvedName = subById.get(subVal);
            if (resolvedName) {
              cleanedSlots[k] = { ...sl, subject: resolvedName, subjectName: resolvedName };
            }
          }
        }
        rCopy = { ...rCopy, slots: cleanedSlots };
      }
      return rCopy;
    });
  } catch (_) {
    return rows;
  }
}

async function getSlotSource(env = 'production', classIdFilter = null, deptIdFilter = null, req = null, date = null) {
  // Development: the caller's workspace draft where a class has one, Production for the rest
  // (plan task 1.2, ENV-1, ENV-8). The SemesterTemplate store is never read. With no request, or no
  // workspace in the caller's department, Development sees a copy of Production.
  const isSecStubbed = M.SectionTimetable && typeof M.SectionTimetable.find === 'function' && M.SectionTimetable.find !== mongoose.Model.find;
  if (mongoose.connection?.readyState !== 1 && !isSecStubbed) {
    const err = new Error('Database connection unavailable while loading timetable source');
    err.statusCode = 503;
    throw err;
  }

  if (env === 'development' && req) {
    const wsId = await workspaceRoutes.resolveDefaultDevWorkspaceId(req);
    if (wsId) {
      const effective = await getEffective({
        env: 'development',
        workspaceId: wsId,
        deptId: deptIdFilter || null,
        classIds: classIdFilter ? [classIdFilter] : undefined
      });
      const mapped = (effective || []).map(e => ({
        classId: e.classId,
        className: e.className,
        deptId: e.deptId,
        deptName: e.deptName,
        timingSetCode: e.timingSetCode || null,
        slots: e.slots,
        headTrackId: e.headTrackId,
        headSeq: e.headSeq,
        _source: e._source === 'workspace' ? 'development' : 'production'
      }));
      // ENV-8: when reading campus-wide in Development, include other departments' Production classes too.
      if (!classIdFilter && !deptIdFilter) {
        const coveredIds = new Set(mapped.map(x => String(x.classId || '')).filter(Boolean));
        const allProd = await M.SectionTimetable.find({}).lean();
        for (const d of (allProd || [])) {
          if (!d || coveredIds.has(String(d.classId))) continue;
          const resolved = (date && d.classId) ? await getTimetable(d.classId, date) : null;
          mapped.push({
            ...d,
            slots: resolved?.slots || d.slots,
            _source: resolved?.source || 'production'
          });
        }
      }
      return attachClassTimingSets(mapped);
    }
  }
  const q = {};
  if (classIdFilter) q.classId = classIdFilter;
  if (deptIdFilter) q.deptId = deptIdFilter;
  const docs = await M.SectionTimetable.find(q).lean();
  if (date) {
    const classIds = (docs || []).map(d => d.classId).filter(Boolean);
    const resolvedMap = await getBatchTimetables(classIds, date);
    const resolvedList = (docs || []).map(d => {
      const resolved = resolvedMap instanceof Map
        ? resolvedMap.get(String(d.classId))
        : (resolvedMap ? resolvedMap[String(d.classId)] : null);
      return {
        ...d,
        slots: resolved?.slots || d.slots,
        commitTrackId: resolved?.commitTrackId || null,
        _source: resolved?.source || 'production'
      };
    });
    return attachClassTimingSets(resolvedList);
  }
  return attachClassTimingSets(docs.map(d => ({ ...d, _source: 'production' })));
}

// Legacy greedyGenerate removed in AutoGen v2 redesign.

// ── Transactional publish helper (Retired in Phase 11 Task 11.5 per ENV-2, ENV-5) ──
// Direct writes to SectionTimetable and TimetableVersion are retired; all changes must go through the deploy pipeline or force-edit.


// ── Server-side conflict detection ──

async function detectConflicts(slots, classId, ignoreId, env = 'development') {
  const conflicts = [];
  if (!Array.isArray(slots) || slots.length === 0) return conflicts;

  // Resolve current class document for name comparison (Checklist B20)
  let currentClassDoc = null;
  if (classId) {
    try { currentClassDoc = await M.Class.findById(classId).lean(); } catch (_) {}
  }
  const currentClassName = currentClassDoc?.name || '';

  // Cross-check within the submitted batch
  for (let i = 0; i < slots.length; i++) {
    const a = slots[i];
    if (a.isSpanContinuation) continue;
    for (let j = i + 1; j < slots.length; j++) {
      const b = slots[j];
      if (b.isSpanContinuation) continue;
      if (a.day !== b.day) continue;
      if (a.spanRootPeriod && b.spanRootPeriod && a.spanRootPeriod === b.spanRootPeriod) continue;
      const aEnd = a.period + (a.span || 1) - 1;
      const bEnd = b.period + (b.span || 1) - 1;
      if (a.period <= bEnd && b.period <= aEnd) {
        // Exclude if part of the same combined class session
        const isCombinedPair = (
          (a.type === 'Combined' || (Array.isArray(a.combinedWith) && a.combinedWith.length > 0)) &&
          (b.type === 'Combined' || (Array.isArray(b.combinedWith) && b.combinedWith.length > 0)) &&
          a.subject === b.subject && a.teacher === b.teacher && a.room === b.room
        );
        if (!isCombinedPair) {
          if (a.teacher && a.teacher === b.teacher) {
            const otherClass = b.section || b.className || currentClassName || 'another class';
            const otherSubj = b.subject ? ` (${b.subject})` : '';
            conflicts.push({
              kind: 'faculty',
              message: `✕ Faculty double-booked: ${a.teacher} on ${a.day} period ${a.period} in ${otherClass}${otherSubj}`,
              teacher: a.teacher,
              day: a.day,
              period: a.period,
              conflictingClass: otherClass,
              conflictingSubject: b.subject || '',
              conflictingRoom: b.room || ''
            });
          }
          if (a.room && a.room === b.room) {
            const otherClass = b.section || b.className || currentClassName || 'another class';
            conflicts.push({
              kind: 'room',
              message: `Room conflict: ${a.room} is double-booked on ${a.day} period ${a.period} in ${otherClass}`,
              room: a.room,
              day: a.day,
              period: a.period,
              conflictingClass: otherClass
            });
          }
        }
      }
    }
  }

  const targetStatuses = env === 'production'
    ? ['published']
    : ['draft', 'pending_approval', 'published'];

  // Cross-check against existing DB records (all classes — institution-wide)
  for (const slot of slots) {
    if (!slot.day || !slot.period) continue;
    if (slot.isSpanContinuation) continue;
    const periodEnd = slot.period + (slot.span || 1) - 1;

    // Teacher conflict check across all classes
    if (slot.teacher) {
      const query = {
        _id: { $ne: ignoreId || null },
        status: { $in: targetStatuses },
        'grid.day': slot.day,
        'grid.teacher': slot.teacher,
        'grid.period': { $gte: slot.period, $lte: periodEnd }
      };
      if (classId) query.classId = { $ne: classId };

      const teacherConflict = await M.SemesterTemplate.findOne(query).lean();
      if (teacherConflict) {
        const matchingSlot = (teacherConflict.grid || []).find(g =>
          g.day === slot.day && g.period >= slot.period && g.period <= periodEnd &&
          g.teacher === slot.teacher
        );
        const isCombValid = matchingSlot && (
          (Array.isArray(slot.combinedWith) && slot.combinedWith.includes(teacherConflict.className)) ||
          (Array.isArray(matchingSlot.combinedWith) && matchingSlot.combinedWith.includes(currentClassName)) ||
          (slot.type === 'Combined' && matchingSlot.type === 'Combined' && slot.subject === matchingSlot.subject && slot.room === matchingSlot.room)
        );
        if (!isCombValid) {
          const conflictingClassName = teacherConflict.className || 'another class';
          const conflictingSubject = matchingSlot?.subject ? ` (${matchingSlot.subject})` : '';
          conflicts.push({
            kind: 'faculty',
            message: `✕ Faculty double-booked: ${slot.teacher} is already assigned on ${slot.day} period ${slot.period} in ${conflictingClassName}${conflictingSubject}`,
            teacher: slot.teacher,
            day: slot.day,
            period: slot.period,
            periodCode: `P${slot.period}`,
            conflictingClass: conflictingClassName,
            conflictingSubject: matchingSlot?.subject || '',
            conflictingRoom: matchingSlot?.room || '',
            conflictingPeriod: matchingSlot?.period || slot.period,
            conflictingDuration: matchingSlot?.span || 1,
            candidateSubject: slot.subject || '',
            candidateRoom: slot.room || '',
            candidateClass: currentClassName
          });
        }
      }
    }

    // Room conflict check across all classes
    if (slot.room || slot.roomId) {
      const roomMatchConditions = [];
      if (slot.roomId) roomMatchConditions.push({ 'grid.roomId': slot.roomId });
      if (slot.room) roomMatchConditions.push({ 'grid.room': slot.room });

      const query = {
        _id: { $ne: ignoreId || null },
        status: { $in: targetStatuses },
        'grid.day': slot.day,
        $or: roomMatchConditions,
        'grid.period': { $gte: slot.period, $lte: periodEnd }
      };
      if (classId) query.classId = { $ne: classId };

      const roomConflict = await M.SemesterTemplate.findOne(query).lean();
      if (roomConflict) {
        const matchingSlot = (roomConflict.grid || []).find(g =>
          g.day === slot.day && g.period >= slot.period && g.period <= periodEnd &&
          ((slot.roomId && String(g.roomId) === String(slot.roomId)) || g.room === slot.room)
        );
        const isCombValid = matchingSlot && (
          (Array.isArray(slot.combinedWith) && slot.combinedWith.includes(roomConflict.className)) ||
          (Array.isArray(matchingSlot.combinedWith) && matchingSlot.combinedWith.includes(currentClassName)) ||
          (slot.type === 'Combined' && matchingSlot.type === 'Combined' && slot.subject === matchingSlot.subject && slot.teacher === matchingSlot.teacher)
        );
        if (!isCombValid) {
          const conflictingClassName = roomConflict.className || 'another class';
          const conflictingSubject = matchingSlot?.subject ? ` (${matchingSlot.subject})` : '';
          conflicts.push({
            kind: 'room',
            message: `Room conflict: ${slot.room || 'Room'} is already occupied on ${slot.day} period ${slot.period} in ${conflictingClassName}${conflictingSubject}`,
            room: slot.room,
            day: slot.day,
            period: slot.period,
            conflictingClass: conflictingClassName,
            conflictingSubject: matchingSlot?.subject || '',
            conflictingTeacher: matchingSlot?.teacher || ''
          });
        }
      }

      // Room capacity vs. class enrollment check & room status check
      const roomDoc = await M.Room.findOne({
        $or: [
          ...(slot.roomId ? [{ _id: slot.roomId }] : []),
          ...(slot.room ? [{ hallNo: slot.room }, { name: slot.room }] : [])
        ]
      }).lean();

      if (roomDoc) {
        if (!slot.roomId) slot.roomId = roomDoc._id;

        if (['Maintenance', 'Inactive', 'Temporarily Unavailable'].includes(roomDoc.status)) {
          conflicts.push({
            kind: 'room_unavailable',
            message: `Room "${roomDoc.hallNo || slot.room}" is currently unavailable (${roomDoc.status})`
          });
        }
      }
    }
  }

  return conflicts;
}


// ══════════════════════════════════════════════════════
//  PUBLIC SMART BOARD HARDWARE & KIOSK ENDPOINTS
// ══════════════════════════════════════════════════════

// POST /boards/monitor-ticket — Get a short-lived ticket for /ws/monitor (Admin only; M2)
router.post('/boards/monitor-ticket', authMiddleware, validate(S['POST /boards/monitor-ticket']), requireManager, async (req, res) => {
  try {
    const ticket = issueMonitorTicket(req.user);
    res.json({ ok: true, ticket });
  } catch (err) {
    res.status(500).json({ error: 'Failed to generate monitor ticket' });
  }
});

// POST /boards/ws-ticket — Generate single-use ticket for WebSocket authentication (valid for 30s)
router.post('/boards/ws-ticket', validate(S['POST /boards/ws-ticket']), boardHandshakeLimiter, async (req, res) => {
  try {
    const settingsMap = await getSettings(['models']);
    if (settingsMap?.models?.modelSmartBoards === false) {
      return res.status(403).json({ error: 'Smart Board feature is currently disabled by administrator.' });
    }

    const { deviceId, loginCode, boardApiKey, key } = req.body || {};
    const rawKey = String(loginCode || boardApiKey || key || '').trim();
    const selfCookie = verifyBoardSelfCookie(req);

    let board = null;
    let cleanDeviceId = String(deviceId || '').trim().toUpperCase();

    if (cleanDeviceId && rawKey) {
      const bQuery = M.SmartBoard.findOne({ deviceId: cleanDeviceId });
      if (bQuery && typeof bQuery.select === 'function') bQuery.select('+boardApiKey +boardApiKeyHash');
      board = await bQuery;
      if (!board || (!verifyBoardApiKey(board, rawKey) && !verifyTempBoardCode(board._id, rawKey))) {
        const ip = getClientIp(req);
        try {
          await logAction(
            'SYSTEM', 'Smart Board Gateway', 'system',
            'Unauthorized Board Ticket Request',
            `Rejected ticket request for device "${cleanDeviceId}" from IP ${ip}`,
            'security', 'warn', ip, 'TICKET',
            { deviceId: cleanDeviceId, ip }
          );
        } catch (e) { /* ignore */ }
        return res.status(401).json({ error: 'Invalid device credentials. Unauthorized board.' });
      }
    } else if (selfCookie) {
      const cookieDeviceId = String(selfCookie.deviceId || '').trim().toUpperCase();
      if (cleanDeviceId && cleanDeviceId !== cookieDeviceId) {
        return res.status(401).json({ error: 'Board cookie does not match requested device ID.' });
      }
      cleanDeviceId = cookieDeviceId;
      board = selfCookie.boardId
        ? await M.SmartBoard.findById(selfCookie.boardId)
        : await M.SmartBoard.findOne({ deviceId: cleanDeviceId });
      if (!board) {
        return res.status(401).json({ error: 'Board registration not found for cookie.' });
      }
    } else {
      return res.status(400).json({ error: 'Device ID and 6-digit login code (or board cookie) are required.' });
    }

    if (board.status === 'Awaiting') {
      return res.status(403).json({
        error: 'Board is awaiting administrator approval in Rooms > Smart Board Center.',
        code: 'BOARD_AWAITING',
        status: board.status,
        deviceId: board.deviceId
      });
    }
    if (board.status !== 'Active') {
      return res.status(403).json({
        error: `Board is currently ${board.status}. Contact administrator.`,
        code: 'BOARD_INACTIVE',
        status: board.status,
        deviceId: board.deviceId
      });
    }

    const ticketData = issueWsTicket(board.deviceId, board._id);
    const sessionToken = jwt.sign(
      {
        role: 'board',
        boardId: board._id,
        deviceId: board.deviceId,
        roomId: board.roomId || null,
        aud: 'board'
      },
      cfg.BOARD_JWT_SECRET,
      { expiresIn: '24h' }
    );
    return res.json({
      ok: true,
      ticket: ticketData.ticket,
      expiresIn: ticketData.expiresIn,
      token: sessionToken,
      deviceId: board.deviceId
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to generate board ticket' });
  }
});

// POST /boards/auth/handshake — Public authentication handshake for Smart Board devices/kiosks
router.post('/boards/auth/handshake', validate(S['POST /boards/auth/handshake']), boardHandshakeLimiter, async (req, res) => {
  try {
    const { deviceId, loginCode, boardApiKey, clientInfo, telemetry } = req.body;
    const rawCode = String(loginCode || boardApiKey || '').trim();
    if (!deviceId || !rawCode) {
      return res.status(400).json({ error: 'Device ID and 6-digit login code are required.' });
    }
    const cleanDeviceId = deviceId.trim().toUpperCase();
    let hQuery = M.SmartBoard.findOne({ deviceId: cleanDeviceId });
    if (hQuery && typeof hQuery.select === 'function') hQuery = hQuery.select('+boardApiKey +boardApiKeyHash');
    if (hQuery && typeof hQuery.populate === 'function') {
      hQuery = hQuery.populate('buildingId').populate('roomId');
    }
    let board = await hQuery;
    if (board && !verifyBoardApiKey(board, rawCode) && !verifyTempBoardCode(board._id, rawCode)) {
      board = null;
    }

    const ip = getClientIp(req);
    const ipType = ip.includes(':') ? 'IPv6' : 'IPv4';

    if (!board) {
      try {
        await logAction(
          'SYSTEM', 'Smart Board Gateway', 'system',
          'Unauthorized Board Handshake',
          `Rejected handshake for device "${cleanDeviceId}" from IP ${ip}`,
          'security', 'warn', ip, 'HANDSHAKE',
          { deviceId: cleanDeviceId, ip }
        );
      } catch (e) { /* ignore */ }
      return res.status(401).json({ error: 'Invalid Device ID or 6-digit login code.' });
    }

    const settingsMap = await getSettings(['models']);
    if (settingsMap?.models?.modelSmartBoards === false) {
      return res.status(403).json({ error: 'Smart Board feature is currently disabled by administrator.' });
    }

    if (board.status !== 'Active') {
      return res.status(403).json({ error: `Smart Board is currently ${board.status}. Contact administrator.` });
    }

    const now = new Date();
    const previousIp = board.currentIp;
    const ipChanged = previousIp && previousIp !== ip;

    board.connectionStatus = 'Connected';
    board.networkStatus = 'online';
    board.currentIp = ip;
    board.ipType = ipType;
    board.lastConnectedAt = now;
    board.lastSeenAt = now;
    board.lastHeartbeatAt = now;
    if (telemetry) board.telemetry = { ...board.telemetry, ...telemetry };

    if (ipChanged || !board.ipHistory.length) {
      board.ipHistory.unshift({
        ip,
        ipType,
        detectedAt: now,
        userAgent: req.headers['user-agent'] || 'Muster-Board-Handshake'
      });
      if (board.ipHistory.length > 20) board.ipHistory = board.ipHistory.slice(0, 20);
    }

    await board.save();

    // Sign temporary Board Session Token
    const sessionToken = jwt.sign(
      {
        role: 'board',
        boardId: board._id,
        deviceId: board.deviceId,
        roomId: board.roomId?._id,
        aud: 'board'
      },
      cfg.BOARD_JWT_SECRET,
      { expiresIn: '24h' }
    );

    // Resolve timetable context
    const context = await resolveRoomTimetableContext(board.roomId?._id);

    broadcastToMonitors('board:connected', {
      deviceId: board.deviceId,
      boardId: board._id,
      boardName: board.boardName,
      roomId: board.roomId?._id,
      ip,
      ipType,
      connectedAt: now.toISOString()
    });

    res.json({
      ok: true,
      token: sessionToken,
      board: {
        id: board._id,
        deviceId: board.deviceId,
        boardName: board.boardName,
        currentIp: ip,
        ipType,
        roomId: board.roomId?._id,
        roomHallNo: board.roomId?.hallNo,
        buildingName: board.buildingId?.name
      },
      context
    });
  } catch (err) {
    res.status(500).json({ error: 'Handshake failed' });
  }
});

// POST /boards/self-register — Public kiosk self-registration with TR-BOD-XXX ID, Awaiting status, and httpOnly cookie
router.post('/boards/self-register', validate(S['POST /boards/self-register']), boardSelfRegisterLimiter, asyncHandler(async (req, res) => {
  const settingsMap = await getSettings(['models']);
  if (settingsMap?.models?.modelSmartBoards === false) {
    return res.status(403).json({ error: 'Smart Board feature is currently disabled by administrator.' });
  }

  const ip = getClientIp(req);
  const ipType = ip.includes(':') ? 'IPv6' : 'IPv4';
  const now = new Date();
  const { boardName, telemetry } = req.body || {};
  const selfCookie = verifyBoardSelfCookie(req);

  let board = null;
  if (selfCookie) {
    board = selfCookie.boardId
      ? await M.SmartBoard.findById(selfCookie.boardId).populate('buildingId').populate('roomId')
      : await M.SmartBoard.findOne({ deviceId: String(selfCookie.deviceId || '').toUpperCase() }).populate('buildingId').populate('roomId');
  }

  if (board) {
    const previousIp = board.currentIp;
    const ipChanged = previousIp && previousIp !== ip;
    board.currentIp = ip;
    board.ipType = ipType;
    board.lastSeenAt = now;
    if (telemetry && typeof telemetry === 'object') {
      board.telemetry = { ...(board.telemetry || {}), ...telemetry };
    }
    if (ipChanged || !Array.isArray(board.ipHistory) || !board.ipHistory.length) {
      board.ipHistory = Array.isArray(board.ipHistory) ? board.ipHistory : [];
      board.ipHistory.unshift({
        ip,
        ipType,
        detectedAt: now,
        userAgent: req.headers['user-agent'] || 'Muster-Board-Kiosk'
      });
      if (board.ipHistory.length > 20) board.ipHistory = board.ipHistory.slice(0, 20);
    }
    await board.save();
  } else {
    let deviceId = '';
    for (let attempt = 0; attempt < 25; attempt++) {
      const counter = await M.Counter.findByIdAndUpdate(
        'smartBoardSeq',
        { $inc: { seq: 1 } },
        { returnDocument: 'after', upsert: true }
      );
      const candidate = `TR-BOD-${String(counter.seq).padStart(3, '0')}`;
      const exists = await M.SmartBoard.findOne({ deviceId: candidate }).select('_id').lean();
      if (!exists) {
        deviceId = candidate;
        break;
      }
    }
    if (!deviceId) {
      return res.status(500).json({ error: 'Unable to allocate unique board identifier.' });
    }

    const generatedApiKey = generateBoardApiKey();
    const resolvedName = (boardName && boardName.trim()) || `Smart Board (${deviceId})`;
    board = await M.SmartBoard.create({
      boardName: resolvedName,
      deviceId,
      status: 'Awaiting',
      boardApiKey: '',
      boardApiKeyHash: hashBoardApiKey(generatedApiKey),
      connectionStatus: 'Disconnected',
      networkStatus: 'offline',
      currentIp: ip,
      ipType,
      lastSeenAt: now,
      registeredAt: now,
      registeredBy: 'Self-Registered',
      telemetry: (telemetry && typeof telemetry === 'object') ? telemetry : {},
      ipHistory: [{
        ip,
        ipType,
        detectedAt: now,
        userAgent: req.headers['user-agent'] || 'Muster-Board-Kiosk'
      }]
    });

    try {
      await logAction(
        'SYSTEM', 'Smart Board Kiosk', 'system',
        'Board Self-Registered', `${board.boardName} (${board.deviceId}) registered as Awaiting`,
        'data', 'info', ip, 'SELF_REGISTER',
        { deviceId: board.deviceId, status: 'Awaiting', ip }
      );
    } catch (e) { /* ignore */ }

    broadcastToMonitors('board:self_registered', {
      deviceId: board.deviceId,
      boardId: board._id,
      boardName: board.boardName,
      status: board.status,
      ip,
      ipType,
      registeredAt: now.toISOString()
    });
  }

  const cookieToken = signBoardSelfCookie(board);
  setBoardSelfCookie(res, req, cookieToken);

  return res.status(board.status === 'Awaiting' ? 201 : 200).json({
    ok: true,
    isAwaiting: board.status === 'Awaiting',
    board: {
      id: board._id,
      deviceId: board.deviceId,
      boardName: board.boardName,
      status: board.status,
      currentIp: ip,
      ipType,
      roomId: board.roomId?._id || board.roomId || null,
      roomHallNo: board.roomId?.hallNo || '',
      buildingName: board.buildingId?.name || ''
    }
  });
}));

// GET /boards/self-status — Check approval & room assignment status using board httpOnly cookie or bearer token
router.get('/boards/self-status', validate(S['GET /boards/self-status']), boardStatusPollLimiter, asyncHandler(async (req, res) => {
  const settingsMap = await getSettings(['models']);
  if (settingsMap?.models?.modelSmartBoards === false) {
    return res.status(403).json({ error: 'Smart Board feature is currently disabled by administrator.' });
  }

  const selfCookie = verifyBoardSelfCookie(req);
  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  let board = null;
  if (selfCookie) {
    board = selfCookie.boardId
      ? await M.SmartBoard.findById(selfCookie.boardId).populate('roomId').populate('buildingId').lean()
      : await M.SmartBoard.findOne({ deviceId: String(selfCookie.deviceId || '').toUpperCase() }).populate('roomId').populate('buildingId').lean();
  } else if (bearerToken) {
    try {
      const dec = jwt.verify(bearerToken, cfg.BOARD_JWT_SECRET, { algorithms: ['HS256'] });
      if (dec && dec.aud === 'board') {
        board = dec.boardId
          ? await M.SmartBoard.findById(dec.boardId).populate('roomId').populate('buildingId').lean()
          : await M.SmartBoard.findOne({ deviceId: String(dec.deviceId || '').toUpperCase() }).populate('roomId').populate('buildingId').lean();
      }
    } catch (_) {}
  }

  if (!board) {
    return res.status(401).json({ error: 'Valid board identity cookie or token required.' });
  }

  return res.json({
    ok: true,
    status: board.status,
    deviceId: board.deviceId,
    boardName: board.boardName,
    linked: Boolean(board.roomId),
    roomId: board.roomId?._id || board.roomId || null,
    roomHallNo: board.roomId?.hallNo || '',
    buildingName: board.buildingId?.name || ''
  });
}));

// POST /boards/logout — End active Smart Board kiosk session
router.post('/boards/logout', validate(S['POST /boards/logout']), boardHandshakeLimiter, asyncHandler(async (req, res) => {
  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const headerBoardKey = String(req.headers['x-board-key'] || '').trim();
  const bodyDeviceId = String(req.body?.deviceId || '').trim().toUpperCase();
  const selfCookie = verifyBoardSelfCookie(req);

  let board = null;
  if (bearerToken) {
    try {
      const decoded = jwt.verify(bearerToken, cfg.BOARD_JWT_SECRET, { algorithms: ['HS256'] });
      if (decoded && decoded.aud === 'board') {
        board = decoded.boardId
          ? await M.SmartBoard.findById(decoded.boardId)
          : await M.SmartBoard.findOne({ deviceId: String(decoded.deviceId || '').toUpperCase() });
      }
    } catch (_) {}
  }

  if (!board && selfCookie) {
    board = selfCookie.boardId
      ? await M.SmartBoard.findById(selfCookie.boardId)
      : await M.SmartBoard.findOne({ deviceId: String(selfCookie.deviceId || '').toUpperCase() });
  }

  if (!board && headerBoardKey && bodyDeviceId) {
    const q = M.SmartBoard.findOne({ deviceId: bodyDeviceId });
    if (q && typeof q.select === 'function') q.select('+boardApiKey +boardApiKeyHash');
    const candidate = await q;
    if (candidate && verifyBoardApiKey(candidate, headerBoardKey)) {
      board = candidate;
    }
  }

  if (board) {
    const now = new Date();
    board.connectionStatus = 'Disconnected';
    board.networkStatus = 'offline';
    board.lastSeenAt = now;
    await board.save();

    broadcastToMonitors('board:disconnected', {
      deviceId: board.deviceId,
      boardId: board._id,
      disconnectedAt: now.toISOString()
    });

    try {
      await logAction(
        'SYSTEM', 'Smart Board Kiosk', 'system',
        'Board Logged Out', `${board.boardName} (${board.deviceId})`,
        'auth', 'info', getClientIp(req), 'BOARD_LOGOUT',
        { deviceId: board.deviceId }
      );
    } catch (e) { /* ignore */ }
  }

  return res.json({ ok: true, message: 'Smart board session logged out.' });
}));

// GET /boards/:id/context — Real-time room and timetable slot context (requires board token)
router.get('/boards/:id/context', validate(S['GET /boards/:id/context']), async (req, res) => {
  try {
    // Require Authorization header with board token
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Board token required' });
    }

    const token = authHeader.split(' ')[1];
    let decoded;
    try {
      decoded = jwt.verify(token, cfg.BOARD_JWT_SECRET);
      if (decoded.aud !== 'board') {
        return res.status(403).json({ error: 'Invalid token audience' });
      }
    } catch (err) {
      return res.status(401).json({ error: 'Invalid or expired board token' });
    }

    // Verify token matches requested board
    const boardId = decoded.boardId;
    const deviceId = decoded.deviceId;
    if (req.params.id !== boardId && req.params.id !== deviceId) {
      return res.status(403).json({ error: 'Token not valid for this board' });
    }

    const settingsMap = await getSettings(['models']);
    if (settingsMap?.models?.modelSmartBoards === false) {
      return res.status(403).json({ error: 'Smart Board feature is currently disabled by administrator.' });
    }

    const currentBoard = await M.SmartBoard.findOne({
      $or: [
        { _id: mongoose.isValidObjectId(boardId) ? boardId : null },
        { deviceId: String(deviceId || '').toUpperCase() }
      ]
    }).lean();
    if (!currentBoard || currentBoard.status !== 'Active') {
      return res.status(403).json({ error: `Smart Board is currently ${currentBoard?.status || 'Disabled'}. Contact administrator.` });
    }

    // Only allow time spoofing in development
    const customTime = process.env.NODE_ENV === 'development' ? req.query.time : null;

    if (!currentBoard.roomId) {
      return res.json({
        ok: true,
        unlinked: true,
        context: {
          state: 'unassigned',
          room: null,
          linkedClass: null,
          timingSet: null,
          schedule: [],
          period: null,
          slot: null,
          next: null,
          session: null,
          serverTime: new Date().toISOString()
        }
      });
    }

    // Resolve context using authoritative roomId from database
    const context = await resolveRoomTimetableContext(currentBoard.roomId, customTime);

    // Remove coordinates from board payload (security)
    if (context?.room?.coordinates) {
      delete context.room.coordinates;
    }

    res.json({ ok: true, context });
  } catch (err) {
    res.status(500).json({ error: 'Failed to resolve board context' });
  }
});

// GET /boards/pairing-code — Get 6-digit pairing code for an unlinked board (Checklist S10 & A6)
// GET /boards/pairing-code — Require staff auth, board JWT, or matching x-board-key (L7)
router.get('/boards/pairing-code', validate(S['GET /boards/pairing-code']), boardStatusPollLimiter, asyncHandler(async (req, res, next) => {
  try {
    const deviceId = (req.query.device || req.query.deviceId || '').trim().toUpperCase();
    if (!deviceId) {
      return res.status(400).json({ error: 'Device ID is required.' });
    }

    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const headerBoardKey = String(req.headers['x-board-key'] || '').trim();
    const selfCookie = verifyBoardSelfCookie(req);

    if (!bearerToken && !headerBoardKey && !req.user && !selfCookie) {
      return res.status(401).json({ error: 'Authentication required to fetch board pairing status.' });
    }

    let isAuthorizedCaller = false;
    let isStaffJwtCaller = false;
    let staffUserForScope = null;
    if (req.user && req.user.role !== 'student') {
      isAuthorizedCaller = true;
      isStaffJwtCaller = true;
      staffUserForScope = req.user;
    }
    if (!isAuthorizedCaller && selfCookie && String(selfCookie.deviceId || '').toUpperCase() === deviceId) {
      isAuthorizedCaller = true;
    }

    if (!isAuthorizedCaller && bearerToken) {
      // 1) Try board token
      try {
        const bDec = jwt.verify(bearerToken, cfg.BOARD_JWT_SECRET, { algorithms: ['HS256'] });
        if (bDec && bDec.aud === 'board' && String(bDec.deviceId || '').toUpperCase() === deviceId) {
          isAuthorizedCaller = true;
        }
      } catch (_) {}

      // 2) Try authenticated staff user JWT (verify LoginSession.active === true & not logged out)
      if (!isAuthorizedCaller) {
        try {
          const uDec = jwt.verify(bearerToken, cfg.JWT_SECRET, { algorithms: ['HS256'] });
          if (uDec && uDec.sessionId && uDec.role !== 'student') {
            const sess = M.LoginSession
              ? await M.LoginSession.findOne({ sessionId: uDec.sessionId, active: true, logoutAt: null }).select('_id trackId').lean()
              : null;
            if (sess) {
              isAuthorizedCaller = true;
              isStaffJwtCaller = true;
              staffUserForScope = uDec;
            }
          }
        } catch (_) {}
      }
    }

    const pQuery = M.SmartBoard.findOne({ deviceId });
    if (pQuery && typeof pQuery.select === 'function') pQuery.select('+boardApiKey +boardApiKeyHash');
    let board = await pQuery;

    if (!isAuthorizedCaller && headerBoardKey && board && verifyBoardApiKey(board, headerBoardKey)) {
      isAuthorizedCaller = true;
    }

    if (!isAuthorizedCaller) {
      return res.status(401).json({ error: 'Unauthorized: Valid board key, board token, or staff session required.' });
    }
    // For staff JWT callers (not the board itself), require manager privilege & department scope
    if (isStaffJwtCaller && !headerBoardKey && (!selfCookie || String(selfCookie.deviceId || '').toUpperCase() !== deviceId)) {
      const callerIsPrivileged = Boolean(staffUserForScope && (staffUserForScope.isSudoAdmin || staffUserForScope.role === 'sudo' || staffUserForScope.isPrincipal || staffUserForScope.role === 'principal'));
      if (!callerIsPrivileged && (!req.user || !canManage(req))) {
        return res.status(403).json({ error: 'Forbidden: Only managers or the board itself can retrieve pairing codes.' });
      }
      if (board && req.user && !callerIsPrivileged) {
        if (!(await assertBoardRoomDeptScope(req, res, board, 'smart board'))) return;
      }
    }

    if (!board) {
      return res.status(404).json({ error: 'Smart board not registered. Please register the board from the management portal first.' });
    }
    if (board.status !== 'Active') {
      return res.status(403).json({
        error: board.status === 'Awaiting'
          ? 'Smart board is awaiting administrator approval before pairing.'
          : `Smart board is currently ${board.status}.`,
        code: board.status === 'Awaiting' ? 'BOARD_AWAITING' : 'BOARD_INACTIVE'
      });
    }

    // If board is already linked to a room, do NOT show a pairing code ("only unlinked boards")
    if (board.roomId) {
      const room = await M.Room.findById(board.roomId).populate('buildingId').lean();
      const linkedClass = await M.Class.findOne({
        $or: [
          { roomId: board.roomId },
          ...(room?.hallNo ? [{ hallNo: room.hallNo }] : [])
        ]
      }).lean();
      return res.json({
        ok: true,
        linked: true,
        roomId: board.roomId,
        roomHallNo: room?.hallNo || '',
        roomName: room?.name || '',
        buildingName: room?.buildingName || room?.buildingId?.name || '',
        linkedClass: linkedClass ? { id: linkedClass._id, name: linkedClass.name } : null
      });
    }

    // Unlinked board: Check if current pairing code is still valid (5 mins TTL, static while valid)
    const now = new Date();
    let code = board.pairingCode;
    let expiresAt = board.pairingCodeExpiresAt;

    if (!code || !expiresAt || new Date(expiresAt) <= now) {
      const { generateNumericCode } = require('../utils/codeGenerator');
      code = generateNumericCode(6);
      expiresAt = new Date(Date.now() + 5 * 60 * 1000);
      board.pairingCode = code;
      board.pairingCodeExpiresAt = expiresAt;
      await board.save();
    }

    res.json({
      ok: true,
      linked: false,
      deviceId: board.deviceId,
      pairingCode: code,
      expiresAt
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// ══════════════════════════════════════════════════════
//  ALL ROUTES BELOW REQUIRE USER AUTHENTICATION
// ══════════════════════════════════════════════════════

router.use(authMiddleware);


// ── Master data endpoint (departments, classes, subjects, teachers, rooms) ──

// In-memory cache for static master-data catalog (60s TTL, auto-invalidated on mutations)
let _ttMasterDataCache = null;
let _ttMasterDataCacheTime = 0;
let _ttMasterDataInFlight = null;
const TT_MASTER_DATA_TTL_MS = 60 * 1000;

function invalidateTimetableMasterCache() {
  _ttMasterDataCache = null;
  _ttMasterDataCacheTime = 0;
  _ttMasterDataInFlight = null;
  if (timingSetsService && typeof timingSetsService.invalidateTimingSetsCache === 'function') {
    timingSetsService.invalidateTimingSetsCache();
  }
}

async function loadMasterDataBasePayload() {
  const [departments, classes, subjects, teachers, rooms, currentYear, timingSetsRaw, layoutPresetsRaw] = await Promise.all([
    M.Department.find().sort({ name: 1 }).lean(),
    M.Class.find({ status: { $ne: 'archived' } }).sort({ name: 1 }).lean(),
    M.Subject.find().sort({ name: 1 }).lean(),
    M.Teacher.find()
      .select('_id name fullName displayName username department deptId deptCode designation employeeNo email status trackId workloadOverride')
      .sort({ fullName: 1 })
      .lean(),
    M.Room.find({ status: { $ne: 'Inactive' } })
      .populate('buildingId', 'name code')
      .sort({ hallNo: 1, name: 1 })
      .lean(),
    M.Year.findOne({ isCurrent: true }).lean(),
    timingSetsService.getTimingSets(),
    M.LayoutPreset.find({ active: { $ne: false } }).sort({ isDefault: -1, name: 1 }).lean()
  ]);

  const timingSets = Array.isArray(timingSetsRaw) && timingSetsRaw.length
    ? TTTime.applyTimingSets(timingSetsRaw)
    : TTTime.getConfiguredTimingSets();
  let layoutPresets = layoutPresetsRaw || [];

  if (mongoose.connection?.readyState === 1 && !layoutPresets.length) {
    await seedDefaultPresetsIfNeeded();
    layoutPresets = (await M.LayoutPreset.find({ active: { $ne: false } }).sort({ isDefault: -1, name: 1 }).lean()) || [];
  }

  const classesWithCount = classes.map(c => ({
    ...c,
    studentCount: c.strength || 60
  }));

  const enrichedRooms = rooms.map(r => ({
    ...r,
    name: r.hallNo ? (r.name && r.name !== r.hallNo ? `${r.hallNo} - ${r.name}` : r.hallNo) : r.name
  }));

  let regulations = currentYear?.regulations || [];
  if (!regulations.length) {
    const anyYearWithRegs = await M.Year.findOne({ 'regulations.0': { $exists: true } }).lean();
    regulations = anyYearWithRegs?.regulations || [
      { code: '2021', name: 'Regulation 2021', year: '2021', isDefault: false },
      { code: '2025', name: 'Regulation 2025', year: '2025', isDefault: true }
    ];
  }

  return {
    departments,
    classesWithCount,
    subjects,
    teachers,
    rooms: enrichedRooms,
    regulations,
    timingSets,
    layoutPresets
  };
}

router.get('/master-data', authMiddleware, validate(S['GET /master-data']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required (Rule VIEW-1)' });
    }
    if (req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Students do not have timetable access (Rule VIEW-2)' });
    }

    const nowMs = Date.now();
    let baseData = _ttMasterDataCache;
    const isCacheFresh = baseData && (nowMs - _ttMasterDataCacheTime < TT_MASTER_DATA_TTL_MS);

    if (!isCacheFresh) {
      if (!_ttMasterDataInFlight) {
        _ttMasterDataInFlight = loadMasterDataBasePayload()
          .then(payload => {
            _ttMasterDataCache = payload;
            _ttMasterDataCacheTime = Date.now();
            return payload;
          })
          .finally(() => {
            _ttMasterDataInFlight = null;
          });
      }
      baseData = await _ttMasterDataInFlight;
    }

    // Role-based / department-based class filtering per user request
    const filteredClasses = await ttAccess.filterProductionClassesForUser({
      user: req.user,
      classes: baseData.classesWithCount
    });

    // Include classes from active workspace/class shares so shared Matrix/Editors have class metadata
    let finalClasses = filteredClasses;
    try {
      const shares = await ttAccess.getActiveSharesForUser(req.user, req.callerContext);
      if (Array.isArray(shares) && shares.length) {
        const sharedClassIdSet = new Set();
        const wholeWsIds = [];
        for (const sh of shares) {
          const ids = ttAccess.getAllowedShareClassIds(sh);
          if (ids.length) {
            ids.forEach(id => sharedClassIdSet.add(String(id)));
          } else if (sh.workspaceId && (sh.scope === 'workspace' || sh.scope === 'all')) {
            wholeWsIds.push(sh.workspaceId);
          }
        }
        if (wholeWsIds.length && ttAccess.isModelQueryable(M.TimetableWorkspace, 'find')) {
          const wsDocs = await M.TimetableWorkspace.find({ _id: { $in: wholeWsIds } }).select('classIds').lean().catch(() => []);
          (wsDocs || []).forEach(w => (w.classIds || []).forEach(cid => cid && sharedClassIdSet.add(String(cid))));
          if (ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find')) {
            const drafts = await M.WorkspaceClassDraft.find({ workspaceId: { $in: wholeWsIds } }).select('classId').lean().catch(() => []);
            (drafts || []).forEach(d => d.classId && sharedClassIdSet.add(String(d.classId)));
          }
        }
        if (sharedClassIdSet.size) {
          const existingIds = new Set(filteredClasses.map(c => String(c._id)));
          const extra = (baseData.classesWithCount || []).filter(c => c && !existingIds.has(String(c._id)) && sharedClassIdSet.has(String(c._id)));
          if (extra.length) {
            finalClasses = [...filteredClasses, ...extra];
          }
        }
      }
    } catch (_) {}

    res.json({
      departments: baseData.departments,
      classes: finalClasses,
      subjects: baseData.subjects,
      teachers: baseData.teachers,
      rooms: baseData.rooms,
      regulations: baseData.regulations,
      timingSets: baseData.timingSets,
      layoutPresets: baseData.layoutPresets
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ── Core timetable CRUD ──

router.get('/', validate(S['GET /']), asyncHandler(async (req, res, next) => {
  try {
    const filter = {};
    if (req.user.role === 'student') {
      return res.status(403).json({ error: 'Forbidden: Students cannot query arbitrary teacher timetable slots' });
    }
    if (req.query.teacherId && (canManage(req) || String(req.query.teacherId) === String(req.user._id))) {
      filter.teacherId = sanitizeToString(req.query.teacherId);
    } else if (!canManage(req)) {
      filter.teacherId = req.user._id;
    }
    res.json(await M.Timetable.find(filter).sort({ day: 1, start: 1 }));
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

const ALLOWED_TIMETABLE_FIELDS = [
  'classId', 'className', 'subjectId', 'subjectName', 'activityId', 'activityLabel', 'day', 'start', 'end'
];

router.post('/', validate(S['POST /']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    const safeData = {};
    for (const f of ALLOWED_TIMETABLE_FIELDS) {
      if (req.body && req.body[f] !== undefined) safeData[f] = req.body[f];
    }
    // trackId is required by the schema but the teacher portal never had it
    // client-side (sent undefined → every create failed validation). Stamp it
    // from the authenticated user, like teacherName.
    const slot = await M.Timetable.create({
      ...safeData,
      trackId: req.user.trackId,
      teacherId: req.user._id,
      teacherName: req.user.name
    });
    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Timetable Slot Added',
      `${slot.day} ${slot.start} - ${slot.subjectName || ''}`,
      'data', 'info', req.ip, req.user.sessionId,
      { module: 'timetable', subType: 'entry-create', changes: { before: null, after: slot.toObject() } }
    );
    res.status(201).json(slot);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

async function getCallerDeptClassIds(req) {
  const deptFilterOr = [];
  if (req.user?.deptId) deptFilterOr.push({ deptId: req.user.deptId });
  if (req.user?.deptCode) {
    const uc = String(req.user.deptCode).trim().toUpperCase();
    deptFilterOr.push({ departmentCode: uc }, { deptCode: uc });
  }
  if (!deptFilterOr.length) return [];
  const classes = await M.Class.find({ $or: deptFilterOr }).select('_id').lean();
  return (classes || []).map(c => c._id);
}

function isInstPrivilegedReader(req) {
  return Boolean(
    req.user &&
    (isSudoAdmin(req.user) || isSudo(req) || req.user.isPrincipal === true || req.user.role === 'principal' || hasInstitutionReach(req.user))
  );
}

// ── Saturday Planner Endpoints (placed before /:id wildcard route; F3) ──

function authorizeSaturdayPlannerEdit(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  if (isSudo(req) || isSudoAdmin(req.user) || req.user.isPrincipal === true || req.user.role === 'principal') {
    return next();
  }
  return requirePage('manage', 'edit', { tab: 'calendar' })(req, res, next);
}

router.get('/saturday-planner', authMiddleware, validate(S['GET /saturday-planner']), asyncHandler(async (req, res, next) => {
  try {
    const settings = await getSettings(['academic']);
    const academic = settings?.academic || {};
    const mode = academic.saturdaySubMode || academic.saturdayMode || 'rotation';
    const dates = academic.saturdayPlanner || {};

    let workingSaturdays = [];
    if (M.CalendarDay && typeof M.CalendarDay.find === 'function') {
      try {
        const calDocs = await M.CalendarDay.find({}).sort({ date: 1 }).lean();
        workingSaturdays = (calDocs || []).filter(d => {
          const dObj = new Date(d.date);
          if (dObj.getUTCDay() !== 6) return false;
          const isOff = d.details?.some(det => ['leave', 'holiday', 'vacation'].includes(det.dayType));
          return !isOff;
        }).map(d => new Date(d.date).toISOString().slice(0, 10));
      } catch (_) {}
    }

    const { resolveSaturdayWeekday } = require('../utils/timetableResolver');
    const schedule = [];
    for (const dateStr of workingSaturdays) {
      const followedWeekday = await resolveSaturdayWeekday(dateStr, null, {
        mode,
        dateWeekdayMap: dates,
        workingSaturdays
      });
      schedule.push({
        date: dateStr,
        followedWeekday,
        isOverridden: Boolean(dates[dateStr])
      });
    }

    res.json({
      ok: true,
      data: {
        mode,
        schedule,
        overrides: dates
      }
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(500).json({ error: 'Failed to retrieve Saturday planner' });
  }
}));

router.put('/saturday-planner', authMiddleware, authorizeSaturdayPlannerEdit, validate(S['PUT /saturday-planner']), asyncHandler(async (req, res, next) => {
  try {
    const { invalidateSettingsCache } = require('../utils/settingsCache');
    const settings = await getSettings(['academic']);
    const currentAcademic = settings?.academic || {};

    const updatedPlanner = { ...(currentAcademic.saturdayPlanner || {}), ...(req.body.dates || {}) };
    const updatedSubMode = req.body.mode || currentAcademic.saturdaySubMode || 'rotation';

    if (M.Settings) {
      await M.Settings.findOneAndUpdate(
        { key: 'academic' },
        {
          $set: {
            'value.saturdayPlanner': updatedPlanner,
            'value.saturdaySubMode': updatedSubMode,
            updatedAt: new Date()
          }
        },
        { upsert: true }
      );
      invalidateSettingsCache('academic');
    }

    await logAction({
      user: req.user,
      userId: req.user?._id,
      trackId: req.user?.trackId,
      action: 'saturday_planner_updated',
      req,
      category: 'academic',
      details: `Updated Saturday planner (${Object.keys(req.body.dates || {}).length} date(s), mode: ${updatedSubMode})`,
      metadata: { mode: updatedSubMode, datesUpdated: Object.keys(req.body.dates || {}).length }
    }).catch(() => {});

    res.json({
      ok: true,
      message: 'Saturday planner successfully updated',
      data: {
        mode: updatedSubMode,
        overrides: updatedPlanner
      }
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(500).json({ error: 'Failed to update Saturday planner' });
  }
}));

router.put('/:id', validate(S['PUT /:id']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    const safeData = {};
    for (const f of ALLOWED_TIMETABLE_FIELDS) {
      if (req.body && req.body[f] !== undefined) safeData[f] = req.body[f];
    }
    const before = await M.Timetable.findById(req.params.id).lean();
    if (!before) return res.status(404).json({ error: 'Timetable slot not found' });
    if (!isInstPrivilegedReader(req) && before.classId) {
      const cls = await M.Class.findById(before.classId).select('deptId').lean();
      const userDeptId = req.user?.deptId || req.scope?.deptId;
      if (!cls || !userDeptId || String(cls.deptId) !== String(userDeptId)) {
        return res.status(403).json({ error: 'Forbidden: timetable slot belongs to another department' });
      }
    }
    const slot = await M.Timetable.findByIdAndUpdate(req.params.id, safeData, { returnDocument: 'after' });
    if (!slot) return res.status(404).json({ error: 'Timetable slot not found' });
    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Timetable Slot Updated',
      `${slot.day} ${slot.start}`,
      'data', 'info', req.ip, req.user.sessionId,
      { module: 'timetable', subType: 'field-edit', changes: { before, after: slot.toObject() } }
    );
    res.json(slot);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.delete('/:id', validate(S['DELETE /:id']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    const before = await M.Timetable.findById(req.params.id).lean();
    if (!before) return res.status(404).json({ error: 'Timetable slot not found' });
    if (!isInstPrivilegedReader(req) && before.classId) {
      const cls = await M.Class.findById(before.classId).select('deptId').lean();
      const userDeptId = req.user?.deptId || req.scope?.deptId;
      if (!cls || !userDeptId || String(cls.deptId) !== String(userDeptId)) {
        return res.status(403).json({ error: 'Forbidden: timetable slot belongs to another department' });
      }
    }
    await M.UndoLog.create({
      collectionName: 'timetable',
      label: `Timetable Slot: ${before.day || ''} ${before.start || ''} (${before.subjectName || before.subjectCode || 'Slot'})`,
      snapshot: before,
      deletedBy: req.user.name || req.user.username || 'admin',
      expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
    }).catch(err => console.warn('[UndoLog Error]:', err.message));
    await M.Timetable.findByIdAndDelete(req.params.id);
    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Timetable Slot Deleted',
      `${before.day} ${before.start} - ${before.subjectName || ''}`,
      'data', 'warn', req.ip, req.user.sessionId,
      { module: 'timetable', subType: 'entry-delete', changes: { before, after: null } }
    );
    res.json({ deleted: true });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ── Slot source aggregator (unified multi-class source for env-aware views) ──

router.get('/slot-source', validate(S['GET /slot-source']), requireDevAccess, asyncHandler(async (req, res, next) => {
  try {
    const env = sanitizeToString(req.query.env || 'production').toLowerCase();
    const deptId = req.query.deptId ? sanitizeToObjectId(req.query.deptId) : null;
    const classId = req.query.classId ? sanitizeToObjectId(req.query.classId) : null;

    const slots = await getSlotSource(env, classId, deptId, req);
    res.json({ ok: true, env, count: slots.length, data: slots });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// ── External combined slots resolver ──

async function mergeExternalCombinedSlots(classId, className, baseSlotsObj, env = 'development') {
  // Shows combined sessions that other classes own in this class's view. Works on whole blocks:
  // the old version expanded every continuation cell again, so a P7-P9 combined lab spilled into
  // P10 and P11, and a combined double was shown as a lab.
  let blocks = TTBlocks.blocksOf(baseSlotsObj || {});
  try {
    if (!className) return TTBlocks.toSlotsObj(blocks);
    const targetStatuses = env === 'development'
      ? ['draft', 'pending_approval', 'approved', 'published']
      : ['published'];

    const addFrom = (ownerId, ownerName, source) => {
      TTBlocks.combinedBlocksFor(TTBlocks.blocksOf(source), ownerName, ownerId, className).forEach(b => {
        // The class's own saved session wins; the shared one is shown only where the class is free.
        if (!blocks.some(x => TTBlocks.overlaps(x, b))) blocks.push(b);
      });
    };

    const isTplQueryable = (mongoose.connection && mongoose.connection.readyState === 1) || (M.SemesterTemplate && M.SemesterTemplate.find !== mongoose.Model.find);
    const otherTemplates = isTplQueryable && typeof M.SemesterTemplate?.find === 'function'
      ? await M.SemesterTemplate.find({
          classId: { $ne: classId },
          status: { $in: targetStatuses },
          'grid.combinedWith': { $exists: true, $ne: [] }
        }).populate('classId', 'name').lean()
      : [];

    otherTemplates.forEach(t => {
      addFrom(t.classId?._id || t.classId, t.classId?.name || t.className || 'Primary Class', t.grid || []);
    });

    const isSecQueryable = (mongoose.connection && mongoose.connection.readyState === 1) || (M.SectionTimetable && M.SectionTimetable.find !== mongoose.Model.find);
    const otherSectionTTs = isSecQueryable && typeof M.SectionTimetable?.find === 'function'
      ? await M.SectionTimetable.find({
          classId: { $ne: classId }
        }).populate('classId', 'name').lean()
      : [];

    otherSectionTTs.forEach(st => {
      addFrom(st.classId?._id || st.classId, st.className || st.classId?.name || 'Primary Class', st.slots || {});
    });
  } catch (err) {
    console.warn('[mergeExternalCombinedSlots error]:', err.message);
  }
  return TTBlocks.toSlotsObj(blocks);
}

// ── Section timetable (production & development view) ──

router.get('/section/:classId', authMiddleware, validate(S['GET /section/:classId']), requireDevAccess, asyncHandler(async (req, res, next) => {
  try {
    const classId = sanitizeToObjectId(req.params.classId);
    if (!classId) return res.status(400).json({ error: 'Invalid classId' });
    const env = sanitizeToString(req.query.env || 'production').toLowerCase();

    // Development reads are answered by the workspace route first (see timetableWorkspace.routes.js);
    // anything that reaches here is answered from Production, never from a template (task 1.2).
    // Production mode authorization (Rules: VIEW-1, VIEW-2, VIEW-3, VIEW-5, VIEW-6)
    if (env !== 'development') {
      const cls = await M.Class.findById(classId).lean();
      const accessCheck = await ttAccess.canViewProductionClass({
        user: req.user,
        classId,
        classDoc: cls
      });
      if (!accessCheck.allowed) {
        return res.status(accessCheck.status || 403).json({
          error: accessCheck.reason || 'Access denied',
          code: accessCheck.code
        });
      }
      const section = await M.SectionTimetable.findOne({ classId }).lean();
      const className = section?.className || cls?.name || '';
      const mergedSlots = await mergeExternalCombinedSlots(classId, className, section?.slots || {}, 'production');
      return res.json({
        ...(section || { classId }),
        className,
        slots: mergedSlots
      });
    }

    const section = await M.SectionTimetable.findOne({ classId }).lean();
    const cls = await M.Class.findById(classId).lean();
    const className = section?.className || cls?.name || '';
    const mergedSlots = await mergeExternalCombinedSlots(classId, className, section?.slots || {}, 'production');
    res.json({
      ...(section || { classId }),
      className,
      slots: mergedSlots
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// GET /section/:classId/substitution-overlay - Substitution overlay marking week slots that need a substitute or have one (FEAT-19)
router.get('/section/:classId/substitution-overlay', authMiddleware, validate(S['GET /section/:classId/substitution-overlay']), requireDevAccess, asyncHandler(async (req, res, next) => {
  try {
    const classIdParam = req.params.classId;
    const classQueries = [{ classTrackId: String(classIdParam) }];
    if (mongoose.isValidObjectId(classIdParam)) {
      classQueries.unshift({ _id: new mongoose.Types.ObjectId(classIdParam) });
    }
    const cls = await M.Class.findOne({ $or: classQueries }).lean();
    if (!cls) return res.status(404).json({ error: 'Class not found' });
    const targetClassId = cls._id;

    // Production mode authorization (Rules: VIEW-1, VIEW-2, VIEW-3, VIEW-5, VIEW-6)
    const accessCheck = await ttAccess.canViewProductionClass({
      user: req.user,
      classId: targetClassId,
      classDoc: cls
    });
    if (!accessCheck.allowed) {
      return res.status(accessCheck.status || 403).json({
        error: accessCheck.reason || 'Access denied',
        code: accessCheck.code
      });
    }

    const todayDateStr = await todayInInstitutionTz();
    let fromStr = sanitizeToString(req.query.from);
    let toStr = sanitizeToString(req.query.to);

    // Default to current week (Monday to Saturday) if omitted
    if (!fromStr || !toStr || !/^\d{4}-\d{2}-\d{2}$/.test(fromStr) || !/^\d{4}-\d{2}-\d{2}$/.test(toStr)) {
      const d = new Date(todayDateStr + 'T00:00:00.000Z');
      const day = d.getUTCDay(); // 0 is Sun
      const diffToMon = day === 0 ? -6 : 1 - day;
      const mon = new Date(d);
      mon.setUTCDate(d.getUTCDate() + diffToMon);
      const sat = new Date(mon);
      sat.setUTCDate(mon.getUTCDate() + 5);

      fromStr = mon.toISOString().slice(0, 10);
      toStr = sat.toISOString().slice(0, 10);
    }

    const startOfDay = new Date(fromStr + 'T00:00:00.000Z');
    const endOfDay = new Date(toStr + 'T23:59:59.999Z');

    // Fetch approved teacher leaves, substitutions, overrides in the date range
    const [leaves, subRequests, overrides] = await Promise.all([
      M.TeacherLeaveRequest.find({
        status: 'Approved',
        $or: [
          { dates: { $gte: fromStr, $lte: toStr } },
          { fromDate: { $lte: toStr }, toDate: { $gte: fromStr } }
        ]
      }).lean(),
      M.SubstitutionRequest.find({
        date: { $gte: startOfDay, $lte: endOfDay },
        status: { $in: ['approved', 'pending'] }
      }).lean(),
      M.Override.find({
        type: 'substitute',
        status: { $nin: ['cancelled', 'released'] },
        date: { $gte: startOfDay, $lte: endOfDay }
      }).lean()
    ]);

    // Fast map of leaves: teacherId -> list of covered dates, and teacherName -> covered dates
    const leavesByTeacher = new Map();
    const leaveSubsMap = new Map(); // key: `${date}_${classId}_${periodNumber}` -> sub

    (leaves || []).forEach(l => {
      const datesCovered = new Set();
      if (Array.isArray(l.dates)) l.dates.forEach(d => datesCovered.add(d));
      if (l.fromDate && l.toDate) {
        let cur = new Date(l.fromDate + 'T00:00:00.000Z');
        const end = new Date(l.toDate + 'T00:00:00.000Z');
        while (cur <= end) {
          datesCovered.add(cur.toISOString().slice(0, 10));
          cur.setUTCDate(cur.getUTCDate() + 1);
        }
      }

      if (l.teacherId) leavesByTeacher.set(String(l.teacherId), { dates: datesCovered, leave: l });
      if (l.teacherName) leavesByTeacher.set(l.teacherName.toLowerCase().trim(), { dates: datesCovered, leave: l });

      (l.substitutions || []).forEach(sub => {
        if (sub.status === 'cancelled' || sub.status === 'released') return;
        const key = `${sub.date}_${sub.classId || targetClassId}_${sub.periodNumber}`;
        leaveSubsMap.set(key, {
          substituteTeacher: sub.substituteTeacherName,
          substituteTeacherId: sub.substituteTeacherId,
          originalTeacher: l.teacherName,
          originalTeacherId: l.teacherId,
          status: sub.status || 'approved',
          reason: l.reason
        });
      });
    });

    // Sub requests map
    const subRequestMap = new Map();
    (subRequests || []).forEach(sr => {
      const dStr = sr.date ? new Date(sr.date).toISOString().slice(0, 10) : '';
      (sr.assignedSubstitutes || []).forEach(as => {
        const key = `${dStr}_${as.classId || sr.classId || targetClassId}_${as.period || sr.period}`;
        subRequestMap.set(key, {
          substituteTeacher: as.substituteName || as.teacherName,
          substituteTeacherId: as.teacherId,
          status: sr.status || 'approved'
        });
      });
    });

    // Override map
    const overrideSubMap = new Map();
    (overrides || []).forEach(ov => {
      const dStr = ov.date ? new Date(ov.date).toISOString().slice(0, 10) : '';
      const key = `${dStr}_${ov.classId}_${ov.period}`;
      const newSlot = readOverrideSlot(ov.newSlot);
      overrideSubMap.set(key, {
        substituteTeacher: newSlot.teacher,
        substituteTeacherId: newSlot.teacherId,
        status: 'approved',
        reason: ov.reason
      });
    });

    // Generate dates in range
    const datesList = [];
    let curDate = new Date(fromStr + 'T00:00:00.000Z');
    const endDate = new Date(toStr + 'T00:00:00.000Z');
    while (curDate <= endDate) {
      datesList.push(curDate.toISOString().slice(0, 10));
      curDate.setUTCDate(curDate.getUTCDate() + 1);
    }

    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const overlaySlots = [];

    // For each date, resolve timetable through the date-aware resolver (PUB-15, PUB-16)
    for (const dStr of datesList) {
      const dObj = new Date(dStr + 'T00:00:00.000Z');
      const dayName = dayNames[dObj.getUTCDay()];
      if (dayName === 'Sunday') continue;

      const resolved = await getTimetable(targetClassId, dStr);
      const rawSlots = resolved?.slots || {};

      Object.values(rawSlots).forEach(slot => {
        if (!slot) return;
        const slotDay = String(slot.day || '');
        if (slotDay !== dayName && slotDay !== dayName.slice(0, 3)) return;

        const pNum = Number(slot.period);
        if (!pNum) return;

        const slotKey = `${dStr}_${targetClassId}_${pNum}`;
        const activeSub = leaveSubsMap.get(slotKey) || subRequestMap.get(slotKey) || overrideSubMap.get(slotKey);

        const scheduledTeacher = slot.teacher || slot.teacherName || '';
        const scheduledTeacherId = slot.teacherId ? String(slot.teacherId) : null;

        // Check if teacher is on leave for this date
        let teacherOnLeave = false;
        let leaveReason = '';
        if (scheduledTeacherId && leavesByTeacher.has(scheduledTeacherId)) {
          const lInfo = leavesByTeacher.get(scheduledTeacherId);
          if (lInfo.dates.has(dStr)) {
            teacherOnLeave = true;
            leaveReason = lInfo.leave?.reason || '';
          }
        }
        if (!teacherOnLeave && scheduledTeacher && leavesByTeacher.has(scheduledTeacher.toLowerCase().trim())) {
          const lInfo = leavesByTeacher.get(scheduledTeacher.toLowerCase().trim());
          if (lInfo.dates.has(dStr)) {
            teacherOnLeave = true;
            leaveReason = lInfo.leave?.reason || '';
          }
        }

        let status = 'normal';
        let substituteTeacher = null;
        let substituteTeacherId = null;

        if (activeSub) {
          status = 'has_substitute';
          substituteTeacher = activeSub.substituteTeacher;
          substituteTeacherId = activeSub.substituteTeacherId;
        } else if (teacherOnLeave) {
          status = 'needs_substitute';
        }

        overlaySlots.push({
          date: dStr,
          day: dayName,
          periodNumber: pNum,
          span: slot.span || 1,
          subject: slot.subject || slot.subjectName || '',
          room: slot.room || '',
          scheduledTeacher,
          scheduledTeacherId,
          substituteTeacher,
          substituteTeacherId,
          originalTeacher: scheduledTeacher,
          status,
          leaveReason: status === 'needs_substitute' ? leaveReason : ''
        });
      });
    }

    return res.json({
      ok: true,
      data: {
        classId: targetClassId,
        className: cls.name,
        from: fromStr,
        to: toStr,
        slots: overlaySlots
      }
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.put('/section/:classId/slot', validate(S['PUT /section/:classId/slot']), requireManager, asyncHandler(async (req, res) => {
  // Retired in Phase 11 Task 11.5 per Rules ENV-2, ENV-5
  return res.status(410).json({
    error: 'Direct production slot writes via /section/:classId/slot are retired; all changes must go through Development and the Deploy pipeline or force-edit (Rules ENV-2, ENV-5)'
  });
}));

router.put('/section/:classId', validate(S['PUT /section/:classId']), requireManager, asyncHandler(async (req, res) => {
  // Retired in Phase 11 Task 11.5 per Rules ENV-2, ENV-5
  return res.status(410).json({
    error: 'Direct production writes via /section/:classId are retired; all changes must go through Development and the Deploy pipeline or force-edit (Rules ENV-2, ENV-5)'
  });
}));


// ── Conflict detection & auto-generation ──

router.post('/check-conflicts', validate(S['POST /check-conflicts']), requireManager, requireDevAccess, asyncHandler(async (req, res, next) => {
  try {
    const { slots, ignoreId, classId, env } = req.body;
    const resolvedEnv = sanitizeToString(env || req.query.env || 'development').toLowerCase();
    const conflicts = await detectConflicts(slots || [], classId, ignoreId, resolvedEnv);
    res.json({ conflicts, valid: conflicts.length === 0 });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// ══════════════════════════════════════════════════════
//  AUTOGEN VERIFICATION GATE & TEACHER AVAILABILITY
// ══════════════════════════════════════════════════════

// Legacy /auto-gen/check, /confirm, /request-changes moved/retired in AutoGen v2 redesign.
// GET /teachers/:id/availability — Fetch faculty availability schedule & constraints
router.get('/teachers/:id/availability', validate(S['GET /teachers/:id/availability']), asyncHandler(async (req, res, next) => {
  try {
    const record = await M.TeacherAvailability.findOne({ teacherId: req.params.id }).lean();
    res.json({
      ok: true,
      data: record || {
        teacherId: req.params.id,
        unavailable: [],
        preferred: [],
        maxPerDay: 4,
        maxConsecutive: 2
      }
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// PUT /teachers/:id/availability — Update faculty availability schedule & constraints
router.put('/teachers/:id/availability', validate(S['PUT /teachers/:id/availability']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    const tQuery = [{ trackId: req.params.id }];
    if (mongoose.Types.ObjectId.isValid(req.params.id)) tQuery.unshift({ _id: req.params.id });
    const targetTeacher = await M.Teacher.findOne({ $or: tQuery }).select('_id trackId deptId deptCode department').lean();
    if (!targetTeacher) {
      return res.status(404).json({ error: 'Teacher not found' });
    }
    const isSelf = Boolean(
      (req.user._id && String(targetTeacher._id) === String(req.user._id)) ||
      (req.user.trackId && targetTeacher.trackId === req.user.trackId)
    );
    if (!isSelf && !(await assertDeptScopeForEntity(req, res, targetTeacher.deptId, targetTeacher, 'teacher availability'))) {
      return;
    }

    const { unavailable, preferred, maxPerDay, maxConsecutive } = req.body;
    const updated = await M.TeacherAvailability.findOneAndUpdate(
      { teacherId: req.params.id },
      {
        teacherId: req.params.id,
        unavailable: Array.isArray(unavailable) ? unavailable : [],
        preferred: Array.isArray(preferred) ? preferred : [],
        maxPerDay: Math.max(1, Math.min(10, Number(maxPerDay || 4))),
        maxConsecutive: Math.max(1, Math.min(6, Number(maxConsecutive || 2))),
        updatedBy: req.user._id
      },
      { upsert: true, returnDocument: 'after' }
    );

    res.json({
      ok: true,
      message: 'Teacher availability constraints saved',
      data: updated
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// Legacy /auto-gen replaced by /api/autogen/* v2 pipeline.
// ── Timing sets ──

router.get('/timing-sets', validate(S['GET /timing-sets']), asyncHandler(async (req, res, next) => {
  try {
    const sets = await timingSetsService.getTimingSets();
    res.json(sets);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Failed to load timing sets.'
    });
  }
}));


// ══════════════════════════════════════════════════════
//  CAMPUS FACILITIES: BUILDINGS
// ══════════════════════════════════════════════════════

// GET /buildings — List all buildings with aggregated room, lab, and board metrics
router.get('/buildings', validate(S['GET /buildings']), asyncHandler(async (req, res, next) => {
  try {
    const [buildings, roomStats, boardStats] = await Promise.all([
      M.Building.find().sort({ name: 1 }).lean(),
      M.Room.aggregate([
        {
          $group: {
            _id: '$buildingId',
            roomCount: { $sum: 1 },
            activeRoomCount: { $sum: { $cond: [{ $ne: ['$status', 'Inactive'] }, 1, 0] } },
            classRoomCount: { $sum: { $cond: [{ $or: [{ $eq: ['$category', 'Room'] }, { $and: [{ $ne: ['$category', 'Lab'] }, { $ne: ['$category', 'Hall'] }, { $ne: ['$type', 'Lab'] }, { $ne: ['$type', 'Seminar'] }] }] }, 1, 0] } },
            labCount: { $sum: { $cond: [{ $or: [{ $eq: ['$type', 'Lab'] }, { $eq: ['$category', 'Lab'] }] }, 1, 0] } },
            hallCount: { $sum: { $cond: [{ $or: [{ $eq: ['$type', 'Seminar'] }, { $eq: ['$category', 'Hall'] }] }, 1, 0] } },
            totalSeats: { $sum: '$capacity' }
          }
        }
      ]),
      M.SmartBoard.aggregate([
        {
          $group: {
            _id: '$buildingId',
            boardCount: { $sum: 1 },
            activeBoardCount: { $sum: { $cond: [{ $eq: ['$status', 'Active'] }, 1, 0] } }
          }
        }
      ])
    ]);

    const roomMap = new Map(roomStats.map(s => [String(s._id), s]));
    const boardMap = new Map(boardStats.map(b => [String(b._id), b]));

    const enriched = buildings.map(b => {
      const rs = roomMap.get(String(b._id)) || {};
      const bs = boardMap.get(String(b._id)) || {};
      return {
        ...b,
        roomCount: rs.roomCount || 0,
        activeRoomCount: rs.activeRoomCount || 0,
        classRoomCount: rs.classRoomCount || 0,
        labCount: rs.labCount || 0,
        hallCount: rs.hallCount || 0,
        totalSeats: rs.totalSeats || 0,
        boardCount: bs.boardCount || 0,
        activeBoardCount: bs.activeBoardCount || 0
      };
    });

    res.json(enriched);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// GET /buildings/:id — Get single building with floor-wise rooms and boards
router.get('/buildings/:id', validate(S['GET /buildings/:id']), asyncHandler(async (req, res, next) => {
  try {
    const building = await M.Building.findById(req.params.id).lean();
    if (!building) return res.status(404).json({ error: 'Building not found' });

    const [rooms, boards] = await Promise.all([
      M.Room.find({ buildingId: building._id }).sort({ floor: 1, hallNo: 1 }).lean(),
      M.SmartBoard.find({ buildingId: building._id }).lean()
    ]);

    const floorsGroup = {};
    for (let f = 0; f <= (building.floors || 1); f++) {
      floorsGroup[f] = [];
    }
    rooms.forEach(r => {
      const fl = r.floor !== undefined ? r.floor : 0;
      if (!floorsGroup[fl]) floorsGroup[fl] = [];
      floorsGroup[fl].push(r);
    });

    res.json({
      ok: true,
      data: {
        ...building,
        rooms,
        floorsGroup,
        boards,
        totalRooms: rooms.length,
        totalSeats: rooms.reduce((acc, r) => acc + (r.capacity || 0), 0)
      }
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// POST /buildings — Create building with unique code validation and audit logging
router.post('/buildings', validate(S['POST /buildings']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const { name, subName, code, type, campus, floors, ip, status, latitude, longitude } = req.body;
    if (!name || name.trim().length < 2) {
      return res.status(400).json({ error: 'Building name is required (minimum 2 characters).' });
    }
    if (!code || code.trim().length < 2) {
      return res.status(400).json({ error: 'Building code is required (minimum 2 characters).' });
    }

    const cleanCode = code.trim().toUpperCase();
    const cleanCampus = campus?.trim() || 'Main Campus';

    const existing = await M.Building.findOne({
      code: cleanCode,
      campus: cleanCampus
    }).lean();
    if (existing) {
      return res.status(400).json({
        error: `Building code "${cleanCode}" already exists on campus "${cleanCampus}".`
      });
    }

    const validFloors = Math.max(1, Math.min(50, parseInt(floors, 10) || 1));
    const lat = latitude !== undefined && latitude !== '' ? Number(latitude) : undefined;
    const lng = longitude !== undefined && longitude !== '' ? Number(longitude) : undefined;

    if (lat !== undefined && (isNaN(lat) || lat < -90 || lat > 90)) {
      return res.status(400).json({ error: 'Latitude must be between -90 and 90 degrees.' });
    }
    if (lng !== undefined && (isNaN(lng) || lng < -180 || lng > 180)) {
      return res.status(400).json({ error: 'Longitude must be between -180 and 180 degrees.' });
    }

    const building = await M.Building.create({
      name: name.trim(),
      subName: subName?.trim() || '',
      code: cleanCode,
      type: type || 'Academic',
      campus: cleanCampus,
      floors: validFloors,
      ip: ip?.trim() || '',
      status: status || 'Active',
      latitude: lat,
      longitude: lng
    });

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Building Created', `${building.name} (${building.code})`,
      'data', 'info', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'building-create',
        entityId: building._id,
        entityType: 'Building',
        after: building.toObject()
      }
    );

    res.status(201).json({ ok: true, data: building, ...building.toObject() });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// PUT /buildings/:id — Update building with before/after audit and code integrity check
router.put('/buildings/:id', validate(S['PUT /buildings/:id']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const building = await M.Building.findById(req.params.id);
    if (!building) return res.status(404).json({ error: 'Building not found' });

    const before = building.toObject();
    const { name, subName, code, type, campus, floors, ip, status, latitude, longitude } = req.body;

    if (name) building.name = name.trim();
    if (subName !== undefined) building.subName = subName.trim();
    if (ip !== undefined) building.ip = ip.trim();
    if (type) building.type = type;
    if (campus) building.campus = campus.trim();
    if (floors !== undefined) building.floors = Math.max(1, Math.min(50, parseInt(floors, 10) || 1));

    if (code) {
      const cleanCode = code.trim().toUpperCase();
      if (cleanCode !== building.code) {
        const existing = await M.Building.findOne({
          _id: { $ne: building._id },
          code: cleanCode,
          campus: building.campus
        }).lean();
        if (existing) {
          return res.status(400).json({
            error: `Building code "${cleanCode}" already exists on campus "${building.campus}".`
          });
        }
        building.code = cleanCode;
      }
    }

    if (status && status !== building.status) {
      if (status === 'Inactive') {
        const activeRoomsCount = await M.Room.countDocuments({
          buildingId: building._id,
          status: { $in: ['Available', 'Reserved'] }
        });
        if (activeRoomsCount > 0) {
          return res.status(400).json({
            error: `Cannot deactivate building: ${activeRoomsCount} room(s) are currently Active/Available. Deactivate or reassign rooms first.`,
            activeRoomsCount
          });
        }
      }
      building.status = status;
    }

    if (latitude !== undefined) {
      const lat = latitude === '' ? undefined : Number(latitude);
      if (lat !== undefined && (isNaN(lat) || lat < -90 || lat > 90)) {
        return res.status(400).json({ error: 'Latitude must be between -90 and 90 degrees.' });
      }
      building.latitude = lat;
    }
    if (longitude !== undefined) {
      const lng = longitude === '' ? undefined : Number(longitude);
      if (lng !== undefined && (isNaN(lng) || lng < -180 || lng > 180)) {
        return res.status(400).json({ error: 'Longitude must be between -180 and 180 degrees.' });
      }
      building.longitude = lng;
    }

    await building.save();

    // Propagate building name changes to rooms
    if (name && name.trim() !== before.name) {
      await M.Room.updateMany({ buildingId: building._id }, { $set: { buildingName: building.name } });
    }

    const after = building.toObject();

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Building Updated', `${building.name} (${building.code})`,
      'data', 'info', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'building-update',
        entityId: building._id,
        entityType: 'Building',
        before,
        after
      }
    );

    res.json({ ok: true, data: building, ...building.toObject() });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// PATCH /buildings/:id/status — Quick toggle status
router.patch('/buildings/:id/status', validate(S['PATCH /buildings/:id/status']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const { status } = req.body;
    if (!['Active', 'Inactive'].includes(status)) {
      return res.status(400).json({ error: "Status must be 'Active' or 'Inactive'." });
    }

    const building = await M.Building.findById(req.params.id);
    if (!building) return res.status(404).json({ error: 'Building not found' });

    if (status === 'Inactive') {
      const activeRoomsCount = await M.Room.countDocuments({
        buildingId: building._id,
        status: { $in: ['Available', 'Reserved'] }
      });
      if (activeRoomsCount > 0) {
        return res.status(400).json({
          error: `Cannot deactivate building: ${activeRoomsCount} room(s) are active.`,
          activeRoomsCount
        });
      }
    }

    const oldStatus = building.status;
    building.status = status;
    await building.save();

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      status === 'Inactive' ? 'Building Deactivated' : 'Building Activated',
      `${building.name} (${building.code})`,
      'data', status === 'Inactive' ? 'warn' : 'info', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'building-status',
        entityId: building._id,
        entityType: 'Building',
        before: { status: oldStatus },
        after: { status }
      }
    );

    res.json({ ok: true, data: building, ...building.toObject() });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// DELETE /buildings/:id — Delete building with room check
router.delete('/buildings/:id', validate(S['DELETE /buildings/:id']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const building = await M.Building.findById(req.params.id);
    if (!building) return res.status(404).json({ error: 'Building not found' });

    const roomCount = await M.Room.countDocuments({ buildingId: building._id });
    if (roomCount > 0) {
      return res.status(400).json({
        error: `Cannot delete building "${building.name}": it contains ${roomCount} linked room(s). Reassign or delete rooms first.`,
        affectedRooms: roomCount
      });
    }

    await M.Building.findByIdAndDelete(building._id);

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Building Deleted', `${building.name} (${building.code})`,
      'data', 'warn', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'building-delete',
        entityId: building._id,
        entityType: 'Building',
        before: building.toObject()
      }
    );

    res.json({ ok: true, deleted: true });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// DELETE /buildings/:id/floors/:floorNum — Delete a floor and all its rooms
router.delete('/buildings/:id/floors/:floorNum', validate(S['DELETE /buildings/:id/floors/:floorNum']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const building = await M.Building.findById(req.params.id);
    if (!building) return res.status(404).json({ error: 'Building not found' });

    const floorNum = parseInt(req.params.floorNum, 10);
    if (isNaN(floorNum) || floorNum < 0) {
      return res.status(400).json({ error: 'Invalid floor number' });
    }

    // Find and delete all rooms on this floor
    const roomsOnFloor = await M.Room.find({ buildingId: building._id, floor: floorNum });
    const roomIds = roomsOnFloor.map(r => r._id);

    // Unlink any boards assigned to these rooms
    if (roomIds.length > 0) {
      await M.SmartBoard.updateMany(
        { roomId: { $in: roomIds } },
        { $set: { roomId: null, connectionStatus: 'Disconnected' } }
      );
      await M.Room.deleteMany({ _id: { $in: roomIds } });
    }

    // Adjust building floors count if this was the highest floor
    if (floorNum >= (building.floors || 1)) {
      const remainingRooms = await M.Room.find({ buildingId: building._id }).select('floor').lean();
      const maxRemainingFloor = remainingRooms.reduce((max, r) => Math.max(max, r.floor || 0), 0);
      building.floors = Math.max(1, maxRemainingFloor);
      await building.save();
    }

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Floor Deleted', `Floor ${floorNum} (${roomsOnFloor.length} rooms) of ${building.name}`,
      'facilities', 'warning', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'floor-delete',
        buildingId: building._id,
        floorNum,
        deletedRoomsCount: roomsOnFloor.length
      }
    );

    res.json({
      ok: true,
      message: `Floor ${floorNum} deleted successfully (${roomsOnFloor.length} rooms removed).`,
      building
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// ══════════════════════════════════════════════════════
//  CAMPUS FACILITIES: ROOMS & CAPACITY
// ══════════════════════════════════════════════════════

// Helper: Determine runtime occupied status from published semester templates
async function resolveOccupiedRooms() {
  try {
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const now = new Date();
    const currentDay = dayNames[now.getDay()];

    const templates = await M.SemesterTemplate.find({
      status: 'published',
      'grid.day': currentDay
    }).lean();

    const occupiedRoomIds = new Set();
    const occupiedRoomNames = new Set();

    templates.forEach(t => {
      (t.grid || []).forEach(slot => {
        if (slot.day === currentDay) {
          if (slot.roomId) occupiedRoomIds.add(String(slot.roomId));
          if (slot.room) occupiedRoomNames.add(slot.room.toLowerCase().trim());
        }
      });
    });

    return { occupiedRoomIds, occupiedRoomNames };
  } catch (_) {
    return { occupiedRoomIds: new Set(), occupiedRoomNames: new Set() };
  }
}

// GET /rooms/eligible & GET /lookups/rooms — Registered Rooms & Eligibility Engine
router.get('/rooms/eligible', validate(S['GET /rooms/eligible']), asyncHandler(async (req, res, next) => {
  try {
    const rooms = await getEligibleRooms(req.query);
    res.json({ ok: true, count: rooms.length, data: rooms });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.get('/lookups/rooms', validate(S['GET /lookups/rooms']), asyncHandler(async (req, res, next) => {
  try {
    const rooms = await getEligibleRooms(req.query);
    res.json({ ok: true, count: rooms.length, data: rooms });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// GET /rooms — List rooms with filters, populated building/dept, board info, and derived occupied status
router.get('/rooms', validate(S['GET /rooms']), ttAccess.requireFullTimetableAccess('rooms', { allowPageRight: 'rooms' }), asyncHandler(async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.buildingId) filter.buildingId = sanitizeToObjectId(req.query.buildingId);
    if (req.query.category && req.query.category !== 'all') filter.category = sanitizeToString(req.query.category);
    if (req.query.type && req.query.type !== 'all') filter.type = sanitizeToString(req.query.type);
    if (req.query.floor !== undefined && req.query.floor !== '') filter.floor = parseInt(req.query.floor, 10);
    if (req.query.status && req.query.status !== 'all') filter.status = sanitizeToString(req.query.status);
    if (req.query.deptId) filter.deptId = sanitizeToObjectId(req.query.deptId);

    if (req.query.search !== undefined && req.query.search !== '') {
      const s = sanitizeToString(req.query.search);
      if (s === undefined) {
        return res.status(400).json({ error: 'Search term must be a string' });
      }
      let clauses;
      try {
        clauses = buildSearch(['hallNo', 'name', 'buildingName', 'deptName'], s);
      } catch (searchErr) {
        return next(searchErr);
      }
      if (clauses) {
        filter.$or = clauses;
      }
    }

      const boardQuery = M.SmartBoard.find({ roomId: { $ne: null } });
      if (boardQuery && typeof boardQuery.select === 'function') boardQuery.select('-boardApiKey -boardApiKeyHash');
      const [rooms, boards, { occupiedRoomIds, occupiedRoomNames }] = await Promise.all([
        M.Room.find(filter).populate('buildingId').populate('deptId').sort({ buildingName: 1, floor: 1, hallNo: 1 }).lean(),
        boardQuery.lean(),
        resolveOccupiedRooms()
      ]);

    const boardMap = new Map();
    boards.forEach(b => {
      stripBoardSecrets(b);
      if (b.roomId) boardMap.set(String(b.roomId), b);
    });

    const enriched = rooms.map(r => {
      const assignedBoard = boardMap.get(String(r._id)) || null;
      const isOccupied = occupiedRoomIds.has(String(r._id)) ||
        (r.hallNo && occupiedRoomNames.has(r.hallNo.toLowerCase().trim())) ||
        (r.name && occupiedRoomNames.has(r.name.toLowerCase().trim()));

      const derivedStatus = (r.status === 'Available' && isOccupied) ? 'Occupied' : r.status;

      return {
        ...r,
        board: assignedBoard,
        derivedStatus
      };
    });

    res.json(enriched);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// GET /rooms/:id — Get single room with capacity history, status history, boards, and timetable slots
router.get('/rooms/:id', validate(S['GET /rooms/:id']), ttAccess.requireFullTimetableAccess('rooms', { allowPageRight: 'rooms' }), asyncHandler(async (req, res, next) => {
  try {
    const room = await M.Room.findById(req.params.id)
      .populate('buildingId')
      .populate('deptId')
      .lean();
    if (!room) return res.status(404).json({ error: 'Room not found' });

    const boardQuery = M.SmartBoard.find({ roomId: room._id });
    if (boardQuery && typeof boardQuery.select === 'function') boardQuery.select('-boardApiKey -boardApiKeyHash');
    const [boards, templates] = await Promise.all([
      boardQuery.lean(),
      M.SemesterTemplate.find({
        status: 'published',
        $or: [
          { 'grid.roomId': room._id },
          { 'grid.room': room.hallNo },
          { 'grid.room': room.name }
        ]
      }).populate('classId', 'name deptName code').lean()
    ]);
    (boards || []).forEach(b => stripBoardSecrets(b));

    const timetableSlots = [];
    templates.forEach(tpl => {
      (tpl.grid || []).forEach(slot => {
        const matches = (slot.roomId && String(slot.roomId) === String(room._id)) ||
          (slot.room && (slot.room === room.hallNo || slot.room === room.name));
        if (matches) {
          timetableSlots.push({
            templateId: tpl._id,
            classId: tpl.classId?._id || tpl.classId,
            className: tpl.classId?.name || 'Class',
            day: slot.day,
            period: slot.period,
            subject: slot.subject,
            teacher: slot.teacher,
            isLab: slot.isLab
          });
        }
      });
    });

    res.json({
      ok: true,
      data: {
        ...room,
        assignedBoards: boards,
        timetableSlots
      }
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// POST /rooms — Create new classroom, special hall, or laboratory with telemetry
router.post('/rooms', validate(S['POST /rooms']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const {
      hallNo, name, category, type, capacity, buildingId, floor,
      status, deptId, ipAddress, wifiSpeed, mobileSpeed, incharge,
      workstationsCount, labStatus, latitude, longitude, locationAccuracy, geofenceRadius
    } = req.body;

    if (!hallNo || !hallNo.trim()) {
      return res.status(400).json({ error: 'Hall / Room Number is required.' });
    }
    const cap = parseInt(capacity, 10);
    if (isNaN(cap) || cap < 1 || cap > 2000) {
      return res.status(400).json({ error: 'Capacity must be a positive integer between 1 and 2000.' });
    }
    if (!buildingId) {
      return res.status(400).json({ error: 'Building selection is required.' });
    }

    const building = await M.Building.findById(buildingId);
    if (!building) {
      return res.status(400).json({ error: 'Selected building does not exist.' });
    }
    if (building.status === 'Inactive') {
      return res.status(400).json({ error: 'Cannot add room to an Inactive building.' });
    }

    const floorNum = parseInt(floor, 10) || 0;
    if (floorNum < 0 || floorNum > (building.floors || 1)) {
      return res.status(400).json({
        error: `Floor level (${floorNum}) cannot exceed building maximum floors (${building.floors}).`
      });
    }

    const cleanHall = hallNo.trim();
    const existing = await M.Room.findOne({
      buildingId: building._id,
      floor: floorNum,
      hallNo: { $regex: `^${escapeRegex(cleanHall)}$`, $options: 'i' }
    }).lean();
    if (existing) {
      return res.status(400).json({
        error: `Room "${cleanHall}" already exists on floor ${floorNum} of ${building.name}.`
      });
    }

    let deptName = '';
    if (!isInstPrivilegedReader(req)) {
      if (!deptId) {
        return res.status(403).json({ error: 'Department selection is required for department-scoped room creation' });
      }
      if (!(await assertDeptScopeForEntity(req, res, deptId, null, 'room'))) {
        return;
      }
    }
    if (deptId) {
      const dept = await M.Department.findById(deptId).lean();
      if (dept) deptName = dept.name;
    }

    const lat = latitude !== undefined && latitude !== '' ? Number(latitude) : undefined;
    const lng = longitude !== undefined && longitude !== '' ? Number(longitude) : undefined;
    if (lat !== undefined && (isNaN(lat) || lat < -90 || lat > 90)) {
      return res.status(400).json({ error: 'Latitude must be between -90 and 90 degrees.' });
    }
    if (lng !== undefined && (isNaN(lng) || lng < -180 || lng > 180)) {
      return res.status(400).json({ error: 'Longitude must be between -180 and 180 degrees.' });
    }

    const radius = Math.max(5, Math.min(1000, parseInt(geofenceRadius, 10) || 50));

    // Determine category if not explicitly passed
    let unitCat = category || 'Room';
    if (!category && type) {
      if (type === 'Lab') unitCat = 'Lab';
      else if (type === 'Seminar') unitCat = 'Hall';
    }

    const room = await M.Room.create({
      hallNo: cleanHall,
      name: name?.trim() || cleanHall,
      category: unitCat,
      type: type || (unitCat === 'Lab' ? 'Lab' : unitCat === 'Hall' ? 'Seminar' : 'Theory'),
      capacity: cap,
      buildingId: building._id,
      buildingName: building.name,
      floor: floorNum,
      status: status || 'Available',
      deptId: deptId || undefined,
      deptName,
      ipAddress: ipAddress?.trim() || '',
      wifiSpeed: wifiSpeed?.trim() || '150 Mbps',
      mobileSpeed: mobileSpeed?.trim() || '5G',
      incharge: {
        name: incharge?.name?.trim() || '',
        email: incharge?.email?.trim() || '',
        phone: incharge?.phone?.trim() || ''
      },
      workstationsCount: parseInt(workstationsCount, 10) || 0,
      labStatus: labStatus || 'Available',
      latitude: lat,
      longitude: lng,
      locationAccuracy: Number(locationAccuracy) || undefined,
      geofenceRadius: radius,
      capacityHistory: [{
        oldCapacity: cap,
        newCapacity: cap,
        changedBy: req.user.name,
        changedAt: new Date(),
        reason: 'Initial creation'
      }],
      statusHistory: [{
        oldStatus: status || 'Available',
        newStatus: status || 'Available',
        changedBy: req.user.name,
        changedAt: new Date(),
        reason: 'Initial creation',
        affectedSlots: 0
      }]
    });

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Room Created', `${room.hallNo} (${room.category}) - ${room.buildingName}`,
      'data', 'info', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'room-create',
        entityId: room._id,
        entityType: 'Room',
        after: room.toObject()
      }
    );

    res.status(201).json({ ok: true, data: room, ...room.toObject() });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// PUT /rooms/:id — Update room, track capacity changes & location in audit
router.put('/rooms/:id', validate(S['PUT /rooms/:id']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const room = await M.Room.findById(req.params.id);
    if (!room) return res.status(404).json({ error: 'Room not found' });

    if (!(await assertDeptScopeForEntity(req, res, room.deptId, room, 'room'))) {
      return;
    }

    const before = room.toObject();
    const {
      hallNo, name, category, type, capacity, buildingId, floor,
      status, deptId, ipAddress, wifiSpeed, mobileSpeed, incharge,
      workstationsCount, labStatus, latitude, longitude, locationAccuracy, geofenceRadius,
      capacityChangeReason
    } = req.body;

    if (deptId !== undefined && String(deptId || '') !== String(room.deptId || '') && !isInstPrivilegedReader(req)) {
      if (!deptId || !(await assertDeptScopeForEntity(req, res, deptId, null, 'target department room'))) {
        return;
      }
    }

    if (category) room.category = category;
    if (ipAddress !== undefined) room.ipAddress = ipAddress.trim();
    if (wifiSpeed !== undefined) room.wifiSpeed = wifiSpeed.trim();
    if (mobileSpeed !== undefined) room.mobileSpeed = mobileSpeed.trim();
    if (workstationsCount !== undefined) room.workstationsCount = parseInt(workstationsCount, 10) || 0;
    if (labStatus !== undefined) room.labStatus = labStatus;
    if (incharge) {
      room.incharge = {
        name: incharge.name !== undefined ? incharge.name.trim() : (room.incharge?.name || ''),
        email: incharge.email !== undefined ? incharge.email.trim() : (room.incharge?.email || ''),
        phone: incharge.phone !== undefined ? incharge.phone.trim() : (room.incharge?.phone || '')
      };
    }

    if (buildingId && String(buildingId) !== String(room.buildingId)) {
      const b = await M.Building.findById(buildingId);
      if (!b) return res.status(400).json({ error: 'Selected building not found.' });
      room.buildingId = b._id;
      room.buildingName = b.name;
    }

    const currentBuilding = await M.Building.findById(room.buildingId).lean();
    const maxFloors = currentBuilding?.floors || 1;

    if (floor !== undefined) {
      const fl = parseInt(floor, 10);
      if (fl < 0 || fl > maxFloors) {
        return res.status(400).json({
          error: `Floor (${fl}) exceeds building maximum floors (${maxFloors}).`
        });
      }
      room.floor = fl;
    }

    if (hallNo) {
      const cleanHall = hallNo.trim();
      if (cleanHall !== room.hallNo || (floor !== undefined && floor !== before.floor)) {
        const existing = await M.Room.findOne({
          _id: { $ne: room._id },
          buildingId: room.buildingId,
          floor: room.floor,
          hallNo: { $regex: `^${escapeRegex(cleanHall)}$`, $options: 'i' }
        }).lean();
        if (existing) {
          return res.status(400).json({
            error: `Room "${cleanHall}" already exists on floor ${room.floor} in this building.`
          });
        }
        room.hallNo = cleanHall;
      }
    }

    if (name !== undefined) room.name = name.trim() || room.hallNo;
    if (type) room.type = type;

    // Capacity change tracking
    if (capacity !== undefined) {
      const newCap = parseInt(capacity, 10);
      if (isNaN(newCap) || newCap < 1 || newCap > 2000) {
        return res.status(400).json({ error: 'Capacity must be between 1 and 2000.' });
      }
      if (newCap !== room.capacity) {
        const capReason = capacityChangeReason || req.body.reason || 'Capacity revised';
        room.capacityHistory.push({
          oldCapacity: room.capacity,
          newCapacity: newCap,
          changedBy: req.user.name,
          changedAt: new Date(),
          reason: capReason
        });
        await logAction(
          req.user.trackId || req.user._id, req.user.name, req.user.role,
          'Room Capacity Changed', `${room.hallNo}: ${room.capacity} → ${newCap} seats`,
          'data', 'info', req.ip, req.user.sessionId,
          {
            module: 'facilities',
            subType: 'room-capacity',
            entityId: room._id,
            entityType: 'Room',
            before: { capacity: room.capacity },
            after: { capacity: newCap },
            reason: capReason
          }
        );
        room.capacity = newCap;
      }
    }

    if (deptId !== undefined) {
      if (deptId) {
        const dept = await M.Department.findById(deptId).lean();
        room.deptId = dept?._id || undefined;
        room.deptName = dept?.name || '';
      } else {
        room.deptId = undefined;
        room.deptName = '';
      }
    }

    // Geolocation updates
    let locationChanged = false;
    if (latitude !== undefined) {
      const lat = latitude === '' ? undefined : Number(latitude);
      if (lat !== undefined && (isNaN(lat) || lat < -90 || lat > 90)) {
        return res.status(400).json({ error: 'Latitude must be between -90 and 90 degrees.' });
      }
      if (room.latitude !== lat) locationChanged = true;
      room.latitude = lat;
    }
    if (longitude !== undefined) {
      const lng = longitude === '' ? undefined : Number(longitude);
      if (lng !== undefined && (isNaN(lng) || lng < -180 || lng > 180)) {
        return res.status(400).json({ error: 'Longitude must be between -180 and 180 degrees.' });
      }
      if (room.longitude !== lng) locationChanged = true;
      room.longitude = lng;
    }
    if (locationAccuracy !== undefined) {
      room.locationAccuracy = locationAccuracy === '' ? undefined : Number(locationAccuracy);
    }
    if (geofenceRadius !== undefined) {
      room.geofenceRadius = Math.max(5, Math.min(1000, parseInt(geofenceRadius, 10) || 50));
    }

    if (locationChanged) {
      await logAction(
        req.user.trackId || req.user._id, req.user.name, req.user.role,
        'Room Location Changed', `${room.hallNo} coordinates updated`,
        'data', 'info', req.ip, req.user.sessionId,
        {
          module: 'facilities',
          subType: 'room-location',
          entityId: room._id,
          entityType: 'Room',
          before: { latitude: before.latitude, longitude: before.longitude },
          after: { latitude: room.latitude, longitude: room.longitude }
        }
      );
    }

    await room.save();

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Room Updated', `${room.hallNo} - ${room.buildingName}`,
      'data', 'info', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'room-update',
        entityId: room._id,
        entityType: 'Room',
        before,
        after: room.toObject()
      }
    );

    res.json({ ok: true, data: room, ...room.toObject() });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// DELETE /rooms/:id — Delete room if not used in published timetables
router.delete('/rooms/:id', validate(S['DELETE /rooms/:id']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const room = await M.Room.findById(req.params.id);
    if (!room) return res.status(404).json({ error: 'Room not found' });
    if (!(await assertDeptScopeForEntity(req, res, room.deptId, room, 'room'))) {
      return;
    }

    const publishedTemplates = await M.SemesterTemplate.find({
      status: 'published',
      $or: [
        { 'grid.roomId': room._id },
        { 'grid.room': room.hallNo },
        { 'grid.room': room.name }
      ]
    }).lean();

    if (publishedTemplates.length > 0) {
      return res.status(400).json({
        error: `Cannot delete room "${room.hallNo}": it is assigned in ${publishedTemplates.length} published timetable(s). Reassign timetable slots first.`,
        affectedTemplates: publishedTemplates.length
      });
    }

    // Unassign any boards assigned to this room
    await M.SmartBoard.updateMany(
      { roomId: room._id },
      {
        $set: { roomId: null, buildingId: null },
        $push: {
          assignmentHistory: {
            roomId: null,
            roomHallNo: 'Unassigned (Room Deleted)',
            assignedBy: req.user.name,
            assignedAt: new Date(),
            reason: `Room ${room.hallNo} was deleted`
          }
        }
      }
    );

    await M.UndoLog.create({
      collectionName: 'rooms',
      label: `Room: ${room.hallNo} (${room.buildingName || ''})`,
      snapshot: room.toObject(),
      deletedBy: req.user.name || req.user.username || 'admin',
      expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
    }).catch(err => console.warn('[UndoLog Error]:', err.message));

    await M.Room.findByIdAndDelete(room._id);

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Room Deleted', `${room.hallNo} (${room.buildingName})`,
      'data', 'warn', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'room-delete',
        entityId: room._id,
        entityType: 'Room',
        before: room.toObject()
      }
    );

    res.json({ ok: true, deleted: true });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// POST /rooms/:id/bookings — Pre-book a hall with collision check & audit logging
router.post('/rooms/:id/bookings', validate(S['POST /rooms/:id/bookings']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const room = await M.Room.findById(req.params.id);
    if (!room) return res.status(404).json({ error: 'Room / Hall not found' });

    const { title, organizer, date, startTime, endTime, notes } = req.body;
    if (!title || !title.trim()) {
      return res.status(400).json({ error: 'Event title is required.' });
    }
    if (!date) {
      return res.status(400).json({ error: 'Reservation date is required.' });
    }
    if (!startTime || !endTime) {
      return res.status(400).json({ error: 'Start and End times are required.' });
    }
    if (startTime >= endTime) {
      return res.status(400).json({ error: 'End time must be later than start time.' });
    }

    const bookingDateStr = typeof date === 'string' ? date.split('T')[0] : todayIST(date);

    // Check for collisions with existing confirmed bookings on the same date
    const collision = (room.bookings || []).find(b => {
      if (b.status === 'Cancelled') return false;
      const bDateStr = typeof b.date === 'string' ? b.date.split('T')[0] : todayIST(b.date);
      if (bDateStr !== bookingDateStr) return false;
      return startTime < b.endTime && endTime > b.startTime;
    });

    if (collision) {
      return res.status(400).json({
        error: `Schedule collision: "${collision.title}" is already booked from ${collision.startTime} to ${collision.endTime} on this date.`
      });
    }

    const bookingId = 'BK-' + Date.now().toString(36).toUpperCase();
    const newBooking = {
      bookingId,
      title: title.trim(),
      organizer: organizer?.trim() || req.user.name,
      date: new Date(date),
      startTime,
      endTime,
      status: 'Confirmed',
      notes: notes?.trim() || '',
      bookedBy: req.user.name,
      bookedAt: new Date()
    };

    if (!room.bookings) room.bookings = [];
    room.bookings.push(newBooking);
    await room.save();

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Hall Pre-Booked', `${room.hallNo} - "${newBooking.title}" on ${bookingDateStr} (${startTime}-${endTime})`,
      'data', 'info', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'hall-booking',
        entityId: room._id,
        entityType: 'Room',
        booking: newBooking
      }
    );

    res.status(201).json({ ok: true, data: newBooking });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// DELETE /rooms/:id/bookings/:bookingId — Cancel hall booking with audit log
router.delete('/rooms/:id/bookings/:bookingId', validate(S['DELETE /rooms/:id/bookings/:bookingId']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const room = await M.Room.findById(req.params.id);
    if (!room) return res.status(404).json({ error: 'Room / Hall not found' });

    const booking = (room.bookings || []).find(b => b.bookingId === req.params.bookingId);
    if (!booking) return res.status(404).json({ error: 'Booking not found' });

    booking.status = 'Cancelled';
    await room.save();

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Hall Booking Cancelled', `${room.hallNo} - "${booking.title}" (${booking.bookingId})`,
      'data', 'warn', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'hall-booking-cancel',
        entityId: room._id,
        entityType: 'Room',
        bookingId: req.params.bookingId
      }
    );

    res.json({ ok: true, cancelled: true });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// GET /rooms/:id/capacity-history — Capacity revision timeline
router.get('/rooms/:id/capacity-history', validate(S['GET /rooms/:id/capacity-history']), ttAccess.requireFullTimetableAccess('rooms', { allowPageRight: 'rooms' }), asyncHandler(async (req, res, next) => {
  try {
    const room = await M.Room.findById(req.params.id).select('hallNo name capacity capacityHistory').lean();
    if (!room) return res.status(404).json({ error: 'Room not found' });

    const history = (room.capacityHistory || []).sort(
      (a, b) => new Date(b.changedAt) - new Date(a.changedAt)
    );

    res.json({ ok: true, data: history });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// GET /rooms/:id/timetable-slots — All timetable slots assigned to room
router.get('/rooms/:id/timetable-slots', validate(S['GET /rooms/:id/timetable-slots']), ttAccess.requireFullTimetableAccess('rooms', { allowPageRight: 'rooms' }), asyncHandler(async (req, res, next) => {
  try {
    const room = await M.Room.findById(req.params.id).lean();
    if (!room) return res.status(404).json({ error: 'Room not found' });

    const templates = await M.SemesterTemplate.find({
      status: 'published',
      $or: [
        { 'grid.roomId': room._id },
        { 'grid.room': room.hallNo },
        { 'grid.room': room.name }
      ]
    }).populate('classId', 'name deptName code').lean();

    const slots = [];
    templates.forEach(tpl => {
      (tpl.grid || []).forEach(slot => {
        const matches = (slot.roomId && String(slot.roomId) === String(room._id)) ||
          (slot.room && (slot.room === room.hallNo || slot.room === room.name));
        if (matches) {
          slots.push({
            templateId: tpl._id,
            classId: tpl.classId?._id || tpl.classId,
            className: tpl.classId?.name || 'Class',
            day: slot.day,
            period: slot.period,
            subject: slot.subject,
            teacher: slot.teacher,
            isLab: slot.isLab,
            span: slot.span || 1
          });
        }
      });
    });

    res.json({ ok: true, data: slots });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ══════════════════════════════════════════════════════
//  CAMPUS FACILITIES: ROOM STATUS & MAINTENANCE
// ══════════════════════════════════════════════════════

// GET /rooms/:id/affected-slots — Preview slots affected by status change
router.get('/rooms/:id/affected-slots', validate(S['GET /rooms/:id/affected-slots']), ttAccess.requireFullTimetableAccess('rooms', { allowPageRight: 'rooms' }), asyncHandler(async (req, res, next) => {
  try {
    const room = await M.Room.findById(req.params.id).lean();
    if (!room) return res.status(404).json({ error: 'Room not found' });

    const templates = await M.SemesterTemplate.find({
      status: 'published',
      $or: [
        { 'grid.roomId': room._id },
        { 'grid.room': room.hallNo },
        { 'grid.room': room.name }
      ]
    }).populate('classId', 'name deptName code').lean();

    const affectedSlots = [];
    templates.forEach(tpl => {
      (tpl.grid || []).forEach(slot => {
        const matches = (slot.roomId && String(slot.roomId) === String(room._id)) ||
          (slot.room && (slot.room === room.hallNo || slot.room === room.name));
        if (matches) {
          affectedSlots.push({
            templateId: tpl._id,
            classId: tpl.classId?._id || tpl.classId,
            className: tpl.classId?.name || 'Class',
            day: slot.day,
            period: slot.period,
            subject: slot.subject,
            teacher: slot.teacher,
            isLab: slot.isLab,
            span: slot.span || 1
          });
        }
      });
    });

    res.json({ ok: true, count: affectedSlots.length, affectedSlots });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// PATCH /rooms/:id/status — Transition room status (e.g. Maintenance), record history & affected slots
router.patch('/rooms/:id/status', validate(S['PATCH /rooms/:id/status']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const { status, reason, alternativeRoomId } = req.body;
    const allowed = ['Available', 'Reserved', 'Maintenance', 'Temporarily Unavailable', 'Inactive'];
    if (!allowed.includes(status)) {
      return res.status(400).json({ error: `Invalid status. Allowed: ${allowed.join(', ')}` });
    }

    const room = await M.Room.findById(req.params.id);
    if (!room) return res.status(404).json({ error: 'Room not found' });

    const oldStatus = room.status;
    if (oldStatus === status) {
      return res.json({ ok: true, room, message: 'Status is already ' + status });
    }

    // Identify affected timetable slots
    const templates = await M.SemesterTemplate.find({
      status: 'published',
      $or: [
        { 'grid.roomId': room._id },
        { 'grid.room': room.hallNo },
        { 'grid.room': room.name }
      ]
    }).populate('classId', 'name deptName code').lean();

    const affectedSlots = [];
    templates.forEach(tpl => {
      (tpl.grid || []).forEach(slot => {
        const matches = (slot.roomId && String(slot.roomId) === String(room._id)) ||
          (slot.room && (slot.room === room.hallNo || slot.room === room.name));
        if (matches) {
          affectedSlots.push({
            templateId: tpl._id,
            classId: tpl.classId?._id || tpl.classId,
            className: tpl.classId?.name || 'Class',
            day: slot.day,
            period: slot.period,
            subject: slot.subject,
            teacher: slot.teacher,
            isLab: slot.isLab
          });
        }
      });
    });

    // If alternative room specified, assign it via Override records
    let altRoom = null;
    if (alternativeRoomId) {
      altRoom = await M.Room.findById(alternativeRoomId);
      if (!altRoom) return res.status(400).json({ error: 'Alternative room not found' });
      if (altRoom.status !== 'Available') {
        return res.status(400).json({ error: `Alternative room is currently ${altRoom.status}` });
      }

      const todayStr = await todayInInstitutionTz();
      const [tY, tM, tD] = todayStr.split('-').map(Number);
      const today = new Date(Date.UTC(tY, tM - 1, tD, 0, 0, 0, 0));
      for (const slot of affectedSlots) {
        await M.Override.create({
          date: today,
          classId: slot.classId,
          period: slot.period,
          type: 'room_change',
          originalSlot: { room: room.hallNo, roomId: room._id },
          newSlot: { room: altRoom.hallNo, roomId: altRoom._id },
          reason: reason || `Relocation due to ${room.hallNo} maintenance`,
          approvedBy: req.user.name
        });
      }
    }

    room.statusHistory.push({
      oldStatus,
      newStatus: status,
      changedBy: req.user.name,
      changedAt: new Date(),
      reason: reason || '',
      affectedSlots: affectedSlots.length
    });

    room.status = status;
    await room.save();

    let actionLabel = 'Room Status Changed';
    let severity = 'info';
    if (status === 'Maintenance') {
      actionLabel = 'Room Maintenance Started';
      severity = 'warn';
    } else if (oldStatus === 'Maintenance' && status === 'Available') {
      actionLabel = 'Room Maintenance Ended';
      severity = 'info';
    }

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      actionLabel, `${room.hallNo}: ${oldStatus} → ${status}`,
      'data', severity, req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'room-status',
        entityId: room._id,
        entityType: 'Room',
        before: { status: oldStatus },
        after: { status },
        reason: reason || '',
        affectedSlots: affectedSlots.length,
        alternativeRoom: altRoom ? altRoom.hallNo : null
      }
    );

    res.json({
      ok: true,
      room,
      affectedSlotsCount: affectedSlots.length,
      affectedSlots,
      alternativeRoom: altRoom ? { _id: altRoom._id, hallNo: altRoom.hallNo } : null
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// POST /rooms/:id/alternative — Explicit alternative room assignment
router.post('/rooms/:id/alternative', validate(S['POST /rooms/:id/alternative']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const { alternativeRoomId, reason, date } = req.body;
    if (!alternativeRoomId) {
      return res.status(400).json({ error: 'Alternative room ID is required.' });
    }

    const [room, altRoom] = await Promise.all([
      M.Room.findById(req.params.id),
      M.Room.findById(alternativeRoomId)
    ]);
    if (!room) return res.status(404).json({ error: 'Original room not found.' });
    if (!altRoom) return res.status(404).json({ error: 'Alternative room not found.' });

    if (String(room._id) === String(altRoom._id)) {
      return res.status(400).json({ error: 'Alternative room cannot be the same room.' });
    }
    if (altRoom.status !== 'Available') {
      return res.status(400).json({ error: `Alternative room is currently ${altRoom.status}.` });
    }

    const templates = await M.SemesterTemplate.find({
      status: 'published',
      $or: [
        { 'grid.roomId': room._id },
        { 'grid.room': room.hallNo },
        { 'grid.room': room.name }
      ]
    }).populate('classId', 'name deptName code').lean();

    const affectedSlots = [];
    templates.forEach(tpl => {
      (tpl.grid || []).forEach(slot => {
        const matches = (slot.roomId && String(slot.roomId) === String(room._id)) ||
          (slot.room && (slot.room === room.hallNo || slot.room === room.name));
        if (matches) {
          affectedSlots.push({
            templateId: tpl._id,
            classId: tpl.classId?._id || tpl.classId,
            period: slot.period,
            day: slot.day
          });
        }
      });
    });

    const targetDate = date ? new Date(date) : new Date();
    for (const slot of affectedSlots) {
      await M.Override.create({
        date: targetDate,
        classId: slot.classId,
        period: slot.period,
        type: 'room_change',
        originalSlot: { room: room.hallNo, roomId: room._id },
        newSlot: { room: altRoom.hallNo, roomId: altRoom._id },
        reason: reason || `Alternative room assigned for ${room.hallNo}`,
        approvedBy: req.user.name
      });
    }

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Room Alternative Assigned', `${room.hallNo} → ${altRoom.hallNo} (${affectedSlots.length} slots)`,
      'data', 'info', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'room-alternative',
        entityId: room._id,
        entityType: 'Room',
        before: { room: room.hallNo },
        after: { room: altRoom.hallNo },
        reason: reason || ''
      }
    );

    res.json({
      ok: true,
      message: `Assigned alternative room ${altRoom.hallNo} for ${affectedSlots.length} slot(s).`,
      count: affectedSlots.length,
      alternativeRoom: { _id: altRoom._id, hallNo: altRoom.hallNo, capacity: altRoom.capacity }
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ══════════════════════════════════════════════════════
//  CAMPUS FACILITIES: SMART BOARD REGISTRY
// ══════════════════════════════════════════════════════

// GET /boards — List registered smart boards (never expose API keys; strip IP/pairing for non-managers; B4/B5/L4)
router.get('/boards', validate(S['GET /boards']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'student') {
      return res.status(403).json({ error: 'Access denied: Students cannot list smart boards' });
    }
    const canViewInfra = canManage(req) || isInstPrivilegedReader(req) || Boolean(req.user.isHod || req.user.role === 'hod');
    const boards = await M.SmartBoard.find()
      .populate('buildingId')
      .populate({ path: 'roomId', populate: { path: 'buildingId' } })
      .sort({ boardName: 1 });

    const result = [];
    for (const b of boards) {
      const bObj = stripBoardSecrets(b.toObject());
      if (!canViewInfra) {
        delete bObj.pairingCode;
        delete bObj.pairingCodeExpiresAt;
        delete bObj.currentIp;
        delete bObj.ipHistory;
        delete bObj.telemetry;
      }
      result.push(bObj);
    }
    res.json(result);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// GET /boards/:id — Single board with assignment history (never expose API keys; B5/L4)
router.get('/boards/:id', validate(S['GET /boards/:id']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'student') {
      return res.status(403).json({ error: 'Access denied: Students cannot view smart board details' });
    }
    const canViewInfra = canManage(req) || isInstPrivilegedReader(req) || Boolean(req.user.isHod || req.user.role === 'hod');
    const board = await M.SmartBoard.findById(req.params.id)
      .populate('buildingId')
      .populate('roomId');
    if (!board) return res.status(404).json({ error: 'Smart board not found' });

    const bObj = stripBoardSecrets(board.toObject());
    if (!canViewInfra) {
      delete bObj.pairingCode;
      delete bObj.pairingCodeExpiresAt;
      delete bObj.currentIp;
      delete bObj.ipHistory;
      delete bObj.telemetry;
    }
    res.json({ ok: true, data: bObj, ...bObj });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// POST /boards — Register a new smart board with room assignment
router.post('/boards', authMiddleware, requireManager, validate(S['POST /boards']), boardHandshakeLimiter, asyncHandler(async (req, res, next) => {
  try {
    const { boardName, deviceId, buildingId, roomId, status, firmwareVersion } = req.body;
    if (!boardName || boardName.trim().length < 2) {
      return res.status(400).json({ error: 'Board name is required (minimum 2 characters).' });
    }

    let cleanDeviceId = (deviceId || '').trim().toUpperCase();
    let resolvedBuildingId = buildingId || undefined;
    let roomHallNo = '';
    let targetRoom = null;

    if (roomId) {
      targetRoom = await M.Room.findById(roomId);
      if (!targetRoom) return res.status(400).json({ error: 'Assigned room not found.' });
      if (targetRoom.deptId && !(await assertDeptScopeForEntity(req, res, targetRoom.deptId, targetRoom, 'room'))) {
        return;
      }

      // Check if room already has an active board
      const activeInRoom = await M.SmartBoard.findOne({
        roomId: targetRoom._id,
        status: { $nin: ['Inactive', 'Awaiting'] }
      }).lean();
      if (activeInRoom) {
        return res.status(400).json({
          error: `Room "${targetRoom.hallNo}" already has board "${activeInRoom.boardName}" assigned.`
        });
      }

      resolvedBuildingId = targetRoom.buildingId;
      roomHallNo = targetRoom.hallNo;
    }

    // Auto-generate Device ID if omitted using canonical institutional convention: TR-R{BlockCode}-{HallNo}
    if (!cleanDeviceId) {
      let blockCode = 'MB';
      if (resolvedBuildingId) {
        const bldg = await M.Block.findById(resolvedBuildingId).lean();
        if (bldg?.code) blockCode = bldg.code.toUpperCase().replace(/[^A-Z0-9]/g, '');
      }
      const hallClean = (roomHallNo || boardName.replace(/\b(display|smart\s*board|smart|board|screen|room|hall|kiosk|tv)\b/gi, '')).toUpperCase().replace(/[^A-Z0-9]/g, '') || '01';
      let candidateId = `TR-R${blockCode}-${hallClean}`;
      let suffix = 1;
      while (await M.SmartBoard.findOne({ deviceId: candidateId }).lean()) {
        suffix++;
        candidateId = `TR-R${blockCode}-${hallClean}-${String(suffix).padStart(2, '0')}`;
      }
      cleanDeviceId = candidateId;
    }

    if (!cleanDeviceId || cleanDeviceId.length < 3) {
      return res.status(400).json({ error: 'Device ID is required (minimum 3 characters).' });
    }

    const existing = await M.SmartBoard.findOne({ deviceId: cleanDeviceId }).lean();
    if (existing) {
      return res.status(400).json({ error: `Device ID "${cleanDeviceId}" is already registered.` });
    }

    const assignmentHistory = [];
    if (targetRoom) {
      assignmentHistory.push({
        roomId: targetRoom._id,
        roomHallNo: targetRoom.hallNo,
        assignedBy: req.user.name,
        assignedAt: new Date(),
        reason: 'Initial registration'
      });
    }

    const generatedApiKey = generateBoardApiKey();
    const board = await M.SmartBoard.create({
      boardName: boardName.trim(),
      deviceId: cleanDeviceId,
      buildingId: resolvedBuildingId,
      roomId: targetRoom ? targetRoom._id : undefined,
      lastRoomId: targetRoom ? targetRoom._id : null,
      status: status || 'Active',
      firmwareVersion: firmwareVersion?.trim() || '',
      boardApiKey: '',
      boardApiKeyHash: hashBoardApiKey(generatedApiKey),
      connectionStatus: 'Disconnected',
      registeredAt: new Date(),
      registeredBy: req.user.name,
      assignmentHistory
    });

    const sanitizedAfter = stripBoardSecrets(board.toObject());
    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Board Registered', `${board.boardName} (${board.deviceId})`,
      'data', 'info', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'board-create',
        entityId: board._id,
        entityType: 'SmartBoard',
        after: sanitizedAfter
      }
    );

    if (targetRoom) {
      await logAction(
        req.user.trackId || req.user._id, req.user.name, req.user.role,
        'Board Assigned to Room', `${board.boardName} → ${targetRoom.hallNo}`,
        'data', 'info', req.ip, req.user.sessionId,
        {
          module: 'facilities',
          subType: 'board-assign',
          entityId: board._id,
          entityType: 'SmartBoard',
          after: { roomId: targetRoom._id, roomHallNo: targetRoom.hallNo }
        }
      );
    }

    const createResp = { ...sanitizedAfter, boardApiKey: generatedApiKey };
    res.status(201).json({ ok: true, data: createResp, ...createResp });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// POST /boards/:id/token/regenerate — Rotate device secret key (Admin only)
router.post('/boards/:id/token/regenerate', authMiddleware, validate(S['POST /boards/:id/token/regenerate']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    if (!isSudoAdmin(req.user) && !(typeof isSudo === 'function' && isSudo(req))) {
      return res.status(403).json({ error: 'Access denied: Only Sudo Admin may rotate Smart Board management keys' });
    }
    const board = await M.SmartBoard.findById(req.params.id);
    if (!board) return res.status(404).json({ error: 'Smart board not found' });
    const newKey = generateBoardApiKey();
    board.boardApiKey = '';
    board.boardApiKeyHash = hashBoardApiKey(newKey);
    await board.save();

    try {
      const { pushContextToRoomBoards } = require('../services/board.socket');
      const targetRoomId = board.roomId || board.room;
      if (targetRoomId) pushContextToRoomBoards(targetRoomId).catch(() => {});
    } catch (e) {}

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Board API Key Rotated', `Regenerated authorization key for ${board.boardName} (${board.deviceId})`,
      'security', 'warn', req.ip, req.user.sessionId,
      { boardId: board._id, deviceId: board.deviceId }
    );

    res.json({ ok: true, boardApiKey: newKey, loginCode: newKey });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// PATCH & PUT /boards/:id/password — Update smart board login password / device key (Admin only)
const updateBoardPasswordHandler = asyncHandler(async (req, res, next) => {
  try {
    if (!isSudoAdmin(req.user) && !(typeof isSudo === 'function' && isSudo(req))) {
      return res.status(403).json({ error: 'Access denied: Only Sudo Admin may update Smart Board passwords' });
    }
    const board = await M.SmartBoard.findById(req.params.id);
    if (!board) return res.status(404).json({ error: 'Smart board not found' });

    const newPassword = String(req.body.loginCode || req.body.password || req.body.boardApiKey || '').trim();
    if (!/^\d{6}$/.test(newPassword)) {
      return res.status(400).json({ error: 'Board login code must be exactly 6 digits (0-9).' });
    }

    board.boardApiKey = '';
    board.boardApiKeyHash = hashBoardApiKey(newPassword);
    await board.save();

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Board Password Changed', `Updated login password for ${board.boardName} (${board.deviceId})`,
      'security', 'warn', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'board-password',
        boardId: board._id,
        deviceId: board.deviceId,
        boardName: board.boardName
      }
    );

    res.json({
      ok: true,
      message: `6-digit login code updated successfully for board ${board.deviceId}.`,
      data: {
        _id: board._id,
        deviceId: board.deviceId
      }
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
});

router.patch('/boards/:id/password', validate(S['PATCH /boards/:id/password']), requireManager, updateBoardPasswordHandler);
router.put('/boards/:id/password', validate(S['PUT /boards/:id/password']), requireManager, updateBoardPasswordHandler);

// GET /boards/:id/telemetry — Device network telemetry and IP history (Admin only)
router.get('/boards/:id/telemetry', validate(S['GET /boards/:id/telemetry']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const board = await M.SmartBoard.findById(req.params.id).lean();
    if (!board) return res.status(404).json({ error: 'Smart board not found' });
    if (!(await assertBoardRoomDeptScope(req, res, board, 'smart board'))) {
      return;
    }
    res.json({
      ok: true,
      deviceId: board.deviceId,
      boardName: board.boardName,
      connectionStatus: board.connectionStatus,
      currentIp: board.currentIp,
      ipType: board.ipType,
      networkStatus: board.networkStatus,
      lastConnectedAt: board.lastConnectedAt,
      lastSeenAt: board.lastSeenAt,
      lastHeartbeatAt: board.lastHeartbeatAt,
      ipHistory: board.ipHistory || [],
      telemetry: board.telemetry || {}
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// POST /boards/broadcast — Push timed campus/building/room notice or emergency alert to Smart Boards
router.post('/boards/broadcast', validate(S['POST /boards/broadcast']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const { scope = 'all', buildingId, roomId, label, message, category, emergency, active = true, durationMin = 10 } = req.body || {};
    if (!isInstPrivilegedReader(req)) {
      if (scope === 'all' || scope === 'building') {
        return res.status(403).json({ error: 'Forbidden: campus-wide or building-wide board broadcasts require institution-wide privilege.' });
      }
      if (roomId) {
        if (!(await assertBoardRoomDeptScope(req, res, { roomId }, 'room'))) return;
      } else {
        return res.status(403).json({ error: 'Forbidden: roomId within your department is required.' });
      }
    }
    if (active !== false && !String(message || '').trim()) {
      return res.status(400).json({ error: 'Broadcast message is required.' });
    }
    let roomIds = [];
    if (scope === 'building' && buildingId) {
      const rooms = await M.Room.find({ buildingId }).select('_id').lean();
      roomIds = rooms.map(r => String(r._id));
    }
    const result = pushScopedBoardBroadcast({
      scope,
      roomId: roomId || null,
      roomIds,
      label: label || (emergency ? 'URGENT ALERT' : 'Campus Notice'),
      message: String(message || '').trim(),
      category: category || (emergency ? 'alert' : 'announcement'),
      emergency: Boolean(emergency),
      active: active !== false,
      durationMin: Number(durationMin) || 10,
      senderName: req.user?.fullName || req.user?.name || req.user?.username || 'Admin',
      senderRole: req.user?.role || 'admin'
    });
    await logAction(
      req.user.trackId || req.user._id, req.user.name || req.user.fullName, req.user.role,
      active === false ? 'Board Broadcast Cleared' : 'Board Broadcast Sent',
      `${active === false ? 'Cleared' : 'Pushed'} broadcast (${scope}) to ${result.sentCount}/${result.targetedCount} boards`,
      'system', emergency ? 'warn' : 'info', req.ip, req.user.sessionId,
      { scope, buildingId, roomId, emergency: Boolean(emergency), sentCount: result.sentCount }
    );
    res.json({ ok: true, ...result });
  } catch (err) {
    return next(err);
  }
}));

// POST /boards/bulk-command — Bulk reload or resync across all online Smart Boards
router.post('/boards/bulk-command', validate(S['POST /boards/bulk-command']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    if (!isInstPrivilegedReader(req)) {
      return res.status(403).json({ error: 'Forbidden: bulk commands across Smart Boards require institution-wide privilege.' });
    }
    const { command, deviceIds } = req.body || {};
    const result = bulkCommandBoards(command, deviceIds);
    await logAction(
      req.user.trackId || req.user._id, req.user.name || req.user.fullName, req.user.role,
      'Board Bulk Command', `Dispatched bulk "${command}" to ${result.sentCount}/${result.targetedCount} online boards`,
      'system', 'info', req.ip, req.user.sessionId,
      { command, sentCount: result.sentCount, targetedCount: result.targetedCount }
    );
    res.json(result);
  } catch (err) {
    return next(err);
  }
}));

// POST /boards/:id/temp-code — Issue a temporary 6-digit login code valid for 10 minutes without changing permanent code
router.post('/boards/:id/temp-code', validate(S['POST /boards/:id/temp-code']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const board = await M.SmartBoard.findById(req.params.id);
    if (!board) return res.status(404).json({ error: 'Smart board not found' });
    if (!(await assertBoardRoomDeptScope(req, res, board, 'smart board'))) return;
    const ttlMin = Math.max(1, Math.min(60, Number(req.body?.ttlMin) || 10));
    const issued = issueTempBoardCode(board._id, ttlMin * 60 * 1000);
    await logAction(
      req.user.trackId || req.user._id, req.user.name || req.user.fullName, req.user.role,
      'Board Temp Login Code Issued', `Issued ${ttlMin}-min temporary 6-digit login code for ${board.boardName} (${board.deviceId})`,
      'security', 'info', req.ip, req.user.sessionId,
      { boardId: board._id, deviceId: board.deviceId, ttlMin }
    );
    res.json({ ok: true, boardId: String(board._id), deviceId: board.deviceId, tempCode: issued.code, expiresAt: issued.expiresAt, ttlMin });
  } catch (err) {
    return next(err);
  }
}));

// POST /boards/faculty-prompt — Teacher pushes a timed quick prompt to their active classroom Smart Board
router.post('/boards/faculty-prompt', validate(S['POST /boards/faculty-prompt']), authMiddleware, requireRole('teacher', 'hod', 'principal', 'admin', 'sudo'), asyncHandler(async (req, res, next) => {
  try {
    const { roomId, message, label, durationMin = 10, active = true } = req.body || {};
    let targetRoomId = roomId || null;
    if (!targetRoomId && typeof resolveTeacherCurrentSlotAndRoom === 'function') {
      try {
        const cur = await resolveTeacherCurrentSlotAndRoom(req.user);
        if (cur && cur.roomId) targetRoomId = String(cur.roomId);
      } catch (_) {}
    }
    if (!targetRoomId) {
      return res.status(400).json({ error: 'No active classroom detected for your current period. Select a room or try during a scheduled slot.' });
    }
    const result = pushScopedBoardBroadcast({
      scope: 'room',
      roomId: targetRoomId,
      label: label || 'Faculty Notice',
      message: String(message || '').trim(),
      category: 'announcement',
      emergency: false,
      active: active !== false,
      durationMin: Math.max(1, Math.min(60, Number(durationMin) || 10)),
      senderName: req.user?.fullName || req.user?.name || req.user?.username || 'Faculty',
      senderRole: req.user?.role || 'teacher'
    });
    res.json({ ok: true, roomId: targetRoomId, ...result });
  } catch (err) {
    return next(err);
  }
}));

// POST /boards/:id/command — Remote control command dispatch (Admin only)
router.post('/boards/:id/command', validate(S['POST /boards/:id/command']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const board = await M.SmartBoard.findById(req.params.id);
    if (!board) return res.status(404).json({ error: 'Smart board not found' });
    if (!(await assertBoardRoomDeptScope(req, res, board, 'smart board'))) {
      return;
    }
    const { command, payload } = req.body;
    if (!command) return res.status(400).json({ error: 'Command is required' });

    const result = await sendCommandToBoard(board.deviceId, command, payload);
    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Remote Command Dispatched', `Command "${command}" to ${board.boardName} (${board.deviceId})`,
      'system', 'info', req.ip, req.user.sessionId,
      { boardId: board._id, deviceId: board.deviceId, command, result }
    );

    res.json(result);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// POST /boards/pair — Pair an unlinked board to a room using 6-digit pairing code
router.post('/boards/pair', validate(S['POST /boards/pair']), requireManager, boardPairCodeLimiter, asyncHandler(async (req, res, next) => {
  try {
    const settingsMap = await getSettings(['models']);
    if (settingsMap?.models?.modelSmartBoards === false) {
      return res.status(403).json({ error: 'Smart Board feature is currently disabled by administrator.' });
    }
    const { code, roomId, reason } = req.body;
    if (!code || !String(code).trim()) {
      return res.status(400).json({ error: '6-digit pairing code is required.' });
    }
    if (!roomId) {
      return res.status(400).json({ error: 'Target Room ID is required.' });
    }

    const cleanCode = String(code).trim();
    const board = await M.SmartBoard.findOne({
      pairingCode: cleanCode,
      pairingCodeExpiresAt: { $gt: new Date() }
    });

    if (!board) {
      return res.status(400).json({ error: 'Invalid or expired 6-digit pairing code. Please verify the code displayed on the board screen.' });
    }
    if (board.status === 'Awaiting' || board.status === 'Disabled' || board.status === 'Inactive') {
      return res.status(403).json({ error: `Board is currently ${board.status} and cannot be paired yet.` });
    }

    const room = await M.Room.findById(roomId);
    if (!room) {
      return res.status(404).json({ error: 'Target room not found.' });
    }
    if (room.deptId && !(await assertDeptScopeForEntity(req, res, room.deptId, room, 'room'))) {
      return;
    }

    // Check if room already has active board
    const activeInRoom = await M.SmartBoard.findOne({
      _id: { $ne: board._id },
      roomId: room._id,
      status: { $nin: ['Inactive', 'Awaiting'] }
    }).lean();

    if (activeInRoom) {
      return res.status(400).json({
        error: `Room "${room.hallNo}" already has board "${activeInRoom.boardName}" assigned.`
      });
    }

    // Close previous assignment history entry if any
    if (board.assignmentHistory && board.assignmentHistory.length > 0) {
      const last = board.assignmentHistory[board.assignmentHistory.length - 1];
      if (last && !last.removedAt) {
        last.removedAt = new Date();
      }
    }

    // Link board
    board.roomId = room._id;
    board.lastRoomId = room._id;
    board.buildingId = room.buildingId;
    if (board.status === 'Awaiting') board.status = 'Active';
    board.pairingCode = '';
    board.pairingCodeExpiresAt = null;
    board.assignmentHistory.push({
      roomId: room._id,
      roomHallNo: room.hallNo,
      assignedBy: req.user.name,
      assignedAt: new Date(),
      reason: reason || 'Paired via 6-digit code'
    });

    await board.save();

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Smart Board Paired', `Board ${board.boardName} (${board.deviceId}) paired with Room ${room.hallNo}`,
      'facilities', 'info', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'board-pair',
        boardId: board._id,
        deviceId: board.deviceId,
        roomId: room._id,
        roomHallNo: room.hallNo
      }
    );

    res.json({
      ok: true,
      message: `Board "${board.boardName}" (${board.deviceId}) successfully paired with Room ${room.hallNo}`,
      board: stripBoardSecrets(board.toObject())
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// POST /boards/pair-by-code — Teacher pairing fallback restricted to teacher's current slot room (rate-limited)
router.post('/boards/pair-by-code', authMiddleware, validate(S['POST /boards/pair-by-code']), boardPairCodeLimiter, asyncHandler(async (req, res) => {
  const settingsMap = await getSettings(['models']);
  if (settingsMap?.models?.modelSmartBoards === false) {
    return res.status(403).json({ error: 'Smart Board feature is currently disabled by administrator.' });
  }

  if (!req.user || (req.user.role !== 'teacher' && !isAdminUser(req.user) && !isSudoAdmin(req.user))) {
    return res.status(403).json({ error: 'Only faculty and administrators can pair Smart Boards.' });
  }

  const { code, roomId: requestedRoomId, reason } = req.body;
  const cleanCode = String(code || '').trim();
  if (!cleanCode) {
    return res.status(400).json({ error: '6-digit pairing code is required.' });
  }

  const isManagerCaller = isSudoAdmin(req.user) || isAdminUser(req.user) || hasPageRight(req.user, 'rooms');
  let targetRoom = null;

  if (!isManagerCaller) {
    const cur = await resolveTeacherCurrentSlotAndRoom(req.user);
    if (!cur.ok || !cur.room) {
      return res.status(403).json({
        error: cur.reason === 'NO_CURRENT_SLOT'
          ? 'You can only pair a Smart Board during your currently active scheduled slot.'
          : 'Your current scheduled slot does not have an assigned room.',
        code: cur.reason || 'NO_CURRENT_SLOT'
      });
    }
    if (requestedRoomId && String(requestedRoomId) !== String(cur.room._id)) {
      return res.status(403).json({
        error: 'Access denied: Teachers can only pair a board to the room of their current slot.'
      });
    }
    targetRoom = await M.Room.findById(cur.room._id);
  } else if (requestedRoomId) {
    targetRoom = await M.Room.findById(requestedRoomId);
    if (!targetRoom) return res.status(404).json({ error: 'Target room not found.' });
    if (targetRoom.deptId && !(await assertDeptScopeForEntity(req, res, targetRoom.deptId, targetRoom, 'room'))) {
      return;
    }
  } else {
    const cur = await resolveTeacherCurrentSlotAndRoom(req.user);
    if (!cur.ok || !cur.room) {
      return res.status(400).json({ error: 'Target room or active scheduled slot is required.' });
    }
    targetRoom = await M.Room.findById(cur.room._id);
    if (targetRoom?.deptId && !(await assertDeptScopeForEntity(req, res, targetRoom.deptId, targetRoom, 'room'))) {
      return;
    }
  }

  if (!targetRoom) {
    return res.status(404).json({ error: 'Target room not found.' });
  }

  const board = await M.SmartBoard.findOne({
    pairingCode: cleanCode,
    pairingCodeExpiresAt: { $gt: new Date() }
  });
  if (!board) {
    return res.status(400).json({ error: 'Invalid or expired 6-digit pairing code.' });
  }
  if (board.status !== 'Active') {
    return res.status(403).json({ error: `Board is currently ${board.status} and cannot be paired.` });
  }

  const activeInRoom = await M.SmartBoard.findOne({
    _id: { $ne: board._id },
    roomId: targetRoom._id,
    status: { $nin: ['Inactive', 'Awaiting'] }
  }).lean();
  if (activeInRoom) {
    return res.status(400).json({
      error: `Room "${targetRoom.hallNo}" already has board "${activeInRoom.boardName}" assigned.`
    });
  }

  if (Array.isArray(board.assignmentHistory) && board.assignmentHistory.length > 0) {
    const last = board.assignmentHistory[board.assignmentHistory.length - 1];
    if (last && !last.removedAt) last.removedAt = new Date();
  }

  board.roomId = targetRoom._id;
  board.lastRoomId = targetRoom._id;
  board.buildingId = targetRoom.buildingId;
  board.pairingCode = '';
  board.pairingCodeExpiresAt = null;
  board.assignmentHistory.push({
    roomId: targetRoom._id,
    roomHallNo: targetRoom.hallNo,
    assignedBy: req.user.name || req.user.fullName || req.user.username,
    assignedAt: new Date(),
    reason: reason || 'Paired via teacher 6-digit code'
  });

  await board.save();
  pushContextToRoomBoards(targetRoom._id).catch(() => {});

  await logAction(
    req.user.trackId || req.user._id,
    req.user.name || req.user.fullName || req.user.username,
    req.user.role,
    'Smart Board Paired (Teacher)',
    `Board ${board.boardName} (${board.deviceId}) paired with Room ${targetRoom.hallNo}`,
    'facilities', 'info', req.ip, req.user.sessionId,
    {
      module: 'facilities',
      subType: 'board-pair-teacher',
      boardId: board._id,
      deviceId: board.deviceId,
      roomId: targetRoom._id,
      roomHallNo: targetRoom.hallNo
    }
  );

  return res.json({
    ok: true,
    message: `Board "${board.boardName}" (${board.deviceId}) paired with Room ${targetRoom.hallNo}`,
    board: stripBoardSecrets(board.toObject()),
    room: { id: targetRoom._id, hallNo: targetRoom.hallNo, name: targetRoom.name }
  });
}));

// POST /boards/show-session — Push an active Quick Pass or Scan Live session onto the room's online Smart Board
router.post('/boards/show-session', authMiddleware, validate(S['POST /boards/show-session']), asyncHandler(async (req, res) => {
  const settingsMap = await getSettings(['models']);
  if (settingsMap?.models?.modelSmartBoards === false) {
    return res.status(403).json({ error: 'Smart Board feature is currently disabled by administrator.' });
  }
  if (!req.user || (req.user.role !== 'teacher' && !isAdminUser(req.user) && !isSudoAdmin(req.user))) {
    return res.status(403).json({ error: 'Only teachers and administrators can push sessions to Smart Boards.' });
  }

  const { sessionType, sessionId, roomId: overrideRoomId } = req.body;
  const isQp = sessionType === 'quickpass';
  const idQueries = mongoose.isValidObjectId(sessionId)
    ? (isQp ? [{ _id: sessionId }, { sessionTrackId: sessionId }] : [{ _id: sessionId }, { trackId: sessionId }])
    : (isQp ? [{ sessionTrackId: sessionId }] : [{ trackId: sessionId }]);

  const session = isQp
    ? await M.QuickPassSession.findOne({ $or: idQueries })
    : await M.LiveSession.findOne({ $or: idQueries });

  if (!session) {
    return res.status(404).json({ error: 'Attendance session not found.' });
  }
  if (!isSudoAdmin(req.user) && !verifySessionOwner(session, req.user)) {
    return res.status(403).json({ error: 'You can only display your own attendance sessions on a Smart Board.' });
  }
  if (!session.active) {
    return res.status(400).json({ error: 'This attendance session is no longer active.' });
  }

  let targetRoomId = overrideRoomId || session.roomId || null;
  if (overrideRoomId) {
    const ovRoom = await M.Room.findById(overrideRoomId).lean();
    if (!ovRoom) return res.status(404).json({ error: 'Selected room not found.' });
    targetRoomId = ovRoom._id;
    session.roomId = ovRoom._id;
  }

  if (!targetRoomId) {
    return res.status(400).json({ error: 'No room is associated with this session. Please select or assign a room.' });
  }

  const roomBoards = await M.SmartBoard.find({ roomId: targetRoomId, status: 'Active' }).lean();
  if (!roomBoards || roomBoards.length === 0) {
    return res.status(404).json({ error: 'No active Smart Board is linked to this room.' });
  }

  const onlineBoard = roomBoards.find(b => {
    const sock = activeBoardSockets.get(String(b.deviceId || '').toUpperCase());
    return Boolean(sock && sock.ws && sock.ws.readyState === 1);
  });

  if (!onlineBoard) {
    return res.status(409).json({
      error: `Smart Board in this room (${roomBoards[0].deviceId}) is currently offline.`,
      code: 'BOARD_OFFLINE'
    });
  }

  session.showOnBoard = true;
  session.boardPushedAt = new Date();
  await session.save();

  if (!isQp && session.trackId) {
    await M.ScanLiveSession.updateOne(
      { sessionTrackId: session.trackId },
      { $set: { roomId: targetRoomId, showOnBoard: true, boardPushedAt: session.boardPushedAt } }
    ).catch(() => {});
  }

  await pushContextToRoomBoards(targetRoomId);

  const roomDoc = await M.Room.findById(targetRoomId).select('hallNo name').lean();
  await logAction(
    req.user.trackId || req.user._id,
    req.user.name || req.user.fullName || req.user.username,
    req.user.role,
    'Session Displayed on Smart Board',
    `${isQp ? 'Quick Pass' : 'Scan Live'} pushed to ${onlineBoard.boardName} (${onlineBoard.deviceId}) in ${roomDoc?.hallNo || targetRoomId}`,
    'attendance', 'info', req.ip, req.user.sessionId,
    { module: 'attendance', subType: 'board-show-session', sessionType, sessionId: session._id, roomId: targetRoomId, deviceId: onlineBoard.deviceId }
  );

  return res.json({
    ok: true,
    message: `Displayed on Smart Board ${onlineBoard.boardName} (${roomDoc?.hallNo || onlineBoard.deviceId}).`,
    roomId: targetRoomId,
    roomHallNo: roomDoc?.hallNo || '',
    deviceId: onlineBoard.deviceId,
    boardName: onlineBoard.boardName
  });
}));

// POST /boards/wake-up — Wake up (and re-link if in soft pairing mode via lastRoomId) the room board for teacher's current slot
router.post('/boards/wake-up', authMiddleware, validate(S['POST /boards/wake-up']), boardPairCodeLimiter, asyncHandler(async (req, res) => {
  const settingsMap = await getSettings(['models']);
  if (settingsMap?.models?.modelSmartBoards === false) {
    return res.status(403).json({ error: 'Smart Board feature is currently disabled by administrator.', code: 'BOARDS_DISABLED' });
  }
  if (!req.user || (req.user.role !== 'teacher' && !isAdminUser(req.user) && !isSudoAdmin(req.user))) {
    return res.status(403).json({ error: 'Only faculty and administrators can wake up a Smart Board.' });
  }

  const cur = await resolveTeacherCurrentSlotAndRoom(req.user);
  if (!cur.ok) {
    return res.status(404).json({
      error: cur.reason === 'NO_CURRENT_SLOT'
        ? 'No active class slot found in your schedule right now.'
        : (cur.reason === 'NO_ROOM_FOR_SLOT' ? 'Your current class slot does not have an assigned room.' : 'Teacher schedule profile not found.'),
      code: cur.reason || 'NO_CURRENT_SLOT',
      canPairByCode: false
    });
  }

  const targetRoom = cur.room;
  let board = await M.SmartBoard.findOne({ roomId: targetRoom._id, status: 'Active' });
  let relinkedFromLastRoom = false;

  if (!board) {
    board = await M.SmartBoard.findOne({
      roomId: null,
      lastRoomId: targetRoom._id,
      status: 'Active'
    });
    if (board) relinkedFromLastRoom = true;
  }

  if (!board) {
    return res.status(404).json({
      error: `No Smart Board is linked to Room ${targetRoom.hallNo}. Enter the 6-digit pairing code shown on the screen.`,
      code: 'NO_BOARD_FOR_ROOM',
      roomId: targetRoom._id,
      roomHallNo: targetRoom.hallNo,
      canPairByCode: true
    });
  }

  const sock = activeBoardSockets.get(String(board.deviceId || '').toUpperCase());
  if (!sock || !sock.ws || sock.ws.readyState !== 1) {
    return res.status(409).json({
      error: `Smart Board "${board.boardName}" (${board.deviceId}) in Room ${targetRoom.hallNo} is currently offline.`,
      code: 'BOARD_OFFLINE',
      deviceId: board.deviceId,
      roomId: targetRoom._id,
      roomHallNo: targetRoom.hallNo,
      canPairByCode: true
    });
  }

  if (relinkedFromLastRoom) {
    board.roomId = targetRoom._id;
    board.lastRoomId = targetRoom._id;
    board.buildingId = targetRoom.buildingId;
    board.pairingCode = '';
    board.pairingCodeExpiresAt = null;
    board.assignmentHistory = Array.isArray(board.assignmentHistory) ? board.assignmentHistory : [];
    board.assignmentHistory.push({
      roomId: targetRoom._id,
      roomHallNo: targetRoom.hallNo,
      assignedBy: req.user.name || req.user.fullName || req.user.username,
      assignedAt: new Date(),
      reason: 'Woken up from pairing mode via lastRoomId'
    });
    await board.save();
    sock.roomId = targetRoom._id;
  }

  await pushContextToRoomBoards(targetRoom._id);
  await sendCommandToBoard(board.deviceId, 'wake_up', {
    classId: cur.slot.classId,
    className: cur.slot.className,
    subjectName: cur.slot.subjectName,
    roomId: targetRoom._id,
    roomHallNo: targetRoom.hallNo,
    teacherName: req.user.fullName || req.user.name || ''
  });

  await logAction(
    req.user.trackId || req.user._id,
    req.user.name || req.user.fullName || req.user.username,
    req.user.role,
    'Smart Board Woken Up',
    `Board ${board.boardName} (${board.deviceId}) woken up for ${cur.slot.className} in ${targetRoom.hallNo}${relinkedFromLastRoom ? ' (re-linked via lastRoomId)' : ''}`,
    'facilities', 'info', req.ip, req.user.sessionId,
    { module: 'facilities', subType: 'board-wake-up', boardId: board._id, deviceId: board.deviceId, roomId: targetRoom._id, relinkedFromLastRoom }
  );

  return res.json({
    ok: true,
    relinked: relinkedFromLastRoom,
    message: `Smart Board "${board.boardName}" (${targetRoom.hallNo}) is now showing ${cur.slot.className} · ${cur.slot.subjectName}.`,
    board: { id: board._id, deviceId: board.deviceId, boardName: board.boardName },
    room: { id: targetRoom._id, hallNo: targetRoom.hallNo, name: targetRoom.name },
    slot: cur.slot
  });
}));

/**
 * Helper to unlink/unassign a smart board from its room cleanly,
 * close its assignmentHistory interval, notify connected sockets, and log audit trail.
 */
async function unlinkBoardFromRoom(board, actorUser, reason, req, opts = {}) {
  const oldRoomId = board.roomId || null;
  const oldBuildingId = board.buildingId || null;
  const oldRoom = oldRoomId
    ? await M.Room.findById(oldRoomId).select('hallNo name').lean()
    : null;

  if (Array.isArray(board.assignmentHistory) && board.assignmentHistory.length > 0) {
    const last = board.assignmentHistory[board.assignmentHistory.length - 1];
    if (last && !last.removedAt) {
      last.removedAt = new Date();
    }
  }

  board.lastRoomId = opts.hard ? null : (oldRoomId || board.lastRoomId || null);
  board.roomId = null;
  board.buildingId = opts.preserveBuildingId || null;
  board.pairingCode = '';
  board.pairingCodeExpiresAt = null;

  notifyBoardUnlinked(board.deviceId, oldRoomId);
  if (oldRoomId) {
    pushContextToRoomBoards(oldRoomId).catch(() => {});
  }

  const cleanReason = sanitizeToString(reason, '').trim().slice(0, 300);
  await logAction(
    actorUser.trackId || actorUser._id, actorUser.name, actorUser.role,
    'Board Unassigned',
    `${board.boardName} (${board.deviceId}) unassigned from ${oldRoom?.hallNo || 'room'}`,
    'data', 'warn', req.ip, actorUser.sessionId,
    {
      module: 'facilities',
      subType: 'board-unassign',
      entityId: board._id,
      entityType: 'SmartBoard',
      before: { roomId: oldRoomId, buildingId: oldBuildingId },
      after: { roomId: null, buildingId: board.buildingId },
      reason: cleanReason
    }
  );

  return { oldRoomId, oldRoom };
}

// PUT /boards/:id — Update board details, reassign room with assignment history
router.put('/boards/:id', validate(S['PUT /boards/:id']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const board = await M.SmartBoard.findById(req.params.id);
    if (!board) return res.status(404).json({ error: 'Smart board not found' });
    if (!(await assertBoardRoomDeptScope(req, res, board, 'smart board'))) {
      return;
    }

    const before = stripBoardSecrets(board.toObject());
    const { boardName, deviceId, buildingId, roomId, status, firmwareVersion, reason } = req.body;
    const hasRoomIdField = Object.prototype.hasOwnProperty.call(req.body || {}, 'roomId');

    if (hasRoomIdField && roomId) {
      const targetRoomDoc = await M.Room.findById(roomId);
      if (!targetRoomDoc) return res.status(400).json({ error: 'New assigned room not found.' });
      if (targetRoomDoc.deptId && !(await assertDeptScopeForEntity(req, res, targetRoomDoc.deptId, targetRoomDoc, 'target room'))) {
        return;
      }
    }

    if (boardName) board.boardName = boardName.trim();
    if (status) board.status = status;
    if (firmwareVersion !== undefined) board.firmwareVersion = firmwareVersion.trim();
    // Password/API key updates are restricted to dedicated Sudo-only routes (/boards/:id/password or /token/regenerate)

    if (deviceId) {
      const cleanDeviceId = deviceId.trim().toUpperCase();
      if (cleanDeviceId !== board.deviceId) {
        const existing = await M.SmartBoard.findOne({
          _id: { $ne: board._id },
          deviceId: cleanDeviceId
        }).lean();
        if (existing) {
          return res.status(400).json({ error: `Device ID "${cleanDeviceId}" is already registered.` });
        }
        board.deviceId = cleanDeviceId;
      }
    }

    // Room reassignment logic (only when roomId was explicitly included)
    const oldRoomIdStr = board.roomId ? String(board.roomId) : '';
    const newRoomIdStr = roomId ? String(roomId) : '';

    if (hasRoomIdField && oldRoomIdStr !== newRoomIdStr) {
      // Close previous active assignment
      if (board.assignmentHistory && board.assignmentHistory.length > 0) {
        const last = board.assignmentHistory[board.assignmentHistory.length - 1];
        if (last && !last.removedAt) {
          last.removedAt = new Date();
        }
      }

      if (newRoomIdStr) {
        const newRoom = await M.Room.findById(roomId);
        if (!newRoom) return res.status(400).json({ error: 'New assigned room not found.' });

        // Check if room already has active board
        const activeInRoom = await M.SmartBoard.findOne({
          _id: { $ne: board._id },
          roomId: newRoom._id,
          status: { $nin: ['Inactive', 'Awaiting'] }
        }).lean();
        if (activeInRoom) {
          return res.status(400).json({
            error: `Room "${newRoom.hallNo}" already has board "${activeInRoom.boardName}" assigned.`
          });
        }

        board.roomId = newRoom._id;
        board.lastRoomId = newRoom._id;
        board.buildingId = newRoom.buildingId;
        board.assignmentHistory.push({
          roomId: newRoom._id,
          roomHallNo: newRoom.hallNo,
          assignedBy: req.user.name,
          assignedAt: new Date(),
          reason: reason || 'Reassigned'
        });

        try {
          pushContextToRoomBoards(newRoom._id).catch(() => {});
          if (oldRoomIdStr && oldRoomIdStr !== String(newRoom._id)) {
            pushContextToRoomBoards(oldRoomIdStr).catch(() => {});
          }
        } catch (e) {}

        await logAction(
          req.user.trackId || req.user._id, req.user.name, req.user.role,
          'Board Assigned to Room', `${board.boardName} → ${newRoom.hallNo}`,
          'data', 'info', req.ip, req.user.sessionId,
          {
            module: 'facilities',
            subType: 'board-assign',
            entityId: board._id,
            entityType: 'SmartBoard',
            before: { roomId: before.roomId },
            after: { roomId: newRoom._id, roomHallNo: newRoom.hallNo },
            reason: reason || ''
          }
        );
      } else {
        // Unassigning board from room
        await unlinkBoardFromRoom(board, req.user, reason, req, { preserveBuildingId: buildingId || null });
      }
    } else if (buildingId && !newRoomIdStr && !oldRoomIdStr) {
      board.buildingId = buildingId;
    }

    await board.save();

    const afterSnap = stripBoardSecrets(board.toObject());

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Board Updated', `${board.boardName} (${board.deviceId})`,
      'data', 'info', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'board-update',
        entityId: board._id,
        entityType: 'SmartBoard',
        before,
        after: afterSnap
      }
    );

    const respObj = stripBoardSecrets(board.toObject());
    res.json({ ok: true, data: respObj, ...respObj });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// POST /boards/:id/unlink — Unlink/remove a smart board from its assigned room
router.post('/boards/:id/unlink', validate(S['POST /boards/:id/unlink']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const boardId = sanitizeToObjectId(req.params.id);
    if (!boardId) {
      return res.status(400).json({ error: 'Invalid smart board ID.' });
    }

    const board = await M.SmartBoard.findById(boardId);
    if (!board) return res.status(404).json({ error: 'Smart board not found' });
    if (!(await assertBoardRoomDeptScope(req, res, board, 'smart board'))) {
      return;
    }

    if (!board.roomId) {
      return res.status(400).json({ error: 'Smart board is not currently linked to any room.' });
    }

    const cleanReason = sanitizeToString(req.body?.reason, '').trim().slice(0, 300);
    const isHard = req.body?.soft === true ? false : (req.body?.hard !== false);
    const { oldRoom } = await unlinkBoardFromRoom(board, req.user, cleanReason, req, { hard: isHard });
    await board.save();

    const respObj = stripBoardSecrets(board.toObject());

    res.json({
      ok: true,
      message: `Smart board "${board.boardName}" (${board.deviceId}) removed from ${oldRoom?.hallNo || 'room'}.`,
      data: respObj,
      ...respObj
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// POST /boards/:id/disconnect — Soft disconnect board into pairing mode while preserving lastRoomId for Wake Up
router.post('/boards/:id/disconnect', validate(S['POST /boards/:id/disconnect']), requireManager, asyncHandler(async (req, res) => {
  const boardId = sanitizeToObjectId(req.params.id);
  if (!boardId) {
    return res.status(400).json({ error: 'Invalid smart board ID.' });
  }

  const board = await M.SmartBoard.findById(boardId);
  if (!board) return res.status(404).json({ error: 'Smart board not found' });
  if (!(await assertBoardRoomDeptScope(req, res, board, 'smart board'))) {
    return;
  }
  if (!board.roomId) {
    return res.status(400).json({ error: 'Smart board is not currently linked to any room.' });
  }

  const cleanReason = sanitizeToString(req.body?.reason, '').trim().slice(0, 300) || 'Soft disconnected to pairing mode';
  const { oldRoom } = await unlinkBoardFromRoom(board, req.user, cleanReason, req, { hard: false });
  await board.save();

  const respObj = stripBoardSecrets(board.toObject());
  return res.json({
    ok: true,
    message: `Smart board "${board.boardName}" (${board.deviceId}) disconnected from ${oldRoom?.hallNo || 'room'} into pairing mode.`,
    data: respObj,
    ...respObj
  });
}));

// PATCH /boards/:id/status — Toggle board status
router.patch('/boards/:id/status', validate(S['PATCH /boards/:id/status']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const { status } = req.body;
    const allowed = ['Active', 'Inactive', 'Maintenance', 'Disabled'];
    if (!allowed.includes(status)) {
      return res.status(400).json({ error: `Allowed statuses: ${allowed.join(', ')}` });
    }

    const board = await M.SmartBoard.findById(req.params.id);
    if (!board) return res.status(404).json({ error: 'Smart board not found' });
    if (!(await assertBoardRoomDeptScope(req, res, board, 'smart board'))) {
      return;
    }

    const oldStatus = board.status;
    board.status = status;
    await board.save();

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Board Status Changed', `${board.boardName}: ${oldStatus} → ${status}`,
      'data', status === 'Maintenance' ? 'warn' : 'info', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'board-status',
        entityId: board._id,
        entityType: 'SmartBoard',
        before: { status: oldStatus },
        after: { status }
      }
    );

    const statusResp = stripBoardSecrets(board.toObject());
    res.json({ ok: true, data: statusResp, ...statusResp });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// DELETE /boards/:id — Deregister smart board permanently
router.delete('/boards/:id', validate(S['DELETE /boards/:id']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const boardId = sanitizeToObjectId(req.params.id);
    if (!boardId) {
      return res.status(400).json({ error: 'Invalid smart board ID.' });
    }

    const board = await M.SmartBoard.findById(boardId);
    if (!board) return res.status(404).json({ error: 'Smart board not found' });
    if (!(await assertBoardRoomDeptScope(req, res, board, 'smart board'))) {
      return;
    }

    const oldRoomId = board.roomId || null;
    const cleanReason = sanitizeToString(req.body?.reason || req.query?.reason, '').trim().slice(0, 300);
    const beforeSnap = board.toObject();
    delete beforeSnap.boardApiKey;

    await M.SmartBoard.findByIdAndDelete(board._id);

    notifyBoardDeleted(board.deviceId, oldRoomId);
    if (oldRoomId) {
      pushContextToRoomBoards(oldRoomId).catch(() => {});
    }

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Board Deregistered', `${board.boardName} (${board.deviceId})`,
      'data', 'warn', req.ip, req.user.sessionId,
      {
        module: 'facilities',
        subType: 'board-delete',
        entityId: board._id,
        entityType: 'SmartBoard',
        before: beforeSnap,
        reason: cleanReason
      }
    );

    res.json({
      ok: true,
      message: `Smart board "${board.boardName}" (${board.deviceId}) deregistered permanently.`,
      deleted: true,
      data: { _id: board._id, deviceId: board.deviceId, deleted: true }
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ══════════════════════════════════════════════════════
//  CAMPUS FACILITIES: AUDIT LOG
// ══════════════════════════════════════════════════════

// GET /facility-logs — Query decrypted facility-specific audit events
router.get('/facility-logs', validate(S['GET /facility-logs']), asyncHandler(async (req, res, next) => {
  try {
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const filter = { module: 'facilities' };

    if (req.query.entityType && req.query.entityType !== 'all') {
      filter['details.entityType'] = sanitizeToString(req.query.entityType);
    }
    if (req.query.severity && req.query.severity !== 'all') {
      filter.severity = sanitizeToString(req.query.severity);
    }
    if (req.query.subType && req.query.subType !== 'all') {
      filter.subType = sanitizeToString(req.query.subType);
    }
    if (req.query.before) {
      filter.createdAt = { $lt: new Date(req.query.before) };
    }

    const [logs, total] = await Promise.all([
      M.Log.find(filter).sort({ createdAt: -1 }).limit(limit).lean(),
      M.Log.countDocuments({ module: 'facilities' })
    ]);

    // Decrypt encrypted payload to expose before/after diffs and reasons
    const enriched = logs.map(l => {
      let details = l.details || {};
      let changes = l.changes || null;

      if (l.encryptedPayload) {
        const payload = decryptLog(l.encryptedPayload);
        if (payload && typeof payload === 'object') {
          if (payload.details) details = payload.details;
          if (payload.changes) changes = payload.changes;
        }
      }

      return {
        _id: l._id,
        action: l.action,
        target: l.target,
        performedBy: l.performedBy,
        role: l.role,
        severity: l.severity,
        time: l.time || l.createdAt,
        createdAt: l.createdAt,
        entityType: details.entityType || l.targetType || 'Facility',
        entityId: details.entityId || null,
        subType: l.subType,
        before: details.before || (changes?.before) || null,
        after: details.after || (changes?.after) || null,
        reason: details.reason || '',
        affectedSlots: details.affectedSlots || 0,
        alternativeRoom: details.alternativeRoom || null
      };
    });

    res.json({ ok: true, data: enriched, total });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ── Layout presets (saved scheduling configurations) ──

const DEFAULT_PRESETS = [
  {
    name: 'First-year Core',
    description: 'Foundation curriculum with morning theory, afternoon practicals, and 5-day week.',
    workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
    defaultLabDuration: 3,
    defaultRoomType: 'Lecture Hall',
    timingSet: 'SET_1',
    preferredSubjects: ['Engineering Mathematics', 'Engineering Physics', 'Programming in C', 'Engineering Graphics']
  },
  {
    name: 'Second-year Core',
    description: 'Core departmental coursework with balanced mid-week lab sessions and tutorial blocks.',
    workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
    defaultLabDuration: 3,
    defaultRoomType: 'Lecture Hall',
    timingSet: 'SET_1',
    preferredSubjects: ['Data Structures', 'Digital Logic Design', 'Discrete Mathematics', 'Object Oriented Programming']
  },
  {
    name: 'Lab-heavy (Practical Focus)',
    description: 'Engineering layout configured with 3 extended laboratory afternoons per week.',
    workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
    defaultLabDuration: 3,
    defaultRoomType: 'Laboratory',
    timingSet: 'SET_1',
    preferredSubjects: ['Computer Networks Lab', 'DBMS Lab', 'Web Technology Lab']
  },
  {
    name: 'Engineering Dept Standard',
    description: 'Institutional engineering standard with 8 periods daily and staggered morning break.',
    workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
    defaultLabDuration: 3,
    defaultRoomType: 'Lecture Hall',
    timingSet: 'SET_1',
    preferredSubjects: []
  },
  {
    name: 'Mon–Fri Standard',
    description: '5-day working week, 8 academic periods daily with standard lunch interval.',
    workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
    defaultLabDuration: 2,
    defaultRoomType: 'Lecture Hall',
    timingSet: 'SET_1',
    preferredSubjects: []
  },
  {
    name: 'Mon–Sat Comprehensive',
    description: '6-day working week for intensive academic coverage or backlog recovery terms.',
    workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    defaultLabDuration: 3,
    defaultRoomType: 'Lecture Hall',
    timingSet: 'SET_1',
    preferredSubjects: []
  }
];

async function seedDefaultPresetsIfNeeded() {
  try {
    const count = await M.LayoutPreset.countDocuments();
    if (count === 0) {
      await M.LayoutPreset.insertMany(DEFAULT_PRESETS);
      invalidateTimetableMasterCache();
    }
  } catch (err) {
    console.error('Failed to seed default presets:', err.message);
  }
}

router.get('/layout-presets', validate(S['GET /layout-presets']), asyncHandler(async (req, res, next) => {
  try {
    await seedDefaultPresetsIfNeeded();
    res.json(await M.LayoutPreset.find().sort({ name: 1 }).lean());
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.post('/layout-presets/seed', validate(S['POST /layout-presets/seed']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    await M.LayoutPreset.deleteMany({});
    const inserted = await M.LayoutPreset.insertMany(DEFAULT_PRESETS);
    invalidateTimetableMasterCache();
    res.json({ ok: true, seededCount: inserted.length, presets: inserted });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.post('/layout-presets', validate(S['POST /layout-presets']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    const allowedPreset = ['name', 'description', 'timingSet', 'defaultLabDuration', 'workingDays', 'periods', 'days', 'timings', 'isDefault', 'active'];
    const data = {};
    for (const k of allowedPreset) {
      if (req.body && req.body[k] !== undefined) data[k] = req.body[k];
    }
    if (req.user && req.user.name) data.createdBy = req.user.name;
    const created = await M.LayoutPreset.create(data);
    invalidateTimetableMasterCache();
    res.status(201).json(created);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.post('/layout-presets/:id/apply', validate(S['POST /layout-presets/:id/apply']), requireManager, requireTimetableContentWrite, async (req, res) => {
  // Retired in plan task 1.6 (ENV-1, ENV-5, ENV-11).
  res.status(410).json({ error: "Applying a layout preset to a draft is not available yet: drafts live in workspaces. It returns with the workspace editor." });
});

router.put('/layout-presets/:id', validate(S['PUT /layout-presets/:id']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    const allowed = ['name', 'description', 'periods', 'days', 'timings', 'isDefault', 'active'];
    const safeData = {};
    for (const key of allowed) {
      if (req.body && req.body[key] !== undefined) safeData[key] = req.body[key];
    }
    const preset = await M.LayoutPreset.findByIdAndUpdate(req.params.id, safeData, { returnDocument: 'after' });
    if (!preset) return res.status(404).json({ error: 'Preset not found' });
    res.json(preset);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.delete('/layout-presets/:id', validate(S['DELETE /layout-presets/:id']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    await M.LayoutPreset.findByIdAndDelete(req.params.id);
    res.json({ deleted: true });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ── Semester templates (main draft / published document) ──

router.get('/semester-templates', validate(S['GET /semester-templates']), asyncHandler(async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.classId) filter.classId = sanitizeToObjectId(req.query.classId);
    if (req.query.status) filter.status = sanitizeToString(req.query.status);
    res.json(await M.SemesterTemplate.find(filter).sort({ updatedAt: -1 }).lean());
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.post('/semester-templates', validate(S['POST /semester-templates']), requireManager, requireTimetableContentWrite, async (req, res) => {
  // Retired in plan task 1.6 (ENV-1, ENV-5, ENV-11).
  res.status(410).json({ error: "Drafts are saved in the workspace now, not as semester templates. Use the Development matrix." });
});

router.get('/semester-templates/:id', validate(S['GET /semester-templates/:id']), asyncHandler(async (req, res, next) => {
  try {
    const doc = await M.SemesterTemplate.findById(req.params.id).lean();
    if (!doc) return res.status(404).json({ error: 'Template not found' });
    res.json(doc);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.put('/semester-templates/:id', validate(S['PUT /semester-templates/:id']), requireManager, requireTimetableContentWrite, async (req, res) => {
  // Retired in plan task 1.6 (ENV-1, ENV-5, ENV-11).
  res.status(410).json({ error: "Drafts are saved in the workspace now, not as semester templates. Use the Development matrix." });
});

// ── Timetable Publish Workflow Helpers (Item 8) ──

async function computePublishDiff(draftTemplate) {
  // Find current published template or fallback to active section timetable
  const currentPublished = await M.SemesterTemplate.findOne({
    classId: draftTemplate.classId,
    status: 'published',
    _id: { $ne: draftTemplate._id }
  }).lean();

  let prodGrid = [];
  if (currentPublished && Array.isArray(currentPublished.grid)) {
    prodGrid = currentPublished.grid;
  } else {
    const sec = await M.SectionTimetable.findOne({ classId: draftTemplate.classId }).lean();
    if (sec && sec.slots && typeof sec.slots === 'object') {
      prodGrid = Object.values(sec.slots).filter(Boolean);
    }
  }

  const prodMap = new Map();
  prodGrid.forEach(s => {
    if (!s || !s.day) return;
    const pNum = parseInt(String(s.period || '1').replace(/\D/g, ''), 10) || 1;
    prodMap.set(`${s.day}_${pNum}`, { ...s, period: pNum });
  });

  const draftGrid = draftTemplate.grid || [];
  const draftMap = new Map();
  draftGrid.forEach(s => {
    if (!s || !s.day) return;
    const pNum = parseInt(String(s.period || '1').replace(/\D/g, ''), 10) || 1;
    draftMap.set(`${s.day}_${pNum}`, { ...s, period: pNum });
  });

  const added = [];
  const removed = [];
  const modified = [];
  let unchangedCount = 0;
  const teacherStats = new Map();

  function bumpTeacher(name, kind) {
    const clean = String(name || '').trim();
    if (!clean || clean === 'Unassigned' || clean === 'TBA') return;
    if (!teacherStats.has(clean)) {
      teacherStats.set(clean, { total: 0, added: 0, removed: 0, modified: 0 });
    }
    const st = teacherStats.get(clean);
    st.total += 1;
    if (kind === 'added') st.added += 1;
    else if (kind === 'removed') st.removed += 1;
    else if (kind === 'modified') st.modified += 1;
  }

  // Detect added and modified slots
  draftMap.forEach((dSlot, key) => {
    if (!prodMap.has(key)) {
      added.push({
        day: dSlot.day,
        period: dSlot.period,
        subject: dSlot.subject || '',
        teacher: dSlot.teacher || '',
        room: dSlot.room || '',
        isLab: Boolean(dSlot.isLab),
        span: Number(dSlot.span || 1)
      });
      bumpTeacher(dSlot.teacher, 'added');
    } else {
      const pSlot = prodMap.get(key);
      const isDiff = (
        (dSlot.subject || '').trim() !== (pSlot.subject || '').trim() ||
        (dSlot.teacher || '').trim() !== (pSlot.teacher || '').trim() ||
        (dSlot.room || '').trim() !== (pSlot.room || '').trim() ||
        Boolean(dSlot.isLab) !== Boolean(pSlot.isLab) ||
        Number(dSlot.span || 1) !== Number(pSlot.span || 1)
      );

      if (isDiff) {
        const changes = [];
        if ((dSlot.subject || '').trim() !== (pSlot.subject || '').trim()) {
          changes.push({ field: 'subject', label: 'Subject', from: pSlot.subject || '—', to: dSlot.subject || '—' });
        }
        if ((dSlot.teacher || '').trim() !== (pSlot.teacher || '').trim()) {
          changes.push({ field: 'teacher', label: 'Faculty', from: pSlot.teacher || '—', to: dSlot.teacher || '—' });
        }
        if ((dSlot.room || '').trim() !== (pSlot.room || '').trim()) {
          changes.push({ field: 'room', label: 'Room', from: pSlot.room || '—', to: dSlot.room || '—' });
        }
        if (Boolean(dSlot.isLab) !== Boolean(pSlot.isLab)) {
          changes.push({ field: 'type', label: 'Type', from: pSlot.isLab ? 'Lab' : 'Theory', to: dSlot.isLab ? 'Lab' : 'Theory' });
        }
        if (Number(dSlot.span || 1) !== Number(pSlot.span || 1)) {
          changes.push({ field: 'span', label: 'Duration', from: `${pSlot.span || 1} Period(s)`, to: `${dSlot.span || 1} Period(s)` });
        }

        modified.push({
          day: dSlot.day,
          period: dSlot.period,
          before: {
            subject: pSlot.subject || '',
            teacher: pSlot.teacher || '',
            room: pSlot.room || '',
            isLab: Boolean(pSlot.isLab),
            span: Number(pSlot.span || 1)
          },
          after: {
            subject: dSlot.subject || '',
            teacher: dSlot.teacher || '',
            room: dSlot.room || '',
            isLab: Boolean(dSlot.isLab),
            span: Number(dSlot.span || 1)
          },
          changes
        });

        if (dSlot.teacher === pSlot.teacher) {
          bumpTeacher(dSlot.teacher, 'modified');
        } else {
          bumpTeacher(dSlot.teacher, 'added');
          bumpTeacher(pSlot.teacher, 'removed');
        }
      } else {
        unchangedCount += 1;
      }
    }
  });

  // Detect removed slots
  prodMap.forEach((pSlot, key) => {
    if (!draftMap.has(key)) {
      removed.push({
        day: pSlot.day,
        period: pSlot.period,
        subject: pSlot.subject || '',
        teacher: pSlot.teacher || '',
        room: pSlot.room || '',
        isLab: Boolean(pSlot.isLab),
        span: Number(pSlot.span || 1)
      });
      bumpTeacher(pSlot.teacher, 'removed');
    }
  });

  // Resolve affected teachers
  const teacherNames = Array.from(teacherStats.keys());
  const teacherDocs = teacherNames.length ? await M.Teacher.find({
    fullName: { $in: teacherNames }
  }).select('_id fullName trackId email employeeNo').lean() : [];
  const teacherDocMap = new Map();
  teacherDocs.forEach(t => teacherDocMap.set(t.fullName, t));

  const affectedTeachers = teacherNames.map(name => {
    const stats = teacherStats.get(name);
    const doc = teacherDocMap.get(name);
    return {
      name,
      teacherId: doc ? doc._id : null,
      trackId: doc ? doc.trackId : '',
      email: doc ? doc.email : '',
      totalChanges: stats.total,
      added: stats.added,
      removed: stats.removed,
      modified: stats.modified
    };
  });

  // Count enrolled students in target class
  const affectedStudentsCount = await M.Student.countDocuments({
    classId: draftTemplate.classId
  });

  const cls = await M.Class.findById(draftTemplate.classId).select('name deptName deptId').lean();

  return {
    className: cls ? cls.name : 'Unknown Class',
    classId: draftTemplate.classId,
    draftVersion: draftTemplate.version || 1,
    targetVersion: (draftTemplate.version || 1) + 1,
    stats: {
      affectedStudentsCount,
      affectedTeachersCount: affectedTeachers.length,
      totalDraftSlots: draftGrid.length,
      totalProdSlots: prodGrid.length,
      addedCount: added.length,
      removedCount: removed.length,
      modifiedCount: modified.length,
      unchangedCount
    },
    diff: {
      added,
      removed,
      modified
    },
    affectedTeachers
  };
}

const RETIRED_PUBLISH_MSG = 'Direct template publishing is retired. Use the workspace commit approval flow (/api/timetable/workspaces/:id/submit -> /api/timetable/commits/:trackId/approve -> /api/timetable/commits/:trackId/commit).';

router.get('/semester-templates/:id/publish-preview', authMiddleware, validate(S['GET /semester-templates/:id/publish-preview']), async (req, res) => {
  // Retired in plan task 9.4.
  res.status(410).json({ error: RETIRED_PUBLISH_MSG });
});

router.post('/semester-templates/:id/publish', authMiddleware, validate(S['POST /semester-templates/:id/publish']), async (req, res) => {
  // Retired in plan task 9.4.
  res.status(410).json({ error: RETIRED_PUBLISH_MSG });
});


// ── Week instances ──

router.post('/week-instances', validate(S['POST /week-instances']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    const allowedWeekFields = ['semesterTemplateId', 'weekStartDate', 'status', 'modifiedSlots'];
    const safeData = {};
    for (const f of allowedWeekFields) {
      if (req.body[f] !== undefined) safeData[f] = req.body[f];
    }
    res.status(201).json(await M.WeekInstance.create(safeData));
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ── Overrides (date-specific slot changes) ──

router.get('/overrides', validate(S['GET /overrides']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'student') {
      return res.status(403).json({ error: 'Access denied: Students cannot view timetable overrides' });
    }
    const filter = {};
    if (req.query.classId) filter.classId = sanitizeToObjectId(req.query.classId);
    if (!isInstPrivilegedReader(req)) {
      const deptClassIds = await getCallerDeptClassIds(req);
      if (filter.classId) {
        const match = deptClassIds.some(id => String(id) === String(filter.classId));
        if (!match && (req.user.deptId || req.user.deptCode)) {
          return res.status(403).json({ error: 'Access denied: Class is outside your department scope' });
        }
      } else if (req.user.deptId || req.user.deptCode) {
        filter.classId = { $in: deptClassIds };
      }
    }
    if (req.query.date) {
      const dateStr = sanitizeToString(req.query.date);
      if (dateStr) {
        const d = new Date(dateStr);
        if (!isNaN(d.getTime())) {
          const startOfDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0));
          const endOfDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999));
          filter.date = { $gte: startOfDay, $lte: endOfDay };
        }
      }
    }
    res.json(await M.Override.find(filter).sort({ date: 1 }).lean());
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.post('/overrides', validate(S['POST /overrides']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    const allowedOverrideFields = [
      'date', 'classId', 'period', 'periodNumber', 'type',
      'originalSlot', 'newSlot', 'reason', 'approvedBy', 'requestId',
      'source', 'status', 'assignedBy', 'originalTeacher', 'substituteTeacher'
    ];
    const safeData = {};
    for (const f of allowedOverrideFields) {
      if (req.body[f] !== undefined) safeData[f] = req.body[f];
    }
    const classDoc = await resolveClassAndCheckDept(req, res, safeData.classId);
    if (!classDoc) return;
    safeData.classId = classDoc._id;

    if (safeData.type === 'substitute') {
      const subTarget = {
        teacherId: safeData.newSlot?.teacherId || safeData.substituteTeacher?.teacherId || safeData.substituteTeacher?.id,
        trackId: safeData.newSlot?.teacherTrackId || safeData.substituteTeacher?.trackId,
        name: safeData.newSlot?.teacherName || safeData.newSlot?.teacher || safeData.substituteTeacher?.name
      };
      if (await isSelfSubstitution(req.user, subTarget)) {
        return res.status(403).json({ error: 'Access denied: cannot assign yourself as substitute.' });
      }
    }

    const override = await M.Override.create(safeData);
    await logAction(
      req.user.trackId, req.user.name, req.user.role,
      'Timetable Override Created',
      `${override.type || safeData.type} on ${override.date || safeData.date} period ${override.period || safeData.period}`,
      'data', 'info', req.ip, req.user.sessionId,
      { module: 'timetable', subType: 'entry-create' }
    );
    // Push context update to affected room's board(s)
    const roomId = override.newSlot?.roomId || override.originalSlot?.roomId;
    if (roomId) await forcePushRoomContext(roomId);
    res.status(201).json(override);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ── Version history ──

router.get('/versions', validate(S['GET /versions']), ttAccess.requireFullTimetableAccess('versions'), asyncHandler(async (req, res, next) => {
  try {
    const { classId, semesterTemplateId, type } = req.query;
    const filter = {};
    if (type) {
      filter.type = sanitizeToString(type);
    }
    if (semesterTemplateId) {
      filter.semesterTemplateId = sanitizeToObjectId(semesterTemplateId);
    } else if (classId) {
      const cId = sanitizeToObjectId(classId);
      const templates = await M.SemesterTemplate.find({ classId: cId }).select('_id').lean();
      const tIds = templates.map(t => t._id);
      filter.$or = [
        { semesterTemplateId: { $in: tIds } },
        { 'snapshot.classId': cId }
      ];
    }
    const versions = await M.TimetableVersion.find(filter).sort({ publishedAt: -1 }).limit(50).lean();

    // Enrich with class names
    const classIds = [...new Set(versions.map(v => v.snapshot?.classId).filter(Boolean))];
    const classes = await M.Class.find({ _id: { $in: classIds } }).select('_id name department').lean();
    const classMap = new Map(classes.map(c => [String(c._id), c.name]));
    const enriched = versions.map(v => ({
      ...v,
      className: classMap.get(String(v.snapshot?.classId)) || v.snapshot?.className || ''
    }));

    res.json(enriched);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.get('/versions/:semesterTemplateId', validate(S['GET /versions/:semesterTemplateId']), ttAccess.requireFullTimetableAccess('versions'), asyncHandler(async (req, res, next) => {
  try {
    res.json(await M.TimetableVersion.find({
      semesterTemplateId: req.params.semesterTemplateId
    }).sort({ publishedAt: -1 }).lean());
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.post('/versions/:id/restore', validate(S['POST /versions/:id/restore']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    let v = await M.TimetableVersion.findById(req.params.id).lean();
    let snapshot;
    let label;
    if (v) {
      const restoredGrid = v.snapshot?.grid || v.snapshot?.slots || [];
      snapshot = {
        ...v.snapshot,
        grid: restoredGrid,
        _id: undefined,
        status: 'draft',
        version: (v.snapshot?.version || 1) + 1,
        publishedAt: undefined
      };
      label = v.label || `v${v.version || 1}`;
    } else {
      const tmpl = await M.SemesterTemplate.findById(req.params.id).lean();
      if (!tmpl) return res.status(404).json({ error: 'Version or template not found' });
      snapshot = {
        ...tmpl,
        _id: undefined,
        status: 'draft',
        version: (tmpl.version || 1) + 1
      };
      label = tmpl.name || `v${tmpl.version || 1}`;
    }

    // Archive existing drafts for this class to ensure single clean active draft
    if (snapshot.classId) {
      await M.SemesterTemplate.updateMany(
        { classId: snapshot.classId, status: 'draft' },
        { $set: { status: 'archived' } }
      );
    }

    const restored = await M.SemesterTemplate.create(snapshot);
    await logAction(
      req.user.trackId, req.user.name, req.user.role,
      'Timetable Version Restored',
      `Restored version ${label} as new draft`,
      'data', 'info', req.ip, req.user.sessionId,
      { module: 'timetable', subType: 'action' }
    );
    res.status(201).json({ ok: true, restoredTo: 'Development', template: restored });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// ── Development & Production Versioning & HoD Verification ──

// ── Auto-Sync Class Assignments from Production Timetable Slots (Change 7) ──
async function syncClassAssignmentsFromSlots(classId, slots, reqUser) {
  if (!classId || !Array.isArray(slots) || !slots.length) return;
  try {
    const cId = sanitizeToObjectId(classId);
    const cls = await M.Class.findById(cId).lean();
    if (!cls) return;

    // Collect all distinct academic subjects and their assigned staff and hall from slots
    const assignmentMap = new Map();
    for (const slot of slots) {
      const subjectName = (slot.subject || slot.subjectName || '').trim();
      const teacherName = (slot.teacher || slot.teacherName || '').trim();
      const hallNo = (slot.room || slot.hallNo || cls.hallNo || '').trim();
      if (!subjectName) continue;

      const key = subjectName.toLowerCase();
      if (!assignmentMap.has(key)) {
        assignmentMap.set(key, {
          rawSubject: subjectName,
          subjectId: slot.subjectId || null,
          teacherName,
          teacherId: slot.teacherId || null,
          hallNo
        });
      }
    }

    if (!assignmentMap.size) return;

    const allSubjects = await M.Subject.find({
      $or: [
        { deptId: cls.deptId },
        { deptCode: cls.deptCode }
      ]
    }).lean();
    const allTeachers = await M.Teacher.find().select('_id fullName name username trackId').lean();

    let syncCount = 0;
    for (const item of assignmentMap.values()) {
      let subjDoc = null;
      if (item.subjectId) {
        subjDoc = allSubjects.find(s => String(s._id) === String(item.subjectId));
      }
      if (!subjDoc) {
        subjDoc = allSubjects.find(s =>
          (s.name && s.name.toLowerCase() === item.rawSubject.toLowerCase()) ||
          (s.code && item.rawSubject.toLowerCase().includes(s.code.toLowerCase())) ||
          (s.subjectCode && item.rawSubject.toLowerCase().includes(s.subjectCode.toLowerCase())) ||
          (s.shortName && item.rawSubject.toLowerCase().includes(s.shortName.toLowerCase()))
        );
      }
      if (!subjDoc) {
        subjDoc = await M.Subject.findOne({
          $or: [
            { name: new RegExp(`^${item.rawSubject.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
            { code: item.rawSubject.split(' ')[0] }
          ]
        }).lean();
      }

      let teacherDoc = null;
      if (item.teacherId) {
        teacherDoc = allTeachers.find(t => String(t._id) === String(item.teacherId));
      }
      if (!teacherDoc && item.teacherName) {
        teacherDoc = allTeachers.find(t => {
          const fn = (t.fullName || t.name || t.username || '').toLowerCase();
          return fn === item.teacherName.toLowerCase() || fn.includes(item.teacherName.toLowerCase());
        });
      }

      const resolvedSubjId = subjDoc ? String(subjDoc._id) : (item.subjectId ? String(item.subjectId) : null);
      const resolvedTeacherId = teacherDoc ? String(teacherDoc._id) : (item.teacherId ? String(item.teacherId) : 'unassigned');
      const resolvedTeacherName = teacherDoc ? (teacherDoc.fullName || teacherDoc.name || item.teacherName) : (item.teacherName || 'Faculty Member');

      if (resolvedSubjId) {
        await M.Assignment.findOneAndUpdate(
          { classId: String(cls._id), subjectId: resolvedSubjId },
          {
            classId: String(cls._id),
            className: cls.name,
            subjectId: resolvedSubjId,
            subjectName: subjDoc ? subjDoc.name : item.rawSubject,
            teacherId: resolvedTeacherId,
            teacherName: resolvedTeacherName,
            hallNo: item.hallNo || cls.hallNo || 'LH 101',
            deptName: cls.deptName || '',
            deptCode: cls.deptCode || '',
            remarks: 'Auto-synchronized from approved production timetable'
          },
          { upsert: true, returnDocument: 'after' }
        );
        syncCount++;
      }
    }

    if (syncCount > 0) {
      await logAction(
        reqUser?.trackId || reqUser?._id, reqUser?.name || 'System', reqUser?.role || 'admin',
        'Class Assignments Auto-Synchronized',
        `Synchronized ${syncCount} assignments for ${cls.name} from production timetable`,
        'data', 'info', undefined, reqUser?.sessionId,
        { module: 'timetable', subType: 'sync-assignments', classId: cls._id, count: syncCount }
      );
    }
  } catch (err) {
    console.warn('[syncClassAssignmentsFromSlots error]:', err.message);
  }
}

// ── Auto-sync combined class slots across participating sections ──

async function syncCombinedSlotsAcrossClasses(sourceClassId, sourceClassName, normalizedSlots, env = 'development', user = null) {
  // Pushes the source class's combined sessions into every member class as whole blocks.
  // Fixes over the old version:
  //  - continuation cells are no longer copied as separate 3-period roots (the lab spilled over),
  //  - a combined block replaces everything it covers in the member, not just its first period,
  //  - sessions the source moved, removed or un-combined are cleared from former members,
  //  - only sessions the source owns are sent, so members saving in turn do not swap ownership.
  try {
    const allClasses = await M.Class.find().lean();
    const classByName = new Map();
    const classById = new Map();
    allClasses.forEach(c => {
      if (c.name) classByName.set(c.name.trim().toLowerCase(), c);
      classById.set(String(c._id), c);
    });

    const sourceCls = classById.get(String(sourceClassId)) || { name: sourceClassName, _id: sourceClassId };
    const sourceName = sourceCls.name || sourceClassName;
    const sourceBlocks = TTBlocks.blocksOf(normalizedSlots || []);

    // Members now, plus classes that still hold a copy from an earlier save.
    const targetIds = new Set();
    TTBlocks.combinedPartners(sourceBlocks, sourceName, sourceClassId).forEach(n => {
      const c = classByName.get(String(n).trim().toLowerCase());
      if (c && String(c._id) !== String(sourceClassId)) targetIds.add(String(c._id));
    });
    const holderQuery = {
      classId: { $ne: sourceClassId },
      $or: [{ 'grid.primaryClassId': sourceClassId }, { 'grid.primaryClassName': sourceName }]
    };
    if (env === 'production') {
      (await M.SemesterTemplate.find({ ...holderQuery, status: 'published' }).select('classId').lean())
        .forEach(t => targetIds.add(String(t.classId)));
      (await M.SectionTimetable.find({ classId: { $ne: sourceClassId } }).select('classId slots').lean())
        .forEach(st => {
          const holds = Object.values(st.slots || {}).some(x => x && (
            (x.primaryClassId && String(x.primaryClassId) === String(sourceClassId))
            || (x.primaryClassName && x.primaryClassName === sourceName)));
          if (holds) targetIds.add(String(st.classId));
        });
    } else {
      (await M.SemesterTemplate.find({ ...holderQuery, status: 'draft' }).select('classId').lean())
        .forEach(t => targetIds.add(String(t.classId)));
    }

    for (const targetClassId of targetIds) {
      const targetCls = classById.get(targetClassId);
      if (!targetCls) continue;
      const tCId = sanitizeToObjectId(targetClassId);
      const incoming = TTBlocks.combinedBlocksFor(sourceBlocks, sourceName, sourceClassId, targetCls.name);

      if (env === 'production') {
        // Direct production combined writes are retired (ENV-2, ENV-5).
        // Combined synchronization for Production is handled exclusively by Stage 3 of the Deploy Pipeline.
        continue;
      } else {
        const draftTmpl = await M.SemesterTemplate.findOne({ classId: tCId, status: 'draft' });
        if (draftTmpl) {
          draftTmpl.grid = TTBlocks.toCells(TTBlocks.applyCombined(draftTmpl.grid || [], incoming, sourceName, sourceClassId).blocks);
          await draftTmpl.save();
        } else if (incoming.length) {
          await M.SemesterTemplate.create({
            classId: tCId,
            status: 'draft',
            version: 1,
            versionName: 'Draft v1 (Combined)',
            grid: TTBlocks.toCells(incoming)
          });
        }
      }
    }
  } catch (err) {
    console.warn('[syncCombinedSlotsAcrossClasses error]:', err.message);
  }
}

router.post('/save-development', validate(S['POST /save-development']), requireManager, async (req, res) => {
  // Retired in plan task 1.6 (ENV-1, ENV-5, ENV-11).
  res.status(410).json({ error: "Drafts are saved in the workspace now, not as semester templates. Use the Development matrix." });
});

router.post('/save-production', validate(S['POST /save-production']), requireManager, asyncHandler(async (req, res) => {
  // Retired in Phase 11 Task 11.5 per Rules ENV-2, ENV-5
  return res.status(410).json({
    error: 'Direct production saves via /save-production are retired; changes must go through Development and the Deploy pipeline or force-edit (Rules ENV-2, ENV-5)'
  });
}));

const RETIRED_VERIFICATION_MSG = 'Legacy timetable verification requests are retired. Use the workspace commit approval flow (/api/timetable/workspaces/:id/submit -> /api/timetable/commits/:trackId/approve -> /api/timetable/commits/:trackId/commit).';

router.post('/verification-requests', authMiddleware, validate(S['POST /verification-requests']), async (req, res) => {
  // Retired in plan task 9.4.
  res.status(410).json({ error: RETIRED_VERIFICATION_MSG });
});

router.get('/verification-requests', authMiddleware, validate(S['GET /verification-requests']), async (req, res) => {
  // Retired in plan task 9.4.
  res.status(410).json({ error: RETIRED_VERIFICATION_MSG });
});

router.get('/verification-requests/:id/details', authMiddleware, validate(S['GET /verification-requests/:id/details']), async (req, res) => {
  // Retired in plan task 9.4.
  res.status(410).json({ error: RETIRED_VERIFICATION_MSG });
});

router.post('/verification-requests/:id/review', authMiddleware, validate(S['POST /verification-requests/:id/review']), async (req, res) => {
  // Retired in plan task 9.4.
  res.status(410).json({ error: RETIRED_VERIFICATION_MSG });
});

router.post('/verification-requests/:id/publish-all', authMiddleware, validate(S['POST /verification-requests/:id/publish-all']), async (req, res) => {
  // Retired in plan task 9.4.
  res.status(410).json({ error: RETIRED_VERIFICATION_MSG });
});

router.post('/verification-requests/:id/withdraw', authMiddleware, validate(S['POST /verification-requests/:id/withdraw']), async (req, res) => {
  // Retired in plan task 9.4.
  res.status(410).json({ error: RETIRED_VERIFICATION_MSG });
});

router.patch('/verification-requests/:id', authMiddleware, validate(S['PATCH /verification-requests/:id']), async (req, res) => {
  // Retired in plan task 9.4.
  res.status(410).json({ error: RETIRED_VERIFICATION_MSG });
});

router.post('/verification-requests/:id/reopen-edit', authMiddleware, validate(S['POST /verification-requests/:id/reopen-edit']), async (req, res) => {
  // Retired in plan task 9.4.
  res.status(410).json({ error: RETIRED_VERIFICATION_MSG });
});

router.get('/faculty-schedule', validate(S['GET /faculty-schedule']), requireDevAccess, ttAccess.requireFullTimetableAccess('faculty'), asyncHandler(async (req, res, next) => {
  try {
    const { teacherName } = req.query;
    if (!teacherName) return res.status(400).json({ error: 'teacherName is required' });
    const env = sanitizeToString(req.query.env || 'production').toLowerCase();

    const regex = new RegExp(`^${escapeRegex(teacherName)}$`, 'i');
    const sectionTimetables = await getSlotSource(env, null, null, req);
    const facultySlots = [];

    sectionTimetables.forEach(st => {
      const clsName = st.className || 'General';
      const slots = st.slots || {};
      Object.values(slots).forEach(slot => {
        if (slot && slot.teacher && regex.test(slot.teacher.trim())) {
          facultySlots.push({
            ...slot,
            section: clsName,
            classId: st.classId,
            timingSetCode: slot.timingSetCode || st.timingSetCode || 'SET_1',
            _source: st._source || env
          });
        }
      });
    });

// F17: Legacy M.Timetable retired; SectionTimetable Head is single source of truth

    res.json({ ok: true, teacherName, env, slots: facultySlots });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// ── Teacher Schedule & Timetable Endpoints ──

router.get('/class-notice', authMiddleware, validate(S['GET /class-notice']), asyncHandler(async (req, res, next) => {
  try {
    const classId = req.query.classId ? sanitizeToObjectId(req.query.classId) : null;
    if (!classId) return res.json({ ok: true, notice: null, notices: [] });
    const dateKey = req.query.date ? sanitizeToString(req.query.date) : null;
    const resolved = await getTimetable(classId, dateKey);
    const notice = resolved?.notice || null;
    res.json({ ok: true, notice, notices: notice ? [notice] : [] });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.get('/my-timetable', authMiddleware, validate(S['GET /my-timetable']), asyncHandler(async (req, res, next) => {
  try {
    if (!['teacher', 'admin'].includes(req.user?.role)) {
      return res.status(403).json({ error: 'Access denied. Teacher or admin role required.' });
    }
    const isSudo = isSudoAdmin(req.user);
    const targetTrackId = req.query.teacherTrackId ? sanitizeToString(req.query.teacherTrackId) : null;
    const targetTeacherId = req.query.teacherId ? sanitizeToString(req.query.teacherId) : null;

    const callerIdn = await getTeacherIdentity(req.user, null);
    if (!callerIdn && !isSudo) {
      return res.status(404).json({ error: 'Teacher record not found for the specified identity.' });
    }

    // A teacher sees only their own week and load (VIEW-4). Asking for another teacher's week returns 403.
    if (!isSudo && callerIdn) {
      if (targetTrackId && targetTrackId !== callerIdn.trackId) {
        return res.status(403).json({ error: 'Access denied. You may only view your own schedule.' });
      }
      if (targetTeacherId && String(targetTeacherId) !== String(callerIdn._id)) {
        return res.status(403).json({ error: 'Access denied. You may only view your own schedule.' });
      }
    }

    const trackIdOverride = isSudo && targetTrackId ? targetTrackId : null;
    const idn = trackIdOverride ? await getTeacherIdentity(req.user, trackIdOverride) : callerIdn;
    if (!idn) {
      return res.status(404).json({ error: 'Teacher record not found for the specified identity.' });
    }

    const [template, myChanges] = await Promise.all([
      buildWeeklyTemplate(idn),
      getTeacherCommitChanges(idn).catch(() => ({ hasChanges: false, commitTrackIds: [], effectiveDateKeys: [], beforeWeek: [], afterWeek: [], changes: [] }))
    ]);

    // Calculate workload, prep load and total load against limits (TCH-2)
    let loadData = null;
    try {
      const loadCalc = computeTeacherLoad(idn._id || idn.trackId, template.slots || [], {});
      let limits = null;
      try {
        if (M.Teacher && typeof M.Teacher.findById === 'function') {
          const teacherDoc = await M.Teacher.findById(idn._id).lean();
          if (teacherDoc) {
            limits = await getTeacherAllowedLoad(teacherDoc);
          }
        }
      } catch (_) {
        limits = null;
      }
      loadData = {
        workload: loadCalc.workload,
        prepLoad: loadCalc.prepLoad,
        totalLoad: loadCalc.totalLoad,
        limits
      };
    } catch (_) {}

    res.json({
      ok: true,
      data: {
        teacher: { name: idn.fullName, trackId: idn.trackId, _id: idn._id },
        timingSets: template.timingSets,
        slots: template.slots,
        notices: template.notices || [],
        load: loadData,
        changes: myChanges
      }
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.get('/my-schedule', authMiddleware, validate(S['GET /my-schedule']), asyncHandler(async (req, res, next) => {
  try {
    if (!['teacher', 'admin'].includes(req.user?.role)) {
      return res.status(403).json({ error: 'Access denied. Teacher or admin role required.' });
    }
    const isSudo = isSudoAdmin(req.user);
    const targetTrackId = req.query.teacherTrackId ? sanitizeToString(req.query.teacherTrackId) : null;
    const targetTeacherId = req.query.teacherId ? sanitizeToString(req.query.teacherId) : null;

    const callerIdn = await getTeacherIdentity(req.user, null);
    if (!callerIdn && !isSudo) {
      return res.status(404).json({ error: 'Teacher record not found for the specified identity.' });
    }

    // A teacher sees only their own week and load (VIEW-4). Asking for another teacher's week returns 403.
    if (!isSudo && callerIdn) {
      if (targetTrackId && targetTrackId !== callerIdn.trackId) {
        return res.status(403).json({ error: 'Access denied. You may only view your own schedule.' });
      }
      if (targetTeacherId && String(targetTeacherId) !== String(callerIdn._id)) {
        return res.status(403).json({ error: 'Access denied. You may only view your own schedule.' });
      }
    }

    const trackIdOverride = isSudo && targetTrackId ? targetTrackId : null;
    const idn = trackIdOverride ? await getTeacherIdentity(req.user, trackIdOverride) : callerIdn;
    if (!idn) {
      return res.status(404).json({ error: 'Teacher record not found for the specified identity.' });
    }

    const todayStr = await todayInInstitutionTz();
    const fromStr = sanitizeToString(req.query.from || todayStr);
    const toStr = sanitizeToString(req.query.to || fromStr);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromStr) || !/^\d{4}-\d{2}-\d{2}$/.test(toStr)) {
      return res.status(400).json({ error: 'Invalid date format. Expected YYYY-MM-DD.' });
    }

    const [days, notices, myChanges] = await Promise.all([
      resolveTeacherRange(idn, fromStr, toStr),
      getTeacherActiveNotices(idn).catch(() => []),
      getTeacherCommitChanges(idn).catch(() => ({ hasChanges: false, commitTrackIds: [], effectiveDateKeys: [], beforeWeek: [], afterWeek: [], changes: [] }))
    ]);
    res.json({
      ok: true,
      data: {
        teacher: { name: idn.fullName, trackId: idn.trackId },
        from: fromStr,
        to: toStr,
        days,
        notices,
        changes: myChanges
      }
    });
  } catch (err) {
    if (err.message && (err.message.includes('Invalid date') || err.message.includes('limit of 14 days'))) {
      return next(err);
    }
    return next(err);
  }
}));

// (Saturday Planner routes mounted above /:id wildcard route; F3)

router.get('/free-room-slots', validate(S['GET /free-room-slots']), requireDevAccess, ttAccess.requireFullTimetableAccess('free-rooms', { allowPageRight: 'rooms' }), asyncHandler(async (req, res, next) => {
  try {
    const { roomName, timingSetCode, span } = req.query;
    const env = sanitizeToString(req.query.env || 'production').toLowerCase() === 'development'
      ? 'development'
      : 'production';
    const deptId = req.query.deptId ? sanitizeToObjectId(req.query.deptId) : null;

    const result = await findFreeRoomSlotsByClock({
      env,
      deptId,
      roomName,
      timingSetCode,
      span
    }, {
      loadSlotSource: (effectiveEnv) => getSlotSource(effectiveEnv, null, deptId, req)
    });

    res.json(result);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ── Substitution requests ──

router.get('/substitutions', validate(S['GET /substitutions']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'student') {
      return res.status(403).json({ error: 'Access denied: Students cannot view faculty substitution requests' });
    }
    const includeCancelled = String(req.query.includeCancelled || '').toLowerCase() === 'true';
    const filter = includeCancelled ? {} : { status: { $ne: 'cancelled' } };
    if (!isInstPrivilegedReader(req) && (req.user.deptId || req.user.deptCode)) {
      const deptClassIds = await getCallerDeptClassIds(req);
      filter.$or = [
        ...(req.user.deptId ? [{ deptId: req.user.deptId }] : []),
        ...(deptClassIds.length ? [{ classId: { $in: deptClassIds } }] : []),
        ...(req.user._id ? [{ teacherId: req.user._id }, { proposedTeacherId: req.user._id }] : [])
      ];
    }
    res.json(await M.SubstitutionRequest.find(filter).sort({ createdAt: -1 }).lean());
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.post('/substitutions', authMiddleware, validate(S['POST /substitutions']), asyncHandler(async (req, res, next) => {
  try {
    if (isTimetableWriteForbidden(req)) {
      return res.status(403).json({
        error: 'Admins and Principal have read-only access to timetable content (Rule ROLE-2)'
      });
    }
    if (req.user.role !== 'teacher' && !canManage(req)) {
      return res.status(403).json({ error: 'Access denied: Faculty or Timetable Coordinator role required' });
    }
    const allowedFields = ['classId', 'className', 'subjectId', 'subjectName', 'date', 'period', 'periodNumber', 'slot', 'reason', 'proposedTeacherId', 'proposedTeacherName', 'day', 'deptId'];
    const safePayload = {};
    for (const key of allowedFields) {
      if (req.body[key] !== undefined) safePayload[key] = req.body[key];
    }
    const sub = await M.SubstitutionRequest.create({
      ...safePayload,
      status: 'pending',
      teacherId: req.user._id,
      teacherName: req.user.name || req.user.fullName
    });
    res.status(201).json(sub);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.put('/substitutions/:id/:decision', validate(S['PUT /substitutions/:id/:decision']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    if (!['approve', 'reject'].includes(req.params.decision)) {
      return res.status(400).json({ error: 'Invalid decision — must be approve or reject' });
    }
    const existingSub = await M.SubstitutionRequest.findById(req.params.id).lean();
    if (!existingSub) return res.status(404).json({ error: 'Substitution request not found' });

    let subDeptId = existingSub.deptId || null;
    let subDeptObj = existingSub;
    if (!subDeptId && existingSub.classId) {
      const cls = await M.Class.findById(existingSub.classId).select('deptId deptCode deptName').lean();
      if (cls) {
        subDeptId = cls.deptId || null;
        subDeptObj = cls;
      }
    }
    if (!(await assertDeptScopeForEntity(req, res, subDeptId, subDeptObj, 'substitution request'))) {
      return;
    }

    const sub = await M.SubstitutionRequest.findByIdAndUpdate(
      req.params.id,
      {
        status: req.params.decision === 'approve' ? 'approved' : 'rejected',
        approvedBy: req.user.name
      },
      { returnDocument: 'after' }
    );
    if (!sub) return res.status(404).json({ error: 'Substitution request not found' });
    const nextLogTrackId = await getNextLogTrackId();
    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      `Substitution ${req.params.decision === 'approve' ? 'Approved' : 'Rejected'}`,
      `Request ${req.params.id} by ${sub.teacherName}`,
      'data', 'info', req.ip, req.user.sessionId,
      { module: 'timetable', subType: 'action', trackId: nextLogTrackId }
    );
    res.json(sub);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ── Exports ──

router.get('/exports/:type', validate(S['GET /exports/:type']), requireManager, requireDevAccess, ttAccess.requireFullTimetableAccess('export'), asyncHandler(async (req, res, next) => {
  try {
    const { type } = req.params;
    const { classId } = req.query;
    const env = sanitizeToString(req.query.env || 'production').toLowerCase();
    const deptId = req.query.deptId ? sanitizeToObjectId(req.query.deptId) : null;
    const slotSources = await getSlotSource(env, classId ? sanitizeToObjectId(classId) : null, deptId, req);
    let rows = [];

    if (type === 'workload') {
      const map = new Map();
      slotSources.forEach(st => {
        Object.values(st.slots || {}).forEach(slot => {
          if (!slot || !slot.teacher) return;
          const current = map.get(slot.teacher) || { teacher: slot.teacher, theory: 0, lab: 0, total: 0 };
          const span = Number(slot.span || 1);
          if (slot.isLab) current.lab += span;
          else current.theory += span;
          current.total += span;
          map.set(slot.teacher, current);
        });
      });
      rows = Array.from(map.values());
    } else if (type === 'rooms') {
      const map = new Map();
      slotSources.forEach(st => {
        Object.values(st.slots || {}).forEach(slot => {
          if (!slot || !slot.room) return;
          const current = map.get(slot.room) || { room: slot.room, count: 0, classes: new Set() };
          current.count += Number(slot.span || 1);
          if (st.classId) current.classes.add(String(st.classId));
          map.set(slot.room, current);
        });
      });
      rows = Array.from(map.values()).map(r => ({ ...r, classes: Array.from(r.classes) }));
    } else {
      slotSources.forEach(st => {
        Object.values(st.slots || {}).forEach(slot => {
          if (!slot) return;
          rows.push({
            class: st.className || 'Class',
            classId: st.classId,
            day: slot.day,
            period: slot.period,
            span: slot.span || 1,
            subject: slot.subject,
            teacher: slot.teacher,
            room: slot.room,
            isLab: slot.isLab || false,
            combinedWith: slot.combinedWith || [],
            source: st._source || env
          });
        });
      });
    }

    let effectiveDate = null;
    let effectiveDateKey = todayIST();
    try {
      const latestCommit = await M.TimetableCommit.findOne({
        status: { $in: ['deployed', 'deployed_with_warnings', 'committed'] }
      }).sort({ committedAt: -1, createdAt: -1 }).lean();
      if (latestCommit?.effectiveDateKey) {
        effectiveDateKey = latestCommit.effectiveDateKey;
        effectiveDate = latestCommit.effectiveDate;
      }
    } catch (_) {}

    res.json({
      ok: true,
      data: {
        type,
        env,
        watermark: env === 'development' ? 'DRAFT — UNFINALIZED' : 'LIVE — PRODUCTION',
        effectiveDate,
        effectiveDateKey,
        sourcesSummary: {
          totalClasses: slotSources.length,
          developmentDrafts: slotSources.filter(s => s._source === 'development').length,
          productionFallbacks: slotSources.filter(s => s._source === 'production').length
        },
        generatedAt: new Date().toISOString(),
        count: rows.length,
        rows
      }
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ══════════════════════════════════════════════════════
//  TEACHER FREE-SLOT FINDER (Item 11 & Calendar Item 12)
// ══════════════════════════════════════════════════════

router.get('/free-teachers', validate(S['GET /free-teachers']), asyncHandler(async (req, res, next) => {
  try {
    if (req.user?.role === 'student') {
      return res.status(403).json({ error: 'Students do not have access to faculty substitution tools (VIEW-2).' });
    }

    const dateStr = sanitizeToString(req.query.date) || await todayInInstitutionTz();
    const env = sanitizeToString(req.query.env || 'production').toLowerCase() === 'development'
      ? 'development'
      : 'production';

    const deptId = (req.query.deptId && req.query.deptId !== 'all')
      ? sanitizeToObjectId(req.query.deptId)
      : null;

    // Preserve self-exclusion contract (test-free-slot-finder-fixes.js) while letting
    // coordinators include themselves if excludeSelf=false is explicitly requested.
    const includeSelf = String(req.query.excludeSelf || '').toLowerCase() === 'false';
    const excludeTokens = [
      req.query.excludeTeacherTrackId,
      req.query.excludeTeacherId,
      req.query.excludeTeacherName,
      includeSelf ? null : req.user?.trackId,
      includeSelf ? null : (req.user?._id ? String(req.user._id) : null),
      includeSelf ? null : req.user?.employeeNo
    ].filter(Boolean);

    const result = await findFreeTeachersByClock({
      date: dateStr,
      day: req.query.day ? sanitizeToString(req.query.day) : '',
      periodNumber: req.query.periodNumber ? sanitizeToString(req.query.periodNumber) : '',
      period: req.query.period ? sanitizeToString(req.query.period) : '',
      span: req.query.span || req.query.duration || '1',
      timingSetCode: req.query.timingSetCode ? sanitizeToString(req.query.timingSetCode) : '',
      classId: req.query.classId ? sanitizeToObjectId(req.query.classId) : null,
      env,
      deptId,
      search: req.query.search ? sanitizeToString(req.query.search) : '',
      excludeTokens
    }, {
      loadSlotSource: (effectiveEnv) => getSlotSource(effectiveEnv, null, null, req, dateStr)
    });

    res.json(result);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ══════════════════════════════════════════════════════
//  LEAVE & SUBSTITUTION INTEGRATION (Item 6)
// ══════════════════════════════════════════════════════

router.get('/substitutions-and-leaves', validate(S['GET /substitutions-and-leaves']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'student') {
      return res.status(403).json({ error: 'Access denied: Students cannot view faculty leaves and substitutions' });
    }
    const { classId, className, date } = req.query;
    const dateStr = date || await todayInInstitutionTz();
    const [tYear, tMonth, tDay] = dateStr.split('-').map(Number);
    const startOfDay = new Date(Date.UTC(tYear, tMonth - 1, tDay, 0, 0, 0, 0));
    const targetDate = startOfDay;
    const endOfDay = new Date(Date.UTC(tYear, tMonth - 1, tDay, 23, 59, 59, 999));

    let targetClassId = null;
    if (classId && mongoose.isValidObjectId(classId)) {
      targetClassId = sanitizeToObjectId(classId);
    } else if (className) {
      const cls = await M.Class.findOne({ name: className }).lean();
      if (cls) targetClassId = cls._id;
    }

    const isInst = isInstPrivilegedReader(req);
    let deptClassIds = null;
    if (!isInst && (req.user.deptId || req.user.deptCode)) {
      deptClassIds = await getCallerDeptClassIds(req);
      if (targetClassId && !deptClassIds.some(id => String(id) === String(targetClassId))) {
        return res.status(403).json({ error: 'Access denied: Class is outside your department scope' });
      }
    }

    // Fetch overrides with type: 'substitute' (exclude cancelled/released overrides, PUB-16)
    const overrideFilter = {
      type: 'substitute',
      status: { $nin: ['cancelled', 'released'] },
      date: { $gte: startOfDay, $lte: endOfDay }
    };
    if (targetClassId) {
      overrideFilter.classId = targetClassId;
    } else if (deptClassIds) {
      overrideFilter.classId = { $in: deptClassIds };
    }

    const overrides = await M.Override.find(overrideFilter).populate('classId', 'name').lean();

    // Fetch approved teacher leaves covering targetDate (scoped to caller dept if non-institution staff)
    const leaveQuery = {
      status: 'Approved',
      $or: [
        { dates: dateStr },
        { fromDate: { $lte: dateStr }, toDate: { $gte: dateStr } }
      ]
    };
    if (!isInst) {
      if (req.user.deptCode) {
        leaveQuery.deptCode = new RegExp('^' + escapeRegex(String(req.user.deptCode).trim()) + '$', 'i');
      } else if (req.user.deptId) {
        leaveQuery.deptId = req.user.deptId;
      }
    }
    const leaves = await M.TeacherLeaveRequest.find(leaveQuery).lean();

    // Extract substitutions from leave requests
    const leaveSubstitutions = [];
    leaves.forEach(l => {
      (l.substitutions || []).forEach(sub => {
        if (sub.status === 'cancelled' || sub.status === 'released') return;
        if (sub.date === dateStr) {
          if (!targetClassId || String(sub.classId) === String(targetClassId) || (className && sub.className === className)) {
            leaveSubstitutions.push({
              source: 'leave',
              leaveId: l._id,
              day: sub.day,
              period: sub.periodNumber,
              periodCode: `P${sub.periodNumber}`,
              originalTeacher: l.teacherName,
              originalTeacherId: l.teacherId,
              substituteTeacher: sub.substituteTeacherName,
              substituteTeacherId: sub.substituteTeacherId,
              subject: sub.subjectName,
              hallNo: sub.hallNo,
              status: sub.status || 'pending',
              notes: sub.notes
            });
          }
        }
      });
    });

    // Combine overrides into normalized substitution records
    const normalizedOverrides = overrides.map(ov => {
      const orig = readOverrideSlot(ov.originalSlot);
      const sub = readOverrideSlot(ov.newSlot);
      return {
        source: 'override',
        overrideId: ov._id,
        date: dateStr,
        day: targetDate.toLocaleDateString('en-US', { weekday: 'long' }),
        period: ov.period,
        periodCode: `P${ov.period}`,
        originalTeacher: orig.teacher || 'Original Faculty',
        originalTeacherId: orig.teacherId,
        substituteTeacher: sub.teacher || 'Substitute Faculty',
        substituteTeacherId: sub.teacherId,
        subject: sub.subject || orig.subject,
        room: sub.room || orig.room,
        status: 'approved',
        reason: ov.reason || 'Coordinator Reassignment'
      };
    });

    // Deduplicate by period
    const allSubs = [...leaveSubstitutions];
    normalizedOverrides.forEach(no => {
      if (!allSubs.some(s => s.period === no.period && s.day === no.day)) {
        allSubs.push(no);
      }
    });

    // Active leaves list (never expose personal/medical leave reason here; B4)
    const activeLeaves = leaves.map(l => ({
      teacherId: l.teacherId,
      teacherTrackId: l.teacherTrackId,
      teacherName: l.teacherName,
      leaveType: l.leaveType,
      slot: l.slot,
      fromDate: l.fromDate,
      toDate: l.toDate
    }));

    res.json({
      ok: true,
      date: dateStr,
      substitutions: allSubs,
      activeLeaves
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.post('/assign-substitute', validate(S['POST /assign-substitute']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    const { classId, className, date, day, period, originalTeacher, substituteTeacher, substituteTeacherId, subject, room, reason } = req.body;
    if (!substituteTeacher || !period) {
      return res.status(400).json({ error: 'Substitute teacher name and period are required.' });
    }

    const classDoc = await resolveClassAndCheckDept(req, res, classId || className);
    if (!classDoc) return;
    const targetClassId = classDoc._id;

    if (await isSelfSubstitution(req.user, { teacherId: substituteTeacherId, name: substituteTeacher })) {
      return res.status(403).json({ error: 'Access denied: cannot assign yourself as substitute.' });
    }

    const targetDate = date ? new Date(date) : new Date();
    const startOfDay = new Date(Date.UTC(targetDate.getUTCFullYear(), targetDate.getUTCMonth(), targetDate.getUTCDate(), 0, 0, 0, 0));
    const endOfDay = new Date(Date.UTC(targetDate.getUTCFullYear(), targetDate.getUTCMonth(), targetDate.getUTCDate(), 23, 59, 59, 999));

    const periodNum = typeof period === 'number' ? period : parseInt(String(period).replace(/\D/g, ''), 10) || 1;
    const dateKeyStr = toIstDateKey(targetDate);
    let resolvedSlot = null;
    try {
      const resolvedTt = await getTimetable(targetClassId, dateKeyStr);
      const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      const targetDay = day || dayNames[new Date(`${dateKeyStr}T00:00:00.000Z`).getUTCDay()];
      resolvedSlot = Object.values(resolvedTt?.slots || {}).find(s =>
        s && Number(s.period) === periodNum && (!targetDay || String(s.day || '').toLowerCase() === String(targetDay).toLowerCase())
      ) || null;
    } catch (_) {}

    const effectiveOrigSubject = subject || resolvedSlot?.subject || resolvedSlot?.subjectName || '';
    const effectiveOrigTeacher = originalTeacher || resolvedSlot?.teacher || resolvedSlot?.teacherName || '';
    const effectiveRoom = room || resolvedSlot?.room || resolvedSlot?.hallNo || '';

    let override = await M.Override.findOne({
      date: { $gte: startOfDay, $lte: endOfDay },
      period: periodNum,
      classId: targetClassId
    });

    if (override) {
      override.type = 'substitute';
      override.status = 'confirmed';
      override.newSlot = buildOverrideSlot({
        subject: effectiveOrigSubject || override.originalSlot?.subject || override.originalSlot?.subjectName,
        teacher: substituteTeacher,
        teacherId: substituteTeacherId || null,
        room: effectiveRoom || override.originalSlot?.room || override.originalSlot?.hallNo
      });
      override.reason = reason || 'Coordinator Substitution';
      override.approvedBy = req.user.name;
      await override.save();
    } else {
      override = await M.Override.create({
        date: targetDate,
        classId: targetClassId,
        period: periodNum,
        type: 'substitute',
        originalSlot: buildOverrideSlot({
          subject: effectiveOrigSubject,
          teacher: effectiveOrigTeacher,
          teacherId: resolvedSlot?.teacherId || null,
          teacherTrackId: resolvedSlot?.teacherTrackId || '',
          room: effectiveRoom
        }),
        originalTeacher: {
          trackId: resolvedSlot?.teacherTrackId || '',
          name: effectiveOrigTeacher
        },
        newSlot: buildOverrideSlot({
          subject: effectiveOrigSubject,
          teacher: substituteTeacher,
          teacherId: substituteTeacherId || null,
          room: effectiveRoom
        }),
        reason: reason || 'Coordinator Substitution',
        approvedBy: req.user.name
      });
    }

    await logAction(
      req.user.trackId, req.user.name, req.user.role,
      'Timetable Substitution Assigned',
      `Substitute ${substituteTeacher} assigned for ${originalTeacher || 'Faculty'} (Period ${periodNum}, ${day || 'day'})`,
      'data', 'info', req.ip, req.user.sessionId,
      { module: 'timetable', subType: 'substitution', overrideId: override._id }
    );

    res.json({
      ok: true,
      message: `Substitute ${substituteTeacher} assigned successfully.`,
      override
    });
    // Push context update to affected room's board(s)
    const roomId = override.newSlot?.roomId || override.originalSlot?.roomId;
    if (roomId) await forcePushRoomContext(roomId);
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

router.delete('/assign-substitute/:id', validate(S['DELETE /assign-substitute/:id']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    const override = await M.Override.findById(req.params.id);
    if (!override) return res.status(404).json({ error: 'Substitution override not found.' });

    if (override.classId) {
      const classDoc = await resolveClassAndCheckDept(req, res, override.classId);
      if (!classDoc) return;
    }

    // B1: Coordinators cannot delete overrides written by Principal leave approvals
    if (override.source?.type && ['FACULTY_LEAVE', 'EMERGENCY'].includes(override.source.type)) {
      return res.status(403).json({ error: 'Cannot cancel a substitution override created by Principal leave approval.' });
    }

    override.status = 'cancelled';
    override.cancelledBy = req.user.trackId || req.user.name || 'Coordinator';
    override.cancelledAt = new Date();
    await override.save();

    await logAction(
      req.user.trackId || req.user._id, req.user.name, req.user.role,
      'Timetable Substitution Reverted',
      `Substitution override ${req.params.id} soft-cancelled.`,
      'data', 'info', req.ip, req.user.sessionId,
      { module: 'timetable', subType: 'substitution', overrideId: override._id }
    );

    // Push context update to affected room's board(s)
    const roomId = override.newSlot?.roomId || override.originalSlot?.roomId;
    if (roomId) await forcePushRoomContext(roomId);

    res.json({ ok: true, message: 'Substitution reverted successfully.' });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ══════════════════════════════════════════════════════
//  ACADEMIC CALENDAR INTEGRATION (Item 12)
// ══════════════════════════════════════════════════════

router.get('/academic-calendar-stats', validate(S['GET /academic-calendar-stats']), asyncHandler(async (req, res, next) => {
  try {
    const { classId, startDate, endDate } = req.query;

    const start = startDate ? new Date(startDate) : new Date(Date.now() - 30 * 86400000);
    const end = endDate ? new Date(endDate) : new Date(Date.now() + 90 * 86400000);

    const calendarDays = await M.CalendarDay.find({
      date: { $gte: start, $lte: end }
    }).sort({ date: 1 }).lean();

    let totalDays = 0;
    let workingDaysCount = 0;
    let holidaysCount = 0;
    let examDaysCount = 0;
    let workingSaturdaysCount = 0;
    const upcomingHolidays = [];
    const workingSaturdays = [];

    calendarDays.forEach(cd => {
      totalDays++;
      const isSat = cd.day === 'Saturday';
      const holDetail = cd.details?.find(d => ['holiday', 'vacation'].includes(d.dayType));
      const workDetail = cd.details?.find(d => d.dayType === 'working');
      const examDetail = cd.details?.find(d => d.dayType === 'exam');

      if (holDetail) {
        holidaysCount++;
        const dStr = cd.date instanceof Date ? todayIST(cd.date) : String(cd.date).slice(0, 10);
        upcomingHolidays.push({
          date: dStr,
          day: cd.day,
          name: holDetail.comments || (holDetail.dayType === 'vacation' ? 'Vacation' : 'Holiday'),
          type: holDetail.dayType
        });
      } else if (examDetail) {
        examDaysCount++;
      } else if (workDetail || (!holDetail && cd.day !== 'Sunday' && !isSat)) {
        workingDaysCount++;
        if (isSat && workDetail) {
          workingSaturdaysCount++;
          const dStr = cd.date instanceof Date ? todayIST(cd.date) : String(cd.date).slice(0, 10);
          workingSaturdays.push({
            date: dStr,
            day: 'Saturday',
            note: workDetail.comments || 'Instructional Saturday'
          });
        }
      }
    });

    const teachingWeeksRemaining = Math.max(1, Math.round(workingDaysCount / 5));

    let subjectStats = [];
    if (classId) {
      const template = await M.SemesterTemplate.findOne({
        classId: sanitizeToObjectId(classId),
        status: { $in: ['published', 'draft'] }
      }).sort({ status: 1 }).lean();

      if (template?.grid?.length) {
        const subjectMap = new Map();
        template.grid.forEach(slot => {
          if (!slot.subject) return;
          const current = subjectMap.get(slot.subject) || {
            subject: slot.subject,
            teacher: slot.teacher || '',
            room: slot.room || '',
            periodsPerWeek: 0,
            isLab: Boolean(slot.isLab || slot.type === 'Lab' || isLabText(slot.subject))
          };
          current.periodsPerWeek += Number(slot.span || 1);
          subjectMap.set(slot.subject, current);
        });

        subjectStats = Array.from(subjectMap.values()).map(s => ({
          ...s,
          actualTeachingPeriodsRemaining: s.periodsPerWeek * teachingWeeksRemaining,
          estimatedSyllabusHours: Math.round(s.periodsPerWeek * teachingWeeksRemaining * 0.75 * 10) / 10
        }));
      }
    }

    res.json({
      ok: true,
      stats: {
        window: { start, end },
        totalCalendarDays: totalDays,
        workingDaysCount,
        holidaysCount,
        examDaysCount,
        workingSaturdaysCount,
        teachingWeeksRemaining,
        upcomingHolidays: upcomingHolidays.slice(0, 10),
        workingSaturdays: workingSaturdays.slice(0, 10),
        subjects: subjectStats
      }
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ══════════════════════════════════════════════════════
//  DAILY SCHEDULE RESOLUTION (Item 13)
// ══════════════════════════════════════════════════════

router.get('/resolve/:classId/:date', validate(S['GET /resolve/:classId/:date']), asyncHandler(async (req, res, next) => {
  try {
    const rawClassId = sanitizeToString(req.params.classId);
    let classId = sanitizeToObjectId(rawClassId);
    let classDoc = null;
    if (classId) {
      classDoc = await M.Class.findById(classId).lean();
    }
    if (!classDoc && rawClassId) {
      classDoc = await M.Class.findOne({
        $or: [
          { trackId: rawClassId },
          { classTrackId: rawClassId },
          { name: rawClassId }
        ]
      }).lean();
      if (classDoc) {
        classId = String(classDoc._id);
      }
    }
    const dateStr = sanitizeToString(req.params.date);
    const dateObj = new Date(dateStr + 'T00:00:00.000Z');
    if (isNaN(dateObj.getTime())) {
      return res.status(400).json({ error: 'Invalid date format. Expected YYYY-MM-DD.' });
    }

    const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const dayName = daysOfWeek[dateObj.getUTCDay()];

    // Check cached DayInstance resolved recently
    let dayDoc = await M.DayInstance.findOne({ classId, date: dateStr });
    const oneHourAgo = new Date(Date.now() - 3600000);
    if (dayDoc && dayDoc.resolvedAt > oneHourAgo) {
      return res.json({ ok: true, data: dayDoc, cached: true });
    }

    // Calendar check
    const startOfDay = new Date(dateStr + 'T00:00:00.000Z');
    const endOfDay = new Date(dateStr + 'T23:59:59.999Z');
    const [calendarDay] = await Promise.all([
      M.CalendarDay.findOne({ date: { $gte: startOfDay, $lte: endOfDay } }).lean(),
      classDoc ? Promise.resolve(classDoc) : M.Class.findById(classId).lean()
    ]);

    const clsYear = classDoc ? (classDoc.year ? String(classDoc.year).trim().toUpperCase() : '') : '';
    const TO_ROMAN_MAP = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV' };
    const clsYearRoman = TO_ROMAN_MAP[clsYear] || clsYear;

    let isHoliday = false;
    let holidayReason = '';
    if (calendarDay?.details?.length) {
      const hol = calendarDay.details.find(d => {
        if (!['holiday', 'vacation', 'exam', 'event', 'leave'].includes(d.dayType)) return false;
        if (!d.year) return true; // applies to all years
        const dYear = String(d.year).trim().toUpperCase();
        return dYear === clsYear || dYear === clsYearRoman;
      });
      if (hol) {
        isHoliday = true;
        holidayReason = hol.comments || `Academic Calendar: ${hol.dayType.toUpperCase()}`;
      }
    }
    if (dayName === 'Sunday') {
      isHoliday = true;
      holidayReason = holidayReason || 'Sunday';
    }

    // Resolve slots via getTimetable (respects version, preview, overrides)
    let baseSlots = [];
    const secDoc = await getTimetable(classId, dateStr);
    if (secDoc && secDoc.slots) {
      Object.entries(secDoc.slots).forEach(([k, raw]) => {
        if (!raw) return;
        const sDay = raw.day ? dayFull(raw.day) : '';
        if (sDay === dayName) {
          const pNum = typeof raw.period === 'number' ? raw.period : (parseInt(String(raw.period || k).replace(/\D/g, ''), 10) || 1);
          baseSlots.push({
            period: pNum,
            span: raw.span || raw.duration || 1,
            subject: raw.subject || raw.subjectName || '',
            teacher: raw.teacher || raw.teacherName || '',
            teacherTrackId: raw.teacherTrackId || '',
            room: raw.room || raw.hallNo || '',
            isLab: Boolean(raw.isLab || raw.type === 'Lab')
          });
        }
      });
      baseSlots.sort((a, b) => a.period - b.period);
    }

    // Overrides for this date
    const overrides = await M.Override.find({
      classId,
      date: { $gte: startOfDay, $lte: endOfDay }
    }).lean();

    const resolvedSlots = [];

    baseSlots.forEach(slot => {
      const p = typeof slot.period === 'number' ? slot.period : parseInt(String(slot.period).replace(/\D/g, ''), 10) || 1;
      const ov = overrides.find(o => o.period === p);

      if (ov?.type === 'cancelled') {
        resolvedSlots.push({
          period: p,
          span: slot.span || 1,
          subject: slot.subject,
          teacher: slot.teacher,
          room: slot.room,
          isCancelled: true,
          overrideId: ov._id,
          note: ov.reason || 'Period cancelled'
        });
      } else if (ov?.type === 'substitute') {
        const subSlot = readOverrideSlot(ov.newSlot);
        resolvedSlots.push({
          period: p,
          span: slot.span || 1,
          subject: subSlot.subject || slot.subject,
          teacher: subSlot.teacher || slot.teacher,
          teacherTrackId: subSlot.teacherTrackId,
          room: subSlot.room || slot.room,
          isSubstituted: true,
          substituteTeacher: subSlot.teacher,
          substituteTeacherTrackId: subSlot.teacherTrackId,
          overrideId: ov._id,
          note: ov.reason || `Substitute: ${subSlot.teacher}`
        });
      } else if (ov?.type === 'room_change') {
        resolvedSlots.push({
          period: p,
          span: slot.span || 1,
          subject: slot.subject,
          teacher: slot.teacher,
          room: ov.newSlot?.room || slot.room,
          overrideId: ov._id,
          note: ov.reason || 'Room relocated'
        });
      } else {
        resolvedSlots.push({
          period: p,
          span: slot.span || 1,
          subject: slot.subject,
          teacher: slot.teacher,
          room: slot.room,
          isLab: Boolean(slot.isLab)
        });
      }
    });

    // Save or update DayInstance document
    let semTemplateId = secDoc?.semesterTemplateId || null;
    if (!semTemplateId && M.SemesterTemplate && typeof M.SemesterTemplate.findOne === 'function') {
      try {
        const st = await M.SemesterTemplate.findOne({ classId, status: { $in: ['published', 'approved'] } }).sort({ version: -1, createdAt: -1 }).select('_id').lean();
        if (st?._id) semTemplateId = st._id;
      } catch (_) {}
    }

    const dayData = {
      classId,
      date: dateStr,
      day: dayName,
      semesterTemplateId: semTemplateId,
      timetableTrackId: secDoc?.commitTrackId || secDoc?.headTrackId || null,
      isHoliday,
      holidayReason,
      slots: resolvedSlots,
      resolvedAt: new Date(),
      resolvedBy: req.user ? req.user.name : 'System'
    };

    dayDoc = await M.DayInstance.findOneAndUpdate(
      { classId, date: dateStr },
      dayData,
      { upsert: true, returnDocument: 'after' }
    );

    res.json({ ok: true, data: dayDoc, cached: false });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));


// ══════════════════════════════════════════════════════
//  CLASS ATTENDANCE ANALYTICS DASHBOARD (Item 3)
// ══════════════════════════════════════════════════════

router.get('/class-attendance-analytics', validate(S['GET /class-attendance-analytics']), ttAccess.requireFullTimetableAccess('analytics'), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'student') {
      return res.status(403).json({ error: 'Access denied: Students cannot view class attendance analytics' });
    }
    const rangeDays = Math.max(1, Math.min(180, parseInt(req.query.days || '30', 10)));
    const todayStr = await todayInInstitutionTz();
    const [tY, tM, tD] = todayStr.split('-').map(Number);
    const toDate = new Date(Date.UTC(tY, tM - 1, tD, 23, 59, 59, 999));
    const fromDate = new Date(Date.UTC(tY, tM - 1, tD - rangeDays, 0, 0, 0, 0));

    const isInst = isInstPrivilegedReader(req);
    let deptClassIds = null;
    if (!isInst && (req.user.deptId || req.user.deptCode)) {
      deptClassIds = await getCallerDeptClassIds(req);
    }

    // Resolve Class
    let targetClass = null;
    if (req.query.classId) {
      const cQuery = [{ classTrackId: req.query.classId }, { name: req.query.classId }];
      if (mongoose.isValidObjectId(req.query.classId)) {
        cQuery.unshift({ _id: req.query.classId });
      }
      targetClass = await M.Class.findOne({ $or: cQuery }).lean();
    }
    if (!targetClass && !req.query.classId) {
      targetClass = deptClassIds
        ? await M.Class.findOne({ _id: { $in: deptClassIds } }).lean()
        : await M.Class.findOne().lean();
    }
    if (!targetClass) {
      return res.json({ ok: true, data: null, message: 'No classes found' });
    }
    if (!isInst && deptClassIds && !deptClassIds.some(id => String(id) === String(targetClass._id))) {
      const isAdvisor = req.user.trackId && targetClass.advisorTeacherTrackId && String(req.user.trackId) === String(targetClass.advisorTeacherTrackId);
      const isAssigned = !isAdvisor && M.Assignment && await M.Assignment.exists({
        classId: targetClass._id,
        $or: [
          ...(req.user.trackId ? [{ teacherTrackId: req.user.trackId }] : []),
          { teacherId: req.user.roleId || req.user._id }
        ]
      });
      if (!isAdvisor && !isAssigned) {
        return res.status(403).json({ error: 'Access denied: Class is outside your department or teaching scope' });
      }
    }

    const classIdMatches = [String(targetClass._id), targetClass.classTrackId, targetClass.name].filter(Boolean);

    // Query Class Attendance Records
    const attFilter = {
      classId: { $in: classIdMatches },
      date: { $gte: fromDate, $lte: toDate }
    };
    const classAttDocs = await M.ClassAttendance.find(attFilter).sort({ date: 1 }).lean();

    // Query Roster Students
    const studentQuery = [
      { classId: targetClass._id },
      { classId: String(targetClass._id) },
      { class: targetClass.name }
    ];
    if (targetClass.classTrackId) {
      studentQuery.push({ classTrackId: targetClass.classTrackId });
    }
    const rosterStudents = await M.Student.find({
      $or: studentQuery,
      status: { $ne: 'Inactive' }
    }).select('_id trackId fullName name registerNo regNo rollNo email').sort({ registerNo: 1, name: 1 }).lean();

    const studentMap = new Map();
    rosterStudents.forEach(s => {
      const id = String(s._id);
      const reg = s.registerNo || s.regNo || '';
      const name = s.fullName || s.name || 'Student';
      studentMap.set(id, {
        id,
        trackId: s.trackId || id,
        regNo: reg,
        name,
        rollNo: s.rollNo || '',
        records: []
      });
      if (s.trackId) {
        studentMap.set(s.trackId, studentMap.get(id));
      }
    });

    // Session & Method aggregations
    let totalMarks = 0;
    let presentMarks = 0;
    let absentMarks = 0;
    const sessionKeys = new Set();
    const methodCounts = { quickPass: 0, liveScan: 0, repShare: 0, manual: 0 };
    const periodStats = {};
    for (let p = 1; p <= 9; p++) {
      periodStats[p] = { period: p, total: 0, present: 0, percentage: 0 };
    }

    const dailyTrendMap = new Map();
    const targetSubjectId = req.query.subjectId ? String(req.query.subjectId) : null;

    classAttDocs.forEach(doc => {
      const dateStr = doc.date ? (typeof doc.date === 'string' ? doc.date.split('T')[0] : todayIST(doc.date)) : '';
      if (!dailyTrendMap.has(dateStr)) {
        dailyTrendMap.set(dateStr, { date: dateStr, total: 0, present: 0 });
      }
      const trendItem = dailyTrendMap.get(dateStr);

      (doc.periods || []).forEach(period => {
        // Subject filter if applied
        if (targetSubjectId) {
          const sMatch = period.subjectTrackId === targetSubjectId ||
                         String(period.subjectId) === targetSubjectId;
          if (!sMatch) return;
        }

        const pNums = Array.isArray(period.periodNumbers) && period.periodNumbers.length
          ? period.periodNumbers
          : [period.periodNumber || 1];
        const primaryP = pNums[0] || 1;

        const sKey = `${dateStr}_${pNums.join('-')}_${period.subjectTrackId || ''}`;
        sessionKeys.add(sKey);

        // Determine method
        const m = (period.method || '').toLowerCase();
        if (m.includes('quick') || m.includes('code')) methodCounts.quickPass++;
        else if (m.includes('live') || m.includes('qr')) methodCounts.liveScan++;
        else if (m.includes('rep')) methodCounts.repShare++;
        else methodCounts.manual++;

        (period.records || []).forEach(rec => {
          totalMarks++;
          const isPresent = rec.status === 'P' || rec.status === 'PRESENT';
          if (isPresent) presentMarks++;
          else absentMarks++;

          trendItem.total++;
          if (isPresent) trendItem.present++;

          pNums.forEach(p => {
            if (periodStats[p]) {
              periodStats[p].total++;
              if (isPresent) periodStats[p].present++;
            }
          });

          // Attribute to student
          const sKeyId = rec.studentTrackId;
          let stu = studentMap.get(sKeyId);
          if (!stu) {
            stu = {
              id: sKeyId,
              trackId: sKeyId,
              regNo: rec.regNo || '',
              name: rec.name || sKeyId,
              rollNo: '',
              records: []
            };
            studentMap.set(sKeyId, stu);
          }
          stu.records.push({
            date: dateStr,
            period: primaryP,
            status: isPresent ? 'present' : 'absent',
            topic: period.topic || ''
          });
        });
      });
    });

    // Compute period percentages
    const periodWise = [];
    for (let p = 1; p <= 9; p++) {
      const item = periodStats[p];
      item.percentage = item.total ? Math.round((item.present / item.total) * 100) : 0;
      periodWise.push(item);
    }

    // Daily trend array
    const trend = Array.from(dailyTrendMap.values()).map(d => ({
      ...d,
      percentage: d.total ? Math.round((d.present / d.total) * 100) : 0
    })).sort((a, b) => a.date.localeCompare(b.date));

    // Determine top method
    let topMethod = 'Manual';
    let topVal = methodCounts.manual;
    if (methodCounts.quickPass > topVal) { topMethod = 'Quick Pass'; topVal = methodCounts.quickPass; }
    if (methodCounts.liveScan > topVal) { topMethod = 'Live Scan'; topVal = methodCounts.liveScan; }
    if (methodCounts.repShare > topVal) { topMethod = 'Rep Share'; topVal = methodCounts.repShare; }
    if (totalMarks === 0) topMethod = '—';

    // Consecutive absence alerts & student summary
    const consecutiveAlerts = [];
    const studentSummary = [];
    const minThreshold = 75;
    let defaultersCount = 0;

    const uniqueStudents = Array.from(new Set(Array.from(studentMap.values())));
    uniqueStudents.forEach(stu => {
      // Sort student records by date and period
      stu.records.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.period - b.period));

      const held = stu.records.length;
      const attended = stu.records.filter(r => r.status === 'present').length;
      const pct = held ? Math.round((attended / held) * 100) : (sessionKeys.size === 0 ? 100 : 0);

      if (held > 0 && pct < minThreshold) {
        defaultersCount++;
      }

      // Check trailing consecutive absences
      let trailingAbsences = 0;
      let lastAttended = '—';
      for (let i = stu.records.length - 1; i >= 0; i--) {
        if (stu.records[i].status !== 'present') {
          trailingAbsences++;
        } else {
          if (lastAttended === '—') lastAttended = stu.records[i].date;
          break;
        }
      }

      if (trailingAbsences >= 3) {
        consecutiveAlerts.push({
          studentId: stu.id,
          name: stu.name,
          regNo: stu.regNo || '—',
          consecutive: trailingAbsences,
          percentage: pct,
          lastAttended
        });
      }

      studentSummary.push({
        studentId: stu.id,
        name: stu.name,
        regNo: stu.regNo || '—',
        rollNo: stu.rollNo || '',
        held,
        attended,
        percentage: pct,
        status: pct >= 85 ? 'good' : (pct >= 75 ? 'warning' : 'critical')
      });
    });

    consecutiveAlerts.sort((a, b) => b.consecutive - a.consecutive);
    studentSummary.sort((a, b) => a.percentage - b.percentage);

    const avgPercentage = totalMarks ? Math.round((presentMarks / totalMarks) * 100) : 0;

    res.json({
      ok: true,
      data: {
        classInfo: {
          id: targetClass._id,
          name: targetClass.name,
          deptCode: targetClass.deptCode || targetClass.department || ''
        },
        timeframeDays: rangeDays,
        dateRange: {
          from: todayIST(fromDate),
          to: todayStr
        },
        kpi: {
          avgPercentage,
          defaultersCount,
          sessionCount: sessionKeys.size,
          topMethod,
          totalMarks,
          presentMarks,
          absentMarks,
          minThreshold
        },
        methods: {
          quickPass: methodCounts.quickPass,
          liveScan: methodCounts.liveScan,
          repShare: methodCounts.repShare,
          manual: methodCounts.manual,
          total: totalMarks
        },
        periodWise,
        trend,
        consecutiveAlerts,
        studentSummary
      }
    });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// =========================================================================
// 🚀 TIMETABLE DASHBOARD & COMMAND CENTER COCKPIT ENDPOINTS
// =========================================================================

// GET /dashboard-cockpit - Aggregated data for all 8 operational dashboard panels
router.get('/dashboard-cockpit', authMiddleware, requireDevAccess, validate(S['GET /dashboard-cockpit']), ttAccess.requireFullTimetableAccess('dashboard'), asyncHandler(async (req, res, next) => {
  try {
    const targetDateStr = sanitizeToString(req.query.date || await todayInInstitutionTz());
    const targetDeptId = req.query.deptId && req.query.deptId !== 'all' ? sanitizeToObjectId(req.query.deptId) : null;
    const env = sanitizeToString(req.query.env || 'production').toLowerCase();

    const targetDate = new Date(targetDateStr + 'T00:00:00.000Z');
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const currentDay = dayNames[targetDate.getUTCDay()];

    // Server time reference (in HH:MM format for period matching)
    const now = new Date();
    const currentH = String(now.getHours()).padStart(2, '0');
    const currentM = String(now.getMinutes()).padStart(2, '0');
    const currentTimeStr = `${currentH}:${currentM}`;

    // Resolve Active Bell Timing & Current Period
    const timingSet = await M.TimingSet.findOne({ isDefault: true }).lean() || TIMING_SEED[0];
    const periodsList = (timingSet.periods || TIMING_SEED[0].periods).filter(p => !p.isBreak && p.periodNumber > 0);

    let currentPeriod = null;
    let nextPeriod = null;

    for (let i = 0; i < periodsList.length; i++) {
      const p = periodsList[i];
      if (currentTimeStr >= p.start && currentTimeStr < p.end) {
        currentPeriod = {
          code: `P${p.periodNumber}`,
          number: p.periodNumber,
          label: p.label || `Period ${p.periodNumber}`,
          start: p.start,
          end: p.end,
          timeRemainingMinutes: (() => {
            const [eh, em] = p.end.split(':').map(Number);
            const [ch, cm] = currentTimeStr.split(':').map(Number);
            return Math.max(0, (eh * 60 + em) - (ch * 60 + cm));
          })()
        };
        if (i + 1 < periodsList.length) {
          const np = periodsList[i + 1];
          nextPeriod = {
            code: `P${np.periodNumber}`,
            number: np.periodNumber,
            label: np.label || `Period ${np.periodNumber}`,
            start: np.start,
            end: np.end
          };
        }
        break;
      }
    }

    // If outside active hours, find closest upcoming period or default to first/last
    if (!currentPeriod && periodsList.length) {
      if (currentTimeStr < periodsList[0].start) {
        nextPeriod = {
          code: `P${periodsList[0].periodNumber}`,
          number: periodsList[0].periodNumber,
          label: periodsList[0].label || `Period ${periodsList[0].periodNumber}`,
          start: periodsList[0].start,
          end: periodsList[0].end
        };
      } else {
        const lastP = periodsList[periodsList.length - 1];
        if (currentTimeStr >= lastP.end) {
          currentPeriod = {
            code: `P${lastP.periodNumber}`,
            number: lastP.periodNumber,
            label: `${lastP.label} (Concluded)`,
            start: lastP.start,
            end: lastP.end,
            timeRemainingMinutes: 0
          };
        }
      }
    }

    // Query Classes, Published Templates & Slots (env-aware)
    const classFilter = {};
    if (targetDeptId) classFilter.deptId = targetDeptId;

    const [classes, slotSources, userTeachers, teacherDocs, rooms, smartBoards, allTimingSets] = await Promise.all([
      M.Class.find(classFilter).lean(),
      getSlotSource(env, null, targetDeptId, req, targetDateStr),
      M.User.find({ role: { $in: ['teacher', 'faculty'] } }).lean(),
      M.Teacher.find().select('_id trackId fullName department deptCode deptId designation specials workloadOverride').lean(),
      M.Room.find({ status: { $ne: 'Inactive' } }).lean(),
      M.SmartBoard.find().lean(),
      M.TimingSet.find().lean()
    ]);

    const teachers = teacherDocs.length
      ? teacherDocs.map(t => ({ ...t, name: t.fullName || t.name || '', department: t.deptCode || t.department || '' }))
      : userTeachers;

    const teacherMap = new Map();
    teachers.forEach(t => {
      teacherMap.set(String(t._id), t);
      if (t.name) teacherMap.set(t.name.toLowerCase().trim(), t);
    });

    const roomMap = new Map();
    rooms.forEach(r => {
      roomMap.set(String(r._id), r);
      if (r.hallNo) roomMap.set(r.hallNo.toLowerCase().trim(), r);
    });

    const classNameMap = new Map();
    classes.forEach(c => classNameMap.set(String(c._id), c.name));

    // Query Today's Attendance Records
    const startOfDay = new Date(targetDateStr + 'T00:00:00.000Z');
    const endOfDay = new Date(targetDateStr + 'T23:59:59.999Z');

    const [attendanceRecords, teacherLeaves, substitutions, overrides] = await Promise.all([
      M.ClassAttendance.find({ date: { $gte: startOfDay, $lte: endOfDay } }).lean(),
      M.TeacherLeaveRequest.find({
        status: 'Approved',
        $or: [
          { dates: targetDateStr },
          { fromDate: { $lte: targetDateStr }, toDate: { $gte: targetDateStr } }
        ]
      }).lean(),
      M.SubstitutionRequest.find({
        date: { $gte: startOfDay, $lte: endOfDay },
        status: { $in: ['approved', 'pending'] }
      }).lean(),
      M.Override.find({
        date: { $gte: startOfDay, $lte: endOfDay }
      }).lean()
    ]);

    // Build fast lookup index for attendance: Map<classId, Set<periodNumber>>
    const attendanceIndex = new Map();
    attendanceRecords.forEach(ar => {
      const cid = String(ar.classId);
      if (!attendanceIndex.has(cid)) attendanceIndex.set(cid, new Set());
      const pSet = attendanceIndex.get(cid);
      (ar.periods || []).forEach(p => {
        (p.periodNumbers || []).forEach(pn => pSet.add(pn));
      });
    });

    // Build fast lookup for overrides & substitutions: Map<classId_period, override/sub>
    const subMap = new Map();
    (teacherLeaves || []).forEach(l => {
      (l.substitutions || []).forEach(sub => {
        if (sub.status === 'cancelled' || sub.status === 'released') return;
        if (sub.date === targetDateStr) {
          const key = `${sub.classId}_${sub.periodNumber}`;
          subMap.set(key, {
            classId: sub.classId,
            period: sub.periodNumber,
            teacherName: sub.substituteTeacherName,
            substituteName: sub.substituteTeacherName,
            teacherId: sub.substituteTeacherId,
            originalTeacher: l.teacherName,
            originalTeacherId: l.teacherId,
            status: sub.status || 'approved'
          });
        }
      });
    });
    substitutions.forEach(s => {
      (s.assignedSubstitutes || []).forEach(as => {
        const key = `${as.classId || s.classId}_${as.period || s.period}`;
        subMap.set(key, { ...s, ...as });
      });
    });

    const overrideMap = new Map();
    overrides.forEach(ov => {
      const key = `${ov.classId}_${ov.period}`;
      overrideMap.set(key, ov);
    });

    // Build Live Class Status Grid (Panel 2) from env-aware slot source
    const slotSourceByClass = new Map();
    slotSources.forEach(st => slotSourceByClass.set(String(st.classId), st));

    const liveClasses = [];
    const todaySlotsAll = [];

    classes.forEach(cls => {
      const cid = String(cls._id);
      const secTT = slotSourceByClass.get(cid);

      const periodSlots = {};
      const classSlotsToday = [];

      // Extract slots from env slot source
      if (secTT && secTT.slots && typeof secTT.slots === 'object') {
        Object.values(secTT.slots).forEach(slot => {
          if (slot && (slot.day === currentDay || slot.day === currentDay.slice(0, 3))) {
            classSlotsToday.push({ ...slot, classId: cid, className: cls.name });
          }
        });
      }

      // Check for combined slots from other classes targeting this class
      const existingPeriods = new Set();
      classSlotsToday.forEach(s => {
        const pNum = Number(s.period);
        const span = Math.max(1, Number(s.span || s.duration || 1));
        for (let i = 0; i < span; i++) {
          existingPeriods.add(pNum + i);
        }
      });
      const cNameLower = cls.name.trim().toLowerCase();

      slotSources.forEach(st => {
        if (String(st.classId) === cid) return;
        Object.values(st.slots || {}).forEach(slot => {
          if (!slot || (slot.day !== currentDay && slot.day !== currentDay.slice(0, 3))) return;
          const pNum = Number(slot.period);
          const span = Math.max(1, Number(slot.span || slot.duration || 1));
          let hasConflict = false;
          for (let i = 0; i < span; i++) {
            if (existingPeriods.has(pNum + i)) { hasConflict = true; break; }
          }
          if (hasConflict) return;
          const isComb = Array.isArray(slot.combinedWith) && slot.combinedWith.some(cn =>
            cn && cn.trim().toLowerCase() === cNameLower
          );
          if (isComb) {
            const primaryName = st.className || classNameMap.get(String(st.classId)) || 'Primary Class';
            const allComb = [primaryName, ...(slot.combinedWith || [])];
            classSlotsToday.push({
              ...slot,
              classId: cid,
              className: cls.name,
              isCombined: true,
              type: 'Combined',
              combinedWith: allComb.filter(n => n && n.trim().toLowerCase() !== cNameLower),
              primaryClassId: st.classId,
              primaryClassName: primaryName
            });
            for (let i = 0; i < span; i++) {
              existingPeriods.add(pNum + i);
            }
          }
        });
      });

      todaySlotsAll.push(...classSlotsToday);

      // Map across periods P1 to P9
      periodsList.forEach(p => {
        const pCode = `P${p.periodNumber}`;
        const slot = classSlotsToday.find(s => {
          const start = Number(s.period);
          const span = Math.max(1, Number(s.span || s.duration || 1));
          return p.periodNumber >= start && p.periodNumber < start + span;
        });

        if (!slot) {
          periodSlots[pCode] = {
            period: p.periodNumber,
            code: pCode,
            status: 'free',
            subject: 'Free',
            teacher: '',
            room: ''
          };
          return;
        }

        const overrideKey = `${cid}_${p.periodNumber}`;
        const activeOverride = overrideMap.get(overrideKey);
        const activeSub = subMap.get(overrideKey);

        let status = 'upcoming';
        let isCancelled = activeOverride && activeOverride.type === 'cancelled';
        let isSubstituted = activeSub || (activeOverride && activeOverride.type === 'substitute');
        let substituteTeacher = activeSub ? (activeSub.substituteName || activeSub.teacherName) : (activeOverride?.newSlot?.teacher || '');

        const isCombined = Boolean(slot.isCombined || slot.type === 'Combined' || (Array.isArray(slot.combinedWith) && slot.combinedWith.length > 0));

        const rootPeriod = Number(slot.period);
        let isMarked = attendanceIndex.has(cid) && (attendanceIndex.get(cid).has(p.periodNumber) || (slot.span > 1 && attendanceIndex.get(cid).has(rootPeriod)));
        if (!isMarked && isCombined && slot.primaryClassId) {
          const pCid = String(slot.primaryClassId);
          if (attendanceIndex.has(pCid) && (attendanceIndex.get(pCid).has(p.periodNumber) || (slot.span > 1 && attendanceIndex.get(pCid).has(rootPeriod)))) {
            isMarked = true;
          }
        }

        if (isCancelled) {
          status = 'cancelled';
        } else if (isSubstituted) {
          status = 'substituted';
        } else if (isMarked) {
          status = 'marked';
        } else if (currentPeriod && currentPeriod.number === p.periodNumber) {
          status = 'unmarked'; // Running right now, attendance not submitted yet
        } else if (currentTimeStr >= p.end) {
          status = 'unmarked'; // Past period, missed attendance
        } else {
          status = 'upcoming';
        }

        const origTeacher = slot.teacher || slot.teacherName || '';
        const effectiveTeacher = isSubstituted && substituteTeacher ? substituteTeacher : origTeacher;

        const isRoot = rootPeriod === p.periodNumber;
        periodSlots[pCode] = {
          period: p.periodNumber,
          code: pCode,
          subject: slot.subject || slot.subjectName || '',
          teacher: effectiveTeacher,
          originalTeacher: origTeacher,
          substituteTeacher: isSubstituted ? substituteTeacher : '',
          isSubstituted: Boolean(isSubstituted),
          room: slot.room || '',
          roomId: slot.roomId || null,
          isLab: Boolean(slot.isLab || (slot.span && slot.span > 1)),
          span: slot.span || 1,
          isSpanRoot: isRoot,
          spanRootPeriod: rootPeriod,
          type: slot.type || (slot.isLab ? 'Lab' : (isCombined ? 'Combined' : 'Theory')),
          isCombined,
          combinedWith: Array.isArray(slot.combinedWith) ? slot.combinedWith : [],
          status,
          isMarked,
          time: `${p.start} - ${p.end}`
        };
      });

      liveClasses.push({
        classId: cid,
        className: cls.name,
        deptCode: cls.deptCode || '',
        deptName: cls.deptName || '',
        periods: periodSlots
      });
    });

    // Panel 1: Today's Disruptions & At-Risk Slots
    const cancelledCount = overrides.filter(o => o.type === 'cancelled').length;
    const substitutedCount = substitutions.length + overrides.filter(o => o.type === 'substitute').length;
    const roomChangedCount = overrides.filter(o => o.type === 'room_change').length;

    // Maintenance rooms and affected slots
    const maintenanceRooms = rooms.filter(r => r.status === 'Maintenance' || r.status === 'Temporarily Unavailable');
    const maintenanceRoomIds = new Set(maintenanceRooms.map(r => String(r._id)));
    const maintenanceHallNos = new Set(maintenanceRooms.map(r => (r.hallNo || '').toLowerCase().trim()));

    const slotsAtRisk = todaySlotsAll.filter(s => {
      const rId = s.roomId ? String(s.roomId) : '';
      const hNo = (s.room || '').toLowerCase().trim();
      return maintenanceRoomIds.has(rId) || maintenanceHallNos.has(hNo);
    });

    // Absent teachers & Uncovered periods count
    const absentTeacherNames = new Set(teacherLeaves.map(l => (l.teacherName || '').toLowerCase().trim()));
    const absentTeacherIds = new Set(teacherLeaves.map(l => String(l.teacherId)));

    const absentSlots = todaySlotsAll.filter(s => {
      const tName = (s.teacher || '').toLowerCase().trim();
      const tId = s.teacherId ? String(s.teacherId) : '';
      return absentTeacherNames.has(tName) || absentTeacherIds.has(tId);
    });

    const uncoveredSlotsList = [];
    absentSlots.forEach(s => {
      const key = `${s.classId}_${s.period}`;
      const hasSub = subMap.has(key) || (overrideMap.has(key) && overrideMap.get(key).type === 'substitute');
      if (!hasSub) {
        uncoveredSlotsList.push(s);
      }
    });

    // Panel 3: Absent-Teacher Coverage Board
    const absentCoverage = teacherLeaves.map(leave => {
      const tName = leave.teacherName;
      const tSlots = absentSlots.filter(s => (s.teacher || '').toLowerCase().trim() === tName.toLowerCase().trim());

      const slotDetails = tSlots.map(s => {
        const key = `${s.classId}_${s.period}`;
        const activeSub = subMap.get(key);
        const pObj = periodsList.find(p => p.periodNumber === Number(s.period));

        // Find candidate substitutes in the same department who are free during this period
        const candidateSubs = teachers
          .filter(t => {
            if (String(t._id) === String(leave.teacherId)) return false;
            if (absentTeacherIds.has(String(t._id))) return false;
            // Check if teacher is already booked during this period today
            const isBooked = todaySlotsAll.some(ts =>
              Number(ts.period) === Number(s.period) &&
              (ts.teacher || '').toLowerCase().trim() === (t.name || '').toLowerCase().trim()
            );
            return !isBooked;
          })
          .slice(0, 4)
          .map(t => ({
            teacherId: String(t._id),
            teacherName: t.name,
            trackId: t.trackId || '',
            deptCode: t.department || ''
          }));

        return {
          slotId: s._id || `${s.classId}_${s.period}`,
          classId: s.classId,
          className: s.className,
          period: `P${s.period}`,
          periodNumber: Number(s.period),
          periodTime: pObj ? `${pObj.start} - ${pObj.end}` : '',
          subject: s.subject || '',
          room: s.room || '',
          hasSubstitute: Boolean(activeSub),
          substituteTeacher: activeSub?.substituteName || '',
          candidates: candidateSubs
        };
      });

      return {
        leaveId: leave._id,
        teacherId: leave.teacherId,
        teacherName: leave.teacherName,
        teacherTrackId: leave.teacherTrackId,
        deptName: leave.deptName,
        leaveType: leave.leaveType || 'Casual Leave',
        reason: leave.reason,
        slots: slotDetails,
        uncoveredCount: slotDetails.filter(sd => !sd.hasSubstitute).length
      };
    });

    // Panel 4: Unmarked-Attendance Alerts
    const unmarkedAlerts = [];
    todaySlotsAll.forEach(s => {
      const pObj = periodsList.find(p => p.periodNumber === Number(s.period));
      if (!pObj) return;

      // Check if period has already concluded
      if (currentTimeStr > pObj.end) {
        const [eh, em] = pObj.end.split(':').map(Number);
        const [ch, cm] = currentTimeStr.split(':').map(Number);
        const endedMinutesAgo = (ch * 60 + cm) - (eh * 60 + em);

        // N = 10 minutes grace window
        if (endedMinutesAgo >= 10) {
          const isMarked = attendanceIndex.has(String(s.classId)) && attendanceIndex.get(String(s.classId)).has(Number(s.period));
          if (!isMarked) {
            const matchedTeacher = teacherMap.get(String(s.teacher || '').toLowerCase().trim());
            unmarkedAlerts.push({
              classId: s.classId,
              className: s.className,
              period: `P${s.period}`,
              periodNumber: Number(s.period),
              periodLabel: pObj.label || `Period ${s.period}`,
              periodTime: `${pObj.start} - ${pObj.end}`,
              subject: s.subject || '',
              room: s.room || '',
              teacherName: s.teacher || 'Unassigned',
              teacherTrackId: matchedTeacher?.trackId || '',
              endedMinutesAgo,
              isSeverelyDelayed: endedMinutesAgo >= 45
            });
          }
        }
      }
    });

    // Sort unmarked alerts by most severely delayed first
    unmarkedAlerts.sort((a, b) => b.endedMinutesAgo - a.endedMinutesAgo);

    // Panel 5: Live Room Map & Smart Board Heartbeat
    const boardByRoom = new Map();
    smartBoards.forEach(b => {
      if (b.roomId) boardByRoom.set(String(b.roomId), b);
    });

    const activePeriodNum = currentPeriod ? currentPeriod.number : 0;
    const occupiedNowRooms = [];
    const freeNowRooms = [];
    const maintenanceRoomsList = [];

    rooms.forEach(r => {
      const board = boardByRoom.get(String(r._id));
      let boardStatus = 'offline';
      let boardErrors = [];

      if (board) {
        const lastHb = board.lastHeartbeatAt ? new Date(board.lastHeartbeatAt).getTime() : 0;
        const diffSec = (Date.now() - lastHb) / 1000;
        if (diffSec <= 90) boardStatus = 'online';
        else if (diffSec <= 300) boardStatus = 'degraded';
        else boardStatus = 'offline';

        if (board.telemetry?.errors && Array.isArray(board.telemetry.errors)) {
          boardErrors = board.telemetry.errors;
        }
      }

      if (r.status === 'Maintenance' || r.status === 'Temporarily Unavailable') {
        maintenanceRoomsList.push({
          roomId: String(r._id),
          hallNo: r.hallNo,
          name: r.name,
          capacity: r.capacity,
          buildingName: r.buildingName || '',
          boardStatus,
          affectedSlots: slotsAtRisk.filter(s => (s.room || '').toLowerCase().trim() === (r.hallNo || '').toLowerCase().trim()).length,
          statusReason: r.statusHistory?.length ? r.statusHistory[r.statusHistory.length - 1].reason : 'Under scheduled maintenance'
        });
      } else {
        // Check if a class is scheduled in this room right now
        const activeSlot = activePeriodNum ? todaySlotsAll.find(s => {
          const start = Number(s.period);
          const span = Math.max(1, Number(s.span || s.duration || 1));
          const isInPeriod = activePeriodNum >= start && activePeriodNum < start + span;
          return isInPeriod &&
            ((s.roomId && String(s.roomId) === String(r._id)) || (s.room && s.room.toLowerCase().trim() === (r.hallNo || '').toLowerCase().trim()));
        }) : null;

        if (activeSlot) {
          const subKey = `${activeSlot.classId}_${activePeriodNum}`;
          const activeSub = subMap.get(subKey);
          const activeOv = overrideMap.get(subKey);
          const subTeacher = activeSub ? (activeSub.substituteName || activeSub.teacherName) : (activeOv?.newSlot?.teacher || '');
          const effectiveSlotTeacher = subTeacher || activeSlot.teacher;

          occupiedNowRooms.push({
            roomId: String(r._id),
            hallNo: r.hallNo,
            name: r.name,
            capacity: r.capacity,
            buildingName: r.buildingName || '',
            className: activeSlot.className,
            subject: activeSlot.subject,
            teacher: effectiveSlotTeacher,
            originalTeacher: activeSlot.teacher,
            boardStatus
          });
        } else {
          freeNowRooms.push({
            roomId: String(r._id),
            hallNo: r.hallNo,
            name: r.name,
            capacity: r.capacity,
            buildingName: r.buildingName || '',
            boardStatus
          });
        }
      }
    });

    // Panel 6: Live Smart Board Errors Stream
    const smartBoardErrors = [];
    smartBoards.forEach(b => {
      const lastHb = b.lastHeartbeatAt ? new Date(b.lastHeartbeatAt).getTime() : 0;
      const diffMin = Math.round((Date.now() - lastHb) / 60000);
      const isOfflineLong = diffMin > 5;

      const hasTelemetryErrors = b.telemetry?.errors && Array.isArray(b.telemetry.errors) && b.telemetry.errors.length > 0;
      const isDisconnected = b.connectionStatus === 'Disconnected' || b.status === 'Maintenance';

      if (isOfflineLong || hasTelemetryErrors || isDisconnected) {
        const assignedRoom = roomMap.get(String(b.roomId)) || { hallNo: b.roomHallNo || 'Unassigned' };
        smartBoardErrors.push({
          boardId: String(b._id),
          boardName: b.boardName,
          deviceId: b.deviceId,
          roomHallNo: assignedRoom.hallNo,
          roomId: b.roomId,
          errorCode: hasTelemetryErrors ? b.telemetry.errors[0].code : (isOfflineLong ? 'ERR_HEARTBEAT_TIMEOUT' : 'ERR_DISCONNECTED'),
          message: hasTelemetryErrors ? b.telemetry.errors[0].message : (isOfflineLong ? `No heartbeat received in ${diffMin} minutes.` : 'Device disconnected from kiosk gateway.'),
          severity: isOfflineLong ? 'critical' : 'warning',
          lastHeartbeat: b.lastHeartbeatAt
        });
      }
    });

    // Panel 7: Live Academic Event Ticker
    const recentLogs = await M.Log.find({
      module: { $in: ['timetable', 'attendance', 'rooms'] }
    }).sort({ createdAt: -1 }).limit(15).lean();

    const eventTicker = recentLogs.map(l => {
      let details = l.details || '';
      if (l.encryptedPayload) {
        const payload = decryptLog(l.encryptedPayload);
        if (payload?.details) details = payload.details;
      }
      return {
        id: String(l._id),
        time: l.createdAt ? new Date(l.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '',
        createdAt: l.createdAt,
        actor: l.performedBy || l.userName || 'System',
        action: l.action || 'Timetable Update',
        details: typeof details === 'string' ? details : JSON.stringify(details),
        category: l.category || 'timetable'
      };
    });

    return res.json({
      ok: true,
      data: {
        env,
        serverTime: now.toISOString(),
        currentTimeStr,
        currentDay,
        targetDate: targetDateStr,
        currentPeriod,
        nextPeriod,
        timingSets: allTimingSets && allTimingSets.length ? allTimingSets : TIMING_SEED,
        disruptions: {
          cancelledCount,
          substitutedCount,
          roomChangedCount,
          uncoveredCount: uncoveredSlotsList.length,
          slotsAtRiskCount: slotsAtRisk.length,
          uncoveredSlots: uncoveredSlotsList
        },
        liveGrid: {
          classes: liveClasses
        },
        absentCoverage,
        unmarkedAlerts: (req.user && (req.user.isTimeTableCoordinator === true || req.user.role === 'ttc') && !['admin', 'sudo'].includes(req.user.role) && !req.user.isHod && req.user.role !== 'controller') ? [] : unmarkedAlerts,
        roomsMap: {
          freeNow: freeNowRooms,
          occupiedNow: occupiedNowRooms,
          maintenance: maintenanceRoomsList
        },
        smartBoardErrors,
        eventTicker
      }
    });

  } catch (err) {
    console.error('[dashboard-cockpit error]:', err);
    return next(err);
  }
}));

// POST /dashboard/nudge-attendance - Nudge faculty to submit attendance for concluded period
router.post('/dashboard/nudge-attendance', authMiddleware, validate(S['POST /dashboard/nudge-attendance']), requireManager, asyncHandler(async (req, res, next) => {
  try {
    const isTtcOnly = req.user && (req.user.isTimeTableCoordinator === true || req.user.role === 'ttc') && !['admin', 'sudo'].includes(req.user.role) && !req.user.isHod && req.user.role !== 'controller';
    if (isTtcOnly) {
      return res.status(403).json({ error: 'Attendance alerts and faculty nudges are restricted to Controller views only.' });
    }

    const { className, period, teacherTrackId, subject, teacherName } = req.body;
    if (!teacherTrackId && !teacherName) {
      return res.status(400).json({ error: 'Teacher trackId or name required to send attendance alert' });
    }

    const message = `Attendance Alert: Attendance submission is pending for ${className || 'Class'} (${period || 'Period'} - ${subject || 'Course'}). Please finalize attendance immediately.`;

    const notif = await sendNotice('att.missing', {
      type: 'attendance-alert',
      priority: 'Urgent',
      from: req.user?.name || 'Academic Coordinator',
      fromRole: 'Coordinator',
      toTeacherTrackId: teacherTrackId || '',
      toTeacherName: teacherName || '',
      message,
      read: false,
      time: new Date()
    }, { reason: 'chosen' });

    await logAction(
      req.user?.trackId || req.user?._id || '',
      req.user?.name || req.user?.fullName || 'Coordinator',
      req.user?.role || 'teacher',
      'ATTENDANCE_NUDGE_SENT',
      `Sent urgent attendance alert to ${teacherName || teacherTrackId} for ${className} ${period}`,
      'attendance',
      'warning',
      req.ip || '127.0.0.1',
      req.user?.sessionId || '',
      { module: 'timetable', subType: 'nudge' }
    );

    res.json({ ok: true, message: `Nudge alert sent to ${teacherName || 'instructor'}.`, data: notif });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// POST /dashboard/quick-assign-substitute - 1-Click quick assign substitute faculty
router.post('/dashboard/quick-assign-substitute', authMiddleware, validate(S['POST /dashboard/quick-assign-substitute']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    const {
      date,
      periodNumber,
      classId,
      className,
      originalTeacherId,
      originalTeacherName,
      substituteTeacherId,
      substituteTeacherName,
      subject,
      room,
      reason
    } = req.body;

    if (!classId || !periodNumber || !substituteTeacherId) {
      return res.status(400).json({ error: 'Class, period number, and substitute teacher are required.' });
    }

    const classDoc = await resolveClassAndCheckDept(req, res, classId);
    if (!classDoc) return;

    if (await isSelfSubstitution(req.user, { teacherId: substituteTeacherId, name: substituteTeacherName })) {
      return res.status(403).json({ error: 'Access denied: cannot assign yourself as substitute.' });
    }

    const targetDate = date ? new Date(date + 'T00:00:00.000Z') : new Date();

    const subReq = await M.SubstitutionRequest.create({
      date: targetDate,
      teacherId: originalTeacherId || '',
      teacherName: originalTeacherName || '',
      status: 'approved',
      approvedBy: req.user?.name || 'Coordinator',
      reason: reason || '1-Click Dashboard Substitution',
      affectedSlots: [{
        classId: classDoc._id,
        className: className || classDoc.name,
        period: Number(periodNumber),
        subject,
        room
      }],
      assignedSubstitutes: [{
        classId: classDoc._id,
        className: className || classDoc.name,
        period: Number(periodNumber),
        substituteId: substituteTeacherId,
        substituteName: substituteTeacherName
      }]
    });

    // Create day-level override
    await M.Override.create({
      date: targetDate,
      classId: classDoc._id,
      period: Number(periodNumber),
      type: 'substitute',
      originalSlot: { teacher: originalTeacherName, subject, room },
      newSlot: { teacher: substituteTeacherName, teacherId: substituteTeacherId, subject, room },
      reason: reason || '1-Click Dashboard Substitution',
      approvedBy: req.user?.name || 'Coordinator',
      requestId: String(subReq._id)
    });

    await logAction(
      req.user?.trackId || req.user?._id || '',
      req.user?.name || req.user?.fullName || 'Coordinator',
      req.user?.role || 'teacher',
      'SUBSTITUTION_ASSIGNED',
      `Assigned substitute ${substituteTeacherName} for ${originalTeacherName} in ${className || classDoc.name} (P${periodNumber})`,
      'timetable',
      'info',
      req.ip || '127.0.0.1',
      req.user?.sessionId || '',
      { module: 'timetable', subType: 'substitution' }
    );

    res.json({ ok: true, message: `Substitute ${substituteTeacherName} assigned successfully.`, data: subReq });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// POST /dashboard/emergency-reassign-room - 1-Click emergency room reallocation
router.post('/dashboard/emergency-reassign-room', authMiddleware, validate(S['POST /dashboard/emergency-reassign-room']), requireManager, requireTimetableContentWrite, asyncHandler(async (req, res, next) => {
  try {
    const { date, periodNumber, classId, className, fromRoom, toRoom, reason } = req.body;

    if (!classId || !toRoom) {
      return res.status(400).json({ error: 'Class and destination room are required.' });
    }

    const classDoc = await resolveClassAndCheckDept(req, res, classId);
    if (!classDoc) return;

    const targetDate = date ? new Date(date + 'T00:00:00.000Z') : new Date();

    const override = await M.Override.create({
      date: targetDate,
      classId: classDoc._id,
      period: Number(periodNumber || 1),
      type: 'room_change',
      originalSlot: { room: fromRoom },
      newSlot: { room: toRoom },
      reason: reason || 'Emergency Room Reassignment from Dashboard',
      approvedBy: req.user?.name || 'Coordinator'
    });

    await logAction(
      req.user?.trackId || req.user?._id || '',
      req.user?.name || req.user?.fullName || 'Coordinator',
      req.user?.role || 'teacher',
      'ROOM_EMERGENCY_REASSIGNED',
      `Emergency room change for ${className || classDoc.name || 'Class'} from ${fromRoom || 'N/A'} to ${toRoom}`,
      'rooms',
      'warning',
      req.ip || '127.0.0.1',
      req.user?.sessionId || '',
      { module: 'timetable', subType: 'room-change' }
    );

    res.json({ ok: true, message: `Room successfully reassigned to ${toRoom}.`, data: override });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Auto-generation failed.'
    });
  }
}));

// ── Production Share Endpoints (Rules: VIEW-6, SHR-4) ──

router.post('/production-shares', authMiddleware, validate(S['POST /production-shares']), asyncHandler(async (req, res, next) => {
  try {
    const { classId, userId, toDeptId, expiresAt, endDate, note } = req.body;
    if (!userId && !toDeptId) {
      return res.status(400).json({ error: 'Target user (userId) or department (toDeptId) is required' });
    }

    const classDoc = await M.Class.findById(classId).lean();
    if (!classDoc) {
      return res.status(404).json({ error: 'Class not found' });
    }

    const classDeptId = classDoc.deptId ? String(classDoc.deptId) : null;
    const caller = await ttAccess.resolveCallerContext(req);

    // Only the coordinator or HOD of the class's department can share (Rule VIEW-6)
    const isCoord = classDeptId ? await ttAccess.isCoordinatorForDept(classDeptId, req.user, caller) : false;
    const isHod = ttAccess.isHodUserRole(req.user, caller) && String(caller.deptId || req.user.deptId) === classDeptId;
    const isSudo = isSudoAdmin(req.user);

    if (!isCoord && !isHod && !isSudo) {
      return res.status(403).json({
        error: "Access denied. Only the coordinator or HOD of the class's department can share its Production timetable (Rule VIEW-6)"
      });
    }

    // Expiry date validation (Rule SHR-4: up to 90 days)
    const rawExp = expiresAt || endDate;
    if (!rawExp) {
      return res.status(400).json({ error: 'Share expiry date (expiresAt) is required (Rule SHR-4)' });
    }
    const expDate = new Date(rawExp);
    if (isNaN(expDate.getTime())) {
      return res.status(400).json({ error: 'Invalid share expiry date format (Rule SHR-4)' });
    }
    const now = new Date();
    if (expDate <= now) {
      return res.status(400).json({ error: 'Share expiry date must be in the future (Rule SHR-4)' });
    }
    if (expDate.getTime() - now.getTime() > ttAccess.NINETY_DAYS_MS) {
      return res.status(400).json({ error: 'Share expiry date cannot exceed 90 days from today (Rule SHR-4)' });
    }

    let targetUserName = '';
    if (userId && M.User && typeof M.User.findById === 'function') {
      const uDoc = await M.User.findById(userId).lean();
      if (uDoc) targetUserName = uDoc.name || uDoc.username || '';
    }

    const share = await M.WorkspaceShare.create({
      scope: 'production',
      classId: classDoc._id,
      scopeClassIds: [classDoc._id],
      userId: userId || null,
      userName: targetUserName,
      toDeptId: toDeptId || null,
      level: 'view',
      editorMode: 'full',
      kind: 'manual',
      source: 'direct',
      status: 'active',
      expiresAt: expDate,
      endsAt: expDate,
      sharedBy: { id: req.user._id, name: req.user.name || req.user.fullName || '' },
      note: note ? sanitizeToString(note) : ''
    });

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || 'User',
      req.user.role || 'teacher',
      'Timetable Production Shared',
      `Shared ${classDoc.name} in Production (read-only until ${expDate.toISOString().slice(0, 10)})`,
      'timetable',
      'info',
      req.ip || '127.0.0.1',
      req.sessionID || '',
      { classId: classDoc._id, className: classDoc.name, shareId: share._id, expiresAt: expDate }
    );

    res.status(201).json({ ok: true, data: share });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500).json({
      error: 'Failed to create production share.'
    });
  }
}));

router.get('/production-shares', authMiddleware, validate(S['GET /production-shares']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'student') {
      return res.status(403).json({ error: 'Access denied: Students cannot view timetable shares' });
    }
    const filter = { scope: 'production', status: 'active' };
    if (req.query.classId) {
      filter.classId = sanitizeToObjectId(req.query.classId);
    }
    if (!isInstPrivilegedReader(req) && (req.user.deptId || req.user.deptCode)) {
      const deptClassIds = await getCallerDeptClassIds(req);
      if (filter.classId) {
        if (!deptClassIds.some(id => String(id) === String(filter.classId))) {
          return res.status(403).json({ error: 'Access denied: Class is outside your department scope' });
        }
      } else {
        filter.$or = [
          { classId: { $in: deptClassIds } },
          ...(req.user._id ? [{ createdBy: req.user._id }] : [])
        ];
      }
    }
    const shares = await M.WorkspaceShare.find(filter).sort({ createdAt: -1 }).lean();
    res.json({ ok: true, data: shares });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(500).json({ error: 'Failed to retrieve production shares.' });
  }
}));

router.delete('/production-shares/:id', authMiddleware, validate(S['DELETE /production-shares/:id']), asyncHandler(async (req, res, next) => {
  try {
    const shareId = sanitizeToObjectId(req.params.id);
    const share = await M.WorkspaceShare.findById(shareId);
    if (!share) return res.status(404).json({ error: 'Share not found' });

    const classDoc = await M.Class.findById(share.classId).lean();
    const classDeptId = classDoc?.deptId ? String(classDoc.deptId) : null;
    const caller = await ttAccess.resolveCallerContext(req);

    const isCoord = classDeptId ? await ttAccess.isCoordinatorForDept(classDeptId, req.user, caller) : false;
    const isHod = ttAccess.isHodUserRole(req.user, caller) && String(caller.deptId || req.user.deptId) === classDeptId;
    const isSudo = isSudoAdmin(req.user);

    if (!isCoord && !isHod && !isSudo) {
      return res.status(403).json({ error: 'Access denied. Only the department coordinator or HOD can revoke this share.' });
    }

    share.status = 'revoked';
    share.revokedAt = new Date();
    await share.save();

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || 'User',
      req.user.role || 'teacher',
      'Timetable Production Share Revoked',
      `Revoked Production share for ${classDoc?.name || share.classId}`,
      'timetable',
      'info',
      req.ip || '127.0.0.1',
      req.sessionID || '',
      { shareId: share._id, classId: share.classId }
    );

    res.json({ ok: true, message: 'Production share revoked successfully.' });
  } catch (err) {
    if (typeof next === 'function') return next(err);
    return res.status(500).json({ error: 'Failed to revoke production share.' });
  }
}));

// ─── PERSONAL TIMETABLE CALENDAR EXPORT (.ics) — FEATURE-FLAGGED (DEFAULT OFF) ──
router.get('/personal-ics', authMiddleware, asyncHandler(async (req, res, next) => {
  try {
    const { getSetting } = require('../utils/settingsCache');
    const modelsCfg = (await getSetting('models')) || {};
    if (modelsCfg.modelPersonalIcsExport !== true) {
      return res.status(403).json({ error: 'Personal timetable calendar (.ics) export is currently disabled in Settings.' });
    }

    const DAY_BYDAY = { Monday: 'MO', Tuesday: 'TU', Wednesday: 'WE', Thursday: 'TH', Friday: 'FR', Saturday: 'SA' };
    const DAY_OFFSET = { Monday: 0, Tuesday: 1, Wednesday: 2, Thursday: 3, Friday: 4, Saturday: 5 };
    const DEFAULT_TIMES = {
      1: ['083000', '093000'], 2: ['093000', '103000'], 3: ['104500', '114500'], 4: ['114500', '124500'],
      5: ['133000', '142500'], 6: ['142500', '152000'], 7: ['152000', '161500'], 8: ['161500', '171000']
    };

    const timingSet = await M.TimingSet.findOne({ isDefault: true }).lean().catch(() => null);
    const periodTimes = { ...DEFAULT_TIMES };
    if (timingSet && Array.isArray(timingSet.periods)) {
      timingSet.periods.forEach(p => {
        const num = Number(p.periodNumber || p.period || p.index);
        if (num > 0 && p.startTime && p.endTime) {
          const st = String(p.startTime).replace(':', '').padEnd(6, '0').slice(0, 6);
          const en = String(p.endTime).replace(':', '').padEnd(6, '0').slice(0, 6);
          if (/^\d{6}$/.test(st) && /^\d{6}$/.test(en)) periodTimes[num] = [st, en];
        }
      });
    }

    const escIcs = (s) => String(s == null ? '' : s)
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r?\n/g, '\\n');

    const isStudent = req.user.role === 'student' || req.user.kind === 'student';
    const events = [];

    if (isStudent) {
      const stu = await M.Student.findById(req.user._id).select('classId className').lean();
      if (stu && stu.classId) {
        const tt = await M.SectionTimetable.findOne({ classId: stu.classId }).lean();
        if (tt && tt.slots) {
          const slotsObj = tt.slots instanceof Map ? Object.fromEntries(tt.slots) : tt.slots;
          Object.keys(DAY_BYDAY).forEach(day => {
            const dv = slotsObj[day] || slotsObj[day.toLowerCase()];
            if (!dv || typeof dv !== 'object') return;
            const entries = Array.isArray(dv) ? dv.map((e, i) => [i + 1, e]) : Object.entries(dv);
            entries.forEach(([pk, e]) => {
              if (!e || (!e.subject && !e.subjectName)) return;
              const pNum = Number(e.period || e.periodNumber || String(pk).replace(/^\D+/, ''));
              if (!pNum) return;
              events.push({
                day,
                period: pNum,
                summary: `${e.subject || e.subjectName}${e.teacher || e.teacherName ? ' — ' + (e.teacher || e.teacherName) : ''}`,
                location: e.hall || e.hallNo || e.room || '',
                description: `Class: ${tt.className || stu.className || ''} | Period P${pNum}`
              });
            });
          });
        }
      }
    } else {
      const tId = String(req.user._id || '');
      const tTr = String(req.user.trackId || '').trim().toLowerCase();
      const tNm = String(req.user.fullName || req.user.name || '').trim().toLowerCase();
      const allTT = await M.SectionTimetable.find({}).lean();
      allTT.forEach(tt => {
        const slotsObj = tt.slots instanceof Map ? Object.fromEntries(tt.slots) : (tt.slots || {});
        Object.keys(DAY_BYDAY).forEach(day => {
          const dv = slotsObj[day] || slotsObj[day.toLowerCase()];
          if (!dv || typeof dv !== 'object') return;
          const entries = Array.isArray(dv) ? dv.map((e, i) => [i + 1, e]) : Object.entries(dv);
          entries.forEach(([pk, e]) => {
            if (!e || (!e.subject && !e.subjectName)) return;
            const match = (tId && e.teacherId && String(e.teacherId) === tId) ||
              (tTr && e.teacherTrackId && String(e.teacherTrackId).trim().toLowerCase() === tTr) ||
              (tNm && String(e.teacher || e.teacherName || '').trim().toLowerCase() === tNm);
            if (!match) return;
            const pNum = Number(e.period || e.periodNumber || String(pk).replace(/^\D+/, ''));
            if (!pNum) return;
            events.push({
              day,
              period: pNum,
              summary: `${e.subject || e.subjectName} (${tt.className || 'Class'})`,
              location: e.hall || e.hallNo || e.room || '',
              description: `Class: ${tt.className || ''} | Period P${pNum}`
            });
          });
        });
      });
    }

    // Anchor recurrence to the Monday of the current week
    const now = new Date();
    const dow = now.getDay(); // 0=Sun..6=Sat
    const diffToMon = dow === 0 ? 1 : (1 - dow);
    const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMon);
    const stamp = now.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Muster//Personal Timetable//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'X-WR-CALNAME:Muster Personal Timetable'
    ];

    events.forEach((ev, idx) => {
      const dt = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + (DAY_OFFSET[ev.day] || 0));
      const ymd = `${dt.getFullYear()}${String(dt.getMonth() + 1).padStart(2, '0')}${String(dt.getDate()).padStart(2, '0')}`;
      const [st, en] = periodTimes[ev.period] || ['090000', '100000'];
      lines.push('BEGIN:VEVENT');
      lines.push(`UID:muster-tt-${String(req.user._id || 'user')}-${ev.day}-p${ev.period}-${idx}@muster`);
      lines.push(`DTSTAMP:${stamp}`);
      lines.push(`DTSTART:${ymd}T${st}`);
      lines.push(`DTEND:${ymd}T${en}`);
      lines.push(`RRULE:FREQ=WEEKLY;BYDAY=${DAY_BYDAY[ev.day] || 'MO'}`);
      lines.push(`SUMMARY:${escIcs(ev.summary)}`);
      if (ev.location) lines.push(`LOCATION:${escIcs(ev.location)}`);
      lines.push(`DESCRIPTION:${escIcs(ev.description)}`);
      lines.push('END:VEVENT');
    });

    lines.push('END:VCALENDAR');
    const icsBody = lines.join('\r\n') + '\r\n';
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="Muster_Timetable.ics"');
    return res.send(icsBody);
  } catch (err) {
    console.error('[Personal ICS Export Error]:', err);
    return next(err);
  }
}));

router.getSlotSource = getSlotSource;
module.exports = router;
