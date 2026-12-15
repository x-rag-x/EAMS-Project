/**
 * services/ttChecks.js
 *
 * Server-Side Timetable Rule Evaluator & Context Builder (Phase 3.5 of Modernization).
 * Implements authoritative rule evaluations for:
 * 1. Draft cell operations (POST /workspaces/:id/ops)
 * 2. Pre-drop & live conflict checks (POST /check-conflicts)
 * 3. Draft submission gate (POST /workspaces/:id/submit)
 *
 * Invariants:
 * - Production clashes block with Hard 400 (ENV-2, GEN-6, STF-4, HALL-2).
 * - Other departments' open drafts produce Warnings only (ENV-10).
 * - Draft operations fail only when introducing a NEW edit-blocking violation.
 * - Single source of truth: delegates directly to public/js/shared/ttRules.shared.js.
 */

'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const TTRules = require('../public/js/shared/ttRules.shared');
const TTTime = require('../public/js/shared/ttTime.shared');
const TTBlocks = require('../public/js/shared/ttBlocks.shared');
const { timingSetCodeForYear } = require('../utils/timingSet');
const { computeSeniorityScore } = require('./workload');
const { isPristineDraft } = require('./pristineDraft');
const { getCoordinator } = require('../utils/departmentCoordinator');
const ttRulebook = require('./ttRulebook');
const timingSetsService = require('./timingSets.service');

const OBJECT_ID = /^[0-9a-f]{24}$/i;

const isModelQueryable = (model, method = 'find') => {
  if (!model || typeof model[method] !== 'function') return false;
  if (mongoose.connection && mongoose.connection.readyState === 1) return true;
  return Object.prototype.hasOwnProperty.call(model, method) || (mongoose.Model && model[method] !== mongoose.Model[method]);
};

const safeExec = q => {
  if (!q) return Promise.resolve([]);
  let res = q;
  if (typeof res.lean === 'function') res = res.lean();
  else if (typeof res.select === 'function') {
    res = res.select();
    if (res && typeof res.lean === 'function') res = res.lean();
  }
  if (res && typeof res.exec === 'function') return res.exec();
  return Promise.resolve(res);
};

const safeFind = (model, filter = {}, select) => {
  if (!isModelQueryable(model, 'find')) return Promise.resolve([]);
  try {
    let q = model.find(filter);
    if (select && typeof q.select === 'function') q = q.select(select);
    return safeExec(q);
  } catch (err) {
    return Promise.resolve([]);
  }
};

const safeFindOne = (model, filter = {}) => {
  if (!isModelQueryable(model, 'findOne')) return Promise.resolve(null);
  try {
    return safeExec(model.findOne(filter));
  } catch (err) {
    return Promise.resolve(null);
  }
};

/**
 * Builds the evaluation context efficiently with parallel queries.
 *
 * @param {Object} params
 * @param {string|mongoose.Types.ObjectId} params.classId
 * @param {string|mongoose.Types.ObjectId} [params.workspaceId]
 * @param {Array<string>} [params.touchedTeachers]
 * @param {Array<string>} [params.touchedRooms]
 * @param {Array<string>} [params.touchedClasses]
 * @returns {Promise<Object>} Context for TTRules.evaluate()
 */
async function buildCheckContext(params = {}) {
  const currentClassId = params.classId ? String(params.classId) : null;
  const currentWsId = params.workspaceId ? String(params.workspaceId) : null;

  const touchedTeachers = new Set((params.touchedTeachers || []).map(t => String(t)));
  const touchedRooms = new Set((params.touchedRooms || []).map(r => String(r)));
  const touchedClasses = new Set((params.touchedClasses || []).map(c => String(c)));
  if (currentClassId) touchedClasses.add(currentClassId);
  // Classes whose slots arrive as the simulated grid; they are left out of the "everyone else" context.
  const excludeClassIds = new Set([...(params.excludeClassIds || []).map(c => String(c)), ...(currentClassId ? [currentClassId] : [])]);
  // Drafts of this same workspace: for those classes the draft, not Production, is what is being built.
  // A draft that was created empty and never edited is not being built yet: its class keeps its Production.
  const workspaceDrafts = (Array.isArray(params.workspaceDrafts) ? params.workspaceDrafts : []).filter(d => !isPristineDraft(d));
  const draftedClassIds = new Set(workspaceDrafts.map(d => String(d.classId)));
  const advisorOf = new Map(); // teacherId -> classId (STF-3)
  for (const c of (params.advisorClasses || [])) {
    for (const k of ['advisorTeacherId', 'secondaryAdvisorTeacherId']) {
      if (c && c[k]) advisorOf.set(String(c[k]), String(c._id));
    }
  }
  const allTeacherIds = [...new Set([...touchedTeachers, ...advisorOf.keys()])].filter(Boolean);
  const isDbReady = mongoose.connection && mongoose.connection.readyState === 1;
  const validOids = allTeacherIds.filter(id => OBJECT_ID.test(id));
  const otherIds = allTeacherIds.filter(id => !OBJECT_ID.test(id));
  const teacherFilter = isDbReady
    ? (validOids.length && otherIds.length
      ? { $or: [{ _id: { $in: validOids } }, { trackId: { $in: otherIds } }] }
      : (validOids.length ? { _id: { $in: validOids } } : { trackId: { $in: otherIds } }))
    : { _id: { $in: allTeacherIds } };
  // Members of a combined session may differ from this class's copy (PER-6), so all of them are read
  const touchedGroups = new Set((params.touchedGroups || []).map(g => String(g)));

  const enabledRules = params.enabledRules || await ttRulebook.getEnabledRulesMap();
  const env10Enabled = ttRulebook.isEnabledInMap(enabledRules, 'ENV-10');
  if (Array.isArray(params.timingSets) && params.timingSets.length) {
    TTTime.applyTimingSets(params.timingSets);
  } else {
    await timingSetsService.getTimingSets();
  }

  // Parallel fetch of reference data
  const [
    classesDocs,
    subjectsDocs,
    roomsDocs,
    policiesDocs,
    productionDocs,
    otherDraftDocs,
    teachersDocs
  ] = await Promise.all([
    // 1. Classes
    safeFind(M.Class),
    // 2. Subjects
    safeFind(M.Subject),
    // 3. Rooms
    safeFind(M.Room),
    // 4. Workload Policies
    safeFind(M.WorkloadPolicy),
    // 5. Production Timetables (every class that is not being edited)
    safeFind(M.SectionTimetable),
    // 6. Other departments' open drafts (for ENV-10)
    (currentWsId && env10Enabled)
      ? safeFind(M.WorkspaceClassDraft, { workspaceId: { $ne: currentWsId } })
      : Promise.resolve([]),
    // 7. Teachers (the model the slots' teacherId values point at)
    allTeacherIds.length
      ? safeFind(M.Teacher, teacherFilter)
      : Promise.resolve([])
  ]);

  // Normalize Workload Policy map by designation
  const workloadPolicy = {};
  for (const pol of policiesDocs) {
    if (Array.isArray(pol.designationRules)) {
      for (const r of pol.designationRules) {
        if (r && r.designation) {
          const key = r.designation.trim().toLowerCase();
          workloadPolicy[key] = {
            weeklyMin: Number(r.minPerWeek) || 12,
            weeklyMax: Number(r.maxPerWeek) || 24,
            perDay: Number(r.maxPerDay) || 6,
            inARow: Number(r.maxInRow) || 3,
            floor: Number(r.floorLoad) || 8
          };
          workloadPolicy[r.designation] = workloadPolicy[key];
        }
      }
    }
  }

  // Extract Production slots for touched resources
  const productionSlots = [];
  for (const prodDoc of productionDocs) {
    if (!prodDoc || !prodDoc.slots) continue;
    const prodClassId = prodDoc.classId ? String(prodDoc.classId) : '';
    if (excludeClassIds.has(prodClassId) || draftedClassIds.has(prodClassId)) continue;
    const blocks = TTBlocks.blocksOf(prodDoc.slots);
    for (const b of blocks) {
      const tId = String(b.teacherId || b.teacherTrackId || b.teacher || '');
      const rId = String(b.roomId || b.hallId || b.room || '');
      // Include if touches teacher or room (or if no filters provided)
      const matchesTeacher = touchedTeachers.size === 0 || touchedTeachers.has(tId);
      const matchesRoom = touchedRooms.size === 0 || touchedRooms.has(rId);
      const inTouchedGroup = b.combinedGroupId && touchedGroups.has(String(b.combinedGroupId));
      if (matchesTeacher || matchesRoom || inTouchedGroup) {
        productionSlots.push({
          ...b,
          classId: prodDoc.classId ? String(prodDoc.classId) : b.classId,
          className: prodDoc.className || 'Production'
        });
      }
    }
  }

  // Sibling drafts of this workspace stand in for their classes' Production (a clash is a Hard block)
  for (const dd of workspaceDrafts) {
    const dClassId = String(dd.classId);
    if (excludeClassIds.has(dClassId) || !Array.isArray(dd.grid)) continue;
    for (const b of TTBlocks.blocksOf(dd.grid)) {
      productionSlots.push({ ...b, classId: dClassId, className: dd.className || 'Draft' });
    }
  }

  // Extract Other Draft slots for ENV-10 Warnings
  const draftSlots = [];
  for (const draftDoc of otherDraftDocs) {
    if (!draftDoc || !Array.isArray(draftDoc.grid)) continue;
    if (excludeClassIds.has(String(draftDoc.classId))) continue; // another draft of the class being checked
    for (const slot of draftDoc.grid) {
      if (!slot) continue;
      const tId = String(slot.teacherId || slot.teacherTrackId || slot.teacher || '');
      const rId = String(slot.roomId || slot.hallId || slot.room || '');
      const matchesTeacher = touchedTeachers.size === 0 || touchedTeachers.has(tId);
      const matchesRoom = touchedRooms.size === 0 || touchedRooms.has(rId);
      if (matchesTeacher || matchesRoom) {
        draftSlots.push({
          ...slot,
          classId: draftDoc.classId ? String(draftDoc.classId) : slot.classId,
          className: draftDoc.className || 'Other Draft'
        });
      }
    }
  }

  // Build staffLinks from subjects/classes if available
  const staffLinks = [];

  const classes = classesDocs.map(c => (c && !c.timingSetCode
    ? { ...c, timingSetCode: timingSetCodeForYear(c.year) || undefined }
    : c));
  const teachers = teachersDocs.map(t => ({
    ...t,
    id: String(t._id),
    name: t.fullName || t.name || String(t._id),
    isAdvisorOf: advisorOf.get(String(t._id)) || t.isAdvisorOf
  }));
  const teacherSeniority = {};
  for (const t of teachersDocs) teacherSeniority[String(t._id)] = computeSeniorityScore(t.joiningDate, t.designation);

  return {
    classes,
    subjects: subjectsDocs,
    halls: roomsDocs,
    teachers,
    teacherSeniority,
    workloadPolicy,
    staffLinks,
    productionSlots,
    draftSlots,
    enabledRules,
    classId: currentClassId,
    workspaceId: currentWsId
  };
}

/**
 * The staff links of a grid: who teaches which part of which subject in which class. The drafts hold
 * them in the slots themselves, so they are read from there (STF-1, STF-2, STF-3, PER-11).
 * A blend subject's own theory and lab teachers fill a part the grid does not show yet.
 */
function deriveStaffLinks(slots = [], subjects = []) {
  const seen = new Set();
  const links = [];
  const add = (classId, subjectId, teacherId, part) => {
    if (!classId || !subjectId || !teacherId) return;
    const key = [classId, subjectId, teacherId, part].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    links.push({ classId: String(classId), subjectId: String(subjectId), teacherId: String(teacherId), part });
  };
  const classIds = new Set();
  for (const sl of slots) {
    if (!sl || sl.isSpanContinuation === true || (typeof sl.spanIndex === 'number' && sl.spanIndex > 0)) continue;
    const part = sl.part || (sl.kind === 'lab' || sl.isLab || Number(sl.span) === 3 ? 'lab' : 'theory');
    add(sl.classId, sl.subjectId || sl.subject, sl.teacherId || sl.teacherTrackId, part);
    if (sl.classId) classIds.add(String(sl.classId));
  }
  for (const sub of subjects) {
    if (!sub || !sub.isBlend) continue;
    for (const cId of classIds) {
      if (!links.some(l => l.classId === cId && l.subjectId === String(sub._id) && l.part === 'theory')) add(cId, sub._id, sub.theoryTeacherId, 'theory');
      if (!links.some(l => l.classId === cId && l.subjectId === String(sub._id) && l.part === 'lab')) add(cId, sub._id, sub.labTeacherId, 'lab');
    }
  }
  return links;
}

/** The ids of the teachers and combined groups a grid uses. */
function usedIn(slots = []) {
  const teachers = new Set();
  const groups = new Set();
  for (const sl of slots) {
    if (!sl) continue;
    const t = sl.teacherId || sl.teacherTrackId || sl.teacher;
    if (t) teachers.add(String(t));
    if (sl.combinedGroupId) groups.add(String(sl.combinedGroupId));
  }
  return { teachers: [...teachers], groups: [...groups] };
}

/**
 * PER-12 and PER-14 are about who may make a change, so they are decided from the caller, not the grid.
 *   PER-12  only the coordinator of the workspace's department pins, unpins or changes a pinned slot
 *   PER-14  a combined session is edited only by the coordinator of the subject's department
 * @returns {Promise<Array>} Hard findings (empty when the caller may do all of it)
 */
async function permissionFindings({ ops, baseSlots, subjects, caller, workspaceDeptId, enabledRules = null }) {
  if (!caller) return [];
  const allowPer12 = ttRulebook.isEnabledInMap(enabledRules, 'PER-12');
  const allowPer14 = ttRulebook.isEnabledInMap(enabledRules, 'PER-14');
  if (!allowPer12 && !allowPer14) return [];
  const mine = caller.teacherId ? String(caller.teacherId) : '';
  const isCoordinatorOf = async deptId => {
    if (!deptId || !mine) return false;
    const ra = await getCoordinator(deptId);
    return Boolean(ra && String(ra.teacherId) === mine);
  };
  const subjectMap = new Map(subjects.map(x => [String(x._id), x]));
  const findings = [];
  const pinCache = new Map();
  const baseAt = (classId, day, period) => baseSlots.find(b => String(b.classId) === String(classId) && String(b.day) === String(day) && Number(b.period) === Number(period));

  for (const op of ops) {
    if (!op) continue;
    const { day, period } = opAddress(op);
    const cId = String(op.classId || '');
    const before = baseAt(cId, day, period);
    const after = op.type === 'slot.clear' || op.type === 'clear' ? null : op.after;

    if (allowPer12 && ((before && before.pinned) || (after && after.pinned))) {
      if (!pinCache.has('p')) pinCache.set('p', await isCoordinatorOf(workspaceDeptId));
      if (!pinCache.get('p')) {
        findings.push({ id: 'PER-12', level: 'Hard', when: 'edit',
          message: `Only the department's timetable coordinator can pin, unpin or change a pinned slot (${day} P${period})`,
          slot: { day, period, classId: cId } });
      }
    }

    const combined = (after && (after.combinedGroupId || after.kind === 'combined')) || (before && (before.combinedGroupId || before.kind === 'combined'));
    if (allowPer14 && combined) {
      const sub = subjectMap.get(String((after && (after.subjectId || after.subject)) || (before && (before.subjectId || before.subject)) || ''));
      if (sub && sub.deptId) {
        const key = 'c' + String(sub.deptId);
        if (!pinCache.has(key)) pinCache.set(key, await isCoordinatorOf(sub.deptId));
        if (!pinCache.get(key)) {
          findings.push({ id: 'PER-14', level: 'Hard', when: 'edit',
            message: `A combined session is placed and edited by the timetable coordinator of the subject's department (${sub.name || sub.code || 'subject'})`,
            slot: { day, period, classId: cId } });
        }
      }
    }
  }
  return findings;
}

/** day and period of an op: the op itself, else its slotKey ("Monday_3"), else the block it sets. */
function opAddress(op) {
  let day = op.day || (op.after && op.after.day);
  let period = Number(op.period || (op.after && op.after.period));
  const key = op.slotKey || op.key;
  if ((!day || !period) && typeof key === 'string') {
    const m = key.match(/^([A-Za-z]+)_(\d+)$/);
    if (m) { day = day || m[1]; period = period || Number(m[2]); }
  }
  return { day, period };
}

/**
 * Simulates applying operations to a draft grid.
 *
 * @param {Array<Object>} existingGrid
 * @param {Array<Object>} ops
 * @param {string} fallbackClassId
 * @returns {Array<Object>} Simulated grid
 */
function simulateOpsOnGrid(existingGrid = [], ops = [], fallbackClassId = '') {
  let grid = Array.isArray(existingGrid) ? existingGrid.map(s => ({ ...(s.toObject ? s.toObject() : s) })) : [];

  for (const op of ops) {
    if (!op) continue;
    const { day, period } = opAddress(op);
    const opClassId = String(op.classId || fallbackClassId || '');
    // Several classes can be in one batch: an op only touches its own class's cells
    const own = s => String(s.classId || fallbackClassId || '') === opClassId;

    if (op.type === 'slot.clear' || op.type === 'clear') {
      grid = grid.filter(s => !(own(s) && String(s.day) === String(day) && Number(s.period) === period));
    } else if (op.type === 'slot.set' || op.type === 'set' || op.type === 'restore' || op.type === 'merge') {
      grid = grid.filter(s => !(own(s) && String(s.day) === String(day) && Number(s.period) === period));
      if (op.after) {
        const afterSlot = {
          ...op.after,
          classId: opClassId,
          day,
          period,
          span: op.after.span || (op.after.kind === 'lab' ? 3 : (op.after.kind === 'double' ? 2 : 1)),
          kind: op.after.kind || (op.after.span === 3 ? 'lab' : (op.after.span === 2 ? 'double' : 'single')),
          subjectId: op.after.subjectId || op.after.subject,
          teacherId: op.after.teacherId || op.after.teacher,
          roomId: op.after.roomId || op.after.hallId || op.after.room,
          pinned: Boolean(op.after.pinned),
          part: op.after.part || null,
          combinedGroupId: op.after.combinedGroupId || null,
          combinedWith: op.after.combinedWith || []
        };
        grid.push(afterSlot);
      }
    } else if (op.type === 'slot.move' || op.type === 'move') {
      const fromDay = op.before?.day || op.fromDay;
      const fromPeriod = Number(op.before?.period || op.fromPeriod);
      const movingSlot = grid.find(s => String(s.day) === String(fromDay) && Number(s.period) === fromPeriod);
      grid = grid.filter(s => !(String(s.day) === String(fromDay) && Number(s.period) === fromPeriod));
      if (movingSlot) {
        grid.push({
          ...movingSlot,
          day,
          period
        });
      }
    }
  }

  return grid;
}

/**
 * Evaluates proposed cell operations against the draft and institutional constraints.
 * Refuses an action ONLY IF it introduces a NEW Hard violation.
 *
 * @param {Object} draftRef - { workspaceId, draftId, classId, draft }
 * @param {Array<Object>} ops - Array of cell operations
 * @param {Object} [user] - Calling user
 * @returns {Promise<Object>} { allowed, error, code, findings, warnings, preferences }
 */
async function evaluateAction(draftRef = {}, ops = [], user = null, opts = {}) {
  if (!Array.isArray(ops) || ops.length === 0) {
    return { allowed: true, findings: [], warnings: [], preferences: [] };
  }

  const workspaceId = draftRef.workspaceId;

  // Every class the batch touches (ops carry their own classId; a single-class ref also counts)
  const classIds = [...new Set([
    ...(draftRef.classId ? [String(draftRef.classId)] : []),
    ...ops.filter(o => o && o.classId).map(o => String(o.classId))
  ])];

  // The workspace's real class drafts. The route's resolveDraftRef points at the legacy draft, so the
  // class drafts are read here by workspace.
  const workspaceDrafts = workspaceId ? await safeFind(M.WorkspaceClassDraft, { workspaceId }) : [];
  const draftOf = new Map(workspaceDrafts.map(d => [String(d.classId), d]));
  if (draftRef.draft && draftRef.classId && Array.isArray(draftRef.draft.grid) && !draftOf.has(String(draftRef.classId))) {
    draftOf.set(String(draftRef.classId), draftRef.draft); // a caller that already holds the class draft
  }

  // The first action on a class forks its draft from Production (services/draftOps.js), so a class with
  // no draft yet starts from its Production grid.
  const needProduction = classIds.filter(c => !draftOf.has(c));
  const productionOf = new Map();
  if (needProduction.length) {
    const docs = await safeFind(M.SectionTimetable, { classId: { $in: needProduction } });
    for (const d of docs) productionOf.set(String(d.classId), d);
  }

  const stamp = (cId, blocks) => blocks.map(b => ({ ...b, classId: String(b.classId || cId) }));
  const baseGridOf = cId => {
    const d = draftOf.get(cId);
    if (d && Array.isArray(d.grid)) return stamp(cId, d.grid.map(s => ({ ...(s.toObject ? s.toObject() : s) })));
    const p = productionOf.get(cId);
    return p && p.slots ? stamp(cId, TTBlocks.blocksOf(p.slots)) : [];
  };

  // Teachers and halls the batch touches
  const touchedTeachers = [];
  const touchedRooms = [];
  for (const op of ops) {
    for (const side of [op.after, op.before]) {
      if (!side) continue;
      if (side.teacherId || side.teacher) touchedTeachers.push(side.teacherId || side.teacher);
      if (side.roomId || side.hallId || side.room) touchedRooms.push(side.roomId || side.hallId || side.room);
    }
  }

  // Everything the batch could touch: its own teachers and combined groups, and what the grids already hold
  const baseAll = classIds.flatMap(baseGridOf);
  const opGroups = ops.map(o => o && o.after && o.after.combinedGroupId).filter(Boolean);
  const used = usedIn(baseAll);
  const classDocsForAdvisors = await safeFind(M.Class, { _id: { $in: classIds.filter(c => OBJECT_ID.test(c)) } });

  const context = await buildCheckContext({
    workspaceId,
    excludeClassIds: classIds,
    workspaceDrafts,
    touchedTeachers: [...touchedTeachers, ...used.teachers],
    touchedRooms,
    touchedClasses: classIds,
    touchedGroups: [...opGroups, ...used.groups],
    advisorClasses: classDocsForAdvisors
  });

  // PER-12 / PER-14: who may do this
  const denied = await permissionFindings({
    ops, baseSlots: baseAll, subjects: context.subjects, caller: opts.caller,
    workspaceDeptId: opts.workspaceDeptId || (draftRef.workspace && draftRef.workspace.deptId),
    enabledRules: context.enabledRules
  });
  if (denied.length) {
    return { allowed: false, error: denied[0].message, code: denied[0].id, findings: denied, warnings: [], preferences: [] };
  }

  // Baseline = the grids as they are; proposed = the same grids with the ops applied
  let baseSlots = [];
  let propSlots = [];
  for (const cId of classIds) {
    const base = baseGridOf(cId);
    baseSlots = baseSlots.concat(base);
    propSlots = propSlots.concat(simulateOpsOnGrid(base, ops.filter(o => String(o.classId || classIds[0]) === cId), cId));
  }

  // A teacher's load counts every class they teach, not only the ones being edited
  const evalWith = slots => TTRules.evaluate('edit', {
    ...context,
    slots,
    staffLinks: deriveStaffLinks([...slots, ...context.productionSlots], context.subjects),
    workloadSlots: [...slots, ...context.productionSlots]
  }, { enabledRules: context.enabledRules });
  const baseEval = evalWith(baseSlots);
  const propEval = evalWith(propSlots);

  // Refuse only a Hard violation the batch introduces; ones already in the draft stay editable
  const keyOf = f => `${f.id}|${f.slot?.classId || ''}|${f.slot?.day}|${f.slot?.period}|${f.message}`;
  const baseBlockKeys = new Set(baseEval.hardBlocks.map(keyOf));
  const newHardBlocks = propEval.hardBlocks.filter(f => !baseBlockKeys.has(keyOf(f)));

  if (newHardBlocks.length > 0) {
    const firstViolation = newHardBlocks[0];
    return {
      allowed: false,
      error: firstViolation.message,
      code: firstViolation.id,
      findings: newHardBlocks,
      warnings: propEval.warnings,
      preferences: propEval.preferences
    };
  }

  return {
    allowed: true,
    findings: [],
    warnings: propEval.warnings,
    preferences: propEval.preferences
  };
}

/**
 * Evaluates an entire draft for submit-readiness or full validation.
 *
 * @param {string|mongoose.Types.ObjectId} workspaceId
 * @param {string|mongoose.Types.ObjectId} classId
 * @param {'edit'|'submit'|'both'} [when]
 * @returns {Promise<Object>}
 */
async function evaluateDraft(workspaceId, classId, when = 'both', options = {}) {
  const draftDoc = await safeFindOne(M.WorkspaceClassDraft, { workspaceId, classId });
  const grid = draftDoc && Array.isArray(draftDoc.grid) ? draftDoc.grid : [];

  const workspaceDrafts = workspaceId ? await safeFind(M.WorkspaceClassDraft, { workspaceId }) : [];
  const slots = grid.map(s => ({ ...s, classId: String(s.classId || classId) }));
  const used = usedIn(slots);
  const classDoc = classId ? await safeFind(M.Class, { _id: classId }) : [];
  const context = await buildCheckContext({
    classId, workspaceId, workspaceDrafts,
    touchedTeachers: used.teachers, touchedGroups: used.groups, advisorClasses: classDoc,
    enabledRules: options && options.enabledRules ? options.enabledRules : null
  });
  return TTRules.evaluate(when, {
    ...context,
    slots,
    staffLinks: deriveStaffLinks([...slots, ...context.productionSlots], context.subjects),
    workloadSlots: [...slots, ...context.productionSlots]
  }, { ...(options || {}), enabledRules: context.enabledRules });
}

/**
 * Universal conflict check endpoint handler for POST /check-conflicts.
 *
 * @param {Object} params
 * @param {Array<Object>} params.slots
 * @param {string} [params.classId]
 * @param {string} [params.workspaceId]
 * @param {'development'|'production'} [params.env]
 * @returns {Promise<Object>}
 */
async function checkConflicts(params = {}) {
  const { slots = [], classId = null, workspaceId = null, env = 'development' } = params;
  const when = env === 'production' ? 'submit' : 'edit';

  const workspaceDrafts = workspaceId ? await safeFind(M.WorkspaceClassDraft, { workspaceId }) : [];
  const used = usedIn(slots);
  const classDoc = classId ? await safeFind(M.Class, { _id: classId }) : [];
  const context = await buildCheckContext({
    classId, workspaceId, workspaceDrafts,
    touchedTeachers: used.teachers, touchedGroups: used.groups, advisorClasses: classDoc
  });
  const result = TTRules.evaluate(when, {
    ...context,
    slots,
    staffLinks: deriveStaffLinks([...slots, ...context.productionSlots], context.subjects),
    workloadSlots: [...slots, ...context.productionSlots]
  }, { enabledRules: context.enabledRules });

  return {
    ok: result.ok,
    valid: result.ok,
    conflicts: result.hardBlocks,
    warnings: result.warnings,
    preferences: result.preferences,
    all: result.all
  };
}

module.exports = {
  deriveStaffLinks,
  permissionFindings,
  buildCheckContext,
  simulateOpsOnGrid,
  evaluateAction,
  evaluateDraft,
  checkConflicts
};
