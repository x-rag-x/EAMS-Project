const { buildSearch, escapeRegex } = require('../utils/search');
const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const { authMiddleware, requirePage, assertInScope, isSudo } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/undo.schema');
const { logAction } = require('../utils/logAction');
const countService = require('../services/countService');
const { isAdminUser, isSudoAdmin, isSuperAdmin, isSubAdmin, isPrincipalUser, hasSpecial } = require('../utils/access');
const { checkModuleGuard, checkControlPortalGuard } = require('../middleware/portalGuard');

router.use(authMiddleware, checkControlPortalGuard, checkModuleGuard('modelUndo', 'Undo System'));

function getUndoEntryDept(entry) {
  const snap = entry?.snapshot;
  if (!snap || typeof snap !== 'object') return null;
  return snap.deptId || snap.department || snap.deptName ||
    snap.roleDoc?.deptId || snap.roleDoc?.department || snap.roleDoc?.deptName ||
    snap.user?.deptId || snap.user?.department || null;
}

function isUndoEntryAdmin(entry) {
  const col = String(entry?.collectionName || '').toLowerCase().trim();
  const snap = entry?.snapshot;
  if (!snap || typeof snap !== 'object') return false;
  if (!['teachers', 'teacher', 'users', 'user'].includes(col)) return false;
  const targets = [snap, snap.roleDoc, snap.user].filter(Boolean);
  return targets.some(t =>
    isAdminUser(t) ||
    isSudoAdmin(t) ||
    isSuperAdmin(t) ||
    isSubAdmin(t) ||
    isPrincipalUser(t) ||
    hasSpecial(t, 'isAdmin') ||
    hasSpecial(t, 'isPrincipal') ||
    ['admin', 'sudo'].includes(t.role) ||
    (t.pageRights && Array.isArray(t.pageRights.grants) && t.pageRights.grants.length > 0) ||
    (Array.isArray(t.pageRights) && t.pageRights.length > 0)
  );
}

function canAccessUndoEntry(req, entry) {
  if (isSudo(req)) return true;
  if (isUndoEntryAdmin(entry)) return false;
  if (req.scope?.type === 'institution') return true;
  const dept = getUndoEntryDept(entry);
  if (!dept) return false;
  return assertInScope(req, dept);
}

/**
 * Helper: Restore a single UndoLog entry into its corresponding database collection
 */
async function restoreSingleEntry(entry, reqUser, reqIp, reqSessionId, req = null) {
  if (isUndoEntryAdmin(entry) && !isSudo(req || reqUser)) {
    const err = new Error('Access denied: Only Sudo Admin can restore administrator accounts');
    err.status = 403;
    throw err;
  }
  if (req && !canAccessUndoEntry(req, entry)) {
    const err = new Error('Access denied: Recycle bin entry is outside your department scope');
    err.status = 403;
    throw err;
  }
  const snap = entry.snapshot;
  if (!snap || typeof snap !== 'object') {
    throw new Error('Corrupted or empty snapshot in recycle bin entry');
  }

  const callerIsSudo = isSudo(req || reqUser);
  function assertSafeUserReactivation(existingUser, expectedTrackId, expectedRole = null) {
    if (!existingUser) return;
    if (existingUser.trackId && expectedTrackId && String(existingUser.trackId) !== String(expectedTrackId)) {
      const err = new Error('Username already belongs to a different account');
      err.status = 409;
      throw err;
    }
    if (expectedRole && existingUser.role && existingUser.role !== expectedRole && !['teacher', 'hod', 'admin'].includes(expectedRole)) {
      const err = new Error(`Username belongs to an incompatible role (${existingUser.role})`);
      err.status = 409;
      throw err;
    }
    const hasElevatedUserPriv = Boolean(
      isSudoAdmin(existingUser) ||
      isPrincipalUser(existingUser) ||
      isSuperAdmin(existingUser) ||
      isSubAdmin(existingUser) ||
      isAdminUser(existingUser) ||
      ['admin', 'sudo', 'principal'].includes(existingUser.role)
    );
    if (hasElevatedUserPriv && !callerIsSudo) {
      const err = new Error('Access denied: Cannot reactivate an administrator or privileged account without Sudo Admin privilege');
      err.status = 403;
      throw err;
    }
  }

  const { _id, __v, createdAt, updatedAt, ...cleanBody } = snap;
  let restored = null;
  const col = String(entry.collectionName || '').toLowerCase().trim();

  // Helper to preserve original _id if free, otherwise let Mongo generate a fresh _id
  async function insertWithIdPreservation(Model, body, origId) {
    if (origId) {
      try {
        const existing = await Model.findById(origId).lean();
        if (!existing) {
          return await Model.create({ ...body, _id: origId });
        }
      } catch (_) {
        // If query fails, fall back to creation without _id
      }
    }
    return await Model.create(body);
  }

  if (col === 'departments' || col === 'department' || col === 'depts') {
    restored = await insertWithIdPreservation(M.Department, cleanBody, _id);
    await Promise.resolve(countService.modifyCount && countService.modifyCount('departments', 1)).catch(() => {});
  } else if (col === 'classes' || col === 'class') {
    restored = await insertWithIdPreservation(M.Class, cleanBody, _id);
    await Promise.resolve(countService.modifyCount && countService.modifyCount('classes', 1)).catch(() => {});
  } else if (col === 'subjects' || col === 'subject') {
    restored = await insertWithIdPreservation(M.Subject, cleanBody, _id);
    await Promise.resolve(countService.modifyCount && countService.modifyCount('subjects', 1)).catch(() => {});
  } else if (col === 'students' || col === 'student') {
    restored = await insertWithIdPreservation(M.Student, cleanBody, _id);
    await Promise.resolve(countService.modifyCount && countService.modifyCount('students', 1)).catch(() => {});
    // Reactivate or recreate shadow user
    const uName = restored.username || cleanBody.username;
    if (uName) {
      const existingUser = await M.User.findOne({ username: uName });
      if (existingUser) {
        assertSafeUserReactivation(existingUser, restored.trackId || cleanBody.trackId, 'student');
        existingUser.status = 'active';
        existingUser.failedLogins = 0;
        existingUser.lockedUntil = null;
        await existingUser.save();
      } else {
        await M.User.create({
          username: uName,
          role: 'student',
          trackId: restored.trackId || cleanBody.trackId,
          status: 'active',
          password: cleanBody.password || '$2b$10$abcdefghijklmnopqrstuu' // safe fallback
        }).catch(() => {});
      }
    }
  } else if (col === 'teachers' || col === 'teacher') {
    const teacherData = {
      ...cleanBody,
      fullName: cleanBody.fullName || cleanBody.name,
      employeeNo: cleanBody.employeeNo || cleanBody.empId,
      department: cleanBody.department || cleanBody.dept,
      designation: cleanBody.designation || cleanBody.desig
    };
    restored = await insertWithIdPreservation(M.Teacher, teacherData, _id);
    await Promise.resolve(countService.modifyCount && countService.modifyCount('teachers', 1)).catch(() => {});
    const uName = restored.username || cleanBody.username;
    let teacherBecameActive = false;
    if (uName) {
      const existingUser = await M.User.findOne({ username: uName });
      if (existingUser) {
        assertSafeUserReactivation(existingUser, restored.trackId || cleanBody.trackId, 'teacher');
        teacherBecameActive = existingUser.status !== 'active';
        existingUser.status = 'active';
        existingUser.failedLogins = 0;
        existingUser.lockedUntil = null;
        await existingUser.save();
      } else {
        await M.User.create({
          username: uName,
          role: 'teacher',
          trackId: restored.trackId || cleanBody.trackId,
          status: 'active',
          password: cleanBody.password || '$2b$10$abcdefghijklmnopqrstuu'
        }).catch(() => {});
        teacherBecameActive = true;
      }
    }
    if (teacherBecameActive) {
      await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', 1)).catch(() => {});
    }
  } else if (col === 'users' || col === 'user') {
    // Snapshot has { user: {...}, roleDoc: {...} } or user directly
    const userSnapshot = snap.user ? snap.user : cleanBody;
    const roleDocSnapshot = snap.roleDoc || null;
    const { _id: uId, __v: uV, ...cleanUserData } = userSnapshot;

    let targetUser = await M.User.findOne({ username: userSnapshot.username });
    let userBecameActive = false;
    if (targetUser) {
      assertSafeUserReactivation(targetUser, userSnapshot.trackId, userSnapshot.role || null);
      userBecameActive = targetUser.status !== 'active';
      targetUser.status = 'active';
      targetUser.online = false;
      targetUser.failedLogins = 0;
      targetUser.lockedUntil = null;
      await targetUser.save();
      restored = targetUser;
    } else {
      restored = await M.User.create({
        ...cleanUserData,
        status: 'active'
      });
      userBecameActive = true;
    }

    if (userSnapshot.role === 'teacher' && userBecameActive) {
      await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', 1)).catch(() => {});
    }

    // Restore associated role document if available
    if (roleDocSnapshot && typeof roleDocSnapshot === 'object') {
      const { _id: rId, __v: rV, ...cleanRoleData } = roleDocSnapshot;
      if (userSnapshot.role === 'student' && M.Student) {
        const existStu = await M.Student.findOne({ $or: [{ username: userSnapshot.username }, { trackId: userSnapshot.trackId }] });
        if (!existStu) {
          await insertWithIdPreservation(M.Student, cleanRoleData, rId);
          await Promise.resolve(countService.modifyCount && countService.modifyCount('students', 1)).catch(() => {});
        }
      } else if (userSnapshot.role === 'teacher' && M.Teacher) {
        const existTeach = await M.Teacher.findOne({ $or: [{ username: userSnapshot.username }, { trackId: userSnapshot.trackId }] });
        if (!existTeach) {
          await insertWithIdPreservation(M.Teacher, cleanRoleData, rId);
          await Promise.resolve(countService.modifyCount && countService.modifyCount('teachers', 1)).catch(() => {});
        }
      }
    }
  } else if (col === 'years' || col === 'year') {
    if (snap.yearId && snap.regulation) {
      const targetYear = await M.Year.findById(snap.yearId);
      if (targetYear) {
        if (!targetYear.regulations.some(r => r.code === snap.regulation.code)) {
          targetYear.regulations.push(snap.regulation);
          await targetYear.save();
        }
        restored = targetYear;
      } else {
        throw new Error('Associated academic year no longer exists');
      }
    } else {
      restored = await insertWithIdPreservation(M.Year, cleanBody, _id);
    }
  } else if (col === 'assignments' || col === 'assignment') {
    restored = await insertWithIdPreservation(M.Assignment, cleanBody, _id);
  } else if (col === 'exams' || col === 'exam') {
    restored = await insertWithIdPreservation(M.Exam, cleanBody, _id);
  } else if (col === 'timetable' || col === 'timetables') {
    restored = await insertWithIdPreservation(M.Timetable, cleanBody, _id);
  } else if (col === 'rooms' || col === 'room') {
    restored = await insertWithIdPreservation(M.Room, cleanBody, _id);
  } else if (col === 'calendar' || col === 'calendardays' || col === 'calendarday') {
    restored = await insertWithIdPreservation(M.CalendarDay, cleanBody, _id);
  } else if (col === 'notifications' || col === 'notification') {
    restored = await insertWithIdPreservation(M.Notification, cleanBody, _id);
  } else if (col === 'attendance' || col === 'classattendance') {
    restored = await insertWithIdPreservation(M.ClassAttendance, cleanBody, _id);
    await Promise.resolve(countService.modifyCount && countService.modifyCount('attendanceRecords', 1)).catch(() => {});
  } else if (col === 'templates' || col === 'exporttemplate') {
    restored = await insertWithIdPreservation(M.ExportTemplate, cleanBody, _id);
  } else {
    // Dynamic fallback for any other collection model in barrel
    const capitalized = col.charAt(0).toUpperCase() + col.slice(1).replace(/s$/, '');
    if (M[capitalized]) {
      restored = await insertWithIdPreservation(M[capitalized], cleanBody, _id);
    } else {
      throw new Error(`Cannot restore unsupported collection: ${entry.collectionName}`);
    }
  }

  // Remove from UndoLog
  await M.UndoLog.findByIdAndDelete(entry._id);

  // Emit audit log
  await logAction(
    reqUser.trackId || reqUser._id,
    reqUser.name || reqUser.username || 'Admin',
    reqUser.role || 'admin',
    'Recycle Bin Record Restored',
    entry.label,
    'data',
    'info',
    reqIp,
    reqSessionId,
    {
      module: 'control',
      subType: 'recycle-restore',
      collectionName: entry.collectionName,
      restoredId: restored?._id || _id,
      trackId: reqUser.trackId
    }
  );

  return { restored, label: entry.label, collectionName: entry.collectionName };
}

/**
 * GET /api/undo or /api/recycle-bin
 * Returns all active recycle bin entries with filtering, search, and metrics
 */
router.get('/', authMiddleware, validate(S['GET /']), requirePage('control', 'view'), asyncHandler(async (req, res, next) => {
  try {
    const now = new Date();
    const filter = {
      $or: [
        { expiresAt: { $gt: now } },
        { expiresAt: { $gt: now.toISOString() } },
        { expiresAt: null },
        { expiresAt: { $exists: false } }
      ]
    };

    // Category filter
    const category = (req.query.category || req.query.collection || '').toLowerCase().trim();
    if (category && category !== 'all') {
      filter.collectionName = new RegExp(`^${escapeRegex(category)}`, 'i');
    }

    // Search query
    const rawSearch = req.query.q !== undefined && req.query.q !== '' ? req.query.q : req.query.search;
    if (rawSearch !== undefined && rawSearch !== '') {
      if (typeof rawSearch !== 'string') {
        return res.status(400).json({ error: 'Search term must be a string' });
      }
      let clauses;
      try {
        clauses = buildSearch(['label', 'deletedBy', 'collectionName'], rawSearch);
      } catch (searchErr) {
        return next(searchErr);
      }
      if (clauses) {
        filter.$and = filter.$and || [];
        filter.$and.push({ $or: clauses });
      }
    }

    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 200));
    const rawItems = await M.UndoLog.find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();
    const items = rawItems.filter(it => canAccessUndoEntry(req, it));

    // Compute live stats across all unexpired entries in scope
    const rawAllActive = await M.UndoLog.find({
      $or: [
        { expiresAt: { $gt: now } },
        { expiresAt: { $gt: now.toISOString() } },
        { expiresAt: null },
        { expiresAt: { $exists: false } }
      ]
    }).select('collectionName expiresAt createdAt label snapshot').lean();
    const allActive = rawAllActive.filter(it => canAccessUndoEntry(req, it));

    const categoryCounts = {};
    let expiringSoonCount = 0;
    const twoDaysMs = 2 * 24 * 60 * 60 * 1000;

    for (const item of allActive) {
      const c = (item.collectionName || 'other').toLowerCase();
      categoryCounts[c] = (categoryCounts[c] || 0) + 1;
      if (item.expiresAt) {
        const exp = new Date(item.expiresAt).getTime();
        if (exp - Date.now() <= twoDaysMs) {
          expiringSoonCount++;
        }
      }
    }

    const stats = {
      total: allActive.length,
      expiringSoon: expiringSoonCount,
      categoryCounts,
      retentionDays: 10,
      newest: allActive.length ? allActive[0].createdAt : null
    };

    // Support both direct items response and enriched payload
    if (req.query.plain === '1' || req.query.legacy === '1') {
      return res.json(items);
    }

    res.json({
      ok: true,
      items,
      stats
    });
  } catch (err) {
    return next(err);
  }
}));

/**
 * GET /api/undo/:id/preview
 * Compute linked records and restoration conflict checks for a Recycle Bin item
 */
router.get('/:id/preview', authMiddleware, validate(S['GET /:id/preview']), requirePage('control', 'view'), asyncHandler(async (req, res, next) => {
  try {
    const entry = await M.UndoLog.findById(req.params.id).lean();
    if (!entry) {
      return res.status(404).json({ error: 'Recycle bin item not found or expired' });
    }
    if (!canAccessUndoEntry(req, entry)) {
      return res.status(403).json({ error: 'Access denied: Recycle bin item is outside your scope or requires Sudo Admin' });
    }

    const col = String(entry.collectionName || '').toLowerCase().trim();
    const snap = entry.snapshot || {};
    const origId = snap._id;
    const nowMs = Date.now();
    const expMs = entry.expiresAt ? new Date(entry.expiresAt).getTime() : (nowMs + 10 * 86400000);
    const daysLeft = Math.max(0, Math.ceil((expMs - nowMs) / 86400000));

    const linkedRecords = [];
    const checks = [];
    let linkedCount = 0;

    if (col === 'classes' || col === 'class') {
      linkedRecords.push({ label: 'Class record', countLabel: '1', ok: true });
      const className = snap.className || snap.name || '';
      const subjCount = origId && M.Subject ? await M.Subject.countDocuments({ $or: [{ classId: origId }, { classIds: origId }] }).catch(() => 0) : 0;
      const binSubjCount = origId ? await M.UndoLog.countDocuments({ collectionName: { $regex: /^subject/i }, 'snapshot.classId': origId }).catch(() => 0) : 0;
      const totalSubj = subjCount + binSubjCount;
      const ttCount = origId && M.Timetable ? await M.Timetable.countDocuments({ classId: origId }).catch(() => 0) : 0;
      const stuCount = origId && M.Student ? await M.Student.countDocuments({ classId: origId }).catch(() => 0) : 0;
      linkedCount = totalSubj + ttCount;
      linkedRecords.push({ label: 'Subjects linked', countLabel: String(totalSubj), ok: true });
      linkedRecords.push({ label: 'Timetable', countLabel: ttCount ? `${ttCount} draft${ttCount === 1 ? '' : 's'}` : '0', ok: true });
      linkedRecords.push({ label: 'Students in the class', countLabel: `${stuCount} · not deleted`, ok: true });

      const nameConflict = className && M.Class
        ? await M.Class.findOne({ $or: [{ className }, { name: className }], ...(origId ? { _id: { $ne: origId } } : {}) }).select('_id').lean().catch(() => null)
        : null;
      checks.push({
        label: 'No other class uses this name',
        detail: nameConflict ? 'Name conflict' : 'Clear',
        status: nameConflict ? 'conflict' : 'ok'
      });

      const advId = snap.advisorId || snap.classAdvisorId || null;
      let advisorName = snap.advisorName || 'None assigned';
      let advisorOk = true;
      if (advId && M.Teacher) {
        const adv = await M.Teacher.findById(advId).select('fullName name active').lean().catch(() => null);
        if (adv) {
          advisorName = adv.fullName || adv.name || advisorName;
          advisorOk = adv.active !== false;
        } else {
          advisorName = 'Advisor removed';
          advisorOk = false;
        }
      }
      checks.push({
        label: 'Advisor is still active',
        detail: advisorName,
        status: advisorOk ? 'ok' : 'warn'
      });
    } else if (col === 'departments' || col === 'department' || col === 'depts') {
      linkedRecords.push({ label: 'Department record', countLabel: '1', ok: true });
      const deptFilter = origId ? { $or: [{ deptId: origId }, { department: snap.name || snap.code }] } : { department: snap.name || snap.code };
      const [clsCount, subjCount, stuCount, tchCount] = await Promise.all([
        M.Class ? M.Class.countDocuments(deptFilter).catch(() => 0) : 0,
        M.Subject ? M.Subject.countDocuments(deptFilter).catch(() => 0) : 0,
        M.Student ? M.Student.countDocuments(deptFilter).catch(() => 0) : 0,
        M.Teacher ? M.Teacher.countDocuments(deptFilter).catch(() => 0) : 0
      ]);
      linkedCount = clsCount + subjCount;
      linkedRecords.push({ label: 'Classes in department', countLabel: String(clsCount), ok: true });
      linkedRecords.push({ label: 'Subjects linked', countLabel: String(subjCount), ok: true });
      linkedRecords.push({ label: 'Students & staff', countLabel: `${stuCount + tchCount} · linked`, ok: true });

      const deptCode = snap.code || snap.deptCode || '';
      const conflict = (snap.name || deptCode) && M.Department
        ? await M.Department.findOne({ $or: [...(snap.name ? [{ name: snap.name }] : []), ...(deptCode ? [{ code: deptCode }] : [])], ...(origId ? { _id: { $ne: origId } } : {}) }).select('_id').lean().catch(() => null)
        : null;
      checks.push({
        label: 'Department name & code are free',
        detail: conflict ? 'Conflict' : 'Clear',
        status: conflict ? 'conflict' : 'ok'
      });
    } else if (col === 'students' || col === 'student') {
      linkedRecords.push({ label: 'Student record', countLabel: '1', ok: true });
      linkedRecords.push({ label: 'Login account', countLabel: snap.username ? '1 · reactivated' : 'None', ok: true });
      const attCount = snap.trackId && M.StudentAttendance
        ? await M.StudentAttendance.countDocuments({ studentTrackId: snap.trackId }).catch(() => 0)
        : 0;
      linkedRecords.push({ label: 'Attendance history', countLabel: `${attCount} · intact`, ok: true });
      linkedCount = snap.username ? 1 : 0;

      const uConflict = snap.username && M.User
        ? await M.User.findOne({ username: snap.username, ...(snap.trackId ? { trackId: { $ne: snap.trackId } } : {}) }).select('_id').lean().catch(() => null)
        : null;
      checks.push({
        label: 'Username is available',
        detail: uConflict ? 'In use' : 'Clear',
        status: uConflict ? 'conflict' : 'ok'
      });
      if (snap.classId && M.Class) {
        const cls = await M.Class.findById(snap.classId).select('className name').lean().catch(() => null);
        checks.push({
          label: 'Parent class exists',
          detail: cls ? (cls.className || cls.name || 'Active') : 'Missing',
          status: cls ? 'ok' : 'warn'
        });
      }
    } else if (col === 'teachers' || col === 'teacher') {
      linkedRecords.push({ label: 'Teacher profile', countLabel: '1', ok: true });
      linkedRecords.push({ label: 'Login account', countLabel: snap.username ? '1 · reactivated' : 'None', ok: true });
      const asgnCount = origId && M.Assignment
        ? await M.Assignment.countDocuments({ teacherId: origId }).catch(() => 0)
        : 0;
      linkedRecords.push({ label: 'Class assignments', countLabel: String(asgnCount), ok: true });
      linkedCount = (snap.username ? 1 : 0) + asgnCount;

      const uConflict = snap.username && M.User
        ? await M.User.findOne({ username: snap.username, ...(snap.trackId ? { trackId: { $ne: snap.trackId } } : {}) }).select('_id').lean().catch(() => null)
        : null;
      checks.push({
        label: 'Username is available',
        detail: uConflict ? 'In use' : 'Clear',
        status: uConflict ? 'conflict' : 'ok'
      });
    } else if (col === 'subjects' || col === 'subject') {
      linkedRecords.push({ label: 'Subject record', countLabel: '1', ok: true });
      const asgnCount = origId && M.Assignment ? await M.Assignment.countDocuments({ subjectId: origId }).catch(() => 0) : 0;
      linkedRecords.push({ label: 'Faculty assignments', countLabel: String(asgnCount), ok: true });
      linkedCount = asgnCount;
      const sConflict = (snap.code || snap.subjectCode) && M.Subject
        ? await M.Subject.findOne({ $or: [{ code: snap.code || snap.subjectCode }, { subjectCode: snap.code || snap.subjectCode }], ...(origId ? { _id: { $ne: origId } } : {}) }).select('_id').lean().catch(() => null)
        : null;
      checks.push({
        label: 'Subject code is free',
        detail: sConflict ? 'Conflict' : 'Clear',
        status: sConflict ? 'conflict' : 'ok'
      });
    } else {
      linkedRecords.push({ label: `${entry.collectionName || 'Record'} snapshot`, countLabel: '1', ok: true });
      checks.push({ label: 'Ready to restore', detail: 'Clear', status: 'ok' });
    }

    res.json({
      ok: true,
      data: {
        id: String(entry._id),
        collectionName: entry.collectionName,
        label: entry.label,
        deletedBy: entry.deletedBy || 'admin',
        createdAt: entry.createdAt,
        expiresAt: entry.expiresAt,
        daysLeft,
        linkedCount,
        linkedRecords,
        checks
      }
    });
  } catch (err) {
    return next(err);
  }
}));

/**
 * GET /api/undo/:id
 * Retrieve details and raw snapshot of a single deleted item for inspection
 */
router.get('/:id', authMiddleware, validate(S['GET /:id']), requirePage('control', 'view'), asyncHandler(async (req, res, next) => {
  try {
    const entry = await M.UndoLog.findById(req.params.id).lean();
    if (!entry) {
      return res.status(404).json({ error: 'Recycle bin item not found or expired' });
    }
    if (!canAccessUndoEntry(req, entry)) {
      return res.status(403).json({ error: 'Access denied: Recycle bin item is outside your scope or requires Sudo Admin' });
    }
    res.json({ ok: true, entry });
  } catch (err) {
    return next(err);
  }
}));

/**
 * POST /api/undo/bulk-restore
 * Restore multiple items in batch
 */
router.post('/bulk-restore', authMiddleware, validate(S['POST /bulk-restore']), requirePage('control', 'edit'), asyncHandler(async (req, res, next) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || !ids.length) {
      return res.status(400).json({ error: 'Array of item IDs required for bulk restore' });
    }

    const results = { restored: [], failed: [] };
    for (const id of ids) {
      try {
        const entry = await M.UndoLog.findById(id).lean();
        if (!entry) {
          results.failed.push({ id, error: 'Item not found' });
          continue;
        }
        const outcome = await restoreSingleEntry(entry, req.user, req.ip, req.user.sessionId, req);
        results.restored.push({ id, label: outcome.label });
      } catch (e) {
        results.failed.push({ id, error: e.message });
      }
    }

    res.json({
      ok: true,
      restoredCount: results.restored.length,
      failedCount: results.failed.length,
      results
    });
  } catch (err) {
    return next(err);
  }
}));

/**
 * POST /api/undo/bulk-delete or DELETE /api/undo/bulk
 * Permanently delete multiple items
 */
const bulkDeleteHandler = asyncHandler(async (req, res, next) => {
  try {
    const ids = req.body?.ids || req.query?.ids;
    const idArray = Array.isArray(ids) ? ids : (typeof ids === 'string' ? ids.split(',') : []);
    if (!idArray.length) {
      return res.status(400).json({ error: 'Array of item IDs required for bulk deletion' });
    }

    const items = await M.UndoLog.find({ _id: { $in: idArray } }).lean();
    const unauthorized = items.find(it => !canAccessUndoEntry(req, it));
    if (unauthorized) {
      return res.status(403).json({ error: 'Access denied: One or more recycle bin items are outside your scope or require Sudo Admin' });
    }
    for (const item of items) {
      if (item.collectionName === 'users' && item.snapshot?.user?.username) {
        const u = await M.User.findOne({ username: item.snapshot.user.username });
        if (u && u.status === 'inactive') {
          await M.User.deleteOne({ _id: u._id }).catch(() => {});
          await M.ActiveSession.deleteMany({ userId: u._id }).catch(() => {});
        }
      }
    }

    const result = await M.UndoLog.deleteMany({ _id: { $in: idArray } });

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username || 'Admin',
      req.user.role || 'admin',
      'Recycle Bin Items Permanently Deleted',
      `Permanently purged ${result.deletedCount} item(s)`,
      'data',
      'warning',
      req.ip,
      req.user.sessionId,
      { module: 'control', subType: 'recycle-bulk-delete', count: result.deletedCount }
    );

    res.json({ ok: true, deletedCount: result.deletedCount });
  } catch (err) {
    return next(err);
  }
});

router.post('/bulk-delete', authMiddleware, validate(S['POST /bulk-delete']), requirePage('control', 'delete'), bulkDeleteHandler);
router.delete('/bulk', authMiddleware, validate(S['DELETE /bulk']), requirePage('control', 'delete'), bulkDeleteHandler);

/**
 * DELETE /api/undo/empty or POST /api/undo/empty
 * Permanently empty all items from Recycle Bin
 */
const emptyBinHandler = asyncHandler(async (req, res, next) => {
  try {
    if (!isSudo(req) && req.scope?.type !== 'institution') {
      return res.status(403).json({ error: 'Access denied: Emptying the recycle bin requires institution scope or Sudo Admin' });
    }
    const category = (req.query.category || req.body?.category || '').trim();
    const filter = category && category !== 'all' ? { collectionName: new RegExp(`^${escapeRegex(category)}`, 'i') } : {};

    const items = await M.UndoLog.find(filter).lean();
    const count = items.length;

    // If users were in bin and permanently purged, delete deactivated User records
    for (const item of items) {
      if (item.collectionName === 'users' && item.snapshot?.user?.username) {
        const u = await M.User.findOne({ username: item.snapshot.user.username });
        if (u && u.status === 'inactive') {
          await M.User.deleteOne({ _id: u._id }).catch(() => {});
          await M.ActiveSession.deleteMany({ userId: u._id }).catch(() => {});
        }
      }
    }

    await M.UndoLog.deleteMany(filter);

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username || 'Admin',
      req.user.role || 'admin',
      'Recycle Bin Emptied',
      `Permanently purged ${count} item(s)${category ? ` in category '${category}'` : ''}`,
      'data',
      'warning',
      req.ip,
      req.user.sessionId,
      { module: 'control', subType: 'recycle-empty', count, category }
    );

    res.json({ ok: true, purgedCount: count });
  } catch (err) {
    return next(err);
  }
});

router.delete('/empty', authMiddleware, validate(S['DELETE /empty']), requirePage('control', 'delete'), emptyBinHandler);
router.post('/empty', authMiddleware, validate(S['POST /empty']), requirePage('control', 'delete'), emptyBinHandler);

/**
 * POST /api/undo/:id or /api/undo/:id/restore
 * Restore an individual record back to active database
 */
router.post('/:id/restore', authMiddleware, validate(S['POST /:id/restore']), requirePage('control', 'edit'), asyncHandler(async (req, res, next) => {
  try {
    const entry = await M.UndoLog.findById(req.params.id).lean();
    if (!entry) return res.status(404).json({ error: 'Recycle bin entry not found or expired' });
    if (!canAccessUndoEntry(req, entry)) {
      return res.status(403).json({ error: 'Access denied: Recycle bin item is outside your scope or requires Sudo Admin' });
    }

    const result = await restoreSingleEntry(entry, req.user, req.ip, req.user.sessionId, req);
    res.json({ ok: true, restored: true, label: result.label, collectionName: result.collectionName });
  } catch (err) {
    return next(err);
  }
}));

router.post('/:id', authMiddleware, validate(S['POST /:id']), requirePage('control', 'edit'), asyncHandler(async (req, res, next) => {
  try {
    const entry = await M.UndoLog.findById(req.params.id).lean();
    if (!entry) return res.status(404).json({ error: 'Recycle bin entry not found or expired' });
    if (!canAccessUndoEntry(req, entry)) {
      return res.status(403).json({ error: 'Access denied: Recycle bin item is outside your scope or requires Sudo Admin' });
    }

    const result = await restoreSingleEntry(entry, req.user, req.ip, req.user.sessionId, req);
    res.json({ ok: true, restored: true, label: result.label, collectionName: result.collectionName });
  } catch (err) {
    return next(err);
  }
}));

/**
 * DELETE /api/undo/:id
 * Permanently purge a single item from the database
 */
router.delete('/:id', authMiddleware, validate(S['DELETE /:id']), requirePage('control', 'delete'), asyncHandler(async (req, res, next) => {
  try {
    const entry = await M.UndoLog.findById(req.params.id).lean();
    if (!entry) {
      return res.status(404).json({ error: 'Item not found or already deleted' });
    }
    if (!canAccessUndoEntry(req, entry)) {
      return res.status(403).json({ error: 'Access denied: Recycle bin item is outside your scope or requires Sudo Admin' });
    }

    // If soft-deleted user, purge user record permanently
    if (entry.collectionName === 'users' && entry.snapshot?.user?.username) {
      const u = await M.User.findOne({ username: entry.snapshot.user.username });
      if (u && u.status === 'inactive') {
        await M.User.deleteOne({ _id: u._id }).catch(() => {});
        await M.ActiveSession.deleteMany({ userId: u._id }).catch(() => {});
      }
    }

    await M.UndoLog.findByIdAndDelete(req.params.id);

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username || 'Admin',
      req.user.role || 'admin',
      'Recycle Bin Item Permanently Deleted',
      entry.label,
      'data',
      'warning',
      req.ip,
      req.user.sessionId,
      { module: 'control', subType: 'recycle-permanent-delete', label: entry.label }
    );

    res.json({ ok: true, deleted: true, permanent: true, label: entry.label });
  } catch (err) {
    return next(err);
  }
}));

module.exports = router;