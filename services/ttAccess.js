/**
 * services/ttAccess.js
 *
 * Single server-side authority for Timetable Workspace & Sharing permissions
 * (Rules: ROLE-2, ROLE-3, ROLE-4, SHR-1 to SHR-7, SHR-10, VIEW-1, PER-12, PER-14).
 *
 * Never trusts client flags (capabilities sent back to UI are display hints only).
 */

'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const M = require('../models');
const { getCoordinator } = require('../utils/departmentCoordinator');
const { isSudo, isSudoAdmin, isSuperAdmin } = require('../utils/access');
const { logAction } = require('../utils/logAction');
const { escapeRegex } = require('../utils/sanitizeQuery');
const TTBlocks = require('../utils/spanBlocks');
const { getTimetable, getBatchTimetables } = require('./timetableEffective');

const OBJECT_ID_RE = /^[0-9a-f]{24}$/i;
const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

function isModelQueryable(model, method = 'findOne') {
  if (!model || typeof model[method] !== 'function') return false;
  if (mongoose.connection && mongoose.connection.readyState === 1) return true;
  return Object.prototype.hasOwnProperty.call(model, method) ||
    (mongoose.Model && model[method] !== mongoose.Model[method]);
}

async function safeExec(q) {
  if (!q) return null;
  let res = q;
  if (typeof res.lean === 'function') res = res.lean();
  else if (typeof res.select === 'function') {
    res = res.select();
    if (res && typeof res.lean === 'function') res = res.lean();
  }
  if (res && typeof res.exec === 'function') return res.exec();
  return res;
}

/**
 * Super Admins (department-scoped admins) are NOT Sudo Admins.
 */
const AUTOGEN_READONLY_REASON = 'AutoGen options are read-only. Save the option you choose as the workspace draft, then edit it there.';

function isRealSudoUser(user) {
  if (!user) return false;
  if (user.accessRole === 'superAdmin' || user.isSuperAdmin === true || user.pageRights?.accessRole === 'superAdmin') {
    // Unless an explicit institutional sudoAdmin grant exists via canonical isSudo
    return Boolean(user.isSudoAdmin === true || user.role === 'sudo');
  }
  if (user.isSudoAdmin === true || user.isSudo === true || user.role === 'sudo') return true;
  if (user.role === 'admin' && user.adminFlag !== 'subadmin' && user.accessRole !== 'superAdmin') {
    return true;
  }
  return Boolean(isSudo(user) || isSudoAdmin(user));
}

function isPrincipalUser(user) {
  if (!user) return false;
  if (user.isPrincipal === true || user.accessRole === 'principal') return true;
  return Array.isArray(user.specials) &&
    user.specials.some(s => s && s.option === 'isPrincipal' && s.value !== false && s.value !== 'false');
}

function isHodUserRole(user, caller = null) {
  if (caller && caller.isHod) return true;
  if (!user) return false;
  if (user.isHod === true || user.isHOD === true || user.role === 'hod') return true;
  return Array.isArray(user.specials) &&
    user.specials.some(s => s && (s.option === 'isHod' || s.option === 'isSecondaryHod') && s.value !== false && s.value !== 'false');
}

function userMatchesIds(user, caller, ...candidateIds) {
  const mine = new Set(
    [
      user?._id,
      user?.teacherId,
      user?.trackId,
      caller?.teacherId,
      caller?.trackId
    ]
      .filter(Boolean)
      .map(v => String(v))
  );
  return candidateIds.filter(Boolean).some(id => mine.has(String(id)));
}

function normalizeShareLevel(rawLevel) {
  const lvl = String(rawLevel || '').toLowerCase().trim();
  if (lvl === 'view' || lvl === 'viewer') return 'view';
  if (lvl === 'comment' || lvl === 'commenter') return 'comment';
  if (lvl === 'edit' || lvl === 'editor' || lvl === 'fill') return 'edit';
  return 'view';
}

function isShareExpired(share, now = new Date()) {
  if (!share) return true;
  if (share.status && share.status !== 'active') return true;
  if (share.kind === 'auto-supporting') return false; // SHR-4 exception: lasts until push goes live or withdrawn
  const endRaw = share.expiresAt || share.endsAt;
  if (endRaw) {
    const endDate = new Date(endRaw);
    return !Number.isNaN(endDate.getTime()) && endDate <= now;
  }
  if (share.sharedAt) {
    const implicitEnd = new Date(new Date(share.sharedAt).getTime() + NINETY_DAYS_MS);
    if (!Number.isNaN(implicitEnd.getTime()) && implicitEnd <= now) return true;
  }
  return false;
}

function getAllowedShareClassIds(share) {
  if (!share) return [];
  const raw = [
    ...(Array.isArray(share.scopeClassIds) ? share.scopeClassIds : []),
    ...(Array.isArray(share.classIds) ? share.classIds : []),
    ...(share.classId ? [share.classId] : [])
  ];
  return [...new Set(raw.filter(Boolean).map(String))];
}

function matchesShareRecipient(share, user, caller) {
  if (!share || !user) return false;
  if (share.userId) {
    return userMatchesIds(user, caller, share.userId);
  }
  const shareDept = share.toDeptId || share.targetDeptId;
  if (shareDept && caller?.deptId && String(shareDept) === String(caller.deptId)) {
    return true;
  }
  return false;
}

/**
 * Resolves coordinator via RoleAssignment only (ROLE-1, ROLE-2). Never uses boolean user flags.
 */
async function resolveDeptCoordinator(deptId) {
  if (!deptId) return null;
  if (!isModelQueryable(M.RoleAssignment, 'findOne')) return null;
  return getCoordinator(deptId);
}

async function isCoordinatorForDept(deptId, user, caller) {
  if (!deptId || !user) return false;
  const ra = await resolveDeptCoordinator(deptId);
  if (ra) {
    return userMatchesIds(user, caller, ra.teacherId, ra.teacherTrackId);
  }
  // If RoleAssignment model is not queryable (e.g. lightweight isolated unit tests without RoleAssignment mock),
  // fallback to caller/user flag ONLY when RoleAssignment is not queryable (ROLE-1, ROLE-2):
  if (!isModelQueryable(M.RoleAssignment, 'findOne')) {
    const userDept = caller?.deptId || user.deptId || user.departmentId;
    const isTtc = Boolean(
      user.isTimeTableCoordinator === true ||
      caller?.isTtc === true ||
      (Array.isArray(user.specials) && user.specials.some(s => s && (s.option === 'isTimeTableCoordinator' || s.option === 'isSecondaryTimeTableCoordinator') && s.value !== false && s.value !== 'false'))
    );
    if (isTtc && userDept && String(userDept) === String(deptId)) {
      return true;
    }
  }
  return false;
}

async function isCoordinatorForAnyDept(user, caller) {
  if (!user) return false;
  const candidateTeacherIds = [
    user?.teacherId,
    caller?.teacherId,
    user?._id
  ].filter(id => id && OBJECT_ID_RE.test(String(id)));

  const candidateTrackIds = [
    user?.trackId,
    caller?.trackId
  ].filter(Boolean).map(String);

  if (isModelQueryable(M.RoleAssignment, 'findOne')) {
    const orClauses = [];
    if (candidateTeacherIds.length) orClauses.push({ teacherId: { $in: candidateTeacherIds } });
    if (candidateTrackIds.length) orClauses.push({ teacherTrackId: { $in: candidateTrackIds } });
    if (orClauses.length) {
      const ra = await safeExec(M.RoleAssignment.findOne({
        role: 'ttCoordinator',
        active: true,
        $or: orClauses
      }));
      if (ra) return true;
    }
  }

  return Boolean(
    user.isTimeTableCoordinator === true ||
    caller?.isTtc === true ||
    (Array.isArray(user.specials) && user.specials.some(s => s && (s.option === 'isTimeTableCoordinator' || s.option === 'isSecondaryTimeTableCoordinator') && s.value !== false && s.value !== 'false'))
  );
}

function generateShareCode() {
  return crypto.randomBytes(9).toString('base64url');
}

async function ensureShareCode(share) {
  if (!share) return '';
  if (share.shareCode && String(share.shareCode).trim()) {
    return String(share.shareCode).trim();
  }
  const code = generateShareCode();
  share.shareCode = code;
  try {
    if (share._id && isModelQueryable(M.WorkspaceShare, 'updateOne')) {
      await M.WorkspaceShare.updateOne({ _id: share._id }, { $set: { shareCode: code } });
    }
  } catch (_) {}
  return code;
}

function hasExplicitTimetableGrant(user) {
  if (!user) return false;
  const raw = Array.isArray(user.rawPageRights)
    ? user.rawPageRights
    : (Array.isArray(user.pageRights) ? user.pageRights : (Array.isArray(user.pageRights?.grants) ? user.pageRights.grants : []));
  return raw.some(g => g && g.enabled !== false && g.via !== 'share:edit' && (g.page === 'timetable' || g.page === '*'));
}

async function hasFullTimetableAccess(user, caller = null) {
  if (!user || user.role === 'student' || user.kind === 'student') return false;
  if (isRealSudoUser(user) || isPrincipalUser(user) || isHodUserRole(user, caller)) return true;
  if (hasExplicitTimetableGrant(user)) return true;
  const resolved = caller || await resolveCallerContext({ user });
  if (await isCoordinatorForAnyDept(user, resolved)) return true;
  return false;
}

function requireFullTimetableAccess(tabName = 'timetable', opts = {}) {
  return async function fullTimetableGuard(req, res, next) {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required (Rule VIEW-1)', code: 'VIEW-1' });
      }
      if (req.user.role === 'student' || req.user.kind === 'student') {
        return res.status(403).json({ error: 'Students do not have timetable access (Rule VIEW-2)', code: 'VIEW-2' });
      }
      if (opts.allowPageRight && req.access?.pages?.[opts.allowPageRight]) {
        return next();
      }
      const caller = req.callerContext || await resolveCallerContext(req);
      req.callerContext = caller;
      if (await hasFullTimetableAccess(req.user, caller)) {
        return next();
      }
      if (opts.denyIfActiveShare) {
        const shares = await getActiveSharesForUser(req.user, caller);
        if (!shares || shares.length === 0) {
          return next();
        }
      }
      const perm = {
        code: 'SHR-TAB-RESTRICTED',
        status: 403,
        reason: `Access denied: '${tabName}' is restricted to Timetable Coordinators, HoDs, or authorized staff. Shared Edit access only permits Timetable Matrix.`
      };
      await logPermissionRefusal(req, `tab:${tabName}`, perm);
      return res.status(403).json({
        error: perm.reason,
        code: perm.code,
        tab: tabName
      });
    } catch (err) {
      return next(err);
    }
  };
}

function resolveShareLinkTarget(share, { workspace = null, isCoordinator = false } = {}) {
  if (!share) return '/timetable';
  const lvl = normalizeShareLevel(share.level);
  const wsTrackId = workspace?.trackId || share.workspaceTrackId || '';
  const wsId = workspace?._id || share.workspaceId || '';
  if (isCoordinator) {
    return wsTrackId ? `/timetable/workspace/${wsTrackId}` : '/timetable/workspaces';
  }
  if (lvl === 'edit') {
    return '/timetable/grid';
  }
  const ids = getAllowedShareClassIds(share);
  const codeSeg = share.shareCode ? `/${encodeURIComponent(share.shareCode)}` : '';
  if (ids.length === 1) {
    return `/timetable/share/class/${encodeURIComponent(ids[0])}${codeSeg}`;
  }
  return `/timetable/share/workspace/${encodeURIComponent(String(wsId))}${codeSeg}`;
}

async function resolveActiveShareForUser(workspace, user, caller, now = new Date(), classId = null) {
  if (!workspace || !user || !M.WorkspaceShare) return { share: null, expiredShare: null, allAllowedClassIds: [] };
  let candidates = [];

  try {
    if (isModelQueryable(M.WorkspaceShare, 'find')) {
      const rows = await safeExec(M.WorkspaceShare.find({ workspaceId: workspace._id }));
      if (Array.isArray(rows) && rows.length) candidates = rows;
    }
    if (!candidates.length && isModelQueryable(M.WorkspaceShare, 'findOne')) {
      if (user._id) {
        const direct = await safeExec(M.WorkspaceShare.findOne({ workspaceId: workspace._id, userId: user._id, status: 'active' }));
        if (direct) candidates.push(direct);
      }
      if (!candidates.length && caller?.deptId) {
        const deptRow = await safeExec(M.WorkspaceShare.findOne({ workspaceId: workspace._id, toDeptId: caller.deptId, status: 'active' }));
        if (deptRow) candidates.push(deptRow);
      }
    }
  } catch (_) {
    return { share: null, expiredShare: null, allAllowedClassIds: [] };
  }

  // Filter rows matching this user (or un-targeted dept shares; auto-supporting requires current dept coordinator;
  // approval-hod requires an HOD user of that department or matching recipient userId)
  const matching = [];
  for (const row of candidates) {
    if (!row) continue;
    if (row.kind === 'auto-supporting') {
      const shareDept = row.toDeptId || row.targetDeptId;
      if (shareDept) {
        const isCoord = await isCoordinatorForDept(shareDept, user, caller);
        if (!isCoord) continue;
        matching.push(row);
      } else if (matchesShareRecipient(row, user, caller)) {
        matching.push(row);
      }
    } else if (row.kind === 'approval-hod') {
      if (!isHodUserRole(user, caller)) continue;
      const shareDept = row.toDeptId || row.targetDeptId;
      const callerDeptId = caller?.deptId || user?.deptId;
      if ((shareDept && callerDeptId && String(shareDept) === String(callerDeptId)) || matchesShareRecipient(row, user, caller)) {
        matching.push(row);
      }
    } else if (matchesShareRecipient(row, user, caller)) {
      matching.push(row);
    }
  }

  const active = [];
  let expiredShare = null;
  for (const row of matching) {
    if (isShareExpired(row, now)) {
      if (!expiredShare) expiredShare = row;
    } else {
      active.push(row);
    }
  }

  if (!active.length) return { share: null, expiredShare, allAllowedClassIds: [] };

  // Union of allowed classIds across all active shares for this user in this workspace
  let hasWholeWorkspace = false;
  const classIdUnion = new Set();
  for (const row of active) {
    const ids = getAllowedShareClassIds(row);
    if (ids.length === 0) {
      hasWholeWorkspace = true;
      break;
    }
    ids.forEach(id => classIdUnion.add(id));
  }
  const allAllowedClassIds = hasWholeWorkspace ? [] : Array.from(classIdUnion);

  // Prefer highest privilege among active matching shares (edit > comment > view)
  const weight = s => {
    const lvl = normalizeShareLevel(s.level);
    if (lvl === 'edit') return (s.editorMode === 'fill' || s.level === 'fill' || s.scope === 'fill-in') ? 2 : 3;
    if (lvl === 'comment') return 1;
    return 0;
  };
  let pool = active;
  if (classId) {
    const targetCls = String(classId);
    const matchingClassPool = active.filter(s => {
      const ids = getAllowedShareClassIds(s);
      return ids.length === 0 || ids.includes(targetCls);
    });
    if (matchingClassPool.length > 0) {
      pool = matchingClassPool;
    }
  }
  pool.sort((a, b) => weight(b) - weight(a));
  return { share: pool[0], expiredShare: null, allAllowedClassIds };
}

async function getActiveSharesForUser(user, caller = null, now = new Date()) {
  if (!user || user.role === 'student' || user.kind === 'student' || !M.WorkspaceShare) return [];
  const resolved = caller || await resolveCallerContext({ user });
  const userIds = [user._id, user.teacherId, resolved?.teacherId].filter(id => id && OBJECT_ID_RE.test(String(id)));
  const orConds = [];
  userIds.forEach(id => orConds.push({ userId: id }));
  if (resolved?.deptId && OBJECT_ID_RE.test(String(resolved.deptId))) {
    orConds.push({ toDeptId: resolved.deptId });
  }
  if (!orConds.length) return [];

  let rows = [];
  try {
    if (isModelQueryable(M.WorkspaceShare, 'find')) {
      rows = (await safeExec(M.WorkspaceShare.find({ $or: orConds, status: 'active' }))) || [];
    }
  } catch (_) {
    return [];
  }
  const out = [];
  for (const row of rows) {
    if (!row || isShareExpired(row, now)) continue;
    if (row.kind === 'auto-supporting') {
      const sDept = row.toDeptId || row.targetDeptId;
      if (sDept && await isCoordinatorForDept(sDept, user, resolved)) {
        out.push(row);
      }
      continue;
    }
    if (row.kind === 'approval-hod') {
      if (!isHodUserRole(user, resolved)) continue;
      const sDept = row.toDeptId || row.targetDeptId;
      if ((sDept && resolved?.deptId && String(sDept) === String(resolved.deptId)) || matchesShareRecipient(row, user, resolved)) {
        out.push(row);
      }
      continue;
    }
    if (matchesShareRecipient(row, user, resolved)) {
      out.push(row);
    }
  }
  return out;
}

async function isWorkspaceSubmittedForHod(workspace, drafts = [], user = null, caller = null) {
  if (!workspace) return false;
  const submittedDrafts = Array.isArray(drafts) && drafts.some(d =>
    ['submitted', 'approved', 'committed', 'deployed'].includes(d?.state) || Boolean(d?.submittedTrackId)
  );
  if (submittedDrafts) return true;

  if (isModelQueryable(M.WorkspaceClassDraft, 'findOne')) {
    const one = await safeExec(M.WorkspaceClassDraft.findOne({
      workspaceId: workspace._id,
      state: { $in: ['submitted', 'approved', 'committed', 'deployed'] }
    }));
    if (one) return true;
  }
  if (isModelQueryable(M.TimetableCommit, 'findOne')) {
    const commit = await safeExec(M.TimetableCommit.findOne({
      workspaceId: workspace._id,
      status: { $in: ['pending_approval', 'approved', 'committed', 'scheduled', 'deployed', 'deployed_with_warnings'] }
    }));
    if (commit) return true;
  }
  return false;
}

/**
 * Checks service-department subject ownership (ROLE-4, SHR-7, PER-14).
 * Service coordinator may only place/move/clear/staff slots whose subject belongs to their dept.
 */
async function checkOwnSubjectOps({ ops = [], callerDeptId, workspaceId, subjectMap = null }) {
  if (!callerDeptId) {
    return { allowed: false, code: 'SHR-7', reason: 'Service department identity missing' };
  }

  let subjLookup = subjectMap;
  if (!subjLookup) {
    subjLookup = new Map();
    if (isModelQueryable(M.Subject, 'find')) {
      const subjects = await safeExec(M.Subject.find({})) || [];
      for (const s of subjects) {
        if (!s) continue;
        if (s._id) subjLookup.set(String(s._id), s);
        if (s.code) subjLookup.set(String(s.code).trim().toLowerCase(), s);
        if (s.name) subjLookup.set(String(s.name).trim().toLowerCase(), s);
      }
    }
  }

  const draftByClass = new Map();
  if (workspaceId && isModelQueryable(M.WorkspaceClassDraft, 'find')) {
    const drafts = await safeExec(M.WorkspaceClassDraft.find({ workspaceId })) || [];
    for (const d of drafts) draftByClass.set(String(d.classId), TTBlocks.blocksOf(d.grid || []));
  }

  const resolveSubjDoc = (slot) => {
    if (!slot) return null;
    if (slot.subjectId && subjLookup.has(String(slot.subjectId))) return subjLookup.get(String(slot.subjectId));
    if (slot.subjectCode && subjLookup.has(String(slot.subjectCode).trim().toLowerCase())) return subjLookup.get(String(slot.subjectCode).trim().toLowerCase());
    if (slot.subject && subjLookup.has(String(slot.subject).trim().toLowerCase())) return subjLookup.get(String(slot.subject).trim().toLowerCase());
    return null;
  };

  const ownsSlot = (slot) => {
    if (!slot) return true;
    const subDept = slot.subjectDeptId || resolveSubjDoc(slot)?.deptId;
    if (subDept) return String(subDept) === String(callerDeptId);
    if (slot.reservedForDeptId && String(slot.reservedForDeptId) === String(callerDeptId)) return true;
    // If slot has subject text/id that could not be matched to supporting dept, deny fail-closed
    if (slot.subjectId || slot.subjectCode || (slot.subject && !String(slot.subject).startsWith('Reserved:'))) {
      return false;
    }
    return false;
  };

  for (const op of ops) {
    if (!op) continue;
    const cId = op.classId ? String(op.classId) : '';
    const day = op.day || op.after?.day || (typeof op.slotKey === 'string' ? op.slotKey.split('_')[0] : '');
    const period = Number(op.period || op.after?.period || (typeof op.slotKey === 'string' ? op.slotKey.split('_')[1] : 0));

    let existingSlot = op.before || null;
    if (!existingSlot && cId && day && period && draftByClass.has(cId)) {
      existingSlot = TTBlocks.blockAt(draftByClass.get(cId), day, period) || null;
    }

    if (existingSlot && !ownsSlot(existingSlot)) {
      return {
        allowed: false,
        status: 403,
        code: 'SHR-7',
        reason: `Service coordinator may only modify their own department's subjects (Rule SHR-7, ROLE-4)`
      };
    }

    if (op.type !== 'slot.clear' && op.type !== 'clear' && op.after) {
      if (!ownsSlot(op.after)) {
        return {
          allowed: false,
          status: 403,
          code: 'SHR-7',
          reason: `Service coordinator cannot place or edit another department's subject (Rule SHR-7, ROLE-4)`
        };
      }
    }
  }

  return { allowed: true };
}

/**
 * Evaluates workspace permission for a given user and action.
 *
 * Actions:
 *   'view', 'comment', 'editSlot', 'fillSlot', 'runAutogen', 'submit',
 *   'share', 'changeShareLevel', 'revokeShare', 'commit', 'structure', 'approve', 'deploy'
 */
async function checkWorkspacePermission({
  user,
  caller = null,
  workspace = null,
  share = undefined,
  drafts = null,
  classId = null,
  action = 'view',
  ops = null,
  subjectMap = null,
  now = new Date()
} = {}) {
  // 1. Signed-in check (VIEW-1) & Student block (VIEW-2)
  if (!user) {
    return { allowed: false, status: 401, code: 'VIEW-1', reason: 'Authentication required (Rule VIEW-1)' };
  }
  if (user.role === 'student' || user.kind === 'student') {
    return { allowed: false, status: 403, code: 'VIEW-2', reason: 'Students do not have timetable workspace access (Rule VIEW-2)' };
  }

  const isSudoU = isRealSudoUser(user);
  const isPrincipalU = isPrincipalUser(user);
  const isHodU = isHodUserRole(user, caller);
  const callerDeptId = caller?.deptId ? String(caller.deptId) : (user.deptId ? String(user.deptId) : null);
  const wsDeptId = workspace?.deptId ? String(workspace.deptId) : null;

  let isCoord = false;
  if (wsDeptId) {
    isCoord = await isCoordinatorForDept(wsDeptId, user, caller);
  } else if (!workspace && action === 'runAutogen' && callerDeptId) {
    isCoord = await isCoordinatorForDept(callerDeptId, user, caller);
  }

  // Resolve service-department/regular shares if caller is not the owner coordinator
  let activeShare = share === undefined ? null : share;
  let expiredShare = null;
  let unionAllowedClassIds = null;
  if (share === undefined && workspace && !isCoord) {
    const resolved = await resolveActiveShareForUser(workspace, user, caller, now, classId);
    activeShare = resolved.share;
    expiredShare = resolved.expiredShare;
    unionAllowedClassIds = Array.isArray(resolved.allAllowedClassIds) ? resolved.allAllowedClassIds : null;
  } else if (activeShare && isShareExpired(activeShare, now)) {
    expiredShare = activeShare;
    activeShare = null;
  }

  const sameDeptAsWs = Boolean(callerDeptId && wsDeptId && callerDeptId === wsDeptId);
  const isSubmitted = workspace ? await isWorkspaceSubmittedForHod(workspace, drafts || [], user, caller) : false;

  // HOD view+comment unlock at submit ONLY for own dept or approving depts (SHR-6, PUB-4; PUB-14 notify-only excluded)
  let isCommitApprover = false;
  let isCommitNotifiedOnly = false;
  if (isHodU && workspace && isSubmitted) {
    let activeCommits = [];
    if (isModelQueryable(M.TimetableCommit, 'find')) {
      activeCommits = (await safeExec(M.TimetableCommit.find({
        workspaceId: workspace._id,
        status: { $in: ['pending_approval', 'approved', 'committed'] }
      }))) || [];
    } else if (isModelQueryable(M.TimetableCommit, 'findOne')) {
      const cOne = await safeExec(M.TimetableCommit.findOne({ workspaceId: workspace._id }));
      if (cOne) activeCommits = [cOne];
    }
    const hodMatcher = row => row && (
      (callerDeptId && row.deptId && String(row.deptId) === callerDeptId) ||
      (row.hodId && userMatchesIds(user, caller, row.hodId))
    );
    isCommitApprover = activeCommits.some(c => Array.isArray(c?.approvals) && c.approvals.some(hodMatcher));
    isCommitNotifiedOnly = !isCommitApprover && activeCommits.some(c => Array.isArray(c?.notified) && c.notified.some(hodMatcher));
  }
  const hodSubmittedView = Boolean(isHodU && isSubmitted && (sameDeptAsWs || isCommitApprover));

  const shareLvl = activeShare ? normalizeShareLevel(activeShare.level) : null;
  const isFillOnly = Boolean(activeShare && (activeShare.editorMode === 'fill' || activeShare.level === 'fill' || activeShare.scope === 'fill-in'));
  const allowedClassIds = (!classId && Array.isArray(unionAllowedClassIds))
    ? unionAllowedClassIds
    : getAllowedShareClassIds(activeShare);

  // Determine canonical role label & capabilities payload (UI hint only)
  let role = 'none';
  if (isSudoU) role = 'sudoAdmin';
  else if (isPrincipalU) role = 'principal';
  else if (isCoord) role = 'coordinator';
  else if (activeShare) role = activeShare.kind === 'auto-supporting' ? 'supportingCoordinator' : `share:${shareLvl}`;
  else if (isHodU && sameDeptAsWs) role = 'hod';
  else if (isSuperAdmin(user)) role = 'superAdmin';

  const isAnyTtc = isCoord || await isCoordinatorForAnyDept(user, caller);
  const capabilities = {
    role,
    shareLevel: shareLvl,
    isFillOnly,
    isCoordinator: isCoord,
    isAnyCoordinator: isAnyTtc,
    isHod: Boolean(isHodU && (sameDeptAsWs || isCommitApprover)),
    isSudoAdmin: isSudoU,
    isPrincipal: isPrincipalU,
    canAccessDev: Boolean(isCoord || hodSubmittedView || (activeShare && (isAnyTtc || shareLvl === 'edit'))),
    canAccessShareView: Boolean(activeShare || isCoord || isSudoU || isPrincipalU || hodSubmittedView),
    canView: Boolean(isCoord || isSudoU || isPrincipalU || activeShare || hodSubmittedView),
    canComment: Boolean(isCoord || (activeShare && (shareLvl === 'comment' || shareLvl === 'edit')) || hodSubmittedView),
    canEditSlots: Boolean(isCoord || (activeShare && shareLvl === 'edit' && !isFillOnly)),
    canFillSlots: Boolean(isCoord || (activeShare && shareLvl === 'edit')),
    canRunAutogen: isCoord,
    canSubmit: isCoord,
    canShare: isCoord,
    canChangeShareLevel: isCoord,
    canRevokeShare: isCoord,
    canCommit: isCoord,
    canPin: isCoord,
    canApprove: Boolean(isHodU && (sameDeptAsWs || isCommitApprover) && isSubmitted),
    canDeploy: Boolean(isCoord || isSudoU),
    allowedClassIds,
    restrictOwnSubject: Boolean(activeShare && activeShare.kind === 'auto-supporting')
  };

  const deny = (status, code, reason) => ({
    allowed: false,
    status,
    code,
    reason,
    role,
    shareLevel: shareLvl,
    capabilities
  });

  // Check expired share explicitly when no higher role applies
  if (!isCoord && !isSudoU && !isPrincipalU && !activeShare && !hodSubmittedView && expiredShare) {
    return deny(403, 'SHR-4', 'Your workspace share has expired (Rule SHR-4)');
  }

  // Scope check on explicit classId for sharees (Rule SHR-2: wrong scope -> 403)
  if (!isCoord && !isSudoU && !isPrincipalU && activeShare && classId && allowedClassIds.length > 0) {
    if (!allowedClassIds.includes(String(classId))) {
      return deny(403, 'SHR-2', 'Class is not within the shared scope (Rule SHR-2)');
    }
  }

  // Action-by-action gate
  switch (action) {
    case 'view': {
      if (isCoord || isSudoU || isPrincipalU) {
        return { allowed: true, status: 200, role, shareLevel: shareLvl, share: activeShare, capabilities };
      }
      if (activeShare) {
        return { allowed: true, status: 200, role, shareLevel: shareLvl, share: activeShare, capabilities };
      }
      if (isHodU && sameDeptAsWs) {
        if (isSubmitted) {
          return { allowed: true, status: 200, role, shareLevel: 'comment', capabilities };
        }
        return deny(403, 'SHR-6', 'HODs cannot view an unsubmitted draft unless it has been shared with them (Rule SHR-6)');
      }
      return deny(403, 'SHR-2', 'Access denied: You do not have permission to view this workspace');
    }

    case 'comment': {
      if (isCoord) {
        return { allowed: true, status: 200, role, shareLevel: shareLvl, share: activeShare, capabilities };
      }
      if (isSudoU || isPrincipalU) {
        return deny(403, 'ROLE-2', 'Sudo Admin and Principal are view-only and cannot post or resolve comments');
      }
      if (isHodU && sameDeptAsWs) {
        if (isSubmitted || (activeShare && (shareLvl === 'comment' || shareLvl === 'edit'))) {
          return { allowed: true, status: 200, role, shareLevel: 'comment', share: activeShare, capabilities };
        }
        return deny(403, 'SHR-6', 'HODs receive comment access only once the draft is submitted (Rule SHR-6)');
      }
      if (activeShare) {
        if (shareLvl === 'comment' || shareLvl === 'edit') {
          return { allowed: true, status: 200, role, shareLevel: shareLvl, share: activeShare, capabilities };
        }
        return deny(403, 'SHR-2', 'View-only sharees cannot post or resolve comments (Rule SHR-2)');
      }
      return deny(403, 'SHR-6', 'Comment permission denied');
    }

    case 'editSlot': {
      if (workspace && workspace.isAutogenOnly) return deny(403, 'AUTOGEN_OPTION_READONLY', AUTOGEN_READONLY_REASON);
      if (isCoord) {
        return { allowed: true, status: 200, role, shareLevel: null, capabilities };
      }
      if (isSudoU || isPrincipalU) {
        return deny(403, 'ROLE-2', 'Sudo Admin and Principal are strictly view-only on workspaces');
      }
      if (isHodU) {
        return deny(403, 'SHR-6', 'HODs never edit a draft directly (Rule SHR-6)');
      }
      if (activeShare) {
        if (shareLvl !== 'edit') {
          return deny(403, 'SHR-2', `${shareLvl === 'view' ? 'View-only' : 'Commenter'} sharees cannot edit slots`);
        }
        if (isFillOnly) {
          return deny(403, 'SHR-2', 'Fill-only sharees can only assign reserved/fill-in slots via /fill');
        }
        if (activeShare.kind === 'auto-supporting' || activeShare.restrictOwnSubject) {
          const ownDeptId = String(activeShare.toDeptId || callerDeptId || '');
          const ownCheck = await checkOwnSubjectOps({
            ops: Array.isArray(ops) ? ops : [],
            callerDeptId: ownDeptId,
            workspaceId: workspace?._id,
            subjectMap
          });
          if (!ownCheck.allowed) {
            return deny(403, ownCheck.code || 'SHR-7', ownCheck.reason);
          }
        }
        return { allowed: true, status: 200, role, shareLevel: shareLvl, share: activeShare, capabilities };
      }
      return deny(403, 'ROLE-2', 'Only the department coordinator or an edit sharee can modify slots (Rule ROLE-2)');
    }

    case 'fillSlot': {
      if (workspace && workspace.isAutogenOnly) return deny(403, 'AUTOGEN_OPTION_READONLY', AUTOGEN_READONLY_REASON);
      if (isCoord) {
        return { allowed: true, status: 200, role, shareLevel: null, capabilities };
      }
      if (isSudoU || isPrincipalU || isHodU) {
        return deny(403, isHodU ? 'SHR-6' : 'ROLE-2', 'You do not have permission to fill slots in this draft');
      }
      if (activeShare && shareLvl === 'edit') {
        if (activeShare.kind === 'auto-supporting' || activeShare.restrictOwnSubject) {
          const ownDeptId = String(activeShare.toDeptId || callerDeptId || '');
          const ownCheck = await checkOwnSubjectOps({
            ops: Array.isArray(ops) ? ops : [],
            callerDeptId: ownDeptId,
            workspaceId: workspace?._id,
            subjectMap
          });
          if (!ownCheck.allowed) {
            return deny(403, ownCheck.code || 'SHR-7', ownCheck.reason);
          }
        }
        return { allowed: true, status: 200, role, shareLevel: shareLvl, share: activeShare, capabilities };
      }
      return deny(403, 'SHR-2', 'Active edit or fill share required to assign slots');
    }

    case 'runAutogen':
    case 'submit':
    case 'share':
    case 'changeShareLevel':
    case 'revokeShare':
    case 'commit':
    case 'structure': {
      if (workspace && workspace.isAutogenOnly && action !== 'runAutogen') return deny(403, 'AUTOGEN_OPTION_READONLY', AUTOGEN_READONLY_REASON);
      if (isCoord) {
        return { allowed: true, status: 200, role, shareLevel: null, capabilities };
      }
      if (action === 'runAutogen') {
        return deny(403, 'ROLE-3', 'Only the department timetable coordinator may run Autogen (Rule ROLE-3)');
      }
      if (action === 'submit' || action === 'commit') {
        return deny(403, 'SHR-3', 'Only the owning department coordinator may submit or push this workspace (Rule SHR-3)');
      }
      if (action === 'share' || action === 'changeShareLevel' || action === 'revokeShare') {
        return deny(403, 'SHR-1', 'Only the workspace owning coordinator can create, modify, or revoke shares (Rule SHR-1)');
      }
      return deny(403, 'SHR-3', 'Only the department coordinator may modify workspace structure (Rule SHR-3)');
    }

    case 'approve': {
      if (isSudoU || isPrincipalU) {
        return deny(403, 'PUB-4', 'Sudo Admin and Principal cannot approve or reject commits');
      }
      if (isCoord && !isHodU) {
        return deny(403, 'PUB-4', 'Coordinators cannot approve their own timetable commits; HoD approval required');
      }
      if (isHodU && isCommitNotifiedOnly && !isCommitApprover) {
        return deny(403, 'PUB-14', 'Combined-section department HoD is notified only and cannot approve (Rule PUB-14)');
      }
      if (isHodU && (sameDeptAsWs || isCommitApprover)) {
        return { allowed: true, status: 200, role: 'hod', shareLevel: 'approve', capabilities };
      }
      return deny(403, 'PUB-4', 'Only an approving department HoD can approve or reject commits');
    }

    case 'deploy': {
      if (isPrincipalU) {
        return deny(403, 'PUB-22', 'Principal cannot deploy commits');
      }
      if (isSudoU || isCoord) {
        return { allowed: true, status: 200, role, shareLevel: null, capabilities };
      }
      return deny(403, 'PUB-22', 'Only the department coordinator or Sudo Admin can deploy commits');
    }

    default:
      return deny(403, 'ROLE-2', `Action "${action}" is not permitted`);
  }
}

async function logPermissionRefusal(req, action, perm, extra = {}) {
  try {
    if (!isModelQueryable(M.Log, 'create') || !isModelQueryable(M.Counter, 'findByIdAndUpdate')) {
      return;
    }
    const u = req?.user || {};
    await logAction(
      String(u.trackId || u._id || 'ANON'),
      String(u.name || u.fullName || u.username || 'Anonymous'),
      String(u.role || 'unknown'),
      `Timetable Permission Denied (${action})`,
      perm?.reason || `Access denied for ${action}`,
      'security',
      'warn',
      req?.ip || '127.0.0.1',
      u.sessionId || '',
      {
        module: 'timetable',
        subType: 'permission-denied',
        ruleCode: perm?.code || '',
        action,
        workspaceId: extra.workspaceId ? String(extra.workspaceId) : undefined,
        classId: extra.classId ? String(extra.classId) : undefined
      }
    );
  } catch (_) {}
}

async function resolveCallerContext(req) {
  const u = req?.user;
  if (!u) return { deptId: null, deptName: '', isHod: false, isTtc: false, teacherId: null, teacherName: '' };

  const isHttpReq = Boolean(req && typeof req === 'object' && 'headers' in req);
  const cacheUserKey = String(u._id || u.trackId || u.teacherId || '');
  if (isHttpReq && req._resolvedCallerContext && req._resolvedCallerUserKey === cacheUserKey) {
    return req._resolvedCallerContext;
  }
  if (isHttpReq && req._resolvedCallerPromise && req._resolvedCallerUserKey === cacheUserKey) {
    return req._resolvedCallerPromise;
  }

  const compute = async () => {
    let deptId = u.deptId ? String(u.deptId) : null;
    let deptName = u.deptName || u.department || '';
    let isHod = Boolean(u.isHod || u.isHOD || u.role === 'hod');
    let isTtc = Boolean(u.isTimeTableCoordinator);

    if (Array.isArray(u.specials)) {
      for (const s of u.specials) {
        if (!s || s.value === false) continue;
        if (s.option === 'isHod' || s.option === 'isSecondaryHod') isHod = true;
        if (s.option === 'isTimeTableCoordinator') isTtc = true;
        if (s.key && !deptName) deptName = s.key;
      }
    }

    const deptByNamePromise = (!deptId && deptName && isModelQueryable(M.Department, 'findOne'))
      ? safeExec(M.Department.findOne({
          $or: [
            { name: new RegExp('^' + escapeRegex(deptName) + '$', 'i') },
            { code: new RegExp('^' + escapeRegex(deptName) + '$', 'i') }
          ]
        }))
      : Promise.resolve(null);

    let teacherPromise = Promise.resolve(null);
    if (isModelQueryable(M.Teacher, 'findOne')) {
      const lookup = [];
      if (u.teacherId && OBJECT_ID_RE.test(String(u.teacherId))) {
        lookup.push({ _id: u.teacherId });
      }
      if (u._id && OBJECT_ID_RE.test(String(u._id))) {
        lookup.push({ userId: u._id });
        lookup.push({ _id: u._id });
      }
      if (u.trackId) lookup.push({ trackId: u.trackId });
      if (u.email) lookup.push({ email: u.email });
      if (u.username) lookup.push({ username: u.username });

      const query = {};
      if (u.trackId) query.trackId = u.trackId;
      else if (u.teacherId && OBJECT_ID_RE.test(String(u.teacherId))) query._id = u.teacherId;
      else if (u._id && OBJECT_ID_RE.test(String(u._id))) query._id = u._id;
      if (lookup.length) query.$or = lookup;

      if (query.trackId || query._id || query.$or) {
        teacherPromise = safeExec(M.Teacher.findOne(query));
      }
    }

    const [dept, t] = await Promise.all([deptByNamePromise, teacherPromise]);
    if (dept) {
      deptId = String(dept._id);
      deptName = dept.name || deptName;
    }

    let teacherId = u.teacherId || null;
    let teacherName = u.name || '';
    let trackId = u.trackId || null;

    if (t) {
      teacherId = t._id;
      if (!teacherName) teacherName = t.name || t.fullName || '';
      if (!trackId && t.trackId) trackId = t.trackId;
      if (!deptId && t.deptId) {
        deptId = String(t.deptId);
        deptName = t.deptName || t.department || deptName;
      }
      if (t.isTimeTableCoordinator) isTtc = true;
    }

    if (!teacherId && u.role === 'teacher' && u._id) {
      teacherId = u._id;
    }

    if (deptId && !deptName && isModelQueryable(M.Department, 'findById')) {
      const d = await safeExec(M.Department.findById(deptId));
      if (d) deptName = d.name || d.code || '';
    }

    return { deptId, deptName, isHod, isTtc, teacherId, teacherName, trackId };
  };

  if (!isHttpReq) return compute();
  req._resolvedCallerUserKey = cacheUserKey;
  req._resolvedCallerPromise = compute()
    .then((ctx) => {
      req._resolvedCallerContext = ctx;
      return ctx;
    })
    .finally(() => {
      delete req._resolvedCallerPromise;
    });
  return req._resolvedCallerPromise;
}

/**
 * Authorizes a user to view a class's Production timetable.
 * Rules: VIEW-1, VIEW-2, VIEW-3, VIEW-5, VIEW-6
 *
 * @param {Object} params
 * @param {Object} params.user - Authenticated user object from req.user
 * @param {Object|string} params.classId - Target Class ObjectId or String
 * @param {Object} [params.classDoc] - Pre-fetched Class document (optional)
 * @param {Object} [params.caller] - Caller context from resolveCallerContext (optional)
 * @param {Date} [params.now] - Current timestamp (default: new Date())
 * @returns {Promise<{ allowed: boolean, status: number, code: string, reason: string }>}
 */
async function canViewProductionClass({
  user,
  classId,
  classDoc = null,
  caller = null,
  now = new Date()
} = {}) {
  // 1. Signed-in check (VIEW-1)
  if (!user) {
    return { allowed: false, status: 401, code: 'VIEW-1', reason: 'Authentication required to view timetable (Rule VIEW-1)' };
  }

  // 2. Student check (VIEW-2)
  if (user.role === 'student' || user.kind === 'student') {
    return { allowed: false, status: 403, code: 'VIEW-2', reason: 'Students do not have timetable access; view schedules on student portal (Rule VIEW-2)' };
  }

  // 3. Sudo Admin, Principal, HOD see every department's classes (VIEW-5)
  if (isRealSudoUser(user) || isPrincipalUser(user)) {
    return { allowed: true, status: 200, code: 'VIEW-5', reason: 'Sudo admin / Principal has all-department Production view access (Rule VIEW-5)' };
  }
  const resolvedCaller = caller || await resolveCallerContext({ user });
  if (isHodUserRole(user, resolvedCaller)) {
    return { allowed: true, status: 200, code: 'VIEW-5', reason: 'HOD has all-department Production view access (Rule VIEW-5)' };
  }

  // Fetch class document if not provided
  let cls = classDoc;
  if (!cls && classId) {
    if (isModelQueryable(M.Class, 'findById')) {
      cls = await safeExec(M.Class.findById(classId));
    }
  }

  const classDeptId = cls?.deptId ? String(cls.deptId) : null;
  const userDeptId = resolvedCaller?.deptId ? String(resolvedCaller.deptId) : (user.deptId ? String(user.deptId) : null);

  // 4. Coordinator sees their department's classes (VIEW-5)
  if (classDeptId && (await isCoordinatorForDept(classDeptId, user, resolvedCaller))) {
    return { allowed: true, status: 200, code: 'VIEW-5', reason: 'Department coordinator has Production view access for department classes (Rule VIEW-5)' };
  }

  // 5. Teacher checks (VIEW-3)
  // A teacher sees:
  // - every class of their department
  // - plus the classes of other departments they teach
  if (userDeptId && classDeptId && userDeptId === classDeptId) {
    return { allowed: true, status: 200, code: 'VIEW-3', reason: 'Teacher has Production view access for own department class (Rule VIEW-3)' };
  }

  // Check if teacher teaches in this class in Production
  if (cls?._id || classId) {
    const cid = cls?._id || classId;
    const teacherId = resolvedCaller?.teacherId || user._id;
    const teacherTrackId = user.trackId;
    const teacherNames = [user.name, user.fullName].filter(Boolean);

    try {
      const sec = await getTimetable(cid);
      if (sec && sec.slots) {
        const slots = Object.values(sec.slots || {});
        const teachesInClass = slots.some(s => {
          if (!s) return false;
          if (teacherId && s.teacherId && String(s.teacherId) === String(teacherId)) return true;
          if (teacherTrackId && s.teacherTrackId && s.teacherTrackId === teacherTrackId) return true;
          if (teacherNames.length && s.teacher && teacherNames.some(n => n.toLowerCase() === String(s.teacher).toLowerCase())) return true;
          return false;
        });
        if (teachesInClass) {
          return { allowed: true, status: 200, code: 'VIEW-3', reason: 'Teacher has Production view access for cross-department class they teach (Rule VIEW-3)' };
        }
      }
    } catch (_) {}
  }

  // 6. Active Production share check (VIEW-6, SHR-4)
  if (isModelQueryable(M.WorkspaceShare, 'find')) {
    const targetUserId = user._id;
    const targetDeptId = userDeptId;
    const orConds = [];
    if (targetUserId) orConds.push({ userId: targetUserId });
    if (targetDeptId) orConds.push({ toDeptId: targetDeptId });

    if (orConds.length) {
      try {
        const shares = (await safeExec(M.WorkspaceShare.find({
          $or: orConds,
          status: 'active'
        }))) || [];

        const activeShare = shares.find(sh => {
          if (!sh) return false;
          if (sh.scope !== 'production' && sh.kind !== 'production') return false;
          // Check expiration
          if (sh.expiresAt && new Date(sh.expiresAt).getTime() < now.getTime()) return false;
          if (sh.endsAt && new Date(sh.endsAt).getTime() < now.getTime()) return false;
          // Check class match
          if (sh.classId && String(sh.classId) === String(classId)) return true;
          if (Array.isArray(sh.classIds) && sh.classIds.some(c => String(c) === String(classId))) return true;
          if (Array.isArray(sh.scopeClassIds) && sh.scopeClassIds.some(c => String(c) === String(classId))) return true;
          if (!sh.classId && (!sh.classIds || !sh.classIds.length) && (!sh.scopeClassIds || !sh.scopeClassIds.length)) {
            if (sh.toDeptId && classDeptId && String(sh.toDeptId) === classDeptId) return true;
          }
          return false;
        });

        if (activeShare) {
          return { allowed: true, status: 200, code: 'VIEW-6', reason: 'User has active Production share for class (Rule VIEW-6)' };
        }
      } catch (_) {}
    }
  }

  // Not authorized
  return {
    allowed: false,
    status: 403,
    code: 'VIEW-3',
    reason: 'Access denied. You do not have permission to view this class timetable (Rule VIEW-3 / VIEW-5).'
  };
}

/**
 * Filters a list of classes for the left-rail / selector in Production view.
 * Rules: VIEW-1, VIEW-2, VIEW-3, VIEW-5, VIEW-6
 */
async function filterProductionClassesForUser({
  user,
  classes = [],
  caller = null,
  now = new Date()
} = {}) {
  if (!user || user.role === 'student' || user.kind === 'student') return [];

  // Sudo Admin, Principal, HOD see all classes (VIEW-5)
  if (isRealSudoUser(user) || isPrincipalUser(user)) return classes;
  const resolvedCaller = caller || await resolveCallerContext({ user });
  if (isHodUserRole(user, resolvedCaller)) return classes;

  const userDeptId = resolvedCaller?.deptId ? String(resolvedCaller.deptId) : (user.deptId ? String(user.deptId) : null);
  const teacherId = resolvedCaller?.teacherId || user._id;
  const teacherTrackId = user.trackId;
  const teacherNames = [user.name, user.fullName].filter(Boolean);

  // Pre-load active production shares for this user
  let sharedClassIds = new Set();
  if (isModelQueryable(M.WorkspaceShare, 'find')) {
    const orConds = [];
    if (user._id) orConds.push({ userId: user._id });
    if (userDeptId) orConds.push({ toDeptId: userDeptId });
    if (orConds.length) {
      try {
        const shares = (await safeExec(M.WorkspaceShare.find({
          $or: orConds,
          status: 'active'
        }))) || [];
        shares.forEach(sh => {
          if (!sh) return;
          if (sh.expiresAt && new Date(sh.expiresAt).getTime() < now.getTime()) return;
          if (sh.scope === 'production' || sh.kind === 'production') {
            if (sh.classId) sharedClassIds.add(String(sh.classId));
            (sh.classIds || []).forEach(cid => cid && sharedClassIds.add(String(cid)));
            (sh.scopeClassIds || []).forEach(cid => cid && sharedClassIds.add(String(cid)));
          }
        });
      } catch (_) {}
    }
  }

  // Pre-load sections to find cross-dept classes taught by this teacher
  let crossDeptTaughtClassIds = new Set();
  try {
    // Only inspect candidate classes outside the user's own department (own dept classes are already granted)
    const otherDeptClasses = userDeptId
      ? classes.filter(c => c && c.deptId && String(c.deptId) !== userDeptId)
      : classes;
    const candidateClassIds = otherDeptClasses.map(c => c._id).filter(Boolean);

    if (candidateClassIds.length > 0) {
      // Fast targeted path: Query section timetables directly for candidate classes (projecting classId & slots only)
      const secDocs = isModelQueryable(M.SectionTimetable, 'find')
        ? await safeExec(M.SectionTimetable.find({ classId: { $in: candidateClassIds } }, { classId: 1, slots: 1 }).lean())
        : [];

      (secDocs || []).forEach(sec => {
        if (!sec || !sec.slots) return;
        const slots = Object.values(sec.slots || {});
        const teaches = slots.some(s => {
          if (!s) return false;
          if (teacherId && s.teacherId && String(s.teacherId) === String(teacherId)) return true;
          if (teacherTrackId && s.teacherTrackId && s.teacherTrackId === teacherTrackId) return true;
          if (teacherNames.length && s.teacher && teacherNames.some(n => n.toLowerCase() === String(s.teacher).toLowerCase())) return true;
          return false;
        });
        if (teaches) {
          crossDeptTaughtClassIds.add(String(sec.classId));
        }
      });
    }
  } catch (_) {}

  return classes.filter(cls => {
    const cid = String(cls._id);
    const cDept = cls.deptId ? String(cls.deptId) : null;

    // Own department classes
    if (userDeptId && cDept && userDeptId === cDept) return true;
    // Cross-department class where teacher teaches (VIEW-3)
    if (crossDeptTaughtClassIds.has(cid)) return true;
    // Shared class (VIEW-6)
    if (sharedClassIds.has(cid)) return true;

    return false;
  });
}

module.exports = {
  NINETY_DAYS_MS,
  isModelQueryable,
  isRealSudoUser,
  isPrincipalUser,
  isHodUserRole,
  normalizeShareLevel,
  isShareExpired,
  getAllowedShareClassIds,
  generateShareCode,
  ensureShareCode,
  hasExplicitTimetableGrant,
  hasFullTimetableAccess,
  requireFullTimetableAccess,
  resolveShareLinkTarget,
  resolveDeptCoordinator,
  isCoordinatorForDept,
  isCoordinatorForAnyDept,
  resolveActiveShareForUser,
  getActiveSharesForUser,
  resolveCallerContext,
  checkOwnSubjectOps,
  checkWorkspacePermission,
  canViewProductionClass,
  filterProductionClassesForUser,
  logPermissionRefusal
};
