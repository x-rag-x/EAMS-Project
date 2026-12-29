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
const { targetOf, timetablesOn, isSetOf } = require('../terms/target');
const { normalizeYearRange } = require('../../utils/yearFormat');
const ttRulebook = require('../ttRulebook');
const timingSetsService = require('../timingSets.service');
const { WEEKDAYS, spanOf, roomIdOf, makeError, pushTo } = require('./slotKit');

const WEEKDAYS_6 = [...WEEKDAYS, 'Saturday'];

const leanOf = (query) => (query && typeof query.lean === 'function' ? query.lean() : query);

async function safeFind(Model, filter = {}) {
  return ttAccess.isModelQueryable(Model, 'find') ? leanOf(Model.find(filter)) : [];
}

async function safeFindOne(Model, filter = {}) {
  return ttAccess.isModelQueryable(Model, 'findOne') ? leanOf(Model.findOne(filter)) : null;
}

async function findWorkspace(id) {
  const Model = M.TimetableWorkspace;
  let doc = null;
  if (id) doc = await (ttAccess.isModelQueryable(Model, 'findById') ? leanOf(Model.findById(id)) : safeFindOne(Model, { _id: id }));
  if (!doc) throw makeError(404, 'WORKSPACE_NOT_FOUND', 'Timetable workspace not found');
  return doc;
}

const idMap = (docs, field = '_id') => new Map((docs || []).map(d => [String(d[field]), d]));

function groupBy(docs, field) {
  const groups = new Map();
  for (const doc of docs) pushTo(groups, String(doc[field] || ''), doc);
  return groups;
}

function normalizeHallType(type) {
  const t = String(type || 'Theory').trim();
  if (t.toLowerCase() === 'lab') return 'Lab';
  if (t.toLowerCase() === 'theory' || t.toLowerCase() === 'classroom') return 'Classroom';
  return t;
}

const ROMAN_TOKENS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
function normalizeRomanToken(val, stripWordsRegex) {
  const raw = String(val || '').replace(stripWordsRegex, ' ').trim().toUpperCase();
  if (!raw) return '';
  const numMatch = raw.match(/\b(10|[1-9])\b/);
  if (numMatch) return ROMAN_TOKENS[Number(numMatch[1]) - 1] || raw;
  const romanMatch = raw.match(/\b(VIII|VII|III|IV|IX|VI|II|I|V|X)\b/);
  return romanMatch ? romanMatch[1] : raw;
}

function normalizeYearToken(val) {
  return normalizeRomanToken(val, /\b(year|yr|st|nd|rd|th)\b/gi);
}

function normalizeSemesterToken(val) {
  return normalizeRomanToken(val, /\b(semester|sem|st|nd|rd|th)\b/gi);
}

function normalizeBatchRange(val) {
  const cleaned = String(val || '').replace(/[\u2012\u2013\u2014\u2015]/g, '-').trim();
  return normalizeYearRange(cleaned);
}

const SEM_TO_YEAR_TOKEN = {
  I: 'I', II: 'I',
  III: 'II', IV: 'II',
  V: 'III', VI: 'III',
  VII: 'IV', VIII: 'IV'
};

function inferYearFromSemester(semVal) {
  const s = normalizeSemesterToken(semVal);
  return SEM_TO_YEAR_TOKEN[s] || '';
}

function resolveCanonicalTimingSetCode(cls, { batchYearMap, semSetsDocs = [] } = {}) {
  const explicitYear = cls?.year || '';
  const clsBatch = normalizeBatchRange(cls?.batch);
  const clsDept = String(cls?.deptId || cls?.departmentId || '');
  const batchYear = clsBatch && batchYearMap ? (batchYearMap.get(`${clsDept}|${clsBatch}`) || batchYearMap.get(clsBatch) || '') : '';
  let semSetYear = '';
  if (!explicitYear && !batchYear && clsBatch && semSetsDocs.length) {
    const matched = semSetsDocs.find(s =>
      (!s.deptId || !clsDept || String(s.deptId) === clsDept)
      && s.batch && normalizeBatchRange(s.batch) === clsBatch && s.year
    );
    if (matched) semSetYear = matched.year;
  }
  const semDerivedYear = inferYearFromSemester(cls?.sem || cls?.semester);
  const resolvedYear = explicitYear || batchYear || semSetYear || semDerivedYear || '';
  const byYear = timingSetCodeForYear(resolvedYear);
  const rawExplicit = cls?.timingSetCode || cls?.timingSet || '';
  return {
    timingSetCode: byYear || rawExplicit || 'SET_1',
    resolvedYear
  };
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

function buildWorkloadPolicyMap(policiesDocs, responsibilitiesDocs, deptId = '') {
  const policyMap = {};
  const targetDept = String(deptId || '');
  const orderedPolicies = [...(policiesDocs || [])].sort((a, b) => {
    const aMatch = targetDept && String(a?.deptId || '') === targetDept ? 1 : 0;
    const bMatch = targetDept && String(b?.deptId || '') === targetDept ? 1 : 0;
    return aMatch - bMatch; // Matching dept runs last so it cleanly overrides generic/other policies
  });
  for (const pol of orderedPolicies) {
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
  const responsibilitiesByTeacher = {};
  for (const resp of responsibilitiesDocs || []) {
    const hrs = Number(resp.workloadPeriodsPerWeek) || 0;
    for (const tid of resp.assignedTeachers || []) {
      const k = String(tid);
      respLoadByTeacher[k] = (respLoadByTeacher[k] || 0) + hrs;
      if (!responsibilitiesByTeacher[k]) responsibilitiesByTeacher[k] = [];
      responsibilitiesByTeacher[k].push({
        _id: resp._id,
        name: resp.name || '',
        workloadPeriodsPerWeek: hrs
      });
    }
  }
  return { workloadPolicy: policyMap, responsibilityLoadByTeacher: respLoadByTeacher, responsibilitiesByTeacher };
}

function buildSubjectEntry(subj, overrides = {}) {
  const id = String(subj._id || subj.id);
  const isLab = subj.type === 'Lab';
  const isBlend = overrides.isBlend !== undefined ? Boolean(overrides.isBlend) : Boolean(subj.isBlend);
  const effectiveDeptId = overrides.teachingDeptId
    ? String(overrides.teachingDeptId)
    : (subj.deptId ? String(subj.deptId) : String(subj.departmentId || ''));
  const extractedShort = subj.subjectCode
    ? (String(subj.subjectCode).includes('-') ? String(subj.subjectCode).replace(/^[^-]+-/, '') : String(subj.subjectCode))
    : '';
  const shortForm = String(subj.shortForm || subj.shortName || extractedShort || '').trim();
  const shortLabel = shortForm || String(subj.courseCode || subj.code || subj.name || id).trim();
  return {
    id,
    _id: id,
    name: subj.name || shortLabel || id,
    shortForm: shortLabel,
    shortName: String(subj.shortName || subj.shortForm || shortLabel).trim(),
    code: shortLabel,
    courseCode: subj.courseCode || subj.code || '',
    departmentId: effectiveDeptId,
    deptId: effectiveDeptId,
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
  const addLink = (subjectId, part, { teacherId, roomId }) => classStaffLinks.push({
    classId: cid, subjectId, part, teacherId: String(teacherId), roomId: roomId ? String(roomId) : ''
  });
  // A class's own weekly periods become the target and stretch the subject's limits to fit
  const withPeriods = (base, periodsPerWeek) => {
    const target = periodsPerWeek || base.slotsTarget;
    return buildSubjectEntry(base, { slotsTarget: target, slotsMin: Math.min(base.slotsMin, target), slotsMax: Math.max(base.slotsMax, target) });
  };

  const clsDept = String(cls.deptId || cls.departmentId || '');
  const clsBatch = normalizeBatchRange(cls.batch);
  const clsYear = normalizeYearToken(cls.year);
  const clsSem = normalizeSemesterToken(cls.sem || cls.semester);
  const isLinked = (s) => Array.isArray(s.classIds) && s.classIds.some(id => String(id) === cid);
  const rankOf = (s) => (s.status === 'Locked' ? 3 : (s.status === 'HOD_Approved' ? 2 : 1));
  const semSetsForClass = (semesterSubjectSets || []).filter(s => isLinked(s) || !(
    (s.deptId && clsDept && String(s.deptId) !== clsDept)
    || (s.batch && clsBatch && normalizeBatchRange(s.batch) !== clsBatch)
    || (s.year && clsYear && normalizeYearToken(s.year) !== clsYear)
    || (s.semester && clsSem && normalizeSemesterToken(s.semester) !== clsSem)
  )).sort((a, b) => (isLinked(b) - isLinked(a)) || (rankOf(b) - rankOf(a)));
  const matchingSemSet = semSetsForClass[0] || null;

  if (css && Array.isArray(css.items) && css.items.length) {
    for (const item of css.items) {
      const sid = String(item.subjectId || '');
      const base = subjectById.get(sid);
      if (!base) continue;
      classSubjectsMap.set(sid, withPeriods(base, item.periodsPerWeek));
      if (item.teacherId) addLink(sid, item.part || (item.isLab ? 'lab' : 'theory'), item);
    }
  } else {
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
          isBlend: entry.isBlend,
          blendTheorySlots: entry.blendTheorySlots,
          blendLabSlots: entry.blendLabSlots,
          teachingDeptId: entry.teachingDeptId
        }));
      }
    }
    for (const asgn of classAssignments) {
      const sid = String(asgn.subjectId || '');
      const base = subjectById.get(sid);
      if (base && !classSubjectsMap.has(sid)) classSubjectsMap.set(sid, withPeriods(base, asgn.periodsPerWeek));
      if (asgn.teacherId && sid) addLink(sid, asgn.isLab ? 'lab' : 'theory', asgn);
    }
    if (classSubjectsMap.size === 0 && !matchingSemSet && !context.setOnly) {
      // Fallback: dept subjects only when neither assignments nor subject sets exist
      for (const s of allSubjects) {
        if (String(s.deptId || '') === clsDept) {
          classSubjectsMap.set(String(s._id), buildSubjectEntry(s));
        }
      }
    }
  }

  const now = Date.now();
  const hasConfirm = Boolean(confirmationsByClass.get(cid)?.some(c => !c.expiresAt || new Date(c.expiresAt).getTime() > now));
  const semApproved = Boolean(matchingSemSet && (matchingSemSet.status === 'HOD_Approved' || matchingSemSet.status === 'Locked'));

  return {
    subjects: [...classSubjectsMap.values()],
    staffLinks: classStaffLinks,
    subjectSetConfirmed: hasConfirm || semApproved,
    subjectSetTrackId: (matchingSemSet && matchingSemSet.trackId) || (css && css.trackId) || ''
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
    targetClassIds: explicitTargetClassIds = null,
    referenceClassIds: explicitReferenceClassIds = null,
    saturdayMode = 'Mode 1',
    draftStaffLinks = null
  } = params;
  const enabledRules = params.enabledRules || await ttRulebook.getEnabledRulesMap();
  const timingSets = Array.isArray(params.timingSets) && params.timingSets.length
    ? TTTime.applyTimingSets(params.timingSets)
    : await timingSetsService.getTimingSets();
  const gen6Enabled = ttRulebook.isEnabledInMap(enabledRules, 'GEN-6');
  const env10Enabled = ttRulebook.isEnabledInMap(enabledRules, 'ENV-10');

  const workspace = await findWorkspace(workspaceId);

  const wsIdStr = String(workspace._id);
  const deptIdStr = String(workspace.deptId || '');

  const [
    deptDoc,
    liveClasses,
    allSubjectsDocs,
    allRoomsDocs,
    allBuildingsDocs,
    allTeachersDocs,
    allAssignments,
    policiesDocs,
    responsibilitiesDocs,
    availDocs,
    liveProduction,
    otherWorkspacesDocs,
    allClassSets,
    allConfirmations,
    allSemSets,
    studentCountsRaw,
    target,
    termDocs
  ] = await Promise.all([
    safeFindOne(M.Department, { _id: workspace.deptId }),
    safeFind(M.Class),
    safeFind(M.Subject),
    safeFind(M.Room),
    safeFind(M.Building),
    safeFind(M.Teacher),
    safeFind(M.Assignment, { endedAt: null }),
    safeFind(M.WorkloadPolicy),
    safeFind(M.Responsibility),
    safeFind(M.TeacherAvailability),
    safeFind(M.SectionTimetable),
    safeFind(M.TimetableWorkspace, { status: 'open', isAutogenOnly: { $ne: true }, _id: { $ne: workspace._id } }),
    safeFind(M.ClassSubjectSet),
    safeFind(M.SubjectSetConfirmation),
    safeFind(M.SemesterSubjectSet),
    (M.Student && typeof M.Student.aggregate === 'function')
      ? M.Student.aggregate([
          { $match: { status: { $ne: 'archived' } } },
          { $group: { _id: '$classId', count: { $sum: 1 } } }
        ]).catch(() => [])
      : Promise.resolve([]),
    targetOf(workspace),
    safeFind(M.Term)
  ]);

  const inWorkspace = c => {
    const cid = String(c._id);
    const listed = (workspace.classIds || []).some(id => String(id) === cid);
    // A workspace of a coming semester holds only the classes it was made for
    return target ? listed : (listed || Boolean(deptIdStr && String(c.deptId || '') === deptIdStr));
  };
  let allClassesDocs = liveClasses;
  let allProdDocs = liveProduction;
  let assignmentsDocs = allAssignments;
  let classSubjectSetsDocs = allClassSets;
  let semSetsDocs = allSemSets;
  let confirmationsDocs = allConfirmations;
  if (target) {
    const wanted = new Set((Array.isArray(explicitTargetClassIds) && explicitTargetClassIds.length ? explicitTargetClassIds : targetClassId ? [targetClassId] : workspace.classIds || []).map(String));
    const then = await timetablesOn(target.dateFor(liveClasses.filter(c => wanted.has(String(c._id)))), { classes: liveClasses, prodDocs: liveProduction, workspaceId: workspace._id });
    const own = new Set(liveClasses.filter(inWorkspace).map(c => String(c._id)));
    allClassesDocs = then.classes.map((c, i) => (own.has(String(c._id)) ? target.asTarget(liveClasses[i]) : c));
    allProdDocs = then.prodDocs;
    // The subjects and teachers a class has now are those of its old semester: only the set of the new one counts
    const termIds = new Set(target.terms.map(t => t.trackId));
    assignmentsDocs = allAssignments.filter(a => termIds.has(a.termId));
    classSubjectSetsDocs = allClassSets.filter(s => !own.has(String(s.classId)));
    semSetsDocs = allSemSets.filter(s => target.terms.some(t => isSetOf(s, t)));
    confirmationsDocs = [];
  } else if (termDocs.length) {
    // The set prepared for a coming semester is not the one of today
    const coming = termDocs.filter(t => ['planned', 'scheduled'].includes(t.status));
    semSetsDocs = allSemSets.filter(s => !coming.some(t => isSetOf(s, t)));
  }

  const studentCountByClassId = new Map();
  for (const row of Array.isArray(studentCountsRaw) ? studentCountsRaw : []) {
    if (row && row._id) studentCountByClassId.set(String(row._id), Number(row.count) || 0);
  }
  const buildingById = idMap(allBuildingsDocs);

  const otherOpenWsIds = otherWorkspacesDocs
    .filter(w => w && String(w._id) !== wsIdStr && w.status !== 'archived' && !w.isAutogenOnly)
    .map(w => w._id);
  const otherWsById = idMap(otherWorkspacesDocs);

  const allDraftDocs = await safeFind(M.WorkspaceClassDraft, {
    workspaceId: { $in: [workspace._id, ...otherOpenWsIds] }
  });
  const currentWsDrafts = allDraftDocs.filter(d => String(d.workspaceId) === wsIdStr);
  // Drafts of the running and of a coming semester never run on the same day
  const otherWsDrafts = allDraftDocs.filter(d => String(d.workspaceId) !== wsIdStr && otherWsById.has(String(d.workspaceId)) && Boolean(d.termId) === Boolean(target));

  const workspaceClasses = allClassesDocs.filter(inWorkspace);

  let targetClassDocs = workspaceClasses;
  if (Array.isArray(explicitTargetClassIds) && explicitTargetClassIds.length > 0) {
    const wanted = new Set(explicitTargetClassIds.map(String));
    targetClassDocs = workspaceClasses.filter(c => wanted.has(String(c._id)));
    if (!targetClassDocs.length) throw makeError(400, 'INVALID_TARGET_CLASS', 'Selected target classes do not belong to this workspace');
  } else if (scope === 'single_class') {
    const match = workspaceClasses.find(c => String(c._id) === String(targetClassId || ''));
    if (!match) throw makeError(400, 'INVALID_TARGET_CLASS', 'Target class does not belong to this workspace');
    targetClassDocs = [match];
  }

  const targetClassIds = targetClassDocs.map(c => String(c._id));
  const targetClassIdSet = new Set(targetClassIds);

  const draftByClassId = idMap(currentWsDrafts, 'classId');
  const prodByClassId = idMap(allProdDocs, 'classId');
  const subjectById = idMap(allSubjectsDocs);
  const assignmentsByClass = groupBy(assignmentsDocs, 'classId');
  const classSubjectSetByClass = idMap(classSubjectSetsDocs, 'classId');
  const confirmationsByClass = groupBy(confirmationsDocs, 'classId');

  // Advisor map from Class docs (primary & secondary)
  const advisorMap = new Map();
  for (const c of allClassesDocs) {
    if (c.advisorTeacherId) advisorMap.set(String(c.advisorTeacherId), String(c._id));
  }

  const { workloadPolicy, responsibilityLoadByTeacher, responsibilitiesByTeacher } = buildWorkloadPolicyMap(policiesDocs, responsibilitiesDocs, deptIdStr);
  const availByTeacher = idMap(availDocs, 'teacherId');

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
      // The teacher's own requests keep their approval; slots set by a coordinator stay a soft warning (STF-12)
      unavailableSlots: [
        ...(Array.isArray(t.unavailableSlots) ? t.unavailableSlots : []),
        ...(avail && Array.isArray(avail.unavailable) ? avail.unavailable : [])
      ],
      preferredSlots: (avail && Array.isArray(avail.preferred) ? avail.preferred : []) || [],
      responsibilityLoad: responsibilityLoadByTeacher[id] || 0,
      responsibilities: responsibilitiesByTeacher[id] || []
    };
  });

  const roomIdByHallNo = new Map();
  for (const r of allRoomsDocs) {
    const rid = String(r._id);
    for (const label of [r.hallNo, r.name]) {
      const norm = String(label || '').trim().toLowerCase();
      if (norm && !roomIdByHallNo.has(norm)) roomIdByHallNo.set(norm, rid);
    }
  }

  const batchYearMap = new Map();
  for (const c of allClassesDocs) {
    const b = normalizeBatchRange(c.batch);
    if (b && c.year) {
      const d = String(c.deptId || '');
      if (d && !batchYearMap.has(`${d}|${b}`)) batchYearMap.set(`${d}|${b}`, c.year);
      if (!batchYearMap.has(b)) batchYearMap.set(b, c.year);
    }
  }

  const pendingMeta = Array.isArray(workspace.pendingClassMeta) ? workspace.pendingClassMeta : [];
  const pendingMetaByClassId = idMap(pendingMeta.filter(pm => pm && pm.classId), 'classId');

  const classes = allClassesDocs.map(c => {
    const id = String(c._id);
    // A change waiting in the workspace wins over the live class document
    const pm = pendingMetaByClassId.get(id) || {};
    const room = pm.hasRoomChange ? pm : c;
    const advisor = pm.hasAdvisorChange ? pm : c;
    const secondary = pm.hasSecondaryAdvisorChange ? pm : c;
    const { timingSetCode: tsCode, resolvedYear } = resolveCanonicalTimingSetCode(c, { batchYearMap, semSetsDocs });
    const resolvedRoomId = room.roomId
      ? String(room.roomId)
      : (roomIdByHallNo.get(String(room.hallNo || '').trim().toLowerCase()) || '');
    const strength = studentCountByClassId.get(id) || Number(c.strength || c.studentCount || 0) || 60;
    return {
      ...c,
      id,
      _id: id,
      name: c.name || id,
      strength,
      studentCount: strength,
      year: c.year || resolvedYear || '',
      departmentId: c.deptId ? String(c.deptId) : '',
      timingSetCode: tsCode,
      roomId: resolvedRoomId,
      hallId: resolvedRoomId,
      hallNo: room.hallNo || c.hallNo || '',
      advisorTeacherId: advisor.advisorTeacherId || null,
      advisorTeacherName: advisor.advisorTeacherName || '',
      advisorTeacherTrackId: advisor.advisorTeacherTrackId || '',
      secondaryAdvisorTeacherId: secondary.secondaryAdvisorTeacherId || null,
      secondaryAdvisorTeacherName: secondary.secondaryAdvisorTeacherName || '',
      secondaryAdvisorTeacherTrackId: secondary.secondaryAdvisorTeacherTrackId || ''
    };
  });

  const halls = allRoomsDocs.map(r => {
    const id = String(r._id);
    const name = r.hallNo || r.name || id;
    const type = normalizeHallType(r.type);
    const bId = r.buildingId ? String(r.buildingId) : '';
    const bDoc = bId ? buildingById.get(bId) : null;
    return {
      ...r,
      id,
      _id: id,
      name,
      hallNo: name,
      category: r.category || (type === 'Lab' ? 'Lab' : 'Room'),
      type,
      rawType: r.type || 'Theory',
      departmentId: r.deptId ? String(r.deptId) : '',
      buildingId: bId,
      buildingName: r.buildingName || (bDoc ? bDoc.name : ''),
      buildingType: (bDoc && bDoc.type) || r.buildingType || 'Academic',
      status: r.status || 'Available'
    };
  });

  // Fixed / Reference Class Occupancy (hard-locked rooms, faculty slots, and faculty weekly load)
  const productionSlots = [];
  const accountedRefClassIds = new Set();
  const overriddenClassIds = new Set();
  const addReference = (classId, blocks, className, extra) => {
    accountedRefClassIds.add(classId);
    for (const b of blocks) productionSlots.push({ ...b, classId, className, ...extra });
  };

  if (Array.isArray(explicitReferenceClassIds)) {
    // User explicitly verified which fixed/reference classes must be accounted for (always hard-enforced)
    const otherDraftByClassId = new Map();
    for (const od of otherWsDrafts) {
      const ocid = String(od.classId);
      if (!otherDraftByClassId.has(ocid) && !isPristineDraft(od)) otherDraftByClassId.set(ocid, od);
    }
    for (const refCid of new Set(explicitReferenceClassIds.map(String))) {
      if (targetClassIdSet.has(refCid)) continue;
      const curDraft = draftByClassId.get(refCid);
      const prodDoc = prodByClassId.get(refCid);
      const otherDraft = otherDraftByClassId.get(refCid);
      let source = [null, ''];
      if (curDraft && !isPristineDraft(curDraft)) source = [curDraft.grid, curDraft.className || 'Draft'];
      else if (prodDoc && prodDoc.slots) source = [prodDoc.slots, prodDoc.className || 'Production'];
      else if (otherDraft) source = [otherDraft.grid, otherDraft.className || 'Other Draft'];
      const blocks = extractBlocksFromSource(source[0], refCid);
      if (!blocks.length) continue;
      overriddenClassIds.add(refCid);
      addReference(refCid, blocks, source[1], { referenceLocked: true });
    }
  } else if (gen6Enabled) {
    for (const dd of currentWsDrafts) {
      const cid = String(dd.classId);
      if (targetClassIdSet.has(cid) || isPristineDraft(dd)) continue;
      overriddenClassIds.add(cid);
      addReference(cid, extractBlocksFromSource(dd.grid, cid), dd.className || 'Draft');
    }
    for (const prodDoc of allProdDocs) {
      const cid = String(prodDoc.classId);
      if (targetClassIdSet.has(cid) || overriddenClassIds.has(cid)) continue;
      addReference(cid, extractBlocksFromSource(prodDoc.slots, cid), prodDoc.className || 'Production');
    }
  }

  // D7 softOccupancy (ENV-10) from other open workspaces' drafts (when ENV-10 enabled)
  const draftSlots = [];
  if (env10Enabled) {
    for (const od of otherWsDrafts) {
      const cid = String(od.classId);
      if (targetClassIdSet.has(cid) || overriddenClassIds.has(cid)) continue;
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
  }

  // Per-target-class curriculum + draftGrid + prodGrid + optimistic baseVersions
  const classConfigs = {};
  const baseVersions = [];
  const allTargetStaffLinks = [];
  // SAT-3: Mode 2 generates a dedicated 6-day grid including Saturday
  const workingDays = (saturdayMode === 'separate' || saturdayMode === 'Mode 2') ? WEEKDAYS_6 : WEEKDAYS;
  // workspace.draftAllocations (from the Subject->Teacher assignment step), then unsaved links, win over staffLinks
  const linkOverrides = [workspace.draftAllocations, draftStaffLinks].flatMap(list => (Array.isArray(list) ? list : []));
  const allTargetSubjectsMap = new Map();
  let allSubjectSetsConfirmed = true;

  for (const cls of targetClassDocs) {
    const cid = String(cls._id);
    const { timingSetCode: tsCode } = resolveCanonicalTimingSetCode(cls, { batchYearMap, semSetsDocs });
    const draftDoc = draftByClassId.get(cid);
    const prodDoc = prodByClassId.get(cid);

    const curr = resolveClassCurriculum(cls, {
      subjectById,
      allSubjects: allSubjectsDocs,
      assignmentsByClass,
      classSubjectSetByClass,
      confirmationsByClass,
      semesterSubjectSets: semSetsDocs,
      setOnly: Boolean(target)
    });

    const classOverrides = linkOverrides.filter(a => a && String(a.classId) === cid && a.subjectId && a.teacherId);
    if (classOverrides.length > 0) {
      const keyOf = (l) => `${String(l.subjectId)}|${String(l.part || 'theory').toLowerCase()}`;
      const linkMap = new Map(curr.staffLinks.map(l => [keyOf(l), l]));
      for (const ov of classOverrides) {
        const prev = linkMap.get(keyOf(ov));
        linkMap.set(keyOf(ov), {
          classId: cid,
          subjectId: String(ov.subjectId),
          part: String(ov.part || 'theory').toLowerCase(),
          teacherId: String(ov.teacherId),
          roomId: ov.roomId ? String(ov.roomId) : (prev ? prev.roomId : '')
        });
      }
      curr.staffLinks = [...linkMap.values()];
    }

    if (!curr.subjectSetConfirmed) allSubjectSetsConfirmed = false;
    curr.subjects.forEach(s => allTargetSubjectsMap.set(s.id, s));
    allTargetStaffLinks.push(...curr.staffLinks);

    classConfigs[cid] = {
      classId: cid,
      className: cls.name || cid,
      batch: cls.batch || '',
      timingSetCode: tsCode,
      workingDays,
      maxPeriod: maxPeriodForTimingSet(tsCode),
      subjectSetConfirmed: curr.subjectSetConfirmed,
      subjectSetTrackId: curr.subjectSetTrackId || '',
      subjects: curr.subjects,
      staffLinks: curr.staffLinks,
      draftGrid: extractBlocksFromSource(draftDoc ? draftDoc.grid : prodDoc?.slots, cid),
      prodGrid: extractBlocksFromSource(prodDoc?.slots, cid)
    };

    baseVersions.push({
      classId: cid,
      className: cls.name || cid,
      draftRevision: Number(draftDoc?.revision || 0),
      prodHeadTrackId: String(prodDoc?.headTrackId || '')
    });
  }

  // Req #7: Snapshot Production headTrackIds for accounted external classes too so stale checks detect live changes
  const allClassById = idMap(allClassesDocs);
  for (const refCid of accountedRefClassIds) {
    baseVersions.push({
      classId: refCid,
      className: allClassById.get(refCid)?.name || refCid,
      draftRevision: 0,
      prodHeadTrackId: String(prodByClassId.get(refCid)?.headTrackId || '')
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
    targetClassId: targetClassIds.length === 1 ? targetClassIds[0] : (scope === 'single_class' ? String(targetClassId) : null),
    targetClassIds,
    referenceClassIds: [...accountedRefClassIds],
    referenceSummary: {
      classCount: accountedRefClassIds.size,
      slotCount: productionSlots.reduce((sum, b) => sum + spanOf(b), 0),
      facultyCount: new Set(productionSlots.map(b => b.teacherId).filter(Boolean)).size,
      roomCount: new Set(productionSlots.map(roomIdOf).filter(Boolean)).size
    },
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
    enabledRules,
    timingSets,
    classConfigs,
    baseVersions
  };
}

/**
 * Read-only preview of all classes and their active matrices (Draft vs Production)
 * for the AutoGen pre-run verification popup.
 */
async function getReferenceClassesPreview(workspaceId) {
  const workspace = await findWorkspace(workspaceId);
  const wsIdStr = String(workspace._id);
  const deptIdStr = String(workspace.deptId || '');

  const [liveClasses, allDeptsDocs, liveProduction, currentWsDrafts, target] = await Promise.all([
    safeFind(M.Class),
    safeFind(M.Department),
    safeFind(M.SectionTimetable),
    safeFind(M.WorkspaceClassDraft, { workspaceId: workspace._id }),
    targetOf(workspace)
  ]);
  const own = new Set((workspace.classIds || []).map(String));
  const then = target ? await timetablesOn(target.dateFor(liveClasses.filter(c => own.has(String(c._id)))), { classes: liveClasses, prodDocs: liveProduction, workspaceId: workspace._id }) : null;
  const allClassesDocs = then ? then.classes : liveClasses;
  const allProdDocs = then ? then.prodDocs : liveProduction;

  const deptById = idMap(allDeptsDocs);
  const draftByClassId = idMap(currentWsDrafts, 'classId');
  const prodByClassId = idMap(allProdDocs, 'classId');
  const wsClassIdSet = new Set((workspace.classIds || []).map(String));

  const items = [];
  for (const c of allClassesDocs) {
    const cid = String(c._id);
    const cDeptId = String(c.deptId || '');
    const dDoc = deptById.get(cDeptId);
    const inWorkspace = wsClassIdSet.size > 0 ? wsClassIdSet.has(cid) : (cDeptId === deptIdStr);
    const sameDept = Boolean(deptIdStr && cDeptId === deptIdStr);

    const draftDoc = draftByClassId.get(cid);
    const prodDoc = prodByClassId.get(cid);
    let source = 'Empty';
    let blocks = [];
    if (draftDoc && !isPristineDraft(draftDoc)) {
      blocks = extractBlocksFromSource(draftDoc.grid, cid);
      if (blocks.length) source = 'Draft';
    }
    if (!blocks.length && prodDoc && prodDoc.slots) {
      blocks = extractBlocksFromSource(prodDoc.slots, cid);
      if (blocks.length) source = 'Production';
    }

    // Include all workspace classes, all same-dept classes, and any cross-dept class that has an existing matrix
    if (!inWorkspace && !sameDept && blocks.length === 0) continue;

    const slotCount = blocks.reduce((sum, b) => sum + spanOf(b), 0);
    const facultyCount = new Set(blocks.map(b => b.teacherId).filter(Boolean)).size;
    const roomCount = new Set(blocks.map(roomIdOf).filter(Boolean)).size;

    items.push({
      classId: cid,
      className: c.name || cid,
      deptId: cDeptId,
      deptName: (dDoc && (dDoc.shortName || dDoc.code || dDoc.name)) || c.department || '',
      year: c.year || '',
      batch: c.batch || '',
      inWorkspace,
      sameDept,
      source,
      slotCount,
      facultyCount,
      roomCount
    });
  }

  items.sort((a, b) => {
    if (a.inWorkspace !== b.inWorkspace) return a.inWorkspace ? -1 : 1;
    if (a.sameDept !== b.sameDept) return a.sameDept ? -1 : 1;
    return String(a.className).localeCompare(String(b.className), undefined, { numeric: true });
  });

  const deptDoc = deptById.get(deptIdStr);
  return {
    workspaceId: wsIdStr,
    workspaceName: workspace.name || '',
    deptId: deptIdStr,
    deptName: workspace.deptName || (deptDoc && deptDoc.name) || '',
    classes: items
  };
}

module.exports = {
  buildWorkspaceSnapshot,
  getReferenceClassesPreview,
  extractBlocksFromSource,
  normalizeSlot,
  buildSubjectEntry
};
