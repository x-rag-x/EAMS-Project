/**
 * services/submitChecks.js
 * Phase 8.3 (Rule PUB-3):
 * Runs the nine named readiness checks before a TimetableCommit is submitted to HoD approval,
 * built from services/ttChecks.js (and public/js/shared/ttRules.shared.js) plus validateEffectiveDate.
 */

'use strict';

const M = require('../models');
const TTBlocks = require('../utils/spanBlocks');
const ttChecks = require('./ttChecks');
const ttAccess = require('./ttAccess');
const ttRulebook = require('./ttRulebook');
const timingSetsService = require('./timingSets.service');
const { targetOf } = require('./terms/target');
const { todayIST } = require('../utils/institutionTime');
const {
  validateEffectiveDate,
  normalizeRomanYear,
  parseDateKey
} = require('../public/js/shared/ttEffectiveDate.shared');

const SUBMIT_INTEGRITY_HARD_RULE_IDS = new Set([
  'STF-4',  // Teacher clock clash
  'HALL-2', // Hall clock clash
  'ROLE-4', // Complete teacher assignment (no empty or unresolved service-dept slots)
  'HALL-1', // Complete hall assignment
  'PER-6',  // Combined class uniformity across sibling sections
  'PUB-9',  // All sections of a combined class included in push
  'PUB-2',  // Effective date required
  'PUB-8'   // Effective date bounds (>=7d, working day, no exam)
]);

const SUBMIT_CHECK_DEFS = [
  {
    id: 'periodCount',
    label: 'Period count',
    ruleIds: ['TIM-3', 'TIM-4', 'TIM-5', 'TIM-7', 'SAT-4']
  },
  {
    id: 'teacherClash',
    label: 'Teacher clash',
    ruleIds: ['STF-4']
  },
  {
    id: 'hallClash',
    label: 'Hall clash',
    ruleIds: ['HALL-2']
  },
  {
    id: 'workload',
    label: 'Workload',
    ruleIds: ['STF-5', 'STF-8', 'STF-9', 'STF-10', 'STF-13', 'STF-14', 'STF-16']
  },
  {
    id: 'staffing',
    label: 'Staffing',
    ruleIds: ['STF-1', 'STF-2', 'STF-3']
  },
  {
    id: 'doublesAndLabs',
    label: 'Doubles and labs',
    ruleIds: ['PER-1', 'PER-2', 'PER-3', 'PER-4', 'PER-5', 'PER-7', 'PER-9', 'PER-10', 'PER-11', 'PER-12', 'PER-16']
  },
  {
    id: 'combinedClasses',
    label: 'Combined classes',
    ruleIds: ['PER-6', 'PER-8', 'PER-14', 'PER-15', 'PUB-9']
  },
  {
    id: 'completeness',
    label: 'Completeness',
    ruleIds: ['ROLE-4', 'HALL-1']
  },
  {
    id: 'effectiveDate',
    label: 'Effective date',
    ruleIds: ['PUB-2', 'PUB-8']
  }
];

function groupFindingsIntoNineChecks(findings = [], effResult = null, enabledRules = null) {
  const pub3Active = ttRulebook.isEnabledInMap(enabledRules, 'PUB-3');
  return SUBMIT_CHECK_DEFS.map(def => {
    if (def.id === 'effectiveDate') {
      const f = (!effResult || effResult.ok)
        ? []
        : [{
            id: effResult.code || 'PUB-8',
            level: 'Hard',
            when: 'submit',
            message: effResult.reason || 'Invalid effective date'
          }];
      return {
        id: def.id,
        label: def.label,
        ok: f.length === 0,
        findings: f
      };
    }

    const ruleSet = new Set(def.ruleIds);
    const matching = findings.filter(f => f && ruleSet.has(String(f.id || '').toUpperCase()) && ttRulebook.isEnabledInMap(enabledRules, f.id));
    const mappedFindings = matching.map(f => {
      const ruleId = String(f.id || '').toUpperCase();
      const rawLevel = f.level || 'Hard';
      // D1 Option B + Stage 1 safety: Submit integrity rules always hard-block and are never downgraded even if a stale saved map has PUB-3: false.
      const isIntegrityBlock = SUBMIT_INTEGRITY_HARD_RULE_IDS.has(ruleId);
      let effectiveLevel = (rawLevel === 'Hard' && !isIntegrityBlock)
        ? 'Warning'
        : rawLevel;
      if (!pub3Active && effectiveLevel === 'Hard' && !isIntegrityBlock) {
        effectiveLevel = 'Warning';
      }
      return {
        id: f.id,
        level: effectiveLevel,
        when: f.when || 'submit',
        message: f.message,
        ...(f.slot ? { slot: f.slot } : {}),
        ...(f.details ? { details: f.details } : {})
      };
    });
    const hardCount = mappedFindings.filter(f => f.level === 'Hard').length;
    return {
      id: def.id,
      label: def.label,
      ok: hardCount === 0,
      findings: mappedFindings
    };
  });
}

/** Looks classes up by id or name. `resolveId` takes an id, a name or a class-like object; null when unknown. */
function classIndex(allClasses, allDrafts) {
  const classNameToId = new Map();
  const classIdToName = new Map();
  for (const c of allClasses) {
    if (!c) continue;
    const id = String(c._id);
    if (c.name) classNameToId.set(String(c.name).trim().toLowerCase(), id);
    classIdToName.set(id, c.name || id);
  }
  for (const d of allDrafts) {
    if (!d) continue;
    const id = String(d.classId);
    if (d.className) {
      classNameToId.set(String(d.className).trim().toLowerCase(), id);
      if (!classIdToName.has(id)) classIdToName.set(id, d.className);
    }
  }

  const resolveId = (raw) => {
    if (!raw) return null;
    if (typeof raw === 'object') {
      if (raw.classId) return String(raw.classId);
      if (raw._id) return String(raw._id);
      if (raw.id) return String(raw.id);
      if (raw.name) return classNameToId.get(String(raw.name).trim().toLowerCase()) || null;
      return null;
    }
    const s = String(raw).trim();
    if (classIdToName.has(s)) return s;
    return classNameToId.get(s.toLowerCase()) || null;
  };

  return { classIdToName, resolveId };
}

async function resolveCombinedMemberInfo(workspaceId, initialClassIds = []) {
  const initialSet = new Set((initialClassIds || []).map(String));
  const targetIds = [...initialSet];
  const addedCombinedClasses = [];
  const missingMemberDrafts = [];

  if (!ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find')) {
    return { targetIds, addedCombinedClasses, missingMemberDrafts };
  }

  const draftsQ = M.WorkspaceClassDraft.find({ workspaceId });
  const allDrafts = (typeof draftsQ?.lean === 'function' ? await draftsQ.lean() : await draftsQ) || [];
  const classesQ = ttAccess.isModelQueryable(M.Class, 'find') ? M.Class.find({}) : null;
  const allClasses = classesQ ? ((typeof classesQ.lean === 'function' ? await classesQ.lean() : await classesQ) || []) : [];

  const { classIdToName, resolveId } = classIndex(allClasses, allDrafts);
  const draftMap = new Map(allDrafts.map(d => [String(d.classId), d]));
  const combinedGroups = new Set();

  let changed = true;
  while (changed) {
    changed = false;
    for (const cId of [...initialSet]) {
      const d = draftMap.get(cId);
      if (!d) continue;
      for (const b of TTBlocks.blocksOf(d.grid || [])) {
        if (!b) continue;
        if (b.combinedGroupId) combinedGroups.add(String(b.combinedGroupId));
        const refs = [
          ...(b.combinedOwnerClassId ? [b.combinedOwnerClassId] : []),
          ...(Array.isArray(b.combinedWith) ? b.combinedWith : [])
        ];
        for (const ref of refs) {
          const sibId = resolveId(ref);
          const sibName = sibId ? (classIdToName.get(sibId) || sibId) : String(ref?.name || ref || '');
          if (sibId && !initialSet.has(sibId)) {
            if (!draftMap.has(sibId)) {
              missingMemberDrafts.push({ sourceClassId: cId, memberClassId: sibId, memberName: sibName });
            } else {
              initialSet.add(sibId);
              targetIds.push(sibId);
              addedCombinedClasses.push({ classId: sibId, className: sibName });
              changed = true;
            }
          }
        }
      }
    }

    for (const d of allDrafts) {
      const dId = String(d.classId);
      if (initialSet.has(dId)) continue;
      const matches = TTBlocks.blocksOf(d.grid || []).some(b => {
        if (!b) return false;
        if (b.combinedGroupId && combinedGroups.has(String(b.combinedGroupId))) return true;
        if (Array.isArray(b.combinedWith)) {
          return b.combinedWith.some(x => {
            const rid = resolveId(x);
            return rid && initialSet.has(rid);
          });
        }
        return false;
      });
      if (matches) {
        initialSet.add(dId);
        targetIds.push(dId);
        addedCombinedClasses.push({ classId: dId, className: classIdToName.get(dId) || d.className || dId });
        changed = true;
      }
    }
  }

  return { targetIds, addedCombinedClasses, missingMemberDrafts };
}

/**
 * The day a push for a coming semester takes effect: always the first day of that semester. The lead time of PUB-8 is
 * not asked again once that day has come or a switch was blocked, or a fix after a blocked switch would close the batch for another week.
 */
function newTermDate(target, classDocs) {
  const without = classDocs.filter(c => !target.termOf(c));
  if (without.length) return { problem: `The semester ${target.label} of ${without.map(c => c.name).join(', ')} has no dates yet. Enter them on Manage, Years.` };
  const days = [...new Set(classDocs.map(c => target.termOf(c).startDate))];
  if (days.length > 1) return { problem: `These classes start the new semester on different days (${days.sort().join(', ')}). Send one batch at a time.` };
  const blocked = classDocs.some(c => (target.termOf(c).history || []).some(h => ['switch blocked', 'switch undone'].includes(h.change)));
  return { dateKey: days[0] || '', arrived: Boolean(days[0]) && (blocked || days[0] <= todayIST()) };
}

/**
 * Evaluate all nine PUB-3 submit checks across target classes and effective date.
 * `atGoLive`: the date was checked when the push was sent, and is not judged again on the night itself.
 * `moving`: the batches that change semester with this push, when the switch job asks.
 */
async function evaluateSubmitChecks({
  workspaceId,
  classIds = [],
  effectiveDate = '',
  expandCombined = true,
  now = new Date(),
  calendarContext = null,
  minLeadDays = null,
  enabledRules: overrideEnabledRules = null,
  atGoLive = false,
  moving = null
} = {}) {
  const enabledRules = overrideEnabledRules || await ttRulebook.getEnabledRulesMap();
  await timingSetsService.getTimingSets();
  const pub2Enabled = ttRulebook.isEnabledInMap(enabledRules, 'PUB-2');
  const pub8Enabled = ttRulebook.isEnabledInMap(enabledRules, 'PUB-8');
  const pub9Enabled = ttRulebook.isEnabledInMap(enabledRules, 'PUB-9');

  let effectiveClassIds = [...new Set((classIds || []).map(String).filter(Boolean))];
  let addedCombinedClasses = [];
  let missingMemberDrafts = [];

  if (expandCombined && pub9Enabled) {
    const resolved = await resolveCombinedMemberInfo(workspaceId, effectiveClassIds);
    effectiveClassIds = resolved.targetIds;
    addedCombinedClasses = resolved.addedCombinedClasses;
    missingMemberDrafts = resolved.missingMemberDrafts;
  }

  // Load drafts for per-class metadata and missing-member PUB-9 verification
  let drafts = [];
  if (ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'find') && effectiveClassIds.length) {
    const dq = M.WorkspaceClassDraft.find({ workspaceId, classId: { $in: effectiveClassIds } });
    drafts = (typeof dq?.lean === 'function' ? await dq.lean() : await dq) || [];
  }
  const draftMap = new Map(drafts.map(d => [String(d.classId), d]));

  // Load calendar context once unless provided
  let calCtx = calendarContext;
  if (!calCtx) {
    let classDocs = [];
    if (effectiveClassIds.length && ttAccess.isModelQueryable(M.Class, 'find')) {
      const cq = M.Class.find({ _id: { $in: effectiveClassIds } });
      classDocs = (typeof cq?.lean === 'function' ? await cq.lean() : await cq) || [];
    }
    const classYears = [...new Set(classDocs.map(c => normalizeRomanYear(c?.year)).filter(Boolean))];
    let calendarRows = [];
    if (ttAccess.isModelQueryable(M.CalendarDay, 'find')) {
      const calQ = M.CalendarDay.find({});
      calendarRows = (typeof calQ?.lean === 'function' ? await calQ.lean() : await calQ) || [];
    }
    let exams = [];
    if (ttAccess.isModelQueryable(M.Exam, 'find')) {
      const exQ = M.Exam.find({ status: { $in: ['upcoming', 'ongoing'] } });
      exams = (typeof exQ?.lean === 'function' ? await exQ.lean() : await exQ) || [];
    }
    calCtx = { classDocs, classYears, calendarRows, exams };
  }

  const target = workspaceId ? await targetOf(workspaceId) : null;
  const newTerm = target ? newTermDate(target, calCtx.classDocs || []) : null;
  if (target) {
    effectiveDate = newTerm.dateKey || '';
    calCtx = { ...calCtx, classYears: [...new Set((calCtx.classDocs || []).map(c => normalizeRomanYear(target.asTarget(c).year)).filter(Boolean))] };
  }

  const isProjectDev = process.env.NODE_ENV === 'development';
  const resolvedMinLeadDays = Number.isFinite(Number(minLeadDays)) && minLeadDays !== null
    ? Number(minLeadDays)
    : (isProjectDev ? 0 : 7);

  let effResult;
  if (newTerm && newTerm.problem) {
    effResult = { ok: false, code: 'TERM_NOT_PLANNED', reason: newTerm.problem, dateKey: '' };
  } else if ((newTerm && newTerm.arrived) || (atGoLive && parseDateKey(effectiveDate))) {
    effResult = { ok: true, code: null, reason: '', dateKey: parseDateKey(effectiveDate) };
  } else if (!pub2Enabled) {
    effResult = { ok: true, code: null, reason: '', dateKey: parseDateKey(effectiveDate) || '' };
  } else if (!pub8Enabled) {
    const parsedKey = parseDateKey(effectiveDate);
    if (!effectiveDate || !parsedKey) {
      effResult = { ok: false, code: 'PUB-2', reason: 'Effective date is required (Rule PUB-2)', dateKey: '' };
    } else {
      effResult = { ok: true, code: null, reason: '', dateKey: parsedKey };
    }
  } else {
    effResult = validateEffectiveDate(
      effectiveDate,
      now,
      calCtx.calendarRows || [],
      { classYears: calCtx.classYears || [], exams: calCtx.exams || [], minLeadDays: resolvedMinLeadDays, allowAnyDate: isProjectDev }
    );
  }

  const perClassResults = [];
  const allFindings = [];
  const submittedSet = new Set(effectiveClassIds);

  for (const cId of effectiveClassIds) {
    const draft = draftMap.get(String(cId));
    const cName = draft?.className || (calCtx.classDocs || []).find(c => String(c._id) === String(cId))?.name || String(cId);
    let evalRes = { ok: true, hardBlocks: [], warnings: [], preferences: [], all: [] };

    if (!draft) {
      evalRes = {
        ok: !pub9Enabled,
        hardBlocks: pub9Enabled ? [{ id: 'PUB-9', level: 'Hard', when: 'submit', message: `Class ${cName} has no draft in this workspace yet` }] : [],
        warnings: [],
        preferences: [],
        all: pub9Enabled ? [{ id: 'PUB-9', level: 'Hard', when: 'submit', message: `Class ${cName} has no draft in this workspace yet` }] : []
      };
    } else {
      evalRes = await ttChecks.evaluateDraft(workspaceId, cId, 'both', { enforceCompleteness: true, enabledRules, moving });
    }

    const classFindings = [...(evalRes.all || [])];

    // Enforce PUB-9 explicitly when enabled
    if (pub9Enabled) {
      for (const mm of missingMemberDrafts) {
        if (String(mm.sourceClassId) === String(cId)) {
          classFindings.push({
            id: 'PUB-9',
            level: 'Hard',
            when: 'submit',
            message: `Combined sibling class ${mm.memberName || mm.memberClassId} must have a draft and be included in this submit`
          });
        }
      }

      if (!expandCombined && draft) {
        const allClsMap = new Map((calCtx.classDocs || []).map(c => [String(c.name || '').trim().toLowerCase(), String(c._id)]));
        for (const b of TTBlocks.blocksOf(draft.grid || [])) {
          if (!b || !Array.isArray(b.combinedWith)) continue;
          for (const mem of b.combinedWith) {
            const mStr = typeof mem === 'object' ? String(mem.classId || mem._id || mem.id || mem.name || '') : String(mem);
            const resolvedId = allClsMap.get(mStr.toLowerCase()) || mStr;
            if (resolvedId && !submittedSet.has(resolvedId)) {
              classFindings.push({
                id: 'PUB-9',
                level: 'Hard',
                when: 'submit',
                message: `Combined member section ${mStr} must be submitted together with ${cName}`
              });
            }
          }
        }
      }
    }

    const classChecks = groupFindingsIntoNineChecks(classFindings, effResult, enabledRules);
    const classHard = classChecks.flatMap(ch => ch.findings.filter(f => f.level === 'Hard'));
    const classWarnings = classChecks.flatMap(ch => ch.findings.filter(f => f.level === 'Warning'));
    const classOk = classChecks.every(ch => ch.ok);

    allFindings.push(...classFindings);
    perClassResults.push({
      classId: cId,
      className: cName,
      ok: classOk,
      checks: classChecks,
      hardBlocks: classHard,
      warnings: classWarnings,
      findings: classHard.map(f => ({ id: f.id, message: f.message }))
    });
  }

  // If no classes passed, still build the 9 overall checks (effectiveDate checked)
  const overallChecks = groupFindingsIntoNineChecks(allFindings, effResult, enabledRules);
  const allPassed = perClassResults.length > 0 && overallChecks.every(c => c.ok);
  const hardBlocks = overallChecks.flatMap(c => c.findings.filter(f => f.level === 'Hard'));
  const warnings = overallChecks.flatMap(c => c.findings.filter(f => f.level === 'Warning'));

  return {
    ok: allPassed,
    code: allPassed ? null : (overallChecks.every(c => c.id === 'effectiveDate' ? !c.ok : c.ok) ? (effResult.code || 'PUB-8') : 'SUBMIT_BLOCKED_BY_RULES'),
    checks: overallChecks,
    classes: perClassResults,
    hardBlocks,
    warnings,
    classIds: effectiveClassIds,
    addedCombinedClasses,
    effectiveDateKey: effResult.dateKey || parseDateKey(effectiveDate) || '',
    effectiveDateResult: effResult
  };
}

async function loadCalendarContextForClasses(classIds = []) {
  let classDocs = [];
  if (classIds.length && ttAccess.isModelQueryable(M.Class, 'find')) {
    const clsQ = M.Class.find({ _id: { $in: classIds } });
    classDocs = (typeof clsQ?.lean === 'function' ? await clsQ.lean() : await clsQ) || [];
  }
  const classYears = [...new Set(classDocs.map(c => normalizeRomanYear(c?.year)).filter(Boolean))];

  // lookupFailed: a lookup that errored (as opposed to finding nothing). Submit & late-approval must not read that as "no holidays".
  let lookupFailed = false;
  let calendarRows = [];
  if (ttAccess.isModelQueryable(M.CalendarDay, 'find')) {
    try {
      const calQ = M.CalendarDay.find({});
      calendarRows = (typeof calQ?.lean === 'function' ? await calQ.lean() : await calQ) || [];
    } catch {
      calendarRows = [];
      lookupFailed = true;
    }
  }

  let exams = [];
  if (ttAccess.isModelQueryable(M.Exam, 'find')) {
    try {
      const exQ = M.Exam.find({ status: { $in: ['upcoming', 'ongoing'] } });
      exams = (typeof exQ?.lean === 'function' ? await exQ.lean() : await exQ) || [];
    } catch {
      exams = [];
      lookupFailed = true;
    }
  }

  return { classDocs, classYears, calendarRows, exams, lookupFailed };
}

module.exports = {
  classIndex,
  newTermDate,
  SUBMIT_CHECK_DEFS,
  SUBMIT_INTEGRITY_HARD_RULE_IDS,
  loadCalendarContextForClasses,
  evaluateSubmitChecks,
  groupFindingsIntoNineChecks
};
