/**
 * services/autogen/snapshot.js
 * Read-only workspace snapshot builder for AutoGen Test, Solver Worker, and Apply verification.
 * Performs ZERO database writes. Honors GEN-6 sibling Production occupancy, sibling draft override
 * within the same workspace, and D7 softOccupancy from other open workspaces.
 */
'use strict';

const M = require('../../models');
const ttAccess = require('../ttAccess');
const TTBlocks = require('../../public/js/shared/ttBlocks.shared');
const TTTime = require('../../public/js/shared/ttTime.shared');
const { computeSeniorityScore } = require('../workload');
const { isPristineDraft } = require('../pristineDraft');
const { timingSetCodeForYear } = require('../../utils/timingSet');

const WEEKDAYS_5 = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const WEEKDAYS_6 = [...WEEKDAYS_5, 'Saturday'];

async function safeFind(Model, filter = {}, projection = null) {
  if (!ttAccess.isModelQueryable(Model, 'find')) return [];
  const q = projection ? Model.find(filter, projection) : Model.find(filter);
  if (q && typeof q.lean === 'function') return await q.lean();
  return await q;
}

async function safeFindOne(Model, filter = {}) {
  if (!ttAccess.isModelQueryable(Model, 'findOne')) return null;
  const q = Model.findOne(filter);
  if (q && typeof q.lean === 'function') return await q.lean();
  return await q;
}

async function safeFindById(Model, id) {
  if (!id) return null;
  if (ttAccess.isModelQueryable(Model, 'findById')) {
    const q = Model.findById(id);
    if (q && typeof q.lean === 'function') return await q.lean();
    return await q;
  }
  if (ttAccess.isModelQueryable(Model, 'findOne')) {
    return safeFindOne(Model, { _id: id });
  }
  return null;
}

function normalizeHallType(type) {
  const t = String(type || 'Theory').trim();
  if (t.toLowerCase() === 'lab') return 'Lab';
  if (t.toLowerCase() === 'theory' || t.toLowerCase() === 'classroom') return 'Classroom';
  return t;
}

function normalizeSlot(raw, fallbackClassId = '') {
  if (!raw || !raw.day || !raw.period) return null;
  const period = Number(raw.period);
  const span = Math.max(1, Number(raw.span || raw.duration || 1) || 1);
  const hallId = raw.hallId || raw.roomId || null;
  return {
    ...raw,
    classId: String(raw.classId || fallbackClassId || ''),
    day: String(raw.day),
    period,
    span,
    subjectId: raw.subjectId ? String(raw.subjectId) : (raw.subject || ''),
    teacherId: raw.teacherId ? String(raw.teacherId) : '',
    hallId: hallId ? String(hallId) : '',
    roomId: hallId ? String(hallId) : '',
    pinned: Boolean(raw.pinned || raw.isPinned),
    isPinned: Boolean(raw.pinned || raw.isPinned),
    isLab: Boolean(raw.isLab || raw.kind === 'lab' || raw.type === 'Lab' || raw.part === 'lab')
  };
}

function extractBlocksFromSource(gridOrMap, classId) {
  if (!gridOrMap) return [];
  if (Array.isArray(gridOrMap)) {
    const blocks = TTBlocks.blocksOf(gridOrMap);
    return blocks.map(b => normalizeSlot(b, classId)).filter(Boolean);
  }
  if (typeof gridOrMap === 'object') {
    // Support both flat "Monday_1" keys and nested { Monday: { 1: {...} } } maps
    const flat = {};
    let hasNestedDay = false;
    for (const [k, v] of Object.entries(gridOrMap)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && !('period' in v) && !('subject' in v) && !('subjectId' in v)) {
        hasNestedDay = true;
        for (const [pKey, cell] of Object.entries(v)) {
          if (cell && typeof cell === 'object') {
            flat[`${k}_${pKey}`] = { day: k, period: Number(pKey), ...cell };
          }
        }
      } else {
        flat[k] = v;
      }
    }
    const blocks = TTBlocks.blocksOf(hasNestedDay ? flat : gridOrMap);
    return blocks.map(b => normalizeSlot(b, classId)).filter(Boolean);
  }
  return [];
}

function maxPeriodForTimingSet(timingSetCode) {
  const ts = TTTime.TIMING_SETS && TTTime.TIMING_SETS[timingSetCode];
  if (ts && Array.isArray(ts.periods) && ts.periods.length) {
    return Math.max(...ts.periods.map(p => Number(p.number || p.periodNumber || 0) || 0)) || TTBlocks.DEFAULT_MAX_PERIOD || 9;
  }
  return TTBlocks.DEFAULT_MAX_PERIOD || 9;
}

function buildWorkloadPolicyMap(policiesDocs, responsibilitiesDocs) {
  const policyMap = {};
  for (const pol of policiesDocs || []) {
    if (!Array.isArray(pol.designationRules)) continue;
    for (const r of pol.designationRules) {
      if (!r || !r.designation) continue;
      const entry = {
        weeklyMin: Number(r.minPerWeek) || 12,
        weeklyMax: Number(r.maxPerWeek) || 24,
        perDay: Number(r.maxPerDay) || 6,
        inARow: Number(r.maxInRow) || 3,
        floor: Number(r.floorLoad) || 8
      };
      policyMap[r.designation.trim().toLowerCase()] = entry;
      policyMap[r.designation] = entry;
    }
  }
  const respLoadByTeacher = {};
  for (const resp of responsibilitiesDocs || []) {
    const hrs = Number(resp.workloadPeriodsPerWeek) || 0;
    for (const tid of resp.assignedTeachers || []) {
      const k = String(tid);
      respLoadByTeacher[k] = (respLoadByTeacher[k] || 0) + hrs;
    }
  }
  return { workloadPolicy: policyMap, responsibilityLoadByTeacher: respLoadByTeacher };
}

function buildSubjectEntry(subj, overrides = {}) {
  const id = String(subj._id || subj.id);
  const isLab = subj.type === 'Lab';
  const isBlend = Boolean(subj.isBlend);
  const extractedShort = subj.subjectCode
    ? (String(subj.subjectCode).includes('-') ? String(subj.subjectCode).replace(/^[^-]+-/, '') : String(subj.subjectCode))
    : '';
  return {
    id,
    _id: id,
    name: subj.name || subj.shortForm || extractedShort || subj.code || id,
    code: subj.shortForm || subj.shortName || extractedShort || subj.courseCode || subj.code || subj.name || id,
    courseCode: subj.courseCode || subj.code || '',
    departmentId: subj.deptId ? String(subj.deptId) : String(subj.departmentId || ''),
    deptId: subj.deptId ? String(subj.deptId) : '',
    type: subj.type || (isLab ? 'Lab' : 'Theory'),
    isBlend,
    blendTheorySlots: Number(overrides.blendTheorySlots ?? subj.blendTheorySlots) || 0,
    blendLabSlots: Number(overrides.blendLabSlots ?? subj.blendLabSlots) || 0,
    blockLength: Number(overrides.blockLength ?? subj.blockLength) || (isLab ? 3 : 1),
    slotsMin: Number(overrides.slotsMin ?? subj.slotsMin ?? (isLab ? 3 : 3)),
    slotsTarget: Number(overrides.slotsTarget ?? subj.slotsTarget ?? (isLab ? 3 : 5)),
    slotsMax: Number(overrides.slotsMax ?? subj.slotsMax ?? (isLab ? 3 : 6)),
    category: subj.category || 'easy'
  };
}

/**
 * Resolves per-class subjects, staff links, and D6 subject-set confirmation status cleanly.
 */
function resolveClassCurriculum(cls, context) {
  const cid = String(cls._id || cls.id);
  const { subjectById, allSubjects, assignmentsByClass, classSubjectSetByClass, confirmationsByClass, semesterSubjectSets } = context;

  const css = classSubjectSetByClass.get(cid);
  const classAssignments = assignmentsByClass.get(cid) || [];
  const classSubjectsMap = new Map();
  const classStaffLinks = [];

  if (css && Array.isArray(css.items) && css.items.length) {
    for (const item of css.items) {
      const sid = String(item.subjectId || '');
      const base = subjectById.get(sid);
      if (!base) continue;
      classSubjectsMap.set(sid, buildSubjectEntry(base, {
        slotsTarget: item.periodsPerWeek || base.slotsTarget,
        slotsMin: Math.min(base.slotsMin, item.periodsPerWeek || base.slotsTarget),
        slotsMax: Math.max(base.slotsMax, item.periodsPerWeek || base.slotsTarget)
      }));
      if (item.teacherId) {
        classStaffLinks.push({
          classId: cid,
          subjectId: sid,
          part: item.part || (item.isLab ? 'lab' : 'theory'),
          teacherId: String(item.teacherId),
          roomId: item.roomId ? String(item.roomId) : ''
        });
      }
    }
  } else {
    const matchingSemSet = (semesterSubjectSets || []).find(s =>
      String(s.deptId) === String(cls.deptId || cls.departmentId || '')
      && (!s.batch || s.batch === cls.batch)
      && (!s.year || s.year === cls.year)
      && (!s.semester || s.semester === cls.sem)
    );
    if (matchingSemSet && Array.isArray(matchingSemSet.subjects)) {
      const overrideBySubj = new Map((matchingSemSet.perClassOverrides || [])
        .filter(o => String(o.classId) === cid)
        .map(o => [String(o.subjectId), o]));
      for (const entry of matchingSemSet.subjects) {
        const sid = String(entry.subjectId);
        const base = subjectById.get(sid);
        if (!base) continue;
        const ov = overrideBySubj.get(sid) || {};
        classSubjectsMap.set(sid, buildSubjectEntry(base, {
          slotsMin: ov.slotsMin ?? entry.slotsMin,
          slotsTarget: ov.slotsTarget ?? entry.slotsTarget,
          slotsMax: ov.slotsMax ?? entry.slotsMax,
          blockLength: entry.blockLength,
          blendTheorySlots: entry.blendTheorySlots,
          blendLabSlots: entry.blendLabSlots
        }));
      }
    }
    for (const asgn of classAssignments) {
      const sid = String(asgn.subjectId || '');
      const base = subjectById.get(sid);
      if (base && !classSubjectsMap.has(sid)) {
        classSubjectsMap.set(sid, buildSubjectEntry(base, {
          slotsTarget: asgn.periodsPerWeek || base.slotsTarget,
          slotsMin: Math.min(base.slotsMin, asgn.periodsPerWeek || base.slotsTarget),
          slotsMax: Math.max(base.slotsMax, asgn.periodsPerWeek || base.slotsTarget)
        }));
      }
      if (asgn.teacherId && sid) {
        classStaffLinks.push({
          classId: cid,
          subjectId: sid,
          part: asgn.isLab ? 'lab' : 'theory',
          teacherId: String(asgn.teacherId),
          roomId: asgn.roomId ? String(asgn.roomId) : ''
        });
      }
    }
    if (classSubjectsMap.size === 0 && !matchingSemSet) {
      // Fallback: dept subjects only when neither assignments nor subject sets exist
      for (const s of allSubjects) {
        if (String(s.deptId || '') === String(cls.deptId || cls.departmentId || '')) {
          classSubjectsMap.set(String(s._id), buildSubjectEntry(s));
        }
      }
    }
  }

  const now = Date.now();
  const hasConfirm = Boolean(confirmationsByClass.get(cid)?.some(c => !c.expiresAt || new Date(c.expiresAt).getTime() > now));
  const semApproved = Boolean((semesterSubjectSets || []).some(s =>
    String(s.deptId) === String(cls.deptId || '') && (s.status === 'HOD_Approved' || s.status === 'Locked')
  ));

  return {
    subjects: [...classSubjectsMap.values()],
    staffLinks: classStaffLinks,
    subjectSetConfirmed: hasConfirm || semApproved
  };
}

/**
 * Builds a complete, pure JSON-serializable read-only snapshot of a workspace for Test/Solver/Apply.
 * Performs zero database mutations.
 */
async function buildWorkspaceSnapshot(params = {}) {
  const {
    workspaceId,
    scope = 'batch',
    targetClassId = null,
    saturdayMode = 'Mode 1'
  } = params;

  const workspace = await safeFindById(M.TimetableWorkspace, workspaceId);
  if (!workspace) {
    const err = new Error('Timetable workspace not found');
    err.status = 404;
    err.code = 'WORKSPACE_NOT_FOUND';
    throw err;
  }

  const wsIdStr = String(workspace._id);
  const deptIdStr = String(workspace.deptId || '');

  const [
    deptDoc,
    allClassesDocs,
    allSubjectsDocs,
    allRoomsDocs,
    allTeachersDocs,
    assignmentsDocs,
    policiesDocs,
    responsibilitiesDocs,
    availDocs,
    allProdDocs,
    otherWorkspacesDocs,
    classSubjectSetsDocs,
    confirmationsDocs,
    semSetsDocs
  ] = await Promise.all([
    safeFindOne(M.Department, { _id: workspace.deptId }),
    safeFind(M.Class),
    safeFind(M.Subject),
    safeFind(M.Room),
    safeFind(M.Teacher),
    safeFind(M.Assignment),
    safeFind(M.WorkloadPolicy),
    safeFind(M.Responsibility),
    safeFind(M.TeacherAvailability),
    safeFind(M.SectionTimetable),
    safeFind(M.TimetableWorkspace, { status: 'open', isAutogenOnly: { $ne: true }, _id: { $ne: workspace._id } }),
    safeFind(M.ClassSubjectSet),
    safeFind(M.SubjectSetConfirmation),
    safeFind(M.SemesterSubjectSet)
  ]);

  const otherOpenWsIds = otherWorkspacesDocs
    .filter(w => w && String(w._id) !== wsIdStr && w.status !== 'archived' && !w.isAutogenOnly)
    .map(w => w._id);
  const otherWsById = new Map(otherWorkspacesDocs.map(w => [String(w._id), w]));

  const allDraftDocs = await safeFind(M.WorkspaceClassDraft, {
    workspaceId: { $in: [workspace._id, ...otherOpenWsIds] }
  });
  const currentWsDrafts = allDraftDocs.filter(d => String(d.workspaceId) === wsIdStr);
  const otherWsDrafts = allDraftDocs.filter(d => String(d.workspaceId) !== wsIdStr && otherWsById.has(String(d.workspaceId)));

  const wsClassIdSet = new Set((workspace.classIds || []).map(String));
  const workspaceClasses = allClassesDocs.filter(c => {
    const cid = String(c._id);
    if (wsClassIdSet.size > 0) return wsClassIdSet.has(cid);
    return String(c.deptId || '') === deptIdStr;
  });

  let targetClassDocs = workspaceClasses;
  if (scope === 'single_class') {
    const tId = String(targetClassId || '');
    const match = workspaceClasses.find(c => String(c._id) === tId);
    if (!match) {
      const err = new Error('Target class does not belong to this workspace');
      err.status = 400;
      err.code = 'INVALID_TARGET_CLASS';
      throw err;
    }
    targetClassDocs = [match];
  }

  const targetClassIds = targetClassDocs.map(c => String(c._id));
  const targetClassIdSet = new Set(targetClassIds);

  const draftByClassId = new Map(currentWsDrafts.map(d => [String(d.classId), d]));
  const prodByClassId = new Map(allProdDocs.map(p => [String(p.classId), p]));
  const subjectById = new Map(allSubjectsDocs.map(s => [String(s._id), s]));
  const assignmentsByClass = new Map();
  for (const a of assignmentsDocs) {
    const k = String(a.classId || '');
    if (!assignmentsByClass.has(k)) assignmentsByClass.set(k, []);
    assignmentsByClass.get(k).push(a);
  }
  const classSubjectSetByClass = new Map(classSubjectSetsDocs.map(cs => [String(cs.classId), cs]));
  const confirmationsByClass = new Map();
  for (const cf of confirmationsDocs) {
    const k = String(cf.classId);
    if (!confirmationsByClass.has(k)) confirmationsByClass.set(k, []);
    confirmationsByClass.get(k).push(cf);
  }

  // Advisor map from Class docs (primary & secondary)
  const advisorMap = new Map();
  for (const c of allClassesDocs) {
    if (c.advisorTeacherId) advisorMap.set(String(c.advisorTeacherId), String(c._id));
  }

  const { workloadPolicy, responsibilityLoadByTeacher } = buildWorkloadPolicyMap(policiesDocs, responsibilitiesDocs);
  const availByTeacher = new Map(availDocs.map(a => [String(a.teacherId), a]));

  const teacherSeniority = {};
  const teachers = allTeachersDocs.map(t => {
    const id = String(t._id);
    teacherSeniority[id] = computeSeniorityScore(t.joiningDate, t.designation);
    const avail = availByTeacher.get(id);
    return {
      ...t,
      id,
      _id: id,
      name: t.fullName || t.name || id,
      departmentId: t.deptId ? String(t.deptId) : '',
      isAdvisorOf: advisorMap.get(id) || t.isAdvisorOf || null,
      unavailableSlots: (avail && Array.isArray(avail.unavailable) ? avail.unavailable : t.unavailableSlots) || [],
      preferredSlots: (avail && Array.isArray(avail.preferred) ? avail.preferred : []) || [],
      responsibilityLoad: responsibilityLoadByTeacher[id] || 0
    };
  });

  const classes = allClassesDocs.map(c => {
    const id = String(c._id);
    const tsCode = c.timingSetCode || timingSetCodeForYear(c.year) || 'SET_1';
    return {
      ...c,
      id,
      _id: id,
      name: c.name || id,
      departmentId: c.deptId ? String(c.deptId) : '',
      timingSetCode: tsCode,
      roomId: c.roomId ? String(c.roomId) : '',
      hallId: c.roomId ? String(c.roomId) : ''
    };
  });

  const halls = allRoomsDocs.map(r => {
    const id = String(r._id);
    return {
      ...r,
      id,
      _id: id,
      name: r.hallNo || r.name || id,
      hallNo: r.hallNo || r.name || id,
      type: normalizeHallType(r.type),
      rawType: r.type || 'Theory',
      departmentId: r.deptId ? String(r.deptId) : '',
      buildingId: r.buildingId ? String(r.buildingId) : '',
      status: r.status || 'Available'
    };
  });

  // GEN-6 + sibling draft override for non-target classes in SAME workspace
  const productionSlots = [];
  const overriddenClassIds = new Set();

  for (const dd of currentWsDrafts) {
    const cid = String(dd.classId);
    if (targetClassIdSet.has(cid) || isPristineDraft(dd)) continue;
    overriddenClassIds.add(cid);
    const clsName = dd.className || 'Draft';
    for (const b of extractBlocksFromSource(dd.grid, cid)) {
      productionSlots.push({ ...b, classId: cid, className: clsName });
    }
  }

  for (const prodDoc of allProdDocs) {
    const cid = String(prodDoc.classId);
    if (targetClassIdSet.has(cid) || overriddenClassIds.has(cid)) continue;
    const clsName = prodDoc.className || 'Production';
    for (const b of extractBlocksFromSource(prodDoc.slots, cid)) {
      productionSlots.push({ ...b, classId: cid, className: clsName });
    }
  }

  // D7 softOccupancy (ENV-10) from other open workspaces' drafts
  const draftSlots = [];
  for (const od of otherWsDrafts) {
    const cid = String(od.classId);
    if (targetClassIdSet.has(cid)) continue; // another draft of a class this run builds
    const wsMeta = otherWsById.get(String(od.workspaceId));
    for (const b of extractBlocksFromSource(od.grid, cid)) {
      draftSlots.push({
        ...b,
        classId: cid,
        className: od.className || 'Other Draft',
        departmentId: wsMeta?.deptId ? String(wsMeta.deptId) : '',
        deptName: wsMeta?.deptName || ''
      });
    }
  }

  // Per-target-class curriculum + draftGrid + prodGrid + optimistic baseVersions
  const classConfigs = {};
  const baseVersions = [];
  const allTargetStaffLinks = [];
  const allTargetSubjectsMap = new Map();
  let allSubjectSetsConfirmed = true;

  for (const cls of targetClassDocs) {
    const cid = String(cls._id);
    const tsCode = cls.timingSetCode || timingSetCodeForYear(cls.year) || 'SET_1';
    const workingDays = saturdayMode === 'separate' ? WEEKDAYS_6 : WEEKDAYS_5;
    const maxPeriod = maxPeriodForTimingSet(tsCode);
    const draftDoc = draftByClassId.get(cid);
    const prodDoc = prodByClassId.get(cid);
    const draftGrid = draftDoc
      ? extractBlocksFromSource(draftDoc.grid, cid)
      : extractBlocksFromSource(prodDoc?.slots, cid);
    const prodGrid = extractBlocksFromSource(prodDoc?.slots, cid);

    const curr = resolveClassCurriculum(cls, {
      subjectById,
      allSubjects: allSubjectsDocs,
      assignmentsByClass,
      classSubjectSetByClass,
      confirmationsByClass,
      semesterSubjectSets: semSetsDocs
    });

    if (!curr.subjectSetConfirmed) allSubjectSetsConfirmed = false;
    curr.subjects.forEach(s => allTargetSubjectsMap.set(s.id, s));
    allTargetStaffLinks.push(...curr.staffLinks);

    classConfigs[cid] = {
      classId: cid,
      className: cls.name || cid,
      batch: cls.batch || '',
      timingSetCode: tsCode,
      workingDays,
      maxPeriod,
      subjectSetConfirmed: curr.subjectSetConfirmed,
      subjects: curr.subjects,
      staffLinks: curr.staffLinks,
      draftGrid,
      prodGrid
    };

    baseVersions.push({
      classId: cid,
      className: cls.name || cid,
      draftRevision: Number(draftDoc?.revision || 0),
      prodHeadTrackId: String(prodDoc?.headTrackId || '')
    });
  }

  // Combined groups relevant to target classes
  const combinedGroups = [];
  for (const s of semSetsDocs || []) {
    for (const g of s.combinedGroups || []) {
      const cids = (g.classIds || []).map(String);
      if (cids.some(cid => targetClassIdSet.has(cid))) {
        combinedGroups.push({
          subjectId: String(g.subjectId),
          subjectName: g.subjectName || '',
          classIds: cids
        });
      }
    }
  }

  return {
    workspaceId: wsIdStr,
    workspaceTrackId: workspace.trackId || '',
    workspaceName: workspace.name || '',
    deptId: deptIdStr,
    deptName: workspace.deptName || deptDoc?.name || '',
    batch: workspace.academicYear || targetClassDocs[0]?.batch || '',
    scope,
    targetClassId: scope === 'single_class' ? String(targetClassId) : null,
    targetClassIds,
    saturdayMode,
    subjectSetConfirmed: allSubjectSetsConfirmed,
    classes,
    subjects: [...allTargetSubjectsMap.values()],
    halls,
    teachers,
    teacherSeniority,
    workloadPolicy,
    staffLinks: allTargetStaffLinks,
    combinedGroups,
    productionSlots,
    draftSlots,
    classConfigs,
    baseVersions
  };
}

module.exports = {
  buildWorkspaceSnapshot,
  extractBlocksFromSource,
  normalizeSlot,
  buildSubjectEntry
};
