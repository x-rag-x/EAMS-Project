/**
 * services/commitApproval.js
 * Phase 9 (9.1–9.3):
 * - Server-side per-row HOD verification on approve/reject (Rules PUB-4, PUB-14, PUB-5)
 * - Strict author self-approval block even when caller holds dual HOD flag
 * - Atomic idempotent transitions via findOneAndUpdate + arrayFilters (double-click & race safe)
 */

'use strict';

const M = require('../models');
const { sendNotice } = require('./notify/legacy');
const ttAccess = require('./ttAccess');
const submitLock = require('./submitLock');
const { loadCalendarContextForClasses, evaluateSubmitChecks, newTermDate, SUBMIT_CHECK_DEFS } = require('./submitChecks');
const { targetOf } = require('./terms/target');
const { addDaysToDateKey } = require('./timetableEffective');
const { getCoordinator } = require('../utils/departmentCoordinator');
const { endAutoSharesForWorkspace } = require('./ttShareSync');
const { todayIST } = require('../utils/institutionTime');
const { timingSetCodeForYear } = require('../utils/timingSet');
const TTTime = require('../public/js/shared/ttTime.shared');
const { validateEffectiveDate, skipsDateWait, devWindowRange } = require('../public/js/shared/ttEffectiveDate.shared');
const { sanitizeToObjectId, sanitizeToString } = require('../utils/sanitizeQuery');
const { logAction } = require('../utils/logAction');
const { isModelQueryable, safeExec } = require('../utils/dbQuery');

const isAtomicCommitQueryable = () => isModelQueryable(M.TimetableCommit, 'findOneAndUpdate');

async function findCommitByIdOrTrackId(trackId) {
  const clean = sanitizeToString(trackId || '').trim();
  if (!clean) return null;
  const objId = (clean.length === 24 && /^[0-9a-fA-F]{24}$/.test(clean)) ? clean : null;
  return M.TimetableCommit.findOne({
    $or: [{ trackId: clean }, { _id: objId }]
  });
}

function isCommitAuthor(commit, user, caller) {
  if (!commit || !user) return false;
  const aId = commit.author?.id ? String(commit.author.id) : '';
  const uId = user._id ? String(user._id) : '';
  if (aId && uId && aId === uId) return true;

  const aTrack = commit.author?.trackId ? String(commit.author.trackId).trim().toLowerCase() : '';
  const uTracks = [caller?.trackId, user.trackId].filter(Boolean).map(x => String(x).trim().toLowerCase());
  if (aTrack && uTracks.includes(aTrack)) return true;

  const aTeacher = commit.author?.teacherId ? String(commit.author.teacherId) : '';
  const cTeacher = caller?.teacherId || user.teacherId ? String(caller?.teacherId || user.teacherId) : '';
  if (aTeacher && cTeacher && aTeacher === cTeacher) return true;

  return false;
}

/**
 * Resolves the authoritative set of Department IDs for which this user is HOD.
 */
async function resolveCallerHodDeptIds(user, caller) {
  const deptIds = new Set();
  if (!user) return deptIds;

  if (caller?.deptId) deptIds.add(String(caller.deptId));
  if (user.deptId) deptIds.add(String(user.deptId));

  const candidateHodIds = [caller?.teacherId, user.teacherId, user._id].filter(Boolean);
  if (candidateHodIds.length > 0 && ttAccess.isModelQueryable(M.Department, 'find')) {
    try {
      const depts = (await safeExec(M.Department.find({ hodId: { $in: candidateHodIds } }))) || [];
      for (const d of depts) {
        if (d && d._id) deptIds.add(String(d._id));
      }
    } catch {}
  }

  if (candidateHodIds.length > 0 && ttAccess.isModelQueryable(M.RoleAssignment, 'find')) {
    try {
      const ras = (await safeExec(M.RoleAssignment.find({
        teacherId: { $in: candidateHodIds },
        role: { $in: ['hod', 'actingHod'] },
        active: true
      }))) || [];
      for (const ra of ras) {
        if (ra && ra.deptId) deptIds.add(String(ra.deptId));
      }
    } catch {}
  }

  return deptIds;
}

function rowMatchesCaller(row, callerHodDeptIds, user, caller) {
  if (!row) return false;
  const rowDept = row.deptId ? String(row.deptId) : '';
  if (rowDept && callerHodDeptIds.has(rowDept)) return true;

  const rowHod = row.hodId ? String(row.hodId) : '';
  if (rowHod) {
    const ids = [caller?.teacherId, user?.teacherId, user?._id].filter(Boolean).map(String);
    if (ids.includes(rowHod)) return true;
  }
  return false;
}

/**
 * Authorizes caller for approve/reject on `commit` and resolves target row in `commit.approvals[]`.
 */
async function authorizeCommitDecision(req, commit, action = 'approve') {
  const caller = req.callerContext || await ttAccess.resolveCallerContext(req);
  if (ttAccess.isRealSudoUser(req.user) || ttAccess.isPrincipalUser(req.user)) {
    const perm = {
      code: 'PUB-4',
      status: 403,
      reason: `Sudo Admin and Principal are read-only in workspaces and cannot ${action} commits (Rule PUB-4)`
    };
    await ttAccess.logPermissionRefusal(req, action, perm, { workspaceId: commit.workspaceId });
    return { allowed: false, status: 403, code: perm.code, error: perm.reason };
  }

  if (isCommitAuthor(commit, req.user, caller)) {
    const reason = 'The commit author cannot approve or reject their own push (Rule PUB-4)';
    await ttAccess.logPermissionRefusal(req, action, { code: 'PUB-4', status: 403, reason }, { workspaceId: commit.workspaceId });
    return { allowed: false, status: 403, code: 'PUB-4', error: reason };
  }

  const isHod = ttAccess.isHodUserRole(req.user, caller);
  if (!isHod) {
    const reason = `Only a Department HoD can ${action} commits (Rule PUB-4)`;
    await ttAccess.logPermissionRefusal(req, action, { code: 'PUB-4', status: 403, reason }, { workspaceId: commit.workspaceId });
    return { allowed: false, status: 403, code: 'PUB-4', error: reason };
  }

  const callerHodDeptIds = await resolveCallerHodDeptIds(req.user, caller);
  const requestedDeptRaw = req.body?.deptId ? String(req.body.deptId).trim() : '';
  const requestedDeptId = requestedDeptRaw ? (sanitizeToObjectId(requestedDeptRaw) || requestedDeptRaw) : null;

  const approvals = Array.isArray(commit.approvals) ? commit.approvals : [];
  const notified = Array.isArray(commit.notified) ? commit.notified : [];

  if (approvals.length > 0) {
    if (requestedDeptId) {
      const targetRow = approvals.find(r => r && String(r.deptId) === String(requestedDeptId));
      if (!targetRow) {
        const isNotif = notified.some(n => n && String(n.deptId) === String(requestedDeptId)) &&
          notified.some(n => rowMatchesCaller(n, callerHodDeptIds, req.user, caller));
        if (isNotif) {
          const reason = 'Combined-class section department is notified only and cannot approve or reject (Rule PUB-14)';
          await ttAccess.logPermissionRefusal(req, action, { code: 'PUB-14', status: 403, reason }, { workspaceId: commit.workspaceId });
          return { allowed: false, status: 403, code: 'PUB-14', error: reason };
        }
        const notApproverReason = 'Requested department is not an approver for this commit (Rule PUB-4)';
        await ttAccess.logPermissionRefusal(req, action, { code: 'PUB-4', status: 403, reason: notApproverReason }, { workspaceId: commit.workspaceId });
        return { allowed: false, status: 403, code: 'PUB-4', error: notApproverReason };
      }
      if (!rowMatchesCaller(targetRow, callerHodDeptIds, req.user, caller)) {
        const wrongDeptReason = 'You are not the HoD for that approval row department (Rule PUB-4)';
        await ttAccess.logPermissionRefusal(req, action, { code: 'PUB-4', status: 403, reason: wrongDeptReason }, { workspaceId: commit.workspaceId });
        return { allowed: false, status: 403, code: 'PUB-4', error: wrongDeptReason };
      }
      return { allowed: true, caller, row: targetRow, callerHodDeptIds };
    }

    const matchingRows = approvals.filter(r => rowMatchesCaller(r, callerHodDeptIds, req.user, caller));
    if (matchingRows.length === 0) {
      const isNotifOnly = notified.some(n => rowMatchesCaller(n, callerHodDeptIds, req.user, caller));
      if (isNotifOnly) {
        const notifReason = 'Your department only has a section in a combined class and was notified only; approval is not permitted (Rule PUB-14)';
        await ttAccess.logPermissionRefusal(req, action, { code: 'PUB-14', status: 403, reason: notifReason }, { workspaceId: commit.workspaceId });
        return { allowed: false, status: 403, code: 'PUB-14', error: notifReason };
      }
      const noRowReason = 'Only an approving department HoD can approve or reject this commit (Rule PUB-4)';
      await ttAccess.logPermissionRefusal(req, action, { code: 'PUB-4', status: 403, reason: noRowReason }, { workspaceId: commit.workspaceId });
      return { allowed: false, status: 403, code: 'PUB-4', error: noRowReason };
    }

    const row = matchingRows.find(r => r.status === 'pending') || matchingRows[0];
    return { allowed: true, caller, row, callerHodDeptIds };
  }

  // Legacy commit without populated approvals[] (backward-compatibility fallback)
  let ws = null;
  if (commit.workspaceId && ttAccess.isModelQueryable(M.TimetableWorkspace, 'findById')) {
    ws = await safeExec(M.TimetableWorkspace.findById(commit.workspaceId));
  }
  if (ws) {
    const perm = await ttAccess.checkWorkspacePermission({
      user: req.user,
      caller,
      workspace: ws,
      action: 'approve'
    });
    if (!perm.allowed) {
      await ttAccess.logPermissionRefusal(req, action, perm, { workspaceId: ws._id });
      return { allowed: false, status: perm.status || 403, code: perm.code || 'PUB-4', error: perm.reason };
    }
  }

  return { allowed: true, caller, row: null, callerHodDeptIds };
}

async function emitAllApprovedNoticeOnce(commit, req) {
  if (!commit?.author?.id || !ttAccess.isModelQueryable(M.Notification, 'create')) return;
  try {
    await sendNotice('tt.update', {
      type: 'timetable-approval',
      priority: 'Normal',
      from: req.user?.name || 'HoD',
      fromRole: 'HoD',
      toTeacherId: commit.author.id,
      toTeacherName: commit.author.name || '',
      dedupeKey: `${commit.trackId}_approved`,
      message: `All required HoDs approved commit ${commit.trackId}. You may now commit it (Rule PUB-22).`,
      status: 'Delivered',
      read: false
    }, { reason: 'chosen' });
  } catch {}
}

async function emitRejectedNoticeOnce(commit, req, reason) {
  if (!commit?.author?.id || !ttAccess.isModelQueryable(M.Notification, 'create')) return;
  try {
    await sendNotice('tt.update', {
      type: 'timetable-approval',
      priority: 'High',
      from: req.user?.name || 'HoD',
      fromRole: 'HoD',
      toTeacherId: commit.author.id,
      toTeacherName: commit.author.name || '',
      dedupeKey: `${commit.trackId}_rejected`,
      message: `Commit ${commit.trackId} was rejected by ${req.user?.name || 'HoD'}: ${reason}`,
      status: 'Delivered',
      read: false
    }, { reason: 'chosen' });
  } catch {}
}

function getIstClockParts(now = new Date()) {
  const ref = now instanceof Date ? now : new Date(now);
  const dateKey = todayIST(ref);
  let hhmm = '00:00';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(ref);
    const rawH = parseInt(parts.find(p => p.type === 'hour')?.value || '0', 10) || 0;
    const h = String(rawH % 24).padStart(2, '0');
    const m = parts.find(p => p.type === 'minute')?.value || '00';
    hhmm = `${h}:${m}`;
  } catch {}
  return { dateKey, hhmm };
}

function getCommitEffectiveDateKey(commit) {
  if (!commit) return '';
  if (commit.effectiveDateKey && /^\d{4}-\d{2}-\d{2}$/.test(String(commit.effectiveDateKey).trim())) {
    return String(commit.effectiveDateKey).trim();
  }
  if (commit.effectiveDate) {
    return todayIST(commit.effectiveDate);
  }
  return '';
}

/**
 * Checks in IST whether the commit's effective date (or its 07:15 IST maintenance deadline) has passed (Rule PUB-12).
 */
function isEffectiveDatePassed(commit, now = new Date()) {
  const effKey = getCommitEffectiveDateKey(commit);
  const { dateKey: todayIstKey, hhmm } = getIstClockParts(now);
  // A new semester's push starts with its semester, however late a blocked switch makes that
  if (!effKey || commit.forNewTerm) return { passed: false, effKey, todayIstKey, hhmm };
  // Development: a push dated today stays usable after 07:15.
  const passed = effKey < todayIstKey || (!skipsDateWait() && effKey === todayIstKey && hhmm >= '07:15');
  return { passed, effKey, todayIstKey, hhmm };
}

/** Whether the semester a push is for still starts on the day the push was sent with. */
async function termDateStillHolds(commit, classDocs, effKey) {
  const target = await targetOf(commit.workspaceId);
  const { problem, dateKey } = target ? newTermDate(target, classDocs) : { problem: 'its workspace is no longer for a new semester' };
  if (problem) return { ok: false, reason: problem };
  return { ok: dateKey === effKey, reason: `the semester now starts on ${dateKey}` };
}

/**
 * Re-validates the commit's effective date on approval (Rule PUB-12).
 * Refuses with 503 if calendar/exam lookups fail — never accepts empty data on error.
 */
async function validateCommitEffectiveDateOnApprove(commit, now = new Date()) {
  const effKey = getCommitEffectiveDateKey(commit);
  if (!effKey) {
    return { ok: true, needsNewEffectiveDate: Boolean(commit?.needsNewEffectiveDate), reason: commit?.lateApprovalReason || '' };
  }

  const calCtx = await loadCalendarContextForClasses(commit.classIds || []);
  if (calCtx.lookupFailed) {
    return {
      ok: false,
      status: 503,
      code: 'PUB-12',
      error: 'The academic calendar or exam list could not be checked right now. Please try again in a moment (Rule PUB-12).'
    };
  }

  const isProjectDev = process.env.NODE_ENV === 'development';
  const passedCheck = isEffectiveDatePassed(commit, now);
  if (passedCheck.passed && !(isProjectDev && effKey >= passedCheck.todayIstKey)) {
    return {
      ok: true,
      needsNewEffectiveDate: true,
      late: true,
      effKey,
      todayIstKey: passedCheck.todayIstKey,
      reason: `Effective date ${effKey} has already passed (IST ${passedCheck.todayIstKey}); coordinator must choose a new date and re-run checks (Rule PUB-12).`
    };
  }

  const refSendDate = commit.createdAt ? new Date(commit.createdAt) : now;
  const effCheck = commit.forNewTerm ? await termDateStillHolds(commit, calCtx.classDocs || [], effKey) : validateEffectiveDate(
    effKey,
    refSendDate,
    calCtx.calendarRows || [],
    { classYears: calCtx.classYears || [], exams: calCtx.exams || [], minLeadDays: isProjectDev ? 0 : 7, allowAnyDate: isProjectDev }
  );
  if (!effCheck.ok) {
    return {
      ok: true,
      needsNewEffectiveDate: true,
      late: true,
      effKey,
      todayIstKey: passedCheck.todayIstKey,
      reason: `Effective date ${effKey} is no longer valid (${effCheck.reason}); coordinator must choose a new date and re-run checks (Rule PUB-12).`
    };
  }

  // If drafts exist for this commit's workspace, verify no new rule clashes/workload issues arose since submit
  if (commit.workspaceId && Array.isArray(commit.classIds) && commit.classIds.length > 0 && ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find')) {
    const existingDrafts = (await safeExec(M.WorkspaceClassDraft.find({ workspaceId: commit.workspaceId, classId: { $in: commit.classIds } }))) || [];
    if (existingDrafts.length > 0) {
      const evalRes = await evaluateSubmitChecks({
        workspaceId: commit.workspaceId,
        classIds: commit.classIds,
        effectiveDate: effKey,
        expandCombined: false,
        now: refSendDate,
        calendarContext: calCtx
      });
      if (!evalRes.ok && evalRes.hardBlocks?.length) {
        return {
          ok: true,
          needsNewEffectiveDate: true,
          late: true,
          effKey,
          todayIstKey: passedCheck.todayIstKey,
          reason: `Checks need attention before publishing (${evalRes.hardBlocks[0].message}); coordinator must confirm date and re-run checks (Rule PUB-12).`
        };
      }
    }
  }

  return { ok: true, needsNewEffectiveDate: Boolean(commit?.needsNewEffectiveDate), late: false, effKey, todayIstKey: passedCheck.todayIstKey, reason: commit?.lateApprovalReason || '' };
}

async function emitLateApprovalNoticeOnce(commit, req, reason, dateKey) {
  if (!commit?.author?.id || !ttAccess.isModelQueryable(M.Notification, 'create')) return;
  try {
    await sendNotice('tt.update', {
      type: 'timetable-approval',
      priority: 'High',
      from: req?.user?.name || 'HoD',
      fromRole: 'HoD',
      toTeacherId: commit.author.id,
      toTeacherName: commit.author.name || '',
      dedupeKey: `${commit.trackId}_late_date_${dateKey || todayIST()}`,
      message: `Late approval recorded on ${commit.trackId}. ${reason}`,
      status: 'Delivered',
      read: false
    }, { reason: 'chosen' });
  } catch {}
}

/**
 * Atomic idempotent approve transition (`findOneAndUpdate` + `arrayFilters`).
 * Enforces PUB-12 (late effective date check in IST + 503 calendar guard).
 * Production is NEVER modified here (PUB-22).
 */
async function applyAtomicApprove({ commit, row, req, comment, now: nowOpt }) {
  const cleanComment = sanitizeToString(comment || 'Approved');
  const now = nowOpt instanceof Date ? nowOpt : new Date();
  const approverSnapshot = {
    id: req.user._id || null,
    name: req.user.name || '',
    trackId: req.user.trackId || '',
    at: now,
    comment: cleanComment
  };

  if (row) {
    if (row.status === 'approved' && (commit.status === 'pending_approval' || commit.status === 'approved')) {
      return {
        ok: true,
        status: 200,
        idempotent: true,
        alreadyDecided: true,
        needsNewEffectiveDate: Boolean(commit.needsNewEffectiveDate),
        lateApproval: Boolean(commit.needsNewEffectiveDate),
        commit
      };
    }
    if (row.status === 'rejected' || commit.status === 'rejected') {
      return { ok: false, status: 409, code: 'PUB-5', error: 'Commit has already been rejected (Rule PUB-5)' };
    }
    if (commit.status !== 'pending_approval') {
      return { ok: false, status: 409, code: 'INVALID_STATE', error: `Commit cannot be approved; status is '${commit.status}'` };
    }

    const dateCheck = await validateCommitEffectiveDateOnApprove(commit, now);
    if (!dateCheck.ok) return dateCheck;

    const rowSetPayload = {
      'approvals.$[row].status': 'approved',
      'approvals.$[row].decidedAt': now,
      'approvals.$[row].decidedById': req.user._id || null,
      'approvals.$[row].decidedByName': req.user.name || '',
      'approvals.$[row].comment': cleanComment
    };
    if (dateCheck.needsNewEffectiveDate) {
      rowSetPayload.needsNewEffectiveDate = true;
      rowSetPayload.lateApprovalAt = now;
      rowSetPayload.lateApprovalReason = dateCheck.reason || '';
    }

    if (isAtomicCommitQueryable()) {
      const updated = await safeExec(M.TimetableCommit.findOneAndUpdate(
        {
          _id: commit._id,
          status: 'pending_approval',
          approvals: { $elemMatch: { deptId: row.deptId, status: 'pending' } }
        },
        { $set: rowSetPayload },
        {
          arrayFilters: [{ 'row.deptId': row.deptId, 'row.status': 'pending' }],
          returnDocument: 'after'
        }
      ));

      if (!updated) {
        const fresh = await findCommitByIdOrTrackId(commit.trackId);
        const freshRow = (fresh?.approvals || []).find(r => String(r.deptId) === String(row.deptId));
        if (freshRow && freshRow.status === 'approved' && (fresh.status === 'pending_approval' || fresh.status === 'approved')) {
          return {
            ok: true,
            status: 200,
            idempotent: true,
            alreadyDecided: true,
            needsNewEffectiveDate: Boolean(fresh.needsNewEffectiveDate),
            lateApproval: Boolean(fresh.needsNewEffectiveDate),
            commit: fresh
          };
        }
        return {
          ok: false,
          status: 409,
          code: fresh?.status === 'rejected' ? 'PUB-5' : 'INVALID_STATE',
          error: `Commit cannot be approved; current status is '${fresh?.status || commit.status}'`
        };
      }

      let resultCommit = updated;
      let becameFullyApproved = false;
      const allApproved = Array.isArray(updated.approvals) &&
        updated.approvals.length > 0 &&
        updated.approvals.every(a => a && a.status === 'approved');

      if (allApproved) {
        const finalSet = { status: 'approved', approver: approverSnapshot };
        if (dateCheck.needsNewEffectiveDate) {
          finalSet.needsNewEffectiveDate = true;
          finalSet.lateApprovalAt = now;
          finalSet.lateApprovalReason = dateCheck.reason || '';
        }
        const finalized = await safeExec(M.TimetableCommit.findOneAndUpdate(
          {
            _id: commit._id,
            status: 'pending_approval',
            approvals: { $not: { $elemMatch: { status: { $ne: 'approved' } } } }
          },
          { $set: finalSet },
          { returnDocument: 'after' }
        ));
        if (finalized) {
          resultCommit = finalized;
          becameFullyApproved = true;
        }
      }

      if (becameFullyApproved) {
        if (ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'updateMany')) {
          await M.WorkspaceClassDraft.updateMany(
            { submittedTrackId: commit.trackId },
            { $set: { state: 'approved' } }
          );
        }
        if (dateCheck.needsNewEffectiveDate) {
          await emitLateApprovalNoticeOnce(resultCommit, req, dateCheck.reason, dateCheck.todayIstKey);
        } else {
          await emitAllApprovedNoticeOnce(resultCommit, req);
        }
      } else if (dateCheck.needsNewEffectiveDate) {
        await emitLateApprovalNoticeOnce(resultCommit, req, dateCheck.reason, dateCheck.todayIstKey);
      }

      await logAction(
        String(req.user.trackId || req.user._id || 'HOD'),
        String(req.user.name || req.user.username || 'HoD'),
        String(req.user.role || 'hod'),
        'Commit Row Approved',
        `Approved commit ${commit.trackId} for dept ${row.deptName || row.deptId}${becameFullyApproved ? ' (all approvals complete)' : ''}${dateCheck.needsNewEffectiveDate ? ' [PUB-12 late date flag]' : ''}`,
        'data',
        'info',
        req.ip || '127.0.0.1',
        req.user.sessionId || '',
        { module: 'timetable', subType: 'commit-approve', commitTrackId: commit.trackId, deptId: String(row.deptId), lateApproval: Boolean(dateCheck.needsNewEffectiveDate) }
      );

      return {
        ok: true,
        status: 200,
        idempotent: false,
        becameFullyApproved,
        needsNewEffectiveDate: Boolean(resultCommit?.needsNewEffectiveDate),
        lateApproval: Boolean(dateCheck.needsNewEffectiveDate),
        code: dateCheck.needsNewEffectiveDate ? 'PUB-12' : undefined,
        commit: resultCommit
      };
    }

    // Minimal non-atomic mock fallback when findOneAndUpdate is not stubbed
    row.status = 'approved';
    row.decidedAt = now;
    row.decidedById = req.user._id || null;
    row.decidedByName = req.user.name || '';
    row.comment = cleanComment;
    if (dateCheck.needsNewEffectiveDate) {
      commit.needsNewEffectiveDate = true;
      commit.lateApprovalAt = now;
      commit.lateApprovalReason = dateCheck.reason || '';
    }
    const allApproved = commit.approvals.every(a => a && a.status === 'approved');
    if (allApproved) {
      commit.status = 'approved';
      commit.approver = approverSnapshot;
      if (ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'updateMany')) {
        await M.WorkspaceClassDraft.updateMany({ submittedTrackId: commit.trackId }, { $set: { state: 'approved' } });
      }
      if (dateCheck.needsNewEffectiveDate) {
        await emitLateApprovalNoticeOnce(commit, req, dateCheck.reason, dateCheck.todayIstKey);
      } else {
        await emitAllApprovedNoticeOnce(commit, req);
      }
    } else if (dateCheck.needsNewEffectiveDate) {
      await emitLateApprovalNoticeOnce(commit, req, dateCheck.reason, dateCheck.todayIstKey);
    }
    if (typeof commit.save === 'function') await commit.save();
    await logAction(
      String(req.user.trackId || req.user._id || 'HOD'),
      String(req.user.name || req.user.username || 'HoD'),
      String(req.user.role || 'hod'),
      'Commit Row Approved',
      `Approved commit ${commit.trackId}`,
      'data',
      'info',
      req.ip || '127.0.0.1',
      req.user.sessionId || '',
      { module: 'timetable', subType: 'commit-approve', commitTrackId: commit.trackId }
    );
    return {
      ok: true,
      status: 200,
      idempotent: false,
      becameFullyApproved: allApproved,
      needsNewEffectiveDate: Boolean(commit.needsNewEffectiveDate),
      lateApproval: Boolean(dateCheck.needsNewEffectiveDate),
      code: dateCheck.needsNewEffectiveDate ? 'PUB-12' : undefined,
      commit
    };
  }

  // Legacy commit without approvals[] array
  if (commit.status === 'approved') {
    return {
      ok: true,
      status: 200,
      idempotent: true,
      alreadyDecided: true,
      needsNewEffectiveDate: Boolean(commit.needsNewEffectiveDate),
      lateApproval: Boolean(commit.needsNewEffectiveDate),
      commit
    };
  }
  if (commit.status !== 'pending_approval') {
    return { ok: false, status: 409, code: 'INVALID_STATE', error: `Commit cannot be approved; status is '${commit.status}'` };
  }
  const dateCheck = await validateCommitEffectiveDateOnApprove(commit, now);
  if (!dateCheck.ok) return dateCheck;

  commit.status = 'approved';
  commit.approver = approverSnapshot;
  if (dateCheck.needsNewEffectiveDate) {
    commit.needsNewEffectiveDate = true;
    commit.lateApprovalAt = now;
    commit.lateApprovalReason = dateCheck.reason || '';
  }
  if (typeof commit.save === 'function') await commit.save();
  if (ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'updateMany')) {
    await M.WorkspaceClassDraft.updateMany({ submittedTrackId: commit.trackId }, { $set: { state: 'approved' } });
  }
  if (dateCheck.needsNewEffectiveDate) {
    await emitLateApprovalNoticeOnce(commit, req, dateCheck.reason, dateCheck.todayIstKey);
  } else {
    await emitAllApprovedNoticeOnce(commit, req);
  }
  await logAction(
    String(req.user.trackId || req.user._id || 'HOD'),
    String(req.user.name || req.user.username || 'HoD'),
    String(req.user.role || 'hod'),
    'Commit Approved',
    `Approved commit ${commit.trackId}`,
    'data',
    'info',
    req.ip || '127.0.0.1',
    req.user.sessionId || '',
    { module: 'timetable', subType: 'commit-approve', commitTrackId: commit.trackId }
  );
  return {
    ok: true,
    status: 200,
    idempotent: false,
    becameFullyApproved: true,
    needsNewEffectiveDate: Boolean(commit.needsNewEffectiveDate),
    lateApproval: Boolean(dateCheck.needsNewEffectiveDate),
    code: dateCheck.needsNewEffectiveDate ? 'PUB-12' : undefined,
    commit
  };
}

/**
 * Atomic idempotent reject transition (`findOneAndUpdate` + `arrayFilters`),
 * returning the whole push back to Development and revoking HOD approval shares (PUB-5, SHR-6).
 */
async function applyAtomicReject({ commit, row, req, reason }) {
  const cleanReason = sanitizeToString(reason || 'Rejected by HoD');
  const now = new Date();

  if (row) {
    if (row.status === 'rejected' && commit.status === 'rejected') {
      return { ok: true, status: 200, idempotent: true, alreadyDecided: true, commit };
    }
    if (commit.status !== 'pending_approval') {
      return {
        ok: false,
        status: 409,
        code: commit.status === 'rejected' ? 'PUB-5' : 'INVALID_STATE',
        error: `Commit cannot be rejected; current status is '${commit.status}'`
      };
    }

    let rejectedDoc = null;
    if (isAtomicCommitQueryable()) {
      rejectedDoc = await safeExec(M.TimetableCommit.findOneAndUpdate(
        {
          _id: commit._id,
          status: 'pending_approval',
          approvals: { $elemMatch: { deptId: row.deptId, status: 'pending' } }
        },
        {
          $set: {
            status: 'rejected',
            notes: cleanReason,
            needsNewEffectiveDate: false,
            lateApprovalAt: null,
            lateApprovalReason: '',
            'approvals.$[row].status': 'rejected',
            'approvals.$[row].decidedAt': now,
            'approvals.$[row].decidedById': req.user._id || null,
            'approvals.$[row].decidedByName': req.user.name || '',
            'approvals.$[row].comment': cleanReason
          }
        },
        {
          arrayFilters: [{ 'row.deptId': row.deptId, 'row.status': 'pending' }],
          returnDocument: 'after'
        }
      ));

      if (!rejectedDoc) {
        const fresh = await findCommitByIdOrTrackId(commit.trackId);
        const freshRow = (fresh?.approvals || []).find(r => String(r.deptId) === String(row.deptId));
        if (freshRow && freshRow.status === 'rejected' && fresh.status === 'rejected') {
          return { ok: true, status: 200, idempotent: true, alreadyDecided: true, commit: fresh };
        }
        return {
          ok: false,
          status: 409,
          code: fresh?.status === 'rejected' ? 'PUB-5' : 'INVALID_STATE',
          error: `Commit cannot be rejected; current status is '${fresh?.status || commit.status}'`
        };
      }
    } else {
      row.status = 'rejected';
      row.decidedAt = now;
      row.decidedById = req.user._id || null;
      row.decidedByName = req.user.name || '';
      row.comment = cleanReason;
      commit.status = 'rejected';
      commit.notes = cleanReason;
      commit.needsNewEffectiveDate = false;
      commit.lateApprovalAt = null;
      commit.lateApprovalReason = '';
      if (typeof commit.save === 'function') await commit.save();
      rejectedDoc = commit;
    }

    await submitLock.unlockAndRevokeOnDecision({
      commitTrackId: commit.trackId,
      workspaceId: commit.workspaceId,
      classIds: commit.classIds
    });
    await emitRejectedNoticeOnce(rejectedDoc, req, cleanReason);
    await logAction(
      String(req.user.trackId || req.user._id || 'HOD'),
      String(req.user.name || req.user.username || 'HoD'),
      String(req.user.role || 'hod'),
      'Commit Rejected',
      `Rejected commit ${commit.trackId}: ${cleanReason}`,
      'data',
      'info',
      req.ip || '127.0.0.1',
      req.user.sessionId || '',
      { module: 'timetable', subType: 'commit-reject', commitTrackId: commit.trackId, reason: cleanReason }
    );
    return { ok: true, status: 200, idempotent: false, commit: rejectedDoc };
  }

  // Legacy commit without approvals[]
  if (commit.status === 'rejected') {
    return { ok: true, status: 200, idempotent: true, alreadyDecided: true, commit };
  }
  if (commit.status !== 'pending_approval') {
    return { ok: false, status: 409, code: 'INVALID_STATE', error: `Commit cannot be rejected; status is '${commit.status}'` };
  }
  commit.status = 'rejected';
  commit.notes = cleanReason;
  if (typeof commit.save === 'function') await commit.save();
  await submitLock.unlockAndRevokeOnDecision({
    commitTrackId: commit.trackId,
    workspaceId: commit.workspaceId,
    classIds: commit.classIds
  });
  await emitRejectedNoticeOnce(commit, req, cleanReason);
  await logAction(
    String(req.user.trackId || req.user._id || 'HOD'),
    String(req.user.name || req.user.username || 'HoD'),
    String(req.user.role || 'hod'),
    'Commit Rejected',
    `Rejected commit ${commit.trackId}: ${cleanReason}`,
    'data',
    'info',
    req.ip || '127.0.0.1',
    req.user.sessionId || '',
    { module: 'timetable', subType: 'commit-reject', commitTrackId: commit.trackId, reason: cleanReason }
  );
  return { ok: true, status: 200, idempotent: false, commit };
}

/**
 * Verifies whether caller is the author or an active owner-dept coordinator (PUB-1 / PUB-12 / PUB-13).
 */
async function verifyCoordinatorAuthority(req, commit, actionLabel = 'modify') {
  const caller = req.callerContext || await ttAccess.resolveCallerContext(req);
  if (ttAccess.isRealSudoUser(req.user) || ttAccess.isPrincipalUser(req.user)) {
    const reason = `Sudo Admin and Principal cannot ${actionLabel} workspace pushes`;
    await ttAccess.logPermissionRefusal(req, actionLabel, { code: 'ROLE-2', status: 403, reason }, { workspaceId: commit.workspaceId });
    return { allowed: false, status: 403, code: 'ROLE-2', error: reason };
  }

  let ws = null;
  if (commit.workspaceId && ttAccess.isModelQueryable(M.TimetableWorkspace, 'findById')) {
    ws = await safeExec(M.TimetableWorkspace.findById(commit.workspaceId));
  }

  const targetDeptId = ws?.deptId || caller.deptId || null;
  let isDeptCoord = false;
  if (targetDeptId && ttAccess.isModelQueryable(M.RoleAssignment, 'findOne')) {
    try {
      const coord = await getCoordinator(targetDeptId);
      const callerTeacherId = caller.teacherId || req.user?.teacherId || null;
      const callerTrack = String(caller.trackId || req.user?.trackId || '').trim();
      isDeptCoord = Boolean(
        coord && callerTeacherId && (
          String(coord.teacherId) === String(callerTeacherId) ||
          (coord.teacherTrackId && callerTrack && String(coord.teacherTrackId) === callerTrack)
        )
      );
    } catch {}
  }

  const authorMatch = isCommitAuthor(commit, req.user, caller);
  const isHodCaller = ttAccess.isHodUserRole(req.user, caller);
  const canLegacyFallbackCoord = !authorMatch && caller.isTtc && !isHodCaller &&
    targetDeptId && caller.deptId && String(targetDeptId) === String(caller.deptId);

  const authorized = (actionLabel === 'commit' && isHodCaller && !isDeptCoord)
    ? false
    : (authorMatch || isDeptCoord || canLegacyFallbackCoord);

  if (!authorized) {
    const code = actionLabel === 'withdraw'
      ? 'PUB-13'
      : (actionLabel === 'commit' ? 'PUB-22' : 'PUB-12');
    const reason = `Only the department timetable coordinator or push author may ${actionLabel} this push (Rule ${code})`;
    await ttAccess.logPermissionRefusal(req, actionLabel, { code, status: 403, reason }, { workspaceId: commit.workspaceId });
    return { allowed: false, status: 403, code, error: reason };
  }

  return { allowed: true, caller, workspace: ws, isDeptCoord, authorMatch };
}

/**
 * Updates commit effective date after a late approval (PUB-12):
 * validates coordinator role, fails closed (503) if calendar/exam lookup fails,
 * reruns evaluateSubmitChecks across all 9 checks, and clears needsNewEffectiveDate only when passing.
 */
async function applyNewEffectiveDate({ commit, req, effectiveDate, now: nowOpt }) {
  const now = nowOpt instanceof Date ? nowOpt : new Date();
  const authz = await verifyCoordinatorAuthority(req, commit, 'update effective date');
  if (!authz.allowed) return { ok: false, status: authz.status, code: authz.code, error: authz.error };

  if (!['pending_approval', 'approved'].includes(commit.status)) {
    return {
      ok: false,
      status: 409,
      code: 'INVALID_STATE',
      error: `Cannot update effective date when commit status is '${commit.status}'`
    };
  }

  const calCtx = await loadCalendarContextForClasses(commit.classIds || []);
  if (calCtx.lookupFailed) {
    return {
      ok: false,
      status: 503,
      code: 'PUB-12',
      error: 'The academic calendar or exam list could not be checked right now. Please try again in a moment (Rule PUB-12).'
    };
  }

  const rawDate = sanitizeToString(effectiveDate || '').trim();
  const evalRes = await evaluateSubmitChecks({
    workspaceId: commit.workspaceId,
    classIds: commit.classIds || [],
    effectiveDate: rawDate,
    expandCombined: false,
    now,
    calendarContext: calCtx
  });

  if (!evalRes.ok) {
    const effCheckItem = (evalRes.checks || []).find(c => c.id === 'effectiveDate');
    const otherFailed = (evalRes.checks || []).some(c => c.id !== 'effectiveDate' && !c.ok);
    const errMsg = (!otherFailed && effCheckItem && !effCheckItem.ok)
      ? (evalRes.effectiveDateResult?.reason || effCheckItem.findings?.[0]?.message || 'Invalid effective date')
      : 'Rule breaks block updating effective date';
    const errCode = (!otherFailed && effCheckItem && !effCheckItem.ok)
      ? (evalRes.effectiveDateResult?.code || 'PUB-8')
      : 'SUBMIT_BLOCKED_BY_RULES';
    return {
      ok: false,
      status: 400,
      code: errCode,
      error: errMsg,
      checks: evalRes.checks,
      conflicts: evalRes.hardBlocks,
      classes: (evalRes.classes || []).filter(c => !c.ok)
    };
  }

  const effKey = evalRes.effectiveDateResult?.dateKey || evalRes.effectiveDateKey;
  const effObj = new Date(`${effKey}T00:00:00+05:30`);
  let updatedCommit = commit;

  if (isAtomicCommitQueryable()) {
    updatedCommit = await safeExec(M.TimetableCommit.findOneAndUpdate(
      { _id: commit._id, status: { $in: ['pending_approval', 'approved'] } },
      {
        $set: {
          effectiveDate: effObj,
          effectiveDateKey: effKey,
          ...(commit.forNewTerm ? { goLiveAt: effObj } : {}),
          needsNewEffectiveDate: false,
          lateApprovalAt: null,
          lateApprovalReason: '',
          checks: evalRes.checks || []
        }
      },
      { returnDocument: 'after' }
    ));
    if (!updatedCommit) {
      return { ok: false, status: 409, code: 'INVALID_STATE', error: 'Commit state changed concurrently while updating effective date' };
    }
  } else {
    commit.effectiveDate = effObj;
    commit.effectiveDateKey = effKey;
    commit.needsNewEffectiveDate = false;
    commit.lateApprovalAt = null;
    commit.lateApprovalReason = '';
    if (typeof commit.save === 'function') await commit.save();
    updatedCommit = commit;
  }

  if (ttAccess.isModelQueryable(M.Notification, 'create')) {
    for (const row of (updatedCommit.approvals || [])) {
      if (!row || !row.hodId) continue;
      await sendNotice('tt.update', {
        type: 'timetable-approval',
        priority: 'Normal',
        from: req.user?.name || 'Coordinator',
        fromRole: 'TTC',
        toTeacherId: row.hodId,
        toTeacherName: row.hodName || '',
        dedupeKey: `${updatedCommit.trackId}_effdate_${row.deptId}_${effKey}`,
        message: `Commit ${updatedCommit.trackId} effective date updated to ${effKey} after Rule PUB-12 re-check.`,
        status: 'Delivered',
        read: false
      }, { reason: 'chosen' }).catch(err => console.warn('[notify] failed', 'timetable-approval', err.name));
    }
  }

  await logAction(
    String(req.user.trackId || req.user._id || 'TTC'),
    String(req.user.name || req.user.username || 'Coordinator'),
    String(req.user.role || 'teacher'),
    'Commit Effective Date Updated',
    `Updated effective date on commit ${updatedCommit.trackId} to ${effKey} after PUB-12 validation`,
    'data',
    'info',
    req.ip || '127.0.0.1',
    req.user.sessionId || '',
    { module: 'timetable', subType: 'commit-effective-date', commitTrackId: updatedCommit.trackId, effectiveDateKey: effKey }
  );

  return {
    ok: true,
    status: 200,
    effectiveDate: effObj,
    effectiveDateKey: effKey,
    checks: evalRes.checks,
    commit: updatedCommit
  };
}

/**
 * Coordinator withdraws push any time before go-live (Rule PUB-13).
 * Unlocks drafts back to 'editing' and revokes approving HOD shares (Rule SHR-6).
 */
async function applyAtomicWithdraw({ commit, req, reason = '' }) {
  const cleanReason = sanitizeToString(reason || '');
  if (['deploying', 'deployed', 'deployed_with_warnings'].includes(commit.status)) {
    return {
      ok: false,
      status: 409,
      code: 'PUB-13',
      error: `Commit ${commit.trackId} has already entered or completed go-live ('${commit.status}') and cannot be withdrawn (Rule PUB-13)`
    };
  }
  if (!['pending_approval', 'approved', 'committed', 'failed'].includes(commit.status)) {
    return {
      ok: false,
      status: 409,
      code: 'INVALID_STATE',
      error: `Commit cannot be withdrawn; status is '${commit.status}'`
    };
  }

  const authz = await verifyCoordinatorAuthority(req, commit, 'withdraw');
  if (!authz.allowed) return { ok: false, status: authz.status, code: authz.code, error: authz.error };

  let updatedCommit = commit;
  if (isAtomicCommitQueryable()) {
    updatedCommit = await safeExec(M.TimetableCommit.findOneAndUpdate(
      { _id: commit._id, status: { $in: ['pending_approval', 'approved', 'committed', 'failed'] } },
      {
        $set: {
          status: 'withdrawn',
          goLiveAt: null,
          needsNewEffectiveDate: false,
          'viewRun.status': 'cancelled',
          'windowBooking.open': false,
          'windowBooking.status': 'cancelled',
          ...(cleanReason ? { notes: cleanReason } : {})
        }
      },
      { returnDocument: 'after' }
    ));
    if (!updatedCommit) {
      const fresh = await findCommitByIdOrTrackId(commit.trackId);
      const st = fresh?.status || commit.status;
      return {
        ok: false,
        status: 409,
        code: ['deploying', 'deployed', 'deployed_with_warnings'].includes(st) ? 'PUB-13' : 'INVALID_STATE',
        error: `Commit cannot be withdrawn; current status is '${st}'`
      };
    }
  } else {
    commit.status = 'withdrawn';
    commit.goLiveAt = null;
    commit.needsNewEffectiveDate = false;
    if (commit.viewRun) commit.viewRun.status = 'cancelled';
    if (commit.windowBooking) {
      commit.windowBooking.open = false;
      commit.windowBooking.status = 'cancelled';
    }
    if (cleanReason) commit.notes = cleanReason;
    if (typeof commit.save === 'function') await commit.save();
    updatedCommit = commit;
  }

  if (M.MaintenanceWindow) {
    try {
      await M.MaintenanceWindow.updateMany(
        { commitTrackId: updatedCommit.trackId, status: 'scheduled' },
        {
          $set: {
            status: 'cancelled'
          },
          $push: {
            history: {
              action: 'cancelled',
              performedAt: new Date(),
              reason: cleanReason || 'Commit withdrawn'
            }
          }
        }
      );
    } catch (_) {}
  }

  await submitLock.unlockAndRevokeOnDecision({
    commitTrackId: updatedCommit.trackId,
    workspaceId: updatedCommit.workspaceId,
    classIds: updatedCommit.classIds
  });

  if (updatedCommit.workspaceId) {
    await endAutoSharesForWorkspace(updatedCommit.workspaceId, 'withdrawn').catch(() => {});
  }

  if (ttAccess.isModelQueryable(M.Notification, 'create')) {
    const recips = [...(updatedCommit.approvals || []), ...(updatedCommit.notified || [])];
    const sentTo = new Set();
    for (const r of recips) {
      if (!r || !r.hodId) continue;
      const hKey = String(r.hodId);
      if (sentTo.has(hKey)) continue;
      sentTo.add(hKey);
      await sendNotice('tt.update', {
        type: 'timetable-approval',
        priority: 'Normal',
        from: req.user?.name || 'Coordinator',
        fromRole: 'TTC',
        toTeacherId: r.hodId,
        toTeacherName: r.hodName || '',
        dedupeKey: `${updatedCommit.trackId}_withdrawn_${r.deptId || hKey}`,
        message: `Commit ${updatedCommit.trackId} ("${updatedCommit.message || 'Timetable push'}") was withdrawn by ${req.user?.name || 'Coordinator'}.`,
        status: 'Delivered',
        read: false
      }, { reason: 'chosen' }).catch(err => console.warn('[notify] failed', 'timetable-approval', err.name));
    }
  }

  await logAction(
    String(req.user.trackId || req.user._id || 'TTC'),
    String(req.user.name || req.user.username || 'Coordinator'),
    String(req.user.role || 'teacher'),
    'Commit Withdrawn',
    `Withdrew commit ${updatedCommit.trackId}${cleanReason ? `: ${cleanReason}` : ''}`,
    'data',
    'info',
    req.ip || '127.0.0.1',
    req.user.sessionId || '',
    { module: 'timetable', subType: 'commit-withdraw', commitTrackId: updatedCommit.trackId }
  );

  return { ok: true, status: 200, commit: updatedCommit };
}

function istDateTimeToUtcDate(dateKey, minutesFromMidnight = 0) {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, minutesFromMidnight, 0, 0) - (330 * 60 * 1000));
}

/**
 * Computes the next break time in IST for a timing set after `now` (Rule PUB-15 / Phase 10.2).
 */
function computeNextBreakAfter(now = new Date(), timingSetCode = 'SET_1') {
  const code = TTTime.normalizeSetCode(timingSetCode);
  const set = TTTime.getTimingSet(code);
  const breaks = set?.breaks || { morning: [600, 615], lunch: [750, 795], tea: [885, 900] };
  const candidates = [
    { label: 'Morning Break', startMin: Number(breaks.morning?.[0] ?? 600) },
    { label: 'Lunch Break', startMin: Number(breaks.lunch?.[0] ?? 750) },
    { label: 'Tea Break', startMin: Number(breaks.tea?.[0] ?? 885) }
  ].sort((a, b) => a.startMin - b.startMin);

  const { dateKey, hhmm } = getIstClockParts(now);
  const [hh, mm] = String(hhmm || '00:00').split(':').map(n => parseInt(n, 10) || 0);
  const nowMin = (hh * 60) + mm;

  const sameDay = candidates.find(b => b.startMin > nowMin);
  if (sameDay) {
    return {
      timingSetCode: code,
      breakLabel: sameDay.label,
      breakStartMin: sameDay.startMin,
      dateKey,
      scheduledAt: istDateTimeToUtcDate(dateKey, sameDay.startMin)
    };
  }
  const nextDateKey = addDaysToDateKey(dateKey, 1);
  const firstBreak = candidates[0];
  return {
    timingSetCode: code,
    breakLabel: firstBreak.label,
    breakStartMin: firstBreak.startMin,
    dateKey: nextDateKey,
    scheduledAt: istDateTimeToUtcDate(nextDateKey, firstBreak.startMin)
  };
}

function computeViewRunSchedule(commit, classDocs = [], now = new Date()) {
  const classMap = new Map((classDocs || []).filter(Boolean).map(c => [String(c._id), c]));
  const ids = (commit?.classIds || []).filter(Boolean).map(String);
  const nameByIndex = new Map();
  ids.forEach((cid, i) => {
    nameByIndex.set(cid, (commit?.classNames || [])[i] || '');
  });

  const perClass = ids.map(cid => {
    const cls = classMap.get(cid) || null;
    const setCode = cls?.timingSetCode || (cls?.year ? timingSetCodeForYear(cls.year) : null) || 'SET_1';
    // Development: run now instead of at the class's next break.
    const nextBrk = skipsDateWait()
      ? { ...computeNextBreakAfter(now, setCode), scheduledAt: now }
      : computeNextBreakAfter(now, setCode);
    return {
      classId: cid,
      className: cls?.name || nameByIndex.get(cid) || '',
      timingSetCode: nextBrk.timingSetCode,
      breakLabel: nextBrk.breakLabel,
      breakStartMin: nextBrk.breakStartMin,
      scheduledAt: nextBrk.scheduledAt,
      status: 'scheduled',
      completedAt: null
    };
  });

  let scheduledAt = null;
  for (const item of perClass) {
    if (item.scheduledAt && (!scheduledAt || item.scheduledAt < scheduledAt)) {
      scheduledAt = item.scheduledAt;
    }
  }
  if (!scheduledAt) {
    scheduledAt = computeNextBreakAfter(now, 'SET_1').scheduledAt;
  }

  return {
    status: 'scheduled',
    scheduledAt,
    completedAt: null,
    perClass
  };
}

function computeWindowBookingEnvelope(commit, now = new Date()) {
  const effKey = getCommitEffectiveDateKey(commit);
  const prevKey = effKey ? addDaysToDateKey(effKey, -1) : '';
  const range = effKey && skipsDateWait() ? devWindowRange(effKey, now) : null;
  return {
    open: true,
    openedAt: now,
    allowedFrom: range ? range.allowedFrom : (prevKey ? istDateTimeToUtcDate(prevKey, 18 * 60) : null),
    allowedUntil: range ? range.allowedUntil : (effKey ? istDateTimeToUtcDate(effKey, 7 * 60 + 15) : null),
    status: 'unbooked',
    windowId: null
  };
}

/**
 * Atomic coordinator commit after all required HOD approvals are complete (Rule PUB-22).
 * - Coordinator only (403 PUB-22 otherwise; Sudo/Principal 403 ROLE-2)
 * - Refused unless every required approval is in, commit is still ready ('approved'), and not already committed (409 PUB-22)
 * - Refused if late/stale effective date still requires re-check (409 PUB-12)
 * - Schedules Phase 10 view run at each class's next break and opens Phase 11 maintenance window booking
 * - Leaves Production completely untouched (PUB-22) and sends zero change notices (PUB-20)
 */
async function applyAtomicCommit({ commit, req, now: nowOpt }) {
  const now = nowOpt instanceof Date ? nowOpt : new Date();
  const authz = await verifyCoordinatorAuthority(req, commit, 'commit');
  if (!authz.allowed) return { ok: false, status: authz.status, code: authz.code, error: authz.error };

  if (commit.status === 'committed' || commit.committedAt) {
    return {
      ok: false,
      status: 409,
      code: 'PUB-22',
      error: `Commit ${commit.trackId} has already been committed (Rule PUB-22)`
    };
  }
  if (commit.status === 'pending_approval') {
    return {
      ok: false,
      status: 409,
      code: 'PUB-22',
      error: `All required HoDs must approve ${commit.trackId} before committing (Rule PUB-22)`
    };
  }
  if (commit.status === 'rejected') {
    return {
      ok: false,
      status: 409,
      code: 'PUB-5',
      error: `Commit ${commit.trackId} was rejected and returned to Development (Rule PUB-5)`
    };
  }
  if (commit.status === 'withdrawn') {
    return {
      ok: false,
      status: 409,
      code: 'PUB-13',
      error: `Commit ${commit.trackId} was withdrawn and cannot be committed (Rule PUB-13)`
    };
  }
  if (commit.status !== 'approved') {
    return {
      ok: false,
      status: 409,
      code: 'PUB-22',
      error: `Commit ${commit.trackId} cannot be committed; current status is '${commit.status}'`
    };
  }

  const approvals = Array.isArray(commit.approvals) ? commit.approvals : [];
  if (approvals.some(a => !a || a.status !== 'approved')) {
    return {
      ok: false,
      status: 409,
      code: 'PUB-22',
      error: `All required HoD approvals must be complete before committing ${commit.trackId} (Rule PUB-22)`
    };
  }

  const passedCheck = isEffectiveDatePassed(commit, now);
  if (commit.needsNewEffectiveDate || passedCheck.passed) {
    if (!commit.needsNewEffectiveDate && isAtomicCommitQueryable()) {
      await safeExec(M.TimetableCommit.findOneAndUpdate(
        { _id: commit._id, status: 'approved', needsNewEffectiveDate: { $ne: true } },
        {
          $set: {
            needsNewEffectiveDate: true,
            lateApprovalAt: now,
            lateApprovalReason: `Effective date ${passedCheck.effKey} has already passed (IST ${passedCheck.todayIstKey}); coordinator must choose a new date and re-run checks before committing (Rule PUB-12).`
          }
        },
        { returnDocument: 'after' }
      ));
    }
    return {
      ok: false,
      status: 409,
      code: 'PUB-12',
      error: `Effective date ${passedCheck.effKey || ''} requires update and check re-run before committing (Rule PUB-12)`.trim()
    };
  }

  let classDocs = [];
  if (Array.isArray(commit.classIds) && commit.classIds.length > 0 && ttAccess.isModelQueryable(M.Class, 'find')) {
    try {
      classDocs = (await safeExec(M.Class.find({ _id: { $in: commit.classIds } }))) || [];
    } catch {}
  }

  const viewRun = computeViewRunSchedule(commit, classDocs, now);
  const windowBooking = commit.forNewTerm ? { open: false, status: 'unbooked', windowId: null } : computeWindowBookingEnvelope(commit, now);
  const committedBy = {
    id: req.user._id || null,
    name: req.user.name || req.user.fullName || req.user.username || 'Coordinator',
    trackId: req.user.trackId || ''
  };

  let updatedCommit = null;
  if (isAtomicCommitQueryable()) {
    updatedCommit = await safeExec(M.TimetableCommit.findOneAndUpdate(
      {
        _id: commit._id,
        status: 'approved',
        needsNewEffectiveDate: { $ne: true },
        approvals: { $not: { $elemMatch: { status: { $ne: 'approved' } } } }
      },
      {
        $set: {
          status: 'committed',
          committedAt: now,
          committedBy,
          viewRun,
          windowBooking
        }
      },
      { returnDocument: 'after' }
    ));

    if (!updatedCommit) {
      const fresh = await findCommitByIdOrTrackId(commit.trackId);
      const st = fresh?.status || commit.status;
      if (st === 'committed' || fresh?.committedAt) {
        return {
          ok: false,
          status: 409,
          code: 'PUB-22',
          error: `Commit ${commit.trackId} has already been committed (Rule PUB-22)`
        };
      }
      if (fresh?.needsNewEffectiveDate) {
        return {
          ok: false,
          status: 409,
          code: 'PUB-12',
          error: 'Effective date requires coordinator update before committing (Rule PUB-12)'
        };
      }
      return {
        ok: false,
        status: 409,
        code: st === 'rejected' ? 'PUB-5' : (st === 'withdrawn' ? 'PUB-13' : 'PUB-22'),
        error: `Commit ${commit.trackId} cannot be committed; current status is '${st}'`
      };
    }
  } else {
    commit.status = 'committed';
    commit.committedAt = now;
    commit.committedBy = committedBy;
    commit.viewRun = viewRun;
    commit.windowBooking = windowBooking;
    if (typeof commit.save === 'function') await commit.save();
    updatedCommit = commit;
  }

  if (ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'updateMany')) {
    await M.WorkspaceClassDraft.updateMany(
      { submittedTrackId: updatedCommit.trackId, state: { $in: ['submitted', 'approved'] } },
      { $set: { state: 'committed' } }
    );
  }

  await logAction(
    String(req.user.trackId || req.user._id || 'TTC'),
    String(committedBy.name || 'Coordinator'),
    String(req.user.role || 'teacher'),
    'Commit Committed',
    `Committed approved push ${updatedCommit.trackId}; view run scheduled for ${viewRun.scheduledAt ? viewRun.scheduledAt.toISOString() : 'next break'} ${commit.forNewTerm ? 'it goes live with the semester switch' : 'and maintenance window booking opened'}`,
    'data',
    'info',
    req.ip || '127.0.0.1',
    req.user.sessionId || '',
    {
      module: 'timetable',
      subType: 'commit-commit',
      commitTrackId: updatedCommit.trackId,
      viewRunScheduledAt: viewRun.scheduledAt || null,
      windowBookingOpen: !commit.forNewTerm
    }
  );

  return {
    ok: true,
    status: 200,
    commit: updatedCommit,
    viewRun,
    windowBooking
  };
}

/**
 * Enriches commits for GET /commits/tracker and GET /commits/:trackId (FEAT-9, PUB-11..14).
 */
async function enrichCommitsForTracker(commits = [], req, callerOpt = null) {
  const caller = callerOpt || req?.callerContext || await ttAccess.resolveCallerContext(req);
  const callerHodDeptIds = await resolveCallerHodDeptIds(req?.user, caller);
  const isHodU = ttAccess.isHodUserRole(req?.user, caller);
  const isSudoOrPrincipal = ttAccess.isRealSudoUser(req?.user) || ttAccess.isPrincipalUser(req?.user);
  const { dateKey: todayIstKey } = getIstClockParts();

  // Resolve coordinator dept authority once
  const callerCoordDeptIds = new Set();
  if (!isSudoOrPrincipal) {
    const candidateDepts = new Set([
      ...(caller?.deptId ? [String(caller.deptId)] : []),
      ...(req?.user?.deptId ? [String(req.user.deptId)] : []),
      ...commits.map(c => c?.workspaceDeptId || c?.deptId).filter(Boolean).map(String)
    ]);
    for (const dId of candidateDepts) {
      if (!dId) continue;
      if (ttAccess.isModelQueryable(M.RoleAssignment, 'findOne')) {
        try {
          const coord = await getCoordinator(dId);
          const callerTeacherId = caller?.teacherId || req?.user?.teacherId || null;
          if (coord && callerTeacherId && String(coord.teacherId) === String(callerTeacherId)) {
            callerCoordDeptIds.add(String(dId));
          }
        } catch {}
      }
    }
    if (caller?.isTtc && !isHodU && caller?.deptId) {
      callerCoordDeptIds.add(String(caller.deptId));
    }
  }

  const wsIds = [...new Set(commits.map(c => c?.workspaceId).filter(Boolean).map(String))];
  const trackIds = [...new Set(commits.map(c => c?.trackId).filter(Boolean).map(String))];

  const commentsByWs = new Map();
  if (wsIds.length > 0 && ttAccess.isModelQueryable(M.WorkspaceComment, 'find')) {
    try {
      const allComments = (await safeExec(M.WorkspaceComment.find({ workspaceId: { $in: wsIds } }))) || [];
      for (const cm of allComments) {
        if (!cm || !cm.workspaceId) continue;
        const wKey = String(cm.workspaceId);
        if (!commentsByWs.has(wKey)) commentsByWs.set(wKey, []);
        commentsByWs.get(wKey).push(cm);
      }
    } catch {}
  }

  const commitClassesByTrack = new Map();
  if (trackIds.length > 0 && ttAccess.isModelQueryable(M.TimetableCommitClass, 'find')) {
    try {
      const allCC = (await safeExec(M.TimetableCommitClass.find({ commitTrackId: { $in: trackIds } }))) || [];
      for (const cc of allCC) {
        if (!cc || !cc.commitTrackId) continue;
        const tKey = String(cc.commitTrackId);
        if (!commitClassesByTrack.has(tKey)) commitClassesByTrack.set(tKey, []);
        commitClassesByTrack.get(tKey).push(cc);
      }
    } catch {}
  }

  const wsById = new Map();
  if (wsIds.length > 0 && ttAccess.isModelQueryable(M.TimetableWorkspace, 'find')) {
    try {
      const wsDocs = (await safeExec(M.TimetableWorkspace.find({ _id: { $in: wsIds } }))) || [];
      for (const w of wsDocs) {
        if (w && w._id) wsById.set(String(w._id), w);
      }
    } catch {}
  }

  const windowByCommitTrack = new Map();
  if (trackIds.length > 0 && ttAccess.isModelQueryable(M.MaintenanceWindow, 'find')) {
    try {
      const winDocs = (await safeExec(
        M.MaintenanceWindow.find({
          commitTrackId: { $in: trackIds },
          status: { $in: ['scheduled', 'active'] }
        }).select('trackId commitTrackId status startTime endTime hasOpenErrors')
      )) || [];
      for (const w of winDocs) {
        if (w && w.commitTrackId && !windowByCommitTrack.has(String(w.commitTrackId))) {
          windowByCommitTrack.set(String(w.commitTrackId), w);
        }
      }
    } catch {}
  }

  return commits.map(c => {
    const classSet = new Set((c.classIds || []).filter(Boolean).map(String));
    const ws = c.workspaceId ? wsById.get(String(c.workspaceId)) : null;
    const isAuthor = isCommitAuthor(c, req?.user, caller);
    const wsDept = ws?.deptId ? String(ws.deptId) : '';
    const isCoordForCommit = Boolean(!isSudoOrPrincipal && (isAuthor || (wsDept && callerCoordDeptIds.has(wsDept))));

    const rawApprovals = Array.isArray(c.approvals) ? c.approvals : [];
    const approvals = rawApprovals.map(row => {
      const isMine = Boolean(
        !isSudoOrPrincipal &&
        !isAuthor &&
        isHodU &&
        rowMatchesCaller(row, callerHodDeptIds, req?.user, caller)
      );
      return {
        ...row,
        reminderCount: Number(row.reminderCount || 0),
        lastRemindedDateKey: row.lastRemindedDateKey || '',
        lastRemindedAt: row.lastRemindedAt || null,
        isMine,
        canDecide: Boolean(isMine && c.status === 'pending_approval' && row.status === 'pending')
      };
    });

    const notified = Array.isArray(c.notified) ? c.notified : [];
    const isNotifiedOnly = Boolean(
      !approvals.some(a => a.isMine) &&
      isHodU &&
      notified.some(n => rowMatchesCaller(n, callerHodDeptIds, req?.user, caller))
    );

    const lateState = isEffectiveDatePassed(c);
    const needsNewEffectiveDate = Boolean(
      c.needsNewEffectiveDate ||
      (['pending_approval', 'approved'].includes(c.status) && lateState.passed)
    );

    const allRowsApproved = approvals.length > 0
      ? approvals.every(a => a && a.status === 'approved')
      : c.status === 'approved';
    const canCommit = Boolean(
      !isSudoOrPrincipal &&
      isCoordForCommit &&
      c.status === 'approved' &&
      allRowsApproved &&
      !needsNewEffectiveDate &&
      !c.committedAt
    );

    const canWithdraw = Boolean(
      !isSudoOrPrincipal &&
      isCoordForCommit &&
      ['pending_approval', 'approved', 'committed'].includes(c.status)
    );
    const canPickNewDate = Boolean(
      !isSudoOrPrincipal &&
      isCoordForCommit &&
      needsNewEffectiveDate &&
      ['pending_approval', 'approved'].includes(c.status)
    );
    const canBookWindow = Boolean(
      !isSudoOrPrincipal &&
      isCoordForCommit &&
      c.status === 'committed' &&
      (!c.windowBooking || c.windowBooking.status === 'unbooked' || c.windowBooking.open)
    );
    const bookedWin = windowByCommitTrack.get(String(c.trackId)) || null;
    const canManageWin = Boolean(ttAccess.isRealSudoUser(req?.user) || ttAccess.isSuperAdmin?.(req?.user) || req?.access?.flags?.isSuper || isCoordForCommit);
    const canRescheduleWindow = Boolean(
      canManageWin &&
      c.status === 'committed' &&
      c.windowBooking?.status === 'booked' &&
      (!bookedWin || bookedWin.status === 'scheduled')
    );
    const canStopWindow = Boolean(
      canManageWin &&
      bookedWin &&
      bookedWin.status === 'active'
    );
    const canCancelWindow = Boolean(
      canManageWin &&
      bookedWin &&
      bookedWin.status === 'scheduled'
    );

    const ccList = commitClassesByTrack.get(String(c.trackId)) || [];
    const classNameMap = new Map();
    (c.classIds || []).forEach((cid, i) => {
      classNameMap.set(String(cid), (c.classNames || [])[i] || String(cid));
    });
    const slotChoices = [];
    for (const cc of ccList) {
      const clsStr = String(cc.classId);
      if (cc.className) classNameMap.set(clsStr, cc.className);
      const srcGrid = Array.isArray(cc.grid) ? cc.grid : [];
      for (const s of srcGrid) {
        if (!s || s.isSpanContinuation) continue;
        slotChoices.push({
          classId: clsStr,
          className: cc.className || classNameMap.get(clsStr) || '',
          day: s.day,
          period: s.period,
          span: s.span || 1,
          slotKey: `${s.day}_${s.period}`,
          subject: s.subject || s.activityLabel || '',
          teacher: s.teacher || '',
          room: s.room || ''
        });
      }
    }

    const fmtSlotSummary = (s) => {
      if (!s) return 'Free';
      const subj = s.subject || s.activityLabel || 'Session';
      return [subj, s.teacher, s.room].filter(Boolean).join(' · ') || 'Free';
    };
    const changes = [];
    let addedCount = 0;
    let modifiedCount = 0;
    let removedCount = 0;
    const summaryClasses = Array.isArray(c.classes) ? c.classes : [];
    const changeSources = ccList.length ? ccList : summaryClasses;
    for (const cc of changeSources) {
      const clsStr = String(cc.classId || '');
      const clsName = cc.className || classNameMap.get(clsStr) || 'Class';
      const csList = Array.isArray(cc.changedSlots) ? cc.changedSlots : [];
      for (const cs of csList) {
        if (!cs) continue;
        const op = cs.op === 'add' ? 'add' : (cs.op === 'remove' ? 'del' : 'mod');
        if (op === 'add') addedCount++;
        else if (op === 'del') removedCount++;
        else modifiedCount++;
        const dayShort = String(cs.day || '').slice(0, 3);
        const span = Number(cs.span || 1);
        const pNum = Number(cs.period || 1);
        const slotLbl = `${dayShort} P${pNum}${span > 1 ? `–${pNum + span - 1}` : ''}`;
        changes.push({
          cls: clsName,
          classId: clsStr,
          day: cs.day || '',
          period: pNum,
          span,
          slot: slotLbl,
          op,
          before: op === 'add' ? 'Free' : fmtSlotSummary(cs.before),
          after: op === 'del' ? 'Free' : fmtSlotSummary(cs.slot),
          short: op === 'del' ? '—' : (cs.slot?.subject || cs.slot?.activityLabel || 'Slot')
        });
      }
      if (csList.length === 0 && cc.diff) {
        addedCount += Number(cc.diff.added || 0);
        modifiedCount += Number(cc.diff.modified || 0);
        removedCount += Number(cc.diff.removed || 0);
      }
    }

    const savedCheckMap = new Map(
      (Array.isArray(c.checks) ? c.checks : [])
        .filter(Boolean)
        .map(ch => [String(ch.id || ch.key || ''), ch])
    );
    const checks = (SUBMIT_CHECK_DEFS || []).map(def => {
      if (def.id === 'effectiveDate' && needsNewEffectiveDate) {
        return {
          id: def.id,
          label: def.label,
          status: 'fail',
          message: c.lateApprovalReason || `Effective date ${lateState.effKey} has passed. Coordinator must pick a new date.`
        };
      }
      const saved = savedCheckMap.get(def.id);
      if (!saved) {
        return { id: def.id, label: def.label, status: 'pass', message: '' };
      }
      const findings = Array.isArray(saved.findings) ? saved.findings : [];
      const hasFail = saved.ok === false;
      const warnFinding = findings.find(f => f && f.level === 'Warning');
      const failFinding = findings.find(f => f && f.level !== 'Warning') || findings[0];
      const status = hasFail ? 'fail' : (warnFinding ? 'warn' : 'pass');
      const message = hasFail
        ? (failFinding?.message || '')
        : (warnFinding?.message || '');
      return { id: def.id, label: def.label, status, message };
    });

    const wsComments = c.workspaceId ? (commentsByWs.get(String(c.workspaceId)) || []) : [];
    const scopedRaw = wsComments.filter(cm => {
      if (!cm) return false;
      if (cm.anchor?.type === 'workspace') return true;
      if (cm.anchor?.classId && classSet.size > 0) return classSet.has(String(cm.anchor.classId));
      return classSet.size === 0;
    });
    const repliesByParent = new Map();
    for (const cm of scopedRaw) {
      const pKey = cm.parentId ? String(cm.parentId) : (cm.threadId ? String(cm.threadId) : '');
      if (pKey) {
        if (!repliesByParent.has(pKey)) repliesByParent.set(pKey, []);
        repliesByParent.get(pKey).push({
          _id: cm._id,
          who: cm.authorName || 'Faculty',
          body: cm.body || '',
          createdAt: cm.createdAt || null
        });
      }
    }
    const scopedComments = scopedRaw
      .filter(cm => !cm.parentId)
      .map(cm => ({
        _id: cm._id,
        workspaceId: cm.workspaceId,
        anchor: cm.anchor || {},
        className: cm.anchor?.classId ? (classNameMap.get(String(cm.anchor.classId)) || '') : '',
        body: cm.body || '',
        authorName: cm.authorName || 'Faculty',
        status: cm.status || 'open',
        createdAt: cm.createdAt || null,
        replies: repliesByParent.get(String(cm._id)) || []
      }));

    return {
      ...c,
      effectiveDateKey: getCommitEffectiveDateKey(c),
      needsNewEffectiveDate,
      lateApprovalReason: needsNewEffectiveDate
        ? (c.lateApprovalReason || `Effective date ${lateState.effKey} has passed; coordinator must pick a new date and re-run checks (Rule PUB-12).`)
        : '',
      approvals,
      notified,
      changes,
      diffCounts: { added: addedCount, modified: modifiedCount, removed: removedCount },
      checks,
      comments: scopedComments,
      slotChoices,
      todayIstKey,
      activeWindow: bookedWin ? {
        trackId: bookedWin.trackId,
        status: bookedWin.status,
        startTime: bookedWin.startTime,
        endTime: bookedWin.endTime,
        hasOpenErrors: Boolean(bookedWin.hasOpenErrors)
      } : null,
      viewer: {
        isAuthor,
        isCoordinator: isCoordForCommit,
        isHodApprover: approvals.some(a => a.isMine),
        canApproveOwnRow: approvals.some(a => a.canDecide),
        canCommit,
        canComment: Boolean(!isSudoOrPrincipal && (isCoordForCommit || approvals.some(a => a.isMine))),
        canWithdraw,
        canPickNewDate,
        canBookWindow,
        canRescheduleWindow,
        canStopWindow,
        canCancelWindow,
        isNotifiedOnly,
        isReadOnlyReader: isSudoOrPrincipal
      }
    };
  });
}

module.exports = {
  isAtomicCommitQueryable,
  findCommitByIdOrTrackId,
  isCommitAuthor,
  resolveCallerHodDeptIds,
  rowMatchesCaller,
  authorizeCommitDecision,
  isEffectiveDatePassed,
  validateCommitEffectiveDateOnApprove,
  applyAtomicApprove,
  applyAtomicReject,
  applyAtomicCommit,
  applyAtomicWithdraw,
  applyNewEffectiveDate,
  computeNextBreakAfter,
  computeViewRunSchedule,
  computeWindowBookingEnvelope,
  enrichCommitsForTracker
};
