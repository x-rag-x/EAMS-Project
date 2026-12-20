'use strict';

const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const asyncHandler = require('../utils/asyncHandler');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/timetableShare.schema');
const M = require('../models');
const ttAccess = require('../services/ttAccess');
const { getEffective } = require('../services/timetableEffective');
const { computeSlotHash } = require('../services/shareCrypto');
const { broadcastToDraft } = require('../services/timetable.socket');
const { sanitizeToObjectId, sanitizeToString } = require('../utils/sanitizeQuery');
const { logAction } = require('../utils/logAction');

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function rejectStudent(req, res) {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required (Rule VIEW-1)', code: 'VIEW-1' });
    return true;
  }
  if (req.user.role === 'student' || req.user.kind === 'student') {
    res.status(403).json({ error: 'Students do not have timetable share access (Rule VIEW-2)', code: 'VIEW-2' });
    return true;
  }
  return false;
}

async function resolveWorkspaceByRef(ref) {
  if (!ref) return null;
  const raw = sanitizeToString(ref);
  if (mongoose.isValidObjectId(raw)) {
    const byId = await M.TimetableWorkspace.findById(raw).lean();
    if (byId) return byId;
  }
  return M.TimetableWorkspace.findOne({ trackId: raw }).lean();
}

async function resolveClassByRef(ref) {
  if (!ref) return null;
  const raw = sanitizeToString(ref);
  if (mongoose.isValidObjectId(raw)) {
    const byId = await M.Class.findById(raw).lean();
    if (byId) return byId;
  }
  return M.Class.findOne({
    $or: [{ classTrackId: raw }, { trackId: raw }]
  }).lean();
}

function shareMatchesCaller(share, user, caller) {
  if (!share || !user) return false;
  if (share.userId) {
    const mine = new Set(
      [user._id, user.teacherId, user.trackId, caller?.teacherId, caller?.trackId]
        .filter(Boolean)
        .map(String)
    );
    return mine.has(String(share.userId));
  }
  const shareDept = share.toDeptId || share.targetDeptId;
  if (shareDept && caller?.deptId && String(shareDept) === String(caller.deptId)) {
    return true;
  }
  return false;
}

async function resolveVerifiedShareByCode(shareCode, user, caller, { workspaceId = null, classId = null } = {}) {
  if (!shareCode) return { ok: true, share: null };
  const share = await M.WorkspaceShare.findOne({ shareCode: String(shareCode).trim() }).lean();
  if (!share) {
    return { ok: false, status: 404, code: 'SHR-NOT-FOUND', reason: 'Share link not found or invalid.' };
  }
  if (share.status !== 'active' || ttAccess.isShareExpired(share)) {
    return { ok: false, status: 403, code: 'SHR-4', reason: 'This share link has expired or been revoked.' };
  }
  const isPrivileged = ttAccess.isRealSudoUser(user) || ttAccess.isPrincipalUser(user);
  let isCoordForShareDept = false;
  if (!isPrivileged && !shareMatchesCaller(share, user, caller) && share.workspaceId) {
    const wsDoc = await M.TimetableWorkspace.findById(share.workspaceId).select('deptId').lean();
    if (wsDoc && wsDoc.deptId) {
      isCoordForShareDept = await ttAccess.isCoordinatorForDept(wsDoc.deptId, user, caller);
    }
  }
  if (!shareMatchesCaller(share, user, caller) && !isPrivileged && !isCoordForShareDept) {
    return { ok: false, status: 403, code: 'SHR-USER-MISMATCH', reason: 'This share link belongs to another user.' };
  }
  if (workspaceId && String(share.workspaceId) !== String(workspaceId)) {
    return { ok: false, status: 403, code: 'SHR-2', reason: 'Share link does not match this workspace.' };
  }
  if (classId) {
    const allowedIds = ttAccess.getAllowedShareClassIds(share);
    if (allowedIds.length > 0 && !allowedIds.includes(String(classId))) {
      return { ok: false, status: 403, code: 'SHR-2', reason: 'Class is not within this share link scope.' };
    }
  }
  return { ok: true, share };
}

async function buildCommentCountsMap(workspaceId, classIds) {
  const counts = {};
  if (!workspaceId || !M.WorkspaceComment) return counts;
  const filter = { workspaceId };
  if (Array.isArray(classIds) && classIds.length) {
    filter['anchor.classId'] = { $in: classIds };
  }
  const rows = await M.WorkspaceComment.find(filter)
    .select('anchor.classId anchor.slotKey status')
    .lean();
  for (const r of rows || []) {
    const cid = r?.anchor?.classId ? String(r.anchor.classId) : 'workspace';
    const sk = r?.anchor?.slotKey || '';
    if (!sk) continue;
    const key = `${cid}:${sk}`;
    if (!counts[key]) counts[key] = { open: 0, resolved: 0, total: 0 };
    counts[key].total += 1;
    if (r.status === 'resolved') counts[key].resolved += 1;
    else counts[key].open += 1;
  }
  return counts;
}

async function buildSharePayload({ workspace, perm, share, caller, targetClassId = null }) {
  const allowedIds = perm?.capabilities?.allowedClassIds || [];
  let wsClassIds = (workspace.classIds || []).map(String);
  if (allowedIds.length > 0 && !perm?.capabilities?.isCoordinator && !perm?.capabilities?.isSudoAdmin && !perm?.capabilities?.isPrincipal) {
    wsClassIds = wsClassIds.filter(id => allowedIds.includes(id));
  }
  if (!wsClassIds.length && allowedIds.length > 0) {
    wsClassIds = allowedIds;
  }
  if (targetClassId && !wsClassIds.includes(String(targetClassId))) {
    if (!allowedIds.length || allowedIds.includes(String(targetClassId))) {
      wsClassIds.push(String(targetClassId));
    }
  }

  const [classDocs, effectiveList, timingSets, commentCounts] = await Promise.all([
    wsClassIds.length ? M.Class.find({ _id: { $in: wsClassIds } }).lean() : Promise.resolve([]),
    wsClassIds.length
      ? getEffective({
          env: 'development',
          workspaceId: workspace.trackId || workspace._id,
          classIds: wsClassIds,
          showUntouched: true
        })
      : Promise.resolve([]),
    M.TimingSet.find({}).lean(),
    buildCommentCountsMap(workspace._id, wsClassIds)
  ]);

  const classMap = new Map((classDocs || []).map(c => [String(c._id), c]));
  const effMap = new Map((effectiveList || []).map(e => [String(e.classId), e]));

  const classes = wsClassIds.map(cid => {
    const c = classMap.get(cid) || {};
    const eff = effMap.get(cid) || {};
    return {
      _id: cid,
      classId: cid,
      name: eff.className || c.name || 'Class',
      trackId: c.classTrackId || c.trackId || '',
      deptCode: c.deptCode || '',
      batch: c.batch || '',
      section: c.section || '',
      timingSetCode: c.timingSetCode || 'SET_1',
      slots: eff.slots || {},
      _source: eff._source === 'workspace' ? 'development' : (eff._source || 'production'),
      draftState: eff._state || 'editing'
    };
  }).sort((a, b) => String(a.name).localeCompare(String(b.name), 'en', { numeric: true }));

  const shareCode = share ? await ttAccess.ensureShareCode(share) : '';
  const shareLvl = perm?.shareLevel || (share ? ttAccess.normalizeShareLevel(share.level) : (perm?.capabilities?.isCoordinator ? 'edit' : 'view'));
  const canComment = Boolean(perm?.capabilities?.canComment);
  const isTtc = Boolean(perm?.capabilities?.isAnyCoordinator || perm?.capabilities?.isCoordinator);

  const selectedClassId = (targetClassId && classes.some(c => c._id === String(targetClassId)))
    ? String(targetClassId)
    : (classes[0]?._id || null);

  return {
    ok: true,
    workspace: {
      _id: String(workspace._id),
      trackId: workspace.trackId || '',
      name: workspace.name || 'Shared Workspace',
      deptName: workspace.deptName || '',
      academicYear: workspace.academicYear || '',
      semester: workspace.semester || '',
      status: workspace.status || 'open'
    },
    share: share ? {
      _id: String(share._id),
      shareCode,
      level: shareLvl,
      scope: share.scope || 'workspace',
      expiresAt: share.expiresAt || share.endsAt || null,
      sharedBy: share.sharedBy || null,
      sharedAt: share.sharedAt || null,
      note: share.note || '',
      allowedClassIds: allowedIds
    } : null,
    access: {
      level: shareLvl,
      canComment,
      canEdit: Boolean(perm?.capabilities?.canEditSlots || perm?.capabilities?.canFillSlots),
      isReadOnly: true,
      isCoordinator: isTtc,
      role: perm?.role || `share:${shareLvl}`
    },
    classes,
    timingSets: timingSets || [],
    selectedClassId,
    commentCounts
  };
}

// ── GET /api/timetable/share/mine ──
router.get('/mine', authMiddleware, validate(S['GET /mine']), asyncHandler(async (req, res) => {
  if (rejectStudent(req, res)) return;
  const caller = await ttAccess.resolveCallerContext(req);
  const isTtc = await ttAccess.isCoordinatorForAnyDept(req.user, caller);
  const shares = await ttAccess.getActiveSharesForUser(req.user, caller);

  if (!shares.length) {
    return res.json({ ok: true, isCoordinator: isTtc, shares: [] });
  }

  const wsIds = [...new Set(shares.map(s => s.workspaceId).filter(Boolean).map(String))];
  const allClassIds = [...new Set(shares.flatMap(s => ttAccess.getAllowedShareClassIds(s)))];

  const [workspaces, classDocs] = await Promise.all([
    wsIds.length ? M.TimetableWorkspace.find({ _id: { $in: wsIds }, status: 'open' }).lean() : Promise.resolve([]),
    allClassIds.length ? M.Class.find({ _id: { $in: allClassIds } }).select('_id name classTrackId deptCode batch section').lean() : Promise.resolve([])
  ]);

  const wsMap = new Map((workspaces || []).map(w => [String(w._id), w]));
  const clsMap = new Map((classDocs || []).map(c => [String(c._id), c]));

  const items = [];
  for (const s of shares) {
    const ws = wsMap.get(String(s.workspaceId));
    if (!ws) continue;
    const shareCode = await ttAccess.ensureShareCode(s);
    const sObj = { ...s, shareCode };
    const allowedIds = ttAccess.getAllowedShareClassIds(sObj);
    const shareUrl = ttAccess.resolveShareLinkTarget(sObj, { workspace: ws, isCoordinator: isTtc });
    items.push({
      _id: String(s._id),
      shareCode,
      shareUrl,
      level: ttAccess.normalizeShareLevel(s.level),
      rawLevel: s.level,
      scope: s.scope || 'workspace',
      expiresAt: s.expiresAt || s.endsAt || null,
      sharedBy: s.sharedBy || null,
      note: s.note || '',
      workspace: {
        _id: String(ws._id),
        trackId: ws.trackId || '',
        name: ws.name || 'Workspace',
        deptName: ws.deptName || '',
        academicYear: ws.academicYear || '',
        semester: ws.semester || '',
        classCount: (ws.classIds || []).length
      },
      classes: allowedIds.map(id => {
        const c = clsMap.get(id);
        return c ? { _id: String(c._id), name: c.name, trackId: c.classTrackId || '', deptCode: c.deptCode || '' } : { _id: id, name: 'Class' };
      })
    });
  }

  res.json({ ok: true, isCoordinator: isTtc, shares: items });
}));

// ── GET /api/timetable/share/workspace/:wkspid ──
async function handleShareWorkspaceGet(req, res) {
  if (rejectStudent(req, res)) return;
  const ws = await resolveWorkspaceByRef(req.params.wkspid);
  if (!ws || ws.status === 'archived') {
    return res.status(404).json({ error: 'Shared workspace not found or archived.' });
  }
  const caller = await ttAccess.resolveCallerContext(req);
  const shareCode = req.query.shareCode ? String(req.query.shareCode).trim() : '';
  const requestedClassId = req.query.classId ? sanitizeToObjectId(req.query.classId) : null;

  if (shareCode) {
    const codeCheck = await resolveVerifiedShareByCode(shareCode, req.user, caller, {
      workspaceId: ws._id,
      classId: requestedClassId
    });
    if (!codeCheck.ok) {
      return res.status(codeCheck.status).json({ error: codeCheck.reason, code: codeCheck.code });
    }
  }

  const perm = await ttAccess.checkWorkspacePermission({
    user: req.user,
    caller,
    workspace: ws,
    classId: requestedClassId,
    action: 'view'
  });
  if (!perm.allowed) {
    await ttAccess.logPermissionRefusal(req, 'share:view_workspace', perm, { workspaceId: ws._id, classId: requestedClassId });
    return res.status(perm.status || 403).json({ error: perm.reason || 'Access denied', code: perm.code || 'SHR-2' });
  }

  const payload = await buildSharePayload({
    workspace: ws,
    perm,
    share: perm.share || null,
    caller,
    targetClassId: requestedClassId
  });
  return res.json(payload);
}

router.get('/workspace/:wkspid', authMiddleware, validate(S['GET /workspace/:wkspid']), asyncHandler(handleShareWorkspaceGet));
// Legacy typo route redirected permanently to canonical /workspace/:wkspid
router.get('/workpace/:wkspid', validate(S['GET /workspace/:wkspid']), (req, res) => {
  const qsIdx = req.originalUrl.indexOf('?');
  const qs = qsIdx >= 0 ? req.originalUrl.slice(qsIdx) : '';
  return res.redirect(308, `/api/timetable/share/workspace/${encodeURIComponent(req.params.wkspid)}${qs}`);
});

// ── GET /api/timetable/share/class/:clsid ──
router.get('/class/:clsid', authMiddleware, validate(S['GET /class/:clsid']), asyncHandler(async (req, res) => {
  if (rejectStudent(req, res)) return;
  const cls = await resolveClassByRef(req.params.clsid);
  if (!cls) {
    return res.status(404).json({ error: 'Shared class not found.' });
  }
  const caller = await ttAccess.resolveCallerContext(req);
  const shareCode = req.query.shareCode ? String(req.query.shareCode).trim() : '';
  const wsIdParam = req.query.wsId ? sanitizeToObjectId(req.query.wsId) : null;

  let chosenShare = null;
  let ws = null;

  if (shareCode) {
    const codeCheck = await resolveVerifiedShareByCode(shareCode, req.user, caller, {
      workspaceId: wsIdParam,
      classId: cls._id
    });
    if (!codeCheck.ok) {
      return res.status(codeCheck.status).json({ error: codeCheck.reason, code: codeCheck.code });
    }
    chosenShare = codeCheck.share;
    ws = await M.TimetableWorkspace.findById(chosenShare.workspaceId).lean();
  } else {
    const activeShares = await ttAccess.getActiveSharesForUser(req.user, caller);
    const matching = activeShares.filter(s => {
      if (wsIdParam && String(s.workspaceId) !== String(wsIdParam)) return false;
      const ids = ttAccess.getAllowedShareClassIds(s);
      return ids.length === 0 || ids.includes(String(cls._id));
    });
    const weight = s => {
      const l = ttAccess.normalizeShareLevel(s.level);
      return l === 'edit' ? 3 : (l === 'comment' ? 2 : 1);
    };
    matching.sort((a, b) => weight(b) - weight(a));
    for (const sh of matching) {
      const candidateWs = await M.TimetableWorkspace.findOne({ _id: sh.workspaceId, status: 'open' }).lean();
      if (!candidateWs) continue;
      const ids = ttAccess.getAllowedShareClassIds(sh);
      if (ids.length === 0 && Array.isArray(candidateWs.classIds) && candidateWs.classIds.length > 0 && !candidateWs.classIds.some(id => String(id) === String(cls._id))) {
        continue;
      }
      chosenShare = sh;
      ws = candidateWs;
      break;
    }
    if (!ws && wsIdParam) {
      ws = await M.TimetableWorkspace.findById(wsIdParam).lean();
    }
    if (!ws) {
      // Coordinator / HoD / Sudo opening a class's default workspace via share link
      const isFull = await ttAccess.hasFullTimetableAccess(req.user, caller);
      if (isFull && cls.deptId) {
        ws = await M.TimetableWorkspace.findOne({ deptId: cls.deptId, isDefault: true, status: 'open' }).lean();
      }
    }
  }

  if (!ws || ws.status === 'archived') {
    return res.status(403).json({ error: 'You do not have an active share for this class.', code: 'SHR-2' });
  }

  const perm = await ttAccess.checkWorkspacePermission({
    user: req.user,
    caller,
    workspace: ws,
    classId: cls._id,
    action: 'view'
  });
  if (!perm.allowed) {
    await ttAccess.logPermissionRefusal(req, 'share:view_class', perm, { workspaceId: ws._id, classId: cls._id });
    return res.status(perm.status || 403).json({ error: perm.reason || 'Access denied', code: perm.code || 'SHR-2' });
  }

  const payload = await buildSharePayload({
    workspace: ws,
    perm,
    share: chosenShare || perm.share || null,
    caller,
    targetClassId: cls._id
  });
  // Class share URL focuses on that specific class
  payload.classes = payload.classes.filter(c => c._id === String(cls._id));
  payload.selectedClassId = String(cls._id);
  return res.json(payload);
}));

// ── GET /api/timetable/share/code/:shareCode ──
router.get('/code/:shareCode', authMiddleware, validate(S['GET /code/:shareCode']), asyncHandler(async (req, res) => {
  if (rejectStudent(req, res)) return;
  const caller = await ttAccess.resolveCallerContext(req);
  const requestedClassId = req.query.classId ? sanitizeToObjectId(req.query.classId) : null;
  const codeCheck = await resolveVerifiedShareByCode(req.params.shareCode, req.user, caller, {
    classId: requestedClassId
  });
  if (!codeCheck.ok) {
    return res.status(codeCheck.status).json({ error: codeCheck.reason, code: codeCheck.code });
  }
  const share = codeCheck.share;
  const ws = await M.TimetableWorkspace.findById(share.workspaceId).lean();
  if (!ws || ws.status === 'archived') {
    return res.status(404).json({ error: 'Shared workspace not found or archived.' });
  }
  const perm = await ttAccess.checkWorkspacePermission({
    user: req.user,
    caller,
    workspace: ws,
    share,
    classId: requestedClassId,
    action: 'view'
  });
  if (!perm.allowed) {
    return res.status(perm.status || 403).json({ error: perm.reason || 'Access denied', code: perm.code || 'SHR-2' });
  }
  const allowedIds = ttAccess.getAllowedShareClassIds(share);
  const targetClassId = requestedClassId || (allowedIds.length === 1 ? allowedIds[0] : null);
  const payload = await buildSharePayload({
    workspace: ws,
    perm,
    share,
    caller,
    targetClassId
  });
  payload.targetType = allowedIds.length === 1 ? 'class' : 'workspace';
  return res.json(payload);
}));

// ── Special Linked Comment API (linked directly with main timetable page matrix) ──

router.get('/comments', authMiddleware, validate(S['GET /comments']), asyncHandler(async (req, res) => {
  if (rejectStudent(req, res)) return;
  const ws = await resolveWorkspaceByRef(req.query.workspaceId);
  if (!ws) return res.status(404).json({ error: 'Workspace not found' });

  const caller = await ttAccess.resolveCallerContext(req);
  const classId = req.query.classId ? sanitizeToObjectId(req.query.classId) : null;
  const shareCode = req.query.shareCode ? String(req.query.shareCode).trim() : '';

  if (shareCode) {
    const codeCheck = await resolveVerifiedShareByCode(shareCode, req.user, caller, {
      workspaceId: ws._id,
      classId
    });
    if (!codeCheck.ok) {
      return res.status(codeCheck.status).json({ error: codeCheck.reason, code: codeCheck.code });
    }
  }

  const perm = await ttAccess.checkWorkspacePermission({
    user: req.user,
    caller,
    workspace: ws,
    classId,
    action: 'view'
  });
  if (!perm.allowed) {
    return res.status(perm.status || 403).json({ error: perm.reason || 'Access denied', code: perm.code || 'SHR-2' });
  }

  const allowedClassIds = perm?.capabilities?.allowedClassIds || [];
  const filter = { workspaceId: ws._id };
  if (classId) {
    filter['anchor.classId'] = classId;
  } else if (!perm?.capabilities?.isCoordinator && !perm?.capabilities?.isSudoAdmin && !perm?.capabilities?.isPrincipal && allowedClassIds.length > 0) {
    filter['anchor.classId'] = { $in: allowedClassIds };
  }
  if (req.query.slotKey) filter['anchor.slotKey'] = String(req.query.slotKey).trim();
  if (req.query.status) filter.status = req.query.status;

  const comments = await M.WorkspaceComment.find(filter).sort({ createdAt: 1 }).lean();

  const draftCache = new Map();
  for (const comment of comments) {
    if (comment.anchor?.type === 'slot' && comment.anchor.slotKey && comment.anchor.classId) {
      const cKey = String(comment.anchor.classId);
      if (!draftCache.has(cKey)) {
        const draftDoc = await M.WorkspaceClassDraft.findOne({
          workspaceId: ws._id,
          classId: comment.anchor.classId
        }).lean();
        draftCache.set(cKey, draftDoc || null);
      }
      const dDoc = draftCache.get(cKey);
      const currentSlot = (dDoc?.grid || []).find(s => `${s.day}_${s.period}` === comment.anchor.slotKey || s.slotKey === comment.anchor.slotKey);
      if (currentSlot && comment.anchor.slotHash) {
        comment.slotChanged = (comment.anchor.slotHash !== computeSlotHash(currentSlot));
      } else {
        comment.slotChanged = false;
      }
    }
  }

  const countsBySlot = await buildCommentCountsMap(ws._id, classId ? [classId] : (allowedClassIds.length ? allowedClassIds : []));
  res.json({ ok: true, workspaceId: String(ws._id), comments, countsBySlot });
}));

router.post('/comments', authMiddleware, validate(S['POST /comments']), asyncHandler(async (req, res) => {
  if (rejectStudent(req, res)) return;
  const ws = await resolveWorkspaceByRef(req.body.workspaceId);
  if (!ws) return res.status(404).json({ error: 'Workspace not found' });

  const caller = await ttAccess.resolveCallerContext(req);
  const anchorIn = req.body.anchor || {};
  const classId = sanitizeToObjectId(anchorIn.classId || req.body.classId || '') || null;
  const slotKey = String(anchorIn.slotKey || req.body.slotKey || '').trim();
  const anchorType = anchorIn.type || (slotKey ? 'slot' : (classId ? 'class' : 'workspace'));
  const shareCode = req.body.shareCode ? String(req.body.shareCode).trim() : '';

  let verifiedShare = undefined;
  if (shareCode) {
    const codeCheck = await resolveVerifiedShareByCode(shareCode, req.user, caller, {
      workspaceId: ws._id,
      classId
    });
    if (!codeCheck.ok) {
      return res.status(codeCheck.status).json({ error: codeCheck.reason, code: codeCheck.code });
    }
    verifiedShare = codeCheck.share;
    const lvl = ttAccess.normalizeShareLevel(verifiedShare.level);
    if (lvl !== 'comment' && lvl !== 'edit') {
      return res.status(403).json({ error: 'View-only sharees cannot post comments (Rule SHR-2)', code: 'SHR-2' });
    }
  }

  const perm = await ttAccess.checkWorkspacePermission({
    user: req.user,
    caller,
    workspace: ws,
    share: verifiedShare,
    classId,
    action: 'comment'
  });
  if (!perm.allowed) {
    await ttAccess.logPermissionRefusal(req, 'share:comment', perm, { workspaceId: ws._id, classId });
    return res.status(perm.status || 403).json({ error: perm.reason || 'Comment permission denied', code: perm.code || 'SHR-2' });
  }

  const rawBody = String(req.body.body || '').trim();
  if (!rawBody) return res.status(400).json({ error: 'Comment body is required' });
  const sanitizedBody = escapeHtml(rawBody);

  let slotHash = '';
  if (anchorType === 'slot' && classId && slotKey) {
    let currentSlot = null;
    const draftDoc = await M.WorkspaceClassDraft.findOne({ workspaceId: ws._id, classId }).lean();
    if (draftDoc) {
      currentSlot = (draftDoc.grid || []).find(s => `${s.day}_${s.period}` === slotKey || s.slotKey === slotKey);
    }
    if (!currentSlot) {
      const prodList = await getEffective({ env: 'production', classIds: [classId] }).catch(() => []);
      const prodSlots = prodList?.[0]?.slots || {};
      currentSlot = prodSlots[slotKey] || null;
    }
    if (currentSlot) {
      slotHash = computeSlotHash(currentSlot);
    }
  }

  const draftId = sanitizeToObjectId(req.body.draftId || '') || ws._id;
  const comment = await M.WorkspaceComment.create({
    workspaceId: ws._id,
    draftId,
    anchor: {
      type: anchorType,
      classId,
      slotKey,
      slotHash,
      headTrackId: anchorIn.headTrackId || ''
    },
    threadId: sanitizeToObjectId(req.body.threadId || '') || null,
    parentId: sanitizeToObjectId(req.body.parentId || '') || null,
    body: sanitizedBody,
    authorId: req.user._id,
    authorName: req.user.fullName || req.user.name || 'Muster User',
    mentions: [],
    status: 'open'
  });

  const commentEvent = {
    type: 'COMMENT_ADDED',
    workspaceId: String(ws._id),
    draftId: String(draftId),
    classId: classId ? String(classId) : '',
    slotKey,
    comment
  };
  try {
    broadcastToDraft(ws._id, commentEvent);
    if (String(draftId) !== String(ws._id)) {
      broadcastToDraft(draftId, commentEvent);
    }
  } catch (_) {}

  await logAction(
    req.user.trackId || req.user._id,
    req.user.fullName || req.user.name || 'Muster User',
    req.user.role || 'teacher',
    'Shared Timetable Comment Added',
    `Commented on workspace ${ws.trackId || ws._id}${slotKey ? ` (${slotKey})` : ''}`,
    'data',
    'info',
    req.ip,
    req.user.sessionId,
    { module: 'timetable', subType: 'share-comment-add', workspaceId: ws._id, classId, slotKey }
  ).catch(() => {});

  res.status(201).json({ ok: true, comment });
}));

router.patch('/comments/:commentId/resolve', authMiddleware, validate(S['PATCH /comments/:commentId/resolve']), asyncHandler(async (req, res) => {
  if (rejectStudent(req, res)) return;
  const comment = await M.WorkspaceComment.findById(req.params.commentId);
  if (!comment) return res.status(404).json({ error: 'Comment not found' });

  const ws = await M.TimetableWorkspace.findById(comment.workspaceId).lean();
  if (!ws) return res.status(404).json({ error: 'Workspace not found' });

  const caller = await ttAccess.resolveCallerContext(req);
  const shareCode = req.body?.shareCode ? String(req.body.shareCode).trim() : '';
  const classId = comment.anchor?.classId || null;

  let verifiedShare = undefined;
  if (shareCode) {
    const codeCheck = await resolveVerifiedShareByCode(shareCode, req.user, caller, {
      workspaceId: ws._id,
      classId
    });
    if (!codeCheck.ok) {
      return res.status(codeCheck.status).json({ error: codeCheck.reason, code: codeCheck.code });
    }
    verifiedShare = codeCheck.share;
    const lvl = ttAccess.normalizeShareLevel(verifiedShare.level);
    if (lvl !== 'comment' && lvl !== 'edit') {
      return res.status(403).json({ error: 'View-only sharees cannot resolve comments (Rule SHR-2)', code: 'SHR-2' });
    }
  }

  const perm = await ttAccess.checkWorkspacePermission({
    user: req.user,
    caller,
    workspace: ws,
    share: verifiedShare,
    classId,
    action: 'comment'
  });
  if (!perm.allowed) {
    return res.status(perm.status || 403).json({ error: perm.reason || 'Comment permission denied', code: perm.code || 'SHR-2' });
  }

  comment.status = 'resolved';
  comment.resolvedBy = req.user._id;
  comment.resolvedAt = new Date();
  await comment.save();

  const resolveEvent = {
    type: 'COMMENT_RESOLVED',
    workspaceId: String(ws._id),
    draftId: comment.draftId ? String(comment.draftId) : String(ws._id),
    classId: classId ? String(classId) : '',
    slotKey: comment.anchor?.slotKey || '',
    commentId: comment._id
  };
  try {
    broadcastToDraft(ws._id, resolveEvent);
    if (comment.draftId && String(comment.draftId) !== String(ws._id)) {
      broadcastToDraft(comment.draftId, resolveEvent);
    }
  } catch (_) {}

  res.json({ ok: true, comment });
}));

module.exports = router;
