/**
 * routes/autoGen.routes.js
 * Rebuilt AutoGen v2 API:
 *   GET  /api/autogen/conditions
 *   POST /api/autogen/test
 *   POST /api/autogen/runs
 *   GET  /api/autogen/runs
 *   GET  /api/autogen/runs/:runId
 *   POST /api/autogen/runs/:runId/stop
 *   POST /api/autogen/runs/:runId/validate-selection
 *   POST /api/autogen/runs/:runId/apply
 */
'use strict';

const express = require('express');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const router = express.Router();
const asyncHandler = require('../utils/asyncHandler');
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);

const M = require('../models');
const { authMiddleware } = require('../middleware/auth');
const { validate, noInput } = require('../middleware/validate');
const denySudoAndPrincipal = require('../middleware/denySudoAndPrincipal');
const S = require('../validation/autoGen.schema');
const ttAccess = require('../services/ttAccess');
const { assertDraftsEditable } = require('../services/submitLock');
const { autoGenTestLimiter, autoGenStartLimiter } = require('../utils/rateLimiters');
const maintenanceWindowService = require('../services/maintenanceWindow.service');
const { logAction } = require('../utils/logAction');
const { getNextTrackId } = require('../utils/requestIds');

const conditionsSvc = require('../services/autogen/conditions');
const snapshotSvc = require('../services/autogen/snapshot');
const certifySvc = require('../services/autogen/certify');
const verifySvc = require('../services/autogen/verify');
const runnerSvc = require('../services/autogen/runner');
const applySvc = require('../services/autogen/apply');
const clashResolverSvc = require('../services/autogen/clashResolver');
const optionWorkspacesSvc = require('../services/autogen/optionWorkspaces');
const ttRulebook = require('../services/ttRulebook');
require('../services/autogen/notifier');

/**
 * PUB-23 Timetable Maintenance Gate: blocks AutoGen operations for non-window coordinators during scheduled push maintenance.
 */
async function checkAutoGenMaintenance(req, res, next) {
  try {
    const activeWindow = typeof maintenanceWindowService.getCachedActiveMaintenanceWindow === 'function'
      ? await maintenanceWindowService.getCachedActiveMaintenanceWindow()
      : null;
    if (!activeWindow) return next();

    const u = req.user || {};
    const ids = new Set([u._id, u.roleId, u.teacherId, u.trackId].filter(Boolean).map(String));
    const allowed = (activeWindow.coordinatorId && ids.has(String(activeWindow.coordinatorId)))
      || (Array.isArray(activeWindow.allowedUsers) && activeWindow.allowedUsers.some(id => ids.has(String(id))));
    if (!allowed) {
      return res.status(503).json({
        error: 'Timetable maintenance window in progress (Rule PUB-23). AutoGen is paused until maintenance finishes.',
        code: 'PUB-23',
        maintenance: true
      });
    }
    return next();
  } catch (err) {
    return res.status(503).json({
      error: 'Unable to verify timetable maintenance status right now. Please try again shortly.',
      code: 'PUB-23-ERR'
    });
  }
}

/**
 * Authorization helper (Rule ROLE-3): ONLY department timetable coordinator may run AutoGen on the workspace.
 */
async function requireAutogenCoordinator(req, res, next) {
  try {
    const wsId = req.body?.workspaceId || req.query?.workspaceId || req.params?.workspaceId;
    const caller = await ttAccess.resolveCallerContext(req);
    req.autogenCaller = caller;

    if (!wsId) {
      // Collection GET /runs without workspaceId: verify user is a coordinator of at least one dept
      const perm = await ttAccess.checkWorkspacePermission({ user: req.user, caller, action: 'runAutogen' });
      if (!perm.allowed) {
        await ttAccess.logPermissionRefusal(req, 'runAutogen', perm);
        return res.status(perm.status || 403).json({ error: perm.reason || 'Only the department timetable coordinator may run AutoGen (Rule ROLE-3)', code: perm.code || 'ROLE-3' });
      }
      return next();
    }

    if (!ttAccess.isModelQueryable(M.TimetableWorkspace, 'findById')) {
      return refuse(res, 404, 'WORKSPACE_NOT_FOUND', 'Workspace not found');
    }
    const workspace = await M.TimetableWorkspace.findById(wsId).lean();
    if (!workspace) {
      return refuse(res, 404, 'WORKSPACE_NOT_FOUND', 'Workspace not found');
    }

    const classId = req.body?.targetClassId || null;
    const perm = await ttAccess.checkWorkspacePermission({ user: req.user, caller, workspace, classId, action: 'runAutogen' });
    if (!perm.allowed) {
      await ttAccess.logPermissionRefusal(req, 'runAutogen', perm, { workspaceId: workspace._id });
      return res.status(perm.status || 403).json({
        error: perm.reason || 'Only the department timetable coordinator may run AutoGen (Rule ROLE-3)',
        code: perm.code || 'ROLE-3'
      });
    }
    req.autogenWorkspace = workspace;
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Loads a run by :runId and enforces ROLE-3 ownership against the run's workspace.
 * Returns 404 + logs refusal on unauthorized/cross-department access to avoid existence leaks.
 */
async function loadOwnRun(req, res, next) {
  try {
    const rawId = String(req.params.runId || '').trim();
    const isObjId = mongoose.Types.ObjectId.isValid(rawId);
    let run = null;
    if (isObjId && ttAccess.isModelQueryable(M.AutoGenRun, 'findById')) {
      run = await M.AutoGenRun.findById(rawId).lean();
    } else if (!isObjId && ttAccess.isModelQueryable(M.AutoGenRun, 'findOne')) {
      run = await M.AutoGenRun.findOne({ trackId: rawId }).lean();
    } else {
      return res.status(404).json({ error: 'AutoGen run not found' });
    }
    if (!run) {
      return res.status(404).json({ error: 'AutoGen run not found' });
    }

    const ws = run.workspaceId && ttAccess.isModelQueryable(M.TimetableWorkspace, 'findById')
      ? await M.TimetableWorkspace.findById(run.workspaceId).lean()
      : null;

    const caller = await ttAccess.resolveCallerContext(req);
    let perm = { allowed: false, code: 'ROLE-3', reason: 'Cross-department AutoGen access refused' };
    if (ws) {
      perm = await ttAccess.checkWorkspacePermission({
        user: req.user,
        caller,
        workspace: ws,
        action: 'runAutogen'
      });
    } else if (req.method === 'GET' && run.legacy && run.deptId) {
      const sameDept = caller && caller.deptId && String(caller.deptId) === String(run.deptId);
      const isCoord = Boolean(caller && caller.isTTC) || ttAccess.isAdminUser?.(req.user) || Boolean(req.autogenCaller?.isTTC);
      if (sameDept && (isCoord || ttAccess.isTimetableCoordinator?.(req.user))) {
        perm = { allowed: true };
      } else {
        const deptPerm = await ttAccess.checkWorkspacePermission({ user: req.user, caller, action: 'runAutogen' });
        if (sameDept && deptPerm.allowed) perm = { allowed: true };
      }
    }

    if ((!ws && !(req.method === 'GET' && run.legacy)) || !perm.allowed) {
      await ttAccess.logPermissionRefusal(req, 'runAutogen', perm || { code: 'ROLE-3', reason: 'Cross-department AutoGen access refused' }, {
        workspaceId: run.workspaceId || null
      });
      return res.status(404).json({ error: 'AutoGen run not found' });
    }

    req.autogenCaller = caller;
    req.autogenWorkspace = ws;
    req.autogenRun = run;
    return next();
  } catch (err) {
    return next(err);
  }
}

function sendKnownError(res, err, next) {
  const status = err && (err.status || err.statusCode);
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return res.status(status).json({
      error: err.message || 'AutoGen request failed',
      code: err.code || 'AUTOGEN_ERROR',
      ...(err.details ? { details: err.details } : {})
    });
  }
  return next(err);
}

/** A route whose known 4xx errors are answered with their own message and code. */
const handled = (handler) => asyncHandler(async (req, res, next) => {
  try {
    return await handler(req, res);
  } catch (err) {
    return sendKnownError(res, err, next);
  }
});

const refuse = (res, status, code, error) => res.status(status).json({ error, code });
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const runIdOf = (req) => String(req.autogenRun._id || req.params.runId);
const docMap = (docs) => new Map(docs.map(d => [String(d._id), d]));

function logAutogen(req, action, details) {
  const u = req.user || {};
  return logAction(
    u.trackId || u._id || '', u.name || u.email || 'Coordinator', u.role || 'teacher', action, details, 'data', 'info',
    req.ip, u.sessionId || '', { module: 'timetable', subType: 'autogen', trackId: u.trackId }
  ).catch(() => {});
}

const idText = (id) => (id ? String(id) : null);
const pendingMetaView = (pm) => ({
  classId: String(pm.classId),
  hasAdvisorChange: Boolean(pm.hasAdvisorChange),
  advisorTeacherId: idText(pm.advisorTeacherId),
  advisorTeacherName: pm.advisorTeacherName || '',
  advisorTeacherTrackId: pm.advisorTeacherTrackId || '',
  hasSecondaryAdvisorChange: Boolean(pm.hasSecondaryAdvisorChange),
  secondaryAdvisorTeacherId: idText(pm.secondaryAdvisorTeacherId),
  secondaryAdvisorTeacherName: pm.secondaryAdvisorTeacherName || '',
  secondaryAdvisorTeacherTrackId: pm.secondaryAdvisorTeacherTrackId || '',
  hasRoomChange: Boolean(pm.hasRoomChange),
  roomId: idText(pm.roomId),
  hallNo: pm.hallNo || '',
  updatedAt: pm.updatedAt || null,
  updatedByName: pm.updatedByName || ''
});

/** Why this class (and home hall, when `roomId` is given) may not be used in the workspace, or null when it may. */
function classScopeRefusal(ws, cid, cls) {
  if (!cls) return [404, 'CLASS_NOT_FOUND', `Class ${cid} not found.`];
  const inDept = ws.deptId && cls.deptId && String(cls.deptId) === String(ws.deptId);
  if (inDept || (Array.isArray(ws.classIds) && ws.classIds.some(id => String(id) === cid))) return null;
  return [403, 'CLASS_SCOPE_FORBIDDEN', `Class ${cls.name || cid} does not belong to this workspace.`];
}

function homeHallRefusal(ws, rid, room, purpose) {
  if (!room) return [404, 'ROOM_NOT_FOUND', `Classroom ${rid} not found.`];
  if (room.deptId && ws.deptId && String(room.deptId) !== String(ws.deptId) && !room.shared && room.type !== 'Shared') {
    return [403, 'ROOM_SCOPE_FORBIDDEN', `Classroom ${room.hallNo || room.name || rid} belongs to another department.`];
  }
  return room.type === 'Lab' ? [400, 'INVALID_PRIMARY_ROOM_TYPE', `${room.hallNo || room.name || 'Room'} is a Lab and cannot be a class ${purpose}.`] : null;
}

// GET /api/autogen/conditions — Catalog of locked + selectable conditions + steps + budgets + live Rule Book flags
router.get('/conditions', authMiddleware, noInput(), denySudoAndPrincipal, asyncHandler(async (_req, res) => {
  const rulebookRules = await ttRulebook.getEnabledRulesMap();
  res.json({
    ok: true,
    message: 'AutoGen conditions loaded.',
    data: {
      steps: conditionsSvc.AUTOGEN_STEPS,
      timeBudgets: conditionsSvc.TIME_BUDGETS,
      ...conditionsSvc.describeConditions(rulebookRules),
      rulebookRules
    }
  });
}));

// GET /api/autogen/reference-classes — Pre-run popup preview of target & fixed reference class matrices
router.get('/reference-classes', authMiddleware, validate(S['GET /reference-classes']), denySudoAndPrincipal, requireAutogenCoordinator, handled(async (req, res) => {
  const preview = await snapshotSvc.getReferenceClassesPreview(req.query.workspaceId);
  return res.json({ ok: true, data: preview });
}));

// POST /api/autogen/verify-matrices — Freeze-then-fill pre-run verification & feasibility check
router.post('/verify-matrices', authMiddleware, validate(S['POST /verify-matrices']), denySudoAndPrincipal, requireAutogenCoordinator, handled(async (req, res) => {
  const result = await verifySvc.verifyMatricesForWorkspace(req.body);
  return res.json({ ok: true, message: 'Matrix verification complete.', data: result });
}));

// POST /api/autogen/test — Step 3 read-only pre-flight test (zero DB writes)
router.post('/test', authMiddleware, validate(S['POST /test']), denySudoAndPrincipal, autoGenTestLimiter, checkAutoGenMaintenance, requireAutogenCoordinator, handled(async (req, res) => {
  const result = await certifySvc.runTest({
    workspaceId: req.body.workspaceId,
    scope: req.body.scope,
    targetClassId: req.body.targetClassId || null,
    targetClassIds: Array.isArray(req.body.targetClassIds) ? req.body.targetClassIds : null,
    referenceClassIds: Array.isArray(req.body.referenceClassIds) ? req.body.referenceClassIds : null,
    strategy: req.body.strategy,
    staffingMode: req.body.staffingMode || 'keep',
    saturdayMode: req.body.saturdayMode || 'Mode 1',
    conditions: req.body.conditions || []
  });
  return res.json({
    ok: true,
    message: result.canStart ? 'Pre-flight check passed.' : 'Pre-flight blockers detected.',
    data: result
  });
}));

// GET /api/autogen/class-meta — Read staged (deferred) advisor & home-hall overrides for a workspace
router.get('/class-meta', authMiddleware, validate(S['GET /class-meta']), denySudoAndPrincipal, requireAutogenCoordinator, handled(async (req, res) => {
  const ws = req.autogenWorkspace;
  const pending = Array.isArray(ws.pendingClassMeta) ? ws.pendingClassMeta : [];
  return res.json({
    ok: true,
    message: 'Workspace class metadata loaded.',
    data: {
      workspaceId: String(ws._id),
      pendingClassMeta: pending.map(pendingMetaView)
    }
  });
}));

// POST /api/autogen/class-meta — Stage advisor, second advisor & home-hall edits in workspace only.
// Global M.Class + Teacher.specials are updated ONLY when deployed to Production (services/timetableDeploy.js).
router.post('/class-meta', authMiddleware, validate(S['POST /class-meta']), denySudoAndPrincipal, requireAutogenCoordinator, handled(async (req, res) => {
  const ws = req.autogenWorkspace;
  const updates = Array.isArray(req.body.updates) ? req.body.updates : [];
  const classIds = [...new Set(updates.map(u => String(u.classId)))];
  const teacherIds = [...new Set(updates.flatMap(u => [u.advisorTeacherId, u.secondaryAdvisorTeacherId]).filter(Boolean).map(String))];
  const roomIds = [...new Set(updates.map(u => u.roomId).filter(Boolean).map(String))];

  const [classDocs, teacherDocs, roomDocs, deptClasses] = await Promise.all([
    M.Class.find({ _id: { $in: classIds } }).lean(),
    teacherIds.length ? M.Teacher.find({ _id: { $in: teacherIds } }).select('_id fullName name trackId deptId').lean() : Promise.resolve([]),
    roomIds.length ? M.Room.find({ _id: { $in: roomIds } }).lean() : Promise.resolve([]),
    ws.deptId ? M.Class.find({ deptId: ws.deptId }).select('_id name roomId hallNo').lean() : Promise.resolve([])
  ]);

  const classById = docMap(classDocs);
  const teacherById = docMap(teacherDocs);
  const roomById = docMap(roomDocs);

  for (const u of updates) {
    const cid = String(u.classId);
    const classRefusal = classScopeRefusal(ws, cid, classById.get(cid));
    if (classRefusal) return refuse(res, ...classRefusal);
    // Any valid Muster teacher may be staged as advisor/second advisor (dept staff shown first, HOD last).
    for (const tid of [u.advisorTeacherId, u.secondaryAdvisorTeacherId]) {
      if (tid && !teacherById.has(String(tid))) return refuse(res, 404, 'TEACHER_NOT_FOUND', `Teacher ${tid} not found.`);
    }
    const roomRefusal = u.roomId && homeHallRefusal(ws, String(u.roomId), roomById.get(String(u.roomId)), 'home hall');
    if (roomRefusal) return refuse(res, ...roomRefusal);
  }

  // Build merged pending map for uniqueness check & persistence
  const pendingMap = new Map();
  for (const pm of Array.isArray(ws.pendingClassMeta) ? ws.pendingClassMeta : []) {
    if (pm && pm.classId) pendingMap.set(String(pm.classId), { ...(pm.toObject ? pm.toObject() : pm) });
  }

  const actor = req.user || {};
  const now = new Date();
  for (const u of updates) {
    const cid = String(u.classId);
    const cur = pendingMap.get(cid) || { classId: classById.get(cid)._id };
    const stageTeacher = (prefix, flag) => {
      if (!has(u, `${prefix}Id`)) return;
      const teacher = u[`${prefix}Id`] ? teacherById.get(String(u[`${prefix}Id`])) : null;
      cur[flag] = true;
      cur[`${prefix}Id`] = teacher ? teacher._id : null;
      cur[`${prefix}Name`] = teacher ? String(teacher.fullName || teacher.name || '') : '';
      cur[`${prefix}TrackId`] = teacher ? String(teacher.trackId || '') : '';
    };
    stageTeacher('advisorTeacher', 'hasAdvisorChange');
    stageTeacher('secondaryAdvisorTeacher', 'hasSecondaryAdvisorChange');
    if (has(u, 'roomId')) {
      const rm = u.roomId ? roomById.get(String(u.roomId)) : null;
      cur.hasRoomChange = true;
      cur.roomId = rm ? rm._id : null;
      cur.hallNo = rm ? String(rm.hallNo || rm.name || '') : '';
    }
    cur.updatedBy = actor._id && mongoose.isValidObjectId(actor._id) ? actor._id : null;
    cur.updatedByName = String(actor.name || actor.email || 'Coordinator');
    cur.updatedAt = now;
    pendingMap.set(cid, cur);
  }

  // Ensure unique home hall across all classes in workspace department (pending overlay + global)
  const roomOwners = new Map();
  const touchedIds = new Set(updates.filter(u => has(u, 'roomId')).map(u => String(u.classId)));
  for (const [cid, clsDoc] of docMap(deptClasses)) {
    const pm = pendingMap.get(cid);
    const effRoomId = String((pm && pm.hasRoomChange ? pm.roomId : clsDoc.roomId) || '');
    if (!effRoomId) continue;
    if (roomOwners.has(effRoomId)) {
      const prev = roomOwners.get(effRoomId);
      if (touchedIds.has(cid) || touchedIds.has(prev.cid)) {
        const rm = roomById.get(effRoomId);
        return refuse(res, 409, 'DUPLICATE_PRIMARY_ROOM',
          `Home hall ${rm?.hallNo || rm?.name || effRoomId} is assigned to both ${prev.name} and ${clsDoc.name || cid}. Each class must have its own home hall.`);
      }
    } else {
      roomOwners.set(effRoomId, { cid, name: clsDoc.name || cid });
    }
  }

  const nextPending = [...pendingMap.values()];
  await M.TimetableWorkspace.updateOne(
    { _id: ws._id },
    { $set: { pendingClassMeta: nextPending, lastActivityAt: now } }
  );

  await logAutogen(req, 'AUTOGEN_CLASS_META_STAGE',
    `Staged advisor/home-hall edits for ${updates.length} class(es) in workspace ${ws._id} (effective on Production deploy)`);

  return res.json({
    ok: true,
    message: 'Advisor and home hall changes staged in workspace (applied globally on Production deploy).',
    data: {
      workspaceId: String(ws._id),
      pendingClassMeta: nextPending.map(pendingMetaView)
    }
  });
}));

// POST /api/autogen/draft-staff-links — Save Subject -> Teacher links onto workspace.draftAllocations (never touches live M.Assignment)
router.post('/draft-staff-links', authMiddleware, validate(S['POST /draft-staff-links']), denySudoAndPrincipal, requireAutogenCoordinator, handled(async (req, res) => {
  const ws = req.autogenWorkspace;
  const incoming = Array.isArray(req.body.links) ? req.body.links : [];
  const existing = Array.isArray(ws.draftAllocations) ? ws.draftAllocations : [];
  const keyOf = (l) => `${String(l.classId)}|${String(l.subjectId)}|${String(l.part || 'theory').toLowerCase()}`;
  const map = new Map(existing.filter(row => row && row.classId && row.subjectId).map(row => [keyOf(row), { ...row }]));
  const now = new Date();
  for (const l of incoming) {
    if (!l.teacherId) {
      map.delete(keyOf(l));
      continue;
    }
    map.set(keyOf(l), {
      classId: String(l.classId),
      subjectId: String(l.subjectId),
      part: String(l.part || 'theory').toLowerCase(),
      teacherId: String(l.teacherId),
      source: 'autogen-staff-step',
      updatedAt: now
    });
  }
  const nextAllocations = [...map.values()];
  await M.TimetableWorkspace.updateOne(
    { _id: ws._id },
    { $set: { draftAllocations: nextAllocations, lastActivityAt: now } }
  );
  await logAutogen(req, 'AUTOGEN_DRAFT_STAFF_LINKS',
    `Updated ${incoming.length} subject-staff link(s) in workspace ${ws._id} draftAllocations`);

  return res.json({
    ok: true,
    message: 'Subject staff links saved to workspace draft.',
    data: { workspaceId: String(ws._id), draftAllocations: nextAllocations }
  });
}));

// POST /api/autogen/primary-rooms — Assign unique 1-to-1 primary classrooms per class from Setup
router.post('/primary-rooms', authMiddleware, validate(S['POST /primary-rooms']), denySudoAndPrincipal, requireAutogenCoordinator, handled(async (req, res) => {
  const ws = req.autogenWorkspace;
  const assignments = Array.isArray(req.body.assignments) ? req.body.assignments : [];
  const seenRooms = new Map();
  const classIds = assignments.map(a => String(a.classId));
  const roomIds = [...new Set(assignments.map(a => a.roomId).filter(Boolean).map(String))];

  const [classDocs, roomDocs, deptClasses] = await Promise.all([
    M.Class.find({ _id: { $in: classIds } }).lean(),
    roomIds.length ? M.Room.find({ _id: { $in: roomIds } }).lean() : Promise.resolve([]),
    ws.deptId ? M.Class.find({ deptId: ws.deptId }).lean() : Promise.resolve([])
  ]);
  const classById = docMap(classDocs);
  const roomById = docMap(roomDocs);

  for (const a of assignments) {
    const cid = String(a.classId);
    const cls = classById.get(cid);
    const classRefusal = classScopeRefusal(ws, cid, cls);
    if (classRefusal) return refuse(res, ...classRefusal);
    if (!a.roomId) continue;
    const rid = String(a.roomId);
    const rm = roomById.get(rid);
    const roomRefusal = homeHallRefusal(ws, rid, rm, 'primary classroom');
    if (roomRefusal) return refuse(res, ...roomRefusal);
    if (seenRooms.has(rid)) {
      return refuse(res, 409, 'DUPLICATE_PRIMARY_ROOM',
        `Classroom ${rm.hallNo || rm.name || rid} is assigned to both ${seenRooms.get(rid)} and ${cls.name || cid}. Each class must have its own primary classroom.`);
    }
    seenRooms.set(rid, cls.name || cid);
  }

  const updatedSet = new Set(classIds);
  for (const other of deptClasses) {
    const ocid = String(other._id);
    if (updatedSet.has(ocid) || !other.roomId) continue;
    const orid = String(other.roomId);
    if (seenRooms.has(orid)) {
      const rm = roomById.get(orid);
      return refuse(res, 409, 'DUPLICATE_PRIMARY_ROOM',
        `Classroom ${rm?.hallNo || rm?.name || orid} is already the primary classroom of ${other.name || ocid}.`);
    }
  }

  const updated = [];
  for (const a of assignments) {
    const cid = String(a.classId);
    const rid = a.roomId ? String(a.roomId) : null;
    const rm = rid ? roomById.get(rid) : null;
    const hallNo = rm ? String(rm.hallNo || rm.name || '') : '';
    await M.Class.updateOne({ _id: cid }, { $set: { roomId: rid, hallNo } });
    updated.push({ classId: cid, roomId: rid, hallNo });
  }

  await logAutogen(req, 'AUTOGEN_PRIMARY_ROOMS_UPDATE', `Updated primary classrooms for ${updated.length} class(es) in workspace ${ws._id}`);

  return res.json({
    ok: true,
    message: 'Primary classrooms saved.',
    data: { updated }
  });
}));

// POST /api/autogen/runs — Enqueue async solver run (202 Accepted)
router.post('/runs', authMiddleware, validate(S['POST /runs']), denySudoAndPrincipal, autoGenStartLimiter, checkAutoGenMaintenance, requireAutogenCoordinator, handled(async (req, res) => {
  const {
    workspaceId,
    scope,
    targetClassId = null,
    targetClassIds = null,
    referenceClassIds = null,
    verifyMatrices = false,
    strategy,
    staffingMode = 'keep',
    saturdayMode = 'Mode 1',
    conditions = [],
    timeBudget = 'auto',
    subjectSetConfirmed = false,
    seed,
    draftStaffLinks = null
  } = req.body;

  // SCR-6 guard: prevent launching AutoGen on submitted/locked drafts (only check target classes being generated)
  const scopedClassIds = (Array.isArray(targetClassIds) && targetClassIds.length)
    ? targetClassIds
    : (scope === 'single_class' && targetClassId ? [targetClassId] : []);
  if (typeof assertDraftsEditable === 'function' && ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find')) {
    const lockCheck = await assertDraftsEditable(workspaceId, scopedClassIds);
    if (lockCheck && !lockCheck.ok) {
      return res.status(lockCheck.status || 409).json({
        error: lockCheck.error || 'Draft is submitted and locked (Rule SCR-6)',
        code: lockCheck.code || 'SCR-6'
      });
    }
  }

  const snap = await snapshotSvc.buildWorkspaceSnapshot({
    workspaceId,
    scope,
    targetClassId,
    targetClassIds: Array.isArray(targetClassIds) ? targetClassIds : null,
    referenceClassIds: Array.isArray(referenceClassIds) ? referenceClassIds : null,
    saturdayMode,
    draftStaffLinks: Array.isArray(draftStaffLinks) ? draftStaffLinks : null
  });

  const policy = conditionsSvc.buildConditionPolicy(conditions, snap.enabledRules || null);
  const { blockers, warnings } = certifySvc.checkFeasibility(snap, policy);
  if (blockers.length > 0) {
    return res.status(400).json({
      error: blockers[0].message,
      code: blockers[0].code || 'AUTOGEN_BLOCKED',
      details: { blockers }
    });
  }

  if (verifyMatrices === true || Array.isArray(referenceClassIds)) {
    const verifyRes = await verifySvc.verifySnapshotForRun(snap, { conditions: policy.normalizedConditions });
    const vErrCount = verifyRes.verification.errorCount || 0;
    const fBlockers = (verifyRes.feasibility && verifyRes.feasibility.blockers) || [];
    if (vErrCount > 0 || fBlockers.length > 0) {
      const firstMsg = (verifyRes.verification.facultyClashes[0]?.message)
        || (verifyRes.verification.roomClashes[0]?.message)
        || (verifyRes.verification.missingAssignments[0]?.message)
        || (fBlockers[0]?.message)
        || 'Pre-run matrix verification failed.';
      return res.status(400).json({
        error: firstMsg,
        code: 'AUTOGEN_VERIFY_BLOCKED',
        details: {
          verification: verifyRes.verification,
          feasibility: verifyRes.feasibility,
          blockers: fBlockers
        }
      });
    }
  }

  const u = req.user || {};
  const callerEmail = u.email || (req.autogenCaller && req.autogenCaller.email) || '';
  const runDoc = await runnerSvc.enqueueRun({
    workspaceId,
    deptId: req.autogenWorkspace.deptId,
    batch: snap.batch || req.autogenWorkspace.academicYear || '',
    scope,
    targetClassId,
    strategy,
    staffingMode,
    saturdayMode,
    timeBudget,
    conditions: policy.normalizedConditions,
    subjectSetConfirmed: Boolean(subjectSetConfirmed),
    seed,
    startedBy: u.name || u.username || 'Coordinator',
    startedByUserId: u.roleId || u._id || null,
    startedByEmail: callerEmail,
    preflightSummary: { blockersCount: 0, warningsCount: warnings.length }
  }, snap);

  return res.status(202).json({
    ok: true,
    message: 'AutoGen run started in background.',
    data: {
      runId: String(runDoc._id),
      trackId: runDoc.trackId,
      status: runDoc.status,
      queuePosition: runDoc.queuePosition || 0,
      optionWorkspaces: runDoc.optionWorkspaces || null
    }
  });
}));

// GET /api/autogen/draft-workspaces — Internal AutoGen Option 1/2 draft workspaces only
router.get('/draft-workspaces', authMiddleware, validate(S['GET /draft-workspaces']), denySudoAndPrincipal, requireAutogenCoordinator, handled(async (req, res) => {
  const deptId = req.autogenCaller?.deptId || req.autogenWorkspace?.deptId || null;
  const rows = await optionWorkspacesSvc.listAutogenDraftWorkspaces({
    deptId,
    parentWorkspaceId: req.query.workspaceId || null,
    includeArchived: req.query.includeArchived === 'true'
  });
  return res.json({ ok: true, message: 'AutoGen draft workspaces loaded.', data: rows });
}));

// POST /api/autogen/draft-workspaces/:workspaceId/archive — Archive an AutoGen-only workspace
router.post('/draft-workspaces/:workspaceId/archive', authMiddleware, validate(S['POST /draft-workspaces/:workspaceId/archive']), denySudoAndPrincipal, requireAutogenCoordinator, handled(async (req, res) => {
  if (!ttAccess.isModelQueryable(M.TimetableWorkspace, 'findById')) {
    return res.status(404).json({ error: 'AutoGen draft workspace not found' });
  }
  const ws = await M.TimetableWorkspace.findById(req.params.workspaceId);
  if (!ws || !ws.isAutogenOnly) {
    return res.status(404).json({ error: 'AutoGen draft workspace not found' });
  }
  ws.status = 'archived';
  ws.archivedAt = new Date();
  ws.archivedBy = req.user?._id || null;
  await ws.save();
  return res.json({ ok: true, message: 'AutoGen draft workspace archived.', data: { workspaceId: String(ws._id) } });
}));

// GET /api/autogen/runs — List AutoGen runs history for workspace / department
router.get('/runs', authMiddleware, validate(S['GET /runs']), denySudoAndPrincipal, requireAutogenCoordinator, handled(async (req, res) => {
  if (!ttAccess.isModelQueryable(M.AutoGenRun, 'find')) {
    return res.json({ ok: true, message: 'Runs loaded.', data: [] });
  }
  const deptId = req.autogenCaller?.deptId || req.autogenWorkspace?.deptId || null;
  const filter = req.query.workspaceId
    ? (deptId
        ? { $or: [{ workspaceId: req.query.workspaceId }, { workspaceId: null, legacy: true, deptId }] }
        : { workspaceId: req.query.workspaceId })
    : { deptId };
  if (req.query.status) {
    filter.status = String(req.query.status);
  }
  if (req.query.q && String(req.query.q).trim()) {
    const escaped = String(req.query.q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'i');
    filter.$and = filter.$and || [];
    filter.$and.push({ $or: [{ trackId: re }, { batch: re }, { startedBy: re }] });
  }
  const limit = Math.min(50, Math.max(1, Number(req.query.limit || 25)));
  const runs = await M.AutoGenRun.find(filter)
    .select('-classResults.options.grid -topVersions')
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();
  return res.json({ ok: true, message: 'Runs loaded.', data: runs || [] });
}));

// GET /api/autogen/runs/:runId — Poll run status, telemetry, and 2 options per class (hydrated with Matrix edits)
router.get('/runs/:runId', authMiddleware, validate(S['GET /runs/:runId']), denySudoAndPrincipal, loadOwnRun, handled(async (req, res) => {
  let runObj = req.autogenRun;
  const resolvedRunId = String(runObj._id || req.params.runId);
  const isTerminal = ['completed', 'partial', 'stopped'].includes(String(runObj.status || ''));
  if (isTerminal && !runObj.legacy && Array.isArray(runObj.classResults) && runObj.classResults.length
    && (!runObj.optionWorkspaces || !runObj.optionWorkspaces.syncedAt)) {
    await optionWorkspacesSvc.syncOptionWorkspacesFromRun(resolvedRunId).catch(() => {});
    const fresh = await M.AutoGenRun.findById(resolvedRunId).lean().catch(() => null);
    if (fresh) runObj = fresh;
  }
  const hydrated = await optionWorkspacesSvc.hydrateRunOptionsFromWorkspaces(runObj);
  return res.json({
    ok: true,
    message: 'Run details loaded.',
    data: hydrated
  });
}));

// POST /api/autogen/runs/:runId/ensure-workspaces — Idempotently materializes Option 1/2 draft workspaces
router.post('/runs/:runId/ensure-workspaces', authMiddleware, validate(S['POST /runs/:runId/ensure-workspaces']), denySudoAndPrincipal, loadOwnRun, handled(async (req, res) => {
  const resolvedRunId = runIdOf(req);
  const syncRes = await optionWorkspacesSvc.syncOptionWorkspacesFromRun(resolvedRunId);
  const fresh = await M.AutoGenRun.findById(resolvedRunId).lean().catch(() => req.autogenRun);
  const hydrated = await optionWorkspacesSvc.hydrateRunOptionsFromWorkspaces(fresh || req.autogenRun);
  return res.json({
    ok: true,
    message: 'AutoGen Option draft workspaces ready.',
    data: {
      optionWorkspaces: hydrated.optionWorkspaces || syncRes?.optionWorkspaces || null,
      run: hydrated
    }
  });
}));

// POST /api/autogen/runs/:runId/stop — Cooperative stop with best-so-far preservation
router.post('/runs/:runId/stop', authMiddleware, validate(S['POST /runs/:runId/stop']), denySudoAndPrincipal, checkAutoGenMaintenance, loadOwnRun, handled(async (req, res) => {
  const resolvedRunId = runIdOf(req);
  const updated = await runnerSvc.requestStop(resolvedRunId, req.user?.name || req.user?.username || 'Coordinator');
  return res.json({
    ok: true,
    message: 'Stop requested.',
    data: {
      runId: resolvedRunId,
      status: updated?.status || req.autogenRun.status,
      stopRequested: Boolean(updated?.stopRequested ?? true)
    }
  });
}));

// POST /api/autogen/runs/:runId/validate-selection — Check Option 1/2 mix compatibility & staleness
router.post('/runs/:runId/validate-selection', authMiddleware, validate(S['POST /runs/:runId/validate-selection']), denySudoAndPrincipal, loadOwnRun, handled(async (req, res) => {
  const resolvedRunId = runIdOf(req);
  const check = await applySvc.validateSelection({
    runId: resolvedRunId,
    selections: req.body.selections,
    runDoc: req.autogenRun
  });
  return res.json({
    ok: true,
    message: check.ok ? 'Selection is compatible.' : 'Selection has clashes or stale draft state.',
    data: {
      ok: check.ok,
      staleClasses: check.staleClasses,
      editedClasses: check.editedClasses || [],
      mixedClashes: check.mixedClashes,
      externalClashes: check.externalClashes,
      workspaceClashes: check.workspaceClashes || []
    }
  });
}));

// POST /api/autogen/runs/:runId/resolve-clashes — Test-run or apply alternate slot/swap/room/teacher clash fixes
router.post('/runs/:runId/resolve-clashes', authMiddleware, validate(S['POST /runs/:runId/resolve-clashes']), denySudoAndPrincipal, loadOwnRun, handled(async (req, res) => {
  const resolvedRunId = runIdOf(req);
  const previewOnly = req.body.previewOnly !== false;
  const result = await clashResolverSvc.resolveMixedClashes({
    runId: resolvedRunId,
    selections: req.body.selections,
    previewOnly,
    targetClashKey: req.body.targetClashKey || '',
    runDoc: req.autogenRun,
    actor: req.user || null
  });
  return res.json({
    ok: true,
    message: previewOnly
      ? `Test run checked ${result.totalInitialClashes} clash(es); ${result.resolvedCount} can be solved.`
      : `Resolved ${result.resolvedCount} clash(es).`,
    data: result
  });
}));

const sessionView = (doc) => ({
  trackId: doc.trackId,
  stateHash: doc.stateHash,
  step: doc.step,
  runTrackId: doc.runTrackId || '',
  runId: doc.runId ? String(doc.runId) : '',
  status: doc.status,
  state: doc.state || {},
  updatedAt: doc.updatedAt
});

async function generateSessionTrackId() {
  if (ttAccess.isModelQueryable(M.Counter, 'findByIdAndUpdate')) {
    return await getNextTrackId('AGS');
  }
  const yy = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Kolkata', year: '2-digit' }).format(new Date());
  return `AGS-${yy}-${String(crypto.randomInt(100000, 1000000))}`;
}

// POST /api/autogen/sessions — Upsert normal DB progress snapshot per trackId (+ SHA-256 integrity hash)
router.post('/sessions', authMiddleware, validate(S['POST /sessions']), denySudoAndPrincipal, requireAutogenCoordinator, asyncHandler(async (req, res) => {
  if (!ttAccess.isModelQueryable(M.AutoGenSession, 'findOneAndUpdate')) {
    return res.status(503).json({ error: 'AutoGen sessions store unavailable' });
  }
  const userId = req.user && (req.user._id || req.user.id);
  if (!userId) return res.status(401).json({ error: 'Authentication required' });

  const requestedTrack = String(req.body.trackId || '').trim();
  let trackId = requestedTrack;
  if (trackId) {
    const existing = await M.AutoGenSession.findOne({ trackId }).lean();
    if (existing && String(existing.userId) !== String(userId)) {
      return res.status(404).json({ error: 'AutoGen session not found' });
    }
  } else {
    trackId = await generateSessionTrackId();
  }

  const safeState = req.body.state && typeof req.body.state === 'object' ? req.body.state : {};
  const stateHash = crypto.createHash('sha256').update(JSON.stringify(safeState)).digest('hex');
  const step = Math.max(1, Math.min(5, Number(req.body.step || safeState.step || 1) || 1));
  const runTrackId = String(req.body.runTrackId || safeState.runTrackId || '').trim().slice(0, 64);
  const rawRunId = req.body.runId || safeState.runId || null;
  const runId = (rawRunId && mongoose.Types.ObjectId.isValid(String(rawRunId))) ? rawRunId : null;
  const status = req.body.status || 'active';

  const doc = await M.AutoGenSession.findOneAndUpdate(
    { trackId, userId },
    {
      $set: {
        deptId: req.autogenCaller?.deptId || req.user?.deptId || null,
        runTrackId,
        runId,
        stateHash,
        step,
        state: safeState,
        status
      },
      $setOnInsert: { trackId, userId }
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  ).lean();

  return res.json({
    ok: true,
    message: 'AutoGen session saved.',
    data: sessionView(doc)
  });
}));

// GET /api/autogen/sessions/:trackId — Restore AutoGen session progress by session trackId or linked run trackId
router.get('/sessions/:trackId', authMiddleware, validate(S['GET /sessions/:trackId']), denySudoAndPrincipal, asyncHandler(async (req, res) => {
  if (!ttAccess.isModelQueryable(M.AutoGenSession, 'findOne')) {
    return res.status(404).json({ error: 'AutoGen session not found' });
  }
  const userId = req.user && (req.user._id || req.user.id);
  if (!userId) return res.status(401).json({ error: 'Authentication required' });

  const tid = String(req.params.trackId || '').trim();
  const doc = await M.AutoGenSession.findOne({
    userId,
    $or: [{ trackId: tid }, { runTrackId: tid }]
  }).sort({ updatedAt: -1 }).lean();

  if (!doc) {
    return res.status(404).json({ error: 'AutoGen session not found' });
  }
  return res.json({
    ok: true,
    message: 'AutoGen session loaded.',
    data: sessionView(doc)
  });
}));

// POST /api/autogen/runs/:runId/apply — Commit selected Option 1/2 per class to Development drafts
router.post('/runs/:runId/apply', authMiddleware, validate(S['POST /runs/:runId/apply']), denySudoAndPrincipal, checkAutoGenMaintenance, loadOwnRun, handled(async (req, res) => {
  const resolvedRunId = runIdOf(req);
  const targetWorkspaceId = req.body.targetWorkspaceId ? String(req.body.targetWorkspaceId) : null;
  if (targetWorkspaceId) {
    const targetWs = await M.TimetableWorkspace.findById(targetWorkspaceId).lean();
    if (!targetWs) return res.status(404).json({ error: 'Target workspace not found', code: 'WORKSPACE_NOT_FOUND' });
    const caller = await ttAccess.resolveCallerContext(req);
    const tPerm = await ttAccess.checkWorkspacePermission({ user: req.user, caller, workspace: targetWs, action: 'runAutogen' });
    if (!tPerm.allowed) {
      await ttAccess.logPermissionRefusal(req, 'runAutogen', tPerm, { workspaceId: targetWs._id });
      return res.status(tPerm.status || 403).json({ error: tPerm.reason || 'Access denied for target workspace (Rule ROLE-3)', code: tPerm.code || 'ROLE-3' });
    }
  }
  const result = await applySvc.applyRun({
    runId: resolvedRunId,
    selections: req.body.selections,
    confirmMixedClashes: Boolean(req.body.confirmMixedClashes),
    replace: Boolean(req.body.replace),
    confirmReplaceEdits: Boolean(req.body.confirmReplaceEdits),
    confirmStale: Boolean(req.body.confirmStale),
    targetWorkspaceId,
    actor: req.user || {},
    label: req.body.label || 'autogen',
    ip: req.ip,
    sessionId: req.user?.sessionId || ''
  });
  return res.json({
    ok: true,
    message: 'Selected timetable options applied to workspace draft.',
    data: result
  });
}));

module.exports = router;
