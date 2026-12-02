/**
 * services/submitLock.js
 * Phase 8.4 (Rules SHR-6, SCR-6):
 * - Enforces draft edit lock while a class draft is in 'submitted' state.
 * - Resolves approving HODs (class dept + every external teacher dept in submitted slots)
 *   and creates scoped commenter WorkspaceShares for them.
 * - Unlocks drafts back to 'editing' and revokes approving HOD shares on rejection/withdrawal
 *   (also called by Phase 9 approval outcomes).
 */

'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const TTBlocks = require('../utils/spanBlocks');
const ttAccess = require('./ttAccess');
const { resolveHodTeacher } = require('../utils/timetableResolver');

async function safeExec(q) {
  if (!q) return null;
  if (typeof q.lean === 'function') q = q.lean();
  if (q && typeof q.exec === 'function') return q.exec();
  return q;
}

/**
 * Checks whether any target class draft in workspaceId is locked ('submitted').
 */
async function assertDraftsEditable(workspaceId, classIds = []) {
  if (!workspaceId) {
    return { ok: true, lockedClassIds: [] };
  }
  if (!ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find')) {
    return {
      ok: false,
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      error: 'WorkspaceClassDraft store is currently unavailable'
    };
  }
  const cleanIds = (classIds || []).filter(Boolean).map(String);
  const filter = cleanIds.length > 0
    ? { workspaceId, classId: { $in: cleanIds } }
    : { workspaceId };

  const drafts = (await safeExec(M.WorkspaceClassDraft.find(filter))) || [];
  const locked = drafts.filter(d => d && ['submitted', 'approved', 'committed'].includes(d.state));
  if (locked.length > 0) {
    return {
      ok: false,
      status: 409,
      code: 'SCR-6',
      error: 'Draft is locked after submit for HoD approval (Rule SCR-6)',
      classIds: locked.map(d => String(d.classId)),
      classNames: locked.map(d => d.className || String(d.classId))
    };
  }
  return { ok: true, lockedClassIds: [] };
}

async function assertDraftsEditableOrThrow(workspaceId, classIds = []) {
  const check = await assertDraftsEditable(workspaceId, classIds);
  if (!check.ok) {
    const err = new Error(check.error);
    err.statusCode = check.status || 409;
    err.code = check.code || 'SCR-6';
    err.classIds = check.classIds;
    throw err;
  }
  return check;
}

/**
 * Collects departments that must approve (PUB-4) vs departments that only hold
 * an external sibling section in a combined class and are notify-only (PUB-14).
 */
async function resolveDeptEntry(deptIdStr, classIdSet) {
  let deptName = '';
  if (ttAccess.isModelQueryable(M.Department, 'findById')) {
    try {
      const deptDoc = await safeExec(M.Department.findById(deptIdStr));
      if (deptDoc && deptDoc.name) deptName = deptDoc.name;
    } catch (_) {}
  }
  let hod = null;
  try {
    hod = await resolveHodTeacher(deptIdStr);
  } catch (_) {}
  return {
    deptId: deptIdStr,
    deptName,
    hodId: hod?._id || null,
    hodName: hod?.fullName || hod?.name || '',
    classIds: Array.from(classIdSet || [])
  };
}

function buildTeacherDeptMap(teachers = []) {
  const map = new Map();
  for (const t of teachers) {
    if (!t || !t.deptId) continue;
    if (t._id) map.set(String(t._id), String(t.deptId));
    if (t.trackId) map.set(String(t.trackId).trim().toLowerCase(), String(t.deptId));
    if (t.fullName) map.set(String(t.fullName).trim().toLowerCase(), String(t.deptId));
    if (t.name) map.set(String(t.name).trim().toLowerCase(), String(t.deptId));
  }
  return map;
}

function collectSlotTeacherDepts(slot, teacherDeptMap) {
  const found = [];
  if (!slot) return found;
  if (slot.teacherDeptId) found.push(String(slot.teacherDeptId));
  const idFields = [slot.teacherId, slot.theoryTeacherId, slot.labTeacherId];
  for (const rawId of idFields) {
    if (!rawId) continue;
    const hit = teacherDeptMap.get(String(rawId));
    if (hit) found.push(hit);
  }
  const strFields = [slot.teacherTrackId, slot.teacher, slot.theoryTeacher, slot.labTeacher];
  for (const rawStr of strFields) {
    if (!rawStr) continue;
    const hit = teacherDeptMap.get(String(rawStr).trim().toLowerCase());
    if (hit) found.push(hit);
  }
  return found;
}

async function collectApprovingDepts({
  workspace,
  drafts = [],
  classDocs = [],
  addedCombinedClassIds = [],
  primaryClassIds = null
} = {}) {
  const classDeptById = new Map();
  for (const c of (classDocs || [])) {
    if (c && c._id && c.deptId) classDeptById.set(String(c._id), String(c.deptId));
  }

  let teachers = [];
  if (ttAccess.isModelQueryable(M.Teacher, 'find')) {
    teachers = (await safeExec(M.Teacher.find({}))) || [];
  }
  const teacherDeptMap = buildTeacherDeptMap(teachers);

  const addedSet = new Set((addedCombinedClassIds || []).filter(Boolean).map(String));
  const primarySet = Array.isArray(primaryClassIds) && primaryClassIds.length > 0
    ? new Set(primaryClassIds.filter(Boolean).map(String))
    : new Set((drafts || []).filter(d => d && d.classId && !addedSet.has(String(d.classId))).map(d => String(d.classId)));

  const wsDeptId = workspace?.deptId ? String(workspace.deptId) : '';
  const primaryCombinedGroups = new Set();
  for (const d of (drafts || [])) {
    if (!d || !d.classId) continue;
    const cId = String(d.classId);
    const ownDept = classDeptById.get(cId) || (d.deptId ? String(d.deptId) : '') || wsDeptId;
    const isExtCombined = addedSet.has(cId) && (!wsDeptId || (ownDept && ownDept !== wsDeptId));
    if (isExtCombined || (!primarySet.has(cId) && addedSet.has(cId))) continue;
    for (const b of TTBlocks.blocksOf(d.grid || [])) {
      if (b && b.combinedGroupId) primaryCombinedGroups.add(String(b.combinedGroupId));
    }
  }

  const approvingMap = new Map();
  const combinedOnlyMap = new Map();
  const addTo = (map, deptIdVal, cIdVal) => {
    if (!deptIdVal || !cIdVal) return;
    const dStr = String(deptIdVal);
    if (!map.has(dStr)) map.set(dStr, new Set());
    map.get(dStr).add(String(cIdVal));
  };

  for (const d of (drafts || [])) {
    if (!d || !d.classId) continue;
    const cId = String(d.classId);
    const ownDept = classDeptById.get(cId) || (d.deptId ? String(d.deptId) : '') || wsDeptId;
    const isExternalCombinedSibling = Boolean(
      addedSet.has(cId) && ownDept && (!wsDeptId || ownDept !== wsDeptId)
    );

    if (isExternalCombinedSibling) {
      addTo(combinedOnlyMap, ownDept, cId);
    } else if (ownDept) {
      addTo(approvingMap, ownDept, cId);
    }

    const blocks = TTBlocks.blocksOf(d.grid || []);
    for (const s of blocks) {
      if (!s) continue;
      if (isExternalCombinedSibling) {
        const matchesPrimaryCombined = Boolean(s.combinedGroupId && primaryCombinedGroups.has(String(s.combinedGroupId)));
        if (!matchesPrimaryCombined) continue;
      }
      for (const tDept of collectSlotTeacherDepts(s, teacherDeptMap)) {
        addTo(approvingMap, tDept, cId);
      }
    }
  }

  if (approvingMap.size === 0 && wsDeptId) {
    addTo(approvingMap, wsDeptId, Array.from(primarySet)[0] || (drafts[0]?.classId ? String(drafts[0].classId) : wsDeptId));
  }

  const depts = [];
  for (const [deptIdStr, classIdSet] of approvingMap.entries()) {
    depts.push(await resolveDeptEntry(deptIdStr, classIdSet));
  }

  const notifiedDepts = [];
  for (const [deptIdStr, classIdSet] of combinedOnlyMap.entries()) {
    if (approvingMap.has(deptIdStr)) continue; // PUB-4 takes precedence if dept's teacher teaches
    notifiedDepts.push(await resolveDeptEntry(deptIdStr, classIdSet));
  }

  return { depts, notifiedDepts };
}

/**
 * Creates scoped commenter WorkspaceShares for each approving HOD upon submit (Rule SHR-6),
 * and populates approvals[] (PUB-4) + notified[] (PUB-14).
 */
async function createHodApprovalShares({
  workspace,
  commitTrackId,
  drafts = [],
  classDocs = [],
  addedCombinedClassIds = [],
  primaryClassIds = null,
  actor = null
} = {}) {
  const { depts, notifiedDepts } = await collectApprovingDepts({
    workspace,
    drafts,
    classDocs,
    addedCombinedClassIds,
    primaryClassIds
  });
  const createdShares = [];
  const approvals = [];
  const now = new Date();

  for (const d of depts) {
    approvals.push({
      deptId: d.deptId,
      deptName: d.deptName || '',
      hodId: d.hodId || null,
      hodName: d.hodName || '',
      status: 'pending',
      reminderCount: 0,
      lastRemindedDateKey: '',
      lastRemindedAt: null
    });

    if (!ttAccess.isModelQueryable(M.WorkspaceShare, 'create')) continue;
    const shareDoc = await M.WorkspaceShare.create({
      workspaceId: workspace._id,
      scope: 'classes',
      classIds: d.classIds,
      scopeClassIds: d.classIds,
      toDeptId: d.deptId,
      toDeptName: d.deptName || '',
      userId: d.hodId || null,
      userName: d.hodName || '',
      userDeptId: d.deptId,
      level: 'commenter',
      editorMode: 'full',
      kind: 'approval-hod',
      source: 'submit',
      status: 'active',
      sharedBy: {
        id: actor?._id || null,
        name: actor?.name || ''
      },
      sharedAt: now,
      note: commitTrackId ? `submit:${commitTrackId}` : ''
    });
    createdShares.push(shareDoc);
  }

  const notified = notifiedDepts.map(d => ({
    deptId: d.deptId,
    deptName: d.deptName || '',
    hodId: d.hodId || null,
    hodName: d.hodName || '',
    notifiedAt: now,
    reason: 'combined-section'
  }));

  return { depts, notifiedDepts, approvals, notified, shares: createdShares };
}

/**
 * Unlocks submitted drafts back to 'editing' and revokes all approving HOD shares
 * upon commit rejection or withdrawal (Rule SHR-6).
 */
async function unlockAndRevokeOnDecision({ commitTrackId = null, workspaceId = null, classIds = [] } = {}) {
  const now = new Date();
  let unlockedCount = 0;
  let revokedCount = 0;

  if (ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'updateMany')) {
    const draftFilter = commitTrackId
      ? { submittedTrackId: commitTrackId }
      : (workspaceId && classIds.length
        ? { workspaceId, classId: { $in: classIds }, state: { $in: ['submitted', 'approved', 'committed'] } }
        : (workspaceId ? { workspaceId, state: { $in: ['submitted', 'approved', 'committed'] } } : null));
    if (draftFilter) {
      const drRes = await M.WorkspaceClassDraft.updateMany(
        draftFilter,
        { $set: { state: 'editing', submittedTrackId: null } }
      );
      unlockedCount = drRes?.modifiedCount || 0;
    }
  }

  if (ttAccess.isModelQueryable(M.WorkspaceShare, 'updateMany')) {
    const shareFilter = {
      kind: 'approval-hod',
      status: 'active',
      ...(workspaceId ? { workspaceId } : {}),
      ...(commitTrackId ? { note: `submit:${commitTrackId}` } : {})
    };
    const shRes = await M.WorkspaceShare.updateMany(
      shareFilter,
      { $set: { status: 'revoked', revokedAt: now } }
    );
    revokedCount = shRes?.modifiedCount || 0;

    // Fallback: if share lacked commit note in test/legacy fixture, revoke active approval-hod shares in workspace
    if (revokedCount === 0 && workspaceId && commitTrackId) {
      const shFallback = await M.WorkspaceShare.updateMany(
        { workspaceId, kind: 'approval-hod', status: 'active' },
        { $set: { status: 'revoked', revokedAt: now } }
      );
      revokedCount = shFallback?.modifiedCount || 0;
    }
  }

  return { ok: true, unlockedCount, revokedCount };
}

module.exports = {
  assertDraftsEditable,
  assertDraftsEditableOrThrow,
  collectApprovingDepts,
  createHodApprovalShares,
  unlockAndRevokeOnDecision
};
