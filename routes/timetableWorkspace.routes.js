/**
 * routes/timetableWorkspace.routes.js
 * Workspace, Commits, Checkpoints, and Deployment routes for EAMS Timetable v3.
 * Mounted at /timetable in routes/index.js BEFORE legacy timetable.routes.js
 * so root /:id routes do not shadow new paths.
 */

const express = require('express');
const mongoose = require('mongoose');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const { sendNotice } = require('../services/notify/legacy');
const { authMiddleware } = require('../middleware/auth');
const { validate, noInput } = require('../middleware/validate');
const S = require('../validation/timetableWorkspace.schema');
const { isSudo, isSudoAdmin, hasPageRight } = require('../utils/access');
const { executeDeployPipeline, retryStage } = require('../services/timetableDeploy');
const { diffGrids, buildChangedSlotsPayload } = require('../services/timetableDiff');
const { getEffective, slotsToGrid, invalidateEffectiveCache } = require('../services/timetableEffective');
const { getNextRequestId, getNextTrackId } = require('../utils/requestIds');
const { logAction } = require('../utils/logAction');
const { todayInInstitutionTz, todayIST } = require('../utils/institutionTime');
const { sanitizeToString, sanitizeToObjectId } = require('../utils/sanitizeQuery');
const { notifyHodOfClashes, resolveStaleClashNotifications } = require('../services/timetableConflicts');
const { executeAutoMerge, executeResolveMerge, executeKeepMine, executeTakeProduction, threeWayMerge, executeReloadBase } = require('../services/timetableMerge');
const { resolveHodTeacher } = require('../utils/timetableResolver');
const { generateLinkCode, computeSlotHash } = require('../services/shareCrypto');
const { broadcastToDraft, emitAccessRevoked } = require('../services/timetable.socket');
const TTBlocks = require('../utils/spanBlocks');
const ttChecks = require('../services/ttChecks');
const { validateManualOps } = require('../services/matrixOpsValidator');
const ttAccess = require('../services/ttAccess');
const ttRulebook = require('../services/ttRulebook');
const submitLock = require('../services/submitLock');
const commitApproval = require('../services/commitApproval');
const maintenanceWindowService = require('../services/maintenanceWindow.service');
const { approvalRateLimiter } = require('../middleware/rateLimiter');
const { loadCalendarContextForClasses, evaluateSubmitChecks } = require('../services/submitChecks');
const { syncSupportingDeptShares, endAutoSharesForWorkspace } = require('../services/ttShareSync');
const { sendGenericMail } = require('../utils/mailer');
const {
  validateEffectiveDate,
  normalizeRomanYear,
  buildCalendarDateMap,
  earliestEffectiveDateKey,
  skipsDateWait
} = require('../public/js/shared/ttEffectiveDate.shared');

/**
 * Keeps combined sessions identical in every member class of this workspace (rulebook PER-6).
 * The source class's owned combined blocks are written into each member draft as whole blocks;
 * copies of sessions the source has since moved, removed or un-combined are cleared.
 * Member classes that are not in this workspace are returned in `missing` so the editor can
 * say so (they must be added before the push, rulebook PUB-9).
 */
const { syncWorkspaceCombined, syncCombinedAfterActions } = require('../services/workspaceCombinedSync');
const denySudoAndPrincipal = require('../middleware/denySudoAndPrincipal');
const { createWorkspaceCheckpoint } = require('../services/workspaceCheckpoint');
const devDrafts = require('../services/devDrafts');

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
const {
  applyDraftOps,
  getDraftSnapshot,
  encodeDictionarySnapshot,
  getDraftChanges,
  restoreDraftVersion,
  undoDraftOp,
  recordHistoryEvents,
  saveDraftVersionPermanently,
  deleteDraftVersion,
  isVersionEditableByCaller,
  VERSION_TTL_MS
} = require('../services/draftOps');
const { getHistoryState, undoOrRedo } = require('../services/draftHistory');
const { getCoordinator } = require('../utils/departmentCoordinator');

// ── Lightweight Connectivity Heartbeat ──
router.all('/ping', noInput(), (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.status(204).end();
});

// ── Access & Permission Helpers ──

function validateShareEndDate(rawDate, now = new Date()) {
  if (!rawDate) {
    return { ok: false, code: 'SHR-4', error: 'Share expiry date (expiresAt) is required and must be within 90 days (Rule SHR-4)' };
  }
  const d = new Date(rawDate);
  if (Number.isNaN(d.getTime())) {
    return { ok: false, code: 'SHR-4', error: 'Invalid share expiry date format (Rule SHR-4)' };
  }
  if (d <= now) {
    return { ok: false, code: 'SHR-4', error: 'Share expiry date must be in the future (Rule SHR-4)' };
  }
  if (d.getTime() - now.getTime() > ttAccess.NINETY_DAYS_MS) {
    return { ok: false, code: 'SHR-4', error: 'Share expiry date cannot exceed 90 days from today (Rule SHR-4)' };
  }
  return { ok: true, date: d };
}

async function requireWorkspacePermission(req, res, ws, action, extra = {}) {
  const caller = extra.caller || await resolveCallerContext(req);
  const perm = await ttAccess.checkWorkspacePermission({
    user: req.user,
    caller,
    workspace: ws,
    classId: extra.classId || null,
    action,
    ops: extra.ops || null,
    drafts: extra.drafts || null
  });
  if (!perm.allowed) {
    await ttAccess.logPermissionRefusal(req, action, perm, {
      workspaceId: ws?._id,
      classId: extra.classId || null
    });
    res.status(perm.status || 403).json({
      error: perm.reason || 'Access denied',
      code: perm.code || 'SHR-8'
    });
    return null;
  }
  return perm;
}

async function fetchActiveSharesForCaller(req, caller) {
  const userId = req.user?._id;
  const deptId = caller?.deptId;
  if (!M.WorkspaceShare || (!userId && !deptId)) return [];
  const orConds = [];
  if (userId) orConds.push({ userId });
  if (deptId) orConds.push({ toDeptId: deptId });
  if (!orConds.length) return [];

  let rows = [];
  if (ttAccess.isModelQueryable(M.WorkspaceShare, 'find')) {
    const q = M.WorkspaceShare.find({ $or: orConds, status: 'active' });
    rows = (typeof q?.lean === 'function' ? await q.lean() : await q) || [];
  }
  if (!Array.isArray(rows)) rows = [];

  const now = new Date();
  const visible = [];
  for (const s of rows) {
    if (!s || ttAccess.isShareExpired(s, now)) continue;
    if (s.kind === 'auto-supporting') {
      const sDept = s.toDeptId || s.userDeptId;
      if (sDept && await ttAccess.isCoordinatorForDept(sDept, req.user, caller)) {
        visible.push(s);
      }
      continue;
    }
    if (s.userId) {
      const mine = [req.user?._id, req.user?.teacherId, req.user?.trackId, caller?.teacherId].filter(Boolean).map(String);
      if (mine.includes(String(s.userId))) visible.push(s);
    } else if (s.toDeptId && deptId && String(s.toDeptId) === String(deptId)) {
      visible.push(s);
    }
  }
  return visible;
}

function canManage(req) {
  const u = req.user;
  if (!u || u.role === 'student' || u.kind === 'student') return false;
  if (ttAccess.isRealSudoUser(u)) return true;
  if (u.isHod === true || u.isTimeTableCoordinator === true || ttAccess.isPrincipalUser(u)) return true;
  if (Array.isArray(u.specials) && u.specials.some(s => s && (s.option === 'isHod' || s.option === 'isTimeTableCoordinator' || s.option === 'isPrincipal') && s.value !== false)) return true;
  if (req.access?.pages?.timetable || req.access?.pages?.rooms) return true;
  if (hasPageRight(u, 'timetable', 'view')) return true;
  return false;
}


function escapeRegex(text) {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function canAccessDev(req) {
  const u = req.user;
  if (!u || u.role === 'student' || u.kind === 'student') return false;
  if (ttAccess.isRealSudoUser(u) || ttAccess.isPrincipalUser(u)) return false;
  if (u.isTimeTableCoordinator === true) return true;
  if (Array.isArray(u.specials) && u.specials.some(s => s && s.option === 'isTimeTableCoordinator' && s.value !== false)) return true;
  return false;
}

/**
 * Plan task 1.2 (ENV-1, ENV-8): every Development read comes from a workspace draft, never from
 * the SemesterTemplate store. When the page does not say which workspace it is in, the server uses
 * the department's main Development drafts (its default workspace, services/devDrafts.js). The
 * drafts of any other workspace are read only when that workspace is named, so they never show up
 * in the Development environment. Returns null when the department has no main drafts yet and the
 * caller is not its coordinator; the read then answers with a copy of Production. Access is still
 * enforced afterwards by requireWorkspaceAccess on the workspace that was picked.
 */
async function resolveDefaultDevWorkspaceId(req) {
  const ws = await getDefaultDevWorkspace(req);
  return ws ? String(ws._id) : null;
}

async function getDefaultDevWorkspace(req, { force = false } = {}) {
  const caller = await resolveCallerContext(req).catch(() => null);
  if (!caller.deptId) return null;
  if (!(await ttAccess.isCoordinatorForDept(caller.deptId, req.user, caller))) {
    return devDrafts.findDefaultWorkspace(caller.deptId);
  }
  return devDrafts.ensureDefaultWorkspace({
    deptId: caller.deptId,
    deptName: caller.deptName || '',
    ownerId: caller.teacherId || null,
    ownerName: caller.teacherName || req.user?.name || '',
    actor: { _id: req.user?._id, name: req.user?.name || '' },
    force
  });
}

function sendDraftError(res, err, next) {
  if (err instanceof devDrafts.DraftError) {
    return res.status(err.status).json({ error: err.publicMessage, code: err.code, ...(err.details ? { details: err.details } : {}) });
  }
  return next(err);
}

async function useDefaultDevWorkspace(req, res, next) {
  try {
    const env = sanitizeToString(req.query?.env || 'production').toLowerCase();
    if (env !== 'development' || req.query?.workspaceId) return next();
    const id = await resolveDefaultDevWorkspaceId(req);
    if (id) req.query.workspaceId = id;
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Enforces workspace access rules (Section 9.2, Table 6.2):
 * - Production request (no workspaceId): requires general timetable manager rights.
 * - Workspace request (workspaceId or env=development):
 *   Resolves workspace by _id or trackId (404 if not found).
 *   Sudo Admin and Principal are strictly read-only in workspaces (D19).
 *      GET/HEAD allowed; write methods return 403.
 *   Regular user must belong to workspace's department, be a collaborator,
 *      or have an active WorkspaceShare for their department. Otherwise returns 403.
 *   Attaches req.workspace to request.
 */
async function requireWorkspaceAccess(req, res, next) {
  try {
    const env = sanitizeToString(req.query?.env || req.body?.env || 'production').toLowerCase();
    const wsId = req.query?.workspaceId || req.body?.workspaceId || req.params?.workspaceId || req.params?.id;

    const u = req.user;
    if (!u) {
      return res.status(401).json({ error: 'Authentication required', code: 'VIEW-1' });
    }
    if (u.role === 'student' || u.kind === 'student') {
      const perm = { code: 'VIEW-2', status: 403, reason: 'Students do not have timetable workspace access (Rule VIEW-2)' };
      await ttAccess.logPermissionRefusal(req, 'view', perm, { workspaceId: wsId });
      return res.status(403).json({ error: perm.reason, code: perm.code });
    }

    if (env !== 'development' && !wsId) {
      if (!canManage(req)) {
        return res.status(403).json({ error: 'Timetable access required', code: 'VIEW-1' });
      }
      return next();
    }

    const isSudoUser = ttAccess.isRealSudoUser(u);
    const isPrincipal = ttAccess.isPrincipalUser(u);

    if (wsId) {
      let ws = null;
      if (mongoose.isValidObjectId(wsId) && typeof M.TimetableWorkspace.findById === 'function') {
        try {
          const q = M.TimetableWorkspace.findById(wsId);
          ws = await (typeof q?.lean === 'function' ? q.lean() : q);
        } catch (_) {}
      }
      if (!ws && typeof M.TimetableWorkspace.findOne === 'function') {
        try {
          const q = M.TimetableWorkspace.findOne({
            $or: [
              ...(mongoose.isValidObjectId(wsId) ? [{ _id: wsId }] : []),
              { trackId: wsId }
            ]
          });
          ws = await (typeof q?.lean === 'function' ? q.lean() : q);
        } catch (_) {}
      }

      if (!ws) {
        return res.status(404).json({ error: 'Workspace not found' });
      }

      const caller = await resolveCallerContext(req).catch(() => null);
      const isCommentWrite = (req.originalUrl || req.path || '').includes('/comments') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
      const requestedClassId = req.params?.classId || req.query?.classId || req.body?.classId || null;

      const perm = await ttAccess.checkWorkspacePermission({
        user: u,
        caller,
        workspace: ws,
        classId: requestedClassId,
        action: isCommentWrite ? 'comment' : 'view'
      });

      if (!perm.allowed) {
        await ttAccess.logPermissionRefusal(req, isCommentWrite ? 'comment' : 'view', perm, {
          workspaceId: ws._id,
          classId: requestedClassId
        });
        return res.status(perm.status || 403).json({ error: perm.reason, code: perm.code });
      }

      // Draft scope check on legacy draftId routes
      if (perm.share) {
        const requestedDraftId = req.params?.draftId || req.query?.draftId || req.body?.draftId;
        if (requestedDraftId && perm.share.scope === 'draft' && perm.share.draftId && String(requestedDraftId) !== String(perm.share.draftId)) {
          return res.status(404).json({ error: 'Draft not found in shared scope' });
        }
      }

      if ((isSudoUser || isPrincipal) && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        return res.status(403).json({ error: 'Sudo Admin and Principal are read-only in workspaces', code: 'ROLE-2' });
      }

      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !isCommentWrite && perm.share && (perm.shareLevel === 'view' || perm.shareLevel === 'comment')) {
        return res.status(403).json({ error: `${perm.shareLevel === 'view' ? 'View-only' : 'Commenter'} share: writes are not permitted`, code: 'SHR-2' });
      }

      req.workspace = ws;
      req.workspaceShare = perm.share || null;
      req.workspacePerm = perm;
      return next();
    }

    // env === 'development' without workspaceId (dept has no workspace yet; read copy of Production)
    if (isSudoUser || isPrincipal) {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        return res.status(403).json({ error: 'Sudo Admin and Principal are read-only in workspaces', code: 'ROLE-2' });
      }
      return next();
    }

    const caller = await resolveCallerContext(req).catch(() => null);
    const isDeptCoord = caller.deptId ? await ttAccess.isCoordinatorForDept(caller.deptId, u, caller) : false;
    const activeShares = await fetchActiveSharesForCaller(req, caller);
    if (!isDeptCoord && !activeShares.length) {
      const perm = {
        code: ttAccess.isHodUserRole(u, caller) ? 'SHR-6' : 'ROLE-2',
        status: 403,
        reason: 'Development environment access requires department Timetable Coordinator role or an active workspace share.'
      };
      await ttAccess.logPermissionRefusal(req, 'view_dev', perm);
      return res.status(403).json({ error: perm.reason, code: perm.code });
    }

    if (caller.deptId && req.query && !req.query.deptId) {
      req.query.deptId = String(caller.deptId);
    }

    return next();
  } catch (err) {
    return next(err);
  }
}

async function requireManager(req, res, next) {
  try {
    if (!req.user || req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Timetable Coordinator access required', code: 'ROLE-2' });
    }
    if (ttAccess.isRealSudoUser(req.user) || ttAccess.isPrincipalUser(req.user)) {
      return res.status(403).json({ error: 'Sudo Admin and Principal are read-only in workspaces', code: 'ROLE-2' });
    }
    const caller = req.callerContext || await resolveCallerContext(req);
    req.callerContext = caller;

    const wsId = req.params?.id || req.params?.workspaceId || req.body?.workspaceId || req.query?.workspaceId || null;
    let targetDeptId = caller.deptId || req.body?.deptId || null;
    if (wsId && ttAccess.isModelQueryable(M.TimetableWorkspace, 'findById')) {
      try {
        const wsQ = M.TimetableWorkspace.findById(wsId);
        const wsDoc = await (typeof wsQ?.lean === 'function' ? wsQ.lean() : wsQ);
        if (wsDoc && wsDoc.deptId) targetDeptId = wsDoc.deptId;
      } catch (_) {}
    }

    const coord = (targetDeptId && ttAccess.isModelQueryable(M.RoleAssignment, 'findOne'))
      ? await getCoordinator(targetDeptId)
      : null;
    const callerTeacherId = caller.teacherId || req.user?.teacherId || null;
    const isExactCoord = Boolean(
      coord && callerTeacherId && (
        String(coord.teacherId) === String(callerTeacherId) ||
        (coord.teacherTrackId && (caller.trackId || req.user?.trackId) && String(coord.teacherTrackId) === String(caller.trackId || req.user.trackId))
      )
    );
    if (!isExactCoord) {
      return res.status(403).json({
        error: 'Only the department timetable coordinator may perform this action (Rule PUB-1)',
        code: 'PUB-1'
      });
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

async function requireCoordOrHod(req, res, next) {
  try {
    if (!req.user || req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Timetable Coordinator or HoD access required', code: 'ROLE-2' });
    }
    if (ttAccess.isRealSudoUser(req.user) || ttAccess.isPrincipalUser(req.user)) {
      return res.status(403).json({ error: 'Sudo Admin and Principal are read-only in workspaces', code: 'ROLE-2' });
    }
    const caller = req.callerContext || await resolveCallerContext(req);
    req.callerContext = caller;
    if (caller.isHod) return next();
    return requireManager(req, res, next);
  } catch (err) {
    return next(err);
  }
}

async function requireDeployRetryAccess(req, res, next) {
  if (!req.user || req.user.role === 'student' || req.user.kind === 'student') {
    return res.status(403).json({ error: 'Coordinator or Admin access required', code: 'PUB-22' });
  }
  if (ttAccess.isPrincipalUser(req.user)) {
    return res.status(403).json({ error: 'Principal cannot retry deploys', code: 'PUB-22' });
  }
  const caller = req.callerContext || await resolveCallerContext(req);
  const isCoord = caller.deptId ? await ttAccess.isCoordinatorForDept(caller.deptId, req.user, caller) : false;
  const isSudo = ttAccess.isRealSudoUser(req.user);
  if (!isCoord && !isSudo) {
    return res.status(403).json({ error: 'Only the department coordinator or sudo admin can retry deploys (Rule PUB-22)', code: 'PUB-22' });
  }
  next();
}

/**
 * Enforces that Sudo Admin and Principal are read-only in workspaces (D19, ROLE-2).
 * Super Admins are dept-scoped (NOT Sudo Admin) and handled via RoleAssignment checks.
 */
// denySudoAndPrincipal imported cleanly from ../middleware/denySudoAndPrincipal

/**
 * Resolves caller's department, roles, and teacher ID from session/token
 */
function resolveCallerContext(req) {
  return ttAccess.resolveCallerContext(req);
}

function slugify(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'workspace';
}

function sanitizeSlot(s) {
  if (!s || typeof s !== 'object') return null;
  return {
    day:                String(s.day || ''),
    period:             TTBlocks.toPeriod(s.period) || 1,
    span:               Math.max(1, Number(s.span) || 1),
    spanRootPeriod:     s.spanRootPeriod !== undefined ? Number(s.spanRootPeriod) : null,
    spanIndex:          Number(s.spanIndex) || 0,
    isSpanContinuation: Boolean(s.isSpanContinuation),
    subject:            String(s.subject || ''),
    subjectId:          s.subjectId ? sanitizeToObjectId(s.subjectId) : null,
    subjectCode:        String(s.subjectCode || ''),
    teacher:            String(s.teacher || s.teacherName || ''),
    teacherId:          s.teacherId ? sanitizeToObjectId(s.teacherId) : null,
    teacherTrackId:     String(s.teacherTrackId || ''),
    room:               String(s.room || s.hallNo || ''),
    roomId:             s.roomId ? sanitizeToObjectId(s.roomId) : null,
    isLab:              Boolean(s.isLab),
    type:               String(s.type || (s.isLab ? 'Lab' : 'Theory')),
    combinedWith:       Array.isArray(s.combinedWith) ? s.combinedWith.map(String) : [],
    combinedGroupId:    s.combinedGroupId ? sanitizeToObjectId(s.combinedGroupId) : null,
    reservedForDeptId:  s.reservedForDeptId ? sanitizeToObjectId(s.reservedForDeptId) : null,
    reservedLabel:      String(s.reservedLabel || ''),
    state:              String(s.state || ''),
    activityId:         s.activityId ? sanitizeToObjectId(s.activityId) : null,
    activityLabel:      String(s.activityLabel || ''),
    primaryClassId:     s.primaryClassId ? sanitizeToObjectId(s.primaryClassId) : null,
    primaryClassName:   String(s.primaryClassName || ''),
    note:               String(s.note || ''),
    // Phase 2.4: what the session is, whether the coordinator pinned it, and which blend part it is
    kind:               ['single', 'double', 'lab', 'combined', 'activity'].includes(s.kind) ? s.kind : null,
    pinned:             Boolean(s.pinned),
    part:               ['single', 'theory', 'lab'].includes(s.part) ? s.part : null
  };
}

// ── Commits Endpoints ──

router.get('/commits', authMiddleware, validate(S['GET /commits']), ttAccess.requireFullTimetableAccess('submissions', { denyIfActiveShare: true }), asyncHandler(async (req, res, next) => {
  if (req.user && (req.user.role === 'student' || req.user.kind === 'student')) {
    return res.status(403).json({ error: 'Students do not have timetable access (Rule VIEW-2)', code: 'VIEW-2' });
  }
  try {
    const { status, deptId, classId, type, search, limit = 50, cursor } = req.query;
    const filter = {};

    if (status) filter.status = status;
    if (type) filter.type = type;
    if (classId) filter.classIds = sanitizeToObjectId(classId);

    const caller = await resolveCallerContext(req).catch(() => null);
    const isSudoOrPriv = ttAccess.isRealSudoUser(req.user) || isSudoAdmin(req.user) || req.user.role === 'sudo' || Boolean(req.user.isPrincipal);
    if (!isSudoOrPriv) {
      const callerDeptId = caller?.deptId || req.user?.deptId;
      if (!callerDeptId) {
        return res.status(403).json({ error: 'Department scope is required to list commits', code: 'DEPT_SCOPE_REQUIRED' });
      }
      if (deptId && String(deptId) !== String(callerDeptId)) {
        return res.status(403).json({ error: 'Forbidden: department outside your scope', code: 'DEPT_FORBIDDEN' });
      }
      const scopedClasses = await M.Class.find({ deptId: sanitizeToObjectId(callerDeptId) }).select('_id').lean();
      const sIds = scopedClasses.map(c => c._id);
      filter.$and = (filter.$and || []).concat([{
        $or: [
          { classIds: { $in: sIds } },
          { 'approvals.deptId': sanitizeToObjectId(callerDeptId) },
          { 'notified.deptId': sanitizeToObjectId(callerDeptId) },
          { 'author.id': req.user._id }
        ]
      }]);
    } else if (deptId) {
      const classes = await M.Class.find({ deptId: sanitizeToObjectId(deptId) }).select('_id').lean();
      const cIds = classes.map(c => c._id);
      filter.classIds = { $in: cIds };
    }

    if (search) {
      const escaped = String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { trackId: new RegExp(escaped, 'i') },
        { message: new RegExp(escaped, 'i') },
        { classNames: new RegExp(escaped, 'i') }
      ];
    }

    if (cursor) {
      filter.createdAt = { $lt: new Date(cursor) };
    }

    const pageSize = Math.min(Math.max(1, parseInt(limit, 10) || 50), 100);
    const commits = await M.TimetableCommit.find(filter)
      .sort({ seq: -1, createdAt: -1 })
      .limit(pageSize)
      .lean();

    res.json({
      ok: true,
      data: commits,
      count: commits.length,
      nextCursor: commits.length === pageSize ? commits[commits.length - 1].createdAt : null
    });
  } catch (err) {
    return next(err);
  }
}));

// GET /commits/pending — list pending commits for approval
router.get('/commits/pending', authMiddleware, validate(S['GET /commits/pending']), ttAccess.requireFullTimetableAccess('submissions'), asyncHandler(async (req, res, next) => {
  try {
    const caller = await resolveCallerContext(req).catch(() => null);
    const isSudoUser = ttAccess.isRealSudoUser(req.user) || isSudoAdmin(req.user) || req.user.role === 'sudo' || Boolean(req.user.isPrincipal);

    const query = { status: 'pending_approval' };
    if (!isSudoUser && (caller.deptId || caller.teacherId || req.user?._id)) {
      const orClauses = [{ 'author.id': req.user._id }];
      if (caller.deptId) {
        const deptClasses = await M.Class.find({ deptId: caller.deptId }).select('_id').lean();
        const cIds = (deptClasses || []).map(c => c._id);
        if (cIds.length) orClauses.push({ classIds: { $in: cIds } });
        orClauses.push({ 'approvals.deptId': caller.deptId });
        orClauses.push({ 'notified.deptId': caller.deptId });
      }
      if (caller.teacherId) {
        orClauses.push({ 'approvals.hodId': caller.teacherId });
        orClauses.push({ 'notified.hodId': caller.teacherId });
      }
      query.$or = orClauses;
    }

    const pendingCommits = await M.TimetableCommit.find(query).sort({ createdAt: -1 }).lean();
    res.json({ ok: true, data: pendingCommits, count: pendingCommits.length });
  } catch (err) {
    return next(err);
  }
}));

async function isCommitInCallerScope(req, caller, commit) {
  if (!commit) return false;
  if (ttAccess.isRealSudoUser(req.user) || ttAccess.isPrincipalUser(req.user)) return true;
  if (commit.author?.id && req.user?._id && String(commit.author.id) === String(req.user._id)) return true;
  if (caller?.teacherId) {
    if ((commit.approvals || []).some(a => String(a.hodId || '') === String(caller.teacherId))) return true;
    if ((commit.notified || []).some(n => String(n.hodId || '') === String(caller.teacherId))) return true;
  }
  if (caller?.deptId) {
    if (commit.deptId && String(commit.deptId) === String(caller.deptId)) return true;
    if ((commit.approvals || []).some(a => String(a.deptId || '') === String(caller.deptId))) return true;
    if ((commit.notified || []).some(n => String(n.deptId || '') === String(caller.deptId))) return true;
    if (Array.isArray(commit.classIds) && commit.classIds.length && M.Class && typeof M.Class.find === 'function') {
      const matchedClasses = await M.Class.find({ _id: { $in: commit.classIds }, deptId: caller.deptId }).select('_id').lean();
      if (Array.isArray(matchedClasses) && matchedClasses.length > 0) return true;
    }
  }
  return false;
}

// GET /commits/tracker — approvals dashboard payload with per-row HOD chips, reminders, PUB-12 flags & slot comments (FEAT-9)
router.get('/commits/tracker', authMiddleware, validate(S['GET /commits/tracker']), ttAccess.requireFullTimetableAccess('submissions'), asyncHandler(async (req, res, next) => {
  try {
    const caller = await resolveCallerContext(req).catch(() => null);
    const isSudoOrPrincipal = ttAccess.isRealSudoUser(req.user) || ttAccess.isPrincipalUser(req.user);

    const query = {};
    if (!isSudoOrPrincipal && (caller.deptId || caller.teacherId || req.user?._id)) {
      const orClauses = [{ 'author.id': req.user._id }];
      if (caller.deptId) {
        const deptClasses = await M.Class.find({ deptId: caller.deptId }).select('_id').lean();
        const cIds = (deptClasses || []).map(c => c._id);
        if (cIds.length) orClauses.push({ classIds: { $in: cIds } });
        orClauses.push({ 'approvals.deptId': caller.deptId });
        orClauses.push({ 'notified.deptId': caller.deptId });
      }
      if (caller.teacherId) {
        orClauses.push({ 'approvals.hodId': caller.teacherId });
        orClauses.push({ 'notified.hodId': caller.teacherId });
      }
      query.$or = orClauses;
    }

    const commits = await M.TimetableCommit.find(query)
      .sort({ createdAt: -1 })
      .limit(40)
      .lean();

    const statusOrder = { pending_approval: 0, approved: 1, committed: 2, deploying: 3, failed: 4, rejected: 5, withdrawn: 6, deployed: 7, deployed_with_warnings: 8 };
    const sorted = [...(commits || [])].sort((a, b) => {
      const sa = statusOrder[a.status] ?? 9;
      const sb = statusOrder[b.status] ?? 9;
      if (sa !== sb) return sa - sb;
      return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
    });

    const enriched = await commitApproval.enrichCommitsForTracker(sorted, req, caller);
    res.json({
      ok: true,
      data: enriched,
      count: enriched.length,
      todayIstKey: todayIST()
    });
  } catch (err) {
    return next(err);
  }
}));

// GET /commits/compare — Compare any two production commits across class grids (HIS-4)
router.get('/commits/compare', authMiddleware, validate(S['GET /commits/compare']), ttAccess.requireFullTimetableAccess('submissions', { denyIfActiveShare: true }), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Students are not authorized to compare timetable commits (Rule VIEW-2)' });
    }
    const { base, target, classId } = req.query;
    const cleanBase = sanitizeToString(base || '').trim();
    const cleanTarget = sanitizeToString(target || '').trim();

    const [commitBase, commitTarget] = await Promise.all([
      M.TimetableCommit.findOne({
        $or: [{ trackId: cleanBase }, { _id: (cleanBase.length === 24 && /^[0-9a-fA-F]{24}$/.test(cleanBase)) ? cleanBase : null }]
      }).lean(),
      M.TimetableCommit.findOne({
        $or: [{ trackId: cleanTarget }, { _id: (cleanTarget.length === 24 && /^[0-9a-fA-F]{24}$/.test(cleanTarget)) ? cleanTarget : null }]
      }).lean()
    ]);

    if (!commitBase) {
      return res.status(404).json({ error: `Base commit ${cleanBase} not found` });
    }
    if (!commitTarget) {
      return res.status(404).json({ error: `Target commit ${cleanTarget} not found` });
    }

    const caller = await resolveCallerContext(req).catch(() => null);
    const [canBase, canTarget] = await Promise.all([
      isCommitInCallerScope(req, caller, commitBase),
      isCommitInCallerScope(req, caller, commitTarget)
    ]);
    if (!canBase || !canTarget) {
      return res.status(403).json({ error: 'Access denied: One or more commits are outside your department scope' });
    }

    const baseClassFilter = { commitTrackId: commitBase.trackId };
    const targetClassFilter = { commitTrackId: commitTarget.trackId };
    if (classId) {
      const cId = sanitizeToObjectId(classId);
      baseClassFilter.classId = cId;
      targetClassFilter.classId = cId;
    }

    const [baseClasses, targetClasses] = await Promise.all([
      M.TimetableCommitClass.find(baseClassFilter).lean(),
      M.TimetableCommitClass.find(targetClassFilter).lean()
    ]);

    const baseClassMap = new Map((baseClasses || []).map(c => [String(c.classId), c]));
    const targetClassMap = new Map((targetClasses || []).map(c => [String(c.classId), c]));

    const allClassIds = Array.from(new Set([...baseClassMap.keys(), ...targetClassMap.keys()]));
    const classesComparison = [];

    for (const cIdStr of allClassIds) {
      const bCls = baseClassMap.get(cIdStr);
      const tCls = targetClassMap.get(cIdStr);
      const className = tCls?.className || bCls?.className || 'Class';

      const bGrid = bCls?.grid || [];
      const tGrid = tCls?.grid || [];

      const bSlotMap = new Map(bGrid.map(s => [`${s.day}-${s.period}`, s]));
      const tSlotMap = new Map(tGrid.map(s => [`${s.day}-${s.period}`, s]));

      const allSlotKeys = Array.from(new Set([...bSlotMap.keys(), ...tSlotMap.keys()]));

      let added = 0;
      let modified = 0;
      let removed = 0;
      let unchanged = 0;
      const slotDiffs = [];

      for (const key of allSlotKeys) {
        const bSlot = bSlotMap.get(key);
        const tSlot = tSlotMap.get(key);

        if (!bSlot && tSlot) {
          added++;
          slotDiffs.push({ key, type: 'added', target: tSlot, base: null });
        } else if (bSlot && !tSlot) {
          removed++;
          slotDiffs.push({ key, type: 'removed', base: bSlot, target: null });
        } else if (bSlot && tSlot) {
          const isSame = (
            String(bSlot.subject || '') === String(tSlot.subject || '') &&
            String(bSlot.teacher || '') === String(tSlot.teacher || '') &&
            String(bSlot.room || '') === String(tSlot.room || '') &&
            Boolean(bSlot.isLab) === Boolean(tSlot.isLab)
          );
          if (isSame) {
            unchanged++;
          } else {
            modified++;
            slotDiffs.push({ key, type: 'modified', base: bSlot, target: tSlot });
          }
        }
      }

      classesComparison.push({
        classId: cIdStr,
        className,
        baseVersion: bCls?.version || 1,
        targetVersion: tCls?.version || 1,
        diff: {
          added,
          modified,
          removed,
          unchanged
        },
        slots: slotDiffs
      });
    }

    res.json({
      ok: true,
      baseTrackId: commitBase.trackId,
      targetTrackId: commitTarget.trackId,
      baseSeq: commitBase.seq,
      targetSeq: commitTarget.seq,
      classes: classesComparison
    });
  } catch (err) {
    return next(err);
  }
}));

router.get('/commits/:trackId', authMiddleware, validate(S['GET /commits/:trackId']), ttAccess.requireFullTimetableAccess('submissions', { denyIfActiveShare: true }), asyncHandler(async (req, res, next) => {
  if (req.user && (req.user.role === 'student' || req.user.kind === 'student')) {
    return res.status(403).json({ error: 'Students do not have timetable access (Rule VIEW-2)', code: 'VIEW-2' });
  }
  try {
    const { trackId } = req.params;
    const cleanTrackId = sanitizeToString(trackId || '').trim();
    const commit = await M.TimetableCommit.findOne({
      $or: [{ trackId: cleanTrackId }, { _id: (cleanTrackId.length === 24 && /^[0-9a-fA-F]{24}$/.test(cleanTrackId)) ? cleanTrackId : null }]
    }).lean();

    if (!commit) {
      return res.status(404).json({ error: 'TimetableCommit not found' });
    }

    const classes = await M.TimetableCommitClass.find({
      commitTrackId: commit.trackId
    }).lean();

    let deployRun = null;
    if (commit.deployRunId) {
      deployRun = await M.DeployRun.findById(commit.deployRunId).lean();
    }

    const caller = await resolveCallerContext(req).catch(() => null);
    const [enrichedCommit] = await commitApproval.enrichCommitsForTracker([commit], req, caller);

    res.json({
      ok: true,
      commit: enrichedCommit || commit,
      classes,
      comments: enrichedCommit?.comments || [],
      slotChoices: enrichedCommit?.slotChoices || [],
      viewer: enrichedCommit?.viewer || null,
      deployRun
    });
  } catch (err) {
    return next(err);
  }
}));

// POST /commits/:trackId/restore-to-draft — Restore commit into Development draft (ENV-2, B2, F4)
router.post('/commits/:trackId/restore-to-draft', authMiddleware, validate(S['POST /commits/:trackId/restore-to-draft']), denySudoAndPrincipal, requireManager, approvalRateLimiter, asyncHandler(async (req, res, next) => {
  try {
    const { trackId } = req.params;
    const cleanTrackId = sanitizeToString(trackId || '').trim();
    const commit = await M.TimetableCommit.findOne({
      $or: [{ trackId: cleanTrackId }, { _id: (cleanTrackId.length === 24 && /^[0-9a-fA-F]{24}$/.test(cleanTrackId)) ? cleanTrackId : null }]
    }).lean();

    if (!commit) {
      return res.status(404).json({ error: 'TimetableCommit not found' });
    }

    const commitClasses = await M.TimetableCommitClass.find({
      commitTrackId: commit.trackId
    }).lean();

    if (!commitClasses || !commitClasses.length) {
      return res.status(400).json({ error: 'Commit has no class snapshots to restore' });
    }

    const caller = await resolveCallerContext(req).catch(() => null);
    const targetDeptId = commit.author?.departmentId || commit.deptId || commitClasses[0]?.deptId || caller?.deptId || req.user?.deptId || null;

    // Resolve target workspace (F4: match actual TimetableWorkspace schema statuses & classIds)
    let ws = null;
    if (req.body?.workspaceId) {
      const wsId = sanitizeToObjectId(req.body.workspaceId);
      if (!wsId) {
        return res.status(400).json({ error: 'Invalid workspaceId' });
      }
      ws = await M.TimetableWorkspace.findOne({ _id: wsId });
      if (!ws) {
        return res.status(404).json({ error: 'Target workspace not found' });
      }
    }

    if (!ws) {
      // Find caller's active/open development workspace in department
      const query = { status: { $in: ['open', 'editing'] } };
      if (caller?.deptId || req.user?.deptId) {
        query.deptId = sanitizeToObjectId(caller?.deptId || req.user.deptId);
      }
      ws = await M.TimetableWorkspace.findOne(query).sort({ updatedAt: -1 });
    }

    if (!ws) {
      // Require coordinator authority in targetDeptId before creating a workspace
      if (!targetDeptId || !(await ttAccess.isCoordinatorForDept(targetDeptId, req.user, caller))) {
        return res.status(403).json({
          error: 'Only the department coordinator can restore a commit into a Development draft (Rule ROLE-2)',
          code: 'ROLE-2'
        });
      }
      const newWsTrackId = (await getNextTrackId('TR-WKSP')) || `TR-WKSP-${String(Date.now()).slice(-4)}`;
      const wsSlug = `restore-${cleanTrackId.toLowerCase()}-${Date.now().toString(36)}`.slice(0, 64);
      ws = await M.TimetableWorkspace.create({
        trackId: newWsTrackId,
        name: `Restored from ${commit.trackId}`,
        slug: wsSlug,
        status: 'open',
        deptId: targetDeptId,
        deptName: req.user?.department || caller?.deptName || '',
        ownerId: caller?.teacherId || req.user._id,
        ownerName: req.user?.name || req.user?.fullName || 'Coordinator',
        classIds: commitClasses.map(c => c.classId).filter(Boolean)
      });
    }

    // B2: Check workspace structure permission (coordinator/collaborator) and submit-lock state
    const perm = await requireWorkspacePermission(req, res, ws, 'structure', { caller });
    if (!perm) return;

    if (ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find')) {
      const lockCheck = await submitLock.assertDraftsEditable(ws._id, commitClasses.map(c => c.classId));
      if (!lockCheck.ok) {
        return res.status(lockCheck.status || 409).json({
          error: lockCheck.error,
          code: lockCheck.code || 'SCR-6',
          classIds: lockCheck.classIds
        });
      }
    }

    // Create a pre-restore checkpoint when WorkspaceCheckpoint & WorkspaceClassDraft find are queryable
    if (
      ttAccess.isModelQueryable(M.WorkspaceCheckpoint, 'findOne') &&
      ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find') &&
      ttAccess.isModelQueryable(M.TimetableWorkspace, 'findById')
    ) {
      try {
        await createWorkspaceCheckpoint({
          workspaceId: ws._id,
          name: `Pre-restore (${commit.trackId})`,
          note: `Automatic checkpoint before restoring commit ${commit.trackId}`,
          kind: 'restore',
          author: { _id: caller?.teacherId || req.user?._id, name: req.user?.name || 'Coordinator' }
        });
      } catch (_) {}
    }

    // Restore each class into WorkspaceClassDraft (ENV-2: NEVER TOUCH M.SectionTimetable!)
    let restoredCount = 0;
    const wsClassIds = Array.isArray(ws.classIds) ? [...ws.classIds] : [];
    const wsClassIdSet = new Set(wsClassIds.map(id => String(id)));

    for (const cc of commitClasses) {
      const cIdStr = String(cc.classId);
      if (cc.classId && !wsClassIdSet.has(cIdStr)) {
        wsClassIds.push(cc.classId);
        wsClassIdSet.add(cIdStr);
      }

      if (typeof M.WorkspaceClassDraft.findOne === 'function') {
        const existingDraft = await M.WorkspaceClassDraft.findOne({ workspaceId: ws._id, classId: cc.classId });
        if (existingDraft && ['submitted', 'approved', 'committed'].includes(existingDraft.state)) {
          return res.status(409).json({ error: 'Draft is locked after submit for HoD approval (Rule SCR-6)', code: 'SCR-6' });
        }
      }

      await M.WorkspaceClassDraft.findOneAndUpdate(
        { workspaceId: ws._id, classId: cc.classId },
        {
          $set: {
            className: cc.className || '',
            grid: cc.grid || [],
            baseTrackId: commit.trackId,
            baseSeq: commit.seq || 0,
            state: 'editing',
            updatedBy: req.user?._id || null,
            updatedByName: req.user?.name || 'Coordinator'
          }
        },
        { upsert: true, returnDocument: 'after' }
      );
      restoredCount++;
    }

    ws.classIds = wsClassIds;
    if (typeof ws.save === 'function') {
      await ws.save();
    }

    await logAction(
      req.user?.trackId || '',
      req.user?.name || 'Coordinator',
      req.user?.role || 'teacher',
      'Timetable Commit Restored To Draft',
      `Restored commit ${commit.trackId} into workspace ${ws.trackId || ws._id} (${restoredCount} classes)`,
      'data',
      'info',
      req.ip,
      req.user?.sessionId,
      { module: 'timetable', subType: 'restore' }
    );

    res.json({
      ok: true,
      message: `Commit ${commit.trackId} restored to Development draft`,
      restoredTo: 'development',
      workspaceId: ws._id,
      workspaceTrackId: ws.trackId,
      classesRestored: restoredCount
    });
  } catch (err) {
    return next(err);
  }
}));

// POST /commits/:trackId/approve
router.post('/commits/:trackId/approve', authMiddleware, validate(S['POST /commits/:trackId/approve']), approvalRateLimiter, asyncHandler(async (req, res, next) => {
  try {
    const commit = await commitApproval.findCommitByIdOrTrackId(req.params.trackId);
    if (!commit) return res.status(404).json({ error: 'Commit not found' });

    const authz = await commitApproval.authorizeCommitDecision(req, commit, 'approve');
    if (!authz.allowed) {
      return res.status(authz.status || 403).json({
        error: authz.error,
        code: authz.code || 'PUB-4'
      });
    }

    const result = await commitApproval.applyAtomicApprove({
      commit,
      row: authz.row,
      req,
      comment: req.body?.comment
    });
    if (!result.ok) {
      return res.status(result.status || 409).json({
        error: result.error,
        code: result.code || 'INVALID_STATE'
      });
    }

    // Rule PUB-22: Production is never modified until coordinator explicitly commits
    res.json({
      ok: true,
      idempotent: Boolean(result.idempotent),
      alreadyDecided: Boolean(result.alreadyDecided),
      becameFullyApproved: Boolean(result.becameFullyApproved),
      needsNewEffectiveDate: Boolean(result.needsNewEffectiveDate),
      lateApproval: Boolean(result.lateApproval),
      ...(result.code ? { code: result.code } : {}),
      commit: result.commit,
      deployRun: null
    });
  } catch (err) {
    return next(err);
  }
}));

// POST /commits/:trackId/reject
router.post('/commits/:trackId/reject', authMiddleware, validate(S['POST /commits/:trackId/reject']), approvalRateLimiter, asyncHandler(async (req, res, next) => {
  try {
    const commit = await commitApproval.findCommitByIdOrTrackId(req.params.trackId);
    if (!commit) return res.status(404).json({ error: 'Commit not found' });

    const authz = await commitApproval.authorizeCommitDecision(req, commit, 'reject');
    if (!authz.allowed) {
      return res.status(authz.status || 403).json({
        error: authz.error,
        code: authz.code || 'PUB-4'
      });
    }

    const result = await commitApproval.applyAtomicReject({
      commit,
      row: authz.row,
      req,
      reason: req.body?.reason
    });
    if (!result.ok) {
      return res.status(result.status || 409).json({
        error: result.error,
        code: result.code || 'INVALID_STATE'
      });
    }

    res.json({
      ok: true,
      idempotent: Boolean(result.idempotent),
      alreadyDecided: Boolean(result.alreadyDecided),
      commit: result.commit
    });
  } catch (err) {
    return next(err);
  }
}));

// POST /commits/:trackId/effective-date — Coordinator picks new effective date after late approval and re-runs checks (Rule PUB-12)
router.post('/commits/:trackId/effective-date', authMiddleware, validate(S['POST /commits/:trackId/effective-date']), approvalRateLimiter, asyncHandler(async (req, res, next) => {
  try {
    const commit = await commitApproval.findCommitByIdOrTrackId(req.params.trackId);
    if (!commit) return res.status(404).json({ error: 'Commit not found' });

    const result = await commitApproval.applyNewEffectiveDate({
      commit,
      req,
      effectiveDate: req.body?.effectiveDate
    });
    if (!result.ok) {
      return res.status(result.status || 400).json({
        ok: false,
        error: result.error,
        code: result.code || 'PUB-12',
        ...(result.checks ? { checks: result.checks } : {}),
        ...(result.conflicts ? { conflicts: result.conflicts } : {}),
        ...(result.classes ? { classes: result.classes } : {})
      });
    }

    res.json({
      ok: true,
      effectiveDate: result.effectiveDate,
      effectiveDateKey: result.effectiveDateKey,
      checks: result.checks,
      commit: result.commit
    });
  } catch (err) {
    return next(err);
  }
}));

// POST /commits/:trackId/withdraw — Coordinator withdraws any time before go-live (Rule PUB-13)
router.post('/commits/:trackId/withdraw', authMiddleware, validate(S['POST /commits/:trackId/withdraw']), approvalRateLimiter, asyncHandler(async (req, res, next) => {
  try {
    const commit = await commitApproval.findCommitByIdOrTrackId(req.params.trackId);
    if (!commit) return res.status(404).json({ error: 'Commit not found' });

    const rbRules = await ttRulebook.getEnabledRulesMap();
    if (!ttRulebook.isEnabledInMap(rbRules, 'PUB-13') && commit.status === 'committed') {
      return res.status(403).json({
        ok: false,
        error: 'Withdrawing a committed push is disabled while Rule PUB-13 is turned off.',
        code: 'PUB-13'
      });
    }
    const result = await commitApproval.applyAtomicWithdraw({
      commit,
      req,
      reason: req.body?.reason
    });
    if (!result.ok) {
      return res.status(result.status || 409).json({
        ok: false,
        error: result.error,
        code: result.code || 'PUB-13'
      });
    }

    res.json({ ok: true, commit: result.commit });
  } catch (err) {
    return next(err);
  }
}));

// POST /commits/:trackId/commit — Coordinator commits after all required HOD approvals (Rule PUB-22)
router.post('/commits/:trackId/commit', authMiddleware, validate(S['POST /commits/:trackId/commit']), approvalRateLimiter, asyncHandler(async (req, res, next) => {
  try {
    const commit = await commitApproval.findCommitByIdOrTrackId(req.params.trackId);
    if (!commit) return res.status(404).json({ error: 'Commit not found' });

    const result = await commitApproval.applyAtomicCommit({ commit, req });
    if (!result.ok) {
      return res.status(result.status || 409).json({
        ok: false,
        error: result.error,
        code: result.code || 'PUB-22'
      });
    }

    res.json({
      ok: true,
      message: `Commit ${result.commit.trackId} committed. View run scheduled and maintenance window booking opened (Rule PUB-22).`,
      data: {
        commit: result.commit,
        viewRun: result.viewRun,
        windowBooking: result.windowBooking
      },
      commit: result.commit,
      viewRun: result.viewRun,
      windowBooking: result.windowBooking
    });
  } catch (err) {
    return next(err);
  }
}));

// POST /commits/:trackId/book-window — Coordinator books a maintenance window (Phase 11 / Rule PUB-23 / V1)
router.post('/commits/:trackId/book-window', authMiddleware, validate(S['POST /commits/:trackId/book-window']), denySudoAndPrincipal, requireManager, approvalRateLimiter, asyncHandler(async (req, res, next) => {
  try {
    const { trackId } = req.params;
    const { startTime, durationMinutes } = req.body;

    const result = await maintenanceWindowService.bookMaintenanceWindow({
      commitTrackId: trackId,
      startTime,
      durationMinutes,
      req,
      actor: req.user
    });

    if (!result.ok) {
      return res.status(result.status || 400).json({
        ok: false,
        error: result.error,
        code: result.code || 'PUB-23',
        conflictingWindow: result.conflictingWindow || null
      });
    }

    res.json({
      ok: true,
      message: result.message,
      window: result.window,
      data: result.window
    });
  } catch (err) {
    return next(err);
  }
}));

// GET /commits/:trackId/window — Retrieve booked window or allowed envelope
router.get('/commits/:trackId/window', authMiddleware, validate(S['GET /commits/:trackId/window']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Students cannot access maintenance windows (Rule VIEW-2)' });
    }
    const { trackId } = req.params;
    const commit = await commitApproval.findCommitByIdOrTrackId(trackId);
    if (!commit) return res.status(404).json({ error: 'Commit not found' });
    const caller = await resolveCallerContext(req).catch(() => null);
    if (!(await isCommitInCallerScope(req, caller, commit))) {
      return res.status(403).json({ error: 'Access denied: Commit is outside your department scope' });
    }

    const effKey = maintenanceWindowService.toDateKey(commit.effectiveDateKey || commit.effectiveDate);
    const envelope = await maintenanceWindowService.computeAllowedWindowEnvelope(effKey);
    const window = await M.MaintenanceWindow.findOne({
      commitTrackId: commit.trackId,
      status: { $in: ['scheduled', 'active', 'completed'] }
    }).lean();

    const now = new Date();
    let countdown = null;
    if (window && window.startTime) {
      const startMs = new Date(window.startTime).getTime();
      countdown = {
        now: now.toISOString(),
        windowStartTime: window.startTime,
        windowEndTime: window.endTime,
        msUntilStart: Math.max(0, startMs - now.getTime()),
        isStarted: now.getTime() >= startMs
      };
    }

    res.json({
      ok: true,
      data: {
        commitTrackId: commit.trackId,
        commitStatus: commit.status,
        effectiveDateKey: effKey,
        envelope,
        window: window || null,
        countdown
      }
    });
  } catch (err) {
    return next(err);
  }
}));

// POST /maintenance-windows/:id/reschedule — Sudo admin or coordinator reschedules window (Rule PUB-23)
router.post('/maintenance-windows/:id/reschedule', authMiddleware, validate(S['POST /maintenance-windows/:id/reschedule']), asyncHandler(async (req, res, next) => {
  try {
    const { id } = req.params;
    const { startTime, durationMinutes, reason } = req.body;

    const result = await maintenanceWindowService.rescheduleMaintenanceWindow({
      windowId: id,
      startTime,
      durationMinutes,
      reason,
      req
    });

    if (!result.ok) {
      return res.status(result.status || 400).json({
        ok: false,
        error: result.error,
        code: result.code || 'PUB-23'
      });
    }

    res.json({
      ok: true,
      message: result.message,
      window: result.window,
      data: result.window
    });
  } catch (err) {
    return next(err);
  }
}));

// Helper: check if caller is Sudo Admin, Super Admin, or booking/department Timetable Coordinator for a window
async function canManageMaintenanceWindow(windowDoc, req) {
  if (!req?.user) return false;
  const isSudo = ttAccess.isRealSudoUser(req.user) || Boolean(req.user?.isSudoAdmin || req.access?.flags?.isSudo || req.access?.isSudoAdmin);
  const isSuper = Boolean(req.user?.isSuperAdmin || req.access?.flags?.isSuper || req.access?.isSuperAdmin);
  if (isSudo) return true;
  if (isSuper && windowDoc && req.user?.deptId && windowDoc.departmentId && String(windowDoc.departmentId) === String(req.user.deptId)) return true;
  if (!windowDoc) return false;
  if (maintenanceWindowService.isUserCoordinatorForWindow({ user: req.user, access: req.access, win: windowDoc })) {
    return true;
  }
  const caller = await resolveCallerContext(req).catch(() => null);
  const deptIds = new Set();
  if (windowDoc.departmentId) deptIds.add(String(windowDoc.departmentId));
  if (Array.isArray(windowDoc.classIds) && windowDoc.classIds.length > 0 && M.Class) {
    try {
      const classes = await M.Class.find({ _id: { $in: windowDoc.classIds } }).select('deptId').lean();
      (classes || []).forEach(c => { if (c.deptId) deptIds.add(String(c.deptId)); });
    } catch (_) {}
  }
  for (const dId of deptIds) {
    if (await ttAccess.isCoordinatorForDept(dId, req.user, caller)) {
      return true;
    }
  }
  return false;
}

// GET /maintenance-windows/active — Get currently active or upcoming window
router.get('/maintenance-windows/active', authMiddleware, validate(S['GET /maintenance-windows/active']), asyncHandler(async (req, res, next) => {
  try {
    const window = await maintenanceWindowService.getActiveOrNextWindow();
    const canManage = window ? await canManageMaintenanceWindow(window, req) : false;
    res.json({
      ok: true,
      data: {
        window: window || null,
        canStop: Boolean(window && window.status === 'active' && canManage),
        canCancel: Boolean(window && window.status === 'scheduled' && canManage)
      }
    });
  } catch (err) {
    return next(err);
  }
}));

// POST /maintenance-windows/:id/end-early — Sudo/Super Admin or Timetable Coordinator ends running window early (Phase 11 Task 11.2, PUB-21, PUB-23)
router.post('/maintenance-windows/:id/end-early', authMiddleware, validate(S['POST /maintenance-windows/:id/end-early']), asyncHandler(async (req, res, next) => {
  try {
    const { id } = req.params;
    const filter = maintenanceWindowService.getWindowFilter(id);
    const existingWin = M.MaintenanceWindow && typeof M.MaintenanceWindow.findOne === 'function'
      ? await M.MaintenanceWindow.findOne(filter).lean()
      : null;

    const allowed = await canManageMaintenanceWindow(existingWin, req);
    if (!allowed) {
      return res.status(403).json({
        ok: false,
        error: 'Only Sudo Admin, Super Admin, or the Timetable Coordinator can end a running maintenance window early',
        code: 'FORBIDDEN'
      });
    }

    const reason = (typeof req.body?.reason === 'string' ? req.body.reason.trim() : '');
    if (!reason) {
      return res.status(400).json({
        ok: false,
        error: 'A reason is required to end a maintenance window early',
        code: 'REASON_REQUIRED'
      });
    }

    const result = await maintenanceWindowService.endWindowEarly({
      windowId: id,
      endedBy: {
        id: req.user._id,
        name: req.user.name || req.user.fullName,
        role: req.user.role
      },
      reason,
      req
    });

    if (!result || !result.ok) {
      return res.status(result?.status || 400).json({
        ok: false,
        error: result?.error || 'Failed to end maintenance window early',
        code: result?.code || 'END_EARLY_FAILED'
      });
    }

    // Broadcast to boards to remove the maintenance overlay
    try {
      const boardSocketService = require('../services/board.socket');
      if (typeof boardSocketService.broadcastBoardMaintenance === 'function') {
        boardSocketService.broadcastBoardMaintenance({ status: 'ended_early' });
      }
    } catch (_) {}

    res.json({
      ok: true,
      message: 'Maintenance window ended early successfully',
      window: result.window,
      data: result.window
    });
  } catch (err) {
    return next(err);
  }
}));

// POST /maintenance-windows/:id/cancel — Sudo/Super Admin or Timetable Coordinator cancels a scheduled window before start
router.post('/maintenance-windows/:id/cancel', authMiddleware, validate(S['POST /maintenance-windows/:id/cancel']), asyncHandler(async (req, res, next) => {
  try {
    const { id } = req.params;
    const filter = maintenanceWindowService.getWindowFilter(id);
    const existingWin = M.MaintenanceWindow && typeof M.MaintenanceWindow.findOne === 'function'
      ? await M.MaintenanceWindow.findOne(filter).lean()
      : null;

    const allowed = await canManageMaintenanceWindow(existingWin, req);
    if (!allowed) {
      return res.status(403).json({
        ok: false,
        error: 'Only Sudo Admin, Super Admin, or the Timetable Coordinator can cancel this scheduled maintenance window',
        code: 'FORBIDDEN'
      });
    }

    const reason = (typeof req.body?.reason === 'string' && req.body.reason.trim())
      ? req.body.reason.trim()
      : 'Cancelled by coordinator or administrator';

    const result = await maintenanceWindowService.cancelScheduledWindow({
      windowId: id,
      cancelledBy: {
        id: req.user._id,
        name: req.user.name || req.user.fullName,
        role: req.user.role
      },
      reason,
      req
    });

    if (!result || !result.ok) {
      return res.status(result?.status || 400).json({
        ok: false,
        error: result?.error || 'Failed to cancel maintenance window',
        code: result?.code || 'CANCEL_FAILED'
      });
    }

    res.json({
      ok: true,
      message: 'Scheduled maintenance window cancelled',
      window: result.window,
      data: result.window
    });
  } catch (err) {
    return next(err);
  }
}));

// ── Phase 11 Task 11.4: Force Edit After Failed Go-Live (PUB-21) ──

// Helper: check if caller has force-edit authority (coordinator of the class's programme dept or booking coordinator)
async function verifyForceEditAccess(window, req) {
  if (!window) return { allowed: false, status: 404, error: 'Maintenance window not found' };
  if (window.status !== 'active') {
    return { allowed: false, status: 400, error: `Window is not active (current status: ${window.status})`, code: 'WINDOW_NOT_ACTIVE' };
  }
  if (!window.hasOpenErrors) {
    return { allowed: false, status: 400, error: 'Window has no open errors; force edit is only available after a failed go-live (PUB-21)', code: 'NO_OPEN_ERRORS' };
  }

  // Check deadline: end of today in institution time zone
  if (window.forceEditAllowedUntil && new Date() > new Date(window.forceEditAllowedUntil)) {
    return { allowed: false, status: 403, error: 'Force edit period expired at end of day (Rule PUB-21)', code: 'FORCE_EDIT_EXPIRED' };
  }

  const u = req.user;

  // Match coordinator ID
  const callerTeacherId = String(u?.teacherId || u?._id || '');
  if (window.coordinatorId && String(window.coordinatorId) === callerTeacherId) {
    return { allowed: true };
  }

  // Programme department coordinator check (Rule PUB-21)
  const caller = await resolveCallerContext(req).catch(() => null);
  const classes = await M.Class.find({ _id: { $in: window.classIds || [] } }).select('deptId').lean();
  const deptIds = new Set((classes || []).map(c => String(c.deptId)).filter(Boolean));
  if (window.departmentId) deptIds.add(String(window.departmentId));

  for (const dId of deptIds) {
    if (await ttAccess.isCoordinatorForDept(dId, u, caller)) {
      return { allowed: true };
    }
  }

  return { allowed: false, status: 403, error: 'Only the coordinator of the class\'s programme department can force-edit Production (Rule PUB-21)', code: 'FORBIDDEN' };
}

// GET /maintenance-windows/:id/force-edit — Get context for force-edit console
router.get('/maintenance-windows/:id/force-edit', authMiddleware, validate(S['GET /maintenance-windows/:id/force-edit']), asyncHandler(async (req, res, next) => {
  try {
    const { id } = req.params;
    const filter = maintenanceWindowService.getWindowFilter(id);
    const window = await M.MaintenanceWindow.findOne(filter);
    const authCheck = await verifyForceEditAccess(window, req);
    if (!authCheck.allowed) {
      return res.status(authCheck.status).json({ ok: false, error: authCheck.error, code: authCheck.code });
    }

    const classes = await M.Class.find({ _id: { $in: window.classIds } }).select('_id name deptId deptName year section').lean();
    const production = await M.SectionTimetable.find({ classId: { $in: window.classIds } }).lean();

    res.json({
      ok: true,
      data: {
        window: {
          trackId: window.trackId,
          commitTrackId: window.commitTrackId,
          status: window.status,
          hasOpenErrors: window.hasOpenErrors,
          openErrors: window.openErrors,
          forceEditAllowedUntil: window.forceEditAllowedUntil
        },
        classes,
        production,
        openErrors: window.openErrors,
        deadline: window.forceEditAllowedUntil
      }
    });
  } catch (err) {
    return next(err);
  }
}));

// PUT /maintenance-windows/:id/force-edit-slot — Edit a Production slot directly
router.put('/maintenance-windows/:id/force-edit-slot', authMiddleware, validate(S['PUT /maintenance-windows/:id/force-edit-slot']), asyncHandler(async (req, res, next) => {
  try {
    const { id } = req.params;
    const filter = maintenanceWindowService.getWindowFilter(id);
    const window = await M.MaintenanceWindow.findOne(filter);
    const authCheck = await verifyForceEditAccess(window, req);
    if (!authCheck.allowed) {
      return res.status(authCheck.status).json({ ok: false, error: authCheck.error, code: authCheck.code });
    }

    const { classId, slotKey, slot, payload } = req.body;
    if (!classId || !slotKey) {
      return res.status(400).json({ ok: false, error: 'classId and slotKey are required' });
    }

    const cId = sanitizeToObjectId(classId);
    if (!cId || !window.classIds.some(cid => String(cid) === String(cId))) {
      return res.status(400).json({ ok: false, error: 'Target classId is not part of this maintenance window push' });
    }

    const updatedSlotContent = slot || payload || {};
    let sec = await M.SectionTimetable.findOne({ classId: cId });
    if (!sec) {
      const cls = await M.Class.findById(cId).lean();
      sec = new M.SectionTimetable({
        classId: cId,
        className: cls?.name || 'Class',
        deptId: cls?.deptId,
        deptName: cls?.deptName,
        slots: {},
        headVersion: 1
      });
    }

    if (!sec.slots || typeof sec.slots !== 'object') sec.slots = {};
    if (Object.keys(updatedSlotContent).length === 0) {
      delete sec.slots[slotKey];
    } else {
      sec.slots[slotKey] = updatedSlotContent;
    }
    sec.headVersion = (sec.headVersion || 1) + 1;
    sec.updatedBy = req.user.name || 'Coordinator Force Edit';
    sec.deployedAt = new Date();
    sec.markModified('slots');
    await sec.save();

    // Log in Production history (HIS-4)
    if (M.TimetableVersion && typeof M.TimetableVersion.create === 'function') {
      try {
        await M.TimetableVersion.create([{
          type: 'production',
          classId: cId,
          className: sec.className || '',
          version: sec.headVersion,
          versionName: `Force Edit (${slotKey})`,
          label: `v${sec.headVersion}`,
          status: 'published',
          publishedBy: req.user.name || 'Coordinator',
          publishedAt: new Date(),
          savedByTrackId: req.user.trackId || '',
          changeSummary: `Force edit slot ${slotKey}`,
          commitTrackId: window.commitTrackId,
          effectiveDate: window.effectiveDate,
          effectiveDateKey: window.effectiveDateKey,
          snapshot: { slots: sec.slots }
        }]);
      } catch (_) {}
    }

    await logAction(
      req.user.trackId || 'System',
      req.user.name || 'Coordinator',
      req.user.role || 'coordinator',
      'Timetable Force Edit',
      `Direct production slot ${slotKey} modified via force-edit for class ${sec.className || cId}`,
      'data',
      'info',
      undefined,
      req.sessionID,
      { module: 'timetable', subType: 'force-edit', classId: cId, slotKey, windowTrackId: window.trackId }
    );

    res.json({
      ok: true,
      message: 'Production slot updated via force-edit',
      data: {
        classId: cId,
        slotKey,
        version: sec.headVersion
      }
    });
  } catch (err) {
    return next(err);
  }
}));

// POST /maintenance-windows/:id/force-edit-resolve — "No errors" marker to complete go-live (PUB-21)
router.post('/maintenance-windows/:id/force-edit-resolve', authMiddleware, validate(S['POST /maintenance-windows/:id/force-edit-resolve']), asyncHandler(async (req, res, next) => {
  try {
    const { id } = req.params;
    const filter = maintenanceWindowService.getWindowFilter(id);
    const window = await M.MaintenanceWindow.findOne(filter);
    const authCheck = await verifyForceEditAccess(window, req);
    if (!authCheck.allowed) {
      return res.status(authCheck.status).json({ ok: false, error: authCheck.error, code: authCheck.code });
    }

    // Re-check readiness checks using shared engine (PUB-10, PUB-21)
    let hardBlocks = [];
    if (window.workspaceId) {
      try {
        const { evaluateSubmitChecks } = require('../services/submitChecks');
        const checksResult = await evaluateSubmitChecks({
          workspaceId: window.workspaceId,
          classIds: window.classIds,
          effectiveDate: window.effectiveDateKey || window.effectiveDate,
          expandCombined: true
        });
        if (!checksResult.ok && Array.isArray(checksResult.hardBlocks) && checksResult.hardBlocks.length > 0) {
          hardBlocks = checksResult.hardBlocks;
        }
      } catch (err) {
        if (err.message && err.message.startsWith('Gate failed')) {
          hardBlocks = [{ id: 'PUB-10', message: err.message }];
        }
      }
    }

    // Also check Conflict Engine v2
    if (window.workspaceId && hardBlocks.length === 0) {
      try {
        const { detectConflictsV2 } = require('../services/timetableConflicts');
        const conflicts = await detectConflictsV2({
          workspaceId: window.workspaceId,
          classIds: window.classIds,
          checkUnresolved: true
        });
        const hardConflicts = conflicts.filter(c => c.severity === 'hard');
        if (hardConflicts.length > 0) {
          hardBlocks = hardConflicts.map(hc => ({ id: 'STF-4', message: hc.message }));
        }
      } catch (_) {}
    }

    if (hardBlocks.length > 0) {
      return res.status(400).json({
        ok: false,
        error: `Cannot mark "No errors": ${hardBlocks.length} hard conflict(s) or rule violation(s) remain (Rule PUB-21)`,
        code: 'HARD_ERRORS_REMAINING',
        hardBlocks
      });
    }

    // Clean! "No errors" confirmed:
    // 1. Mark window open errors resolved
    window.hasOpenErrors = false;
    window.openErrors = '';
    await window.save();

    // 2. Notify HOD of the resolved push (PUB-21)
    for (const cId of window.classIds) {
      try {
        const cls = await M.Class.findById(cId).lean();
        if (cls?.deptId) {
          const deptDoc = await M.Department.findById(cls.deptId).lean();
          if (deptDoc?.hodId) {
            await sendNotice('tt.deployed', {
              type: 'timetable-deploy',
              from: req.user.name || 'Coordinator',
              fromRole: 'Coordinator',
              toTeacherId: deptDoc.hodId,
              message: `Production timetable for ${cls.name || 'your department'} is now officially live following force-edit resolution (Rule PUB-21).`,
              priority: 'Normal',
              status: 'Delivered',
              dedupeKey: `${window.commitTrackId}:force-edit-hod:${deptDoc.hodId}:${Date.now()}`
            }, { reason: 'hod_of' }).catch(err => console.warn('[notify] failed', 'timetable-deploy', err.name));
          }
        }
      } catch (_) {}
    }

    // 3. Complete window & notify admins (PUB-24)
    await maintenanceWindowService.setWindowRunFinished(window.trackId);

    // 4. Log Action
    await logAction(
      req.user.trackId || 'System',
      req.user.name || 'Coordinator',
      req.user.role || 'coordinator',
      'Timetable Force Edit Resolved',
      `Force edit resolved with "No errors" for window ${window.trackId}. Timetable is live in Production.`,
      'data',
      'info',
      undefined,
      req.sessionID,
      { module: 'timetable', subType: 'force-edit-resolve', windowTrackId: window.trackId }
    );

    res.json({
      ok: true,
      message: 'No errors confirmed. Timetable is now live in Production (Rule PUB-21).',
      data: {
        windowTrackId: window.trackId,
        commitTrackId: window.commitTrackId
      }
    });
  } catch (err) {
    return next(err);
  }
}));

// POST /commits/:trackId/deploy
router.post('/commits/:trackId/deploy', authMiddleware, validate(S['POST /commits/:trackId/deploy']), asyncHandler(async (req, res, next) => {
  try {
    const { trackId } = req.params;
    const commit = await M.TimetableCommit.findOne({
      $or: [{ trackId }, { _id: (trackId.length === 24 && /^[0-9a-fA-F]{24}$/.test(trackId)) ? trackId : null }]
    });
    if (!commit) return res.status(404).json({ error: 'Commit not found' });

    const caller = await resolveCallerContext(req).catch(() => null);
    if (ttAccess.isPrincipalUser(req.user)) {
      return res.status(403).json({ error: 'Principal cannot deploy commits', code: 'PUB-22' });
    }

    let ws = null;
    if (commit.workspaceId) {
      ws = await M.TimetableWorkspace.findById(commit.workspaceId).lean();
    }
    if (ws) {
      const perm = await requireWorkspacePermission(req, res, ws, 'deploy', { caller });
      if (!perm) return;
    } else if (!ttAccess.isRealSudoUser(req.user)) {
      const isCoord = caller.deptId ? await ttAccess.isCoordinatorForDept(caller.deptId, req.user, caller) : false;
      if (!isCoord) {
        return res.status(403).json({ error: 'Only owner department coordinators or Sudo Admin can deploy', code: 'PUB-22' });
      }
    }

    const rbRules = await ttRulebook.getEnabledRulesMap();
    const pub22Active = ttRulebook.isEnabledInMap(rbRules, 'PUB-22');
    if (pub22Active && commit.status !== 'committed') {
      return res.status(400).json({ error: `Commit must be 'committed' to deploy; current status is '${commit.status}' (PUB-22)` });
    }
    if (!pub22Active && commit.status === 'approved') {
      commit.status = 'committed';
      commit.committedAt = commit.committedAt || new Date();
      commit.committedBy = { name: req.user.name || 'System' };
      await commit.save().catch(() => {});
    }

    const deployRes = await executeDeployPipeline(commit, { actor: req.user, enabledRules: rbRules });
    if (!deployRes.ok && deployRes.stage === 0) {
      return res.status(400).json({ ok: false, error: deployRes.error, deployRun: deployRes.deployRun });
    }

    res.json({ ok: true, commit, deployRun: deployRes.deployRun });
  } catch (err) {
    return next(err);
  }
}));

// ── Deploys Endpoints ──

router.get('/deploys/:runId', authMiddleware, validate(S['GET /deploys/:runId']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Students cannot access deploy details (Rule VIEW-2)' });
    }
    const deployRun = await M.DeployRun.findById(req.params.runId).lean();
    if (!deployRun) {
      return res.status(404).json({ error: 'DeployRun not found' });
    }
    const commit = await M.TimetableCommit.findOne({ trackId: deployRun.commitTrackId }).lean();
    const caller = await resolveCallerContext(req).catch(() => null);
    if (commit && !(await isCommitInCallerScope(req, caller, commit))) {
      return res.status(403).json({ error: 'Access denied: Deploy run is outside your department scope' });
    }
    if (!commit && !ttAccess.isRealSudoUser(req.user) && !ttAccess.isPrincipalUser(req.user)) {
      return res.status(403).json({ error: 'Access denied' });
    }
    res.json({
      ok: true,
      deployRun,
      commit
    });
  } catch (err) {
    return next(err);
  }
}));

router.post('/deploys/:runId/retry', authMiddleware, validate(S['POST /deploys/:runId/retry']), requireDeployRetryAccess, asyncHandler(async (req, res, next) => {
  try {
    const stageKey = parseInt(req.body.stage, 10);
    if (isNaN(stageKey) || stageKey < 2 || stageKey > 6) {
      return res.status(400).json({ error: 'Invalid or non-retryable stage key (must be 2, 3, 4, 5, or 6)' });
    }
    if (!ttAccess.isRealSudoUser(req.user) && !isSudoAdmin(req.user) && !req.user.isPrincipal && M.DeployRun) {
      const runDoc = await M.DeployRun.findOne({ $or: [{ runId: req.params.runId }, ...(mongoose.isValidObjectId(req.params.runId) ? [{ _id: req.params.runId }] : [])] }).lean();
      if (!runDoc) return res.status(404).json({ error: 'Deploy run not found' });
      const caller = await resolveCallerContext(req).catch(() => null);
      const runDeptId = runDoc.deptId || runDoc.departmentId;
      if (runDeptId && (!caller?.deptId || String(runDeptId) !== String(caller.deptId))) {
        return res.status(403).json({ error: 'Forbidden: Deploy run belongs to another department' });
      }
      if (!runDeptId && runDoc.commitId && M.TimetableCommit) {
        const cm = await M.TimetableCommit.findById(runDoc.commitId).select('deptId classIds').lean();
        if (cm && cm.deptId && (!caller?.deptId || String(cm.deptId) !== String(caller.deptId))) {
          return res.status(403).json({ error: 'Forbidden: Deploy run commit belongs to another department' });
        }
      }
    }

    const result = await retryStage(req.params.runId, stageKey, req.user);
    res.json(result);
  } catch (err) {
    return next(err);
  }
}));

// ── Scheduled Go-Live Endpoint (Forward only,) ──

router.post('/commits/:trackId/schedule', authMiddleware, validate(S['POST /commits/:trackId/schedule']), denySudoAndPrincipal, requireCoordOrHod, asyncHandler(async (req, res, next) => {
  try {
    const { trackId } = req.params;
    const { goLiveAt } = req.body;
    if (!goLiveAt) {
      return res.status(400).json({ error: 'goLiveAt date is required' });
    }
    const scheduledDate = new Date(goLiveAt);
    if (isNaN(scheduledDate.getTime())) {
      return res.status(400).json({ error: 'Invalid goLiveAt date format' });
    }
    if (scheduledDate <= new Date()) {
      return res.status(400).json({ error: 'goLiveAt must be in the future (cannot be in the past or present)' });
    }

    const commit = await M.TimetableCommit.findOne({
      $or: [{ trackId }, { _id: (trackId.length === 24 && /^[0-9a-fA-F]{24}$/.test(trackId)) ? trackId : null }]
    });
    if (!commit) return res.status(404).json({ error: 'Commit not found' });

    const caller = await resolveCallerContext(req).catch(() => null);
    let wsDeptId = null;
    if (commit.workspaceId) {
      const ws = await M.TimetableWorkspace.findById(commit.workspaceId).select('deptId').lean();
      wsDeptId = ws?.deptId;
    }
    if (caller.deptId && wsDeptId && String(caller.deptId) !== String(wsDeptId)) {
      return res.status(403).json({ error: 'Only coordinators or HoD of the workspace department can schedule go-live' });
    }

    commit.goLiveAt = scheduledDate;
    await commit.save();

    res.json({ ok: true, commit });
  } catch (err) {
    return next(err);
  }
}));

// ── Hotfix Lane Endpoint (HoD only, runs full pipeline, D15) ──

router.post('/hotfix', authMiddleware, validate(S['POST /hotfix']), async (req, res) => {
  // Retired in plan task 1.6 (ENV-1, ENV-5, ENV-11).
  res.status(410).json({ error: "The hotfix lane is retired. Production changes only through a submitted push or a force edit (rulebook ENV-2, ENV-5)." });
});

// ── TimetableUserState Endpoints ──

router.get('/user-state', authMiddleware, validate(S['GET /user-state']), asyncHandler(async (req, res, next) => {
  try {
    const state = await M.TimetableUserState.findOne({ userId: req.user._id }).lean();
    if (!state) {
      return res.json({
        ok: true,
        env: 'production',
        activeWorkspaceId: null,
        openTabs: [],
        prefs: { freezePanes: true }
      });
    }
    res.json({
      ok: true,
      env: state.env || 'production',
      activeWorkspaceId: state.activeWorkspaceId || null,
      openTabs: state.openTabs || [],
      prefs: state.prefs || { freezePanes: true }
    });
  } catch (err) {
    return next(err);
  }
}));

router.put('/user-state', authMiddleware, validate(S['PUT /user-state']), asyncHandler(async (req, res, next) => {
  try {
    const update = {};
    if (req.body.env && ['production', 'development'].includes(req.body.env)) {
      update.env = req.body.env;
    }
    if (req.body.activeWorkspaceId !== undefined) {
      update.activeWorkspaceId = req.body.activeWorkspaceId ? sanitizeToObjectId(req.body.activeWorkspaceId) : null;
    }
    if (Array.isArray(req.body.openTabs)) {
      update.openTabs = req.body.openTabs.map(t => ({
        id: String(t.id || '').slice(0, 64),
        title: sanitizeToString(t.title || '').slice(0, 120),
        sectionName: sanitizeToString(t.sectionName || '').slice(0, 120),
        viewType: String(t.viewType || 'section').slice(0, 64),
        classId: t.classId ? (sanitizeToObjectId(t.classId) || sanitizeToString(t.classId)) : null,
        viewParams: t.viewParams && typeof t.viewParams === 'object' ? t.viewParams : {},
        mode: String(t.mode || 'production').slice(0, 64)
      }));
    }
    if (req.body.prefs && typeof req.body.prefs === 'object') {
      update.prefs = {
        freezePanes: req.body.prefs.freezePanes !== false
      };
    }

    const state = await M.TimetableUserState.findOneAndUpdate(
      { userId: req.user._id },
      { $set: update },
      { returnDocument: 'after', upsert: true }
    ).lean();

    res.json({ ok: true, state });
  } catch (err) {
    return next(err);
  }
}));

router.get('/workspace-state/:id', authMiddleware, validate(S['GET /workspace-state/:id']), asyncHandler(async (req, res, next) => {
  try {
    const wsId = req.params.id ? sanitizeToObjectId(req.params.id) : null;
    const state = await M.TimetableUserState.findOne({ userId: req.user._id }).lean();
    if (!state) {
      return res.json({
        ok: true,
        workspaceId: wsId,
        env: 'production',
        openTabs: [],
        prefs: { freezePanes: true }
      });
    }
    res.json({
      ok: true,
      workspaceId: wsId || state.activeWorkspaceId,
      env: state.env || 'production',
      openTabs: state.openTabs || [],
      prefs: state.prefs || { freezePanes: true }
    });
  } catch (err) {
    return next(err);
  }
}));

router.put('/workspace-state/:id', authMiddleware, validate(S['PUT /workspace-state/:id']), asyncHandler(async (req, res, next) => {
  try {
    const wsId = req.params.id ? sanitizeToObjectId(req.params.id) : null;
    const update = { activeWorkspaceId: wsId };
    if (req.body.env && ['production', 'development'].includes(req.body.env)) {
      update.env = req.body.env;
    }
    if (Array.isArray(req.body.openTabs)) {
      update.openTabs = req.body.openTabs.map(t => ({
        id: String(t.id || '').slice(0, 64),
        title: sanitizeToString(t.title || '').slice(0, 120),
        sectionName: sanitizeToString(t.sectionName || '').slice(0, 120),
        viewType: String(t.viewType || 'section').slice(0, 64),
        classId: t.classId ? (sanitizeToObjectId(t.classId) || sanitizeToString(t.classId)) : null,
        viewParams: t.viewParams && typeof t.viewParams === 'object' ? t.viewParams : {},
        mode: String(t.mode || 'production').slice(0, 64)
      }));
    }
    if (req.body.prefs && typeof req.body.prefs === 'object') {
      update.prefs = {
        freezePanes: req.body.prefs.freezePanes !== false
      };
    }

    const state = await M.TimetableUserState.findOneAndUpdate(
      { userId: req.user._id },
      { $set: update },
      { returnDocument: 'after', upsert: true }
    ).lean();

    res.json({ ok: true, state });
  } catch (err) {
    return next(err);
  }
}));

// ── Workspace CRUD & Lifecycle Endpoints ──

router.get('/workspaces', authMiddleware, validate(S['GET /workspaces']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Students do not have timetable workspace access (Rule VIEW-2)', code: 'VIEW-2' });
    }
    const caller = await resolveCallerContext(req).catch(() => null);
    const { scope = 'dept' } = req.query;
    if (scope !== 'shared' && !(await ttAccess.hasFullTimetableAccess(req.user, caller))) {
      const perm = {
        code: 'SHR-TAB-RESTRICTED',
        status: 403,
        reason: "Access denied: 'workspaces' is restricted to Timetable Coordinators, HoDs, or authorized staff. Shared Edit access only permits Timetable Matrix."
      };
      await ttAccess.logPermissionRefusal(req, 'tab:workspaces', perm);
      return res.status(403).json({ error: perm.reason, code: perm.code, tab: 'workspaces' });
    }
    const isReader = ttAccess.isRealSudoUser(req.user) || ttAccess.isPrincipalUser(req.user);

    let query = {};
    let ownerOrClauses = null;

    if (scope === 'archived') {
      query.status = 'archived';
      if (!isReader) {
        if (!caller.deptId) return res.json({ ok: true, workspaces: [] });
        query.deptId = caller.deptId;
      }
    } else if (scope === 'mine') {
      query.status = 'open';
      if (caller.teacherId) {
        ownerOrClauses = [
          { ownerId: caller.teacherId },
          { 'collaborators.teacherId': caller.teacherId }
        ];
      } else if (!isReader) {
        if (!caller.deptId) return res.json({ ok: true, workspaces: [] });
        query.deptId = caller.deptId;
      }
    } else if (scope === 'shared') {
      // Find active, unexpired workspaces shared with caller or caller's dept (matching RoleAssignment for auto-supporting)
      const activeShares = await fetchActiveSharesForCaller(req, caller);
      const wsIds = activeShares.map(s => s.workspaceId).filter(Boolean);
      if (!wsIds.length) {
        return res.json({ ok: true, workspaces: [] });
      }
      query = { _id: { $in: wsIds }, status: 'open' };
    } else {
      // Default: 'dept'
      query.status = 'open';
      if (!isReader) {
        if (!caller.deptId) return res.json({ ok: true, workspaces: [] });
        query.deptId = caller.deptId;
      }
    }

    if (req.query.kind && ['development', 'production'].includes(req.query.kind)) {
      query.kind = req.query.kind;
    }
    query.isAutogenOnly = { $ne: true };
    if (scope !== 'shared') query.isDefault = { $ne: true }; // the main drafts are not a workspace of the Hub

    let qOrClauses = null;
    if (req.query.q && String(req.query.q).trim()) {
      const qRegex = new RegExp(escapeRegex(String(req.query.q).trim()), 'i');
      qOrClauses = [
        { name: qRegex },
        { trackId: qRegex },
        { slug: qRegex }
      ];
    }

    // Preserve owner filter when search filter `q` is also specified (B10)
    if (ownerOrClauses && qOrClauses) {
      query.$and = [{ $or: ownerOrClauses }, { $or: qOrClauses }];
    } else if (ownerOrClauses) {
      query.$or = ownerOrClauses;
    } else if (qOrClauses) {
      query.$or = qOrClauses;
    }

    const rawWorkspaces = await M.TimetableWorkspace.find(query)
      .sort({ lastActivityAt: -1, updatedAt: -1 })
      .lean();
    const workspaces = await Promise.all(rawWorkspaces.map(w => devDrafts.ensureWorkspaceTrackId(w)));

    res.json({
      ok: true,
      workspaces: workspaces.map(w => ({
        ...w,
        classCount: (w.classIds || []).length
      }))
    });
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces', authMiddleware, validate(S['POST /workspaces']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const { getSetting } = require('../utils/settingsCache');
    const mods = await getSetting('models');
    if (mods?.timetable?.workspaceV2 === false) {
      return res.status(403).json({
        error: 'Timetable Workspace V2 is currently disabled by administrator.',
        moduleDisabled: true,
        disabledSettings: [{ key: 'models.timetable.workspaceV2', label: 'Timetable Workspace V2' }]
      });
    }
    const caller = await resolveCallerContext(req).catch(() => null);
    if (!caller.deptId) {
      return res.status(400).json({ error: 'User does not belong to a valid department' });
    }

    const isCoord = await ttAccess.isCoordinatorForDept(caller.deptId, req.user, caller);
    if (!isCoord) {
      const perm = { code: 'ROLE-2', status: 403, reason: 'Only the department timetable coordinator may create workspaces (Rule ROLE-2)' };
      await ttAccess.logPermissionRefusal(req, 'createWorkspace', perm);
      return res.status(403).json({ error: perm.reason, code: perm.code });
    }

    const { name, academicYear, semester, label, classIds = [], forkFrom } = req.body;
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Workspace name is required' });
    }

    const trackId = await getNextTrackId('TR-WKSP');
    let baseSlug = slugify(name);
    let slug = baseSlug;
    let counter = 1;

    while (await M.TimetableWorkspace.findOne({ deptId: caller.deptId, slug })) {
      counter++;
      slug = `${baseSlug}-${counter}`;
    }

    const targetClassIds = Array.isArray(classIds) ? classIds.map(sanitizeToObjectId).filter(Boolean) : [];

    const ws = new M.TimetableWorkspace({
      trackId,
      name: name.trim(),
      slug,
      deptId: caller.deptId,
      deptName: caller.deptName,
      ownerId: caller.teacherId || caller.deptId,
      ownerName: caller.teacherName || req.user.name,
      academicYear: academicYear || '',
      semester: semester || 'Odd',
      label: label ? String(label).trim() : '',
      status: 'open',
      classIds: targetClassIds,
      forkedFrom: {
        kind: forkFrom?.kind === 'workspace' ? 'workspace' : 'production',
        workspaceId: forkFrom?.workspaceId ? sanitizeToObjectId(forkFrom.workspaceId) : null,
        atTrackId: forkFrom?.atTrackId || null
      },
      collaborators: [],
      lastActivityAt: new Date(),
      createdBy: req.user._id
    });

    await ws.save();

    // Every class gets its own new draft, kept inside this workspace. It starts empty unless the
    // request names something to copy from.
    if (!forkFrom && targetClassIds.length) {
      const classDocs = await M.Class.find({ _id: { $in: targetClassIds } }).select('_id name').lean();
      await devDrafts.createEmptyDrafts({
        workspaceId: ws._id,
        classes: classDocs,
        actor: { _id: req.user._id, name: req.user.name || '' }
      });
    }
    for (const cId of forkFrom ? targetClassIds : []) {
      let draftGrid = [];
      let baseTrackId = null;
      let baseSeq = 0;

      if (forkFrom?.kind === 'workspace' && forkFrom.workspaceId) {
        const parentDraft = await M.WorkspaceClassDraft.findOne({
          workspaceId: forkFrom.workspaceId,
          classId: cId
        }).lean();
        if (parentDraft) {
          draftGrid = parentDraft.grid || [];
          baseTrackId = parentDraft.baseTrackId;
          baseSeq = parentDraft.baseSeq || 0;
        }
      } else {
        const sec = await M.SectionTimetable.findOne({ classId: cId }).lean();
        if (sec) {
          draftGrid = slotsToGrid(sec.slots);
          baseTrackId = sec.headTrackId || null;
          baseSeq = sec.headSeq || 0;
        }
      }

      const cls = await M.Class.findById(cId).select('name').lean();
      const [draftTrackId] = await devDrafts.nextDraftIds(1);

      await M.WorkspaceClassDraft.create({
        workspaceId: ws._id,
        classId: cId,
        className: cls?.name || '',
        ...(draftTrackId ? { trackId: draftTrackId } : {}),
        grid: draftGrid,
        baseTrackId,
        baseSeq,
        revision: 1,
        state: 'editing',
        updatedBy: req.user._id,
        updatedByName: req.user.name || ''
      });
    }

    invalidateEffectiveCache(ws._id);

    await logAction({
      req,
      user: req.user,
      action: 'workspace-create',
      details: `Created workspace "${ws.name}" (${ws.trackId}) with ${targetClassIds.length} classes`,
      category: 'data',
      module: 'timetable',
      subType: 'workspace-create'
    });

    res.json({ ok: true, workspace: ws });
  } catch (err) {
    return next(err);
  }
}));

// ── Shared With Me & My Shares Routes (Must precede /workspaces/:id) ──

router.get('/workspaces/shared-with-me', authMiddleware, validate(S['GET /workspaces/shared-with-me']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Students do not have timetable workspace access (Rule VIEW-2)', code: 'VIEW-2' });
    }
    const caller = await resolveCallerContext(req).catch(() => null);
    const shares = await fetchActiveSharesForCaller(req, caller);
    if (!shares.length) {
      return res.json({ ok: true, workspaces: [], shares: [] });
    }

    const wsIds = [...new Set(shares.map(s => s.workspaceId).filter(Boolean).map(String))];
    const workspaces = await M.TimetableWorkspace.find({
      _id: { $in: wsIds },
      status: 'open'
    }).lean();

    const wsMap = new Map(workspaces.map(w => [String(w._id), w]));
    const isCoord = await ttAccess.isCoordinatorForAnyDept(req.user, caller);
    const result = [];
    for (const s of shares) {
      const ws = wsMap.get(String(s.workspaceId));
      if (!ws) continue;
      const shareCode = await ttAccess.ensureShareCode(s);
      const shareUrl = ttAccess.resolveShareLinkTarget({ ...s, shareCode }, { workspace: ws, isCoordinator: isCoord });
      result.push({
        ...s,
        shareCode,
        shareUrl,
        workspace: ws
      });
    }

    res.json({ ok: true, shares: result, workspaces });
  } catch (err) {
    return next(err);
  }
}));

router.get('/shares/shared-with-me', authMiddleware, validate(S['GET /shares/shared-with-me']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Students do not have timetable workspace access (Rule VIEW-2)', code: 'VIEW-2' });
    }
    const caller = await resolveCallerContext(req).catch(() => null);
    const rawShares = await fetchActiveSharesForCaller(req, caller);
    const isCoord = await ttAccess.isCoordinatorForAnyDept(req.user, caller);
    const shares = await Promise.all(rawShares.map(async s => {
      const shareCode = await ttAccess.ensureShareCode(s);
      const shareUrl = ttAccess.resolveShareLinkTarget({ ...s, shareCode }, { isCoordinator: isCoord });
      return { ...s, shareCode, shareUrl };
    }));
    res.json({ ok: true, shares });
  } catch (err) {
    return next(err);
  }
}));

router.get('/shares/mine', authMiddleware, validate(S['GET /shares/mine']), asyncHandler(async (req, res, next) => {
  try {
    const caller = await resolveCallerContext(req).catch(() => null);
    if (!caller.deptId) return res.json({ ok: true, shares: [] });

    const workspaces = await M.TimetableWorkspace.find({ deptId: caller.deptId }).select('_id').lean();
    const wsIds = workspaces.map(w => w._id);
    const shares = await M.WorkspaceShare.find({ workspaceId: { $in: wsIds } }).lean();
    res.json({ ok: true, shares });
  } catch (err) {
    return next(err);
  }
}));

router.get('/workspaces/:id', authMiddleware, validate(S['GET /workspaces/:id']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const ws = req.workspace || await M.TimetableWorkspace.findById(req.params.id).lean();
    if (!ws) {
      return res.status(404).json({ error: 'Workspace not found' });
    }

    const perm = req.workspacePerm || null;
    const allowedClassIds = perm?.capabilities?.allowedClassIds || [];

    let drafts = await M.WorkspaceClassDraft.find({ workspaceId: ws._id }).lean();
    if (!perm?.capabilities?.isCoordinator && !perm?.capabilities?.isSudoAdmin && !perm?.capabilities?.isPrincipal && allowedClassIds.length > 0) {
      drafts = drafts.filter(d => allowedClassIds.includes(String(d.classId)));
    }
    if (perm?.capabilities?.isCoordinator && drafts.some(d => !d.trackId) && ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'updateOne')) {
      await devDrafts.backfillDraftIds(ws._id); // drafts stored before draft ids existed
      const withIds = await M.WorkspaceClassDraft.find({ workspaceId: ws._id }).select('trackId').lean();
      const idOf = new Map((withIds || []).map(d => [String(d._id), d.trackId]));
      drafts = drafts.map(d => ({ ...d, trackId: idOf.get(String(d._id)) || d.trackId || null }));
    }
    const classIds = drafts.map(d => d.classId);

    // Compute stale flags vs SectionTimetable heads
    const heads = await M.SectionTimetable.find({ classId: { $in: classIds } }).select('classId headTrackId headSeq').lean();
    const headMap = new Map();
    heads.forEach(h => headMap.set(String(h.classId), h));

    const draftsWithStale = drafts.map(d => {
      const head = headMap.get(String(d.classId));
      const isStale = Boolean(head && head.headTrackId && d.baseTrackId && head.headTrackId !== d.baseTrackId);
      return {
        ...d,
        slotCount: (d.grid || []).length,
        isEmpty: devDrafts.isEmptyDraft(d),
        isStale,
        currentHeadTrackId: head?.headTrackId || null
      };
    });

    const allActiveShares = await M.WorkspaceShare.find({ workspaceId: ws._id, status: 'active' }).lean();
    const visibleShares = (perm?.capabilities?.isCoordinator || perm?.capabilities?.isSudoAdmin || perm?.capabilities?.isPrincipal)
      ? allActiveShares
      : allActiveShares.filter(s => req.workspaceShare && String(s._id) === String(req.workspaceShare._id));

    res.json({
      ok: true,
      workspace: ws,
      drafts: draftsWithStale,
      shares: visibleShares,
      capabilities: perm?.capabilities || null
    });
  } catch (err) {
    return next(err);
  }
}));

router.get('/workspaces/:id/details', authMiddleware, validate(S['GET /workspaces/:id/details']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const ws = req.workspace || await M.TimetableWorkspace.findById(req.params.id).lean();
    if (!ws) {
      return res.status(404).json({ error: 'Workspace not found' });
    }

    const perm = req.workspacePerm || null;
    const caps = perm?.capabilities || {};
    const caller = req.callerContext || await resolveCallerContext(req);
    const allowedClassIds = (caps.allowedClassIds || []).map(String);
    const isUnrestricted = Boolean(caps.isCoordinator || caps.isSudoAdmin || caps.isPrincipal || allowedClassIds.length === 0);
    const allowedSet = new Set(allowedClassIds);
    const requestedClassId = req.query.classId ? sanitizeToObjectId(req.query.classId) : null;
    const historyLimit = Math.min(200, Math.max(10, parseInt(req.query.historyLimit, 10) || 80));
    const now = new Date();

    // 1. Drafts & class metadata
    const qDrafts = M.WorkspaceClassDraft.find({ workspaceId: ws._id });
    let drafts = (typeof qDrafts?.lean === 'function' ? await qDrafts.lean() : await qDrafts) || [];
    if (!isUnrestricted && allowedClassIds.length > 0) {
      drafts = drafts.filter(d => allowedSet.has(String(d.classId)));
    }

    const draftClassIds = drafts.map(d => d.classId).filter(Boolean);
    const classMap = new Map();
    if (draftClassIds.length > 0 && ttAccess.isModelQueryable(M.Class, 'find')) {
      try {
        const qCls = M.Class.find({ _id: { $in: draftClassIds } }).select('_id name code semester year section deptId department');
        const clsDocs = (typeof qCls?.lean === 'function' ? await qCls.lean() : await qCls) || [];
        clsDocs.forEach(c => classMap.set(String(c._id), c));
      } catch (_) {}
    }

    const headMap = new Map();
    if (draftClassIds.length > 0 && ttAccess.isModelQueryable(M.SectionTimetable, 'find')) {
      try {
        const qHeads = M.SectionTimetable.find({ classId: { $in: draftClassIds } }).select('classId headTrackId headSeq');
        const heads = (typeof qHeads?.lean === 'function' ? await qHeads.lean() : await qHeads) || [];
        heads.forEach(h => headMap.set(String(h.classId), h));
      } catch (_) {}
    }

    const classes = drafts.map(d => {
      const cid = String(d.classId || '');
      const clsDoc = classMap.get(cid);
      const head = headMap.get(cid);
      const isEmpty = devDrafts.isEmptyDraft(d);
      const isStale = Boolean(head && head.headTrackId && d.baseTrackId && head.headTrackId !== d.baseTrackId);
      const cname = d.className || clsDoc?.name || 'Class';
      return {
        _id: d._id || cid,
        classId: cid,
        className: cname,
        trackId: d.trackId || null,
        deptId: d.deptId || clsDoc?.deptId || null,
        slotCount: Array.isArray(d.grid) ? d.grid.length : 0,
        isEmpty,
        isStale,
        updatedAt: d.updatedAt || null,
        updatedByName: d.updatedByName || ''
      };
    });

    const summary = {
      totalClasses: classes.length,
      editedClasses: classes.filter(c => !c.isEmpty).length,
      emptyClasses: classes.filter(c => c.isEmpty).length,
      staleClasses: classes.filter(c => c.isStale).length,
      totalSlots: classes.reduce((acc, c) => acc + c.slotCount, 0)
    };

    // 2. Clashes list (L0 internal, L1 Production, L2 other open workspaces)
    // Pass only non-empty drafts so Default Workspace empty slots do not hide untouched live classes from L1.
    let rawClashes = [];
    const nonEmptyDraftClassIds = classes.filter(c => !c.isEmpty).map(c => String(c.classId));
    if (nonEmptyDraftClassIds.length > 0) {
      try {
        const { detectConflictsV2 } = require('../services/timetableConflicts');
        rawClashes = await detectConflictsV2({
          workspaceId: ws._id,
          classIds: nonEmptyDraftClassIds
        });
      } catch (_) {
        rawClashes = [];
      }
    }

    const filteredClashes = (!isUnrestricted && allowedClassIds.length > 0)
      ? (rawClashes || []).filter(c => allowedSet.has(String(c.classId || '')) || (c.otherClassId && allowedSet.has(String(c.otherClassId))))
      : (rawClashes || []);

    const severityRank = { hard: 0, soft: 1, warning: 2 };
    const clashes = filteredClashes
      .map((c, idx) => {
        const layer = c.layer || 'L0';
        const layerLabel = layer === 'L0'
          ? 'Within workspace'
          : (layer === 'L1'
            ? 'Live Production'
            : (c.otherWorkspaceName ? `Workspace: ${c.otherWorkspaceName}` : 'Other workspace'));
        return {
          id: c.dedupeKey || `${c.kind || 'clash'}-${idx}`,
          kind: c.kind || c.type || 'conflict',
          type: c.type || c.kind || 'conflict',
          severity: c.severity || 'hard',
          layer,
          layerLabel,
          classId: c.classId ? String(c.classId) : null,
          className: c.className || classMap.get(String(c.classId || ''))?.name || '',
          otherClassId: c.otherClassId ? String(c.otherClassId) : null,
          otherClassName: c.otherClassName || (c.otherClassId ? classMap.get(String(c.otherClassId))?.name || '' : ''),
          otherWorkspaceId: c.otherWorkspaceId ? String(c.otherWorkspaceId) : null,
          otherWorkspaceName: c.otherWorkspaceName || '',
          teacherId: c.teacherId ? String(c.teacherId) : null,
          teacherName: c.teacherName || c.teacher || '',
          roomId: c.roomId ? String(c.roomId) : null,
          roomName: c.roomName || c.room || '',
          day: c.day || '',
          period: Number.isFinite(Number(c.period)) ? Number(c.period) : null,
          startMin: Number.isFinite(Number(c.startMin)) ? Number(c.startMin) : null,
          endMin: Number.isFinite(Number(c.endMin)) ? Number(c.endMin) : null,
          message: c.message || 'Timetable conflict detected'
        };
      })
      .sort((a, b) => {
        const sr = (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9);
        if (sr !== 0) return sr;
        const dc = String(a.day).localeCompare(String(b.day));
        if (dc !== 0) return dc;
        return (a.startMin ?? 0) - (b.startMin ?? 0);
      });

    const clashSummary = {
      total: clashes.length,
      hard: clashes.filter(c => c.severity === 'hard').length,
      soft: clashes.filter(c => c.severity === 'soft').length,
      warning: clashes.filter(c => c.severity === 'warning').length,
      byLayer: {
        L0: clashes.filter(c => c.layer === 'L0').length,
        L1: clashes.filter(c => c.layer === 'L1').length,
        L2: clashes.filter(c => c.layer === 'L2').length
      }
    };

    // 3. Shared Users list ("Who has access" — never expose shareCode/shareUrl here)
    const qShares = M.WorkspaceShare.find({ workspaceId: ws._id, status: 'active' });
    const rawShares = (typeof qShares?.lean === 'function' ? await qShares.lean() : await qShares) || [];
    const activeShares = rawShares.filter(s => s && !ttAccess.isShareExpired(s, now));

    const userIdsToLoad = new Set();
    if (ws.createdBy && mongoose.isValidObjectId(ws.createdBy)) userIdsToLoad.add(String(ws.createdBy));
    activeShares.forEach(s => { if (s.userId && mongoose.isValidObjectId(s.userId)) userIdsToLoad.add(String(s.userId)); });
    (ws.collaborators || []).forEach(c => { if (c.teacherId && mongoose.isValidObjectId(c.teacherId)) userIdsToLoad.add(String(c.teacherId)); });

    const deptIdsToLoad = new Set();
    if (ws.deptId && mongoose.isValidObjectId(ws.deptId)) deptIdsToLoad.add(String(ws.deptId));
    activeShares.forEach(s => {
      if (s.toDeptId && mongoose.isValidObjectId(s.toDeptId)) deptIdsToLoad.add(String(s.toDeptId));
      if (s.userDeptId && mongoose.isValidObjectId(s.userDeptId)) deptIdsToLoad.add(String(s.userDeptId));
    });

    const teacherMap = new Map();
    if (userIdsToLoad.size > 0 && ttAccess.isModelQueryable(M.Teacher, 'find')) {
      try {
        const idArr = Array.from(userIdsToLoad);
        const qT = M.Teacher.find({ $or: [{ _id: { $in: idArr } }, { userId: { $in: idArr } }] })
          .select('_id userId fullName name deptId department deptCode designation');
        const tDocs = (typeof qT?.lean === 'function' ? await qT.lean() : await qT) || [];
        tDocs.forEach(t => {
          if (t._id) teacherMap.set(String(t._id), t);
          if (t.userId) teacherMap.set(String(t.userId), t);
        });
      } catch (_) {}
    }

    const userMap = new Map();
    if (userIdsToLoad.size > 0 && ttAccess.isModelQueryable(M.User, 'find')) {
      try {
        const qU = M.User.find({ _id: { $in: Array.from(userIdsToLoad) } }).select('_id name role deptId');
        const uDocs = (typeof qU?.lean === 'function' ? await qU.lean() : await qU) || [];
        uDocs.forEach(u => userMap.set(String(u._id), u));
      } catch (_) {}
    }

    const deptMap = new Map();
    if (deptIdsToLoad.size > 0 && ttAccess.isModelQueryable(M.Department, 'find')) {
      try {
        const qD = M.Department.find({ _id: { $in: Array.from(deptIdsToLoad) } }).select('_id name code');
        const dDocs = (typeof qD?.lean === 'function' ? await qD.lean() : await qD) || [];
        dDocs.forEach(d => deptMap.set(String(d._id), d));
      } catch (_) {}
    }

    const ownerTeacher = ws.createdBy ? teacherMap.get(String(ws.createdBy)) : null;
    const ownerUser = ws.createdBy ? userMap.get(String(ws.createdBy)) : null;
    const wsDept = ws.deptId ? deptMap.get(String(ws.deptId)) : null;
    const ownerName = ownerTeacher?.fullName || ownerTeacher?.name || ownerUser?.name || ws.createdByName || 'Workspace Owner';
    const ownerSub = [ownerTeacher?.designation, ownerTeacher?.department || ownerTeacher?.deptCode || wsDept?.name].filter(Boolean).join(' · ') || 'Timetable Owner';

    const sharedUsers = [
      {
        id: ws.createdBy ? String(ws.createdBy) : 'owner',
        shareId: null,
        targetType: 'owner',
        userId: ws.createdBy ? String(ws.createdBy) : null,
        deptId: ws.deptId ? String(ws.deptId) : null,
        name: ownerName,
        subtext: ownerSub,
        level: 'owner',
        editorMode: 'full',
        roleLabel: 'Owner',
        kind: 'owner',
        isAuto: false,
        isOwner: true,
        scope: 'workspace',
        classIds: [],
        classNames: [],
        scopeLabel: 'Full workspace',
        sharedByName: '',
        sharedAt: ws.createdAt || null,
        expiresAt: null,
        status: 'active'
      }
    ];

    const seenUserShareIds = new Set(ws.createdBy ? [String(ws.createdBy)] : []);
    for (const s of activeShares) {
      const targetIsUser = Boolean(s.userId);
      const tDoc = targetIsUser ? teacherMap.get(String(s.userId)) : null;
      const uDoc = targetIsUser ? userMap.get(String(s.userId)) : null;
      const dDoc = (s.toDeptId || s.userDeptId) ? deptMap.get(String(s.toDeptId || s.userDeptId)) : null;
      if (targetIsUser) seenUserShareIds.add(String(s.userId));

      const normLevel = ttAccess.normalizeShareLevel(s.level || 'viewer');
      const editorMode = s.editorMode || (s.level === 'fill' ? 'fill' : 'full');
      let roleLabel = 'Viewer';
      if (normLevel === 'editor') roleLabel = editorMode === 'fill' ? 'Fill-in Editor' : 'Editor';
      else if (normLevel === 'commenter') roleLabel = 'Commenter';

      const sClassIds = ttAccess.getAllowedShareClassIds(s).map(String);
      const sClassNames = sClassIds.map(cid => classMap.get(cid)?.name).filter(Boolean);
      const scopeLabel = sClassNames.length > 0
        ? (sClassNames.length === 1 ? sClassNames[0] : `${sClassNames.length} classes`)
        : (sClassIds.length > 0 ? `${sClassIds.length} class${sClassIds.length === 1 ? '' : 'es'}` : 'Whole workspace');

      const name = targetIsUser
        ? (tDoc?.fullName || tDoc?.name || uDoc?.name || s.userName || 'Collaborator')
        : (`${dDoc?.name || s.toDeptName || 'Department'} Coordinators`);
      const subtext = targetIsUser
        ? ([tDoc?.designation, tDoc?.department || tDoc?.deptCode || dDoc?.name].filter(Boolean).join(' · ') || 'Individual share')
        : (s.kind === 'auto-supporting' ? 'Supporting dept coordinator' : (s.kind === 'approval-hod' ? 'Approving HoD review' : 'Department-wide share'));

      sharedUsers.push({
        id: String(s._id),
        shareId: String(s._id),
        targetType: targetIsUser ? 'user' : 'dept',
        userId: s.userId ? String(s.userId) : null,
        deptId: (s.toDeptId || s.userDeptId) ? String(s.toDeptId || s.userDeptId) : null,
        name,
        subtext,
        level: normLevel,
        editorMode,
        roleLabel,
        kind: s.kind || 'manual',
        isAuto: s.kind === 'auto-supporting' || s.kind === 'approval-hod',
        isOwner: false,
        scope: s.scope || 'workspace',
        classIds: sClassIds,
        classNames: sClassNames,
        scopeLabel,
        sharedByName: s.sharedBy?.name || '',
        sharedAt: s.sharedAt || s.createdAt || null,
        expiresAt: s.expiresAt || s.endsAt || null,
        status: s.status || 'active'
      });
    }

    for (const col of (ws.collaborators || [])) {
      if (!col || !col.teacherId) continue;
      const cid = String(col.teacherId);
      if (seenUserShareIds.has(cid)) continue;
      seenUserShareIds.add(cid);
      const tDoc = teacherMap.get(cid);
      sharedUsers.push({
        id: `collab-${cid}`,
        shareId: null,
        targetType: 'user',
        userId: cid,
        deptId: tDoc?.deptId ? String(tDoc.deptId) : null,
        name: tDoc?.fullName || tDoc?.name || col.name || 'Collaborator',
        subtext: [tDoc?.designation, tDoc?.department || tDoc?.deptCode].filter(Boolean).join(' · ') || 'Workspace collaborator',
        level: col.role === 'editor' ? 'editor' : 'viewer',
        editorMode: 'full',
        roleLabel: col.role === 'editor' ? 'Editor' : 'Viewer',
        kind: 'collaborator',
        isAuto: false,
        isOwner: false,
        scope: 'workspace',
        classIds: [],
        classNames: [],
        scopeLabel: 'Whole workspace',
        sharedByName: '',
        sharedAt: null,
        expiresAt: null,
        status: 'active'
      });
    }

    let pendingRequestsCount = 0;
    if (caps.canShare && ttAccess.isModelQueryable(M.WorkspaceAccessRequest, 'countDocuments')) {
      try {
        pendingRequestsCount = await M.WorkspaceAccessRequest.countDocuments({ workspaceId: ws._id, status: 'pending' });
      } catch (_) {}
    }

    // 4. Activity / History feed (DraftOp + Checkpoints + Commits)
    const draftRef = await resolveDraftRef(req);
    const history = [];

    if (ttAccess.isModelQueryable(M.DraftOp, 'find')) {
      try {
        const opOr = [{ workspaceId: ws._id }];
        if (draftRef?.draftId) opOr.push({ draftId: draftRef.draftId });
        const opFilter = { $or: opOr };
        if (!isUnrestricted && allowedClassIds.length > 0) {
          opFilter.classId = { $in: allowedClassIds };
        }
        const ops = await M.DraftOp.find(opFilter)
          .sort({ seq: -1, receivedAt: -1 })
          .limit(historyLimit)
          .select('_id draftId workspaceId classId seq slotKey type actionLabel meta userId userName editedAt receivedAt kind')
          .lean();
        for (const op of (ops || [])) {
          const cid = op.classId ? String(op.classId) : null;
          history.push({
            id: String(op._id || `op-${op.seq}`),
            entryType: 'op',
            seq: op.seq,
            type: op.type || 'edit',
            kind: op.kind || 'edit',
            actionLabel: op.actionLabel || `${op.type || 'edit'}${op.slotKey ? ` at ${op.slotKey}` : ''}`,
            classId: cid,
            className: cid ? (classMap.get(cid)?.name || '') : '',
            slotKey: op.slotKey || '',
            actorId: op.userId ? String(op.userId) : null,
            actorName: op.userName || 'Coordinator',
            timestamp: op.receivedAt || op.editedAt || op.createdAt || null,
            meta: op.meta || null
          });
        }
      } catch (_) {}
    }

    if (isUnrestricted && ttAccess.isModelQueryable(M.WorkspaceCheckpoint, 'find')) {
      try {
        const cps = await M.WorkspaceCheckpoint.find({ workspaceId: ws._id })
          .sort({ seq: -1 })
          .limit(20)
          .select('_id seq name note kind author createdAt classes.classId classes.className')
          .lean();
        for (const cp of (cps || [])) {
          history.push({
            id: String(cp._id || `cp-${cp.seq}`),
            entryType: 'checkpoint',
            seq: cp.seq,
            type: 'checkpoint',
            kind: cp.kind || 'checkpoint',
            actionLabel: cp.name ? `Checkpoint #${cp.seq}: ${cp.name}` : `Checkpoint #${cp.seq}`,
            classId: null,
            className: (cp.classes || []).map(c => c.className).filter(Boolean).slice(0, 3).join(', '),
            slotKey: '',
            actorId: cp.author?.id ? String(cp.author.id) : null,
            actorName: cp.author?.name || 'Coordinator',
            timestamp: cp.createdAt || null,
            meta: cp.note ? { note: cp.note } : null
          });
        }
      } catch (_) {}
    }

    if (isUnrestricted && ttAccess.isModelQueryable(M.TimetableCommit, 'find')) {
      try {
        const commits = await M.TimetableCommit.find({ workspaceId: ws._id })
          .sort({ createdAt: -1 })
          .limit(15)
          .select('_id trackId message status submittedBy createdAt effectiveDate effectiveDateKey')
          .lean();
        for (const cm of (commits || [])) {
          history.push({
            id: String(cm._id || cm.trackId),
            entryType: 'commit',
            seq: null,
            type: 'commit',
            kind: cm.status || 'submitted',
            trackId: cm.trackId || '',
            status: cm.status || '',
            actionLabel: cm.message ? `${cm.trackId}: ${cm.message}` : `Commit ${cm.trackId}`,
            classId: null,
            className: cm.effectiveDateKey ? `Effective ${cm.effectiveDateKey}` : '',
            slotKey: '',
            actorId: cm.submittedBy?.id ? String(cm.submittedBy.id) : null,
            actorName: cm.submittedBy?.name || 'Coordinator',
            timestamp: cm.createdAt || null,
            meta: null
          });
        }
      } catch (_) {}
    }

    history.sort((a, b) => {
      const ta = a.timestamp ? new Date(a.timestamp).getTime() : 0;
      const tb = b.timestamp ? new Date(b.timestamp).getTime() : 0;
      if (tb !== ta) return tb - ta;
      return (b.seq || 0) - (a.seq || 0);
    });

    // 5. Versions list (30-min buckets + pinned permanent versions)
    const canViewVersions = Boolean(
      caps.isCoordinator ||
      caps.isSudoAdmin ||
      caps.isPrincipal ||
      await ttAccess.hasFullTimetableAccess(req.user, caller)
    );
    let versions = [];
    if (canViewVersions && ttAccess.isModelQueryable(M.DraftVersion, 'find')) {
      try {
        const vOr = [{ workspaceId: ws._id }];
        if (draftRef?.draftId) vOr.push({ draftId: draftRef.draftId });
        const vFilter = {
          $and: [
            { $or: vOr },
            {
              $or: [
                { pinned: true },
                { expiresAt: null },
                { expiresAt: { $exists: false } },
                { expiresAt: { $gt: now } }
              ]
            }
          ]
        };
        if (!isUnrestricted && allowedClassIds.length > 0) {
          vFilter.classIds = { $in: allowedClassIds };
        }
        const rawVersions = await M.DraftVersion.find(vFilter)
          .sort({ startedAt: -1 })
          .limit(30)
          .select('-endSnapshot')
          .lean();
        versions = (rawVersions || [])
          .filter(v => v && (v.pinned || !v.expiresAt || new Date(v.expiresAt) > now))
          .map(v => {
            const isPermanent = Boolean(v.pinned);
            const fallbackExp = v.startedAt ? new Date(new Date(v.startedAt).getTime() + VERSION_TTL_MS) : null;
            return {
              ...v,
              isPermanent,
              expiresAt: isPermanent ? null : (v.expiresAt || fallbackExp),
              canDelete: isVersionEditableByCaller(v, req.user || {}),
              classNames: (v.classIds || []).map(cid => classMap.get(String(cid))?.name || '').filter(Boolean)
            };
          });
      } catch (_) {
        versions = [];
      }
    }

    res.json({
      ok: true,
      workspace: {
        ...ws,
        deptName: wsDept?.name || ws.deptName || '',
        deptCode: wsDept?.code || ''
      },
      owner: sharedUsers[0],
      summary,
      classes,
      clashes,
      clashSummary,
      sharedUsers,
      pendingRequestsCount,
      history: history.slice(0, historyLimit),
      versions,
      requestedClassId: requestedClassId ? String(requestedClassId) : null,
      capabilities: {
        ...caps,
        canViewVersions,
        canRestoreVersion: Boolean(caps.isCoordinator && !ws.isAutogenOnly),
        canSaveVersion: Boolean(caps.isCoordinator || caps.canEditSlots),
        canManageAccess: Boolean(caps.canShare)
      }
    });
  } catch (err) {
    return next(err);
  }
}));

router.patch('/workspaces/:id', authMiddleware, validate(S['PATCH /workspaces/:id']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const caller = await resolveCallerContext(req).catch(() => null);
    if (!(await requireWorkspacePermission(req, res, ws, 'structure', { caller }))) return;

    // Renaming / relabelling is harmless while a commit is in flight; only collaborator changes are guarded.
    if (Array.isArray(req.body.collaborators) && M.TimetableCommit && typeof M.TimetableCommit.findOne === 'function') {
      const pendingCommit = await M.TimetableCommit.findOne({
        workspaceId: ws._id,
        status: { $in: ['pending_approval', 'approved', 'committed', 'scheduled'] }
      }).lean();
      if (pendingCommit) {
        return res.status(400).json({
          error: `Cannot change collaborators: Commit ${pendingCommit.trackId} is in status "${pendingCommit.status}". Resolve pending commits first.`
        });
      }
    }

    const { name, label, academicYear, semester, collaborators } = req.body;
    if (name && typeof name === 'string' && name.trim()) {
      ws.name = name.trim();
      ws.slug = slugify(name);
    }
    if (label !== undefined) ws.label = String(label).trim();
    if (academicYear !== undefined) ws.academicYear = String(academicYear).trim();
    if (semester !== undefined) ws.semester = semester;

    if (Array.isArray(collaborators)) {
      ws.collaborators = collaborators.map(c => ({
        teacherId: sanitizeToObjectId(c.teacherId),
        teacherName: String(c.teacherName || ''),
        role: c.role === 'viewer' ? 'viewer' : 'editor',
        addedBy: req.user._id,
        addedAt: new Date()
      }));
    }

    ws.lastActivityAt = new Date();
    await ws.save();

    res.json({ ok: true, workspace: ws });
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/classes', authMiddleware, validate(S['POST /workspaces/:id/classes']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const caller = await resolveCallerContext(req).catch(() => null);
    if (!(await requireWorkspacePermission(req, res, ws, 'structure', { caller }))) return;

    const rawClasses = req.body.classIds || [req.body.classId];
    const incomingIds = (Array.isArray(rawClasses) ? rawClasses : [rawClasses]).map(sanitizeToObjectId).filter(Boolean);

    const existingClassIdSet = new Set((ws.classIds || []).map(String));
    const newlyAdded = [];

    for (const cId of incomingIds) {
      if (existingClassIdSet.has(String(cId))) continue;

      ws.classIds.push(cId);
      existingClassIdSet.add(String(cId));
      newlyAdded.push(cId);
    }

    // A class added to the workspace gets a new empty draft, like the classes it was created with.
    if (newlyAdded.length) {
      const classDocs = await M.Class.find({ _id: { $in: newlyAdded } }).select('_id name').lean();
      await devDrafts.createEmptyDrafts({
        workspaceId: ws._id,
        classes: classDocs,
        actor: { _id: req.user._id, name: req.user.name || '' }
      });
    }

    ws.lastActivityAt = new Date();
    await ws.save();
    invalidateEffectiveCache(ws._id);
    await syncSupportingDeptShares(ws._id, { workspace: ws, actor: req.user, ip: req.ip }).catch(() => {});

    await logAction({
      req,
      user: req.user,
      action: 'class-add',
      details: `Added ${newlyAdded.length} class(es) to workspace ${ws.trackId}`,
      category: 'data',
      module: 'timetable',
      subType: 'class-add'
    });

    res.json({ ok: true, workspace: ws, addedClassIds: newlyAdded });
  } catch (err) {
    return next(err);
  }
}));

router.delete('/workspaces/:id/classes/:classId', authMiddleware, validate(S['DELETE /workspaces/:id/classes/:classId']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const caller = await resolveCallerContext(req).catch(() => null);
    if (!(await requireWorkspacePermission(req, res, ws, 'structure', { caller }))) return;

    if (ws.isDefault) {
      return res.status(400).json({ error: 'Every class keeps its main Development draft.', code: 'DEFAULT_DRAFTS' });
    }
    const targetCId = String(req.params.classId);

    // SCR-6: a submitted class is held for approval; removing it would orphan the pending commit and the
    // unlock on reject or withdraw. It can be removed after the submission is withdrawn or rejected.
    const lockCheck = await submitLock.assertDraftsEditable(ws._id, [targetCId]);
    if (!lockCheck.ok) {
      return res.status(lockCheck.status || 409).json({
        error: lockCheck.error,
        code: lockCheck.code || 'SCR-6',
        classIds: lockCheck.classIds
      });
    }

    ws.classIds = (ws.classIds || []).filter(id => String(id) !== targetCId);
    ws.lastActivityAt = new Date();
    await ws.save();

    await M.WorkspaceClassDraft.deleteOne({ workspaceId: ws._id, classId: targetCId });
    invalidateEffectiveCache(ws._id);
    await syncSupportingDeptShares(ws._id, { workspace: ws, actor: req.user, ip: req.ip }).catch(() => {});

    await logAction({
      req,
      user: req.user,
      action: 'class-remove',
      details: `Removed class ${targetCId} from workspace ${ws.trackId}`,
      category: 'data',
      module: 'timetable',
      subType: 'class-remove'
    });

    res.json({ ok: true, removedClassId: targetCId });
  } catch (err) {
    return next(err);
  }
}));


router.post('/workspaces/:id/lens', authMiddleware, validate(S['POST /workspaces/:id/lens']), asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    const { lens } = req.body || {};
    if (ws.kind === 'production' && lens === 'development') {
      return res.status(400).json({ error: 'Production workspace is locked to production lens. Fork to Development Workspace to create drafts.' });
    }
    res.json({ ok: true, lens: lens || ws.kind || 'production' });
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/archive', authMiddleware, validate(S['POST /workspaces/:id/archive']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const caller = await resolveCallerContext(req).catch(() => null);
    if (!(await requireWorkspacePermission(req, res, ws, 'structure', { caller }))) return;

    if (ws.isDefault) {
      return res.status(400).json({ error: 'The main Development drafts of a department cannot be archived.', code: 'DEFAULT_DRAFTS' });
    }

    // Z19 / N23: Block archive if any commit is pending_approval, approved, committed, or scheduled
    const pendingCommit = await M.TimetableCommit.findOne({
      workspaceId: ws._id,
      status: { $in: ['pending_approval', 'approved', 'committed', 'scheduled'] }
    }).lean();
    if (pendingCommit) {
      return res.status(400).json({
        error: `Cannot archive workspace while commit ${pendingCommit.trackId} is in status "${pendingCommit.status}". Resolve or abort the commit first.`
      });
    }

    ws.status = 'archived';
    ws.archivedAt = new Date();
    ws.archivedBy = req.user._id;
    ws.lastActivityAt = new Date();
    await ws.save();

    // Mark shares done (ending auto-supporting shares + dropping live sockets)
    await endAutoSharesForWorkspace(ws._id, 'archived').catch(() => {});
    await M.WorkspaceShare.updateMany(
      { workspaceId: ws._id, status: 'active' },
      { $set: { status: 'done', doneAt: new Date() } }
    );

    invalidateEffectiveCache(ws._id);

    await logAction({
      req,
      user: req.user,
      action: 'workspace-archive',
      details: `Archived workspace ${ws.trackId} (${ws.name})`,
      category: 'data',
      module: 'timetable',
      subType: 'workspace-archive'
    });

    res.json({ ok: true, workspace: ws });
  } catch (err) {
    return next(err);
  }
}));

router.delete('/workspaces/:id', authMiddleware, validate(S['DELETE /workspaces/:id']), denySudoAndPrincipal, requireManager, approvalRateLimiter, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const caller = await resolveCallerContext(req).catch(() => null);
    if (!(await requireWorkspacePermission(req, res, ws, 'structure', { caller }))) return;

    if (ws.isDefault) {
      return res.status(400).json({ error: 'The main Development drafts of a department cannot be deleted.', code: 'DEFAULT_DRAFTS' });
    }

    const pendingCommit = await M.TimetableCommit.findOne({
      workspaceId: ws._id,
      status: { $in: ['pending_approval', 'approved', 'committed', 'scheduled'] }
    }).lean();
    if (pendingCommit) {
      return res.status(400).json({
        error: `Cannot delete workspace while commit ${pendingCommit.trackId} is in status "${pendingCommit.status}". Resolve or abort the commit first.`
      });
    }

    await endAutoSharesForWorkspace(ws._id, 'deleted').catch(() => {});

    const delModels = [
      M.WorkspaceClassDraft,
      M.WorkspaceDraftCopy,
      M.WorkspaceCheckpoint,
      M.WorkspaceShare,
      M.WorkspaceLink,
      M.WorkspaceAccessRequest,
      M.WorkspaceComment,
      M.DraftOp,
      M.DraftVersion,
      M.TimetableDraft
    ];
    await Promise.all(
      delModels
        .filter(model => model && typeof model.deleteMany === 'function')
        .map(model => model.deleteMany({ workspaceId: ws._id }))
    );
    await M.TimetableWorkspace.deleteOne({ _id: ws._id });

    invalidateEffectiveCache(ws._id);

    await logAction({
      req,
      user: req.user,
      action: 'workspace-delete',
      details: `Permanently deleted workspace ${ws.trackId} (${ws.name})`,
      category: 'data',
      module: 'timetable',
      subType: 'workspace-delete'
    });

    res.json({ ok: true, deletedWorkspaceId: String(ws._id) });
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/unarchive', authMiddleware, validate(S['POST /workspaces/:id/unarchive']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const caller = await resolveCallerContext(req).catch(() => null);
    if (!(await requireWorkspacePermission(req, res, ws, 'structure', { caller }))) return;

    ws.status = 'open';
    ws.archivedAt = null;
    ws.archivedBy = null;
    ws.lastActivityAt = new Date();
    await ws.save();

    invalidateEffectiveCache(ws._id);

    await logAction({
      req,
      user: req.user,
      action: 'workspace-unarchive',
      details: `Unarchived workspace ${ws.trackId} (${ws.name})`,
      category: 'data',
      module: 'timetable',
      subType: 'workspace-unarchive'
    });

    res.json({ ok: true, workspace: ws });
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/clear-all', authMiddleware, validate(S['POST /workspaces/:id/clear-all']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const caller = await resolveCallerContext(req).catch(() => null);
    if (!(await requireWorkspacePermission(req, res, ws, 'structure', { caller }))) return;

    if (ws.status !== 'open') {
      return res.status(400).json({ error: 'An archived workspace cannot be cleared.', code: 'WORKSPACE_ARCHIVED' });
    }

    const upd = await M.WorkspaceClassDraft.updateMany(
      { workspaceId: ws._id },
      {
        $set: {
          grid: [],
          startedEmpty: true,
          revision: 1,
          slotRevs: {},
          state: 'editing',
          submittedTrackId: null,
          draftAllocations: [],
          updatedBy: req.user._id,
          updatedByName: req.user.name || ''
        }
      }
    );

    ws.lastActivityAt = new Date();
    await ws.save();
    invalidateEffectiveCache(ws._id);

    const clearedCount = upd?.modifiedCount ?? upd?.nModified ?? 0;
    await logAction({
      req,
      user: req.user,
      action: 'workspace-clear-all',
      details: `Cleared all drafts (${clearedCount} updated) in workspace ${ws.trackId} (${ws.name})`,
      category: 'data',
      module: 'timetable',
      subType: 'workspace-clear-all'
    });

    res.json({ ok: true, message: 'All drafts reset to empty.', workspace: ws, clearedCount });
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/duplicate', authMiddleware, validate(S['POST /workspaces/:id/duplicate']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const sourceWs = await M.TimetableWorkspace.findById(req.params.id).lean();
    if (!sourceWs) return res.status(404).json({ error: 'Workspace not found' });

    const caller = await resolveCallerContext(req).catch(() => null);
    if (!(await requireWorkspacePermission(req, res, sourceWs, 'structure', { caller }))) return;

    const trackId = await getNextTrackId('TR-WKSP');
    let baseSlug = `${sourceWs.slug}-copy`;
    let slug = baseSlug;
    let counter = 1;

    while (await M.TimetableWorkspace.findOne({ deptId: sourceWs.deptId, slug })) {
      counter++;
      slug = `${baseSlug}-${counter}`;
    }

    const newWs = new M.TimetableWorkspace({
      trackId,
      name: `${sourceWs.name} (Copy)`,
      slug,
      deptId: sourceWs.deptId,
      deptName: sourceWs.deptName,
      ownerId: caller.teacherId || sourceWs.ownerId,
      ownerName: caller.teacherName || sourceWs.ownerName,
      academicYear: sourceWs.academicYear,
      semester: sourceWs.semester,
      label: sourceWs.label,
      status: 'open',
      classIds: sourceWs.classIds || [],
      forkedFrom: {
        kind: 'workspace',
        workspaceId: sourceWs._id,
        atTrackId: sourceWs.trackId
      },
      collaborators: [],
      lastActivityAt: new Date(),
      createdBy: req.user._id
    });

    await newWs.save();

    // Copy class drafts
    const sourceDrafts = await M.WorkspaceClassDraft.find({ workspaceId: sourceWs._id }).lean();
    const copyIds = await devDrafts.nextDraftIds(sourceDrafts.length);
    for (const [i, d] of sourceDrafts.entries()) {
      await M.WorkspaceClassDraft.create({
        workspaceId: newWs._id,
        classId: d.classId,
        className: d.className,
        ...(copyIds[i] ? { trackId: copyIds[i] } : {}),
        startedEmpty: d.startedEmpty === true,
        grid: d.grid || [],
        baseTrackId: d.baseTrackId,
        baseSeq: d.baseSeq || 0,
        revision: 1,
        state: 'editing',
        updatedBy: req.user._id,
        updatedByName: req.user.name || ''
      });
    }

    await logAction({
      req,
      user: req.user,
      action: 'workspace-fork',
      details: `Duplicated workspace ${sourceWs.trackId} to new workspace ${newWs.trackId}`,
      category: 'data',
      module: 'timetable',
      subType: 'workspace-fork'
    });

    res.json({ ok: true, workspace: newWs });
  } catch (err) {
    return next(err);
  }
}));

// ── Phase 8 Helpers: Combined sibling closure (PUB-9) & Effective date calendar (PUB-8) ──

async function expandCombinedSubmissionClassIds(workspaceId, initialClassIds = []) {
  const initialSet = new Set((initialClassIds || []).map(String));
  const selectedIds = [...initialSet];
  let allDrafts = [];
  if (ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find')) {
    const allDraftsQ = M.WorkspaceClassDraft.find({ workspaceId });
    allDrafts = (allDraftsQ && typeof allDraftsQ.lean === 'function' ? await allDraftsQ.lean() : await allDraftsQ) || [];
  }

  const allClassesQ = (M.Class && ttAccess.isModelQueryable(M.Class, 'find')) ? M.Class.find({}) : null;
  const allClasses = allClassesQ
    ? ((typeof allClassesQ.lean === 'function' ? await allClassesQ.lean() : await allClassesQ) || [])
    : [];

  const classNameToId = new Map();
  const classIdToName = new Map();
  for (const c of allClasses) {
    if (!c) continue;
    const id = String(c._id);
    if (c.name) classNameToId.set(String(c.name).trim().toLowerCase(), id);
    classIdToName.set(id, c.name || id);
  }
  for (const d of allDrafts) {
    if (!d) continue;
    const id = String(d.classId);
    if (d.className) {
      classNameToId.set(String(d.className).trim().toLowerCase(), id);
      if (!classIdToName.has(id)) classIdToName.set(id, d.className);
    }
  }

  const resolveMemberId = (raw) => {
    if (!raw) return null;
    if (typeof raw === 'object') {
      if (raw.classId) return String(raw.classId);
      if (raw._id) return String(raw._id);
      if (raw.id) return String(raw.id);
      if (raw.name) return classNameToId.get(String(raw.name).trim().toLowerCase()) || null;
      return null;
    }
    const s = String(raw).trim();
    if (classIdToName.has(s)) return s;
    return classNameToId.get(s.toLowerCase()) || null;
  };

  const draftsByClass = new Map(allDrafts.map(d => [String(d.classId), d]));
  const combinedGroupsInSelection = new Set();
  const addedMap = new Map();

  let changed = true;
  while (changed) {
    changed = false;
    for (const cId of [...initialSet]) {
      const draft = draftsByClass.get(cId);
      if (!draft) continue;
      const blocks = TTBlocks.blocksOf(draft.grid || []);
      for (const b of blocks) {
        if (!b) continue;
        if (b.combinedGroupId) {
          combinedGroupsInSelection.add(String(b.combinedGroupId));
        }
        if (b.combinedOwnerClassId) {
          const ownerId = resolveMemberId(b.combinedOwnerClassId);
          if (ownerId && !initialSet.has(ownerId)) {
            initialSet.add(ownerId);
            selectedIds.push(ownerId);
            addedMap.set(ownerId, { classId: ownerId, className: classIdToName.get(ownerId) || ownerId });
            changed = true;
          }
        }
        if (Array.isArray(b.combinedWith)) {
          for (const target of b.combinedWith) {
            const sibId = resolveMemberId(target);
            if (sibId && !initialSet.has(sibId)) {
              initialSet.add(sibId);
              selectedIds.push(sibId);
              addedMap.set(sibId, { classId: sibId, className: classIdToName.get(sibId) || sibId });
              changed = true;
            }
          }
        }
      }
    }

    for (const d of allDrafts) {
      const dId = String(d.classId);
      if (initialSet.has(dId)) continue;
      const blocks = TTBlocks.blocksOf(d.grid || []);
      const matchesGroup = blocks.some(b => {
        if (!b) return false;
        if (b.combinedGroupId && combinedGroupsInSelection.has(String(b.combinedGroupId))) return true;
        if (Array.isArray(b.combinedWith)) {
          return b.combinedWith.some(x => {
            const rid = resolveMemberId(x);
            return rid && initialSet.has(rid);
          });
        }
        return false;
      });
      if (matchesGroup) {
        initialSet.add(dId);
        selectedIds.push(dId);
        addedMap.set(dId, { classId: dId, className: classIdToName.get(dId) || d.className || dId });
        changed = true;
      }
    }
  }

  return {
    classIds: selectedIds,
    addedCombinedClasses: Array.from(addedMap.values())
  };
}

router.get('/workspaces/:id/calendar-dates', authMiddleware, validate(S['GET /workspaces/:id/calendar-dates']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const ws = req.workspace || await M.TimetableWorkspace.findById(req.params.id).lean();
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const rawClassIds = req.query.classIds
      ? String(req.query.classIds).split(',').map(s => s.trim()).filter(Boolean)
      : (ws.classIds || []).map(String);
    const expanded = await expandCombinedSubmissionClassIds(ws._id, rawClassIds);
    const { classYears, calendarRows, exams } = await loadCalendarContextForClasses(expanded.classIds);
    const daysAhead = Math.min(90, Math.max(14, parseInt(req.query.days, 10) || 45));
    const isProjectDev = process.env.NODE_ENV === 'development';
    const minLeadDays = isProjectDev ? 0 : 7;
    const days = buildCalendarDateMap(new Date(), daysAhead, calendarRows, { classYears, exams, minLeadDays, allowAnyDate: isProjectDev });
    const earliestDateKey = earliestEffectiveDateKey(new Date(), calendarRows, { classYears, exams, minLeadDays, allowAnyDate: isProjectDev });

    res.json({
      ok: true,
      minLeadDays,
      allowAnyDate: isProjectDev,
      devSkipWait: skipsDateWait(),
      earliestDateKey,
      classIds: expanded.classIds,
      addedCombinedClasses: expanded.addedCombinedClasses,
      days
    });
  } catch (err) {
    return next(err);
  }
}));

// ── Phase 8.3: Live 9-Check Submit Preview Endpoint (PUB-3) ──

router.get('/workspaces/:id/submit-preview', authMiddleware, validate(S['GET /workspaces/:id/submit-preview']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const ws = req.workspace || await M.TimetableWorkspace.findById(req.params.id).lean();
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const rawClassIds = req.query.classIds
      ? String(req.query.classIds).split(',').map(s => s.trim()).filter(Boolean)
      : (ws.classIds || []).map(String);

    const preview = await evaluateSubmitChecks({
      workspaceId: ws._id,
      classIds: rawClassIds,
      effectiveDate: req.query.effectiveDate || ''
    });

    let clashes = [];
    try {
      const { detectConflictsV2 } = require('../services/timetableConflicts');
      const v2 = await detectConflictsV2({ workspaceId: ws._id, classIds: preview.classIds || rawClassIds });
      clashes = (v2 || []).filter(c => c && (c.severity === 'hard' || c.layer === 'L1')).map((c, idx) => ({
        id: c.dedupeKey || `sc-${idx}`,
        kind: c.kind || c.type || 'conflict',
        severity: c.severity || 'hard',
        layer: c.layer || 'L0',
        layerLabel: c.layer === 'L1' ? 'Live Production' : (c.layer === 'L2' ? (c.otherWorkspaceName || 'Other Workspace') : 'Within workspace'),
        classId: c.classId ? String(c.classId) : null,
        className: c.className || '',
        otherClassName: c.otherClassName || '',
        teacherName: c.teacherName || c.teacher || '',
        roomName: c.roomName || c.room || '',
        day: c.day || '',
        period: c.period || null,
        message: c.message || 'Timetable conflict detected'
      }));
    } catch (_) {}

    res.json({
      ok: preview.ok,
      code: preview.code,
      checks: preview.checks,
      hardBlocks: preview.hardBlocks || [],
      warnings: preview.warnings,
      classes: preview.classes,
      classIds: preview.classIds,
      addedCombinedClasses: preview.addedCombinedClasses,
      effectiveDateKey: preview.effectiveDateKey,
      clashes
    });
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/test-fix-clashes', authMiddleware, validate(S['POST /workspaces/:id/test-fix-clashes']), denySudoAndPrincipal, requireManager, requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const ws = req.workspace || await M.TimetableWorkspace.findById(req.params.id).lean();
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    if (!(await requireWorkspacePermission(req, res, ws, 'structure'))) return;

    const { resolveWorkspaceClashes } = require('../services/autogen/clashResolver');
    const previewOnly = req.body?.previewOnly !== false;
    const result = await resolveWorkspaceClashes({
      workspaceId: ws._id,
      classIds: req.body?.classIds || [],
      previewOnly,
      actor: req.user || null
    });
    if (!previewOnly && result.resolvedCount > 0) {
      invalidateEffectiveCache(ws._id);
    }
    res.json({
      ok: true,
      message: previewOnly
        ? `Checked ${result.totalInitialClashes} clash(es); ${result.resolvedCount} fix ready.`
        : `Applied ${result.resolvedCount} clash fix(es).`,
      data: result
    });
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/clash-inspect', authMiddleware, validate(S['POST /workspaces/:id/clash-inspect']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const ws = req.workspace || await M.TimetableWorkspace.findById(req.params.id).lean();
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    const { inspectWorkspaceClash } = require('../services/workspaceClashUi');
    const result = await inspectWorkspaceClash({ workspaceId: ws._id, clash: req.body || {} });
    res.json(result);
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/clash-apply', authMiddleware, validate(S['POST /workspaces/:id/clash-apply']), denySudoAndPrincipal, requireManager, requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const ws = req.workspace || await M.TimetableWorkspace.findById(req.params.id).lean();
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    const { classId, strategy, payload } = req.body;
    if (!(await requireWorkspacePermission(req, res, ws, 'editSlot', { classId }))) return;
    const lockCheck = await submitLock.assertDraftsEditable(ws._id, [classId]);
    if (!lockCheck.ok) {
      return res.status(lockCheck.status || 409).json({
        error: lockCheck.error,
        code: lockCheck.code || 'SCR-6'
      });
    }
    const { applyWorkspaceClashFix } = require('../services/workspaceClashUi');
    const result = await applyWorkspaceClashFix({
      workspaceId: ws._id,
      classId,
      strategy,
      payload,
      actor: req.user || {}
    });
    invalidateEffectiveCache(ws._id);
    res.json(result);
  } catch (err) {
    return next(err);
  }
}));

// ── Workspace Submit Endpoint (Section 10.2) ──

router.post('/workspaces/:id/submit', authMiddleware, validate(S['POST /workspaces/:id/submit']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const { id } = req.params;
    const ws = await M.TimetableWorkspace.findById(id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    if (ws.isAutogenOnly) {
      return res.status(400).json({
        error: 'AutoGen option draft workspaces stay inside AutoGen Studio and cannot be submitted directly. Apply your chosen option to a Development workspace draft first.',
        code: 'AUTOGEN_SANDBOX_SUBMIT_FORBIDDEN'
      });
    }

    const caller = req.callerContext || await resolveCallerContext(req);
    if (!(await requireWorkspacePermission(req, res, ws, 'submit', { caller }))) return;

    // PUB-1: Strict RoleAssignment coordinator gate (even if legacy flags or HOD role are present)
    const coord = ttAccess.isModelQueryable(M.RoleAssignment, 'findOne') ? await getCoordinator(ws.deptId) : null;
    const callerTeacherId = caller.teacherId || req.user?.teacherId || null;
    const isExactCoordinator = Boolean(
      coord && callerTeacherId && (
        String(coord.teacherId) === String(callerTeacherId) ||
        (coord.teacherTrackId && (caller.trackId || req.user?.trackId) && String(coord.teacherTrackId) === String(caller.trackId || req.user.trackId))
      )
    );
    if (!isExactCoordinator) {
      return res.status(403).json({
        error: 'Only the department timetable coordinator may submit this workspace (Rule PUB-1)',
        code: 'PUB-1'
      });
    }

    if (ws.isDefault === false) {
      return res.status(400).json({
        error: 'Publish this workspace first: its drafts are copied into the main drafts, and the main drafts are pushed to Production.',
        code: 'PUBLISH_FROM_MAIN_DRAFTS'
      });
    }

    // Publishing the Development environment without naming classes pushes only the edited ones.
    const initialClassIds = Array.isArray(req.body.classIds) && req.body.classIds.length > 0
      ? req.body.classIds.map(String)
      : (ws.isDefault ? await devDrafts.editedClassIds(ws._id) : (ws.classIds || []).map(String));

    if (initialClassIds.length === 0) {
      return res.status(400).json({ error: ws.isDefault ? 'No class was edited since it last went live.' : 'No classes to submit' });
    }

    // PUB-9: Auto-add all combined sibling sections
    const { classIds: targetClassIds, addedCombinedClasses } = await expandCombinedSubmissionClassIds(ws._id, initialClassIds);

    // Scheduled go-live format/future sanity check (D16)
    let scheduledGoLiveAt = null;
    if (req.body.goLiveAt !== undefined && req.body.goLiveAt !== null && req.body.goLiveAt !== '') {
      scheduledGoLiveAt = new Date(req.body.goLiveAt);
      if (isNaN(scheduledGoLiveAt.getTime())) {
        return res.status(400).json({ error: 'Invalid goLiveAt date format: must be a valid ISO date in the future', code: 'PUB-8' });
      }
      if (scheduledGoLiveAt <= new Date()) {
        return res.status(400).json({ error: 'goLiveAt must be in the future (cannot be in the past or present)', code: 'PUB-8' });
      }
    }

    // Load drafts and check missing-draft (400) & stale-base (409 PUB-18) before full rule checks
    const drafts = await M.WorkspaceClassDraft.find({ workspaceId: ws._id, classId: { $in: targetClassIds } }).lean();

    // A class with no draft has nothing to submit. Without this a submit would carry an empty grid
    // for it and the push would wipe its live timetable (task 1.6).
    const draftedIds = new Set((drafts || []).map(d => String(d.classId)));
    const withoutDraft = targetClassIds.filter(cid => !draftedIds.has(String(cid)));
    if (withoutDraft.length > 0) {
      return res.status(400).json({
        error: 'Nothing to submit: these classes have no draft in this workspace yet.',
        classIds: withoutDraft
      });
    }

    // A draft that was never edited is empty, and would wipe the class's live timetable.
    const untouched = (drafts || []).filter(d => devDrafts.isPristineDraft(d));
    if (untouched.length > 0) {
      return res.status(400).json({
        error: `The main draft is empty: ${untouched.map(d => d.className || d.classId).join(', ')}.`,
        code: 'DRAFT_EMPTY',
        classIds: untouched.map(d => String(d.classId))
      });
    }
    // The same for a class that only joins through a combined session and has nothing else in its draft.
    const joined = new Set(addedCombinedClasses.map(c => String(c.classId)));
    const onlyCombined = (drafts || []).filter(d => joined.has(String(d.classId)) && d.startedEmpty === true
      && TTBlocks.blocksOf(d.grid || []).every(b => (b.combinedWith || []).length > 0));
    if (onlyCombined.length > 0) {
      return res.status(400).json({
        error: `Combined class ${onlyCombined.map(d => d.className || d.classId).join(', ')} has only the combined session in its main draft. Complete that draft first (Rule PUB-9).`,
        code: 'PUB-9',
        classIds: onlyCombined.map(d => String(d.classId))
      });
    }

    // SCR-6: a class that is already submitted and awaiting approval cannot be submitted again. Without this a
    // second submit (a double click, a retry) creates a second pending commit, a second set of HoD shares and a
    // second notification for the same draft; rejecting one would then unlock a draft the other still holds.
    const alreadySubmitted = (drafts || []).filter(d => d && ['submitted', 'approved', 'committed'].includes(d.state));
    if (alreadySubmitted.length > 0) {
      return res.status(409).json({
        ok: false,
        error: 'These classes are already submitted, approved, or committed. Withdraw the submission to change them (Rule SCR-6).',
        code: 'SCR-6',
        classIds: alreadySubmitted.map(d => String(d.classId)),
        classNames: alreadySubmitted.map(d => d.className || String(d.classId))
      });
    }

    const rbRules = await ttRulebook.getEnabledRulesMap();
    const secDocs = await M.SectionTimetable.find({ classId: { $in: targetClassIds } }).lean();
    const secMap = new Map(secDocs.map(s => [String(s.classId), s]));

    if (ttRulebook.isEnabledInMap(rbRules, 'PUB-18')) {
      const staleClasses = [];
      for (const draft of drafts) {
        const sec = secMap.get(String(draft.classId));
        if (sec && sec.headTrackId && (!draft.baseTrackId || draft.baseTrackId !== sec.headTrackId)) {
          staleClasses.push({
            classId: draft.classId,
            className: draft.className,
            baseTrackId: draft.baseTrackId,
            headTrackId: sec.headTrackId
          });
        }
      }

      if (staleClasses.length > 0) {
        return res.status(409).json({
          ok: false,
          error: 'Cannot submit stale classes. Reload base / Merge required first.',
          code: 'PUB-18',
          staleClasses
        });
      }
    }

    // Phase 8.3 (PUB-3): Evaluate all nine submit checks (Rule engine both + effective date + PUB-9 combined membership)
    const { classDocs, classYears, calendarRows, exams, lookupFailed } = await loadCalendarContextForClasses(targetClassIds);
    // PUB-8: if the calendar or exam list could not be read, holidays and exam days are unknown, so no date is accepted
    if (lookupFailed) {
      return res.status(503).json({
        ok: false,
        error: 'The academic calendar or exam list could not be checked right now. Please try again in a moment (Rule PUB-8).',
        code: 'PUB-8'
      });
    }
    const rawEffectiveDate = req.body.effectiveDate !== undefined ? req.body.effectiveDate : req.body.goLiveAt;
    const submitEval = await evaluateSubmitChecks({
      workspaceId: ws._id,
      classIds: targetClassIds,
      effectiveDate: rawEffectiveDate,
      expandCombined: false,
      calendarContext: { classDocs, classYears, calendarRows, exams },
      enabledRules: rbRules
    });

    if (!submitEval.ok) {
      const effCheckItem = submitEval.checks.find(c => c.id === 'effectiveDate');
      const otherFailed = submitEval.checks.some(c => c.id !== 'effectiveDate' && !c.ok);
      if (!otherFailed && effCheckItem && !effCheckItem.ok) {
        return res.status(400).json({
          ok: false,
          error: submitEval.effectiveDateResult?.reason || effCheckItem.findings[0]?.message || 'Invalid effective date',
          code: submitEval.effectiveDateResult?.code || 'PUB-8',
          checks: submitEval.checks,
          conflicts: submitEval.hardBlocks,
          classes: submitEval.classes
        });
      }
      return res.status(400).json({
        ok: false,
        error: 'Rule breaks block submit',
        code: 'SUBMIT_BLOCKED_BY_RULES',
        checks: submitEval.checks,
        conflicts: submitEval.hardBlocks.map(f => ({ id: f.id, message: f.message })),
        classes: submitEval.classes.filter(c => !c.ok)
      });
    }
    const effCheck = submitEval.effectiveDateResult;
    const effectiveDateObj = effCheck && effCheck.dateKey ? new Date(`${effCheck.dateKey}T00:00:00+05:30`) : new Date();

    // Determine Approver HoD (PUB-4: commit starts pending_approval unless PUB-4 disabled)
    const pub4Active = ttRulebook.isEnabledInMap(rbRules, 'PUB-4');
    const pub22Active = ttRulebook.isEnabledInMap(rbRules, 'PUB-22');
    const hodTeacher = await resolveHodTeacher(ws.deptId);
    const status = pub4Active ? 'pending_approval' : (pub22Active ? 'approved' : 'committed');

    // Create TimetableCommit with changed-slots-only summary (Rule PUB-17)
    const trackId = await getNextRequestId('TT');
    const seq = (await M.TimetableCommit.countDocuments({})) + 1;
    const clsMap = new Map((classDocs || []).map(c => [String(c._id), c]));
    const classNames = targetClassIds.map(cid => clsMap.get(cid)?.name || drafts.find(d => String(d.classId) === cid)?.className || 'Class');

    const perClassPayloads = [];
    for (const cId of targetClassIds) {
      const draft = drafts.find(d => String(d.classId) === String(cId));
      const cls = clsMap.get(String(cId));
      const sec = secMap.get(String(cId));
      const prodSlots = sec ? TTBlocks.blocksOf(sec.slots) : [];
      const draftGrid = draft ? TTBlocks.blocksOf(draft.grid || []) : [];
      const { changedSlots, diff: diffResult } = buildChangedSlotsPayload(prodSlots, draftGrid);
      perClassPayloads.push({
        cId,
        draft,
        cls,
        sec,
        draftGrid,
        changedSlots,
        diffResult,
        summary: {
          classId: cId,
          className: cls?.name || draft?.className || '',
          baseTrackId: draft?.baseTrackId || sec?.headTrackId || null,
          baseSeq: draft?.baseSeq || sec?.headSeq || 0,
          headSeq: sec?.headSeq || 0,
          changedSlots,
          diff: {
            added: diffResult.added?.length || 0,
            modified: diffResult.modified?.length || 0,
            removed: diffResult.removed?.length || 0,
            unchanged: diffResult.unchangedCount || 0
          }
        }
      });
    }

    const commit = await M.TimetableCommit.create({
      trackId,
      seq,
      type: 'workspace',
      workspaceId: ws._id,
      workspaceName: ws.name,
      classIds: targetClassIds,
      classNames,
      classes: perClassPayloads.map(p => p.summary),
      checks: submitEval.checks || [],
      addedCombinedClassIds: addedCombinedClasses.map(c => c.classId),
      message: sanitizeToString(req.body.message || `Timetable update for ${ws.name}`),
      notes: sanitizeToString(req.body.notes || ''),
      effectiveDate: effectiveDateObj,
      effectiveDateKey: effCheck.dateKey,
      goLiveAt: scheduledGoLiveAt || effectiveDateObj,
      author: {
        id: req.user._id,
        name: req.user.name,
        trackId: req.user.trackId || ''
      },
      approver: {
        id: hodTeacher?._id || null,
        name: hodTeacher?.name || ''
      },
      status
    });

    // Create TimetableCommitClass for each class (carries changedSlots delta + baseTrackId/headSeq; grid retained additively)
    for (const item of perClassPayloads) {
      const { cId, draft, cls, sec, draftGrid, changedSlots, diffResult } = item;

      await M.TimetableCommitClass.create({
        commitTrackId: commit.trackId,
        classId: cId,
        className: cls?.name || draft?.className || '',
        deptId: ws.deptId,
        version: (sec?.headVersion || 0) + 1,
        parentTrackId: sec?.headTrackId || null,
        draftTrackId: draft?.trackId || null,
        baseTrackId: draft?.baseTrackId || sec?.headTrackId || null,
        baseSeq: draft?.baseSeq || sec?.headSeq || 0,
        headSeq: sec?.headSeq || 0,
        changedSlots,
        grid: draftGrid,
        diff: {
          added: diffResult.added?.length || 0,
          modified: diffResult.modified?.length || 0,
          removed: diffResult.removed?.length || 0,
          unchanged: diffResult.unchangedCount || 0
        }
      });

      // Update draft state to submitted (Rule SHR-6)
      await M.WorkspaceClassDraft.updateOne(
        { workspaceId: ws._id, classId: cId },
        {
          $set: {
            state: 'submitted',
            submittedTrackId: commit.trackId,
            updatedBy: req.user._id,
            updatedByName: req.user.name
          }
        }
      );
    }

    // Create scoped commenter WorkspaceShares for every approving HOD (class dept + external teacher depts, PUB-4 / SHR-6)
    // and collect notify-only combined section depts (PUB-14).
    const shareRes = await submitLock.createHodApprovalShares({
      workspace: ws,
      commitTrackId: commit.trackId,
      drafts,
      classDocs,
      addedCombinedClassIds: addedCombinedClasses.map(c => c.classId),
      primaryClassIds: initialClassIds,
      actor: req.user
    });
    if (shareRes && Array.isArray(shareRes.approvals) && shareRes.approvals.length > 0) {
      commit.approvals = shareRes.approvals;
    }
    if (shareRes && Array.isArray(shareRes.notified)) {
      commit.notified = shareRes.notified;
    }
    if (typeof commit.save === 'function') {
      await commit.save().catch(() => {});
    }

    // Notify all approving HODs (PUB-4)
    const sentApproverNotifIds = new Set();
    for (const appr of (commit.approvals || [])) {
      if (!appr || !appr.hodId) continue;
      const hKey = String(appr.hodId);
      if (sentApproverNotifIds.has(hKey)) continue;
      sentApproverNotifIds.add(hKey);
      await sendNotice('tt.verify', {
        type: 'timetable-approval',
        priority: 'High',
        from: req.user.name,
        fromRole: 'TTC',
        toTeacherId: appr.hodId,
        toTeacherName: appr.hodName || '',
        dedupeKey: `${commit.trackId}_approval_${appr.deptId || hKey}`,
        message: `Commit ${commit.trackId} ("${commit.message}") submitted for your department's HoD approval by ${req.user.name} (effective ${effCheck.dateKey})`,
        status: 'Delivered',
        read: false
      }, { reason: 'hod_of' }).catch(err => console.warn('[notify] failed', 'timetable-approval', err.name));
    }
    if (hodTeacher && !sentApproverNotifIds.has(String(hodTeacher._id))) {
      await sendNotice('tt.verify', {
        type: 'timetable-approval',
        priority: 'High',
        from: req.user.name,
        fromRole: 'TTC',
        toTeacherId: hodTeacher._id,
        toTeacherName: hodTeacher.name,
        dedupeKey: `${commit.trackId}_approval`,
        message: `Commit ${commit.trackId} ("${commit.message}") submitted for approval by ${req.user.name} (effective ${effCheck.dateKey})`,
        status: 'Delivered',
        read: false
      }, { reason: 'hod_of' }).catch(err => console.warn('[notify] failed', 'timetable-approval', err.name));
    }

    // Notify combined-section external HODs without asking approval (PUB-14)
    for (const notifHod of (commit.notified || [])) {
      if (!notifHod || !notifHod.hodId) continue;
      await sendNotice('tt.verify', {
        type: 'timetable-approval',
        priority: 'Normal',
        from: req.user.name,
        fromRole: 'TTC',
        toTeacherId: notifHod.hodId,
        toTeacherName: notifHod.hodName || '',
        dedupeKey: `${commit.trackId}_notified_${notifHod.deptId}`,
        message: `Combined timetable update ${commit.trackId} ("${commit.message}") includes a ${notifHod.deptName || 'department'} section (notification only, no approval required, Rule PUB-14).`,
        status: 'Delivered',
        read: false
      }, { reason: 'hod_of' }).catch(err => console.warn('[notify] failed', 'timetable-approval', err.name));
    }

    await logAction({
      userId: req.user._id,
      action: 'Timetable Workspace Submitted',
      details: `Submitted commit ${commit.trackId} for workspace ${ws.name} (${targetClassIds.length} classes)`,
      module: 'timetable',
      subType: 'commit-submit',
      status: 'success',
      description: `Submitted commit ${commit.trackId} for workspace ${ws.name} (${targetClassIds.length} classes)`,
      metadata: {
        commitTrackId: commit.trackId,
        workspaceId: ws._id,
        classIds: targetClassIds,
        addedCombinedClasses,
        effectiveDateKey: effCheck.dateKey
      }
    });

    res.json({
      ok: true,
      commit,
      warnings: submitEval.warnings || [],
      classIds: targetClassIds,
      addedCombinedClasses,
      addedCombinedClassIds: addedCombinedClasses.map(c => c.classId),
      effectiveDate: effectiveDateObj,
      effectiveDateKey: effCheck.dateKey,
      deployRun: null
    });
  } catch (err) {
    return next(err);
  }
}));

// ── Main drafts: publish a workspace into them, and switch between a class's drafts ──

router.get('/main-drafts', authMiddleware, validate(S['GET /main-drafts']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const main = await getDefaultDevWorkspace(req, { force: true });
    if (!main) return res.status(404).json({ error: 'Your department has no main Development drafts yet' });
    const [drafts, edited, copies] = await Promise.all([
      M.WorkspaceClassDraft.find({ workspaceId: main._id }).lean(),
      devDrafts.editedClassIds(main._id),
      devDrafts.listCopies(main)
    ]);
    const editedSet = new Set(edited);
    res.json({
      ok: true,
      workspace: main,
      drafts: (drafts || []).map(d => ({
        classId: String(d.classId),
        className: d.className || '',
        trackId: d.trackId || null,
        slotCount: (d.grid || []).length,
        isEmpty: devDrafts.isEmptyDraft(d),
        edited: editedSet.has(String(d.classId)),
        state: d.state,
        updatedAt: d.updatedAt || null,
        updatedByName: d.updatedByName || ''
      })),
      copies
    });
  } catch (err) {
    return sendDraftError(res, err, next);
  }
}));

router.post('/main-drafts/:classId/activate', authMiddleware, validate(S['POST /main-drafts/:classId/activate']), denySudoAndPrincipal, requireManager, approvalRateLimiter, asyncHandler(async (req, res, next) => {
  try {
    const main = await getDefaultDevWorkspace(req);
    if (!main) return res.status(404).json({ error: 'Your department has no main Development drafts yet' });
    if (!(await requireWorkspacePermission(req, res, main, 'structure'))) return;
    const result = await devDrafts.activateCopy({
      defaultWs: main,
      classId: req.params.classId,
      trackId: req.body.trackId,
      actor: { _id: req.user._id, name: req.user.name || '' }
    });
    invalidateEffectiveCache(main._id);
    await syncSupportingDeptShares(main._id, { workspace: main, actor: req.user, ip: req.ip }).catch(() => {});
    await logAction({
      req,
      user: req.user,
      action: 'main-draft-switch',
      details: `Made ${result.trackId} the main draft in place of ${result.previousTrackId || 'an empty draft'}`,
      category: 'data',
      module: 'timetable',
      subType: 'main-draft-switch'
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    return sendDraftError(res, err, next);
  }
}));

router.get('/workspaces/:id/publish-plan', authMiddleware, validate(S['GET /workspaces/:id/publish-plan']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id).lean();
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    if (!(await requireWorkspacePermission(req, res, ws, 'submit'))) return;
    const main = await devDrafts.findDefaultWorkspace(ws.deptId);
    const classes = await devDrafts.publishPlan(ws, main);
    res.json({ ok: true, workspaceId: String(ws._id), mainWorkspaceId: main ? String(main._id) : null, classes });
  } catch (err) {
    return sendDraftError(res, err, next);
  }
}));

router.post('/workspaces/:id/publish', authMiddleware, validate(S['POST /workspaces/:id/publish']), denySudoAndPrincipal, requireManager, approvalRateLimiter, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id).lean();
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    if (!(await requireWorkspacePermission(req, res, ws, 'submit'))) return;
    if (ws.isDefault) return res.status(400).json({ error: 'These already are the main drafts.', code: 'DEFAULT_DRAFTS' });
    if (ws.status !== 'open') return res.status(400).json({ error: 'An archived workspace cannot be published.', code: 'WORKSPACE_ARCHIVED' });

    const main = await getDefaultDevWorkspace(req, { force: true });
    if (!main || String(main.deptId) !== String(ws.deptId)) {
      return res.status(409).json({ error: 'The main Development drafts of this department are not available.', code: 'NO_MAIN_DRAFTS' });
    }
    const actor = { _id: req.user._id, name: req.user.name || '' };
    const result = await devDrafts.publishToDefault({ ws, defaultWs: main, classes: req.body.classes, actor });
    const classIds = result.published.map(p => p.classId);
    await syncCombinedAfterActions({ workspaceId: main._id }, classIds, req.user);
    await syncSupportingDeptShares(main._id, { workspace: main, actor: req.user, ip: req.ip }).catch(() => {});
    invalidateEffectiveCache(main._id);
    try {
      broadcastToDraft(main._id, { type: 'OP_BROADCAST', workspaceId: String(main._id), action: 'WORKSPACE_PUBLISH', classIds, userId: String(req.user._id || '') });
    } catch (_) {}
    await logAction({
      req,
      user: req.user,
      action: 'workspace-publish',
      details: `Copied ${classIds.length} draft(s) of workspace ${ws.trackId} into the main drafts: ${result.published.map(p => `${p.className} ${p.mode} ${p.trackId || ''}`).join(', ')}`.slice(0, 900),
      category: 'data',
      module: 'timetable',
      subType: 'workspace-publish'
    });
    res.json({ ok: true, mainWorkspaceId: String(main._id), published: result.published });
  } catch (err) {
    return sendDraftError(res, err, next);
  }
}));

// ── HoD Clash Notification Dispatcher (D4, D20) ──

router.post('/workspaces/:id/notify-hod-clashes', authMiddleware, validate(S['POST /workspaces/:id/notify-hod-clashes']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    const caller = await resolveCallerContext(req).catch(() => null);
    if (!(await requireWorkspacePermission(req, res, ws, 'submit', { caller }))) return;

    let drafts = [];
    if (M.WorkspaceClassDraft) {
      drafts = await M.WorkspaceClassDraft.find({ workspaceId: ws._id }).lean();
    }
    const allClashes = [];
    for (const d of drafts) {
      try {
        const r = await ttChecks.evaluateDraft(ws._id, d.classId, 'edit');
        for (const f of (r.hardBlocks || [])) {
          if (f.id === 'STF-4' || f.id === 'HALL-2' || f.id === 'ENV-10') {
            const prod = f.details?.prodSlot;
            const draftMatch = f.details?.otherDraftSlot;
            const other = prod || draftMatch;
            allClashes.push({
              kind: f.id.startsWith('STF') ? 'faculty' : 'room',
              type: f.id.startsWith('STF') ? 'teacher' : 'room',
              severity: 'hard',
              classId: d.classId,
              className: d.className,
              otherClassId: other?.classId || null,
              otherClassName: other?.className || '',
              teacherName: f.details?.teacher || f.details?.teacherName || (typeof f.message === 'string' ? f.message.split(':')[0] : 'Faculty'),
              roomName: f.details?.room || f.details?.roomName || 'Room',
              dedupeKey: `ws_${ws._id}_${d.classId}_${f.id}_${f.slot?.day}_${f.slot?.period}`
            });
          }
        }
      } catch (_) {}
    }
    const notifyRes = await notifyHodOfClashes({ conflicts: allClashes, workspace: ws, actor: req.user });

    res.json({
      ok: true,
      sent: notifyRes.sent,
      skipped: notifyRes.skipped,
      totalConflicts: allClashes.length
    });
  } catch (err) {
    return next(err);
  }
}));

// ── Stale-Base Merge Endpoints (Section 10.3) ──

router.get('/workspaces/:id/classes/:classId/merge-status', authMiddleware, validate(S['GET /workspaces/:id/classes/:classId/merge-status']), asyncHandler(async (req, res, next) => {
  try {
    const { id, classId } = req.params;
    const draft = await M.WorkspaceClassDraft.findOne({ workspaceId: id, classId }).lean();
    if (!draft) return res.status(404).json({ error: 'Class draft not found' });

    const sec = await M.SectionTimetable.findOne({ classId }).lean();
    const currentHeadTrackId = sec?.headTrackId || null;
    const currentHeadSeq = sec?.headSeq || 0;
    const isStale = Boolean(currentHeadTrackId && draft.baseTrackId && draft.baseTrackId !== currentHeadTrackId);

    let diff = null;
    if (isStale && draft.baseTrackId) {
      const commitClass = await M.TimetableCommitClass.findOne({
        commitTrackId: draft.baseTrackId,
        classId
      }).lean();
      const baseGrid = commitClass ? commitClass.grid : [];
      const headGrid = sec?.slots ? TTBlocks.blocksOf(sec.slots) : [];
      diff = diffGrids(baseGrid, headGrid);
    }

    res.json({
      ok: true,
      classId,
      className: draft.className,
      isStale,
      baseTrackId: draft.baseTrackId,
      currentHeadTrackId,
      currentHeadSeq,
      diff
    });
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/classes/:classId/merge', authMiddleware, validate(S['POST /workspaces/:id/classes/:classId/merge']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const { id, classId } = req.params;
    const ws = await M.TimetableWorkspace.findById(id).lean();
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    const caller = await resolveCallerContext(req).catch(() => null);
    if (!(await requireWorkspacePermission(req, res, ws, 'structure', { caller, classId }))) return;
    const lockCheck = await submitLock.assertDraftsEditable(ws._id, [classId]);
    if (!lockCheck.ok) {
      return res.status(lockCheck.statusCode || 409).json({
        error: lockCheck.error,
        code: lockCheck.code || 'SCR-6'
      });
    }
    const strategy = sanitizeToString(req.body.strategy || 'auto').toLowerCase();

    if (strategy === 'auto') {
      const result = await executeAutoMerge({ workspaceId: id, classId, user: req.user });
      return res.json(result);
    } else if (strategy === 'resolve') {
      const result = await executeResolveMerge({
        workspaceId: id,
        classId,
        resolutions: req.body.resolutions || {},
        customSlots: req.body.customSlots || {},
        user: req.user
      });
      return res.json(result);
    } else if (strategy === 'keep-mine') {
      const reason = sanitizeToString(req.body.reason || '');
      if (!reason) {
        return res.status(400).json({ error: 'A reason is required to keep workspace draft over production' });
      }
      const result = await executeKeepMine({ workspaceId: id, classId, reason, user: req.user });
      return res.json(result);
    } else if (strategy === 'take-production') {
      const result = await executeTakeProduction({ workspaceId: id, classId, user: req.user });
      return res.json(result);
    } else {
      return res.status(400).json({ error: `Unknown merge strategy '${strategy}'` });
    }
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/classes/:classId/reload-base', authMiddleware, validate(S['POST /workspaces/:id/classes/:classId/reload-base']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const { id, classId } = req.params;
    const ws = await M.TimetableWorkspace.findById(id).lean();
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    const caller = req.callerContext || await resolveCallerContext(req);
    if (!(await requireWorkspacePermission(req, res, ws, 'structure', { caller, classId }))) return;

    const result = await executeReloadBase({
      workspaceId: id,
      classId,
      resolutions: req.body?.resolutions || {},
      customSlots: req.body?.customSlots || {},
      user: req.user
    });
    invalidateEffectiveCache(id);
    return res.json(result);
  } catch (err) {
    return next(err);
  }
}));

// ── Class Draft Slot & Grid Editing Endpoints (Revision Checked) ──

router.get('/workspaces/:id/classes/:classId', authMiddleware, validate(S['GET /workspaces/:id/classes/:classId']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const draft = await M.WorkspaceClassDraft.findOne({
      workspaceId: req.params.id,
      classId: req.params.classId
    }).lean();

    if (!draft) {
      return res.status(404).json({ error: 'Class draft not found in this workspace' });
    }

    const sec = await M.SectionTimetable.findOne({ classId: req.params.classId }).select('headTrackId headSeq').lean();
    const isStale = Boolean(sec && sec.headTrackId && draft.baseTrackId && sec.headTrackId !== draft.baseTrackId);

    // Always hand the editor clean blocks, whatever older code stored. Anything that could not be
    // repaired safely is listed in blockIssues so the editor can show it instead of hiding it.
    const { blocks, issues } = TTBlocks.toBlocks(draft.grid || []);
    draft.grid = blocks;

    res.json({
      ok: true,
      draft,
      isStale,
      currentHeadTrackId: sec?.headTrackId || null,
      conflicts: [],
      blockIssues: TTBlocks.conflictsOnly(issues),
      capabilities: req.workspacePerm?.capabilities || null
    });
  } catch (err) {
    return next(err);
  }
}));

router.patch('/workspaces/:id/classes/:classId/slots', authMiddleware, validate(S['PATCH /workspaces/:id/classes/:classId/slots']), denySudoAndPrincipal, asyncHandler(async (req, res, next) => {
  try {
    const { id, classId } = req.params;
    const caller = await resolveCallerContext(req).catch(() => null);
    const ws = M.TimetableWorkspace ? await M.TimetableWorkspace.findById(id).lean() : null;
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const ops = Array.isArray(req.body.ops)
      ? req.body.ops
      : (req.body.op ? [{ op: req.body.op, slot: req.body.slot, from: req.body.from, to: req.body.to }] : []);

    const draft = await M.WorkspaceClassDraft.findOne({ workspaceId: id, classId });
    if (!draft) return res.status(404).json({ error: 'Class draft not found' });

    const draftBlocks = TTBlocks.blocksOf(draft.grid || []);
    const normOps = ops.map(o => {
      if (!o) return null;
      if (o.op === 'move' && o.from && o.to) {
        const beforeFrom = TTBlocks.blockAt(draftBlocks, String(o.from.day), Number(o.from.period));
        const beforeTo = TTBlocks.blockAt(draftBlocks, String(o.to.day), Number(o.to.period));
        return {
          type: 'slot.set',
          classId,
          day: o.from.day,
          period: o.from.period,
          before: beforeTo || beforeFrom || null,
          after: beforeFrom || null
        };
      }
      const s = o.slot || {};
      const before = s.day && s.period !== undefined ? TTBlocks.blockAt(draftBlocks, String(s.day), Number(s.period)) : null;
      return {
        type: o.op === 'clear' ? 'slot.clear' : 'slot.set',
        classId,
        day: s.day,
        period: s.period,
        before,
        after: o.op === 'clear' ? null : s
      };
    }).filter(Boolean);

    if (!(await requireWorkspacePermission(req, res, ws, 'editSlot', { classId, caller, ops: normOps }))) {
      return;
    }

    if (draft.state === 'submitted') {
      return res.status(409).json({
        error: 'Draft is locked after submit for HoD approval (Rule SCR-6)',
        code: 'SCR-6'
      });
    }

    const clientRevision = Number(req.body.revision);

    // Optimistic Concurrency Control (Revision Check)
    if (isNaN(clientRevision) || draft.revision !== clientRevision) {
      return res.status(409).json({
        error: 'Revision mismatch: another editor updated this timetable. Please refresh.',
        code: 'REVISION_MISMATCH',
        currentRevision: draft.revision,
        grid: draft.grid
      });
    }

    // Structural + permission (PER-12 / PER-14) check without scheduling rules
    const structuralOps = ops.map(o => {
      if (!o) return null;
      if (o.op === 'move' && o.from && o.to) {
        return {
          type: 'slot.move',
          classId,
          from: { day: String(o.from.day), period: Number(o.from.period) },
          to: { day: String(o.to.day), period: Number(o.to.period) }
        };
      }
      const s = o.slot || {};
      return {
        type: o.op === 'clear' ? 'slot.clear' : 'slot.set',
        classId,
        day: s.day,
        period: s.period,
        after: o.op === 'clear' ? null : s
      };
    }).filter(Boolean);

    const checkSlots = await validateManualOps(
      { workspaceId: ws._id, workspace: ws, classId, draft },
      structuralOps,
      {
        caller: { teacherId: caller.teacherId ? String(caller.teacherId) : '', deptId: caller.deptId ? String(caller.deptId) : '' },
        workspaceDeptId: ws && ws.deptId
      }
    );
    if (!checkSlots.ok) {
      return res.status(checkSlots.status).json({
        error: checkSlots.error,
        code: checkSlots.code,
        findings: checkSlots.findings
      });
    }

    // Every op works on whole blocks: a lab or double is set, cleared and moved as one piece,
    // never one period at a time (the old per-cell ops left continuation periods behind).
    let workingGrid = TTBlocks.blocksOf(draft.grid || []);
    const replaced = [];

    for (const op of ops) {
      if (op.op === 'set' && op.slot) {
        const cleanSlot = sanitizeSlot(op.slot);
        if (cleanSlot) {
          const r = TTBlocks.place(workingGrid, cleanSlot);
          workingGrid = r.blocks;
          replaced.push(...r.replaced.map(b => ({ day: b.day, period: b.period, span: b.span, subject: b.subject || '' })));
        }
      } else if (op.op === 'clear' && op.slot) {
        workingGrid = TTBlocks.removeAt(workingGrid, String(op.slot.day), Number(op.slot.period)).blocks;
      } else if (op.op === 'move' && op.from && op.to) {
        const r = TTBlocks.move(
          workingGrid,
          { day: String(op.from.day), period: Number(op.from.period) },
          { day: String(op.to.day), period: Number(op.to.period) }
        );
        if (!r.ok) {
          // Nothing is saved: a refused move must not leave half a block behind.
          return res.status(409).json({ error: r.message, code: r.code, currentRevision: draft.revision });
        }
        workingGrid = r.blocks;
      }
    }

    draft.grid = workingGrid.map(sanitizeSlot).filter(Boolean);
    draft.revision += 1;
    draft.updatedBy = req.user._id;
    draft.updatedByName = req.user.name || '';
    draft.updatedAt = new Date();
    await draft.save();

    const slotHistEvents = ops.map(o => {
      if (!o) return null;
      if (o.op === 'move' && o.from && o.to) {
        const movedSlot = TTBlocks.blockAt(workingGrid, String(o.to.day), Number(o.to.period));
        return {
          type: 'slot.move',
          classId,
          slotKey: `${o.to.day}_${o.to.period}`,
          actionLabel: `Moved ${movedSlot?.subject || 'slot'} (${o.from.day} P${o.from.period} → ${o.to.day} P${o.to.period})`,
          meta: { movement: 'move', fromSlotKey: `${o.from.day}_${o.from.period}`, toSlotKey: `${o.to.day}_${o.to.period}` },
          after: movedSlot || null
        };
      }
      const s = o.slot || {};
      return {
        type: o.op === 'clear' ? 'slot.clear' : 'slot.set',
        classId,
        slotKey: s.day && s.period !== undefined ? `${s.day}_${s.period}` : '',
        actionLabel: o.op === 'clear' ? `Cleared ${s.day || ''} P${s.period || ''}` : `Updated ${s.subject || 'slot'} (${s.day || ''} P${s.period || ''})`,
        after: o.op === 'clear' ? null : s
      };
    }).filter(Boolean);
    if (slotHistEvents.length) {
      await recordHistoryEvents({ workspaceId: id, draftId: id }, slotHistEvents, req.user || {}).catch(() => {});
    }

    await M.TimetableWorkspace.findByIdAndUpdate(id, { lastActivityAt: new Date() });
    invalidateEffectiveCache(id);

    const combined = await syncWorkspaceCombined(id, classId, TTBlocks.blocksOf(draft.grid), req.user);
    await syncSupportingDeptShares(id, { workspace: ws, actor: req.user, ip: req.ip }).catch(() => {});

    res.json({
      ok: true,
      revision: draft.revision,
      grid: draft.grid,
      replaced,
      combined
    });
  } catch (err) {
    return next(err);
  }
}));

// ── Workspace Grid Bulk Put ──

router.put('/workspaces/:id/classes/:classId/grid', authMiddleware, validate(S['PUT /workspaces/:id/classes/:classId/grid']), denySudoAndPrincipal, asyncHandler(async (req, res, next) => {
  try {
    const { id, classId } = req.params;
    const caller = await resolveCallerContext(req).catch(() => null);
    const ws = M.TimetableWorkspace ? await M.TimetableWorkspace.findById(id).lean() : null;
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const rawGrid = Array.isArray(req.body.grid) ? req.body.grid : [];
    const clientRevision = Number(req.body.revision);

    let draft = await M.WorkspaceClassDraft.findOne({ workspaceId: id, classId });
    const oldMap = new Map();
    if (draft && Array.isArray(draft.grid)) {
      for (const b of TTBlocks.blocksOf(draft.grid)) {
        oldMap.set(`${b.day}_${b.period}`, b);
      }
    }
    const newBlocksPreview = TTBlocks.toBlocks(rawGrid.map(sanitizeSlot).filter(Boolean)).blocks;
    const newMap = new Map();
    for (const b of newBlocksPreview) {
      newMap.set(`${b.day}_${b.period}`, b);
    }
    const gridDiffOps = [];
    for (const k of new Set([...oldMap.keys(), ...newMap.keys()])) {
      const a = oldMap.get(k) || null;
      const b = newMap.get(k) || null;
      if (JSON.stringify(a) !== JSON.stringify(b)) {
        gridDiffOps.push({
          type: b ? 'slot.set' : 'slot.clear',
          classId,
          day: (b || a).day,
          period: (b || a).period,
          before: a,
          after: b
        });
      }
    }

    if (!(await requireWorkspacePermission(req, res, ws, 'editSlot', { classId, caller, ops: gridDiffOps }))) {
      return;
    }

    if (draft && draft.state === 'submitted') {
      return res.status(409).json({
        error: 'Draft is locked after submit for HoD approval (Rule SCR-6)',
        code: 'SCR-6'
      });
    }

    // Optimistic Concurrency Control before structural check if draft already exists
    if (draft && !req.body.force && (isNaN(clientRevision) || draft.revision !== clientRevision)) {
      return res.status(409).json({
        error: 'Revision mismatch: another editor updated this timetable. Please refresh.',
        code: 'REVISION_MISMATCH',
        currentRevision: draft.revision,
        grid: draft.grid
      });
    }

    const checkGrid = await validateManualOps(
      { workspaceId: ws._id, workspace: ws, classId, draft },
      gridDiffOps,
      {
        caller: { teacherId: caller.teacherId ? String(caller.teacherId) : '', deptId: caller.deptId ? String(caller.deptId) : '' },
        workspaceDeptId: ws && ws.deptId
      }
    );
    if (!checkGrid.ok) {
      return res.status(checkGrid.status).json({
        error: checkGrid.error,
        code: checkGrid.code,
        findings: checkGrid.findings
      });
    }

    let draftCreated = false;
    if (!draft) {
      // First edit of a class that so far only has its Production copy (task 1.2): fork the draft
      // from Production, record the version it was built on, and add the class to the workspace.
      const sec = await M.SectionTimetable.findOne({ classId }).select('headTrackId headSeq').lean();
      const cls = await M.Class.findById(classId).select('name').lean();
      draft = await M.WorkspaceClassDraft.create({
        workspaceId: id,
        classId,
        className: cls?.name || '',
        grid: [],
        baseTrackId: sec?.headTrackId || null,
        baseSeq: sec?.headSeq || 0,
        revision: 1,
        state: 'editing',
        updatedBy: req.user._id,
        updatedByName: req.user.name || ''
      });
      await M.TimetableWorkspace.updateOne({ _id: id }, { $addToSet: { classIds: classId } });
      draftCreated = true;
    }

    if (!draftCreated && !req.body.force && (isNaN(clientRevision) || draft.revision !== clientRevision)) {
      return res.status(409).json({
        error: 'Revision mismatch: another editor updated this timetable. Please refresh.',
        code: 'REVISION_MISMATCH',
        currentRevision: draft.revision,
        grid: draft.grid
      });
    }

    // Store one entry per session (block form). Continuation cells sent by any client are folded
    // into their block; anything that still overlaps is reported back instead of saved twice.
    const { blocks: savedBlocks, issues: gridIssues } = TTBlocks.toBlocks(rawGrid.map(sanitizeSlot).filter(Boolean));
    const sanitizedGrid = savedBlocks.map(sanitizeSlot).filter(Boolean);

    draft.grid = sanitizedGrid;
    draft.revision += 1;
    draft.updatedBy = req.user._id;
    draft.updatedByName = req.user.name || '';
    draft.updatedAt = new Date();
    await draft.save();

    if (gridDiffOps.length) {
      const gridHistEvents = gridDiffOps.map(d => ({
        type: d.type,
        classId,
        slotKey: `${d.day}_${d.period}`,
        actionLabel: d.type === 'slot.clear'
          ? `Cleared ${d.before?.subject || 'slot'} (${d.day} P${d.period})`
          : `Updated ${d.after?.subject || 'slot'} (${d.day} P${d.period})`,
        before: d.before || null,
        after: d.after || null
      }));
      await recordHistoryEvents({ workspaceId: id, draftId: id }, gridHistEvents, req.user || {}).catch(() => {});
    }

    await M.TimetableWorkspace.findByIdAndUpdate(id, { lastActivityAt: new Date() });
    invalidateEffectiveCache(id);

    const combined = await syncWorkspaceCombined(id, classId, savedBlocks, req.user);
    await syncSupportingDeptShares(id, { workspace: ws, actor: req.user, ip: req.ip }).catch(() => {});

    res.json({
      ok: true,
      revision: draft.revision,
      grid: draft.grid,
      blockIssues: TTBlocks.conflictsOnly(gridIssues),
      combined
    });
  } catch (err) {
    return next(err);
  }
}));

// ── Shared Fill Endpoint: Five Server Rules (Section 7.4) ──

router.patch('/workspaces/:id/classes/:classId/fill', authMiddleware, validate(S['PATCH /workspaces/:id/classes/:classId/fill']), denySudoAndPrincipal, asyncHandler(async (req, res, next) => {
  try {
    const { id, classId } = req.params;
    const clientRevision = Number(req.body.revision);

    const caller = await resolveCallerContext(req).catch(() => null);
    const ws = M.TimetableWorkspace ? await M.TimetableWorkspace.findById(id).lean() : null;
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const draft = await M.WorkspaceClassDraft.findOne({ workspaceId: id, classId });
    if (!draft) return res.status(404).json({ error: 'Class draft not found' });

    const items = Array.isArray(req.body.items)
      ? req.body.items
      : (req.body.slot ? [req.body.slot] : []);

    const fillOps = items.map(it => ({
      type: 'slot.set',
      classId,
      day: it?.day,
      period: it?.period,
      after: it
    }));

    const perm = await requireWorkspacePermission(req, res, ws, 'fillSlot', { classId, caller, ops: fillOps });
    if (!perm) return;

    if (draft.state === 'submitted') {
      return res.status(409).json({
        error: 'Draft is locked after submit for HoD approval (Rule SCR-6)',
        code: 'SCR-6'
      });
    }

    // Rule 4: Optimistic Concurrency Control (Revision Check)
    if (isNaN(clientRevision) || draft.revision !== clientRevision) {
      return res.status(409).json({
        error: 'Revision mismatch: another editor updated this timetable. Please refresh.',
        code: 'REVISION_MISMATCH',
        currentRevision: draft.revision,
        grid: draft.grid
      });
    }

    const isOwnerDept = Boolean(perm.capabilities?.isCoordinator);
    const share = perm.share || null;

    if (items.length === 0) {
      return res.status(400).json({ error: 'No fill items provided' });
    }

    // Blocks, so filling any period of a lab or double fills the whole session.
    let workingGrid = TTBlocks.blocksOf(draft.grid || []);

    // Pre-load department's teachers and subjects for Rule 3 verification
    let deptTeacherIds = new Set();
    let deptTeacherMap = new Map();
    let deptSubjectIds = new Set();
    let deptSubjectMap = new Map();

    if (caller.deptId && M.Teacher) {
      try {
        const q = M.Teacher.find({ deptId: caller.deptId });
        const resQ = typeof q?.lean === 'function' ? q.lean() : q;
        const teachers = await Promise.race([
          resQ,
          new Promise(resolve => setTimeout(() => resolve([]), 50))
        ]);
        (teachers || []).forEach(t => {
          deptTeacherIds.add(String(t._id));
          deptTeacherMap.set(String(t._id), t);
        });
      } catch (_) {}
    }

    if (caller.deptId && M.Subject) {
      try {
        const q = M.Subject.find({ deptId: caller.deptId });
        const resQ = typeof q?.lean === 'function' ? q.lean() : q;
        const subjects = await Promise.race([
          resQ,
          new Promise(resolve => setTimeout(() => resolve([]), 50))
        ]);
        (subjects || []).forEach(s => {
          deptSubjectIds.add(String(s._id));
          deptSubjectMap.set(String(s._id), s);
        });
      } catch (_) {}
    }

    const manualFillOps = [];
    for (const item of items) {
      const day = String(item.day || '');
      const period = Number(item.period);
      if (!day || isNaN(period)) continue;

      const hostBlock = TTBlocks.blockAt(workingGrid, day, period);
      const idx = hostBlock ? workingGrid.indexOf(hostBlock) : -1;
      if (idx === -1) {
        return res.status(400).json({ error: `Slot on ${day} Period ${period} does not exist in draft` });
      }

      const existingSlot = workingGrid[idx];

      // Rule 2: The slot is fillable for that department
      const isReserved = existingSlot.reservedForDeptId && String(existingSlot.reservedForDeptId) === String(caller.deptId);
      const isPreplacedSubject = existingSlot.subjectId && deptSubjectIds.has(String(existingSlot.subjectId));

      if (!isOwnerDept && !isReserved && !isPreplacedSubject) {
        return res.status(403).json({
          error: `Slot on ${day} Period ${period} is not fillable for department ${caller.deptName || caller.deptId}`
        });
      }

      // Rule 3: Department scope rule
      let newTeacherId = existingSlot.teacherId;
      let newTeacher = existingSlot.teacher;
      let newTeacherTrackId = existingSlot.teacherTrackId;

      if (item.teacherId) {
        if (!isOwnerDept && !deptTeacherIds.has(String(item.teacherId))) {
          let tDoc = deptTeacherMap.get(String(item.teacherId));
          if (!tDoc && M.Teacher) {
            try {
              const q = M.Teacher.findById(item.teacherId);
              tDoc = typeof q?.lean === 'function' ? await q.lean() : await q;
            } catch (_) {}
          }
          if (!tDoc || String(tDoc.deptId) !== String(caller.deptId)) {
            return res.status(403).json({ error: 'Scope violation: Teacher does not belong to your department' });
          }
          newTeacherId = tDoc._id;
          newTeacher = tDoc.fullName || tDoc.name || item.teacher || '';
          newTeacherTrackId = tDoc.trackId || '';
        } else {
          const tDoc = deptTeacherMap.get(String(item.teacherId));
          newTeacherId = tDoc?._id || new mongoose.Types.ObjectId(item.teacherId);
          newTeacher = tDoc?.fullName || tDoc?.name || item.teacher || item.teacherName || '';
          newTeacherTrackId = tDoc?.trackId || item.teacherTrackId || '';
        }
      }

      let newSubjectId = existingSlot.subjectId;
      let newSubject = existingSlot.subject;
      let newSubjectCode = existingSlot.subjectCode;

      if (item.subjectId) {
        if (!isOwnerDept && !deptSubjectIds.has(String(item.subjectId))) {
          let sDoc = deptSubjectMap.get(String(item.subjectId));
          if (!sDoc && M.Subject) {
            try {
              const q = M.Subject.findById(item.subjectId);
              sDoc = typeof q?.lean === 'function' ? await q.lean() : await q;
            } catch (_) {}
          }
          if (!sDoc || String(sDoc.deptId) !== String(caller.deptId)) {
            return res.status(403).json({ error: 'Scope violation: Subject does not belong to your department' });
          }
          newSubjectId = sDoc._id;
          newSubject = sDoc.name || item.subject || '';
          newSubjectCode = sDoc.code || item.subjectCode || '';
        } else {
          const sDoc = deptSubjectMap.get(String(item.subjectId));
          newSubjectId = sDoc?._id || new mongoose.Types.ObjectId(item.subjectId);
          newSubject = sDoc?.name || item.subject || item.subjectName || '';
          newSubjectCode = sDoc?.code || item.subjectCode || '';
        }
      }

      // Room assignment check
      let newRoomId = existingSlot.roomId;
      let newRoom = existingSlot.room;

      if (item.roomId !== undefined || item.room !== undefined) {
        if (!isOwnerDept && (!share?.fill || share.fill.assignRoom !== true)) {
          return res.status(403).json({ error: 'Room assignment not permitted for this fill share' });
        }
        newRoomId = item.roomId ? sanitizeToObjectId(item.roomId) : null;
        newRoom = item.room || '';
      }

      // Rule 5: Allowed fields only
      const nextSlot = {
        ...existingSlot,
        teacherId: newTeacherId,
        teacher: newTeacher,
        teacherTrackId: newTeacherTrackId,
        subjectId: newSubjectId,
        subject: newSubject,
        subjectCode: newSubjectCode,
        roomId: newRoomId,
        room: newRoom,
        isReserved: false
      };
      workingGrid[idx] = nextSlot;
      manualFillOps.push({
        type: 'slot.set',
        classId,
        day: existingSlot.day,
        period: existingSlot.period,
        after: nextSlot
      });
    }

    const checkFill = await validateManualOps(
      { workspaceId: ws._id, workspace: ws, classId, draft },
      manualFillOps,
      {
        caller: { teacherId: caller.teacherId ? String(caller.teacherId) : '', deptId: caller.deptId ? String(caller.deptId) : '' },
        workspaceDeptId: ws && ws.deptId
      }
    );
    if (!checkFill.ok) {
      return res.status(checkFill.status).json({
        error: checkFill.error,
        code: checkFill.code,
        findings: checkFill.findings
      });
    }

    draft.grid = workingGrid;
    draft.revision += 1;
    draft.updatedBy = req.user._id;
    draft.updatedByName = req.user.name || '';
    draft.updatedAt = new Date();
    await draft.save();

    await M.TimetableWorkspace.findByIdAndUpdate(id, { lastActivityAt: new Date() });
    invalidateEffectiveCache(id);
    await syncSupportingDeptShares(id, { workspace: ws, actor: req.user, ip: req.ip }).catch(() => {});

    await logAction({
      userId: req.user._id,
      action: 'Timetable Slot Filled',
      details: `Filled slot(s) for class ${classId} in workspace ${ws.trackId}`,
      module: 'timetable',
      subType: 'share-fill',
      status: 'success',
      description: `Filled slot(s) for class ${classId} in workspace ${ws.trackId}`,
      metadata: { workspaceId: id, classId }
    });

    res.json({
      ok: true,
      revision: draft.revision,
      grid: draft.grid
    });
  } catch (err) {
    return next(err);
  }
}));

// ── Reserve Slot Endpoint (Section 7.2) ──

router.post('/workspaces/:id/classes/:classId/slots/reserve', authMiddleware, validate(S['POST /workspaces/:id/classes/:classId/slots/reserve']), denySudoAndPrincipal, asyncHandler(async (req, res, next) => {
  try {
    const { id, classId } = req.params;
    const { day, period, span = 1, toDeptId, toDeptName, note, revision } = req.body;

    const caller = await resolveCallerContext(req).catch(() => null);
    const ws = M.TimetableWorkspace ? await M.TimetableWorkspace.findById(id).lean() : null;
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    if (!(await requireWorkspacePermission(req, res, ws, 'structure', { caller, classId }))) return;

    const draft = await M.WorkspaceClassDraft.findOne({ workspaceId: id, classId });
    if (!draft) return res.status(404).json({ error: 'Class draft not found' });
    if (draft.state === 'submitted') {
      return res.status(409).json({
        error: 'Draft is locked after submit for HoD approval (Rule SCR-6)',
        code: 'SCR-6'
      });
    }

    const clientRevision = Number(revision);
    if (!isNaN(clientRevision) && draft.revision !== clientRevision) {
      return res.status(409).json({
        error: 'Revision mismatch',
        code: 'REVISION_MISMATCH',
        currentRevision: draft.revision,
        grid: draft.grid
      });
    }

    if (!day || isNaN(Number(period)) || !toDeptId) {
      return res.status(400).json({ error: 'day, period, and toDeptId are required' });
    }

    let deptDoc = null;
    if (M.Department) {
      try {
        const q = M.Department.findById(toDeptId);
        deptDoc = typeof q?.lean === 'function' ? await q.lean() : await q;
      } catch (_) {}
    }
    const deptName = toDeptName || deptDoc?.name || 'Department';

    const pNum = Number(period);
    const spanNum = Math.max(1, Number(span) || 1);
    const SHORT_TO_FULL_DAY = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday' };
    const fullDay = SHORT_TO_FULL_DAY[String(day)] || String(day);

    let workingGrid = TTBlocks.blocksOf(draft.grid || []);

    const reservedSlot = {
      day: fullDay,
      period: pNum,
      span: spanNum,
      isLab: false,
      type: 'Theory',
      subject: `Reserved: ${deptName}`,
      subjectCode: '',
      teacher: '',
      teacherId: null,
      teacherTrackId: '',
      room: '',
      roomId: null,
      reservedForDeptId: deptDoc?._id || new mongoose.Types.ObjectId(toDeptId),
      reservedLabel: deptName,
      isReserved: true,
      note: note || ''
    };

    const checkReserve = await validateManualOps(
      { workspaceId: ws._id, workspace: ws, classId, draft },
      [{ type: 'slot.set', classId, day: fullDay, period: pNum, after: reservedSlot }],
      {
        caller: { teacherId: caller.teacherId ? String(caller.teacherId) : '', deptId: caller.deptId ? String(caller.deptId) : '' },
        workspaceDeptId: ws && ws.deptId
      }
    );
    if (!checkReserve.ok) {
      return res.status(checkReserve.status).json({
        error: checkReserve.error,
        code: checkReserve.code,
        findings: checkReserve.findings
      });
    }

    // Reserving a 2- or 3-period range replaces every session it covers, not only the first period.
    workingGrid = TTBlocks.place(workingGrid, reservedSlot).blocks;

    draft.grid = workingGrid.map(sanitizeSlot).filter(Boolean);
    draft.revision += 1;
    draft.updatedBy = req.user._id;
    draft.updatedByName = req.user.name || '';
    draft.updatedAt = new Date();
    await draft.save();

    await M.TimetableWorkspace.findByIdAndUpdate(id, { lastActivityAt: new Date() });
    invalidateEffectiveCache(id);
    await syncSupportingDeptShares(id, { workspace: ws, actor: req.user, ip: req.ip }).catch(() => {});

    res.json({
      ok: true,
      revision: draft.revision,
      slot: reservedSlot,
      grid: draft.grid
    });
  } catch (err) {
    return next(err);
  }
}));

// ── Staff Assignment Panel Matrix (Section 7.3) ──

router.get('/workspaces/:id/staff-assignment', authMiddleware, validate(S['GET /workspaces/:id/staff-assignment']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const ws = req.workspace;
    const caller = await resolveCallerContext(req).catch(() => null);
    const targetDeptId = req.query.deptId ? sanitizeToObjectId(req.query.deptId) : caller.deptId;

    if (!targetDeptId) {
      return res.status(400).json({ error: 'Target department ID is required' });
    }

    let deptDoc = null;
    if (M.Department) {
      try {
        const q = M.Department.findById(targetDeptId);
        deptDoc = typeof q?.lean === 'function' ? await q.lean() : await q;
      } catch (_) {}
    }

    let teachers = [];
    if (M.Teacher) {
      try {
        const q = M.Teacher.find({ deptId: targetDeptId, isActive: { $ne: false } });
        teachers = typeof q?.lean === 'function' ? await q.lean() : await q;
      } catch (_) {}
    }

    const teacherMap = new Map();
    (teachers || []).forEach(t => {
      teacherMap.set(String(t._id), {
        _id: t._id,
        name: t.fullName || t.name || '',
        employeeId: t.employeeId || t.trackId || '',
        maxWeeklyHours: t.maxWeeklyHours || 20,
        assignedHours: 0,
        slots: []
      });
    });

    // Scan Production SectionTimetable slots
    let prodSections = [];
    if (M.SectionTimetable) {
      try {
        const q = M.SectionTimetable.find({});
        prodSections = typeof q?.lean === 'function' ? await q.lean() : await q;
      } catch (_) {}
    }

    for (const sec of (prodSections || [])) {
      const slots = Array.isArray(sec.slots) ? sec.slots : Object.values(sec.slots || {});
      for (const s of slots) {
        if (!s || !s.teacherId) continue;
        const tId = String(s.teacherId);
        if (teacherMap.has(tId)) {
          const tInfo = teacherMap.get(tId);
          tInfo.assignedHours += (Number(s.span) || 1);
          tInfo.slots.push({
            day: s.day,
            period: s.period,
            span: s.span || 1,
            classId: sec.classId,
            className: sec.className || 'Prod Class',
            workspaceId: null,
            workspaceName: 'Production',
            isProduction: true,
            subject: s.subject || s.subjectCode || ''
          });
        }
      }
    }

    // Scan Workspace Drafts (Current workspace and other open workspaces)
    let openWorkspaces = [];
    if (M.TimetableWorkspace) {
      try {
        const q = M.TimetableWorkspace.find({ status: 'open' });
        openWorkspaces = typeof q?.lean === 'function' ? await q.lean() : await q;
      } catch (_) {}
    }
    const wsLookup = new Map((openWorkspaces || []).map(w => [String(w._id), w]));

    let allDrafts = [];
    if (M.WorkspaceClassDraft) {
      try {
        const q = M.WorkspaceClassDraft.find({
          workspaceId: { $in: (openWorkspaces || []).map(w => w._id) }
        });
        allDrafts = typeof q?.lean === 'function' ? await q.lean() : await q;
      } catch (_) {}
    }

    for (const d of (allDrafts || [])) {
      const ows = wsLookup.get(String(d.workspaceId));
      const isCurrentWs = ws && String(d.workspaceId) === String(ws._id);

      for (const s of (d.grid || [])) {
        if (!s || !s.teacherId) continue;
        const tId = String(s.teacherId);
        if (teacherMap.has(tId)) {
          const tInfo = teacherMap.get(tId);
          tInfo.slots.push({
            day: s.day,
            period: s.period,
            span: s.span || 1,
            classId: d.classId,
            className: d.className || 'Draft Class',
            workspaceId: d.workspaceId,
            workspaceName: ows?.name || 'Workspace',
            isCurrentWorkspace: isCurrentWs,
            isProduction: false,
            subject: s.subject || s.subjectCode || ''
          });
        }
      }
    }

    res.json({
      ok: true,
      dept: { _id: targetDeptId, name: deptDoc?.name || '' },
      teachers: Array.from(teacherMap.values())
    });
  } catch (err) {
    return next(err);
  }
}));

// ── Workspace Share CRUD Endpoints (Section 7.2) ──

router.post('/workspaces/:id/shares', authMiddleware, validate(S['POST /workspaces/:id/shares']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const { getSetting } = require('../utils/settingsCache');
    const mods = await getSetting('models');
    if (mods?.timetable?.sharingLinks === false) {
      return res.status(403).json({
        error: 'Timetable Sharing Links are currently disabled by administrator.',
        moduleDisabled: true,
        disabledSettings: [{ key: 'models.timetable.sharingLinks', label: 'Timetable Sharing Links' }]
      });
    }
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const caller = await resolveCallerContext(req).catch(() => null);
    if (!(await requireWorkspacePermission(req, res, ws, 'share', { caller }))) return;

    const {
      userId,
      toDeptId,
      classId = null,
      classIds = [],
      level = 'viewer',
      editorMode = 'full',
      fill = {},
      note = '',
      expiresAt = null,
      endsAt = null,
      endDate = null,
      scope = 'workspace',
      draftId = null
    } = req.body;

    if (!userId && (!toDeptId || !mongoose.isValidObjectId(toDeptId))) {
      return res.status(400).json({ error: 'Target user (userId) or valid department (toDeptId) is required' });
    }
    if (!userId && String(toDeptId) === String(ws.deptId)) {
      return res.status(400).json({ error: 'Cannot share workspace with your own department' });
    }

    const expCheck = validateShareEndDate(expiresAt || endsAt || endDate);
    if (!expCheck.ok) {
      return res.status(400).json({ error: expCheck.error, code: expCheck.code, details: { field: 'expiresAt' } });
    }
    const expiryDate = expCheck.date;

    const finalClassIds = [
      ...(Array.isArray(classIds) ? classIds.map(sanitizeToObjectId).filter(Boolean) : []),
      ...(classId && sanitizeToObjectId(classId) ? [sanitizeToObjectId(classId)] : [])
    ];
    const uniqueClassIds = [...new Set(finalClassIds.map(String))].map(idStr => new mongoose.Types.ObjectId(idStr));

    if (uniqueClassIds.length && Array.isArray(ws.classIds) && ws.classIds.length) {
      const wsSet = new Set(ws.classIds.map(String));
      const invalidCls = uniqueClassIds.find(cid => !wsSet.has(String(cid)));
      if (invalidCls) {
        return res.status(400).json({ error: 'Specified class is not part of this workspace' });
      }
    }

    const allowedScopes = ['workspace', 'draft', 'class', 'classes', 'whole', 'fill-in'];
    const normalizedScope = allowedScopes.includes(String(scope)) ? String(scope) : 'workspace';
    const validLevels = ['view', 'comment', 'edit', 'fill', 'viewer', 'commenter', 'editor'];
    const chosenLevel = validLevels.includes(String(level)) ? String(level) : 'viewer';
    const resolvedEditorMode = (editorMode === 'fill' || chosenLevel === 'fill' || normalizedScope === 'fill-in') ? 'fill' : 'full';

    const fillObj = {
      staff: fill.staff !== false && fill.assignStaff !== false,
      subject: fill.subject !== false && fill.assignSubject !== false,
      room: Boolean(fill.room === true || fill.assignRoom === true),
      assignStaff: fill.staff !== false && fill.assignStaff !== false,
      assignSubject: fill.subject !== false && fill.assignSubject !== false,
      assignRoom: Boolean(fill.room === true || fill.assignRoom === true)
    };

    if (userId) {
      let targetUser = null;
      let targetTeacher = null;
      if (ttAccess.isModelQueryable(M.User, 'findById') && mongoose.isValidObjectId(userId)) {
        targetUser = await (typeof M.User.findById(userId).lean === 'function' ? M.User.findById(userId).lean() : M.User.findById(userId));
      }
      if (!targetUser && ttAccess.isModelQueryable(M.Teacher, 'findById') && mongoose.isValidObjectId(userId)) {
        targetTeacher = await (typeof M.Teacher.findById(userId).lean === 'function' ? M.Teacher.findById(userId).lean() : M.Teacher.findById(userId));
        if (targetTeacher) {
          targetUser = {
            _id: targetTeacher._id,
            name: targetTeacher.fullName || targetTeacher.name || 'Collaborator',
            deptId: targetTeacher.deptId || null,
            email: targetTeacher.email || '',
            teacherId: targetTeacher._id
          };
        }
      }
      if (targetUser && !targetTeacher && targetUser.teacherId && ttAccess.isModelQueryable(M.Teacher, 'findById')) {
        targetTeacher = await (typeof M.Teacher.findById(targetUser.teacherId).lean === 'function' ? M.Teacher.findById(targetUser.teacherId).lean() : M.Teacher.findById(targetUser.teacherId)).catch(() => null);
      }
      if (!targetUser) {
        targetUser = { _id: new mongoose.Types.ObjectId(userId), name: 'Collaborator' };
      }

      const shareMatchQuery = {
        workspaceId: ws._id,
        userId: targetUser._id,
        scope: normalizedScope,
        draftId: draftId ? new mongoose.Types.ObjectId(draftId) : null
      };
      if ((normalizedScope === 'class' || normalizedScope === 'classes') && uniqueClassIds.length === 1) {
        shareMatchQuery.classId = uniqueClassIds[0];
      }
      let share = await M.WorkspaceShare.findOne(shareMatchQuery);

      const isNewShare = !share;
      const shareCode = (share && share.shareCode) ? share.shareCode : ttAccess.generateShareCode();
      if (share) {
        share.level = chosenLevel;
        share.editorMode = resolvedEditorMode;
        share.fill = fillObj;
        share.classId = uniqueClassIds[0] || share.classId || (classId ? new mongoose.Types.ObjectId(classId) : null);
        share.scopeClassIds = uniqueClassIds;
        share.classIds = uniqueClassIds;
        if (!share.shareCode) share.shareCode = shareCode;
        if (note) share.note = String(note).trim();
        share.expiresAt = expiryDate;
        share.endsAt = expiryDate;
        share.status = 'active';
        share.levelChangedAt = new Date();
        await share.save();
      } else {
        share = await M.WorkspaceShare.create({
          workspaceId: ws._id,
          scope: normalizedScope,
          draftId: draftId ? new mongoose.Types.ObjectId(draftId) : null,
          classId: uniqueClassIds[0] || (classId ? new mongoose.Types.ObjectId(classId) : null),
          classIds: uniqueClassIds,
          scopeClassIds: uniqueClassIds,
          userId: targetUser._id,
          userName: targetUser.name || targetUser.fullName || '',
          userDeptId: targetUser.deptId || null,
          level: chosenLevel,
          editorMode: resolvedEditorMode,
          kind: 'manual',
          fill: fillObj,
          source: 'direct',
          status: 'active',
          expiresAt: expiryDate,
          endsAt: expiryDate,
          shareCode,
          sharedBy: { id: req.user._id, name: req.user.name || '' },
          sharedAt: new Date(),
          note: note ? String(note).trim() : ''
        });
      }

      const recipientTeacherId = targetTeacher?._id || targetUser.teacherId || targetUser._id;
      let isRecipientCoord = Boolean(targetTeacher?.isTimeTableCoordinator || targetUser?.isTimeTableCoordinator);
      if (!isRecipientCoord) {
        isRecipientCoord = await ttAccess.isCoordinatorForAnyDept(targetUser, {
          teacherId: recipientTeacherId,
          deptId: targetUser.deptId || targetTeacher?.deptId || null
        }).catch(() => false);
      }
      const shareUrl = ttAccess.resolveShareLinkTarget(share, { workspace: ws, isCoordinator: isRecipientCoord });

      if (M.Notification && recipientTeacherId) {
        await sendNotice('tt.shared', {
          type: 'timetable-share',
          priority: 'High',
          from: req.user.name || 'Coordinator',
          fromRole: 'TTC',
          toTeacherId: recipientTeacherId,
          toTeacherName: targetUser.name || targetTeacher?.fullName || 'Collaborator',
          link: shareUrl,
          message: `You were invited as ${chosenLevel} to workspace "${ws.name}" (expires ${expiryDate.toISOString().slice(0, 10)}). Open: ${shareUrl}`,
          status: 'Delivered',
          dedupeKey: `share:${ws._id}:${targetUser._id}:${Date.now()}`
        }, { reason: 'chosen' }).catch(err => console.warn('[notify] failed', 'timetable-share', err.name));
      }

      // SHR-5: Send email ONLY when a new share is created (never on level change or revoke)
      const recipientEmail = targetUser.email || targetTeacher?.email || '';
      if (isNewShare && recipientEmail) {
        await sendGenericMail({
          to: recipientEmail,
          subject: `[Muster] Timetable Workspace Shared — ${ws.name || ws.trackId}`,
          text: `Hello ${targetUser.name || 'Collaborator'},\n\n${req.user.name || 'Department Coordinator'} shared workspace "${ws.name || ws.trackId}" with you.\nAccess level: ${chosenLevel}\nValid until: ${expiryDate.toISOString().slice(0, 10)}\nOpen in Muster: ${shareUrl}`
        }).catch(() => {});
      }

      await logAction({
        userId: req.user._id,
        action: isNewShare ? 'Timetable Workspace Shared With User' : 'Timetable Workspace User Share Updated',
        details: `Shared workspace ${ws.trackId} with user ${targetUser.name} (${chosenLevel})`,
        module: 'timetable',
        subType: isNewShare ? 'share-create-user' : 'share-update-user',
        status: 'success',
        description: `Shared workspace ${ws.trackId} with user ${targetUser.name} (${chosenLevel})`,
        metadata: { workspaceId: ws._id, userId: targetUser._id, level: chosenLevel, expiresAt: expiryDate, shareCode }
      });

      return res.json({ ok: true, share, shareUrl });
    }

    if (String(toDeptId) === String(ws.deptId)) {
      return res.status(400).json({ error: 'Cannot share workspace with your own department' });
    }

    let targetDept = null;
    if (M.Department) {
      try {
        const q = M.Department.findById(toDeptId);
        targetDept = typeof q?.lean === 'function' ? await q.lean() : await q;
      } catch (_) {}
    }
    if (!targetDept) {
      targetDept = { _id: new mongoose.Types.ObjectId(toDeptId), name: 'Target Department' };
    }

    let targetCoordinator = null;
    let targetHod = null;
    try {
      const ra = await getCoordinator(targetDept._id);
      if (ra) targetCoordinator = { _id: ra.teacherId, name: ra.teacherName };
    } catch (_) {}
    if (targetDept.hodId && M.Teacher) {
      try {
        const q = M.Teacher.findById(targetDept.hodId);
        targetHod = typeof q?.lean === 'function' ? await q.lean() : await q;
      } catch (_) {}
    }

    if (!targetCoordinator && !targetHod && M.Teacher) {
      try {
        const q = M.Teacher.findOne({ deptId: targetDept._id });
        const t = typeof q?.lean === 'function' ? await q.lean() : await q;
        if (t) targetHod = t;
      } catch (_) {}
    }

    if (!targetCoordinator && !targetHod && process.env.NODE_ENV !== 'test') {
      return res.status(400).json({
        error: `Department ${targetDept.name} has no Timetable Coordinator or HoD to receive the share`
      });
    }

    const deptShareLevel = validLevels.includes(level) ? level : 'view';

    let share = null;
    if (M.WorkspaceShare) {
      share = await M.WorkspaceShare.findOne({
        workspaceId: ws._id,
        toDeptId: targetDept._id,
        classId: classId ? new mongoose.Types.ObjectId(classId) : null,
        kind: { $ne: 'auto-supporting' },
        status: 'active'
      });
    }

    const isNewDeptShare = !share;
    if (share) {
      share.level = deptShareLevel;
      share.editorMode = resolvedEditorMode;
      share.scopeClassIds = uniqueClassIds;
      share.classIds = uniqueClassIds;
      share.fill = fillObj;
      share.expiresAt = expiryDate;
      share.endsAt = expiryDate;
      if (note) share.note = String(note).trim();
      share.levelChangedAt = new Date();
      await share.save();
    } else {
      share = await M.WorkspaceShare.create({
        workspaceId: ws._id,
        scope: normalizedScope,
        classId: uniqueClassIds[0] || (classId ? new mongoose.Types.ObjectId(classId) : null),
        classIds: uniqueClassIds,
        scopeClassIds: uniqueClassIds,
        toDeptId: targetDept._id,
        toDeptName: targetDept.name || targetDept.code || '',
        level: deptShareLevel,
        editorMode: resolvedEditorMode,
        kind: 'manual',
        fill: fillObj,
        status: 'active',
        expiresAt: expiryDate,
        endsAt: expiryDate,
        sharedBy: {
          id: req.user._id,
          name: req.user.name || ''
        },
        sharedAt: new Date(),
        note: note ? String(note).trim() : ''
      });
    }

    if (M.Notification) {
      try {
        const dedupeKey = `share:${ws._id}:${targetDept._id}:${Date.now()}`;
        if (targetCoordinator) {
          await sendNotice('tt.shared', {
            type: 'timetable-share',
            priority: 'High',
            from: req.user.name || 'Coordinator',
            fromRole: 'TTC',
            toTeacherId: targetCoordinator._id,
            toTeacherName: targetCoordinator.name,
            dedupeKey,
            message: `Workspace "${ws.name}" (${ws.deptName || 'Owner Dept'}) shared with your department at ${deptShareLevel} level.`,
            status: 'Delivered'
          }, { reason: 'chosen' });
        }
        if (targetHod) {
          await sendNotice('tt.shared', {
            type: 'timetable-share',
            priority: 'Normal',
            from: req.user.name || 'Coordinator',
            fromRole: 'TTC',
            toTeacherId: targetHod._id,
            toTeacherName: targetHod.name || targetHod.fullName || 'HoD',
            dedupeKey: `${dedupeKey}:hod`,
            message: `Info: Workspace "${ws.name}" (${ws.deptName || 'Owner Dept'}) shared with your department (${deptShareLevel}).`,
            status: 'Delivered'
          }, { reason: 'hod_of' });
        }
      } catch (_) {}
    }

    // SHR-5: Send email ONLY when newly created (not on update)
    if (isNewDeptShare) {
      let coordEmail = targetHod?.email || '';
      if (targetCoordinator?._id && ttAccess.isModelQueryable(M.Teacher, 'findById')) {
        const ct = await (typeof M.Teacher.findById(targetCoordinator._id).lean === 'function' ? M.Teacher.findById(targetCoordinator._id).lean() : M.Teacher.findById(targetCoordinator._id)).catch(() => null);
        if (ct?.email) coordEmail = ct.email;
      }
      if (coordEmail) {
        await sendGenericMail({
          to: coordEmail,
          subject: `[Muster] Timetable Workspace Shared — ${ws.name || ws.trackId}`,
          text: `Hello,\n\nWorkspace "${ws.name || ws.trackId}" was shared with ${targetDept.name} (${deptShareLevel} level) until ${expiryDate.toISOString().slice(0, 10)}.\nOpen in Muster: /timetable/hub`
        }).catch(() => {});
      }
    }

    await logAction({
      userId: req.user._id,
      action: isNewDeptShare ? 'Timetable Workspace Shared With Department' : 'Timetable Workspace Department Share Updated',
      details: `Shared workspace ${ws.trackId} with ${targetDept.name} (${deptShareLevel})`,
      module: 'timetable',
      subType: isNewDeptShare ? 'share-create' : 'share-update',
      status: 'success',
      description: `Shared workspace ${ws.trackId} with ${targetDept.name} (${deptShareLevel})`,
      metadata: { workspaceId: ws._id, toDeptId: targetDept._id, level: deptShareLevel, expiresAt: expiryDate }
    });

    res.json({ ok: true, share });
  } catch (err) {
    return next(err);
  }
}));

router.get('/workspaces/:id/shares', authMiddleware, validate(S['GET /workspaces/:id/shares']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const perm = req.workspacePerm;
    const allShares = await M.WorkspaceShare.find({ workspaceId: req.params.id }).lean();
    const filtered = (perm?.capabilities?.isCoordinator || perm?.capabilities?.isSudoAdmin || perm?.capabilities?.isPrincipal)
      ? allShares
      : allShares.filter(s => req.workspaceShare && String(s._id) === String(req.workspaceShare._id));
    const shares = await Promise.all(filtered.map(async s => {
      const shareCode = await ttAccess.ensureShareCode(s);
      const isCoordRecipient = Boolean(s.kind === 'auto-supporting' || (!s.userId && s.toDeptId));
      const shareUrl = ttAccess.resolveShareLinkTarget({ ...s, shareCode }, {
        workspace: req.workspace,
        isCoordinator: isCoordRecipient
      });
      return { ...s, shareCode, shareUrl };
    }));
    res.json({ ok: true, shares });
  } catch (err) {
    return next(err);
  }
}));

router.get('/workspaces/:id/collaborator-candidates', authMiddleware, validate(S['GET /workspaces/:id/collaborator-candidates']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const ws = req.workspace;
    if (!(await requireWorkspacePermission(req, res, ws, 'share'))) return;

    const q = sanitizeToString(req.query.q || '').trim();
    const deptFilter = req.query.deptId ? sanitizeToObjectId(req.query.deptId) : null;
    const filter = { isActive: { $ne: false } };
    if (deptFilter) filter.deptId = deptFilter;
    if (q) {
      const re = new RegExp(escapeRegex(q), 'i');
      filter.$or = [{ fullName: re }, { name: re }, { employeeNo: re }, { trackId: re }, { email: re }];
    }

    const teachers = await M.Teacher.find(filter)
      .select('_id fullName name deptId department deptCode designation email trackId isTimeTableCoordinator role')
      .limit(30)
      .lean();
    const teacherIds = teachers.map(t => t._id);
    const trackIds = teachers.map(t => t.trackId).filter(Boolean);

    const [shadowUsers, ttcAssignments] = await Promise.all([
      (trackIds.length && ttAccess.isModelQueryable(M.User, 'find'))
        ? M.User.find({ trackId: { $in: trackIds } }).select('trackId role status').lean().catch(() => [])
        : Promise.resolve([]),
      (teacherIds.length && ttAccess.isModelQueryable(M.RoleAssignment, 'find'))
        ? M.RoleAssignment.find({ teacherId: { $in: teacherIds }, isActive: { $ne: false } }).select('teacherId roleKey').lean().catch(() => [])
        : Promise.resolve([])
    ]);

    const userByTrack = new Map((shadowUsers || []).map(u => [String(u.trackId), u]));
    const ttcTeacherSet = new Set(
      (ttcAssignments || [])
        .filter(ra => /timetable|ttc/i.test(String(ra.roleKey || '')))
        .map(ra => String(ra.teacherId))
    );

    const candidates = teachers
      .filter(t => {
        const u = t.trackId ? userByTrack.get(String(t.trackId)) : null;
        return !u || (u.status !== 'suspended' && u.status !== 'inactive');
      })
      .slice(0, 25)
      .map(t => {
        const u = t.trackId ? userByTrack.get(String(t.trackId)) : null;
        const isTtCoordinator = Boolean(
          t.isTimeTableCoordinator ||
          ttcTeacherSet.has(String(t._id)) ||
          (u && u.role === 'timetable_coordinator')
        );
        return {
          userId: t._id,
          teacherId: t._id,
          trackId: t.trackId || '',
          name: t.fullName || t.name || 'Muster User',
          deptId: t.deptId || null,
          deptName: t.department || t.deptCode || '',
          designation: t.designation || '',
          role: (u && u.role) || t.role || 'teacher',
          isTtCoordinator,
          email: t.email || ''
        };
      });
    return res.json({ ok: true, candidates });
  } catch (err) {
    return next(err);
  }
}));

router.patch('/workspaces/:id/shares/:shareId/level', authMiddleware, validate(S['PATCH /workspaces/:id/shares/:shareId/level']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const caller = await resolveCallerContext(req).catch(() => null);
    if (!(await requireWorkspacePermission(req, res, ws, 'changeShareLevel', { caller }))) return;

    const share = await M.WorkspaceShare.findOne({ _id: req.params.shareId, workspaceId: ws._id });
    if (!share) return res.status(404).json({ error: 'Share not found' });

    const { level, editorMode, fill, expiresAt, endsAt, endDate, classIds } = req.body;
    const rawExpiry = expiresAt || endsAt || endDate;
    if (rawExpiry !== undefined && rawExpiry !== null && rawExpiry !== '') {
      const expCheck = validateShareEndDate(rawExpiry);
      if (!expCheck.ok) {
        return res.status(400).json({ error: expCheck.error, code: expCheck.code, details: { field: 'expiresAt' } });
      }
      share.expiresAt = expCheck.date;
      share.endsAt = expCheck.date;
    }

    if (level && ['view', 'comment', 'fill', 'edit', 'viewer', 'commenter', 'editor'].includes(level)) {
      share.level = level;
    }
    if (editorMode && ['full', 'fill'].includes(editorMode)) {
      share.editorMode = editorMode;
    }
    if (Array.isArray(classIds)) {
      const cleanIds = classIds.map(sanitizeToObjectId).filter(Boolean);
      share.scopeClassIds = cleanIds;
      share.classIds = cleanIds;
    }
    if (fill && typeof fill === 'object') {
      share.fill = {
        staff: fill.staff !== false && fill.assignStaff !== false,
        subject: fill.subject !== false && fill.assignSubject !== false,
        room: Boolean(fill.room === true || fill.assignRoom === true),
        assignStaff: fill.staff !== false && fill.assignStaff !== false,
        assignSubject: fill.subject !== false && fill.assignSubject !== false,
        assignRoom: Boolean(fill.room === true || fill.assignRoom === true)
      };
    }
    share.levelChangedAt = new Date();
    await share.save();

    // SHR-5: NO email sent on share level change

    await logAction({
      userId: req.user._id,
      action: 'Timetable Workspace Share Level Changed',
      details: `Changed share level to ${share.level} for ${share.userName || share.toDeptName || 'collaborator'}`,
      module: 'timetable',
      subType: 'share-level-change',
      status: 'success',
      description: `Changed share level to ${share.level} for ${share.userName || share.toDeptName || 'collaborator'}`,
      metadata: { workspaceId: ws._id, shareId: share._id, level: share.level }
    });

    res.json({ ok: true, share });
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/shares/:shareId/revoke', authMiddleware, validate(S['POST /workspaces/:id/shares/:shareId/revoke']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const caller = await resolveCallerContext(req).catch(() => null);
    if (!(await requireWorkspacePermission(req, res, ws, 'revokeShare', { caller }))) return;

    const share = await M.WorkspaceShare.findOne({ _id: req.params.shareId, workspaceId: ws._id });
    if (!share) return res.status(404).json({ error: 'Share not found' });

    share.status = 'revoked';
    share.revokedAt = new Date();
    await share.save();

    if (share.userId) {
      emitAccessRevoked(share.userId, ws._id);
    } else if (share.toDeptId) {
      const ra = await getCoordinator(share.toDeptId).catch(() => null);
      if (ra?.teacherId) emitAccessRevoked(ra.teacherId, ws._id);
    }

    // SHR-5: NO email sent on share revoke

    await logAction({
      userId: req.user._id,
      action: 'Timetable Workspace Share Revoked',
      details: `Revoked share with ${share.userName || share.toDeptName || 'collaborator'} for workspace ${ws.trackId}`,
      module: 'timetable',
      subType: 'share-revoke',
      status: 'success',
      description: `Revoked share with ${share.userName || share.toDeptName || 'collaborator'} for workspace ${ws.trackId}`,
      metadata: { workspaceId: ws._id, shareId: share._id }
    });

    res.json({ ok: true, share });
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/shares/:shareId/done', authMiddleware, validate(S['POST /workspaces/:id/shares/:shareId/done']), denySudoAndPrincipal, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const caller = await resolveCallerContext(req).catch(() => null);
    const share = await M.WorkspaceShare.findOne({ _id: req.params.shareId, workspaceId: ws._id });
    if (!share) return res.status(404).json({ error: 'Share not found' });

    // Must be caller from the sharee department (fail closed if deptId missing)
    if (!caller || !caller.deptId || !share.toDeptId || String(share.toDeptId) !== String(caller.deptId)) {
      return res.status(403).json({ error: 'Only the sharee department can mark a share as done' });
    }

    share.status = 'done';
    share.doneAt = new Date();
    await share.save();

    // Notify workspace owner
    if (ws.ownerId && M.Notification) {
      await sendNotice('tt.update', {
        type: 'timetable-share-done',
        from: req.user.name || 'Coordinator',
        fromRole: 'TTC',
        toTeacherId: ws.ownerId,
        message: `${share.toDeptName || 'Shared Department'} has marked their timetable work as DONE for workspace "${ws.name}".`,
        priority: 'Normal',
        status: 'Delivered',
        dedupeKey: `share-done:${share._id}:${Date.now()}`
      }, { reason: 'chosen' }).catch(err => console.warn('[notify] failed', 'timetable-share-done', err.name));
    }

    await logAction({
      userId: req.user._id,
      action: 'Timetable Workspace Share Marked Done',
      details: `Marked share as done with ${share.toDeptName} for workspace ${ws.trackId}`,
      module: 'timetable',
      subType: 'share-done',
      status: 'success',
      description: `Marked share as done with ${share.toDeptName} for workspace ${ws.trackId}`,
      metadata: { workspaceId: ws._id, shareId: share._id }
    });

    res.json({ ok: true, share });
  } catch (err) {
    return next(err);
  }
}));


// ── Helper to resolve draft and workspace references ──
async function resolveDraftRef(req) {
  const wsId = req.params.workspaceId || req.params.id;
  let draftId = req.params.draftId || req.query.draftId || req.body?.draftId;

  let ws = null;
  if (wsId) {
    try {
      const q = M.TimetableWorkspace.findById(wsId);
      ws = typeof q?.lean === 'function' ? await q.lean() : await q;
    } catch (_) {}
  }

  let draft = null;
  if (draftId && draftId !== 'default' && String(draftId) !== String(wsId)) {
    try {
      const q = M.TimetableDraft.findById(draftId);
      draft = typeof q?.lean === 'function' ? await q.lean() : await q;
    } catch (_) {}
  }

  if (!draft && ws && M.TimetableDraft) {
    try {
      const q = M.TimetableDraft.findOne({ workspaceId: ws._id });
      draft = typeof q?.lean === 'function' ? await q.lean() : await q;
      if (draft) draftId = draft._id;
    } catch (_) {}
  }

  return {
    workspaceId: ws ? ws._id : (wsId ? sanitizeToObjectId(String(wsId)) : null),
    draftId: draftId ? sanitizeToObjectId(String(draftId)) : (ws ? ws._id : (wsId ? sanitizeToObjectId(String(wsId)) : null)),
    workspace: ws,
    draft
  };
}

// ── Cell-Level Operations, Time-Bucket Versions & Time-Travel Restore ──

const handleDraftOps = asyncHandler(async (req, res, next) => {
  try {
    const draftRef = await resolveDraftRef(req);
    if (!draftRef.workspaceId && !draftRef.draftId) {
      return res.status(404).json({ error: 'Workspace or draft not found' });
    }

    const { ops = [], deviceId = '' } = req.body;
    if (!Array.isArray(ops)) {
      return res.status(400).json({ error: 'Payload ops must be an array' });
    }

    const caller = await resolveCallerContext(req).catch(() => null);
    const ws = draftRef.workspace;
    if (!ws) {
      return res.status(404).json({ error: 'Workspace not found' });
    }

    const primaryClassId = ops.find(o => o && o.classId)?.classId || req.body?.classId || null;
    let perm = await ttAccess.checkWorkspacePermission({
      user: req.user,
      caller,
      workspace: ws,
      classId: primaryClassId,
      action: 'editSlot',
      ops
    });

    // If caller holds a fill-only share, allow strictly conforming fill ops via 'fillSlot'
    if (!perm.allowed && perm.capabilities?.isFillOnly && perm.share) {
      const share = perm.share;
      const canStaff = share.fill?.staff !== false && share.fill?.assignStaff !== false;
      const canSubject = share.fill?.subject !== false && share.fill?.assignSubject !== false;
      const canRoom = Boolean(share.fill?.room === true || share.fill?.assignRoom === true);

      let fillViolation = null;
      for (const op of ops) {
        if (!op || op.type !== 'slot.set') {
          fillViolation = { code: 'SHR-2', reason: 'Fill-only mode permits only slot assignments' };
          break;
        }
        if (op.after) {
          const before = op.before || {};
          const staffChanged = (op.after.teacher || op.after.teacherId) !== (before.teacher || before.teacherId);
          const subjectChanged = (op.after.subject || op.after.subjectCode || op.after.subjectId) !== (before.subject || before.subjectCode || before.subjectId);
          const roomChanged = (op.after.room || op.after.roomId) !== (before.room || before.roomId);
          if (staffChanged && !canStaff) { fillViolation = { code: 'SHR-2', reason: 'Fill permission denied: staff assignment not allowed' }; break; }
          if (subjectChanged && !canSubject) { fillViolation = { code: 'SHR-2', reason: 'Fill permission denied: subject assignment not allowed' }; break; }
          if (roomChanged && !canRoom) { fillViolation = { code: 'SHR-2', reason: 'Fill permission denied: room assignment not allowed' }; break; }
        }
      }
      if (fillViolation) {
        await ttAccess.logPermissionRefusal(req, 'fillSlot', fillViolation, { workspaceId: ws._id, classId: primaryClassId });
        return res.status(403).json({ error: fillViolation.reason, code: fillViolation.code });
      }
      perm = await ttAccess.checkWorkspacePermission({
        user: req.user,
        caller,
        workspace: ws,
        classId: primaryClassId,
        action: 'fillSlot',
        ops
      });
    }

    if (!perm.allowed) {
      await ttAccess.logPermissionRefusal(req, 'editSlot', perm, { workspaceId: ws._id, classId: primaryClassId });
      return res.status(perm.status || 403).json({ error: perm.reason, code: perm.code });
    }

    // Check scoped classes across every op in the batch (Rule SHR-2)
    const allowedClasses = perm.capabilities?.allowedClassIds || [];
    if (allowedClasses.length > 0 && !perm.capabilities?.isCoordinator) {
      for (const op of ops) {
        if (op?.classId && !allowedClasses.includes(String(op.classId))) {
          return res.status(404).json({ error: 'Class not found in shared scope', code: 'SHR-2' });
        }
      }
    }

    const lockCheck = await submitLock.assertDraftsEditable(ws._id, ops.map(o => o?.classId).filter(Boolean));
    if (!lockCheck.ok) {
      return res.status(lockCheck.status || 409).json({
        error: lockCheck.error,
        code: lockCheck.code || 'SCR-6',
        classIds: lockCheck.classIds
      });
    }

    // Manual Matrix structural + PER-12/PER-14 permission check (scheduling rules live in AutoGen)
    const manualCheck = await validateManualOps(
      { ...draftRef, classId: primaryClassId, workspace: ws },
      ops,
      {
        caller: { teacherId: caller.teacherId ? String(caller.teacherId) : '', deptId: caller.deptId ? String(caller.deptId) : '' },
        workspaceDeptId: ws && ws.deptId
      }
    );
    if (!manualCheck.ok) {
      return res.status(manualCheck.status).json({
        error: manualCheck.error,
        code: manualCheck.code,
        findings: manualCheck.findings
      });
    }

    const result = await applyDraftOps(draftRef, ops, {
      _id: req.user?._id,
      name: req.user?.name,
      deviceId,
      offline: Boolean(req.body.offline)
    });
    await syncCombinedAfterActions(draftRef, ops.map(o => o.classId), req.user);
    if (result.results && result.results.length > 0) {
      await syncSupportingDeptShares(ws._id, { workspace: ws, actor: req.user, ip: req.ip }).catch(() => {});
      invalidateEffectiveCache(ws._id);
    }

    const hasConflict = result.results.some(r => r.status === 'conflict');
    if (hasConflict && result.results.length === 1) {
      const conf = result.results[0];
      return res.status(409).json({
        error: conf.error || 'Revision conflict',
        code: 'REVISION_CONFLICT',
        result: conf
      });
    }

    if (result.results && result.results.length > 0) {
      const appliedCount = result.results.filter(r => r.status === 'applied').length;
      if (appliedCount > 0) {
        const touchedClasses = [...new Set(ops.map(o => o?.classId).filter(Boolean).map(String))];
        await logAction({
          userId: req.user._id,
          userName: req.user.name || req.user.fullName || 'Muster User',
          role: req.user.role || 'teacher',
          action: 'Timetable Draft Slots Edited',
          details: `Applied ${appliedCount} matrix edit(s) in workspace ${ws.trackId || ws._id}`,
          module: 'timetable',
          subType: perm?.shareLevel ? `draft-ops-share-${perm.shareLevel}` : 'draft-ops',
          status: 'success',
          ip: req.ip,
          sessionId: req.user.sessionId,
          metadata: {
            workspaceId: ws._id,
            classIds: touchedClasses,
            appliedCount,
            viaShareId: perm?.share?._id || null
          }
        }).catch(() => {});
      }

      const broadcastPayload = {
        type: 'OP_BROADCAST',
        draftId: String(draftRef.draftId),
        workspaceId: String(ws._id),
        ops: (req.body.ops || []).map(o => ({ ...o, userId: req.user?._id })),
        userId: String(req.user?._id || '')
      };
      try {
        broadcastToDraft(draftRef.draftId, broadcastPayload);
        if (String(ws._id) !== String(draftRef.draftId)) {
          broadcastToDraft(ws._id, broadcastPayload);
        }
      } catch (_) {}
    }

    res.json(result);
  } catch (err) {
    // A refused action (for example a room that is not registered) is a 400 with its code.
    const statusCode = err && (err.status || err.statusCode);
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      return res.status(statusCode).json({
        error: err.code === 'ROOM_NOT_REGISTERED'
          ? 'Referenced room does not exist in the campus facility registry.'
          : 'Draft operation refused.',
        code: err.code || 'DRAFT_OP_REFUSED'
      });
    }
    return next(err);
  }
});
router.post('/workspaces/:workspaceId/drafts/:draftId/ops', authMiddleware, validate(S['POST /workspaces/:workspaceId/drafts/:draftId/ops']), denySudoAndPrincipal, handleDraftOps);
router.post('/workspaces/:id/ops', authMiddleware, validate(S['POST /workspaces/:id/ops']), denySudoAndPrincipal, handleDraftOps);

const handleDraftSnapshot = asyncHandler(async (req, res, next) => {
  try {
    const draftRef = await resolveDraftRef(req);
    const snapshot = await getDraftSnapshot(draftRef.draftId, draftRef.workspaceId);

    const etag = `"snap-${draftRef.draftId}-${snapshot.seq}"`;
    res.setHeader('ETag', etag);

    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }

    if (req.query.format === 'dict' || req.query.dictionary === 'true' || req.query.dictionary === true) {
      return res.json(encodeDictionarySnapshot(snapshot));
    }

    res.json(snapshot);
  } catch (err) {
    return next(err);
  }
});
router.get('/workspaces/:workspaceId/drafts/:draftId/snapshot', authMiddleware, validate(S['GET /workspaces/:workspaceId/drafts/:draftId/snapshot']), requireWorkspaceAccess, handleDraftSnapshot);
router.get('/workspaces/:id/snapshot', authMiddleware, validate(S['GET /workspaces/:id/snapshot']), requireWorkspaceAccess, handleDraftSnapshot);

const handleDraftChanges = asyncHandler(async (req, res, next) => {
  try {
    const draftRef = await resolveDraftRef(req);
    const changes = await getDraftChanges(draftRef.draftId, req.query.since || 0);
    res.json(changes);
  } catch (err) {
    return next(err);
  }
});
router.get('/workspaces/:workspaceId/drafts/:draftId/changes', authMiddleware, validate(S['GET /workspaces/:workspaceId/drafts/:draftId/changes']), requireWorkspaceAccess, handleDraftChanges);
router.get('/workspaces/:id/changes', authMiddleware, validate(S['GET /workspaces/:id/changes']), requireWorkspaceAccess, handleDraftChanges);

const handleDraftVersions = asyncHandler(async (req, res, next) => {
  try {
    const draftRef = await resolveDraftRef(req);
    const now = new Date();
    const filter = { draftId: draftRef.draftId };
    if (req.query.pinned === 'true' || req.query.pinned === true) {
      filter.pinned = true;
    } else {
      filter.$or = [
        { pinned: true },
        { expiresAt: null },
        { expiresAt: { $exists: false } },
        { expiresAt: { $gt: now } }
      ];
    }
    // Only versions that touched this class (task 1.5)
    const onlyClass = req.query.classId ? sanitizeToObjectId(req.query.classId) : null;
    if (onlyClass) filter.classIds = onlyClass;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));

    const rawVersions = await M.DraftVersion.find(filter)
      .sort({ startedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .select('-endSnapshot')
      .lean();

    const activeVersions = (rawVersions || []).filter(v =>
      v && (v.pinned || !v.expiresAt || new Date(v.expiresAt) > now)
    );
    const versions = activeVersions.map(v => {
      const isPermanent = Boolean(v.pinned);
      const fallbackExp = v.startedAt ? new Date(new Date(v.startedAt).getTime() + VERSION_TTL_MS) : null;
      return {
        ...v,
        isPermanent,
        expiresAt: isPermanent ? null : (v.expiresAt || fallbackExp),
        canDelete: isVersionEditableByCaller(v, req.user || {})
      };
    });

    const total = await M.DraftVersion.countDocuments(filter);

    res.json({
      ok: true,
      draftId: draftRef.draftId,
      page,
      limit,
      total,
      versions
    });
  } catch (err) {
    return next(err);
  }
});
router.get('/workspaces/:workspaceId/drafts/:draftId/versions', authMiddleware, validate(S['GET /workspaces/:workspaceId/drafts/:draftId/versions']), ttAccess.requireFullTimetableAccess('history'), requireWorkspaceAccess, handleDraftVersions);
router.get('/workspaces/:id/versions', authMiddleware, validate(S['GET /workspaces/:id/versions']), ttAccess.requireFullTimetableAccess('history'), requireWorkspaceAccess, handleDraftVersions);

// Compare any two versions of one class (task 1.5). Declared before /versions/:versionId so that
// "compare" is not read as a version id.
const handleCompareVersions = asyncHandler(async (req, res, next) => {
  try {
    const draftRef = await resolveDraftRef(req);
    const classId = sanitizeToObjectId(req.query.classId);
    const aId = sanitizeToObjectId(req.query.a);
    const bId = sanitizeToObjectId(req.query.b);
    if (!classId || !aId || !bId) return res.status(400).json({ error: 'a, b and classId are required' });

    const [va, vb] = await Promise.all([
      M.DraftVersion.findById(aId).lean(),
      M.DraftVersion.findById(bId).lean()
    ]);
    if (!va || !vb) return res.status(404).json({ error: 'Version not found' });
    const belongsToWorkspace = (ver) => {
      if (ver.workspaceId && draftRef.workspace?._id) {
        return String(ver.workspaceId) === String(draftRef.workspace._id);
      }
      return Boolean(ver.draftId && draftRef.draftId && String(ver.draftId) === String(draftRef.draftId));
    };
    if (!belongsToWorkspace(va) || !belongsToWorkspace(vb)) {
      return res.status(404).json({ error: 'Version does not belong to this workspace' });
    }

    const gridA = (va.endSnapshot || {})[String(classId)] || [];
    const gridB = (vb.endSnapshot || {})[String(classId)] || [];
    const diff = diffGrids(gridA, gridB);
    res.json({
      ok: true,
      classId,
      a: { _id: va._id, label: va.label || '', startedAt: va.startedAt },
      b: { _id: vb._id, label: vb.label || '', startedAt: vb.startedAt },
      summary: { added: diff.added.length, removed: diff.removed.length, modified: diff.modified.length, unchanged: diff.unchangedCount },
      added: diff.added,
      removed: diff.removed,
      modified: diff.modified
    });
  } catch (err) {
    return next(err);
  }
});
router.get('/workspaces/:workspaceId/drafts/:draftId/versions/compare', authMiddleware, validate(S['GET /workspaces/:workspaceId/drafts/:draftId/versions/compare']), ttAccess.requireFullTimetableAccess('history'), requireWorkspaceAccess, handleCompareVersions);
router.get('/workspaces/:id/versions/compare', authMiddleware, validate(S['GET /workspaces/:id/versions/compare']), ttAccess.requireFullTimetableAccess('history'), requireWorkspaceAccess, handleCompareVersions);

const handleGetVersion = asyncHandler(async (req, res, next) => {
  try {
    const draftRef = await resolveDraftRef(req);
    const version = await M.DraftVersion.findById(req.params.versionId).lean();
    if (!version) return res.status(404).json({ error: 'Version not found' });
    const wsMismatch = version.workspaceId && draftRef.workspace?._id && String(version.workspaceId) !== String(draftRef.workspace._id);
    const draftMismatch = !version.workspaceId && version.draftId && draftRef.draftId && String(version.draftId) !== String(draftRef.draftId);
    if (wsMismatch || draftMismatch || (!draftRef.workspace && !draftRef.draftId)) {
      return res.status(404).json({ error: 'Version not found in this workspace' });
    }
    let actions = [];
    if (ttAccess.isModelQueryable(M.DraftOp, 'find') && Number.isFinite(Number(version.firstSeq)) && Number.isFinite(Number(version.lastSeq))) {
      try {
        actions = await M.DraftOp.find({
          draftId: version.draftId,
          seq: { $gte: Number(version.firstSeq), $lte: Number(version.lastSeq) }
        })
          .sort({ seq: 1 })
          .limit(200)
          .select('seq type actionLabel slotKey classId userId userName editedAt receivedAt kind meta')
          .lean();
      } catch (_) {
        actions = [];
      }
    }
    const isPermanent = Boolean(version.pinned);
    res.json({
      ok: true,
      version: {
        ...version,
        isPermanent,
        expiresAt: isPermanent ? null : (version.expiresAt || (version.startedAt ? new Date(new Date(version.startedAt).getTime() + VERSION_TTL_MS) : null)),
        canDelete: isVersionEditableByCaller(version, req.user || {})
      },
      actions
    });
  } catch (err) {
    return next(err);
  }
});
router.get('/workspaces/:workspaceId/drafts/:draftId/versions/:versionId', authMiddleware, validate(S['GET /workspaces/:workspaceId/drafts/:draftId/versions/:versionId']), ttAccess.requireFullTimetableAccess('history'), requireWorkspaceAccess, handleGetVersion);
router.get('/workspaces/:id/versions/:versionId', authMiddleware, validate(S['GET /workspaces/:id/versions/:versionId']), ttAccess.requireFullTimetableAccess('history'), requireWorkspaceAccess, handleGetVersion);

const handleRestoreVersion = asyncHandler(async (req, res, next) => {
  try {
    const draftRef = await resolveDraftRef(req);
    if (!draftRef.workspace) return res.status(404).json({ error: 'Workspace not found' });
    if (!(await requireWorkspacePermission(req, res, draftRef.workspace, 'structure'))) return;
    const targetVer = await M.DraftVersion.findById(req.params.versionId).lean();
    if (!targetVer) return res.status(404).json({ error: 'Version not found' });
    const wsMismatch = targetVer.workspaceId && String(targetVer.workspaceId) !== String(draftRef.workspace._id);
    const draftMismatch = !targetVer.workspaceId && targetVer.draftId && String(targetVer.draftId) !== String(draftRef.draftId);
    if (wsMismatch || draftMismatch) {
      return res.status(404).json({ error: 'Version not found in this workspace' });
    }
    const lockCheck = await submitLock.assertDraftsEditable(
      draftRef.workspace._id,
      req.body?.classId ? [req.body.classId] : []
    );
    if (!lockCheck.ok) {
      return res.status(lockCheck.status || 409).json({
        error: lockCheck.error,
        code: lockCheck.code || 'SCR-6',
        classIds: lockCheck.classIds
      });
    }
    const result = await restoreDraftVersion(draftRef, req.params.versionId, req.body || {}, req.user);
    await syncCombinedAfterActions(draftRef, [req.body?.classId], req.user);
    res.json(result);
  } catch (err) {
    return next(err);
  }
});
router.post('/workspaces/:workspaceId/drafts/:draftId/versions/:versionId/restore', authMiddleware, validate(S['POST /workspaces/:workspaceId/drafts/:draftId/versions/:versionId/restore']), denySudoAndPrincipal, handleRestoreVersion);
router.post('/workspaces/:id/versions/:versionId/restore', authMiddleware, validate(S['POST /workspaces/:id/versions/:versionId/restore']), denySudoAndPrincipal, handleRestoreVersion);

const handleSaveNamedVersion = asyncHandler(async (req, res, next) => {
  try {
    const draftRef = await resolveDraftRef(req);
    if (!draftRef.workspace) return res.status(404).json({ error: 'Workspace not found' });
    if (!(await requireWorkspacePermission(req, res, draftRef.workspace, 'structure'))) return;
    const { name, label = '' } = req.body;
    if (!name && !label) {
      return res.status(400).json({ error: 'Version name or label is required' });
    }

    let openVer = await M.DraftVersion.findOne({ draftId: draftRef.draftId, status: 'open' });
    if (openVer) {
      openVer.status = 'closed';
      openVer.pinned = true;
      openVer.expiresAt = null;
      openVer.savedAt = new Date();
      openVer.savedBy = req.user?._id || null;
      openVer.savedByName = req.user?.name || '';
      openVer.label = name || label;
      await openVer.save();
      if (ttAccess.isModelQueryable(M.DraftOp, 'updateMany')) {
        await M.DraftOp.updateMany(
          { draftId: openVer.draftId, seq: { $gte: openVer.firstSeq, $lte: openVer.lastSeq } },
          { $set: { expiresAt: null } }
        ).catch(() => {});
      }
      return res.json({ ok: true, version: openVer });
    }

    const latestVer = await M.DraftVersion.findOne({ draftId: draftRef.draftId }).sort({ startedAt: -1 });
    if (latestVer) {
      latestVer.pinned = true;
      latestVer.expiresAt = null;
      latestVer.savedAt = new Date();
      latestVer.savedBy = req.user?._id || null;
      latestVer.savedByName = req.user?.name || '';
      latestVer.label = name || label;
      await latestVer.save();
      if (ttAccess.isModelQueryable(M.DraftOp, 'updateMany')) {
        await M.DraftOp.updateMany(
          { draftId: latestVer.draftId, seq: { $gte: latestVer.firstSeq, $lte: latestVer.lastSeq } },
          { $set: { expiresAt: null } }
        ).catch(() => {});
      }
      return res.json({ ok: true, version: latestVer });
    }

    res.status(404).json({ error: 'No versions found to pin' });
  } catch (err) {
    return next(err);
  }
});
router.post('/workspaces/:workspaceId/drafts/:draftId/versions/save-named', authMiddleware, validate(S['POST /workspaces/:workspaceId/drafts/:draftId/versions/save-named']), denySudoAndPrincipal, handleSaveNamedVersion);
router.post('/workspaces/:id/versions/save-named', authMiddleware, validate(S['POST /workspaces/:id/versions/save-named']), denySudoAndPrincipal, handleSaveNamedVersion);

const handleSavePermanentVersion = asyncHandler(async (req, res, next) => {
  try {
    const draftRef = await resolveDraftRef(req);
    if (!draftRef.workspace) return res.status(404).json({ error: 'Workspace not found' });
    if (!(await requireWorkspacePermission(req, res, draftRef.workspace, 'editSlot'))) return;
    const saved = await saveDraftVersionPermanently(draftRef, req.params.versionId, req.user || {}, req.body || {});
    await logAction({
      req,
      user: req.user,
      action: 'version-save-permanent',
      details: `Permanently saved version "${saved.label || saved._id}" in workspace ${draftRef.workspace.trackId || draftRef.workspace._id}`,
      category: 'data',
      module: 'timetable',
      subType: 'version'
    });
    res.json({
      ok: true,
      message: 'Version saved permanently.',
      version: {
        ...(typeof saved.toObject === 'function' ? saved.toObject() : saved),
        isPermanent: true,
        expiresAt: null,
        canDelete: isVersionEditableByCaller(saved, req.user || {})
      }
    });
  } catch (err) {
    if (err && err.statusCode === 404) {
      return res.status(404).json({ error: 'Version not found in this workspace.' });
    }
    if (err && err.statusCode === 403) {
      return res.status(403).json({ error: 'Only the editor who created or edited this version can delete it.', code: err.code || 'VERSION_DELETE_FORBIDDEN' });
    }
    return next(err);
  }
});
router.post('/workspaces/:workspaceId/drafts/:draftId/versions/:versionId/save', authMiddleware, validate(S['POST /workspaces/:workspaceId/drafts/:draftId/versions/:versionId/save']), denySudoAndPrincipal, requireWorkspaceAccess, handleSavePermanentVersion);
router.post('/workspaces/:id/versions/:versionId/save', authMiddleware, validate(S['POST /workspaces/:id/versions/:versionId/save']), denySudoAndPrincipal, requireWorkspaceAccess, handleSavePermanentVersion);

const handleDeleteVersion = asyncHandler(async (req, res, next) => {
  try {
    const draftRef = await resolveDraftRef(req);
    if (!draftRef.workspace) return res.status(404).json({ error: 'Workspace not found' });
    const result = await deleteDraftVersion(draftRef, req.params.versionId, req.user || {});
    await logAction({
      req,
      user: req.user,
      action: 'version-delete',
      details: `Deleted version "${result.label || result.deletedVersionId}" in workspace ${draftRef.workspace.trackId || draftRef.workspace._id}`,
      category: 'data',
      module: 'timetable',
      subType: 'version'
    });
    res.json(result);
  } catch (err) {
    if (err && err.statusCode === 404) {
      return res.status(404).json({ error: 'Version not found in this workspace.' });
    }
    if (err && err.statusCode === 403) {
      return res.status(403).json({ error: 'Only the editor who created or edited this version can delete it.', code: err.code || 'VERSION_DELETE_FORBIDDEN' });
    }
    return next(err);
  }
});
router.delete('/workspaces/:workspaceId/drafts/:draftId/versions/:versionId', authMiddleware, validate(S['DELETE /workspaces/:workspaceId/drafts/:draftId/versions/:versionId']), denySudoAndPrincipal, requireWorkspaceAccess, handleDeleteVersion);
router.delete('/workspaces/:id/versions/:versionId', authMiddleware, validate(S['DELETE /workspaces/:id/versions/:versionId']), denySudoAndPrincipal, requireWorkspaceAccess, handleDeleteVersion);

const handleUndoDraftOp = asyncHandler(async (req, res, next) => {
  try {
    const draftRef = await resolveDraftRef(req);
    if (!draftRef.workspace) return res.status(404).json({ error: 'Workspace not found' });
    if (!(await requireWorkspacePermission(req, res, draftRef.workspace, 'editSlot'))) return;
    const result = await undoDraftOp(draftRef, req.params.seq, req.user);
    res.json(result);
  } catch (err) {
    return next(err);
  }
});
router.post('/workspaces/:workspaceId/drafts/:draftId/ops/:seq/undo', authMiddleware, validate(S['POST /workspaces/:workspaceId/drafts/:draftId/ops/:seq/undo']), denySudoAndPrincipal, handleUndoDraftOp);
router.post('/workspaces/:id/ops/:seq/undo', authMiddleware, validate(S['POST /workspaces/:id/ops/:seq/undo']), denySudoAndPrincipal, handleUndoDraftOp);

// ── Undo / redo from the action log (plan task 1.4) ──
// What the caller can undo or redo on a class, rebuilt from the log (so it survives a reload).
router.get('/workspaces/:id/history', authMiddleware, validate(S['GET /workspaces/:id/history']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const classId = sanitizeToObjectId(req.query.classId);
    if (!classId) return res.status(400).json({ error: 'classId is required' });
    const draftRef = await resolveDraftRef(req);
    const state = await getHistoryState(draftRef, classId, req.user?._id);
    res.json({ ok: true, classId, ...state });
  } catch (err) {
    return next(err);
  }
}));

// Undo / redo the caller's newest step on a class. The result is new, logged actions.
for (const kind of ['undo', 'redo']) {
  router.post(`/workspaces/:id/history/${kind}`, authMiddleware, validate(S[`POST /workspaces/:id/history/${kind}`]), denySudoAndPrincipal, requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
    try {
      const classId = sanitizeToObjectId(req.body?.classId);
      if (!classId) return res.status(400).json({ error: 'classId is required' });
      const draftRef = await resolveDraftRef(req);
      if (draftRef.workspace) {
        if (!(await requireWorkspacePermission(req, res, draftRef.workspace, 'editSlot', { classId }))) return;
      }
      const actor = { _id: req.user?._id, name: req.user?.name };
      const done = await undoOrRedo(kind, draftRef, classId, actor);
      await syncCombinedAfterActions(draftRef, [classId], req.user);
      invalidateEffectiveCache(draftRef.workspaceId);
      const state = await getHistoryState(draftRef, classId, req.user?._id);
      res.json({ ok: true, kind, classId, ...done, ...state });
    } catch (err) {
      const statusCode = err && (err.status || err.statusCode);
      if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
        return res.status(statusCode).json({
          error: statusCode === 409 ? (kind === 'redo' ? 'Nothing to redo.' : 'Nothing to undo.') : 'History operation failed.',
          ...(err.code ? { code: err.code } : {})
        });
      }
      return next(err);
    }
  }));
}

// ── Checkpoints Endpoints (Dev History) ──

router.post('/workspaces/:id/checkpoints', authMiddleware, validate(S['POST /workspaces/:id/checkpoints']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    if (!(await requireWorkspacePermission(req, res, ws, 'structure'))) return;

    const { name, note, kind = 'checkpoint' } = req.body;
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Checkpoint name is required' });
    }

    const { checkpoint, seq: nextSeq } = await createWorkspaceCheckpoint({
      workspaceId: ws._id,
      name,
      note,
      kind,
      author: { _id: req.user._id, name: req.user.name || '' }
    });

    await logAction({
      req,
      user: req.user,
      action: 'checkpoint',
      details: `Created checkpoint #${nextSeq} "${checkpoint.name}" in workspace ${ws.trackId}`,
      category: 'data',
      module: 'timetable',
      subType: 'checkpoint'
    });

    res.json({ ok: true, checkpoint });
  } catch (err) {
    return next(err);
  }
}));

router.get('/workspaces/:id/checkpoints', authMiddleware, validate(S['GET /workspaces/:id/checkpoints']), ttAccess.requireFullTimetableAccess('history'), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const checkpoints = await M.WorkspaceCheckpoint.find({ workspaceId: req.params.id })
      .sort({ seq: -1 })
      .lean();

    res.json({ ok: true, checkpoints });
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/checkpoints/:seq/restore', authMiddleware, validate(S['POST /workspaces/:id/checkpoints/:seq/restore']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    if (!(await requireWorkspacePermission(req, res, ws, 'structure'))) return;

    const targetSeq = parseInt(req.params.seq, 10);
    const targetCp = await M.WorkspaceCheckpoint.findOne({ workspaceId: ws._id, seq: targetSeq }).lean();
    if (!targetCp) return res.status(404).json({ error: `Checkpoint #${targetSeq} not found` });

    const lockCheck = await submitLock.assertDraftsEditable(
      ws._id,
      (targetCp.classes || []).map(c => c.classId).filter(Boolean)
    );
    if (!lockCheck.ok) {
      return res.status(lockCheck.status || 409).json({
        error: lockCheck.error,
        code: lockCheck.code || 'SCR-6',
        classIds: lockCheck.classIds
      });
    }

    // Create a 'restore' checkpoint of current state first (for 1-click Undo)
    const lastCp = await M.WorkspaceCheckpoint.findOne({ workspaceId: ws._id }).sort({ seq: -1 }).select('seq').lean();
    const currentDrafts = await M.WorkspaceClassDraft.find({ workspaceId: ws._id }).lean();

    const backupCp = new M.WorkspaceCheckpoint({
      workspaceId: ws._id,
      seq: (lastCp?.seq || 0) + 1,
      name: `Pre-restore Backup (#${targetSeq})`,
      note: `Automatic snapshot taken before restoring checkpoint #${targetSeq}`,
      kind: 'restore',
      classes: currentDrafts.map(d => ({
        classId: d.classId,
        className: d.className || '',
        grid: d.grid || [],
        stats: { slots: (d.grid || []).length, added: 0, modified: 0, removed: 0 }
      })),
      author: { id: req.user._id, name: req.user.name || '' },
      createdAt: new Date()
    });
    await backupCp.save();

    // Restore class drafts from the target checkpoint
    for (const c of targetCp.classes) {
      await M.WorkspaceClassDraft.findOneAndUpdate(
        { workspaceId: ws._id, classId: c.classId },
        {
          $set: {
            grid: c.grid || [],
            updatedBy: req.user._id,
            updatedByName: req.user.name || '',
            updatedAt: new Date()
          },
          $inc: { revision: 1 }
        }
      );
    }

    ws.lastActivityAt = new Date();
    await ws.save();
    invalidateEffectiveCache(ws._id);

    await logAction({
      req,
      user: req.user,
      action: 'checkpoint-restore',
      details: `Restored workspace ${ws.trackId} to checkpoint #${targetSeq} "${targetCp.name}"`,
      category: 'data',
      module: 'timetable',
      subType: 'checkpoint-restore'
    });

    res.json({
      ok: true,
      restoredSeq: targetSeq,
      draftsCount: targetCp.classes.length
    });
  } catch (err) {
    return next(err);
  }
}));


// ── Compare & Env-Aware Workspace Endpoints ──

router.get('/compare', authMiddleware, validate(S['GET /compare']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const wsId = req.query.workspaceId || req.query.id;
    if (!wsId) {
      return res.status(400).json({ error: 'workspaceId is required for compare' });
    }

    const ws = req.workspace || await M.TimetableWorkspace.findOne({
      $or: [
        ...(mongoose.isValidObjectId(wsId) ? [{ _id: wsId }] : []),
        { trackId: wsId }
      ]
    }).lean();

    if (!ws) {
      return res.status(404).json({ error: 'Workspace not found' });
    }

    let targetClassIds = [];
    if (req.query.classId) {
      targetClassIds = [sanitizeToObjectId(req.query.classId)].filter(Boolean);
    } else if (req.query.classIds) {
      targetClassIds = String(req.query.classIds)
        .split(',')
        .map(id => sanitizeToObjectId(id.trim()))
        .filter(Boolean);
    } else {
      targetClassIds = (ws.classes || []).map(c => c.classId).filter(Boolean);
    }

    if (targetClassIds.length === 0 && ws.deptId) {
      const deptClasses = await M.Class.find({ deptId: ws.deptId }).select('_id').lean();
      targetClassIds = deptClasses.map(c => c._id);
    }

    const prodList = await getEffective({ env: 'production', deptId: ws.deptId, classIds: targetClassIds });
    const wsList = await getEffective({ env: 'development', workspaceId: ws._id, deptId: ws.deptId, classIds: targetClassIds });

    const prodMap = new Map((prodList || []).map(e => [String(e.classId), e]));
    const wsMap = new Map((wsList || []).map(e => [String(e.classId), e]));

    const perClass = [];
    const prodAllSlots = [];
    const wsAllSlots = [];

    for (const cid of targetClassIds) {
      const cidStr = String(cid);
      const prodEntry = prodMap.get(cidStr) || { slots: {}, className: '', headTrackId: '', headSeq: 0 };
      const wsEntry = wsMap.get(cidStr) || { slots: {}, className: '', headTrackId: '', headSeq: 0 };
      const draft = (ws.classes || []).find(c => String(c.classId) === cidStr);

      const prodG = slotsToGrid(prodEntry.slots || {});
      const wsG = slotsToGrid(wsEntry.slots || {});
      const diff = diffGrids(prodG, wsG);

      const className = wsEntry.className || prodEntry.className || draft?.className || 'Class';
      const isStale = Boolean(draft?.isStale || (draft?.baseTrackId && prodEntry.headTrackId && draft.baseTrackId !== prodEntry.headTrackId));

      perClass.push({
        classId: cidStr,
        className,
        base: {
          trackId: draft?.baseTrackId || prodEntry.headTrackId || '',
          seq: draft?.baseSeq || prodEntry.headSeq || 0
        },
        stale: isStale,
        added: diff.added,
        modified: diff.modified,
        removed: diff.removed,
        unchanged: diff.unchangedCount,
        stats: {
          added: diff.added.length,
          modified: diff.modified.length,
          removed: diff.removed.length
        }
      });

      prodG.forEach(s => {
        if (!s) return;
        prodAllSlots.push({ ...s, classId: cidStr, className });
      });
      wsG.forEach(s => {
        if (!s) return;
        wsAllSlots.push({ ...s, classId: cidStr, className });
      });
    }

    // ── Teachers Workload & Clashes Delta ──
    const teacherMap = new Map();

    prodAllSlots.forEach(s => {
      const teacherName = String(s.teacher || s.teacherName || '').trim();
      if (!teacherName || teacherName === 'Unassigned' || teacherName === 'TBA') return;
      const key = s.teacherId ? 'id:' + s.teacherId : 'name:' + teacherName.toLowerCase();
      if (!teacherMap.has(key)) {
        teacherMap.set(key, {
          teacherId: s.teacherId ? String(s.teacherId) : null,
          name: teacherName,
          prodTheory: 0,
          prodLab: 0,
          wsTheory: 0,
          wsLab: 0,
          prodPeriods: new Map(),
          wsPeriods: new Map()
        });
      }
      const t = teacherMap.get(key);
      const span = Number(s.span || 1);
      const isLab = Boolean(s.isLab || s.type === 'Lab');
      if (isLab) t.prodLab += span;
      else t.prodTheory += span;

      const pNum = typeof s.period === 'number' ? s.period : (parseInt(String(s.period || '1').replace(/\D/g, ''), 10) || 1);
      for (let offset = 0; offset < span; offset++) {
        const periodKey = s.day + '_' + (pNum + offset);
        const existing = t.prodPeriods.get(periodKey) || [];
        existing.push({ classId: s.classId, className: s.className });
        t.prodPeriods.set(periodKey, existing);
      }
    });

    wsAllSlots.forEach(s => {
      const teacherName = String(s.teacher || s.teacherName || '').trim();
      if (!teacherName || teacherName === 'Unassigned' || teacherName === 'TBA') return;
      const key = s.teacherId ? 'id:' + s.teacherId : 'name:' + teacherName.toLowerCase();
      if (!teacherMap.has(key)) {
        teacherMap.set(key, {
          teacherId: s.teacherId ? String(s.teacherId) : null,
          name: teacherName,
          prodTheory: 0,
          prodLab: 0,
          wsTheory: 0,
          wsLab: 0,
          prodPeriods: new Map(),
          wsPeriods: new Map()
        });
      }
      const t = teacherMap.get(key);
      const span = Number(s.span || 1);
      const isLab = Boolean(s.isLab || s.type === 'Lab');
      if (isLab) t.wsLab += span;
      else t.wsTheory += span;

      const pNum = typeof s.period === 'number' ? s.period : (parseInt(String(s.period || '1').replace(/\D/g, ''), 10) || 1);
      for (let offset = 0; offset < span; offset++) {
        const periodKey = s.day + '_' + (pNum + offset);
        const existing = t.wsPeriods.get(periodKey) || [];
        existing.push({ classId: s.classId, className: s.className });
        t.wsPeriods.set(periodKey, existing);
      }
    });

    const teachers = Array.from(teacherMap.values()).map(t => {
      const prodTotal = t.prodTheory + t.prodLab;
      const wsTotal = t.wsTheory + t.wsLab;
      const deltaHours = wsTotal - prodTotal;

      let newClashes = 0;
      for (const [periodKey, list] of t.wsPeriods.entries()) {
        if (list.length > 1) {
          const prodList = t.prodPeriods.get(periodKey) || [];
          if (prodList.length <= 1) {
            newClashes += 1;
          }
        }
      }

      return {
        teacherId: t.teacherId,
        name: t.name,
        prodTheory: t.prodTheory,
        prodLab: t.prodLab,
        wsTheory: t.wsTheory,
        wsLab: t.wsLab,
        deltaHours,
        newClashes
      };
    }).sort((a, b) => a.name.localeCompare(b.name));

    // ── Rooms Occupancy & Deltas ──
    const roomMap = new Map();

    prodAllSlots.forEach(s => {
      const roomName = String(s.room || s.hallNo || '').trim();
      if (!roomName) return;
      const key = roomName.toLowerCase();
      if (!roomMap.has(key)) {
        roomMap.set(key, {
          room: roomName,
          prodOccupied: 0,
          wsOccupied: 0,
          prodSlots: new Map(),
          wsSlots: new Map()
        });
      }
      const r = roomMap.get(key);
      const span = Number(s.span || 1);
      r.prodOccupied += span;
      const pNum = typeof s.period === 'number' ? s.period : (parseInt(String(s.period || '1').replace(/\D/g, ''), 10) || 1);
      for (let offset = 0; offset < span; offset++) {
        r.prodSlots.set(s.day + '_' + (pNum + offset), {
          day: s.day,
          period: pNum + offset,
          className: s.className,
          subject: s.subject || s.subjectName || ''
        });
      }
    });

    wsAllSlots.forEach(s => {
      const roomName = String(s.room || s.hallNo || '').trim();
      if (!roomName) return;
      const key = roomName.toLowerCase();
      if (!roomMap.has(key)) {
        roomMap.set(key, {
          room: roomName,
          prodOccupied: 0,
          wsOccupied: 0,
          prodSlots: new Map(),
          wsSlots: new Map()
        });
      }
      const r = roomMap.get(key);
      const span = Number(s.span || 1);
      r.wsOccupied += span;
      const pNum = typeof s.period === 'number' ? s.period : (parseInt(String(s.period || '1').replace(/\D/g, ''), 10) || 1);
      for (let offset = 0; offset < span; offset++) {
        r.wsSlots.set(s.day + '_' + (pNum + offset), {
          day: s.day,
          period: pNum + offset,
          className: s.className,
          subject: s.subject || s.subjectName || ''
        });
      }
    });

    const rooms = Array.from(roomMap.values()).map(r => {
      const delta = r.wsOccupied - r.prodOccupied;
      const taken = [];
      const freed = [];

      for (const [periodKey, slot] of r.wsSlots.entries()) {
        if (!r.prodSlots.has(periodKey)) {
          taken.push(slot);
        }
      }

      for (const [periodKey, slot] of r.prodSlots.entries()) {
        if (!r.wsSlots.has(periodKey)) {
          freed.push(slot);
        }
      }

      return {
        room: r.room,
        prodOccupied: r.prodOccupied,
        wsOccupied: r.wsOccupied,
        delta,
        taken,
        freed
      };
    }).sort((a, b) => a.room.localeCompare(b.room));

    // ── Free Slots (Rooms & Teachers) ──
    const freeRooms = rooms.map(r => ({
      room: r.room,
      nowFree: r.freed.map(f => ({ day: f.day, period: f.period })),
      nowTaken: r.taken.map(t => ({ day: t.day, period: t.period }))
    })).filter(r => r.nowFree.length > 0 || r.nowTaken.length > 0);

    const freeTeachers = Array.from(teacherMap.values()).map(t => {
      const nowFree = [];
      const nowTaken = [];

      for (const [periodKey, list] of t.prodPeriods.entries()) {
        if (!t.wsPeriods.has(periodKey)) {
          const parts = periodKey.split('_');
          nowFree.push({ day: parts[0], period: parseInt(parts[1], 10) || 1 });
        }
      }

      for (const [periodKey, list] of t.wsPeriods.entries()) {
        if (!t.prodPeriods.has(periodKey)) {
          const parts = periodKey.split('_');
          nowTaken.push({ day: parts[0], period: parseInt(parts[1], 10) || 1 });
        }
      }

      return {
        name: t.name,
        teacherId: t.teacherId,
        nowFree,
        nowTaken
      };
    }).filter(t => t.nowFree.length > 0 || t.nowTaken.length > 0);

    res.json({
      ok: true,
      workspace: {
        id: ws._id,
        trackId: ws.trackId,
        name: ws.name
      },
      perClass,
      teachers,
      rooms,
      freeSlots: {
        rooms: freeRooms,
        teachers: freeTeachers
      }
    });
  } catch (err) {
    return next(err);
  }
}));

// ── GET /slot-source (Workspace-aware) ──
router.get('/slot-source', authMiddleware, validate(S['GET /slot-source']), useDefaultDevWorkspace, requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  const wsId = req.query.workspaceId || req.body?.workspaceId;
  const env = sanitizeToString(req.query.env || 'production').toLowerCase();

  if (!wsId && env !== 'development') {
    return next();
  }

  try {
    const deptId = req.query.deptId ? sanitizeToObjectId(req.query.deptId) : (req.workspace?.deptId || null);
    const classId = req.query.classId ? sanitizeToObjectId(req.query.classId) : null;
    const targetWsId = req.workspace?._id || wsId;

    // Development with no workspace in the caller's department: a copy of Production. Never the
    // SemesterTemplate store (ENV-1).
    const effective = await getEffective({
      env: targetWsId ? 'development' : 'production',
      workspaceId: targetWsId ? (req.workspace?.trackId || targetWsId) : undefined,
      deptId,
      classIds: classId ? [classId] : undefined
    });

    const perm = req.workspacePerm || null;
    const allowedClassIds = perm?.capabilities?.allowedClassIds || [];
    let filteredEffective = effective || [];
    if (!perm?.capabilities?.isCoordinator && !perm?.capabilities?.isSudoAdmin && !perm?.capabilities?.isPrincipal && allowedClassIds.length > 0) {
      filteredEffective = filteredEffective.filter(entry => allowedClassIds.includes(String(entry.classId)));
    }

    const data = filteredEffective.map(entry => ({
      classId: entry.classId,
      className: entry.className,
      deptId: entry.deptId,
      deptName: entry.deptName,
      slots: entry.slots,
      _source: entry._source === 'workspace' ? 'development' : (entry._source || 'production'),
      headTrackId: entry.headTrackId,
      headSeq: entry.headSeq,
      revision: entry.revision,
      isStale: entry.isStale,
      workspaceId: entry._workspaceId
    }));

    res.json({
      ok: true,
      env: 'development',
      workspaceId: targetWsId ? (req.workspace?.trackId || targetWsId) : null,
      workspaceDbId: req.workspace ? String(req.workspace._id) : null,
      capabilities: perm?.capabilities || null,
      count: data.length,
      data
    });
  } catch (err) {
    return next(err);
  }
}));

// ── GET /section/:classId (Workspace-aware) ──
router.get('/section/:classId', authMiddleware, validate(S['GET /section/:classId']), useDefaultDevWorkspace, requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  const wsId = req.query.workspaceId;
  const env = sanitizeToString(req.query.env || 'production').toLowerCase();
  if (!wsId && env !== 'development') return next();

  try {
    const classId = sanitizeToObjectId(req.params.classId);
    if (!classId) return res.status(400).json({ error: 'Invalid classId' });
    const targetWsId = req.workspace?._id || wsId;

    // Development read: the workspace draft when the class has one, otherwise a copy of its
    // Production (getEffective falls through). No workspace at all: Production copy. Never a
    // SemesterTemplate (ENV-1).
    const effective = await getEffective({
      env: targetWsId ? 'development' : 'production',
      workspaceId: targetWsId ? (req.workspace?.trackId || targetWsId) : undefined,
      classIds: [classId],
      showUntouched: true
    });

    const entry = (effective || []).find(e => String(e.classId) === String(classId));
    if (!entry) {
      if (!targetWsId) {
        // Registered class with no Production timetable yet, and no workspace to hold a draft.
        const cls = await M.Class.findById(classId).lean();
        return res.json({
          ok: true,
          classId,
          className: cls?.name || '',
          deptId: cls?.deptId || null,
          deptName: cls?.deptName || '',
          slots: {},
          _source: 'production',
          workspaceDbId: null
        });
      }
      return res.status(404).json({ error: 'Class timetable not found in workspace' });
    }

    res.json({
      ok: true,
      classId: entry.classId,
      className: entry.className,
      deptId: entry.deptId,
      deptName: entry.deptName,
      slots: entry.slots,
      _source: entry._source === 'workspace' ? 'development' : (entry._source || 'production'),
      headTrackId: entry.headTrackId,
      headSeq: entry.headSeq,
      revision: entry.revision,
      baseTrackId: entry.baseTrackId,
      draftTrackId: entry.draftTrackId || null,
      slotRevs: entry.slotRevs || {},
      draftState: entry._state,
      _templateStatus: entry._state === 'submitted' ? 'pending_approval' : (entry._state === 'approved' ? 'approved' : null),
      isStale: entry.isStale,
      workspaceId: req.workspace ? req.workspace.trackId : null,
      workspaceName: req.workspace ? (req.workspace.name || '') : null,
      workspaceDbId: req.workspace ? String(req.workspace._id) : null,
      isAutogenOnly: Boolean(req.workspace?.isAutogenOnly),
      isDefault: Boolean(req.workspace?.isDefault),
      autogenMeta: req.workspace?.autogenMeta || null,
      draftAllocations: Array.isArray(req.workspace?.draftAllocations)
        ? req.workspace.draftAllocations.filter(a => a && String(a.classId) === String(classId))
        : [],
      capabilities: req.workspacePerm?.capabilities || null
    });
  } catch (err) {
    return next(err);
  }
}));

// ── GET /faculty-schedule (Canonical getEffective-powered, F17) ──
router.get('/faculty-schedule', (req, res, next) => {
  const wsId = req.query.workspaceId;
  const env = String(req.query.env || (wsId ? 'development' : 'production')).toLowerCase();
  if (!wsId && env !== 'development') return next('route');
  return next();
}, authMiddleware, validate(S['GET /faculty-schedule']), useDefaultDevWorkspace, requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  const wsId = req.query.workspaceId;
  const env = sanitizeToString(req.query.env || (wsId ? 'development' : 'production')).toLowerCase();

  try {
    const { teacherName } = req.query;
    if (!teacherName) return res.status(400).json({ error: 'teacherName is required' });

    const regex = new RegExp('^' + escapeRegex(teacherName) + '$', 'i');
    const deptId = req.query.deptId ? sanitizeToObjectId(req.query.deptId) : (req.workspace?.deptId || null);
    const targetWsId = req.workspace?._id || wsId;

    const effective = await getEffective({
      env,
      workspaceId: targetWsId ? (req.workspace?.trackId || targetWsId) : undefined,
      deptId
    });

    const facultySlots = [];
    for (const entry of (effective || [])) {
      const clsName = entry.className || 'General';
      const slots = entry.slots || {};
      Object.values(slots).forEach(slot => {
        if (slot && slot.teacher && regex.test(slot.teacher.trim())) {
          facultySlots.push({
            ...slot,
            section: clsName,
            classId: entry.classId,
            _source: entry._source === 'workspace' ? 'development' : (entry._source || env)
          });
        }
      });
    }

    let delta = null;
    if (env === 'development' && (req.query.delta === 'true' || req.query.delta === true || req.query.vsProduction === 'true' || req.query.vsProduction === true)) {
      const prodEffective = await getEffective({
        env: 'production',
        deptId
      });
      const prodSlots = [];
      for (const entry of (prodEffective || [])) {
        const clsName = entry.className || 'General';
        Object.values(entry.slots || {}).forEach(slot => {
          if (slot && slot.teacher && regex.test(slot.teacher.trim())) {
            prodSlots.push({ ...slot, section: clsName, classId: entry.classId });
          }
        });
      }
      delta = {
        prodSlotsCount: prodSlots.length,
        wsSlotsCount: facultySlots.length,
        diffCount: facultySlots.length - prodSlots.length
      };
    }

    res.json({
      ok: true,
      teacherName,
      env,
      workspaceId: env === 'development' ? (req.workspace?.trackId || targetWsId) : undefined,
      slots: facultySlots,
      ...(delta ? { delta } : {})
    });
  } catch (err) {
    return next(err);
  }
}));

// ── GET /free-room-slots (Workspace-aware, clock-time Set 1/Set 2 + ENV-8) ──
router.get('/free-room-slots', authMiddleware, validate(S['GET /free-room-slots']), useDefaultDevWorkspace, requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  const wsId = req.query.workspaceId;
  const devEnv = sanitizeToString(req.query.env || 'production').toLowerCase() === 'development';
  if (!wsId && !devEnv) return next();

  try {
    const { roomName, timingSetCode, span } = req.query;
    const explicitDeptId = req.query.deptId ? sanitizeToObjectId(req.query.deptId) : null;
    const deptId = explicitDeptId || req.workspace?.deptId || null;
    const targetWsId = req.workspace?._id || wsId;
    const { findFreeRoomSlotsByClock } = require('../services/freeRoomsClock');

    const result = await findFreeRoomSlotsByClock({
      env: targetWsId ? 'development' : 'production',
      workspaceId: wsId || (req.workspace?.trackId || targetWsId || null),
      deptId,
      roomName,
      timingSetCode,
      span
    }, {
      loadSlotSource: async () => {
        const effective = await getEffective({
          env: targetWsId ? 'development' : 'production',
          workspaceId: targetWsId ? (req.workspace?.trackId || targetWsId) : undefined,
          deptId
        });
        const list = (effective || []).map(entry => ({
          ...entry,
          _source: entry.source === 'workspace' ? 'development' : 'production'
        }));
        if (!explicitDeptId) {
          const coveredIds = new Set(list.map(e => String(e.classId || '')).filter(Boolean));
          const allProd = await M.SectionTimetable.find({}).lean();
          for (const d of (allProd || [])) {
            if (!d || coveredIds.has(String(d.classId))) continue;
            list.push({ ...d, _source: 'production' });
          }
        }
        return list;
      }
    });

    res.json(result);
  } catch (err) {
    return next(err);
  }
}));

// ── GET /dashboard-cockpit (Workspace-aware) ──
router.get('/dashboard-cockpit', authMiddleware, validate(S['GET /dashboard-cockpit']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  if (req.workspaceShare) {
    return res.status(403).json({ error: 'Manager access required for cockpit' });
  }
  const env = sanitizeToString(req.query.env || 'production').toLowerCase();
  const wsId = req.query.workspaceId;

  if (env !== 'development' && !wsId) {
    return next();
  }

  try {
    const ws = req.workspace || (wsId ? await M.TimetableWorkspace.findOne({
      $or: [
        ...(mongoose.isValidObjectId(wsId) ? [{ _id: wsId }] : []),
        { trackId: wsId }
      ]
    }).lean() : null);

    if (!ws) {
      return next();
    }

    const totalDeptClasses = await M.Class.countDocuments(ws.deptId ? { deptId: ws.deptId } : {});
    const classesDraftedCount = (ws.classes || []).length;
    const classesDraftedPct = Math.round((classesDraftedCount / Math.max(1, totalDeptClasses)) * 100);

    const staleCount = (ws.classes || []).filter(c => c.isStale).length;

    let addedCount = 0;
    let modifiedCount = 0;
    let removedCount = 0;
    const teacherLoadMap = new Map();

    const classIds = (ws.classes || []).map(c => c.classId);
    const prodEffective = await getEffective({ env: 'production', deptId: ws.deptId, classIds });
    const wsEffective = await getEffective({ env: 'development', workspaceId: ws._id, deptId: ws.deptId, classIds });

    const prodMap = new Map((prodEffective || []).map(e => [String(e.classId), e]));
    const wsMap = new Map((wsEffective || []).map(e => [String(e.classId), e]));

    for (const cid of classIds) {
      const prodG = slotsToGrid(prodMap.get(String(cid))?.slots || {});
      const wsG = slotsToGrid(wsMap.get(String(cid))?.slots || {});
      const diff = diffGrids(prodG, wsG);
      addedCount += diff.added.length;
      modifiedCount += diff.modified.length;
      removedCount += diff.removed.length;

      wsG.forEach(s => {
        if (!s || !s.teacher) return;
        const key = s.teacher.trim();
        const cur = teacherLoadMap.get(key) || { name: key, theory: 0, lab: 0, total: 0 };
        const span = Number(s.span || 1);
        if (s.isLab) cur.lab += span;
        else cur.theory += span;
        cur.total += span;
        teacherLoadMap.set(key, cur);
      });
    }

    const teacherLoadHeat = Array.from(teacherLoadMap.values()).sort((a, b) => b.total - a.total);

    res.json({
      ok: true,
      data: {
        env: 'development',
        workspace: {
          id: ws._id,
          trackId: ws.trackId,
          name: ws.name
        },
        kpis: {
          classesDraftedPct,
          classesDraftedCount,
          totalDeptClasses,
          staleCount,
          pendingVsProduction: {
            added: addedCount,
            modified: modifiedCount,
            removed: removedCount
          }
        },
        teacherLoadHeat,
        conflicts: [],
        disruptions: {
          disabledInWorkspace: true,
          message: 'Live disruptions are production-only',
          cancelledCount: 0,
          substitutedCount: 0,
          roomChangedCount: 0,
          uncoveredCount: 0,
          slotsAtRiskCount: 0,
          uncoveredSlots: []
        },
        liveGrid: {
          disabledInWorkspace: true,
          message: 'Live timetable grid is production-only',
          classes: []
        },
        absentCoverage: {
          disabledInWorkspace: true,
          message: 'Absent faculty coverage is production-only'
        },
        unmarkedAlerts: {
          disabledInWorkspace: true,
          message: 'Attendance submission alerts are production-only'
        },
        roomsMap: {
          disabledInWorkspace: true,
          message: 'Room live telemetry is production-only',
          freeNow: [],
          occupiedNow: [],
          maintenance: []
        },
        smartBoardErrors: {
          disabledInWorkspace: true,
          message: 'SmartBoard telemetry is production-only'
        },
        eventTicker: []
      }
    });
  } catch (err) {
    return next(err);
  }
}));

// ── POST /check-conflicts (Workspace-aware with Conflict Engine v2) ──
router.post('/check-conflicts', authMiddleware, validate(S['POST /check-conflicts']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  const wsId = req.body?.workspaceId || req.query.workspaceId;
  if (!wsId) return next();

  try {
    const { slots, classId } = req.body;
    const targetWsId = wsId || req.workspace?._id;

    const ws = req.workspace || await M.TimetableWorkspace.findOne({
      $or: [
        ...(mongoose.isValidObjectId(targetWsId) ? [{ _id: targetWsId }] : []),
        { trackId: targetWsId }
      ]
    }).lean();

    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    let conflicts = [];
    let rules = null;
    try {
      const checkSlots = Array.isArray(slots) ? slots : [];
      const both = await ttChecks.checkConflicts({ slots: checkSlots, classId, workspaceId: ws._id, env: 'development' });
      const submit = await ttChecks.checkConflicts({ slots: checkSlots, classId, workspaceId: ws._id, env: 'production' });
      const mark = list => (list || []).map(f => ({
        id: f.id,
        level: f.level,
        when: f.when,
        message: f.message,
        slot: f.slot ? { day: f.slot.day, period: f.slot.period } : null,
        details: f.details ? { day: f.details.day, subjectId: f.details.subjectId, teacherId: f.details.teacherId } : null
      }));
      rules = {
        blockingNow: mark(both.conflicts),
        toFinish: mark((submit.conflicts || []).filter(f => f.when === 'submit')),
        preferences: mark(both.preferences),
        warnings: mark([...(both.warnings || []), ...(submit.warnings || []).filter(f => f.when === 'submit')])
      };

      // Compatibility mapping for clients and tests expecting kind / type / teacher
      conflicts = (both.conflicts || []).map(f => {
        const teacherName = f.details?.teacher || f.details?.teacherName || f.slot?.teacher || (typeof f.message === 'string' && f.message.split(':')[0]) || '';
        const roomName = f.details?.room || f.details?.roomName || f.slot?.room || '';
        return {
          ...f,
          code: f.id,
          kind: f.id?.startsWith('STF') ? 'faculty' : (f.id?.startsWith('HALL') ? 'room' : (f.kind || 'rule')),
          type: f.id?.startsWith('STF') ? 'teacher' : (f.id?.startsWith('HALL') ? 'room' : (f.type || 'rule')),
          teacher: teacherName,
          teacherName: teacherName,
          room: roomName,
          roomName: roomName
        };
      });
    } catch (ruleErr) {
      console.error('[ttChecks:checkConflicts] rule check did not run:', ruleErr && ruleErr.stack || ruleErr);
    }

    res.json({
      ok: true,
      conflicts,
      valid: conflicts.length === 0,
      rules
    });
  } catch (err) {
    return next(err);
  }
}));

// ── GET /exports/:type (Workspace-aware) ──
router.get('/exports/:type', authMiddleware, validate(S['GET /exports/:type']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  if (req.workspaceShare) {
    return res.status(403).json({ error: 'Manager access required for exports' });
  }
  const wsId = req.query.workspaceId;
  if (!wsId) return next();

  try {
    const { type } = req.params;
    const { classId } = req.query;
    const ws = req.workspace || await M.TimetableWorkspace.findOne({
      $or: [
        ...(mongoose.isValidObjectId(wsId) ? [{ _id: wsId }] : []),
        { trackId: wsId }
      ]
    }).lean();

    if (!ws) return res.status(404).json({ error: 'Workspace not found' });

    const effective = await getEffective({
      env: 'development',
      workspaceId: ws._id,
      deptId: ws.deptId,
      classIds: classId ? [sanitizeToObjectId(classId)] : undefined
    });

    let rows = [];
    if (type === 'workload') {
      const map = new Map();
      for (const entry of (effective || [])) {
        const grid = slotsToGrid(entry.slots || {});
        grid.forEach(slot => {
          if (!slot || !slot.teacher) return;
          const current = map.get(slot.teacher) || { teacher: slot.teacher, theory: 0, lab: 0, total: 0 };
          const span = Number(slot.span || 1);
          if (slot.isLab) current.lab += span;
          else current.theory += span;
          current.total += span;
          map.set(slot.teacher, current);
        });
      }
      rows = Array.from(map.values());
    } else if (type === 'rooms') {
      const map = new Map();
      for (const entry of (effective || [])) {
        const grid = slotsToGrid(entry.slots || {});
        grid.forEach(slot => {
          if (!slot || !slot.room) return;
          const current = map.get(slot.room) || { room: slot.room, count: 0, classes: new Set() };
          current.count += Number(slot.span || 1);
          if (entry.classId) current.classes.add(String(entry.classId));
          map.set(slot.room, current);
        });
      }
      rows = Array.from(map.values()).map(r => ({ ...r, classes: Array.from(r.classes) }));
    } else {
      for (const entry of (effective || [])) {
        const grid = slotsToGrid(entry.slots || {});
        grid.forEach(slot => {
          if (!slot) return;
          rows.push({
            class: entry.className || 'Class',
            classId: entry.classId,
            day: slot.day,
            period: slot.period,
            span: slot.span || 1,
            subject: slot.subject,
            teacher: slot.teacher,
            room: slot.room,
            isLab: slot.isLab || false,
            combinedWith: slot.combinedWith || [],
            source: entry.source === 'workspace' ? 'development' : 'production'
          });
        });
      }
    }

    res.json({
      ok: true,
      data: {
        type,
        env: 'development',
        watermark: 'WORKSPACE: ' + ws.name + ' (' + ws.trackId + ')',
        effectiveDate: ws.effectiveDate || null,
        effectiveDateKey: ws.effectiveDateKey || todayIST(),
        sourcesSummary: {
          totalClasses: (effective || []).length,
          developmentDrafts: (effective || []).filter(s => s._source === 'development').length,
          productionFallbacks: (effective || []).filter(s => s._source === 'production').length
        },
        generatedAt: new Date().toISOString(),
        count: rows.length,
        rows
      }
    });
  } catch (err) {
    return next(err);
  }
}));


// =========================================================================

// =========================================================================

// GET /workspaces/by-code/:code (Public address resolution)
router.get('/workspaces/by-code/:code', authMiddleware, validate(S['GET /workspaces/by-code/:code']), asyncHandler(async (req, res, next) => {
  try {
    const code = String(req.params.code || '').trim().toLowerCase();
    if (!code || code.length !== 10) {
      return res.status(404).json({ error: 'Invalid share link code' });
    }

    let link = await M.WorkspaceLink.findOne({ code, enabled: true });
    if (!link) {
      const links = await M.WorkspaceLink.find({ enabled: true }).lean();
      for (const l of links) {
        if (!l.workspaceId) continue;
        const comp = generateLinkCode(l.workspaceId, l.epoch || 0);
        if (comp.toLowerCase() === code) {
          link = l;
          break;
        }
      }
    }

    if (!link) {
      return res.status(404).json({ error: 'Share link not found or disabled' });
    }

    if (link.expiresAt && new Date(link.expiresAt) < new Date()) {
      return res.status(404).json({ error: 'Share link has expired' });
    }

    const ws = await M.TimetableWorkspace.findById(link.workspaceId).lean();
    if (!ws) {
      return res.status(404).json({ error: 'Workspace not found' });
    }

    const caller = await resolveCallerContext(req).catch(() => null);
    const isCoord = await ttAccess.isCoordinatorForDept(ws.deptId, req.user, caller);
    if (isCoord) {
      return res.json({
        ok: true,
        accessGranted: true,
        level: 'coordinator',
        workspace: { _id: ws._id, name: ws.name, trackId: ws.trackId },
        draftId: link.draftId || null
      });
    }

    if (req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Students do not have timetable workspace access (Rule VIEW-2)', code: 'VIEW-2' });
    }

    // Two-Tier Authorization Engine (N13, C7)
    if (link.level === 'editor' || link.requireApproval === true) {
      const existingShare = await M.WorkspaceShare.findOne({
        workspaceId: ws._id,
        userId: req.user._id,
        status: 'active'
      }).lean();

      if (existingShare && !ttAccess.isShareExpired(existingShare) && (existingShare.level === 'editor' || existingShare.level === 'edit')) {
        return res.json({
          ok: true,
          accessGranted: true,
          level: existingShare.level,
          workspace: { _id: ws._id, name: ws.name, trackId: ws.trackId },
          draftId: link.draftId || null
        });
      }

      let accessReq = await M.WorkspaceAccessRequest.findOne({
        workspaceId: ws._id,
        requesterId: req.user._id,
        status: 'pending'
      });

      if (!accessReq) {
        const defaultLinkExpiry = link.expiresAt && new Date(link.expiresAt) > new Date()
          ? new Date(Math.min(new Date(link.expiresAt).getTime(), Date.now() + ttAccess.NINETY_DAYS_MS))
          : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
        accessReq = await M.WorkspaceAccessRequest.create({
          workspaceId: ws._id,
          draftId: link.draftId || null,
          requesterId: req.user._id,
          requesterName: req.user.name || 'Staff Member',
          requestedLevel: 'editor',
          expiresAt: defaultLinkExpiry,
          endsAt: defaultLinkExpiry,
          via: 'link',
          status: 'pending'
        });

        if (ws.ownerId && M.Notification) {
          await sendNotice('tt.access_request', {
            type: 'request',
            priority: 'High',
            from: req.user.name || 'Staff Member',
            toTeacherId: ws.ownerId,
            message: `${req.user.name || 'Staff Member'} requested Editor access to workspace "${ws.name}" via share link.`,
            status: 'Delivered',
            dedupeKey: `access-req:${ws._id}:${req.user._id}`
          }, { reason: 'chosen' }).catch(err => console.warn('[notify] failed', 'request', err.name));
        }
      }

      return res.json({
        ok: true,
        accessGranted: false,
        status: 'pending',
        requestId: accessReq._id,
        message: 'Editor access request submitted for owner approval',
        workspace: { _id: ws._id, name: ws.name, trackId: ws.trackId }
      });
    }

    // Viewer or Commenter link: grants immediate access bounded within 90 days (Rule SHR-4)
    const linkShareExpiry = link.expiresAt && new Date(link.expiresAt) > new Date()
      ? new Date(Math.min(new Date(link.expiresAt).getTime(), Date.now() + ttAccess.NINETY_DAYS_MS))
      : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    let share = await M.WorkspaceShare.findOne({
      workspaceId: ws._id,
      userId: req.user._id,
      scope: link.scope,
      draftId: link.draftId || null
    });

    if (!share) {
      share = await M.WorkspaceShare.create({
        workspaceId: ws._id,
        scope: link.scope,
        draftId: link.draftId || null,
        userId: req.user._id,
        userName: req.user.name || '',
        userDeptId: req.user.deptId || null,
        level: link.level,
        editorMode: 'full',
        kind: 'manual',
        source: 'link',
        status: 'active',
        expiresAt: linkShareExpiry,
        endsAt: linkShareExpiry
      });
    } else if (share.status !== 'active' || ttAccess.isShareExpired(share)) {
      share.status = 'active';
      share.level = link.level;
      share.expiresAt = linkShareExpiry;
      share.endsAt = linkShareExpiry;
      await share.save();
    }

    return res.json({
      ok: true,
      accessGranted: true,
      level: link.level,
      workspace: { _id: ws._id, name: ws.name, trackId: ws.trackId },
      draftId: link.draftId || null
    });
  } catch (err) {
    return next(err);
  }
}));

// Link Management: GET, PUT, POST reset
router.get('/workspaces/:id/link', authMiddleware, validate(S['GET /workspaces/:id/link']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const ws = req.workspace;
    let link = await M.WorkspaceLink.findOne({ workspaceId: ws._id, scope: 'workspace' });
    if (!link) {
      const code = generateLinkCode(ws.trackId, 0);
      link = await M.WorkspaceLink.create({
        workspaceId: ws._id,
        scope: 'workspace',
        level: 'viewer',
        enabled: false,
        epoch: 0,
        code,
        createdBy: req.user._id
      });
    } else if (!link.code) {
      link.code = generateLinkCode(ws.trackId, link.epoch || 0);
      await link.save();
    }

    res.json({
      ok: true,
      link: {
        enabled: link.enabled,
        level: link.level,
        epoch: link.epoch,
        code: link.code,
        requireApproval: link.requireApproval,
        expiresAt: link.expiresAt,
        url: `/timetable/by-code/${link.code}`
      }
    });
  } catch (err) {
    return next(err);
  }
}));

router.put('/workspaces/:id/link', authMiddleware, validate(S['PUT /workspaces/:id/link']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    if (!(await requireWorkspacePermission(req, res, ws, 'share'))) return;

    const { enabled, level = 'viewer', expiresAt = null, endsAt = null } = req.body;
    const rawLinkExpiry = expiresAt || endsAt;
    let validatedExpiry = null;
    if (rawLinkExpiry) {
      const expCheck = validateShareEndDate(rawLinkExpiry);
      if (!expCheck.ok) {
        return res.status(400).json({ error: expCheck.error, code: expCheck.code, details: { field: 'expiresAt' } });
      }
      validatedExpiry = expCheck.date;
    }

    let link = await M.WorkspaceLink.findOne({ workspaceId: ws._id, scope: 'workspace' });
    if (!link) {
      link = new M.WorkspaceLink({
        workspaceId: ws._id,
        scope: 'workspace',
        epoch: 0,
        createdBy: req.user._id
      });
    }

    if (typeof enabled === 'boolean') link.enabled = enabled;
    if (['viewer', 'commenter', 'editor'].includes(level)) link.level = level;
    // Invariant: Editor level ALWAYS enforces requireApproval = true
    link.requireApproval = (link.level === 'editor');
    if (validatedExpiry) link.expiresAt = validatedExpiry;
    link.code = generateLinkCode(ws.trackId, link.epoch || 0);
    await link.save();

    res.json({ ok: true, link, code: link.code });
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/link/reset', authMiddleware, validate(S['POST /workspaces/:id/link/reset']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    if (!(await requireWorkspacePermission(req, res, ws, 'share'))) return;

    let link = await M.WorkspaceLink.findOne({ workspaceId: ws._id, scope: 'workspace' });
    if (!link) {
      link = new M.WorkspaceLink({
        workspaceId: ws._id,
        scope: 'workspace',
        epoch: 0,
        createdBy: req.user._id
      });
    }

    link.epoch = (link.epoch || 0) + 1;
    link.code = generateLinkCode(ws.trackId, link.epoch);
    await link.save();

    await logAction({
      userId: req.user._id,
      action: 'Timetable Share Link Reset',
      details: `Reset share link epoch to ${link.epoch} for workspace ${ws.trackId}`,
      module: 'timetable',
      subType: 'share-link-reset',
      status: 'success',
      description: `Reset share link epoch to ${link.epoch} for workspace ${ws.trackId}`,
      metadata: { workspaceId: ws._id, epoch: link.epoch, code: link.code }
    });

    res.json({
      ok: true,
      link,
      code: link.code,
      message: 'Link reset successfully. Old links are now invalid.'
    });
  } catch (err) {
    return next(err);
  }
}));

// Access Requests: GET, POST decide
router.get('/workspaces/:id/access-requests', authMiddleware, validate(S['GET /workspaces/:id/access-requests']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const requests = await M.WorkspaceAccessRequest.find({ workspaceId: req.params.id }).sort({ createdAt: -1 }).lean();
    res.json({ ok: true, requests });
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/access-requests/:reqId/decide', authMiddleware, validate(S['POST /workspaces/:id/access-requests/:reqId/decide']), denySudoAndPrincipal, requireManager, asyncHandler(async (req, res, next) => {
  try {
    const ws = await M.TimetableWorkspace.findById(req.params.id).lean();
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    if (!(await requireWorkspacePermission(req, res, ws, 'share'))) return;

    const accessReq = await M.WorkspaceAccessRequest.findOne({
      _id: req.params.reqId,
      workspaceId: req.params.id
    });
    if (!accessReq) return res.status(404).json({ error: 'Access request not found' });

    const { decision, level, editorMode, note, expiresAt, endsAt, endDate } = req.body;
    if (!['approve', 'decline'].includes(decision)) {
      return res.status(400).json({ error: 'Decision must be approve or decline' });
    }

    let expiryDate = null;
    if (decision === 'approve') {
      const expCheck = validateShareEndDate(expiresAt || endsAt || endDate || accessReq.expiresAt || accessReq.endsAt);
      if (!expCheck.ok) {
        return res.status(400).json({ error: expCheck.error, code: expCheck.code, details: { field: 'expiresAt' } });
      }
      expiryDate = expCheck.date;
    }

    accessReq.status = decision === 'approve' ? 'approved' : 'declined';
    accessReq.decidedBy = req.user._id;
    accessReq.decidedAt = new Date();
    if (note) accessReq.note = note;
    await accessReq.save();

    let share = null;
    if (decision === 'approve') {
      share = await M.WorkspaceShare.findOne({
        workspaceId: accessReq.workspaceId,
        userId: accessReq.requesterId
      });
      const isNewShare = !share;
      if (!share) {
        share = await M.WorkspaceShare.create({
          workspaceId: accessReq.workspaceId,
          draftId: accessReq.draftId,
          userId: accessReq.requesterId,
          userName: accessReq.requesterName,
          level: level || accessReq.requestedLevel || 'editor',
          editorMode: editorMode || 'full',
          kind: 'manual',
          source: 'request',
          status: 'active',
          expiresAt: expiryDate,
          endsAt: expiryDate,
          sharedBy: { id: req.user._id, name: req.user.name || '' }
        });
      } else {
        share.status = 'active';
        share.level = level || accessReq.requestedLevel || 'editor';
        share.expiresAt = expiryDate;
        share.endsAt = expiryDate;
        if (editorMode) share.editorMode = editorMode;
        await share.save();
      }

      if (isNewShare && M.User && typeof M.User.findById === 'function') {
        let ru = null;
        try {
          ru = await M.User.findById(accessReq.requesterId).lean();
        } catch (_) {
          ru = null;
        }
        if (ru?.email) {
          await sendGenericMail({
            to: ru.email,
            subject: `[Muster] Timetable Workspace Access Approved — ${ws.name || ws.trackId}`,
            text: `Hello ${accessReq.requesterName || 'Collaborator'},\n\nYour access request for "${ws.name || ws.trackId}" was approved (${share.level}) until ${expiryDate.toISOString().slice(0, 10)}.\nOpen in Muster: /timetable/hub`
          }).catch(() => {});
        }
      }
    }

    res.json({ ok: true, request: accessReq, share });
  } catch (err) {
    return next(err);
  }
}));

// Threaded Comments: GET, POST, PATCH resolve
router.get('/workspaces/:id/comments', authMiddleware, validate(S['GET /workspaces/:id/comments']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const { classId, slotKey, draftId, status } = req.query;
    const perm = req.workspacePerm;
    const allowedClassIds = perm?.capabilities?.allowedClassIds || [];
    const filter = { workspaceId: req.params.id };
    if (draftId) filter.draftId = draftId;
    if (classId) {
      filter['anchor.classId'] = classId;
    } else if (!perm?.capabilities?.isCoordinator && !perm?.capabilities?.isSudoAdmin && !perm?.capabilities?.isPrincipal && allowedClassIds.length > 0) {
      filter['anchor.classId'] = { $in: allowedClassIds };
    }
    if (slotKey) filter['anchor.slotKey'] = slotKey;
    if (status) filter.status = status;

    const comments = await M.WorkspaceComment.find(filter).sort({ createdAt: 1 }).lean();

    // C20 Surviving Deploys: Compare slotHash
    for (const comment of comments) {
      if (comment.anchor?.type === 'slot' && comment.anchor.slotKey && comment.anchor.classId) {
        let currentSlot = null;
        if (comment.draftId) {
          const draftDoc = await M.WorkspaceClassDraft.findOne({
            workspaceId: req.params.id,
            classId: comment.anchor.classId
          }).lean();
          currentSlot = (draftDoc?.grid || []).find(s => `${s.day}_${s.period}` === comment.anchor.slotKey || s.slotKey === comment.anchor.slotKey);
        }
        if (!currentSlot) {
          const sec = await M.SectionTimetable.findOne({ classId: comment.anchor.classId }).lean();
          currentSlot = (sec?.grid || []).find(s => `${s.day}_${s.period}` === comment.anchor.slotKey || s.slotKey === comment.anchor.slotKey);
        }
        if (currentSlot && comment.anchor.slotHash) {
          const currentHash = computeSlotHash(currentSlot);
          comment.slotChanged = (comment.anchor.slotHash !== currentHash);
        } else {
          comment.slotChanged = false;
        }
      }
    }

    res.json({ ok: true, comments });
  } catch (err) {
    return next(err);
  }
}));

router.post('/workspaces/:id/comments', authMiddleware, validate(S['POST /workspaces/:id/comments']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const { anchor, body, threadId, parentId, mentions, draftId } = req.body;
    const perm = await requireWorkspacePermission(req, res, req.workspace, 'comment', {
      classId: anchor?.classId || null
    });
    if (!perm) return;

    const rawBody = String(body || '').trim();
    if (!rawBody) return res.status(400).json({ error: 'Comment body is required' });

    const sanitizedBody = escapeHtml(rawBody);

    let slotHash = '';
    if (anchor?.type === 'slot' && anchor.classId && anchor.slotKey) {
      let currentSlot = null;
      const draftDoc = await M.WorkspaceClassDraft.findOne({
        workspaceId: req.params.id,
        classId: anchor.classId
      }).lean();
      if (draftDoc) {
        currentSlot = (draftDoc.grid || []).find(s => `${s.day}_${s.period}` === anchor.slotKey || s.slotKey === anchor.slotKey);
      }
      if (!currentSlot) {
        const sec = await M.SectionTimetable.findOne({ classId: anchor.classId }).lean();
        currentSlot = (sec?.grid || []).find(s => s.slotKey === anchor.slotKey);
      }
      if (currentSlot) {
        slotHash = computeSlotHash(currentSlot);
      }
    }

    const comment = await M.WorkspaceComment.create({
      workspaceId: req.params.id,
      draftId: draftId || null,
      anchor: {
        type: anchor?.type || 'workspace',
        classId: anchor?.classId || null,
        slotKey: anchor?.slotKey || '',
        slotHash: slotHash || '',
        headTrackId: anchor?.headTrackId || ''
      },
      threadId: threadId || null,
      parentId: parentId || null,
      body: sanitizedBody,
      authorId: req.user._id,
      authorName: req.user.name || 'Faculty',
      mentions: Array.isArray(mentions) ? mentions : [],
      status: 'open'
    });

    await recordHistoryEvents(
      { workspaceId: req.params.id, draftId: draftId || req.params.id },
      [{
        type: 'comment.add',
        classId: anchor?.classId || null,
        slotKey: anchor?.slotKey || '',
        actionLabel: `Comment on ${anchor?.slotKey || (anchor?.classId ? 'class' : 'workspace')}: ${rawBody.slice(0, 100)}`,
        meta: {
          commentId: String(comment._id),
          anchorType: anchor?.type || 'workspace',
          body: rawBody.slice(0, 200)
        }
      }],
      req.user || {}
    ).catch(() => {});

    const commentEvent = {
      type: 'COMMENT_ADDED',
      workspaceId: String(req.params.id),
      draftId: draftId ? String(draftId) : String(req.params.id),
      comment
    };
    if (draftId) broadcastToDraft(draftId, commentEvent);
    if (String(req.params.id) !== String(draftId || '')) broadcastToDraft(req.params.id, commentEvent);

    res.json({ ok: true, comment });
  } catch (err) {
    return next(err);
  }
}));

router.patch('/workspaces/:id/comments/:commentId/resolve', authMiddleware, validate(S['PATCH /workspaces/:id/comments/:commentId/resolve']), requireWorkspaceAccess, asyncHandler(async (req, res, next) => {
  try {
    const comment = await M.WorkspaceComment.findOne({
      _id: req.params.commentId,
      workspaceId: req.params.id
    });
    if (!comment) return res.status(404).json({ error: 'Comment not found' });

    const perm = await requireWorkspacePermission(req, res, req.workspace, 'comment', {
      classId: comment.anchor?.classId || null
    });
    if (!perm) return;

    comment.status = 'resolved';
    comment.resolvedBy = req.user._id;
    comment.resolvedAt = new Date();
    await comment.save();

    await recordHistoryEvents(
      { workspaceId: req.params.id, draftId: comment.draftId || req.params.id },
      [{
        type: 'comment.resolve',
        classId: comment.anchor?.classId || null,
        slotKey: comment.anchor?.slotKey || '',
        actionLabel: `Resolved comment on ${comment.anchor?.slotKey || (comment.anchor?.classId ? 'class' : 'workspace')}`,
        meta: {
          commentId: String(comment._id),
          anchorType: comment.anchor?.type || 'workspace'
        }
      }],
      req.user || {}
    ).catch(() => {});

    const resolveEvent = {
      type: 'COMMENT_RESOLVED',
      workspaceId: String(req.params.id),
      draftId: comment.draftId ? String(comment.draftId) : String(req.params.id),
      commentId: comment._id
    };
    if (comment.draftId) broadcastToDraft(comment.draftId, resolveEvent);
    if (String(req.params.id) !== String(comment.draftId || '')) broadcastToDraft(req.params.id, resolveEvent);

    res.json({ ok: true, comment });
  } catch (err) {
    return next(err);
  }
}));

// Restricted Teacher Lookup (Section 5.4, Privacy Minimization)
const handleTeacherLookup = asyncHandler(async (req, res, next) => {
  try {
    const { day, period, slotKey, deptId } = req.query;
    const query = { isActive: { $ne: false } };
    if (deptId && mongoose.isValidObjectId(deptId)) {
      query.deptId = deptId;
    }

    const teachers = await M.Teacher.find(query).select('_id name deptId').lean();

    // Determine busy teacher IDs for requested slot
    const busyTeacherIds = new Set();
    const targetSlotKey = slotKey || (day && period ? `${day}_${period}` : null);

    if (targetSlotKey) {
      const parts = targetSlotKey.split('_');
      const sDay = parts[0];
      const sPeriod = parseInt(parts[1], 10);

      // Check production timetables
      const prodSections = await M.SectionTimetable.find({
        'grid.day': sDay,
        'grid.period': sPeriod
      }).select('grid').lean();

      for (const sec of prodSections) {
        for (const slot of (sec.grid || [])) {
          if (slot.day === sDay && slot.period === sPeriod && (slot.teacherId || slot.teacher)) {
            if (slot.teacherId) busyTeacherIds.add(String(slot.teacherId));
          }
        }
      }
    }

    // PRIVACY INVARIANT: NEVER leak peer class names, section names, or titles!
    const results = teachers.map(t => {
      const isBusy = busyTeacherIds.has(String(t._id));
      return {
        teacherId: t._id,
        teacherName: t.name,
        deptId: t.deptId || null,
        available: !isBusy,
        status: isBusy ? 'BUSY_PRODUCTION' : 'AVAILABLE'
      };
    });

    res.json({ ok: true, teachers: results });
  } catch (err) {
    return next(err);
  }
});
router.get('/workspaces/:workspaceId/drafts/:draftId/lookups/teachers', authMiddleware, validate(S['GET /workspaces/:workspaceId/drafts/:draftId/lookups/teachers']), requireWorkspaceAccess, handleTeacherLookup);
router.get('/workspaces/:id/lookups/teachers', authMiddleware, validate(S['GET /workspaces/:id/lookups/teachers']), requireWorkspaceAccess, handleTeacherLookup);


// ── Section Attendance Overlay ──
function isSessionOverdue(dateStr, endTime, todayDateStr, nowMinutes) {
  if (dateStr < todayDateStr) return true;
  if (dateStr > todayDateStr) return false;
  if (!endTime) return false;
  const [endH, endM] = String(endTime).split(':').map(Number);
  const endMinutes = (endH || 0) * 60 + (endM || 0);
  // Overdue if current time is more than 30 minutes after scheduled end
  return nowMinutes > (endMinutes + 30);
}

router.get('/section/:classId/attendance-overlay', authMiddleware, validate(S['GET /section/:classId/attendance-overlay']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Access denied: Students cannot view class attendance overlay' });
    }
    const classIdInput = req.params.classId;
    const classQueries = [{ classTrackId: classIdInput }];
    if (mongoose.isValidObjectId(classIdInput)) {
      classQueries.unshift({ _id: new mongoose.Types.ObjectId(classIdInput) });
    }
    const cls = await M.Class.findOne({ $or: classQueries }).lean();
    if (!cls) {
      return res.status(404).json({ error: 'Class not found' });
    }
    if (!ttAccess.isRealSudoUser(req.user) && !ttAccess.isPrincipalUser(req.user) && req.user.role !== 'admin') {
      const callerDeptId = req.user.deptId ? String(req.user.deptId) : '';
      const callerDeptCode = req.user.deptCode ? String(req.user.deptCode).trim().toUpperCase() : '';
      const clsDeptId = cls.deptId ? String(cls.deptId._id || cls.deptId) : '';
      const clsDeptCode = String(cls.deptCode || cls.departmentCode || '').trim().toUpperCase();
      if (callerDeptId || callerDeptCode) {
        const sameDept = (callerDeptId && clsDeptId && callerDeptId === clsDeptId) ||
          (callerDeptCode && clsDeptCode && callerDeptCode === clsDeptCode);
        const isAdvisor = req.user.trackId && cls.advisorTeacherTrackId && String(req.user.trackId) === String(cls.advisorTeacherTrackId);
        let isAssigned = false;
        if (!sameDept && !isAdvisor && M.Assignment && typeof M.Assignment.exists === 'function' && mongoose.connection?.readyState === 1) {
          isAssigned = Boolean(await M.Assignment.exists({
            classId: cls._id,
            $or: [
              ...(req.user.trackId ? [{ teacherTrackId: req.user.trackId }] : []),
              { teacherId: req.user.roleId || req.user._id }
            ]
          }));
        }
        if (!sameDept && !isAdvisor && !isAssigned) {
          return res.status(403).json({ error: 'Access denied: Class is outside your department or teaching scope' });
        }
      } else if (req.user.role === 'teacher' && mongoose.connection?.readyState === 1) {
        const isAdvisor = req.user.trackId && cls.advisorTeacherTrackId && String(req.user.trackId) === String(cls.advisorTeacherTrackId);
        let isAssigned = false;
        if (!isAdvisor && M.Assignment && typeof M.Assignment.exists === 'function') {
          isAssigned = Boolean(await M.Assignment.exists({
            classId: cls._id,
            $or: [
              ...(req.user.trackId ? [{ teacherTrackId: req.user.trackId }] : []),
              { teacherId: req.user.roleId || req.user._id }
            ]
          }));
        }
        if (!isAdvisor && !isAssigned) {
          return res.status(403).json({ error: 'Access denied: Class is outside your department or teaching scope' });
        }
      }
    }
    const targetClassId = String(cls._id);

    const todayDateStr = await todayInInstitutionTz();
    let fromStr = sanitizeToString(req.query.from);
    let toStr = sanitizeToString(req.query.to);

    // Default to current week (Monday to Saturday) if omitted
    if (!fromStr || !toStr || !/^\d{4}-\d{2}-\d{2}$/.test(fromStr) || !/^\d{4}-\d{2}-\d{2}$/.test(toStr)) {
      const d = new Date(todayDateStr + 'T00:00:00.000Z');
      const day = d.getUTCDay(); // is Sun
      const diffToMon = day === 0 ? -6 : 1 - day;
      const mon = new Date(d);
      mon.setUTCDate(d.getUTCDate() + diffToMon);
      const sat = new Date(mon);
      sat.setUTCDate(mon.getUTCDate() + 5);

      fromStr = mon.toISOString().slice(0, 10);
      toStr = sat.toISOString().slice(0, 10);
    }

    const sessions = await M.ClassSession.find({
      classId: targetClassId,
      date: { $gte: fromStr, $lte: toStr }
    }).sort({ date: 1, periodNumber: 1 }).lean();

    // Current IST time in minutes
    const nowParts = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(new Date());
    const curH = Number(nowParts.find(p => p.type === 'hour')?.value || 0);
    const curM = Number(nowParts.find(p => p.type === 'minute')?.value || 0);
    const nowMinutes = curH * 60 + curM;

    const mappedSessions = (sessions || []).map(sess => {
      let state = 'pending';
      let percentage = 0;
      const isMarked = !!(sess.attendance && (sess.attendance.savedAt || (sess.attendance.total > 0 && sess.attendance.present !== undefined)));

      if (isMarked) {
        state = 'marked';
        const tot = Number(sess.attendance?.total || 0);
        const pres = Number(sess.attendance?.present || 0);
        percentage = tot > 0 ? Math.round((pres / tot) * 100) : 0;
      } else if (sess.status === 'cancelled') {
        state = 'cancelled';
      } else if (sess.status === 'holiday') {
        state = 'holiday';
      } else if (sess.source === 'substitution') {
        state = 'substituted';
      } else {
        const overdue = isSessionOverdue(sess.date, sess.end, todayDateStr, nowMinutes);
        state = overdue ? 'missed' : 'pending';
      }

      return {
        sessionId: sess._id,
        date: sess.date,
        periodNumber: sess.periodNumber,
        span: sess.span || 1,
        slotKey: sess.slotKey || '',
        slotHash: sess.slotHash || '',
        subjectId: sess.subjectId,
        subjectName: sess.subjectName,
        room: sess.room,
        roomId: sess.roomId,
        slotType: sess.slotType,
        start: sess.start,
        end: sess.end,
        scheduledTeacher: sess.scheduledTeacher,
        actualTeacher: sess.actualTeacher,
        state,
        percentage,
        present: sess.attendance?.present || 0,
        absent: sess.attendance?.absent || 0,
        total: sess.attendance?.total || 0,
        markedAt: sess.attendance?.savedAt || null,
        markedBy: sess.attendance?.savedBy || null,
        substituteTeacher: sess.source === 'substitution' ? (sess.actualTeacher?.name || '') : null,
        timetableDrift: Boolean(sess.timetableDrift),
        timetableTrackId: sess.timetableTrackId || '',
        markAttendanceUrl: `/teacher/attendance?sessionId=${sess._id}&classId=${targetClassId}&period=${sess.periodNumber}&date=${sess.date}`
      };
    });

    res.json({
      ok: true,
      data: {
        classId: targetClassId,
        className: cls.name,
        from: fromStr,
        to: toStr,
        sessions: mappedSessions
      }
    });
  } catch (err) {
    return next(err);
  }
}));

// ── Pedagogical Attendance Insights ──
router.get('/analytics/pedagogical-insights', authMiddleware, validate(S['GET /analytics/pedagogical-insights']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'student' || req.user.kind === 'student') {
      return res.status(403).json({ error: 'Access denied: Students cannot view pedagogical analytics' });
    }
    const isInst = ttAccess.isRealSudoUser(req.user) || ttAccess.isPrincipalUser(req.user) || req.user.role === 'admin';
    const requestedDept = sanitizeToString(req.query.deptId || req.query.deptCode);
    const callerDeptCode = req.user.deptCode ? String(req.user.deptCode).trim().toUpperCase() : '';
    const sessionQuery = {};
    if (!isInst) {
      const hasStaffRight = req.user.isHod || req.user.isTimeTableCoordinator || req.user.role === 'hod' || canManage(req);
      if (!hasStaffRight && mongoose.connection?.readyState === 1) {
        return res.status(403).json({ error: 'Access denied: Coordinator, HOD, or Admin privilege required' });
      }
      if (requestedDept && callerDeptCode && requestedDept.toUpperCase() !== callerDeptCode) {
        return res.status(403).json({ error: 'Access denied: Requested department is outside your scope' });
      }
      if (callerDeptCode) {
        sessionQuery.deptCode = callerDeptCode;
      } else if (requestedDept) {
        sessionQuery.deptCode = requestedDept.toUpperCase();
      }
    } else if (requestedDept) {
      sessionQuery.deptCode = requestedDept.toUpperCase();
    }

    const sessions = await M.ClassSession.find(sessionQuery).lean();

    const DAY_KEYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const DAY_MAP_LOCAL = { Sun: 'Sun', Mon: 'Mon', Tue: 'Tue', Wed: 'Wed', Thu: 'Thu', Fri: 'Fri', Sat: 'Sat' };

    // Initialize 6 days x 9 periods grid
    const cellStats = {};
    for (const d of DAY_KEYS) {
      cellStats[d] = {};
      for (let p = 1; p <= 9; p++) {
        cellStats[d][p] = {
          day: d,
          period: p,
          sessionsCount: 0,
          markedCount: 0,
          totalPresent: 0,
          totalStudents: 0,
          subjects: new Map(),
          delays: [],
          onTimeCount: 0
        };
      }
    }

    let globalDelays = [];
    let globalOnTimeCount = 0;
    let globalPunctualityTotal = 0;

    for (const sess of sessions) {
      const dObj = new Date(sess.date + 'T00:00:00.000Z');
      const dName = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dObj.getUTCDay()];
      if (!cellStats[dName]) continue;

      const pNum = Number(sess.periodNumber);
      if (pNum < 1 || pNum > 9) continue;

      const cell = cellStats[dName][pNum];
      cell.sessionsCount++;

      const isMarked = !!(sess.attendance && (sess.attendance.savedAt || (sess.attendance.total > 0 && sess.attendance.present !== undefined)));
      if (isMarked) {
        cell.markedCount++;
        const pres = Number(sess.attendance.present || 0);
        const tot = Number(sess.attendance.total || 0);
        cell.totalPresent += pres;
        cell.totalStudents += tot;

        if (sess.subjectName) {
          cell.subjects.set(sess.subjectName, (cell.subjects.get(sess.subjectName) || 0) + 1);
        }

        if (sess.attendance.minutesAfterStart !== null && sess.attendance.minutesAfterStart !== undefined) {
          const delay = Number(sess.attendance.minutesAfterStart);
          cell.delays.push(delay);
          globalDelays.push(delay);
        }
        if (sess.attendance.onTime !== null && sess.attendance.onTime !== undefined) {
          globalPunctualityTotal++;
          if (sess.attendance.onTime) {
            cell.onTimeCount++;
            globalOnTimeCount++;
          }
        }
      }
    }

    const matrix = [];
    const recommendations = [];

    const FULL_DAYS = {
      Mon: 'Monday',
      Tue: 'Tuesday',
      Wed: 'Wednesday',
      Thu: 'Thursday',
      Fri: 'Friday',
      Sat: 'Saturday'
    };

    for (const d of DAY_KEYS) {
      for (let p = 1; p <= 9; p++) {
        const cell = cellStats[d][p];
        const avgAttendance = cell.totalStudents > 0
          ? Math.round((cell.totalPresent / cell.totalStudents) * 100)
          : (cell.markedCount > 0 ? 0 : null);

        let level = 'none';
        if (avgAttendance !== null) {
          if (avgAttendance >= 90) level = 'high';
          else if (avgAttendance >= 75) level = 'medium';
          else level = 'low';
        }

        matrix.push({
          day: d,
          dayFull: FULL_DAYS[d],
          period: p,
          avgAttendance,
          totalSessions: cell.sessionsCount,
          markedSessions: cell.markedCount,
          totalPresent: cell.totalPresent,
          totalStudents: cell.totalStudents,
          level
        });

        // Recommendation trigger: marked >= 1 and avg < 70%
        if (cell.markedCount >= 1 && avgAttendance !== null && avgAttendance < 70) {
          let topSubject = 'Lecture';
          let maxCount = 0;
          for (const [sub, count] of cell.subjects.entries()) {
            if (count > maxCount) {
              maxCount = count;
              topSubject = sub;
            }
          }
          recommendations.push({
            day: d,
            dayFull: FULL_DAYS[d],
            period: p,
            avgAttendance,
            subject: topSubject,
            suggestion: `${FULL_DAYS[d]} Period ${p} (${topSubject}) averages ${avgAttendance}% attendance. Consider swapping with an earlier morning slot.`
          });
        }
      }
    }

    // Punctuality statistics
    const avgDelayMinutes = globalDelays.length > 0
      ? Math.round((globalDelays.reduce((a, b) => a + b, 0) / globalDelays.length) * 10) / 10
      : 0;
    const onTimeRate = globalPunctualityTotal > 0
      ? Math.round((globalOnTimeCount / globalPunctualityTotal) * 100)
      : 100;

    res.json({
      ok: true,
      data: {
        matrix,
        recommendations,
        punctuality: {
          avgDelayMinutes,
          onTimeRate,
          samplesCount: globalPunctualityTotal
        }
      }
    });
  } catch (err) {
    return next(err);
  }
}));

router.requireWorkspaceAccess = requireWorkspaceAccess;
router.canAccessDev = canAccessDev;
router.resolveDefaultDevWorkspaceId = resolveDefaultDevWorkspaceId;
module.exports = router;
