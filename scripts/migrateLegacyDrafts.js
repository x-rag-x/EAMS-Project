/**
 * scripts/migrateLegacyDrafts.js (plan task 1.1)
 *
 * Moves today's Development drafts (SemesterTemplate, status draft or pending_approval) into
 * workspaces, the single Development store:
 *   - per department, reuse the coordinator's open workspace or create one owned by the
 *     department's active ttCoordinator
 *   - per class, the same template the old page showed (latest draft for the current academic year,
 *     as getActiveDevTemplate picks it) becomes a WorkspaceClassDraft
 *   - each draft records the Production version it was built on (SectionTimetable.headTrackId)
 *   - anything that cannot be mapped is listed in the report, never dropped silently
 *   - a class that already has a draft in an open workspace is skipped, never overwritten, so a
 *     second run changes nothing
 *
 * Dry run by default. Pass --apply to write.
 *
 * Usage:
 *   node scripts/migrateLegacyDrafts.js                    # dry run (audit only)
 *   node scripts/migrateLegacyDrafts.js --apply            # write
 *   node scripts/migrateLegacyDrafts.js --report=out.json  # also save the report as JSON
 *   node scripts/migrateLegacyDrafts.js --include-inflight # also convert pending verification
 *                                                          # requests to commits (legacy M3 step;
 *                                                          # NOT idempotent, retired in task 9.4)
 */
'use strict';

const DRAFT_STATUSES = ['draft', 'pending_approval'];

function slugify(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'workspace';
}

const sid = v => (v === null || v === undefined ? '' : String(v));
const time = d => (d ? new Date(d).getTime() || 0 : 0);

/**
 * Pure planner: decides what to write, touches nothing.
 * @param {object} i
 *   templates            SemesterTemplate docs (any status)
 *   classes              Class docs { _id, name, deptId }
 *   depts                Department docs { _id, name }
 *   coordinators         { [deptId]: { teacherId, name } } active ttCoordinator per department
 *   openWorkspaces       open TimetableWorkspace docs { _id, deptId, ownerId }
 *   existingDraftClassIds classIds that already have a WorkspaceClassDraft in an open workspace
 *   productionHeads      { [classId]: headTrackId }
 *   academicYears        accepted academic year strings (empty = accept any)
 * @returns {{workspaces: object[], drafts: object[], skipped: object[], unmapped: object[]}}
 */
function planMigration(i) {
  const years = new Set((i.academicYears || []).map(String));
  const classById = new Map((i.classes || []).map(c => [sid(c._id), c]));
  const deptById = new Map((i.depts || []).map(d => [sid(d._id), d]));
  const hasDraft = new Set((i.existingDraftClassIds || []).map(sid));
  const heads = i.productionHeads || {};

  // Latest eligible template per class, using the same filter as the old page.
  const latest = new Map();
  for (const tpl of (i.templates || [])) {
    if (!DRAFT_STATUSES.includes(tpl.status)) continue;
    const yr = tpl.academicYear;
    if (years.size > 0 && yr && !years.has(String(yr))) continue; // blank year always allowed
    const key = sid(tpl.classId);
    const cur = latest.get(key);
    if (!cur || time(tpl.updatedAt) > time(cur.updatedAt)) latest.set(key, tpl);
  }

  const plan = { workspaces: [], drafts: [], skipped: [], unmapped: [] };
  const wsByDept = new Map();

  for (const [classId, tpl] of latest) {
    const base = { classId, templateId: sid(tpl._id) };
    if (hasDraft.has(classId)) {
      plan.skipped.push({ ...base, reason: 'class already has a draft in an open workspace' });
      continue;
    }
    const cls = classById.get(classId);
    if (!cls) { plan.unmapped.push({ ...base, reason: 'class not found' }); continue; }
    const deptId = sid(cls.deptId);
    if (!deptId) { plan.unmapped.push({ ...base, className: cls.name, reason: 'class has no department' }); continue; }
    const coord = (i.coordinators || {})[deptId];
    if (!coord) {
      plan.unmapped.push({ ...base, className: cls.name, reason: 'department has no active timetable coordinator' });
      continue;
    }
    const grid = Array.isArray(tpl.grid) ? tpl.grid : [];
    const badSlots = grid.filter(s => !s || !s.day || !Number.isFinite(Number(s.period))).length;
    if (badSlots > 0) {
      plan.unmapped.push({ ...base, className: cls.name, reason: `${badSlots} slot(s) without day/period` });
      continue;
    }

    if (!wsByDept.has(deptId)) {
      const dept = deptById.get(deptId);
      const deptName = dept?.name || 'General';
      const existing = (i.openWorkspaces || []).find(w => sid(w.deptId) === deptId && sid(w.ownerId) === sid(coord.teacherId));
      const ws = {
        deptId,
        deptName,
        reuseId: existing ? sid(existing._id) : null,
        ownerId: sid(coord.teacherId),
        ownerName: coord.name || '',
        name: `Legacy drafts – ${deptName}`,
        slug: `legacy-drafts-${slugify(deptName)}-${sid(coord.teacherId).slice(-6)}`,
        classIds: []
      };
      wsByDept.set(deptId, ws);
      plan.workspaces.push(ws);
    }
    wsByDept.get(deptId).classIds.push(classId);

    plan.drafts.push({
      ...base,
      deptId,
      className: cls.name || '',
      grid,
      baseTrackId: heads[classId] || null,
      state: 'editing',
      updatedAt: tpl.updatedAt || null
    });
  }
  return plan;
}

function printReport(plan, isApply) {
  console.log(`\nWorkspaces to create: ${plan.workspaces.filter(w => !w.reuseId).length}   reuse: ${plan.workspaces.filter(w => w.reuseId).length}`);
  for (const w of plan.workspaces) {
    console.log(`  ${w.reuseId ? '=' : '+'} ${w.name} (owner ${w.ownerName || w.ownerId}) — ${w.classIds.length} class(es)`);
  }
  console.log(`Class drafts to ${isApply ? 'write' : 'write (dry run)'}: ${plan.drafts.length}`);
  for (const d of plan.drafts) {
    console.log(`  - ${d.className || d.classId}: ${d.grid.length} slot(s), base ${d.baseTrackId || 'none'}`);
  }
  console.log(`Skipped (already migrated): ${plan.skipped.length}`);
  console.log(`Could not map: ${plan.unmapped.length}`);
  for (const u of plan.unmapped) console.log(`  ! ${u.className || u.classId}: ${u.reason}`);
}

async function run() {
  const mongoose = require('mongoose');
  const M = require('../models');
  const cfg = require('../config');
  const { normalizeYearRange } = require('../utils/yearFormat');
  const { getNextRequestId, getNextTrackId } = require('../utils/requestIds');

  const isApply = process.argv.includes('--apply');
  const includeInflight = process.argv.includes('--include-inflight');
  const reportPath = process.argv.find(a => a.startsWith('--report='))?.slice(9);
  const customUri = process.argv.find(a => a.startsWith('--uri='))?.slice(6);
  const mongoUri = customUri || cfg.MONGO_URI || process.env.MONGO_URI || 'mongodb://localhost:27017/eams';

  console.log('====================================================');
  console.log('  EAMS Legacy Draft Migration (plan task 1.1)');
  console.log(`  Mode: ${isApply ? 'APPLY (writes to the database)' : 'DRY RUN (audit only, pass --apply to write)'}`);
  console.log('====================================================');

  try {
    // Same database as the server (config/db.js uses cfg.DB_NAME); without it Mongo falls back to "test".
    await mongoose.connect(mongoUri, cfg.DB_NAME ? { dbName: cfg.DB_NAME } : {});
    console.log(`Connected to MongoDB (${mongoose.connection.name}).`);

    const activeYear = await M.Year.findOne({ isCurrent: true }).lean();
    const academicYears = [];
    if (activeYear?.academicYear) {
      const yr = normalizeYearRange(String(activeYear.academicYear).trim());
      academicYears.push(yr, yr.replace(/-(\d{4})$/, (_, y) => '-' + y.slice(-2)));
    } else {
      console.warn('! No current academic year (Year.isCurrent). Drafts of every year are considered.');
    }

    const templates = await M.SemesterTemplate.find({ status: { $in: DRAFT_STATUSES } }).lean();
    const classes = await M.Class.find({ _id: { $in: [...new Set(templates.map(t => sid(t.classId)))] } }).select('name deptId').lean();
    const depts = await M.Department.find().select('name').lean();

    const roleRows = await M.RoleAssignment.find({ role: 'ttCoordinator', scopeType: 'department', active: true }).lean();
    const coordinators = {};
    for (const r of roleRows) {
      const dId = sid(r.deptId || r.scopeId);
      if (dId && !coordinators[dId]) coordinators[dId] = { teacherId: sid(r.teacherId), name: r.teacherName };
    }

    const openWorkspaces = await M.TimetableWorkspace.find({ status: 'open' }).select('deptId ownerId').lean();
    const existingDrafts = await M.WorkspaceClassDraft.find({ workspaceId: { $in: openWorkspaces.map(w => w._id) } }).select('classId').lean();
    const productionRows = await M.SectionTimetable.find({ classId: { $in: classes.map(c => c._id) } }).select('classId headTrackId').lean();
    const productionHeads = {};
    for (const p of productionRows) productionHeads[sid(p.classId)] = p.headTrackId || null;

    const plan = planMigration({
      templates, classes, depts, coordinators, openWorkspaces,
      existingDraftClassIds: existingDrafts.map(d => sid(d.classId)),
      productionHeads, academicYears
    });

    printReport(plan, isApply);
    if (reportPath) {
      require('fs').writeFileSync(reportPath, JSON.stringify({
        mode: isApply ? 'apply' : 'dry-run', at: new Date().toISOString(),
        workspaces: plan.workspaces, drafts: plan.drafts.map(d => ({ ...d, grid: undefined, slotCount: d.grid.length })),
        skipped: plan.skipped, unmapped: plan.unmapped
      }, null, 2));
      console.log(`Report written to ${reportPath}`);
    }

    if (isApply) {
      const wsIdByDept = new Map();
      for (const w of plan.workspaces) {
        if (w.reuseId) { wsIdByDept.set(w.deptId, w.reuseId); continue; }
        const created = await M.TimetableWorkspace.create({
          trackId: await getNextTrackId('TR-WKSP'),
          name: w.name,
          slug: w.slug,
          deptId: w.deptId,
          deptName: w.deptName,
          ownerId: w.ownerId,
          ownerName: w.ownerName,
          status: 'open',
          classIds: w.classIds,
          forkedFrom: { kind: 'production' },
          collaborators: [],
          lastActivityAt: new Date()
        });
        wsIdByDept.set(w.deptId, created._id);
      }
      for (const d of plan.drafts) {
        const workspaceId = wsIdByDept.get(d.deptId);
        // $setOnInsert only: an existing draft is never overwritten.
        await M.WorkspaceClassDraft.updateOne(
          { workspaceId, classId: d.classId },
          { $setOnInsert: {
            className: d.className, grid: d.grid, baseTrackId: d.baseTrackId, baseSeq: 0,
            revision: 1, state: d.state
          } },
          { upsert: true }
        );
        await M.TimetableWorkspace.updateOne({ _id: workspaceId }, { $addToSet: { classIds: d.classId } });
      }
      console.log(`\nApplied: ${plan.drafts.length} draft(s) written.`);
    } else {
      console.log('\nDry run only. Re-run with --apply to write.');
    }

    if (includeInflight) await migrateInflight(M, isApply, getNextRequestId);
  } catch (err) {
    console.error('Migration error:', err);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
    console.log('Disconnected from MongoDB.');
  }
}

// Legacy M3 step, kept behind --include-inflight. Not idempotent: running it twice duplicates commits.
async function migrateInflight(M, isApply, getNextRequestId) {
  const inFlight = await M.TimetableVersion.find({ status: 'pending' }).lean();
  console.log(`\nIn-flight verification request(s): ${inFlight.length}`);
  let n = 0;
  for (const ver of inFlight) {
    n++;
    console.log(`  + ${ver.className || ver.classId} (version ${ver._id})`);
    if (!isApply) continue;
    const cls = await M.Class.findById(ver.classId).lean();
    const grid = ver.snapshot?.grid || (Array.isArray(ver.snapshot?.slots) ? ver.snapshot.slots : []);
    const commit = await M.TimetableCommit.create({
      trackId: await getNextRequestId('TT'),
      seq: n,
      type: 'workspace',
      classIds: [ver.classId],
      classNames: [ver.className || cls?.name || 'Class'],
      message: ver.reason || 'Migrated from in-flight verification request',
      status: 'pending_approval',
      author: { id: ver.requestedBy, name: ver.requestedByName || '' },
      createdAt: ver.createdAt || new Date()
    });
    await M.TimetableCommitClass.create({
      commitTrackId: commit.trackId,
      classId: ver.classId,
      className: ver.className || cls?.name || '',
      deptId: cls?.deptId || null,
      version: 1,
      grid,
      diff: { added: grid.length, modified: 0, removed: 0, unchanged: 0 }
    });
  }
}

if (require.main === module) {
  run();
}

module.exports = { run, planMigration };
