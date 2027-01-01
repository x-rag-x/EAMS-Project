/**
 * services/timetableDeploy.js
 * One unified deployment pipeline (D8) for production timetables.
 * Input: an approved TimetableCommit (or commit trackId/doc)
 * Output: DeployRun with per-stage results.
 * Stages:
 *  - Gate
 *  - Write (atomic transaction)
 *  - Link staff & subjects, create assignments
 *  - Combined classes
 *  - Boards
 *  - Notifications
 *  - Teacher matrix refresh & DayInstance cache reset
 *  - Finalize
 */

const mongoose = require('mongoose');
const M = require('../models');
const { gridToSlotsObj } = require('./timetableEffective');
const { isModelQueryable, isDbConnected } = require('../utils/dbQuery');
const { activeTerm } = require('./terms/termOf');
const { sendNotice, alreadySent } = require('./notify/legacy');
const { diffGrids, applyChangedSlotsToGrid } = require('./timetableDiff');
const TTBlocks = require('../utils/spanBlocks');
const { invalidateProductionCache } = require('../utils/teacherSchedule');
const bellScheduler = require('./bellScheduler');
const { logAction } = require('../utils/logAction');
const { todayInInstitutionTz } = require('../utils/institutionTime');
const { detectConflictsV2 } = require('./timetableConflicts');
const { productionIdFor } = require('./devDrafts');
const { timingSetCodeForYear } = require('../utils/timingSet');
const ttRulebook = require('./ttRulebook');
const { syncClassSubjectSet } = require('./subjectSetService');

/**
 * Execute the 8-stage deployment pipeline for a TimetableCommit
 * @param {string|Object} commitIdOrDoc - TimetableCommit document, _id, or trackId
 * @param {Object} [options]
 * @param {Object} [options.actor] - User initiating the deploy
 * @param {Map|Object} [options.classGrids] - Optional map of classId -> grid (e.g. from legacy publish adapter)
 * @param {Object} [options.injectedFailure] - For test verification: { stage: Number, error: String }
 * @param {boolean} [options.autoApprove] - Automatically approve if exempt/legacy
 * @param {{dateKey: string, moving: Map}} [options.termSwitch] - Set by the semester switch only: its day, and the
 *   term each moving batch goes into. A push for a new semester goes live no other way
 * @returns {Promise<Object>} { ok, commit, deployRun, error }
 */
async function executeDeployPipeline(commitIdOrDoc, options = {}) {
  const { actor = {}, classGrids = {}, injectedFailure = null, autoApprove = false } = options;
  const enabledRules = options.enabledRules || await ttRulebook.getEnabledRulesMap();

  // Resolve commit document
  let commit = null;
  if (typeof commitIdOrDoc === 'string') {
    commit = await M.TimetableCommit.findOne({
      $or: [{ trackId: commitIdOrDoc }, { _id: mongoose.isValidObjectId(commitIdOrDoc) ? commitIdOrDoc : null }]
    });
  } else if (commitIdOrDoc && (commitIdOrDoc._id || commitIdOrDoc.trackId)) {
    commit = commitIdOrDoc;
  }
  if (!commit) {
    throw new Error('TimetableCommit record not found');
  }

  // Initialize DeployRun
  const initialStages = [
    { key: 0, label: 'Gate', status: 'pending', retryable: false },
    { key: 1, label: 'Write', status: 'pending', retryable: false },
    { key: 2, label: 'Link & assignments', status: 'pending', retryable: true },
    { key: 3, label: 'Combined classes', status: 'pending', retryable: true },
    { key: 4, label: 'Boards', status: 'pending', retryable: true },
    { key: 5, label: 'Notifications', status: 'pending', retryable: true },
    { key: 6, label: 'Teacher matrix & Day cache', status: 'pending', retryable: true },
    { key: 7, label: 'Finalize', status: 'pending', retryable: false }
  ];

  const deployRun = await M.DeployRun.create({
    commitTrackId: commit.trackId,
    startedBy: {
      id: actor.id || actor._id || commit.author?.id || null,
      name: actor.name || commit.author?.name || 'System',
      trackId: actor.trackId || commit.author?.trackId || ''
    },
    status: 'running',
    stages: initialStages,
    report: {
      assignments: { created: 0, updated: 0, repointed: 0, removed: 0, orphans: [] },
      boards: { rooms: 0, pushed: 0, failed: 0 },
      notifications: { teachers: 0, students: 0, hods: 0, supportingHods: 0 },
      cache: { invalidated: false }
    }
  });

  commit.deployRunId = deployRun._id;
  await commit.save();

  function updateStage(key, status, extra = {}) {
    const stage = deployRun.stages.find(s => s.key === key);
    if (stage) {
      stage.status = status;
      if (status === 'running') stage.startedAt = new Date();
      if (['success', 'warning', 'failed'].includes(status)) stage.finishedAt = new Date();
      if (extra.error) stage.error = extra.error;
      if (extra.counts) stage.counts = extra.counts;
      if (extra.retryable !== undefined) stage.retryable = extra.retryable;
    }
  }

  const { termSwitch = null } = options;
  const termOfClass = await termsOfCommit(commit);

  // Fetch grids for all classes in this commit
  const resolvedClassGrids = new Map();
  for (const cId of commit.classIds) {
    const sId = String(cId);
    let deltaApplied = false;
    // PUB-17: If commit carries changedSlots delta (either in commit.classes or TimetableCommitClass),
    // apply ONLY those changed slots onto Production so untouched Production slots remain intact.
    const commitClassMeta = Array.isArray(commit.classes)
      ? commit.classes.find(cc => cc && String(cc.classId) === sId)
      : null;
    let changedSlots = Array.isArray(commitClassMeta?.changedSlots) ? commitClassMeta.changedSlots : null;
    if (!changedSlots && M.TimetableCommitClass && typeof M.TimetableCommitClass.findOne === 'function' && (mongoose.connection?.readyState === 1 || Object.prototype.hasOwnProperty.call(M.TimetableCommitClass, 'findOne'))) {
      try {
        const ccQ = M.TimetableCommitClass.findOne({ commitTrackId: commit.trackId, classId: cId });
        const ccDoc = await (typeof ccQ?.lean === 'function' ? ccQ.lean() : ccQ);
        if (ccDoc && Array.isArray(ccDoc.changedSlots) && ccDoc.changedSlots.length > 0) {
          changedSlots = ccDoc.changedSlots;
        }
      } catch (_) {}
    }

    if (classGrids[sId]) {
      resolvedClassGrids.set(sId, TTBlocks.blocksOf(classGrids[sId]));
    } else if (!commit.forNewTerm && ttRulebook.isEnabledInMap(enabledRules, 'PUB-17') && Array.isArray(changedSlots) && changedSlots.length > 0) {
      const secQ = M.SectionTimetable.findOne({ classId: cId });
      const sec = await (typeof secQ?.lean === 'function' ? secQ.lean() : secQ);
      resolvedClassGrids.set(sId, applyChangedSlotsToGrid(sec?.slots || {}, changedSlots));
      deltaApplied = true;
    }

    if (!resolvedClassGrids.has(sId) && !deltaApplied) {
      if (commit.workspaceId && M.WorkspaceClassDraft) {
        const draft = await M.WorkspaceClassDraft.findOne({ workspaceId: commit.workspaceId, classId: cId }).lean();
        if (draft && draft.grid) resolvedClassGrids.set(sId, TTBlocks.blocksOf(draft.grid));
      } else {
        // Fallback: check SemesterTemplate or existing SectionTimetable
        let tmpl = null;
        if (isModelQueryable(M.SemesterTemplate, 'findOne')) {
          tmpl = await M.SemesterTemplate.findOne({ classId: cId, status: { $in: ['approved', 'published', 'draft'] } }).sort({ updatedAt: -1 }).lean().catch(() => null);
        }
        if (tmpl && tmpl.grid) {
          resolvedClassGrids.set(sId, TTBlocks.blocksOf(tmpl.grid));
        } else {
          let sec = null;
          if (isModelQueryable(M.SectionTimetable, 'findOne')) {
            sec = await M.SectionTimetable.findOne({ classId: cId }).lean().catch(() => null);
          }
          resolvedClassGrids.set(sId, TTBlocks.blocksOf(sec?.slots || {}));
        }
      }
    }
  }

  // ─
  // STAGE 0: GATE
  // ─
  updateStage(0, 'running');
  try {
    if (injectedFailure && injectedFailure.stage === 0) {
      throw new Error(injectedFailure.error || 'Simulated failure at Stage 0 (Gate)');
    }

    if (commit.forNewTerm && !termSwitch) {
      throw new Error(`Gate failed: ${commit.trackId} is for a new semester and goes live with the semester switch only`);
    }
    if (!commit.forNewTerm) await refuseEndedTerm(commit, termOfClass);

    if (autoApprove && (commit.status === 'pending_approval' || commit.status === 'approved')) {
      commit.status = 'committed';
      commit.committedAt = commit.committedAt || new Date();
      commit.committedBy = actor?.name || 'System Auto-Approve';
      commit.approver = commit.approver || {
        id: actor?.id || actor?._id || null,
        name: actor?.name || 'System Auto-Approve',
        trackId: actor?.trackId || '',
        at: new Date(),
        comment: 'Auto-approved via privileged publish'
      };
    }

    // F4 / PUB-22: Require status 'committed' when PUB-22 is active
    if (ttRulebook.isEnabledInMap(enabledRules, 'PUB-22') && commit.status !== 'committed') {
      throw new Error(`Gate failed (PUB-22): Commit ${commit.trackId} has status '${commit.status}', must be 'committed' before deployment`);
    }

    // F4 / PUB-23: Maintenance window enforcement when PUB-23 is active
    const now = options?.now ? new Date(options.now) : new Date();
    if (!options?.skipWindowCheck && !termSwitch && ttRulebook.isEnabledInMap(enabledRules, 'PUB-23')) {
      let activeWindow = options?.window || null;
      if (!activeWindow && M.MaintenanceWindow && typeof M.MaintenanceWindow.find === 'function') {
        try {
          const wins = await M.MaintenanceWindow.find({
            commitTrackId: commit.trackId,
            status: { $in: ['scheduled', 'active'] }
          }).sort({ createdAt: -1 });
          if (Array.isArray(wins) && wins.length > 0) {
            activeWindow = wins.find(w => {
              const start = new Date(w.startTime);
              const end = new Date(w.endTime);
              return (w.status === 'active' || (start <= now && now <= end)) && !w.hasOpenErrors;
            }) || wins[0];
          }
        } catch (_) {}
      }

      if (!activeWindow) {
        throw new Error(`Gate failed (PUB-23): No active maintenance window found for commit ${commit.trackId}. Go-live requires a booked maintenance window.`);
      }

      const start = new Date(activeWindow.startTime);
      const end = new Date(activeWindow.endTime);
      const isWindowTime = (start <= now && now <= end) || activeWindow.status === 'active';
      if (!isWindowTime && !options?.forceEdit) {
        throw new Error(`Gate failed (PUB-23): Current time (${now.toISOString()}) is outside booked maintenance window (${start.toISOString()} – ${end.toISOString()})`);
      }
    }

    // F3 / PUB-10: Re-run readiness checks at go-live with the shared submitChecks engine when PUB-10 & PUB-3 are enabled
    if (commit.workspaceId && ttRulebook.isEnabledInMap(enabledRules, 'PUB-10') && ttRulebook.isEnabledInMap(enabledRules, 'PUB-3')) {
      try {
        const { evaluateSubmitChecks } = require('./submitChecks');
        const checksResult = await evaluateSubmitChecks({
          workspaceId: commit.workspaceId,
          classIds: commit.classIds,
          effectiveDate: commit.effectiveDateKey || commit.effectiveDate,
          expandCombined: true,
          enabledRules,
          atGoLive: true,
          moving: termSwitch && termSwitch.moving
        });
        if (!checksResult.ok && checksResult.hardBlocks && checksResult.hardBlocks.length > 0) {
          throw new Error(`Gate failed (PUB-10): ${checksResult.hardBlocks[0].message || 'Readiness checks failed'}`);
        }
      } catch (checkErr) {
        if (checkErr.message && checkErr.message.startsWith('Gate failed')) {
          throw checkErr;
        }
        throw new Error(`Gate failed (PUB-10): Readiness checks execution failed: ${checkErr.message}`);
      }
    }

    // Check scheduled go-live: forward only
    if (!termSwitch && commit.goLiveAt && new Date(commit.goLiveAt) > now) {
      throw new Error(`Gate stopped: Scheduled go-live time (${commit.goLiveAt.toISOString()}) is in the future`);
    }

    // Stale-base check: ensure none of the classes have moved under us
    if (!commit.forNewTerm && commit.resolution !== 'keep-mine' && commit.workspaceId && M.WorkspaceClassDraft) {
      for (const cId of commit.classIds) {
        const draft = await M.WorkspaceClassDraft.findOne({ workspaceId: commit.workspaceId, classId: cId }).lean();
        const sec = await M.SectionTimetable.findOne({ classId: cId }).lean();
        if (draft && sec && sec.headTrackId && draft.baseTrackId && draft.baseTrackId !== sec.headTrackId) {
          throw new Error(`Gate failed: Class ${draft.className || cId} has stale base (${draft.baseTrackId} vs head ${sec.headTrackId})`);
        }
      }
    }

    // Conflict Engine v2 Hard Gate
    if (commit.workspaceId) {
      const conflicts = await detectConflictsV2({
        workspaceId: commit.workspaceId,
        classIds: commit.classIds,
        checkUnresolved: true,
        on: termSwitch
      });
      const hardConflicts = conflicts.filter(c => c.severity === 'hard');
      if (hardConflicts.length > 0) {
        throw new Error(`Gate failed: ${hardConflicts.length} hard conflict(s) detected: ${hardConflicts[0].message}`);
      }
    }

    updateStage(0, 'success', { counts: { classes: commit.classIds.length } });
  } catch (err) {
    updateStage(0, 'failed', { error: err.message });
    deployRun.status = 'failed';
    deployRun.finishedAt = new Date();
    await deployRun.save();
    return { ok: false, stage: 0, error: err.message, commit, deployRun };
  }

  // ─
  // STAGE 1: WRITE (ATOMIC)
  // ─
  updateStage(1, 'running');
  let dbSession = null;
  try {
    if (injectedFailure && injectedFailure.stage === 1) {
      throw new Error(injectedFailure.error || 'Simulated failure at Stage 1 (Write)');
    }

    try {
      if (mongoose.connection && mongoose.connection.readyState === 1) {
        dbSession = await mongoose.startSession();
        dbSession.startTransaction();
      }
    } catch (_) {
      dbSession = null; // Standalone MongoDB fallback
    }

    commit.status = 'deploying';
    await commit.save({ session: dbSession || undefined });

    const classes = await M.Class.find({ _id: { $in: commit.classIds } }).lean();
    const classMap = new Map(classes.map(c => [String(c._id), c]));

    for (const cId of commit.classIds) {
      const sId = String(cId);
      const cls = classMap.get(sId);
      const className = cls?.name || 'Class';
      const grid = resolvedClassGrids.get(sId) || [];

      // F6: Resolve raw ObjectIds in slot.subject to actual subject names
      const unresolvedSubjectIds = new Set();
      for (const s of grid) {
        if (!s) continue;
        if (s.subject && /^[0-9a-fA-F]{24}$/.test(String(s.subject).trim())) {
          unresolvedSubjectIds.add(String(s.subject).trim());
        } else if (s.subjectId && /^[0-9a-fA-F]{24}$/.test(String(s.subjectId).trim()) && (!s.subject || /^[0-9a-fA-F]{24}$/.test(String(s.subject).trim()))) {
          unresolvedSubjectIds.add(String(s.subjectId).trim());
        }
      }
      if (unresolvedSubjectIds.size > 0 && M.Subject && typeof M.Subject.find === 'function') {
        try {
          const subDocs = await M.Subject.find({ _id: { $in: Array.from(unresolvedSubjectIds) } }).lean();
          const subMap = new Map(subDocs.map(sd => [String(sd._id), sd.name || sd.subjectName || sd.shortForm || sd.code || 'Subject']));
          const subCodeMap = new Map(subDocs.map(sd => [String(sd._id), sd.code || sd.shortForm || 'SUB']));
          for (const s of grid) {
            if (!s) continue;
            const subKey = String(s.subject || s.subjectId || '').trim();
            if (subMap.has(subKey)) {
              s.subject = subMap.get(subKey);
              if (!s.subjectCode && subCodeMap.has(subKey)) s.subjectCode = subCodeMap.get(subKey);
            }
          }
        } catch (_) {}
      }

      // Find current SectionTimetable to obtain previous head info
      const currentSec = await M.SectionTimetable.findOne({ classId: cId });
      const oldHeadTrackId = currentSec?.headTrackId || null;
      const hasExistingSlots = Boolean(currentSec?.headTrackId || (currentSec?.slots && Object.keys(currentSec.slots).length > 0));
      const baselineVersion = Math.max(1, currentSec?.headVersion || 1);
      // The semester switch repeats a deployment that a stopped server left half done: the version it wrote is kept
      const again = Boolean(termSwitch && oldHeadTrackId === commit.trackId);
      const newVersion = again ? baselineVersion : (hasExistingSlots ? (baselineVersion + 1) : 1);

      const slotsObj = gridToSlotsObj(grid, className);
      const diffResult = diffGrids(currentSec?.slots || {}, grid);

      // Production id of this class (TR-PTT-xxxx). A repeated deploy of the same push keeps the id it has.
      const prodTrackId = await productionIdFor(commit.trackId, cId);

      // Update SectionTimetable Head
      await M.SectionTimetable.findOneAndUpdate(
        { classId: cId },
        {
          slots: slotsObj,
          className,
          headTrackId: commit.trackId,
          prodTrackId,
          headSeq: commit.seq,
          headVersion: newVersion,
          ...(again ? {} : { deployedAt: new Date() }),
          updatedBy: actor.name || commit.author?.name || 'Deploy Pipeline',
          ...(cls ? { deptId: cls.deptId, deptName: cls.deptName } : {})
        },
        { upsert: true, session: dbSession || undefined }
      );

      // Retire SemesterTemplate published mirror (archive old published copies; Head is SectionTimetable)
      if (isModelQueryable(M.SemesterTemplate, 'updateMany')) {
        await M.SemesterTemplate.updateMany(
          { classId: cId, status: 'published' },
          { $set: { status: 'archived' } },
          { session: dbSession || undefined }
        );
      }

      // Save TimetableCommitClass
      if (isModelQueryable(M.TimetableCommitClass, 'findOneAndUpdate')) {
        await M.TimetableCommitClass.findOneAndUpdate(
          { commitTrackId: commit.trackId, classId: cId },
          {
            commitTrackId: commit.trackId,
            classId: cId,
            className,
            deptId: cls?.deptId || null,
            version: newVersion,
            ...(again ? {} : { parentTrackId: oldHeadTrackId }),
            ...(prodTrackId ? { prodTrackId } : {}),
            grid,
            diff: {
              added: diffResult.stats.addedCount,
              modified: diffResult.stats.modifiedCount,
              removed: diffResult.stats.removedCount,
              unchanged: diffResult.stats.unchangedCount
            }
          },
          { upsert: true, session: dbSession || undefined }
        );
      }

      // Preserve outgoing slots for first deploy / baseline history before writing new version
      if (hasExistingSlots && !again && isModelQueryable(M.TimetableVersion, 'findOne') && isModelQueryable(M.TimetableVersion, 'create')) {
        const existingOldVer = await M.TimetableVersion.findOne({
          classId: cId,
          type: 'production',
          version: baselineVersion
        }).session(dbSession || undefined);
        if (!existingOldVer) {
          await M.TimetableVersion.create([{
            type: 'production',
            classId: cId,
            className,
            version: baselineVersion,
            versionName: `Baseline v${baselineVersion}`,
            label: `v${baselineVersion}`,
            status: 'published',
            publishedBy: 'Initial Baseline',
            publishedAt: currentSec.deployedAt || currentSec.createdAt || new Date(0),
            savedByTrackId: oldHeadTrackId || '',
            changeSummary: 'Baseline Production Snapshot',
            commitTrackId: oldHeadTrackId || null,
            effectiveDateKey: currentSec.effectiveDateKey || '',
            sourceDevVersion: 0,
            snapshot: { slots: currentSec.slots }
          }], { session: dbSession || undefined });
        }
      }

      // HIS-4: Production history entry with pusher, approving HODs, effective date, source dev version, and new version id
      if (!again && isModelQueryable(M.TimetableVersion, 'create')) {
        const approvingHods = Array.isArray(commit.approvals)
          ? commit.approvals.filter(a => a && a.status === 'approved').map(a => ({
              hodId: a.hodId,
              hodName: a.hodName || '',
              deptName: a.deptName || '',
              decidedAt: a.decidedAt || null
            }))
          : (commit.approver?.id ? [{
              hodId: commit.approver.id,
              hodName: commit.approver.name || '',
              deptName: '',
              decidedAt: commit.approver.at || null
            }] : []);

        // Do not swallow errors; failures here abort the deployment transaction
        await M.TimetableVersion.create([{
          type: 'production',
          classId: cId,
          className,
          version: newVersion,
          versionName: commit.message || `v${newVersion}`,
          label: `v${newVersion}`,
          status: 'published',
          publishedBy: actor.name || commit.author?.name || 'Timetable Coordinator',
          publishedAt: new Date(),
          savedByTrackId: actor.trackId || commit.author?.trackId || '',
          changeSummary: commit.message || 'Deployed from Workspace Commit',
          commitTrackId: commit.trackId,
          effectiveDate: commit.effectiveDate || null,
          effectiveDateKey: commit.effectiveDateKey || '',
          sourceDevVersion: commit.seq || 1,
          termId: termOfClass.get(sId) || null,
          approvingHods,
          snapshot: { slots: slotsObj }
        }], { session: dbSession || undefined });
      }
    }

    if (dbSession) {
      await dbSession.commitTransaction();
    }

    invalidateProductionCache();
    updateStage(1, 'success', { counts: { classesUpdated: commit.classIds.length } });
  } catch (err) {
    if (dbSession) {
      await dbSession.abortTransaction().catch(() => {});
    }
    updateStage(1, 'failed', { error: err.message });
    commit.status = 'failed';
    await commit.save().catch(() => {});
    deployRun.status = 'failed';
    deployRun.finishedAt = new Date();
    await deployRun.save();
    return { ok: false, stage: 1, error: err.message, commit, deployRun };
  } finally {
    if (dbSession) {
      dbSession.endSession();
    }
  }

  // ─
  // STAGES 2–6: Post-write idempotent steps (warnings if failed)
  // ─
  await runStage2_Assignments(commit, resolvedClassGrids, deployRun, injectedFailure, enabledRules);
  await runStage3_Combined(commit, resolvedClassGrids, deployRun, actor, injectedFailure);
  await runStage4_Boards(commit, resolvedClassGrids, deployRun, injectedFailure);
  await runStage5_Notify(commit, resolvedClassGrids, deployRun, actor, injectedFailure, enabledRules);
  await runStage6_RefreshCache(commit, resolvedClassGrids, deployRun, injectedFailure);
  await runStage6b_SessionsSync(commit, resolvedClassGrids, deployRun, injectedFailure);

  // ─
  // STAGE 7: FINALIZE
  // ─
  await runStage7_Finalize(commit, deployRun, actor);

  return {
    ok: deployRun.status === 'success' || deployRun.status === 'success_with_warnings',
    commit,
    deployRun
  };
}

/** The term each class of a push is for. Pushes sent before there were terms take the running one. */
async function termsOfCommit(commit) {
  const rows = isModelQueryable(M.TimetableCommitClass, 'find') ? await safeLeanFind(M.TimetableCommitClass, { commitTrackId: commit.trackId }) : [];
  const saved = new Map(rows.map(r => [String(r.classId), r.termId]));
  const out = new Map();
  for (const id of (commit.classIds || []).map(String)) {
    out.set(id, saved.get(id) || (isDbConnected() ? ((await activeTerm(id)) || {}).trackId : null) || null);
  }
  return out;
}

/** A push made for a semester that has ended since must not replace the timetable of the new one. */
async function refuseEndedTerm(commit, termOfClass) {
  if (!isDbConnected()) return;
  for (const [classId, termId] of termOfClass) {
    const running = termId ? await activeTerm(classId) : null;
    if (running && running.trackId !== termId) {
      throw new Error(`Gate failed: ${commit.trackId} was made for a semester that has ended`);
    }
  }
}

async function safeLeanFind(model, query = {}) {
  if (!model || typeof model.find !== 'function') return [];
  try {
    const q = model.find(query);
    const res = await (q && typeof q.lean === 'function' ? q.lean() : q);
    return Array.isArray(res) ? res : [];
  } catch (_) {
    return [];
  }
}

// ── Stage 2: Staff & Subject Linking and Assignments ──
async function runStage2_Assignments(commit, resolvedClassGrids, deployRun, injectedFailure, enabledRules = null) {
  const stage = deployRun.stages.find(s => s.key === 2);
  if (!stage) return;
  stage.status = 'running';
  stage.startedAt = new Date();

  try {
    if (injectedFailure && injectedFailure.stage === 2) {
      throw new Error(injectedFailure.error || 'Simulated failure at Stage 2 (Assignments)');
    }
    if (!ttRulebook.isEnabledInMap(enabledRules, 'PUB-6') || !ttRulebook.isEnabledInMap(enabledRules, 'ENV-3')) {
      stage.status = 'success';
      stage.finishedAt = new Date();
      return;
    }

    let created = 0;
    let updated = 0;
    let repointed = 0;
    let removed = 0;

    // Preload lookup maps so slots missing subjectId/teacherId or carrying trackId/code still resolve cleanly
    const [allSubjects, allTeachers, allRooms] = await Promise.all([
      safeLeanFind(M.Subject, {}),
      safeLeanFind(M.Teacher, {}),
      safeLeanFind(M.Room, {})
    ]);

    const subjectById = new Map();
    const subjectByKey = new Map();
    for (const s of allSubjects) {
      if (!s) continue;
      if (s._id) subjectById.set(String(s._id), s);
      for (const k of [s.trackId, s.code, s.courseCode, s.shortForm, s.name, s.subjectName]) {
        if (k && String(k).trim()) subjectByKey.set(String(k).trim().toLowerCase(), s);
      }
    }

    const teacherById = new Map();
    const teacherByKey = new Map();
    for (const t of allTeachers) {
      if (!t) continue;
      if (t._id) teacherById.set(String(t._id), t);
      for (const k of [t.trackId, t.staffId, t.name]) {
        if (k && String(k).trim()) teacherByKey.set(String(k).trim().toLowerCase(), t);
      }
    }

    const roomByKey = new Map();
    for (const r of allRooms) {
      if (!r) continue;
      for (const k of [r.hallNo, r.name, r.code]) {
        if (k && String(k).trim()) roomByKey.set(String(k).trim().toLowerCase(), r);
      }
    }

    const termOfClass = await termsOfCommit(commit);
    const isObjectIdStr = (val) => /^[0-9a-fA-F]{24}$/.test(String(val || '').trim());

    for (const cId of commit.classIds) {
      const sId = String(cId);
      const grid = resolvedClassGrids.get(sId) || [];
      const cls = await M.Class.findById(cId).lean();
      if (!cls) continue;
      const termId = termOfClass.get(sId) || null;

      const fallbackHall = String((cls.roomId && cls.roomId.hallNo) || cls.hallNo || '').trim();

      // Extract distinct valid (classId, subjectId, teacherId) tuples, resolving IDs/names/halls/periods
      const targetMap = new Map();
      for (const slot of grid) {
        if (!slot) continue;
        if (slot.kind === 'activity' || slot.activityId) continue;

        const rawSubjId = slot.subjectId ? String(slot.subjectId).trim() : '';
        const subjDoc = (rawSubjId && subjectById.get(rawSubjId))
          || (rawSubjId && subjectByKey.get(rawSubjId.toLowerCase()))
          || (slot.subjectCode && subjectByKey.get(String(slot.subjectCode).trim().toLowerCase()))
          || (slot.code && subjectByKey.get(String(slot.code).trim().toLowerCase()))
          || (slot.subject && subjectById.get(String(slot.subject).trim()))
          || (slot.subject && subjectByKey.get(String(slot.subject).trim().toLowerCase()))
          || null;

        const rawTchId = slot.teacherId
          ? String(slot.teacherId).trim()
          : (slot.staffId ? String(slot.staffId).trim() : '');
        const tchDoc = (rawTchId && teacherById.get(rawTchId))
          || (rawTchId && teacherByKey.get(rawTchId.toLowerCase()))
          || (slot.teacherTrackId && teacherByKey.get(String(slot.teacherTrackId).trim().toLowerCase()))
          || (slot.staffId && teacherByKey.get(String(slot.staffId).trim().toLowerCase()))
          || (slot.teacher && teacherById.get(String(slot.teacher).trim()))
          || (slot.teacher && teacherByKey.get(String(slot.teacher).trim().toLowerCase()))
          || (slot.teacherName && teacherByKey.get(String(slot.teacherName).trim().toLowerCase()))
          || null;

        const sIdVal = subjDoc?._id ? String(subjDoc._id) : rawSubjId;
        const tIdVal = tchDoc?._id ? String(tchDoc._id) : rawTchId;
        if (!sIdVal || !tIdVal) continue;

        const resolvedSubjName = (subjDoc && (subjDoc.name || subjDoc.subjectName))
          || (slot.subject && !isObjectIdStr(slot.subject) ? String(slot.subject).trim() : '')
          || (slot.subjectName ? String(slot.subjectName).trim() : '')
          || '';
        const resolvedTchName = (tchDoc && tchDoc.name)
          || (slot.teacher && !isObjectIdStr(slot.teacher) ? String(slot.teacher).trim() : '')
          || (slot.teacherName ? String(slot.teacherName).trim() : '')
          || '';

        const slotHall = String(slot.room || slot.hallNo || slot.roomName || '').trim();
        const spanCount = slot.isContinuation ? 0 : Math.max(1, Number(slot.span || slot.duration || 1) || 1);
        const slotIsLab = Boolean(
          slot.isLab
          || String(slot.type || '').toLowerCase() === 'lab'
          || Number(slot.span || slot.duration || 1) >= 2
          || (subjDoc && String(subjDoc.type || '').toLowerCase() === 'lab')
        );
        const slotRoomId = (slot.roomId && mongoose.isValidObjectId(slot.roomId))
          ? slot.roomId
          : (slotHall && roomByKey.get(slotHall.toLowerCase())?._id) || null;

        const key = `${sIdVal}_${tIdVal}`;
        if (!targetMap.has(key)) {
          targetMap.set(key, {
            subjectId: sIdVal,
            teacherId: tIdVal,
            subjectName: resolvedSubjName,
            teacherName: resolvedTchName,
            halls: slotHall ? [slotHall] : [],
            roomId: slotRoomId,
            periodsPerWeek: spanCount,
            isLab: slotIsLab
          });
        } else {
          const entry = targetMap.get(key);
          if (slotHall && !entry.halls.includes(slotHall)) entry.halls.push(slotHall);
          if (!entry.roomId && slotRoomId) entry.roomId = slotRoomId;
          if (!entry.subjectName && resolvedSubjName) entry.subjectName = resolvedSubjName;
          if (!entry.teacherName && resolvedTchName) entry.teacherName = resolvedTchName;
          entry.periodsPerWeek += spanCount;
          if (slotIsLab) entry.isLab = true;
        }
      }

      // Upsert/repoint assignments for each distinct tuple
      for (const item of targetMap.values()) {
        const hallNo = (item.halls.length > 0 ? item.halls.join(', ') : fallbackHall).slice(0, 64);
        const resolvedRoomId = item.roomId || (hallNo && roomByKey.get(hallNo.toLowerCase())?._id) || cls.roomId?._id || cls.roomId || null;
        const safeDeptCode = (cls.deptCode && /^(?:$|[A-Za-z0-9._:/ -]+)$/.test(String(cls.deptCode)))
          ? String(cls.deptCode)
          : '';

        const existing = await M.Assignment.findOne({
          classId: sId,
          subjectId: item.subjectId,
          teacherId: item.teacherId,
          endedAt: null
        });

        if (existing) {
          const untagged = Boolean(termId && !existing.termId);
          if (untagged) existing.termId = termId;
          if (existing.source !== 'manual') {
            existing.source = 'timetable';
            existing.timetableTrackId = commit.trackId;
            if (cls.name) existing.className = cls.name;
            if (item.subjectName) existing.subjectName = item.subjectName;
            if (item.teacherName) existing.teacherName = item.teacherName;
            if (hallNo) existing.hallNo = hallNo;
            if (resolvedRoomId) existing.roomId = resolvedRoomId;
            if (item.periodsPerWeek > 0) existing.periodsPerWeek = item.periodsPerWeek;
            existing.isLab = Boolean(item.isLab);
            if (cls.deptName) existing.deptName = cls.deptName;
            if (safeDeptCode !== undefined) existing.deptCode = safeDeptCode;
            await existing.save();
            repointed++;
          } else {
            // Preserve manual source, but sync hall / room / periods if updated in timetable
            let manualChanged = untagged;
            if (hallNo && hallNo !== existing.hallNo) {
              existing.hallNo = hallNo;
              manualChanged = true;
            }
            if (resolvedRoomId && String(existing.roomId || '') !== String(resolvedRoomId)) {
              existing.roomId = resolvedRoomId;
              manualChanged = true;
            }
            if (item.periodsPerWeek > 0 && existing.periodsPerWeek !== item.periodsPerWeek) {
              existing.periodsPerWeek = item.periodsPerWeek;
              manualChanged = true;
            }
            if (manualChanged) {
              await existing.save();
              updated++;
            }
          }
        } else {
          await M.Assignment.create({
            classId: sId,
            className: cls.name,
            subjectId: item.subjectId,
            subjectName: item.subjectName,
            teacherId: item.teacherId,
            teacherName: item.teacherName,
            hallNo,
            roomId: resolvedRoomId,
            periodsPerWeek: item.periodsPerWeek > 0 ? item.periodsPerWeek : 4,
            isLab: Boolean(item.isLab),
            deptName: cls.deptName || '',
            deptCode: safeDeptCode,
            source: 'timetable',
            timetableTrackId: commit.trackId,
            termId,
            remarks: 'Auto-synchronized from approved production timetable'
          });
          created++;
        }
      }

      // Remove source: 'timetable' rows for this class that are no longer in the grid
      const currentKeys = new Set(Array.from(targetMap.keys()));
      const oldTimetableAssignments = await M.Assignment.find({
        classId: sId,
        source: 'timetable',
        endedAt: null
      });

      for (const oldRow of oldTimetableAssignments) {
        const rowKey = `${oldRow.subjectId}_${oldRow.teacherId}`;
        if (!currentKeys.has(rowKey)) {
          // In a class with semesters the row is kept with its last day: that teacher may still mark earlier classes
          if (termId) await M.Assignment.updateOne({ _id: oldRow._id }, { $set: { termId: oldRow.termId || termId, endedAt: new Date() } });
          else await M.Assignment.deleteOne({ _id: oldRow._id });
          removed++;
        }
      }

      if (isModelQueryable(M.ClassSubjectSet, 'findOne')) {
        const allForClass = await safeLeanFind(M.Assignment, { classId: sId, endedAt: null });
        await syncClassSubjectSet(sId, allForClass, deployRun.startedBy || {}).catch(() => {});
      }
    }

    deployRun.report.assignments = { created, updated, repointed, removed, orphans: [] };
    stage.status = 'success';
    stage.finishedAt = new Date();
    stage.counts = { created, updated, repointed, removed };
  } catch (err) {
    console.warn('[Timetable Deploy Stage 2] Assignment sync warning:', err.message || err);
    stage.status = 'warning';
    stage.finishedAt = new Date();
    stage.error = err.message;
    stage.retryable = true;
  }
}

// ── Stage 3: Combined Classes ──
async function runStage3_Combined(commit, resolvedClassGrids, deployRun, actor, injectedFailure) {
  const stage = deployRun.stages.find(s => s.key === 3);
  if (!stage) return;
  stage.status = 'running';
  stage.startedAt = new Date();

  try {
    if (injectedFailure && injectedFailure.stage === 3) {
      throw new Error(injectedFailure.error || 'Simulated failure at Stage 3 (Combined Classes)');
    }

    let syncedCount = 0;
    for (const cId of commit.classIds) {
      const sId = String(cId);
      const grid = resolvedClassGrids.get(sId) || [];
      const combinedSlots = grid.filter(s => s && (s.combinedGroupId || (Array.isArray(s.combinedWith) && s.combinedWith.length > 0)));
      syncedCount += combinedSlots.length;
    }

    stage.status = 'success';
    stage.finishedAt = new Date();
    stage.counts = { combinedSlots: syncedCount };
  } catch (err) {
    stage.status = 'warning';
    stage.finishedAt = new Date();
    stage.error = err.message;
    stage.retryable = true;
  }
}

// ── Stage 4: Boards ──
async function runStage4_Boards(commit, resolvedClassGrids, deployRun, injectedFailure) {
  const stage = deployRun.stages.find(s => s.key === 4);
  if (!stage) return;
  stage.status = 'running';
  stage.startedAt = new Date();

  try {
    if (injectedFailure && injectedFailure.stage === 4) {
      throw new Error(injectedFailure.error || 'Simulated failure at Stage 4 (Boards)');
    }

    // Collect affected rooms across classes
    const affectedRooms = new Set();
    for (const cId of commit.classIds) {
      const sId = String(cId);
      const grid = resolvedClassGrids.get(sId) || [];
      for (const slot of grid) {
        if (slot?.roomId) affectedRooms.add(String(slot.roomId));
      }
    }

    const roomIds = Array.from(affectedRooms);
    let pushed = 0;
    let failed = 0;

    // Push context in batches of 5
    for (let i = 0; i < roomIds.length; i += 5) {
      const batch = roomIds.slice(i, i + 5);
      const results = await Promise.allSettled(
        batch.map(rId => bellScheduler.forcePushRoomContext(rId))
      );
      for (const res of results) {
        if (res.status === 'fulfilled' && res.value) pushed++;
        else failed++;
      }
    }

    deployRun.report.boards = { rooms: roomIds.length, pushed, failed };
    stage.status = failed > 0 ? 'warning' : 'success';
    stage.finishedAt = new Date();
    stage.counts = { rooms: roomIds.length, pushed, failed };
    stage.retryable = failed > 0;
  } catch (err) {
    stage.status = 'warning';
    stage.finishedAt = new Date();
    stage.error = err.message;
    stage.retryable = true;
  }
}

// ── Stage 5: Notify ──
async function runStage5_Notify(commit, resolvedClassGrids, deployRun, actor, injectedFailure, enabledRules = null) {
  const stage = deployRun.stages.find(s => s.key === 5);
  if (!stage) return;
  stage.status = 'running';
  stage.startedAt = new Date();

  try {
    if (injectedFailure && injectedFailure.stage === 5) {
      throw new Error(injectedFailure.error || 'Simulated failure at Stage 5 (Notifications)');
    }
    if (!ttRulebook.isEnabledInMap(enabledRules, 'PUB-20')) {
      stage.status = 'success';
      stage.finishedAt = new Date();
      return;
    }

    let teachersNotified = 0;
    let studentsNotified = 0;

    for (const cId of commit.classIds) {
      const sId = String(cId);
      const grid = resolvedClassGrids.get(sId) || [];
      const cls = await M.Class.findById(cId).lean();
      const className = cls?.name || 'Class';

      // Teachers notification (old staff and new staff per PUB-20)
      const teacherIds = new Set();
      // New staff from newly deployed grid
      for (const s of grid) {
        if (s?.teacherId) teacherIds.add(String(s.teacherId));
      }

      // Old staff: find teachers in previous timetable/assignments for this class
      try {
        const oldAssignments = await M.Assignment.find({ classId: sId, source: 'timetable', $or: [{ endedAt: null }, { endedAt: { $gte: deployRun.createdAt || new Date() } }] }).select('teacherId').lean();
        for (const a of (oldAssignments || [])) {
          if (a?.teacherId) teacherIds.add(String(a.teacherId));
        }
      } catch (_) {}

      for (const tId of teacherIds) {
        const dedupeKey = `${commit.trackId}:teacher:${tId}`;
        const existing = await alreadySent(dedupeKey);
        if (!existing) {
          const teacherDoc = await M.Teacher.findById(tId).lean();
          await sendNotice('tt.deployed', {
            type: 'timetable-deploy',
            from: actor?.name || commit.author?.name || 'Timetable Coordinator',
            fromRole: 'Coordinator',
            toTeacherId: tId,
            toTeacherTrackId: teacherDoc?.trackId || '',
            toTeacherName: teacherDoc?.fullName || teacherDoc?.name || '',
            dedupeKey,
            message: `Timetable updated for ${className} (${commit.trackId}): Schedule has been deployed to production.`,
            priority: 'Normal',
            status: 'Delivered'
          }, { reason: 'chosen', once: true }).catch(err => console.warn('[notify] failed', 'timetable-deploy', err.name));
          teachersNotified++;
        }
      }

      // Class Advisor notification (PUB-20)
      const advisorIds = [cls?.advisorTeacherId, cls?.secondaryAdvisorTeacherId].filter(Boolean).map(String);
      for (const advId of advisorIds) {
        const dedupeKey = `${commit.trackId}:advisor:${advId}`;
        const existing = await alreadySent(dedupeKey);
        if (!existing) {
          const advDoc = await M.Teacher.findById(advId).lean();
          await sendNotice('tt.deployed', {
            type: 'timetable-deploy',
            from: actor?.name || commit.author?.name || 'Timetable Coordinator',
            fromRole: 'Coordinator',
            toTeacherId: advId,
            toTeacherTrackId: advDoc?.trackId || '',
            toTeacherName: advDoc?.fullName || advDoc?.name || '',
            dedupeKey,
            message: `Official timetable ${commit.trackId} published for your advised class ${className}. Check updated schedule.`,
            priority: 'Normal',
            status: 'Delivered'
          }, { reason: 'chosen', once: true }).catch(err => console.warn('[notify] failed', 'timetable-deploy', err.name));
        }
      }

      // Class HOD notification (PUB-20)
      if (cls?.deptId) {
        try {
          const deptDoc = await M.Department.findById(cls.deptId).lean();
          if (deptDoc?.hodId) {
            const dedupeKey = `${commit.trackId}:classHod:${deptDoc.hodId}`;
            const existing = await alreadySent(dedupeKey);
            if (!existing) {
              const hodDoc = await M.Teacher.findById(deptDoc.hodId).lean();
              await sendNotice('tt.deployed', {
                type: 'timetable-deploy',
                from: actor?.name || commit.author?.name || 'Timetable Coordinator',
                fromRole: 'Coordinator',
                toTeacherId: deptDoc.hodId,
                toTeacherTrackId: hodDoc?.trackId || '',
                toTeacherName: hodDoc?.fullName || hodDoc?.name || '',
                dedupeKey,
                message: `Production timetable deployed for ${className} in department ${deptDoc.name || ''}.`,
                priority: 'Normal',
                status: 'Delivered'
              }, { reason: 'chosen', once: true }).catch(err => console.warn('[notify] failed', 'timetable-deploy', err.name));
            }
          }
        } catch (_) {}
      }

      // Students notification
      const students = await M.Student.find({ classId: cId }).select('_id trackId fullName registerNo').lean();
      for (const st of students) {
        const dedupeKey = `${commit.trackId}:student:${st._id}`;
        const existing = await alreadySent(dedupeKey);
        if (!existing) {
          await sendNotice('tt.deployed', {
            type: 'timetable-deploy',
            from: actor?.name || commit.author?.name || 'Timetable Coordinator',
            fromRole: 'Coordinator',
            toStudentId: st._id,
            toStudentTrackId: st.trackId || st.registerNo || '',
            toStudentName: st.fullName,
            dedupeKey,
            message: `Official timetable ${commit.trackId} published for ${className}. Check your updated weekly schedule.`,
            priority: 'Normal',
            status: 'Delivered'
          }, { reason: 'chosen', once: true }).catch(err => console.warn('[notify] failed', 'timetable-deploy', err.name));
          studentsNotified++;
        }
      }
    }

    // Sharee departments notification
    let supportingHodsNotified = 0;
    if (commit.workspaceId && M.WorkspaceShare) {
      try {
        const activeShares = await M.WorkspaceShare.find({
          workspaceId: commit.workspaceId,
          status: 'active'
        }).lean();

        for (const share of (activeShares || [])) {
          if (!share.toDeptId) continue;
          const dedupeKey = `${commit.trackId}:sharee:${share.toDeptId}`;
          const existing = await alreadySent(dedupeKey);
          if (!existing) {
            const deptDoc = await M.Department.findById(share.toDeptId).lean();
            if (deptDoc?.hodId) {
              await sendNotice('tt.deployed', {
                type: 'timetable-deploy',
                from: actor?.name || commit.author?.name || 'Timetable Coordinator',
                fromRole: 'Coordinator',
                toTeacherId: deptDoc.hodId,
                dedupeKey,
                message: `Timetable ${commit.trackId} has been deployed to production. Slots shared with ${share.toDeptName || deptDoc.name} are now live.`,
                priority: 'Normal',
                status: 'Delivered'
              }, { reason: 'chosen', once: true }).catch(err => console.warn('[notify] failed', 'timetable-deploy', err.name));
              supportingHodsNotified++;
            }
          }
        }
      } catch (_) {}
    }

    // Coordinator notification (PUB-20)
    if (commit.author?.id) {
      const coordId = String(commit.author.id);
      const dedupeKey = `${commit.trackId}:coordinator:${coordId}`;
      const existing = await alreadySent(dedupeKey);
      if (!existing) {
        await sendNotice('tt.deployed', {
          type: 'timetable-deploy',
          from: actor?.name || 'System Deploy Service',
          fromRole: 'System',
          toTeacherId: coordId,
          dedupeKey,
          message: `Your committed timetable push ${commit.trackId} has been successfully deployed to Production.`,
          priority: 'Normal',
          status: 'Delivered'
        }, { reason: 'chosen', once: true }).catch(err => console.warn('[notify] failed', 'timetable-deploy', err.name));
      }
    }

    // Timetable Coordinator Broadcast History entry (P0 Update after HOD approval & deploy)
    try {
      if (M.BroadcastHistory && typeof M.BroadcastHistory.create === 'function') {
        const { resolveBroadcastMeta } = require('../utils/broadcastCategory');
        const alreadyRecorded = typeof M.BroadcastHistory.findOne === 'function'
          ? await M.BroadcastHistory.findOne({ source: 'timetable', 'dispatchedBy.trackId': commit.trackId }).lean().catch(() => null)
          : null;
        if (!alreadyRecorded) {
          const meta = resolveBroadcastMeta({ category: 'update', statusTier: 'new' });
          const firstClass = Array.isArray(resolvedClassGrids) && resolvedClassGrids[0] ? resolvedClassGrids[0] : null;
          const deptId = firstClass?.deptId || null;
          const deptCode = firstClass?.deptCode || '';
          const classLabel = (commit.classNames || []).slice(0, 4).join(', ') || `${(resolvedClassGrids || []).length} classes`;
          const effStr = commit.effectiveDateKey ? ` (effective ${commit.effectiveDateKey})` : '';
          await M.BroadcastHistory.create({
            message: `Timetable ${commit.trackId} published for ${classLabel}${effStr}. Check your updated schedule.`,
            category: meta.category,
            emergency: false,
            statusTier: meta.statusTier,
            pushPriority: meta.pushPriority,
            level: 'info',
            tag: 'coordinator',
            source: 'timetable',
            targetRoles: ['all'],
            targetDeptId: deptId,
            targetDeptCode: deptCode,
            broadcastType: 'general',
            active: true,
            expiresAt: meta.expiresAt,
            sentCount: teachersNotified + studentsNotified,
            dispatchedBy: {
              role: 'coordinator',
              username: String(commit.author?.trackId || 'coordinator').toLowerCase(),
              name: commit.author?.name || actor?.name || 'Timetable Coordinator',
              trackId: commit.trackId || '',
              ip: ''
            },
            dispatchedAt: new Date()
          });
        }
      }
    } catch (_) {}

    deployRun.report.notifications = {
      teachers: teachersNotified,
      students: studentsNotified,
      hods: commit.approver?.id ? 1 : 0,
      supportingHods: supportingHodsNotified
    };

    stage.status = 'success';
    stage.finishedAt = new Date();
    stage.counts = { teachers: teachersNotified, students: studentsNotified };
  } catch (err) {
    stage.status = 'warning';
    stage.finishedAt = new Date();
    stage.error = err.message;
    stage.retryable = true;
  }
}

// ── Stage 6: Teacher matrix refresh & DayInstance cache reset ──
async function runStage6_RefreshCache(commit, resolvedClassGrids, deployRun, injectedFailure) {
  const stage = deployRun.stages.find(s => s.key === 6);
  if (!stage) return;
  stage.status = 'running';
  stage.startedAt = new Date();

  try {
    if (injectedFailure && injectedFailure.stage === 6) {
      throw new Error(injectedFailure.error || 'Simulated failure at Stage 6 (Cache)');
    }

    // Invalidate 60-second teacher schedule cache
    invalidateProductionCache();

    // Drop/reset DayInstance rows for these classes with stale timetableTrackId
    let deleteResult = { deletedCount: 0 };
    if (isModelQueryable(M.DayInstance, 'deleteMany')) {
      deleteResult = await M.DayInstance.deleteMany({
        classId: { $in: commit.classIds },
        $or: [
          { timetableTrackId: { $ne: commit.trackId } },
          { timetableTrackId: null }
        ]
      }).catch(() => ({ deletedCount: 0 }));
    }

    // Check future-dated overrides:
    // Overrides whose original slots no longer exist are listed for review in deploy report, never deleted.
    const overridesNeedingReview = [];
    if (M.Override && typeof M.Override.find === 'function') {
      try {
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const futureOverrides = await M.Override.find({
          classId: { $in: commit.classIds },
          date: { $gte: today }
        }).lean();

        for (const ov of (futureOverrides || [])) {
          const sId = String(ov.classId);
          const grid = resolvedClassGrids?.get ? (resolvedClassGrids.get(sId) || []) : [];
          const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
          const dayName = dayNames[new Date(ov.date).getDay()];
          const ovPeriod = Number(ov.period || ov.periodNumber || 0);

          const matchingSlot = grid.find(s => s.day === dayName && Number(s.period) === ovPeriod);
          if (!matchingSlot) {
            overridesNeedingReview.push({
              overrideId: ov._id,
              classId: ov.classId,
              date: ov.date,
              day: dayName,
              period: ovPeriod,
              type: ov.type,
              reason: 'Slot is no longer present in newly deployed timetable'
            });
          }
        }
      } catch (_) {}
    }

    deployRun.report.cache = { invalidated: true };
    deployRun.report.overridesNeedingReview = overridesNeedingReview;
    stage.status = 'success';
    stage.finishedAt = new Date();
    stage.counts = {
      dayInstancesReset: deleteResult?.deletedCount || 0,
      overridesNeedingReview: overridesNeedingReview.length
    };
  } catch (err) {
    stage.status = 'warning';
    stage.finishedAt = new Date();
    stage.error = err.message;
    stage.retryable = true;
  }
}

// ── Stage 6b: Sessions Sync Engine ──
function isSessionStarted(sess, now = new Date()) {
  if (sess.startClass && sess.startClass.at) return true;
  if (!sess.start) return false;
  try {
    const parts = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(now);
    const curH = Number(parts.find(p => p.type === 'hour')?.value || 0);
    const curM = Number(parts.find(p => p.type === 'minute')?.value || 0);
    const curMinutes = curH * 60 + curM;
    const [sH, sM] = String(sess.start).split(':').map(Number);
    const startMinutes = (sH || 0) * 60 + (sM || 0);
    return curMinutes >= startMinutes;
  } catch (_) {
    return false;
  }
}

async function runStage6b_SessionsSync(commit, resolvedClassGrids, deployRun, injectedFailure) {
  const syncReport = {
    created: 0,
    updated: 0,
    skippedMarked: 0,
    drift: 0,
    cancelled: 0,
    orphanSubstitutions: 0,
    details: []
  };

  try {
    if (injectedFailure && (injectedFailure.stage === '6b' || injectedFailure.stage === 6.5)) {
      throw new Error(injectedFailure.error || 'Simulated failure at Stage 6b (Sessions Sync)');
    }

    const todayDateStr = await todayInInstitutionTz();
    if (commit.effectiveDateKey && todayDateStr < commit.effectiveDateKey) {
      // Deploy running on evening before effective date: do not overwrite today's sessions
      syncReport.skippedBeforeEffectiveDate = (commit.classIds || []).length;
      if (deployRun) {
        if (!deployRun.report) deployRun.report = {};
        deployRun.report.sessionsSync = syncReport;
      }
      return syncReport;
    }
    const dObj = new Date(todayDateStr + 'T00:00:00.000Z');
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const todayDayName = dayNames[dObj.getUTCDay()];

    if (todayDayName !== 'Sunday') {
      const timingSets = (isModelQueryable(M.TimingSet, 'find') ? await M.TimingSet.find({}).lean().catch(() => []) : []).map(set => ({
        ...set,
        times: new Map((set.periods || []).map(p => [Number(p.periodNumber || p.number), { start: p.start || '09:00', end: p.end || '09:50' }]).filter(([n]) => n))
      }));
      const defaultSet = timingSets.find(s => s.isDefault) || timingSets[0] || null;
      const timingSetOf = cls => timingSets.find(s => s.code && s.code === cls?.timingSetCode)
        || timingSets.find(s => s.code && s.code === timingSetCodeForYear(cls?.year)) || defaultSet;

      for (const classId of (commit.classIds || [])) {
        const sClassId = String(classId);
        const grid = resolvedClassGrids?.get ? (resolvedClassGrids.get(sClassId) || []) : [];
        const classDoc = await M.Class.findById(classId).lean();
        const classTimingSet = timingSetOf(classDoc);
        const periodTimes = classTimingSet ? classTimingSet.times : new Map();
        const className = classDoc?.name || `Class ${sClassId}`;
        const deptCode = (classDoc?.departmentCode || classDoc?.deptCode || 'GEN').toUpperCase();

        let existingSessions = [];
        if (isModelQueryable(M.ClassSession, 'find')) {
          existingSessions = await M.ClassSession.find({
            classId: sClassId,
            date: todayDateStr
          }).catch(() => []);
        } else {
          continue;
        }

        const newSlotsToday = (grid || []).filter(s => {
          const sDay = String(s.day || '').toLowerCase();
          return sDay === todayDayName.toLowerCase() || sDay.startsWith(todayDayName.slice(0, 3).toLowerCase());
        });

        const sessionByPeriod = new Map();
        for (const sess of existingSessions) {
          sessionByPeriod.set(Number(sess.periodNumber), sess);
        }

        for (const sess of existingSessions) {
          const pNum = Number(sess.periodNumber);
          const isMarked = !!(sess.attendance?.savedAt || (sess.attendance?.total > 0 && sess.attendance?.present !== undefined));

          // Marked attendance (evidence) -> TOUCH NOTHING
          if (isMarked) {
            syncReport.skippedMarked++;
            continue;
          }

          // Started, still unmarked -> tag timetableDrift: true
          if (isSessionStarted(sess)) {
            sess.timetableDrift = true;
            await sess.save();
            syncReport.drift++;
            syncReport.details.push({
              classId: sClassId,
              period: pNum,
              status: 'drift',
              message: `Period ${pNum} already started; marked with timetableDrift=true`
            });
            continue;
          }

          // Active substitution or extra
          if (sess.source === 'substitution' || sess.source === 'extra') {
            const matchingSlot = newSlotsToday.find(s => {
              const startP = Number(s.period !== undefined ? s.period : (parseInt(String(s.periodCode || '').replace(/\D/g, ''), 10) || 1));
              const span = Math.max(1, Number(s.span || s.duration || 1));
              return pNum >= startP && pNum < startP + span;
            });
            if (!matchingSlot) {
              if (!Array.isArray(sess.flags)) sess.flags = [];
              if (!sess.flags.includes('orphan-substitution')) {
                sess.flags.push('orphan-substitution');
                await sess.save();
              }
              syncReport.orphanSubstitutions++;
            }
            continue;
          }

          // Unstarted, unmarked
          const matchingSlot = newSlotsToday.find(s => {
            const startP = Number(s.period !== undefined ? s.period : (parseInt(String(s.periodCode || '').replace(/\D/g, ''), 10) || 1));
            const span = Math.max(1, Number(s.span || s.duration || 1));
            return pNum >= startP && pNum < startP + span;
          });

          if (matchingSlot) {
            sess.subjectId = matchingSlot.subjectId ? String(matchingSlot.subjectId) : sess.subjectId;
            sess.subjectName = matchingSlot.subject || sess.subjectName;
            sess.room = matchingSlot.room || sess.room;
            if (matchingSlot.roomId) sess.roomId = matchingSlot.roomId;
            sess.span = Math.max(1, Number(matchingSlot.span || matchingSlot.duration || 1));
            sess.slotType = matchingSlot.isLab ? 'lab' : (matchingSlot.type === 'Lab' ? 'lab' : (matchingSlot.slotType || 'theory'));
            const pTiming = periodTimes.get(pNum);
            if (pTiming) { sess.start = pTiming.start; sess.end = pTiming.end; }
            sess.scheduledTeacher = {
              trackId: matchingSlot.teacherTrackId || '',
              name: matchingSlot.teacher || ''
            };
            sess.actualTeacher = {
              trackId: matchingSlot.teacherTrackId || '',
              name: matchingSlot.teacher || ''
            };
            sess.slotKey = `${todayDayName.slice(0, 3)}_${pNum}`;
            sess.slotHash = `${todayDayName.slice(0, 3)}_${pNum}_${sess.subjectId || sess.subjectName}_${sess.scheduledTeacher.trackId}_${sess.room}`;
            sess.timetableTrackId = commit.trackId;
            sess.timetableDrift = false;
            await sess.save();
            syncReport.updated++;
          } else {
            sess.status = 'cancelled';
            if (!Array.isArray(sess.notes)) sess.notes = [];
            sess.notes.push({
              by: 'system',
              text: `Timetable changed (${commit.trackId})`,
              at: new Date()
            });
            await sess.save();
            syncReport.cancelled++;
          }
        }

        // New slots today
        for (const slot of newSlotsToday) {
          const startP = Number(slot.period !== undefined ? slot.period : (parseInt(String(slot.periodCode || '').replace(/\D/g, ''), 10) || 1));
          const span = Math.max(1, Number(slot.span || slot.duration || 1));
          for (let offset = 0; offset < span; offset++) {
            const pNum = startP + offset;
            if (!sessionByPeriod.has(pNum)) {
              const pTiming = periodTimes.get(pNum);
              await M.ClassSession.create({
                date: todayDateStr,
                classId: sClassId,
                className,
                deptCode,
                year: classDoc?.year || 1,
                section: classDoc?.section || 'A',
                periodNumber: pNum,
                span,
                start: (pTiming && pTiming.start) || slot.start || '09:00',
                end: (pTiming && pTiming.end) || slot.end || '09:50',
                timingSetId: classTimingSet ? String(classTimingSet._id) : null,
                slotType: slot.isLab ? 'lab' : (slot.type === 'Lab' ? 'lab' : 'theory'),
                subjectId: slot.subjectId ? String(slot.subjectId) : null,
                subjectName: slot.subject || '',
                room: slot.room || '',
                roomId: slot.roomId || null,
                scheduledTeacher: {
                  trackId: slot.teacherTrackId || '',
                  name: slot.teacher || ''
                },
                actualTeacher: {
                  trackId: slot.teacherTrackId || '',
                  name: slot.teacher || ''
                },
                source: 'timetable',
                status: 'scheduled',
                slotKey: `${todayDayName.slice(0, 3)}_${pNum}`,
                slotHash: `${todayDayName.slice(0, 3)}_${pNum}_${slot.subjectId || slot.subject || ''}_${slot.teacherTrackId || ''}_${slot.room || ''}`,
                timetableTrackId: commit.trackId,
                timetableDrift: false
              });
              syncReport.created++;
            }
          }
        }
      }
    }

    if (deployRun) {
      if (!deployRun.report) deployRun.report = {};
      deployRun.report.sessionsSync = syncReport;
    }
  } catch (err) {
    if (deployRun) {
      if (!deployRun.report) deployRun.report = {};
      deployRun.report.sessionsSync = { ...syncReport, error: err.message };
    }
  }
}

// ── Stage 7: Finalize ──
async function runStage7_Finalize(commit, deployRun, actor) {
  const stage = deployRun.stages.find(s => s.key === 7);
  if (stage) {
    stage.status = 'running';
    stage.startedAt = new Date();
  }

  const hasWarnings = deployRun.stages.some(s => s.status === 'warning' || s.status === 'failed');

  commit.status = hasWarnings ? 'deployed_with_warnings' : 'deployed';
  await commit.save();

  // Mark all active shares of the deployed workspace as 'done' (Section 7.5 & Rule SHR-4)
  if (commit.workspaceId && M.WorkspaceShare) {
    try {
      const { endAutoSharesForWorkspace } = require('./ttShareSync');
      await endAutoSharesForWorkspace(commit.workspaceId, 'deployed');
    } catch (_) {}
    try {
      await M.WorkspaceShare.updateMany(
        { workspaceId: commit.workspaceId, status: 'active' },
        { $set: { status: 'done', doneAt: new Date() } }
      );
    } catch (_) {}
  }

  // Unlock deployed drafts back to editing with the new Production head without resetting their grid (Open Item 5)
  if (commit.workspaceId && M.WorkspaceClassDraft) {
    try {
      await M.WorkspaceClassDraft.updateMany(
        { workspaceId: commit.workspaceId, classId: { $in: commit.classIds } },
        {
          $set: {
            state: 'editing',
            baseTrackId: commit.trackId,
            baseSeq: commit.seq || 0,
            submittedTrackId: null
          }
        }
      );
    } catch (_) {}
  }

  // Promote staged workspace advisor & home-hall edits globally to M.Class + Teacher.specials on Production deploy
  if (commit.workspaceId && M.TimetableWorkspace && typeof M.TimetableWorkspace.findById === 'function' && M.Class && M.Teacher) {
    try {
      const wsDoc = await M.TimetableWorkspace.findById(commit.workspaceId);
      const pendingList = Array.isArray(wsDoc && wsDoc.pendingClassMeta) ? wsDoc.pendingClassMeta : [];
      if (pendingList.length > 0) {
        const deployedIds = new Set((commit.classIds || []).map(String));
        const remaining = [];
        for (const pm of pendingList) {
          const cid = String(pm.classId || '');
          if (!cid || !deployedIds.has(cid)) {
            remaining.push(pm);
            continue;
          }
          const cls = await M.Class.findById(cid);
          if (!cls) continue;
          const classTrackId = cls.trackId || String(cls._id);
          const className = cls.name || '';
          const syncAdvisorSpecial = async (specialOpt, prevTeacherId, nextTeacherId) => {
            const prevTeachers = await M.Teacher.find({
              $or: [
                ...(className ? [{ 'specials.key': className }, { 'specials.value': className }] : []),
                { 'specials.key': classTrackId },
                { 'specials.value': classTrackId },
                ...(prevTeacherId ? [{ _id: prevTeacherId }] : [])
              ]
            });
            for (const pt of prevTeachers) {
              if (!Array.isArray(pt.specials)) continue;
              const nextSpecs = pt.specials.filter(s => {
                if (s && s.option === specialOpt) {
                  if (s.key === className || s.key === classTrackId || s.value === className || s.value === classTrackId || (prevTeacherId && String(pt._id) === String(prevTeacherId))) {
                    return false;
                  }
                }
                return true;
              });
              if (nextSpecs.length !== pt.specials.length) {
                pt.specials = nextSpecs;
                await pt.save();
              }
            }
            if (nextTeacherId) {
              const tDoc = await M.Teacher.findById(nextTeacherId);
              if (tDoc) {
                if (!Array.isArray(tDoc.specials)) tDoc.specials = [];
                tDoc.specials = tDoc.specials.filter(s => !(s && s.option === specialOpt && (s.key === className || s.key === classTrackId)));
                tDoc.specials.push({ option: specialOpt, key: className || classTrackId, value: true });
                await tDoc.save();
              }
            }
          };

          const changes = [];
          if (pm.hasAdvisorChange) {
            const prevAdvId = cls.advisorTeacherId;
            await syncAdvisorSpecial('isClassAdvisor', prevAdvId, pm.advisorTeacherId || null);
            cls.advisorTeacherId = pm.advisorTeacherId || null;
            cls.advisorTeacherName = pm.advisorTeacherName || '';
            cls.advisorTeacherTrackId = pm.advisorTeacherTrackId || '';
            changes.push(`advisor→${cls.advisorTeacherName || 'None'}`);
          }
          if (pm.hasSecondaryAdvisorChange) {
            const prevSecId = cls.secondaryAdvisorTeacherId;
            await syncAdvisorSpecial('isSecondaryClassAdvisor', prevSecId, pm.secondaryAdvisorTeacherId || null);
            cls.secondaryAdvisorTeacherId = pm.secondaryAdvisorTeacherId || null;
            cls.secondaryAdvisorTeacherName = pm.secondaryAdvisorTeacherName || '';
            cls.secondaryAdvisorTeacherTrackId = pm.secondaryAdvisorTeacherTrackId || '';
            changes.push(`advisor2→${cls.secondaryAdvisorTeacherName || 'None'}`);
          }
          let newRoomId = null;
          if (pm.hasRoomChange) {
            cls.roomId = pm.roomId || null;
            cls.hallNo = pm.hallNo || '';
            newRoomId = cls.roomId;
            changes.push(`hall→${cls.hallNo || 'None'}`);
          }
          if (changes.length > 0) {
            await cls.save();
            if (newRoomId) {
              try {
                const { pushContextToRoomBoards } = require('./board.socket');
                pushContextToRoomBoards(newRoomId).catch(() => {});
              } catch (_) {}
            }
            await logAction(
              actor?.trackId || commit.author?.trackId || 'System',
              actor?.name || commit.author?.name || 'System',
              actor?.role || 'admin',
              'Class Meta Promoted on Deploy',
              `Applied staged edits for ${className || cid} (${changes.join(', ')}) via commit ${commit.trackId}`,
              'data',
              'info',
              undefined,
              actor?.sessionId,
              { module: 'timetable', subType: 'deploy-class-meta', commitTrackId: commit.trackId, classId: cid }
            ).catch(() => {});
          }
        }
        if (remaining.length !== pendingList.length) {
          await M.TimetableWorkspace.updateOne(
            { _id: wsDoc._id },
            { $set: { pendingClassMeta: remaining } }
          );
        }
      }
    } catch (metaErr) {
      console.warn('[timetableDeploy] pendingClassMeta promotion warning:', metaErr && metaErr.message ? metaErr.message : metaErr);
    }
  }

  deployRun.status = hasWarnings ? 'success_with_warnings' : 'success';
  deployRun.finishedAt = new Date();

  if (stage) {
    stage.status = 'success';
    stage.finishedAt = new Date();
  }

  await deployRun.save();

  await logAction(
    actor?.trackId || commit.author?.trackId || 'System',
    actor?.name || commit.author?.name || 'System',
    actor?.role || 'admin',
    'Timetable Deployed',
    `Commit ${commit.trackId} deployed (${commit.classIds.length} class(es)) with status ${commit.status}`,
    'data',
    'info',
    undefined,
    actor?.sessionId,
    { module: 'timetable', subType: 'deploy', commitTrackId: commit.trackId, runId: deployRun._id }
  );
}

/**
 * Retry an individual retryable stage of a DeployRun
 * @param {string|ObjectId} deployRunId
 * @param {number} stageKey
 * @param {Object} [actor]
 * @returns {Promise<Object>}
 */
async function retryStage(deployRunId, stageKey, actor = {}) {
  const deployRun = await M.DeployRun.findById(deployRunId);
  if (!deployRun) throw new Error('DeployRun not found');

  const commit = await M.TimetableCommit.findOne({ trackId: deployRun.commitTrackId });
  if (!commit) throw new Error('Associated TimetableCommit not found');

  const stage = deployRun.stages.find(s => s.key === Number(stageKey));
  if (!stage || !stage.retryable) {
    throw new Error(`Stage ${stageKey} is not retryable`);
  }

  // Re-fetch class grids from TimetableCommitClass or SectionTimetable or SemesterTemplate
  const resolvedClassGrids = new Map();
  for (const cId of commit.classIds) {
    let grid = null;
    if (M.TimetableCommitClass && typeof M.TimetableCommitClass.findOne === 'function') {
      try {
        const commitClass = await M.TimetableCommitClass.findOne({ commitTrackId: commit.trackId, classId: cId }).lean();
        if (commitClass?.grid) grid = commitClass.grid;
      } catch (_) {}
    }
    if (!grid && M.SectionTimetable && typeof M.SectionTimetable.findOne === 'function') {
      try {
        const sec = await M.SectionTimetable.findOne({ classId: cId }).lean();
        if (sec?.slots) grid = Object.values(sec.slots);
      } catch (_) {}
    }
    if (!grid && M.SemesterTemplate && typeof M.SemesterTemplate.findOne === 'function') {
      try {
        const tmpl = await M.SemesterTemplate.findOne({ classId: cId, status: 'published' }).lean();
        if (tmpl?.grid) grid = tmpl.grid;
      } catch (_) {}
    }
    if (grid) resolvedClassGrids.set(String(cId), TTBlocks.blocksOf(grid));
  }

  switch (Number(stageKey)) {
    case 2:
      await runStage2_Assignments(commit, resolvedClassGrids, deployRun, null);
      break;
    case 3:
      await runStage3_Combined(commit, resolvedClassGrids, deployRun, actor, null);
      break;
    case 4:
      await runStage4_Boards(commit, resolvedClassGrids, deployRun, null);
      break;
    case 5:
      await runStage5_Notify(commit, resolvedClassGrids, deployRun, actor, null);
      break;
    case 6:
      await runStage6_RefreshCache(commit, resolvedClassGrids, deployRun, null);
      break;
    default:
      throw new Error(`Cannot retry stage ${stageKey}`);
  }

  // Recompute overall status
  const hasWarnings = deployRun.stages.some(s => s.status === 'warning' || s.status === 'failed');
  deployRun.status = hasWarnings ? 'success_with_warnings' : 'success';
  commit.status = hasWarnings ? 'deployed_with_warnings' : 'deployed';

  await deployRun.save();
  await commit.save();

  return { ok: true, stage, deployRun, commit };
}

module.exports = {
  gridToSlotsObj,
  executeDeployPipeline,
  retryStage,
  runStage6b_SessionsSync,
  isSessionStarted
};
