'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const { logAction } = require('../utils/logAction');
const { normalizeYearRange } = require('../utils/yearFormat');
const { timingSetCodeForYear } = require('../utils/timingSet');
const { toRoman } = require('../utils/semester');
const { targetOf } = require('./terms/target');
const TTBlocks = require('../utils/spanBlocks');
const workloadService = require('./workload');
const ttRulebook = require('./ttRulebook');

/**
 * Staff Allocator Service (Rules STF-1..16, PER-11, GEN-7, GEN-8, GEN-10, GEN-12, SAT-8)
 *
 * Single source of truth for load limits and seniority: delegates to services/workload.js.
 * Zero placeholder teachers or forced overloads (GEN-7).
 * Draft allocations remain inside workspace draft state until go-live (GEN-8).
 */

let _warnedMissingPolicyRule = false;

/**
 * Computes allowed weekly load using department WorkloadPolicy + Responsibility cuts (STF-5, STF-9).
 */
async function getTeacherAllowedLoad(teacher, workloadPolicy, options = {}) {
  try {
    return { ...(await workloadService.getTeacherAllowedLoad(teacher, workloadPolicy, options)), source: 'policy' };
  } catch (err) {
    if (!/No WorkloadPolicy/.test(String(err && err.message))) throw err;
    if (!_warnedMissingPolicyRule) {
      _warnedMissingPolicyRule = true;
      console.warn('[staffAllocator] No WorkloadPolicy rule for designation; using policy defaults only when missing.');
    }
    const rules = Array.isArray(workloadPolicy)
      ? workloadPolicy
      : (workloadPolicy?.designationRules || []);
    const designation = String(teacher.designation || '').trim().toLowerCase();
    const matched = rules.find(r => r && r.designation && r.designation.trim().toLowerCase() === designation);
    const baseMax = matched ? Number(matched.maxPerWeek) : 20;
    const floorLoad = matched ? Number(matched.floorLoad) : 10;
    const minPerWeek = matched ? Number(matched.minPerWeek) : 12;
    const maxPerDay = matched ? Number(matched.maxPerDay) : 6;
    const maxInRow = matched ? Number(matched.maxInRow) : 3;

    let totalDeduction = 0;
    if (Array.isArray(teacher.responsibilities)) {
      const needsFetch = teacher.responsibilities.some(r => typeof r === 'string' || r instanceof mongoose.Types.ObjectId);
      if (needsFetch && mongoose.connection?.readyState === 1 && M.Responsibility) {
        try {
          const respDocs = await M.Responsibility.find({ _id: { $in: teacher.responsibilities } }).lean();
          respDocs.forEach(r => { totalDeduction += (Number(r.workloadPeriodsPerWeek) || 0); });
        } catch (_) {}
      } else {
        teacher.responsibilities.forEach(r => {
          if (r && typeof r === 'object') totalDeduction += (Number(r.workloadPeriodsPerWeek) || 0);
        });
      }
    }

    const allowed = Math.max(floorLoad, baseMax - totalDeduction);
    return {
      baseMax,
      totalDeduction,
      floorLoad,
      minPerWeek,
      maxPerDay,
      maxInRow,
      allowed,
      source: matched ? 'policy' : 'fallback-default'
    };
  }
}

/**
 * Seniority score (STF-11): designation rank first, then joining date.
 */
function computeSeniorityScore(joiningDate, designation = '', policyRules = null, enabledRules = null) {
  return workloadService.computeSeniorityScore(joiningDate, designation, policyRules, enabledRules);
}

/**
 * Converts flat policy map ({ Professor: { weeklyMax, ... } }) or WorkloadPolicy doc
 * into canonical designationRules array for workloadService.
 */
function toDesignationRules(workloadPolicy) {
  if (!workloadPolicy) return [];
  if (Array.isArray(workloadPolicy)) return workloadPolicy;
  if (Array.isArray(workloadPolicy.designationRules)) return workloadPolicy.designationRules;
  if (typeof workloadPolicy === 'object') {
    const out = [];
    for (const [desig, val] of Object.entries(workloadPolicy)) {
      if (!val || typeof val !== 'object') continue;
      out.push({
        designation: val.designation || desig,
        minPerWeek: val.minPerWeek ?? val.weeklyMin ?? 12,
        maxPerWeek: val.maxPerWeek ?? val.weeklyMax ?? 24,
        maxPerDay: val.maxPerDay ?? val.perDay ?? 6,
        maxInRow: val.maxInRow ?? val.inARow ?? 3,
        floorLoad: val.floorLoad ?? val.floor ?? 8,
        rank: val.rank ?? null
      });
    }
    return out;
  }
  return [];
}

function idOf(x) {
  if (!x) return '';
  if (typeof x === 'object') return String(x._id || x.id || x.code || '');
  return String(x);
}

function normalizeSatModeForWorkload(satMode) {
  return (satMode === 'Mode 2' || satMode === 'separate') ? 'Mode 2' : 'Mode 1';
}

function subjectPartKey(subjectId, part) {
  return `${String(subjectId)}:${part === 'lab' ? 'lab' : 'theory'}`;
}

/**
 * Builds synthetic representative slots for proposed allocations so workloadService.computeTeacherLoad
 * computes exact STF-5 / STF-7 / STF-16 / SAT-8 numbers without duplicating prep/load math.
 */
function simulateTotalLoadWithCandidate(teacherId, baseExternalSlots, existingAssignedItems, candidateItem, saturdayMode, classTimingSets, enabledRules = null) {
  const synthSlots = [...(baseExternalSlots || [])];
  const combinedSeen = new Set();
  const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  let synthSeq = 0;
  const useStf7 = ttRulebook.isEnabledInMap(enabledRules, 'STF-7');

  const appendItem = item => {
    if (!item || !item.periodsPerWeek) return;
    if (useStf7 && item.combinedGroupId) {
      const ck = String(item.combinedGroupId);
      if (combinedSeen.has(ck)) return; // STF-7: combined counted once
      combinedSeen.add(ck);
    }
    const total = Math.max(1, Number(item.periodsPerWeek) || 1);
    if (item.component === 'lab') {
      synthSeq++;
      synthSlots.push({
        classId: String(item.classId),
        day: dayNames[synthSeq % 5],
        period: 1 + Math.floor(synthSeq / 5),
        span: total,
        kind: 'lab',
        part: 'lab',
        isLab: true,
        subjectId: String(item.subjectId),
        subject: item.subjectCode || item.subjectName || String(item.subjectId),
        teacherId: String(teacherId),
        // Always distinct combinedGroupId unless truly combined so computeTeacherLoad never deduplicates distinct classes
        combinedGroupId: item.combinedGroupId ? `comb_${item.combinedGroupId}` : `synth_${synthSeq}`
      });
    } else {
      for (let p = 0; p < total; p++) {
        synthSeq++;
        synthSlots.push({
          classId: String(item.classId),
          day: dayNames[synthSeq % 5],
          period: 1 + Math.floor(synthSeq / 5),
          span: 1,
          kind: 'single',
          part: 'theory',
          subjectId: String(item.subjectId),
          subject: item.subjectCode || item.subjectName || String(item.subjectId),
          teacherId: String(teacherId),
          combinedGroupId: item.combinedGroupId ? `comb_${item.combinedGroupId}_${p}` : `synth_${synthSeq}`
        });
      }
    }
  };

  existingAssignedItems.forEach(it => appendItem(it));
  if (candidateItem) appendItem(candidateItem);

  return workloadService.computeTeacherLoad(teacherId, synthSlots, {
    saturdayMode: normalizeSatModeForWorkload(saturdayMode),
    classTimingSets,
    enabledRules
  });
}

function advisorIdsForClass(cls, extraAdvisorsByClass = new Map()) {
  const ids = new Set();
  for (const cand of [
    cls.advisorTeacherId,
    cls.advisorId,
    cls.secondaryAdvisorTeacherId,
    cls.secondaryAdvisorId
  ]) {
    if (cand) ids.add(String(cand));
  }
  const extra = extraAdvisorsByClass.get(String(cls._id || cls.id));
  if (extra) extra.forEach(id => ids.add(String(id)));
  return ids;
}

/** The semester whose subjects are staffed: the one asked for, the one of the workspace, else the one the batch is in. */
async function semesterFor(batch, asked, workspaceId) {
  if (asked) return toRoman(asked);
  const target = workspaceId ? await targetOf(workspaceId) : null;
  const term = target && target.termOf({ batch });
  if (term) return toRoman(term.semester);
  const cls = await M.Class.findOne({ batch: normalizeYearRange(batch), status: { $ne: 'archived' } }).select('sem').lean();
  return cls ? toRoman(cls.sem) : null;
}

/**
 * Proposes faculty allocations for all sections in scope.
 * Never invents placeholder teachers or overloads (GEN-7).
 * Supports keeping existing links unless Hard rules force change (GEN-12), supporting depts (GEN-10),
 * separate blend staffing (PER-11), secondary advisors (STF-3), and priority order STF-6 -> STF-11 -> load.
 */
async function proposeAllocations(options = {}) {
  const {
    batch = '',
    deptId = null,
    classId = null,
    classIds = null,
    workspaceId = null,
    staffingMode = 'restaff', // 'keep' | 'restaff'
    saturdayMode = 'Mode 1',
    repairTarget = null,
    fixture = null
  } = options;
  const enabledRules = options.enabledRules || await ttRulebook.getEnabledRulesMap();
  const stf2Enabled = ttRulebook.isEnabledInMap(enabledRules, 'STF-2');
  const stf3Enabled = ttRulebook.isEnabledInMap(enabledRules, 'STF-3');
  const stf5Enabled = ttRulebook.isEnabledInMap(enabledRules, 'STF-5');
  const stf6Enabled = ttRulebook.isEnabledInMap(enabledRules, 'STF-6');
  const stf11Enabled = ttRulebook.isEnabledInMap(enabledRules, 'STF-11');
  const stf17Enabled = ttRulebook.isEnabledInMap(enabledRules, 'STF-17');
  const gen10Enabled = ttRulebook.isEnabledInMap(enabledRules, 'GEN-10') && ttRulebook.isEnabledInMap(enabledRules, 'ROLE-4');
  const gen12Enabled = ttRulebook.isEnabledInMap(enabledRules, 'GEN-12');

  const isDbConnected = !fixture && (mongoose.connection && mongoose.connection.readyState === 1);
  const droppedTeacherId = repairTarget && repairTarget.droppedTeacherId ? String(repairTarget.droppedTeacherId) : null;

  const result = {
    batch,
    deptId,
    staffingMode: staffingMode === 'keep' ? 'keep' : 'restaff',
    classes: [],
    allocations: [],
    unplaced: [],
    facultyWorkloads: {}
  };

  let departments = options.departments || (fixture && fixture.departments) || [];
  let classes = options.classes || (fixture && fixture.classes) || [];
  let subjects = options.subjects || (fixture && fixture.subjects) || [];
  let teachers = options.teachers || (fixture && fixture.teachers) || [];
  let workloadPolicy = options.workloadPolicy || (fixture && fixture.workloadPolicy) || null;
  let existingLinks = Array.isArray(options.existingLinks)
    ? options.existingLinks.slice()
    : (fixture && Array.isArray(fixture.staffLinks) ? fixture.staffLinks.slice() : []);
  let externalSlots = Array.isArray(options.existingSlots) ? options.existingSlots.slice() : [];
  let combinedGroups = Array.isArray(options.combinedGroups) ? options.combinedGroups.slice() : [];
  const advisorMap = new Map();

  if (isDbConnected) {
    if (!departments.length) {
      departments = await M.Department.find().lean();
    }

    let resolvedDeptId = deptId;
    if (deptId && !mongoose.Types.ObjectId.isValid(String(deptId))) {
      const dDoc = departments.find(d => d.code && d.code.toLowerCase() === String(deptId).trim().toLowerCase());
      if (dDoc) resolvedDeptId = dDoc._id;
    }

    let subjectSet = null;
    if (!subjects.length) {
      const setQuery = {};
      if (batch) setQuery.batch = normalizeYearRange(batch);
      if (resolvedDeptId) setQuery.deptId = resolvedDeptId;
      const semester = batch ? await semesterFor(batch, options.semester, workspaceId) : null;
      if (semester) setQuery.semester = semester;
      subjectSet = await M.SemesterSubjectSet.findOne(setQuery).sort({ updatedAt: -1 }).lean();
      if (subjectSet) {
        if (Array.isArray(subjectSet.subjects)) subjects = subjectSet.subjects;
        if (!combinedGroups.length && Array.isArray(subjectSet.combinedGroups)) {
          combinedGroups = subjectSet.combinedGroups;
        }
      }
    }

    if (!classes.length) {
      const clsQuery = {};
      if (classId) {
        clsQuery._id = classId;
      } else if (Array.isArray(classIds) && classIds.length) {
        clsQuery._id = { $in: classIds };
      } else {
        if (batch) clsQuery.batch = normalizeYearRange(batch);
        if (resolvedDeptId) clsQuery.deptId = resolvedDeptId;
      }
      if (Object.keys(clsQuery).length) {
        classes = await M.Class.find(clsQuery).lean();
      }
    }

    if (subjects.length && M.Subject) {
      const subIds = subjects.map(s => s.subjectId || s._id || s.id).filter(Boolean);
      const subDocs = subIds.length ? await M.Subject.find({ _id: { $in: subIds } }).lean() : [];
      const subDocMap = new Map(subDocs.map(d => [String(d._id), d]));
      subjects = subjects.map(s => {
        const doc = subDocMap.get(String(s.subjectId || s._id || s.id)) || {};
        return {
          ...doc,
          ...s,
          _id: s.subjectId || s._id || doc._id,
          id: String(s.subjectId || s._id || s.id || doc._id || ''),
          name: s.name || s.subjectName || doc.shortForm || doc.name || s.code || doc.courseCode || '',
          code: s.code || s.courseCode || doc.courseCode || doc.code || doc.shortForm || '',
          departmentId: s.teachingDeptId || s.departmentId || s.deptId || doc.deptId || null
        };
      });
    }

    if (!workloadPolicy && resolvedDeptId) {
      workloadPolicy = await M.WorkloadPolicy.findOne({ deptId: resolvedDeptId }).lean();
    }

    if (!teachers.length) {
      let tFilter = {};
      if (resolvedDeptId && mongoose.Types.ObjectId.isValid(String(resolvedDeptId))) {
        tFilter = { $or: [{ deptId: resolvedDeptId }, { department: resolvedDeptId }] };
      }
      let tDocs = await M.Teacher.find(tFilter).select('_id fullName firstName lastName trackId designation department deptId joiningDate strongSubjects responsibilities specials').lean();
      if (!tDocs.length && resolvedDeptId) {
        tDocs = await M.Teacher.find().select('_id fullName firstName lastName trackId designation department deptId joiningDate strongSubjects responsibilities specials').lean();
      }
      teachers = tDocs.map(t => ({ ...t, name: t.fullName || t.name || 'Faculty Member' }));
    }

    // Load activeRoleAssignment advisors
    if (classes.length && M.RoleAssignment) {
      try {
        const ras = await M.RoleAssignment.find({
          role: 'classAdvisor',
          scopeId: { $in: classes.map(c => c._id) },
          active: true
        }).lean();
        for (const ra of ras) {
          const cid = String(ra.scopeId);
          if (!advisorMap.has(cid)) advisorMap.set(cid, new Set());
          if (ra.teacherId) advisorMap.get(cid).add(String(ra.teacherId));
        }
      } catch (_) {}
    }

    // Load existing links for keep mode (draftAllocations first, then workspace draft grid, then live CurriculumAssignment, then blend teachers on Subject)
    const targetCIds = classes.map(c => c._id);
    if (targetCIds.length) {
      if (workspaceId && M.WorkspaceClassDraft) {
        const wDrafts = await M.WorkspaceClassDraft.find({ workspaceId, classId: { $in: targetCIds } }).lean();
        for (const d of wDrafts) {
          if (Array.isArray(d.draftAllocations)) {
            for (const al of d.draftAllocations) {
              if (al && al.staffId && al.subjectId) {
                existingLinks.push({
                  classId: String(d.classId),
                  subjectId: String(al.subjectId),
                  part: al.component === 'lab' ? 'lab' : 'theory',
                  teacherId: String(al.staffId)
                });
              }
            }
          }
          for (const sl of TTBlocks.blocksOf(d.grid || [])) {
            const tId = sl.teacherId || sl.teacherTrackId;
            if (sl.subjectId && tId) {
              const part = sl.part || (sl.kind === 'lab' || sl.isLab ? 'lab' : 'theory');
              existingLinks.push({ classId: String(d.classId), subjectId: String(sl.subjectId), part, teacherId: String(tId) });
            }
          }
        }
      }
      if (M.CurriculumAssignment) {
        const cas = await M.CurriculumAssignment.find({ classId: { $in: targetCIds } }).lean();
        for (const ca of cas) {
          if (ca.staffId && ca.subjectId) {
            const part = ca.component === 'lab' ? 'lab' : 'theory';
            existingLinks.push({ classId: String(ca.classId), subjectId: String(ca.subjectId), part, teacherId: String(ca.staffId) });
          }
        }
      }
    }

    // Load Production slots of OTHER classes so teacher existing commitments are respected (GEN-6, STF-5)
    if (!externalSlots.length && M.SectionTimetable) {
      const targetIdSet = new Set(targetCIds.map(String));
      const allProd = await M.SectionTimetable.find().lean();
      for (const sec of allProd) {
        if (!sec || targetIdSet.has(String(sec.classId))) continue;
        for (const b of TTBlocks.blocksOf(sec.slots || {})) {
          externalSlots.push({ ...b, classId: String(sec.classId) });
        }
      }
    }
  }

  // Filter classes/subjects if classId passed in fixture mode
  if (classId && classes.length > 1 && !Array.isArray(classIds)) {
    classes = classes.filter(c => idOf(c) === String(classId));
  }
  result.classes = classes;

  if (!classes.length || !subjects.length) {
    return result;
  }

  // Filter out dropped teacher in Repair mode
  const eligibleTeachers = teachers.filter(t => {
    const tId = idOf(t);
    return tId && (!droppedTeacherId || tId !== droppedTeacherId);
  });

  const deptMap = new Map(departments.map(d => [idOf(d), d]));
  const policyRules = toDesignationRules(workloadPolicy);
  const classTimingSets = {};
  for (const c of classes) {
    classTimingSets[idOf(c)] = c.timingSetCode || timingSetCodeForYear(c.year) || 'SET_1';
  }

  // Build faculty tracker keyed by string teacherId
  const facultyTracker = {};
  for (const t of eligibleTeachers) {
    const tId = idOf(t);
    const loadInfo = await getTeacherAllowedLoad(t, policyRules, { enabledRules });
    const baseLoad = workloadService.computeTeacherLoad(tId, externalSlots, {
      saturdayMode: normalizeSatModeForWorkload(saturdayMode),
      classTimingSets,
      enabledRules
    });
    facultyTracker[tId] = {
      teacher: { ...t, id: tId, name: t.fullName || t.name || tId },
      allowed: loadInfo.allowed,
      externalSlots: externalSlots.filter(s => String(s.teacherId || s.teacherTrackId || s.teacher || '') === tId),
      externalLoad: baseLoad.totalLoad,
      assignedItems: [],
      classSubjectParts: new Map() // classId -> Set("subjectId:part")
    };
  }

  const findExistingLink = (cId, sId, part) => {
    // Prefer exact component match, then fallback to generic single/both link
    const exact = existingLinks.find(l => String(l.classId) === String(cId) && String(l.subjectId) === String(sId) && (l.part || 'theory') === part);
    if (exact) return exact;
    return existingLinks.find(l => String(l.classId) === String(cId) && String(l.subjectId) === String(sId) && (!l.part || l.part === 'single' || l.part === 'both'));
  };

  const isSupportingSubject = (sub, cls) => {
    if (sub.isSupporting === true) return true;
    const subDeptId = idOf(sub.teachingDeptId || sub.departmentId || sub.deptId);
    const clsDeptId = idOf(cls.departmentId || cls.deptId || deptId);
    if (!subDeptId) return false;
    const d = deptMap.get(subDeptId);
    if (d && (d.category === 'supporting' || d.category === 'service') && (!clsDeptId || subDeptId !== clsDeptId)) {
      return true;
    }
    return false;
  };

  const teacherCanTake = (tId, clsId, candidateItem) => {
    const tr = facultyTracker[tId];
    if (!tr) return { ok: false, reason: 'Teacher unavailable or dropped' };
    const existingSet = tr.classSubjectParts.get(String(clsId)) || new Set();
    const partKey = subjectPartKey(candidateItem.subjectId, candidateItem.component);
    const simulatedSet = new Set(existingSet);
    simulatedSet.add(partKey);
    if (stf2Enabled && simulatedSet.size > 2) {
      return { ok: false, reason: `${tr.teacher.name} already has ${existingSet.size} subjects in class (STF-2 cap 2)` };
    }
    const loadRes = simulateTotalLoadWithCandidate(
      tId,
      tr.externalSlots,
      tr.assignedItems,
      candidateItem,
      saturdayMode,
      classTimingSets,
      enabledRules
    );
    if (stf5Enabled && loadRes.totalLoad > tr.allowed) {
      return {
        ok: false,
        reason: `${tr.teacher.name}: projected total ${loadRes.totalLoad} exceeds allowed ${tr.allowed} (STF-5/STF-16)`
      };
    }
    return { ok: true, loadRes };
  };

  const commitTeacherAssignment = (tId, cls, sub, comp, reason, combinedGroupId = null, extras = {}) => {
    const tr = facultyTracker[tId];
    const clsId = idOf(cls);
    const subId = idOf(sub);
    const subName = sub.name || sub.shortForm || sub.code || subId;
    const subCode = sub.code || sub.courseCode || sub.shortForm || subId;

    const item = {
      classId: clsId,
      className: cls.name || cls.section || clsId,
      subjectId: subId,
      subjectName: subName,
      subjectCode: subCode,
      component: comp.type,
      periodsPerWeek: comp.slots,
      category: sub.category || 'easy',
      combinedGroupId,
      staffId: tr.teacher._id || tr.teacher.id,
      staffName: tr.teacher.name,
      reason,
      ...extras
    };
    tr.assignedItems.push(item);
    if (!tr.classSubjectParts.has(clsId)) tr.classSubjectParts.set(clsId, new Set());
    tr.classSubjectParts.get(clsId).add(subjectPartKey(subId, comp.type));
    result.allocations.push(item);
    return item;
  };

  // Build normalized requirement list per (class, subject, component)
  const pendingTasks = [];
  for (const cls of classes) {
    const clsId = idOf(cls);
    const clsAdvisors = advisorIdsForClass(cls, advisorMap);
    for (const t of eligibleTeachers) {
      if (t.isAdvisorOf && String(t.isAdvisorOf) === clsId) clsAdvisors.add(idOf(t));
      if (t.advisedClassId && String(t.advisedClassId) === clsId) clsAdvisors.add(idOf(t));
    }

    for (const sub of subjects) {
      const subId = idOf(sub);
      const subCode = sub.code || sub.courseCode || sub.shortForm || subId;
      const subName = sub.name || sub.shortForm || subCode || 'Subject';

      const comps = [];
      if (sub.isBlend) {
        if ((Number(sub.blendTheorySlots) || 0) > 0) comps.push({ type: 'theory', slots: Number(sub.blendTheorySlots) });
        if ((Number(sub.blendLabSlots) || 0) > 0) comps.push({ type: 'lab', slots: Number(sub.blendLabSlots) });
      } else if (sub.component === 'lab' || sub.type === 'Lab') {
        comps.push({ type: 'lab', slots: Number(sub.slotsTarget ?? sub.slotsMin ?? 3) });
      } else {
        comps.push({ type: 'theory', slots: Number(sub.slotsTarget ?? sub.slotsMin ?? 5) });
      }

      // Match combinedGroupId if this class participates
      const grp = combinedGroups.find(g => {
        if (!g || String(g.subjectId || g.subject) !== subId) return false;
        const cList = (g.classIds || g.classes || []).map(String);
        return cList.includes(clsId);
      });
      const combinedGroupId = grp ? String(grp._id || grp.combinedGroupId || `${subId}_comb`) : null;

      for (const comp of comps) {
        pendingTasks.push({
          cls,
          clsId,
          clsAdvisors,
          sub,
          subId,
          subCode,
          subName,
          comp,
          combinedGroupId,
          supporting: isSupportingSubject(sub, cls)
        });
      }
    }
  }

  // Helper to rank candidates strictly by: STF-17 (strong subject) -> STF-6 (same subject elsewhere) -> STF-11 (seniority) -> lowest total load
  const pickBestCandidate = (task, filterFn = null) => {
    const candidates = [];
    for (const t of eligibleTeachers) {
      const tId = idOf(t);
      if (filterFn && !filterFn(t, tId)) continue;
      const check = teacherCanTake(tId, task.clsId, {
        classId: task.clsId,
        subjectId: task.subId,
        subjectCode: task.subCode,
        subjectName: task.subName,
        component: task.comp.type,
        periodsPerWeek: task.comp.slots,
        combinedGroupId: task.combinedGroupId
      });
      if (!check.ok) continue;

      const tr = facultyTracker[tId];
      const hasSameSubject = stf6Enabled && (tr.assignedItems.some(
        it => (it.subjectId === task.subId || (it.subjectCode && it.subjectCode === task.subCode))
      ) || tr.externalSlots.some(
        sl => String(sl.subjectId || '') === task.subId || (sl.subjectCode && sl.subjectCode === task.subCode)
      ));
      const seniority = stf11Enabled
        ? computeSeniorityScore(t.joiningDate || t.joined, t.designation, policyRules, enabledRules)
        : 0;
      const projectedTotal = check.loadRes.totalLoad;

      const isStrong = stf17Enabled && (t.strongSubjects || []).some(s => String((s && s._id) || s) === task.subId);

      candidates.push({
        tId,
        isStrong: isStrong ? 1 : 0,
        hasSameSubject: hasSameSubject ? 1 : 0,
        seniority,
        projectedTotal,
        allowed: tr.allowed
      });
    }

    candidates.sort((a, b) => {
      if (b.isStrong !== a.isStrong) return b.isStrong - a.isStrong;                                       // STF-17
      if (stf6Enabled && b.hasSameSubject !== a.hasSameSubject) return b.hasSameSubject - a.hasSameSubject; // STF-6
      if (stf11Enabled && b.seniority !== a.seniority) return b.seniority - a.seniority;                   // STF-11
      return a.projectedTotal - b.projectedTotal;                                                          // lowest load
    });
    return candidates[0] || null;
  };

  // Keep track of shared teachers for combined groups (STF-1 & PER-6)
  const combinedChosenTeacher = new Map();
  const resolvedSet = new Set(); // `${clsId}|${subId}|${part}`
  const taskKey = task => `${task.clsId}|${task.subId}|${task.comp.type}`;

  // Pass 0: Service-department subjects left unstaffed (GEN-10 & ROLE-4)
  if (gen10Enabled) {
    for (const task of pendingTasks) {
      if (!task.supporting) continue;
      resolvedSet.add(taskKey(task));
      const supDeptId = idOf(task.sub.teachingDeptId || task.sub.departmentId || task.sub.deptId);
      result.allocations.push({
        classId: task.cls._id || task.clsId,
        className: task.cls.name || task.cls.section || task.clsId,
        subjectId: task.sub._id || task.subId,
        subjectName: task.subName,
        subjectCode: task.subCode,
        component: task.comp.type,
        periodsPerWeek: task.comp.slots,
        category: task.sub.category || 'easy',
        combinedGroupId: task.combinedGroupId,
        staffId: null,
        staffName: '',
        isSupporting: true,
        supportingDeptId: supDeptId,
        reason: 'Service department subject — left unstaffed for service department coordinator to fill (GEN-10)'
      });
    }
  }

  // Pass 1 (keep mode GEN-12): honor existing links UNLESS a Hard rule refuses that teacher
  const hardBrokenReplacements = [];
  if (result.staffingMode === 'keep' || !gen12Enabled) {
    for (const task of pendingTasks) {
      if (resolvedSet.has(taskKey(task))) continue;
      // Check blend direct fields first if no explicit link
      let link = findExistingLink(task.clsId, task.subId, task.comp.type);
      if (!link && task.sub.isBlend) {
        const directT = task.comp.type === 'lab' ? task.sub.labTeacherId : task.sub.theoryTeacherId;
        if (directT) link = { classId: task.clsId, subjectId: task.subId, part: task.comp.type, teacherId: String(directT) };
      }
      if (!link || !link.teacherId) continue;

      const tId = String(link.teacherId);
      const check = teacherCanTake(tId, task.clsId, {
        classId: task.clsId,
        subjectId: task.subId,
        subjectCode: task.subCode,
        subjectName: task.subName,
        component: task.comp.type,
        periodsPerWeek: task.comp.slots,
        combinedGroupId: task.combinedGroupId
      });

      if (check.ok) {
        resolvedSet.add(taskKey(task));
        if (task.combinedGroupId) combinedChosenTeacher.set(`${task.combinedGroupId}:${task.comp.type}`, tId);
        commitTeacherAssignment(
          tId, task.cls, task.sub, task.comp,
          `Kept existing assignment (${check.loadRes.totalLoad}/${facultyTracker[tId].allowed} hrs, GEN-12)`,
          task.combinedGroupId,
          { keptExisting: true }
        );
      } else {
        hardBrokenReplacements.push({ task, previousTeacherId: tId, reason: check.reason });
      }
    }
  }

  // Pass 2: Satisfy Class Advisors (primary + secondary, STF-3) for unresolved classes
  // Build forcedReasonMap early so advisor replacement also preserves replacedPreviousTeacherId
  const forcedReasonMap = new Map(hardBrokenReplacements.map(r => [taskKey(r.task), r]));
  const classesSeen = new Set(classes.map(idOf));
  if (stf3Enabled) {
    for (const clsId of classesSeen) {
    const classTasks = pendingTasks.filter(t => t.clsId === clsId && !resolvedSet.has(taskKey(t)));
    if (!classTasks.length) continue;
    const advisors = classTasks[0].clsAdvisors;
    for (const advId of advisors) {
      if (!facultyTracker[advId]) continue;
      const existingInClass = facultyTracker[advId].classSubjectParts.get(clsId);
      if (existingInClass && existingInClass.size > 0) continue; // already teaches >= 1 subject in advised class

      // Pick highest-compatible unassigned task in advised class (avoid stealing an external STF-6 same-subject match when alternatives exist)
      const advisorCandidates = classTasks
        .filter(t => !resolvedSet.has(taskKey(t)))
        .sort((a, b) => {
          const aExtMatch = externalSlots.some(sl => String(sl.subjectId || '') === a.subId && String(sl.teacherId || '') !== advId) ? 1 : 0;
          const bExtMatch = externalSlots.some(sl => String(sl.subjectId || '') === b.subId && String(sl.teacherId || '') !== advId) ? 1 : 0;
          if (aExtMatch !== bExtMatch) return aExtMatch - bExtMatch;
          const aScore = (a.comp.type === 'theory' ? 2 : 0) + (a.combinedGroupId ? -1 : 0);
          const bScore = (b.comp.type === 'theory' ? 2 : 0) + (b.combinedGroupId ? -1 : 0);
          return bScore - aScore;
        });

      for (const tsk of advisorCandidates) {
        const check = teacherCanTake(advId, clsId, {
          classId: clsId,
          subjectId: tsk.subId,
          subjectCode: tsk.subCode,
          subjectName: tsk.subName,
          component: tsk.comp.type,
          periodsPerWeek: tsk.comp.slots,
          combinedGroupId: tsk.combinedGroupId
        });
        if (check.ok) {
          resolvedSet.add(taskKey(tsk));
          if (tsk.combinedGroupId) combinedChosenTeacher.set(`${tsk.combinedGroupId}:${tsk.comp.type}`, advId);
          const forced = forcedReasonMap.get(taskKey(tsk));
          commitTeacherAssignment(
            advId, tsk.cls, tsk.sub, tsk.comp,
            `Class advisor priority (${check.loadRes.totalLoad}/${facultyTracker[advId].allowed} hrs, STF-3)`,
            tsk.combinedGroupId,
            forced ? { replacedPreviousTeacherId: forced.previousTeacherId, replacementReason: forced.reason } : {}
          );
          break;
        }
      }
    }
    }
  }

  // Pass 3: Allocate remaining (and keep-mode forced replacements + restaff tasks)
  // Order tasks so hard/important subjects get senior staff first (STF-11), and combined sessions align first (STF-7)
  const categoryWeight = c => (c === 'hard' ? 3 : (c === 'important' ? 2 : 1));
  const remainingTasks = pendingTasks
    .filter(t => !resolvedSet.has(taskKey(t)))
    .sort((a, b) => {
      const cgDiff = (b.combinedGroupId ? 1 : 0) - (a.combinedGroupId ? 1 : 0);
      if (cgDiff !== 0) return cgDiff;
      const catDiff = categoryWeight(b.sub.category) - categoryWeight(a.sub.category);
      if (catDiff !== 0) return catDiff;
      return b.comp.slots - a.comp.slots;
    });

  for (const task of remainingTasks) {
    if (resolvedSet.has(taskKey(task))) continue;
    resolvedSet.add(taskKey(task));

    const forced = forcedReasonMap.get(taskKey(task));
    let best = null;

    // If part of combined group with a teacher already chosen for another member section, use them (STF-1, STF-7)
    if (task.combinedGroupId) {
      const combKey = `${task.combinedGroupId}:${task.comp.type}`;
      const sharedTId = combinedChosenTeacher.get(combKey);
      if (sharedTId) {
        best = pickBestCandidate(task, (_t, id) => id === sharedTId);
      }
    }
    if (!best) {
      best = pickBestCandidate(task);
    }

    if (best) {
      if (task.combinedGroupId) {
        combinedChosenTeacher.set(`${task.combinedGroupId}:${task.comp.type}`, best.tId);
      }
      const tr = facultyTracker[best.tId];
      const parts = [];
      if (forced) parts.push(`Replaced ${forced.previousTeacherId}: ${forced.reason}`);
      if (best.isStrong) parts.push('Strong subject in the teacher\'s profile (STF-17)');
      if (best.hasSameSubject) parts.push('Same-subject reuse (STF-6)');
      parts.push(`Seniority & load order (STF-11, ${best.projectedTotal}/${tr.allowed} hrs)`);
      commitTeacherAssignment(
        best.tId,
        task.cls,
        task.sub,
        task.comp,
        parts.join('; '),
        task.combinedGroupId,
        forced ? { replacedPreviousTeacherId: forced.previousTeacherId, replacementReason: forced.reason } : {}
      );
    } else {
      // GEN-7: NEVER overload or invent placeholder teacher — record unplaced with reason & shortfall
      const shortfallMsg = !eligibleTeachers.length
        ? 'No eligible faculty available in department (GEN-7)'
        : (forced
          ? `${forced.reason}; no alternative faculty within weekly/class limits`
          : `All ${eligibleTeachers.length} faculty reached allowed workload or 2-subject class limit (STF-5/STF-2/GEN-7)`);
      result.unplaced.push({
        classId: task.cls._id || task.clsId,
        className: task.cls.name || task.cls.section || task.clsId,
        subjectId: task.sub._id || task.subId,
        subjectName: task.subName,
        subjectCode: task.subCode,
        component: task.comp.type,
        shortfall: task.comp.slots,
        reason: shortfallMsg,
        nearestWayOut: eligibleTeachers.length
          ? 'Reallocate an extra period or adjust WorkloadPolicy / cross-department share'
          : 'Add or assign faculty before running Autogen'
      });
    }
  }

  // Final facultyWorkloads summary using workloadService
  for (const tId of Object.keys(facultyTracker)) {
    const tr = facultyTracker[tId];
    const finalLoad = simulateTotalLoadWithCandidate(
      tId,
      tr.externalSlots,
      tr.assignedItems,
      null,
      saturdayMode,
      classTimingSets
    );
    result.facultyWorkloads[tId] = {
      teacherId: tr.teacher._id || tr.teacher.id,
      name: tr.teacher.name,
      designation: tr.teacher.designation,
      allowed: tr.allowed,
      assigned: finalLoad.workload,
      prepLoad: finalLoad.prepLoad,
      totalLoad: finalLoad.totalLoad,
      headroom: tr.allowed - finalLoad.totalLoad
    };
  }

  return result;
}

/**
 * Locks proposed staff allocations into Development draft ONLY (GEN-8).
 * NEVER writes to live M.CurriculumAssignment until go-live publish runs.
 */
async function lockAllocations({ batch, deptId, workspaceId = null, allocations = [], user = null, workspaceDraft = null }) {
  const normalized = (allocations || [])
    .filter(a => a && a.classId && a.subjectId)
    .map(a => ({
      classId: a.classId,
      subjectId: a.subjectId,
      subjectName: a.subjectName || '',
      subjectCode: a.subjectCode || '',
      component: a.component || 'theory',
      periodsPerWeek: Number(a.periodsPerWeek) || 5,
      staffId: a.staffId || null,
      staffName: a.staffName || '',
      isSupporting: Boolean(a.isSupporting),
      reason: a.reason || '',
      lockedAt: new Date()
    }));

  // In-memory / fixture mode
  if (workspaceDraft && typeof workspaceDraft === 'object') {
    workspaceDraft.draftAllocations = normalized;
    if (!Array.isArray(workspaceDraft.staffLinks)) workspaceDraft.staffLinks = [];
    for (const al of normalized) {
      if (!al.staffId) continue;
      const idx = workspaceDraft.staffLinks.findIndex(
        l => String(l.classId) === String(al.classId) && String(l.subjectId) === String(al.subjectId) && (l.part || 'theory') === al.component
      );
      const entry = {
        classId: String(al.classId),
        subjectId: String(al.subjectId),
        part: al.component === 'lab' ? 'lab' : 'theory',
        teacherId: String(al.staffId)
      };
      if (idx >= 0) workspaceDraft.staffLinks[idx] = entry;
      else workspaceDraft.staffLinks.push(entry);
    }
    return {
      ok: true,
      message: `Locked ${normalized.length} staff choice(s) into Development draft (GEN-8).`,
      count: normalized.length,
      storedIn: 'draft',
      allocations: normalized
    };
  }

  const isDbConnected = (mongoose.connection && mongoose.connection.readyState === 1);
  if (!isDbConnected) {
    return {
      ok: true,
      message: `Locked ${normalized.length} staff choice(s) in draft state (offline/test mode, GEN-8).`,
      count: normalized.length,
      storedIn: 'draft',
      allocations: normalized
    };
  }

  // Persist ONLY inside Development workspace / WorkspaceClassDraft (never CurriculumAssignment!)
  let ws = null;
  if (workspaceId && M.TimetableWorkspace) {
    ws = await M.TimetableWorkspace.findById(workspaceId);
  } else if (deptId && M.TimetableWorkspace) {
    ws = await M.TimetableWorkspace.findOne({ deptId, status: 'open', 'targetTerm.half': { $nin: ['Odd', 'Even'] } }).sort({ updatedAt: -1 });
  }

  if (ws) {
    ws.draftAllocations = normalized;
    ws.lastActivityAt = new Date();
    await ws.save();

    if (M.WorkspaceClassDraft) {
      const byClass = new Map();
      for (const al of normalized) {
        const cId = String(al.classId);
        if (!byClass.has(cId)) byClass.set(cId, []);
        byClass.get(cId).push(al);
      }
      for (const [cId, classAllocs] of byClass.entries()) {
        await M.WorkspaceClassDraft.findOneAndUpdate(
          { workspaceId: ws._id, classId: cId },
          { $set: { draftAllocations: classAllocs } },
          { upsert: false }
        );
      }
    }
  } else if (M.AutoGenDraft) {
    await M.AutoGenDraft.findOneAndUpdate(
      { batch: normalizeYearRange(batch || ''), ...(deptId ? { deptId } : {}), status: { $in: ['active', 'saved'] } },
      { $set: { 'contents.draftAllocations': normalized } },
      { upsert: false }
    );
  }

  await logAction({
    action: 'LOCK_STAFF_ALLOCATIONS',
    category: 'TIMETABLE',
    details: { batch, deptId, workspaceId: ws ? ws._id : null, lockedCount: normalized.length, storedIn: 'draft' },
    user: user || { name: 'System' }
  });

  return {
    ok: true,
    message: `Staff choices stored in Development workspace draft (${normalized.length} entries; live links untouched until go-live, GEN-8).`,
    count: normalized.length,
    storedIn: 'draft',
    workspaceId: ws ? ws._id : null
  };
}

module.exports = {
  getTeacherAllowedLoad,
  computeSeniorityScore,
  proposeAllocations,
  lockAllocations,
  simulateTotalLoadWithCandidate
};
