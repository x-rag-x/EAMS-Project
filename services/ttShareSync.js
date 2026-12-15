/**
 * services/ttShareSync.js
 *
 * Manages automatic service-department shares (Rules SHR-4, SHR-7, PER-14, ROLE-4):
 *   - syncSupportingDeptShares(workspaceId, opts): inspects all class drafts in a workspace
 *     and ensures every service department whose subject (or reserved slot) is placed
 *     has an active edit share pointing ONLY to that department's coordinator in RoleAssignment.
 *     If a service department's last subject/reserve is removed, revokes the auto-share.
 *   - endAutoSharesForWorkspace(workspaceId, reason): ends all active auto-service shares
 *     when the workspace's push goes live or is withdrawn (and drops live sockets immediately).
 */

'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const { sendNotice } = require('./notify/legacy');
const { getCoordinator } = require('../utils/departmentCoordinator');
const { sendGenericMail } = require('../utils/mailer');
const { logAction } = require('../utils/logAction');
const { emitAccessRevoked } = require('./timetable.socket');
const TTBlocks = require('../utils/spanBlocks');
const ttRulebook = require('./ttRulebook');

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
  if (res && typeof res.exec === 'function') return res.exec();
  return res;
}

function buildSubjectIndex(subjects = []) {
  const map = new Map();
  for (const s of subjects) {
    if (!s) continue;
    if (s._id) map.set(`id:${String(s._id)}`, s);
    if (s.code) map.set(`code:${String(s.code).trim().toLowerCase()}`, s);
    if (s.name) map.set(`name:${String(s.name).trim().toLowerCase()}`, s);
  }
  return map;
}

function lookupSubject(map, slot) {
  if (!slot || !map) return null;
  if (slot.subjectId && map.has(`id:${String(slot.subjectId)}`)) {
    return map.get(`id:${String(slot.subjectId)}`);
  }
  if (slot.subjectCode && map.has(`code:${String(slot.subjectCode).trim().toLowerCase()}`)) {
    return map.get(`code:${String(slot.subjectCode).trim().toLowerCase()}`);
  }
  if (slot.subject && map.has(`name:${String(slot.subject).trim().toLowerCase()}`)) {
    return map.get(`name:${String(slot.subject).trim().toLowerCase()}`);
  }
  return null;
}

async function syncSupportingDeptShares(workspaceId, opts = {}) {
  const summary = { added: [], updated: [], revoked: [] };
  if (!workspaceId) return summary;
  const enabledRules = opts.enabledRules || await ttRulebook.getEnabledRulesMap();
  if (!ttRulebook.isEnabledInMap(enabledRules, 'SHR-7') || !ttRulebook.isEnabledInMap(enabledRules, 'ROLE-4')) {
    return summary;
  }
  if (!isModelQueryable(M.TimetableWorkspace, 'findById') || !isModelQueryable(M.WorkspaceShare, 'find')) {
    return summary;
  }

  const ws = opts.workspace || await safeExec(M.TimetableWorkspace.findById(workspaceId));
  if (!ws || !ws.deptId || ws.isAutogenOnly) return summary;
  const ownerDeptId = String(ws.deptId);

  const drafts = opts.drafts || (
    isModelQueryable(M.WorkspaceClassDraft, 'find')
      ? (await safeExec(M.WorkspaceClassDraft.find({ workspaceId: ws._id })) || [])
      : []
  );

  // Build subject map from M.Subject (or use supplied subjects)
  let subjectMap = opts.subjectMap || null;
  if (!subjectMap) {
    let subjects = [];
    if (Array.isArray(opts.subjects)) {
      subjects = opts.subjects;
    } else if (isModelQueryable(M.Subject, 'find')) {
      subjects = (await safeExec(M.Subject.find({}))) || [];
    }
    subjectMap = buildSubjectIndex(subjects);
  }

  // Determine required supporting departments and the classes referencing them
  const needed = new Map(); // suppDeptId -> Set<classId>
  const addNeed = (deptId, classId) => {
    if (!deptId) return;
    const dStr = String(deptId);
    if (dStr === ownerDeptId) return;
    if (!needed.has(dStr)) needed.set(dStr, new Set());
    if (classId) needed.get(dStr).add(String(classId));
  };

  for (const draft of drafts) {
    if (!draft) continue;
    const cId = draft.classId ? String(draft.classId) : null;
    const blocks = TTBlocks.blocksOf(draft.grid || []);
    for (const slot of blocks) {
      if (!slot) continue;
      if (slot.reservedForDeptId) {
        addNeed(slot.reservedForDeptId, cId);
      }
      const subDoc = lookupSubject(subjectMap, slot);
      const subDept = slot.subjectDeptId || subDoc?.deptId || null;
      if (subDept) {
        addNeed(subDept, cId);
      }
    }
  }

  if (!isModelQueryable(M.WorkspaceShare, 'find')) {
    return { added: [], updated: [], revoked: [] };
  }

  // Load existing active auto-supporting shares for this workspace
  const existingAutoShares = (await safeExec(
    M.WorkspaceShare.find({
      workspaceId: ws._id,
      kind: 'auto-supporting',
      status: 'active'
    })
  )) || [];

  const existingByDept = new Map();
  for (const row of existingAutoShares) {
    if (!row || !row.toDeptId) continue;
    existingByDept.set(String(row.toDeptId), row);
  }

  // 1. Upsert auto-supporting share for every active supporting department
  for (const [suppDeptId, classSet] of needed.entries()) {
    const scopeClassIds = [...classSet];
    const existing = existingByDept.get(suppDeptId);

    // Resolve authoritative coordinator via RoleAssignment only (ROLE-1, SHR-7)
    let coordAssignment = null;
    try {
      if (isModelQueryable(M.RoleAssignment, 'findOne')) {
        coordAssignment = await getCoordinator(suppDeptId);
      }
    } catch (_) {}

    let deptDoc = null;
    try {
      if (isModelQueryable(M.Department, 'findById')) {
        deptDoc = await safeExec(M.Department.findById(suppDeptId));
      }
    } catch (_) {}

    let teacherDoc = null;
    let userDoc = null;
    if (coordAssignment?.teacherId) {
      try {
        if (isModelQueryable(M.Teacher, 'findById')) {
          teacherDoc = await safeExec(M.Teacher.findById(coordAssignment.teacherId));
        }
        if (isModelQueryable(M.User, 'findOne')) {
          userDoc = await safeExec(M.User.findOne({
            $or: [
              { teacherId: coordAssignment.teacherId },
              ...(coordAssignment.teacherTrackId ? [{ trackId: coordAssignment.teacherTrackId }] : [])
            ]
          }));
        }
      } catch (_) {}
    }

    const resolvedUserId = userDoc?._id || coordAssignment?.teacherId || existing?.userId || null;
    const resolvedUserName = coordAssignment?.teacherName || teacherDoc?.fullName || teacherDoc?.name || existing?.userName || 'Dept Coordinator';
    const resolvedDeptName = deptDoc?.name || deptDoc?.code || existing?.toDeptName || 'Service Department';

    if (existing) {
      const prevIds = (existing.scopeClassIds || existing.classIds || []).map(String).sort().join(',');
      const nextIds = [...scopeClassIds].sort().join(',');
      const prevUid = existing.userId ? String(existing.userId) : '';
      const nextUid = resolvedUserId ? String(resolvedUserId) : '';

      if (prevIds !== nextIds || prevUid !== nextUid || existing.level !== 'edit') {
        if (isModelQueryable(M.WorkspaceShare, 'updateOne')) {
          await M.WorkspaceShare.updateOne(
            { _id: existing._id },
            {
              $set: {
                scope: 'classes',
                scopeClassIds,
                classIds: scopeClassIds,
                userId: resolvedUserId,
                userName: resolvedUserName,
                toDeptName: resolvedDeptName,
                level: 'edit',
                editorMode: 'full',
                expiresAt: null,
                endsAt: null
              }
            }
          );
        }
        if (prevUid && prevUid !== nextUid) {
          emitAccessRevoked(prevUid, ws._id);
        }
        summary.updated.push({ deptId: suppDeptId, userId: resolvedUserId });
      }
      continue;
    }

    // Create new auto-supporting share (idempotent insert)
    if (isModelQueryable(M.WorkspaceShare, 'create')) {
      const created = await M.WorkspaceShare.create({
        workspaceId: ws._id,
        scope: 'classes',
        scopeClassIds,
        classIds: scopeClassIds,
        toDeptId: suppDeptId,
        toDeptName: resolvedDeptName,
        userId: resolvedUserId,
        userName: resolvedUserName,
        userDeptId: suppDeptId,
        level: 'edit',
        editorMode: 'full',
        kind: 'auto-supporting',
        source: 'direct',
        status: 'active',
        expiresAt: null,
        endsAt: null,
        sharedBy: {
          id: opts.actor?._id || ws.ownerId || null,
          name: opts.actor?.name || opts.actor?.fullName || ws.ownerName || 'Coordinator'
        },
        sharedAt: new Date(),
        note: `Automatic service-department share for ${resolvedDeptName} (Rule SHR-7)`
      });
      summary.added.push({ shareId: created?._id, deptId: suppDeptId, userId: resolvedUserId });

      // Notify new service coordinator (bell + optional email; failures never block ops)
      if (coordAssignment?.teacherId && isModelQueryable(M.Notification, 'create')) {
        try {
          await sendNotice('tt.shared', {
            type: 'timetable-share',
            title: `Cross-Department Timetable Shared: ${ws.name || ws.trackId}`,
            message: `${resolvedDeptName} subject(s) placed in ${ws.name || 'a department workspace'}. You can edit your department slots.`,
            toTeacherId: coordAssignment.teacherId,
            toDept: resolvedDeptName,
            data: { workspaceId: ws._id, deptId: suppDeptId, kind: 'auto-supporting', level: 'edit' }
          }, { reason: 'chosen' });
        } catch (_) {}
      }

      const recipientEmail = teacherDoc?.email || userDoc?.email || '';
      if (recipientEmail && opts.awaitMail !== false) {
        // Dispatch asynchronously with bounded timeout so slow SMTP/Gmail never stalls draft ops or AutoGen apply
        Promise.race([
          sendGenericMail({
            to: recipientEmail,
            subject: `[Muster] Timetable Workspace Shared — ${ws.name || ws.trackId}`,
            text: `Hello ${resolvedUserName},\n\nSubjects belonging to ${resolvedDeptName} have been placed in "${ws.name || ws.trackId}". An automatic Edit share (restricted to your department's subjects) has been granted.\n\nLink: /timetable/hub`
          }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('Share mail timeout')), 5000))
        ]).catch(() => {});
      }

      if (isModelQueryable(M.Log, 'create') && isModelQueryable(M.Counter, 'findByIdAndUpdate')) {
        try {
          await logAction(
            String(opts.actor?.trackId || opts.actor?._id || 'SYSTEM'),
            String(opts.actor?.name || 'System'),
            String(opts.actor?.role || 'system'),
            'Auto Service Share Granted',
            `Granted auto-service edit share on workspace "${ws.name || ws._id}" to ${resolvedDeptName} coordinator (${resolvedUserName})`,
            'data',
            'info',
            opts.ip || '127.0.0.1',
            opts.actor?.sessionId || '',
            { module: 'timetable', subType: 'auto-share-create', workspaceId: ws._id, deptId: suppDeptId }
          );
        } catch (_) {}
      }
    }
  }

  // 2. Revoke auto-service shares whose department no longer has any placed subject or reserve
  for (const [suppDeptId, existing] of existingByDept.entries()) {
    if (needed.has(suppDeptId)) continue;
    if (isModelQueryable(M.WorkspaceShare, 'updateOne')) {
      await M.WorkspaceShare.updateOne(
        { _id: existing._id },
        { $set: { status: 'revoked', revokedAt: new Date(), note: 'Last service subject removed (Rule SHR-7)' } }
      );
    }
    if (existing.userId) {
      emitAccessRevoked(existing.userId, ws._id);
    }
    if (isModelQueryable(M.Log, 'create') && isModelQueryable(M.Counter, 'findByIdAndUpdate')) {
      try {
        await logAction(
          String(opts.actor?.trackId || opts.actor?._id || 'SYSTEM'),
          String(opts.actor?.name || 'System'),
          String(opts.actor?.role || 'system'),
          'Auto Service Share Revoked',
          `Revoked auto-service share on workspace "${ws.name || ws._id}" for ${existing.toDeptName || suppDeptId}`,
          'data',
          'info',
          opts.ip || '127.0.0.1',
          opts.actor?.sessionId || '',
          { module: 'timetable', subType: 'auto-share-revoke', workspaceId: ws._id, deptId: suppDeptId }
        );
      } catch (_) {}
    }
    summary.revoked.push({ shareId: existing._id, deptId: suppDeptId, userId: existing.userId });
  }

  return summary;
}

/**
 * Ends all active automatic service shares for a workspace (deploy go-live or withdrawal).
 */
async function endAutoSharesForWorkspace(workspaceId, reason = 'completed') {
  if (!workspaceId || !isModelQueryable(M.WorkspaceShare, 'find')) {
    return { endedCount: 0 };
  }

  const activeAuto = (await safeExec(
    M.WorkspaceShare.find({
      workspaceId,
      kind: 'auto-supporting',
      status: 'active'
    })
  )) || [];

  if (!activeAuto.length) return { endedCount: 0 };

  if (isModelQueryable(M.WorkspaceShare, 'updateMany')) {
    await M.WorkspaceShare.updateMany(
      { workspaceId, kind: 'auto-supporting', status: 'active' },
      { $set: { status: 'done', doneAt: new Date(), note: `Auto-share ended (${reason})` } }
    );
  }

  for (const s of activeAuto) {
    if (s.userId) emitAccessRevoked(s.userId, workspaceId);
  }

  if (isModelQueryable(M.Log, 'create') && isModelQueryable(M.Counter, 'findByIdAndUpdate')) {
    try {
      await logAction(
        'SYSTEM',
        'System',
        'system',
        'Auto Service Shares Ended',
        `Ended ${activeAuto.length} auto-service share(s) on workspace ${workspaceId} (${reason})`,
        'data',
        'info',
        '127.0.0.1',
        '',
        { module: 'timetable', subType: 'auto-share-end', workspaceId: String(workspaceId), reason }
      );
    } catch (_) {}
  }

  return { endedCount: activeAuto.length };
}

module.exports = {
  buildSubjectIndex,
  syncSupportingDeptShares,
  endAutoSharesForWorkspace
};
