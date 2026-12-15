/**
 * services/matrixOpsValidator.js
 * Structural + permission (PER-12 / PER-14) validation for manual Matrix edits.
 *
 * Manual Matrix edits do NOT enforce scheduling rules (PER-5, STF-*, HALL-*, etc.).
 * Those rules live in AutoGen. This validator ensures only:
 * 1. Target cell is structurally on the grid (Monday–Saturday, integer period 1..maxPeriod,
 *    period + span - 1 <= maxPeriod, not a break period), except clears on out-of-range cells.
 * 2. Caller passes PER-12 / PER-14 permission checks (fail-closed 503 if verifier throws).
 */
'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const ttChecks = require('./ttChecks');
const ttRulebook = require('./ttRulebook');
const TTTime = require('../public/js/shared/ttTime.shared');
const TTBlocks = require('../public/js/shared/ttBlocks.shared');
const { timingSetCodeForYear } = require('../utils/timingSet');

const OBJECT_ID = /^[0-9a-f]{24}$/i;
const VALID_DAYS = new Set(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']);

function isModelQueryable(model, method = 'find') {
  if (!model || typeof model[method] !== 'function') return false;
  if (mongoose.connection && mongoose.connection.readyState === 1) return true;
  return Object.prototype.hasOwnProperty.call(model, method) ||
    (mongoose.Model && model[method] !== mongoose.Model[method]);
}

async function safeExec(q) {
  if (!q) return [];
  let res = q;
  if (typeof res.lean === 'function') res = res.lean();
  else if (typeof res.select === 'function') {
    res = res.select();
    if (res && typeof res.lean === 'function') res = res.lean();
  }
  if (res && typeof res.exec === 'function') return res.exec();
  return res;
}

async function safeFind(model, filter = {}) {
  if (!isModelQueryable(model, 'find')) return [];
  try {
    const out = await safeExec(model.find(filter));
    return Array.isArray(out) ? out : [];
  } catch {
    return [];
  }
}

function parseSlotKey(key) {
  if (typeof key !== 'string') return { day: undefined, period: undefined };
  const idx = key.indexOf('_');
  if (idx <= 0) return { day: undefined, period: undefined };
  const day = key.slice(0, idx);
  const rawPeriod = key.slice(idx + 1);
  const period = rawPeriod === '' ? undefined : Number(rawPeriod);
  return { day, period };
}

function resolveOpType(op) {
  return String(op.type || op.op || 'slot.set').toLowerCase().trim();
}

function isClearOp(op) {
  const opType = resolveOpType(op);
  if (opType === 'slot.clear' || opType === 'clear') return true;
  if ((opType === 'slot.set' || opType === 'set') && op.after === null && op.slot === undefined) return true;
  if (opType === 'autogen' && op.decision === 'rejected') return true;
  return false;
}

function isMoveOp(op) {
  const opType = resolveOpType(op);
  return opType === 'slot.move' || opType === 'move';
}

function resolveTimingMetaForClass(classDoc, timingSets = []) {
  let matchedSet = null;
  if (classDoc && timingSets.length > 0) {
    matchedSet = TTTime.selectTimingSet(classDoc, timingSets);
  }
  if (!matchedSet) {
    const fallbackCode = classDoc?.timingSetCode || timingSetCodeForYear(classDoc?.year) || 'SET_1';
    matchedSet = TTTime.getTimingSet(fallbackCode);
  }

  const periods = Array.isArray(matchedSet?.periods) ? matchedSet.periods : [];
  const teachingNums = periods
    .filter(p => p && !p.isBreak)
    .map(p => Number(p.periodNumber ?? p.number))
    .filter(n => Number.isFinite(n) && n >= 1);

  const maxPeriod = teachingNums.length > 0
    ? Math.max(...teachingNums)
    : TTBlocks.DEFAULT_MAX_PERIOD;

  const breakPeriods = new Set(
    periods
      .filter(p => p && p.isBreak === true)
      .map(p => Number(p.periodNumber ?? p.number))
      .filter(n => Number.isFinite(n) && n >= 1)
  );

  return { maxPeriod, breakPeriods };
}

function resolveDestination(op, baseSlots, fallbackClassId) {
  const fromKey = parseSlotKey(op.slotKey || op.key);
  const classId = String(op.classId || fallbackClassId || '');

  if (isMoveOp(op)) {
    const fromDay = op.from?.day ?? op.before?.day ?? op.fromDay ?? fromKey.day;
    const rawFromPeriod = op.from?.period ?? op.before?.period ?? op.fromPeriod ?? fromKey.period;
    const fromPeriod = rawFromPeriod === undefined || rawFromPeriod === null ? NaN : Number(rawFromPeriod);
    const movingBlock = baseSlots.find(b =>
      String(b.classId) === classId &&
      String(b.day) === String(fromDay) &&
      Number(b.period) === fromPeriod
    );

    const day = op.to?.day ?? op.after?.day ?? op.day;
    const rawPeriod = op.to?.period !== undefined
      ? op.to.period
      : (op.after?.period !== undefined ? op.after.period : op.period);
    const period = rawPeriod === undefined || rawPeriod === null || rawPeriod === '' ? NaN : Number(rawPeriod);
    const rawSpan = op.after?.span ?? op.slot?.span ?? movingBlock?.span ?? 1;
    const span = Number(rawSpan);
    return { day, period, span, classId };
  }

  const slotObj = op.after || op.slot || {};
  const day = op.day ?? slotObj.day ?? fromKey.day;
  const rawPeriod = op.period !== undefined
    ? op.period
    : (slotObj.period !== undefined ? slotObj.period : fromKey.period);
  const period = rawPeriod === undefined || rawPeriod === null || rawPeriod === '' ? NaN : Number(rawPeriod);
  const rawSpan = slotObj.span ?? 1;
  const span = Number(rawSpan);
  return { day, period, span, classId };
}

function expandOpsForPermissionChecks(ops, baseSlots, fallbackClassId) {
  const out = [];
  for (const op of ops) {
    if (!op) continue;
    const cId = String(op.classId || fallbackClassId || '');
    if (isMoveOp(op)) {
      const fromKey = parseSlotKey(op.fromSlotKey || op.slotKey);
      const fromDay = op.from?.day ?? op.before?.day ?? op.fromDay ?? fromKey.day;
      const fromPeriod = Number(op.from?.period ?? op.before?.period ?? op.fromPeriod ?? fromKey.period);
      const dest = resolveDestination(op, baseSlots, cId);
      const movingBlock = baseSlots.find(b =>
        String(b.classId) === cId && String(b.day) === String(fromDay) && Number(b.period) === fromPeriod
      );
      out.push({
        type: 'slot.clear',
        classId: cId,
        day: fromDay,
        period: fromPeriod,
        before: movingBlock || op.before || null,
        after: null
      });
      out.push({
        type: 'slot.set',
        classId: cId,
        day: dest.day,
        period: dest.period,
        after: op.after || movingBlock || null
      });
    } else {
      const fromKey = parseSlotKey(op.slotKey || op.key);
      const slotObj = op.after || op.slot || {};
      const day = op.day ?? slotObj.day ?? fromKey.day;
      const period = op.period !== undefined ? op.period : (slotObj.period !== undefined ? slotObj.period : fromKey.period);
      out.push({
        ...op,
        classId: cId,
        type: isClearOp(op) ? 'slot.clear' : 'slot.set',
        day,
        period,
        after: isClearOp(op) ? null : (op.after || op.slot || null)
      });
    }
  }
  return out;
}

/**
 * Validates manual Matrix edits structurally and checks PER-12/PER-14 permissions.
 *
 * @param {Object} draftRef - { workspaceId, draftId, classId, draft, workspace }
 * @param {Array<Object>} ops - Array of proposed edit operations
 * @param {Object} [opts] - { caller, workspaceDeptId }
 * @returns {Promise<{ ok: true } | { ok: false, status: number, code: string, error: string, findings?: Array }>}
 */
async function validateManualOps(draftRef = {}, ops = [], opts = {}) {
  if (!Array.isArray(ops) || ops.length === 0) {
    return { ok: true };
  }

  const workspaceId = draftRef.workspaceId || null;
  const fallbackClassId = draftRef.classId ? String(draftRef.classId) : '';
  const classIds = [...new Set([
    ...(fallbackClassId ? [fallbackClassId] : []),
    ...ops.filter(o => o && o.classId).map(o => String(o.classId))
  ])].filter(Boolean);

  const validClassOids = classIds.filter(id => OBJECT_ID.test(id));

  // Load workspace drafts, production fallback, class docs, and timing sets safely
  const draftFilter = workspaceId
    ? (classIds.length ? { workspaceId, classId: { $in: classIds } } : { workspaceId })
    : null;

  const [workspaceDrafts, classDocs, timingSets] = await Promise.all([
    draftFilter ? safeFind(M.WorkspaceClassDraft, draftFilter) : Promise.resolve([]),
    validClassOids.length ? safeFind(M.Class, { _id: { $in: validClassOids } }) : Promise.resolve([]),
    safeFind(M.TimingSet, {})
  ]);

  const draftMap = new Map(workspaceDrafts.map(d => [String(d.classId), d]));
  if (draftRef.draft && fallbackClassId && !draftMap.has(fallbackClassId)) {
    draftMap.set(fallbackClassId, draftRef.draft);
  }

  const missingProdIds = classIds.filter(id => !draftMap.has(id) && OBJECT_ID.test(id));
  const prodDocs = missingProdIds.length
    ? await safeFind(M.SectionTimetable, { classId: { $in: missingProdIds } })
    : [];
  const prodMap = new Map(prodDocs.map(p => [String(p.classId), p]));

  const baseSlots = [];
  for (const cId of classIds) {
    const d = draftMap.get(cId);
    if (d && Array.isArray(d.grid)) {
      for (const b of TTBlocks.blocksOf(d.grid)) {
        baseSlots.push({ ...b, classId: String(b.classId || cId) });
      }
      continue;
    }
    const p = prodMap.get(cId);
    if (p && p.slots) {
      for (const b of TTBlocks.blocksOf(p.slots)) {
        baseSlots.push({ ...b, classId: String(b.classId || cId) });
      }
    }
  }

  const classMap = new Map(classDocs.map(c => [String(c._id), c]));
  const timingMetaCache = new Map();
  const getTimingMeta = (cId) => {
    if (!timingMetaCache.has(cId)) {
      timingMetaCache.set(cId, resolveTimingMetaForClass(classMap.get(cId) || null, timingSets));
    }
    return timingMetaCache.get(cId);
  };

  // Collect combined subject ObjectIds for PER-14 verification
  const subjectIds = new Set();
  for (const b of baseSlots) {
    if (b && (b.combinedGroupId || b.kind === 'combined') && b.subjectId && OBJECT_ID.test(String(b.subjectId))) {
      subjectIds.add(String(b.subjectId));
    }
  }
  for (const op of ops) {
    const after = op && (op.after || op.slot);
    if (after && (after.combinedGroupId || after.kind === 'combined') && after.subjectId && OBJECT_ID.test(String(after.subjectId))) {
      subjectIds.add(String(after.subjectId));
    }
  }

  // 1. Structural grid bounds check (skip for clears so legacy out-of-range cells stay removable)
  for (const op of ops) {
    if (!op || isClearOp(op)) continue;

    const { day, period, span, classId } = resolveDestination(op, baseSlots, fallbackClassId);
    const { maxPeriod, breakPeriods } = getTimingMeta(classId);

    if (!day || !VALID_DAYS.has(String(day))) {
      return {
        ok: false,
        status: 400,
        code: 'OFF_GRID',
        error: `Invalid day "${day || ''}". Day must be Monday through Saturday.`
      };
    }

    if (!Number.isInteger(period) || period < 1 || period > maxPeriod) {
      return {
        ok: false,
        status: 400,
        code: 'OFF_GRID',
        error: `Period ${period} is outside grid bounds (1..${maxPeriod}).`
      };
    }

    if (!Number.isInteger(span) || span < 1 || (period + span - 1) > maxPeriod) {
      return {
        ok: false,
        status: 400,
        code: 'OFF_GRID',
        error: `Session starting at period ${period} with span ${span} exceeds last period (${maxPeriod}).`
      };
    }

    for (let p = period; p < period + span; p++) {
      if (breakPeriods.has(p)) {
        return {
          ok: false,
          status: 400,
          code: 'OFF_GRID',
          error: `Period ${p} is marked as a break period.`
        };
      }
    }
  }

  // 2. Permission check (PER-12 / PER-14, fail-closed 503 if verifier throws)
  const subjects = subjectIds.size > 0
    ? await safeFind(M.Subject, { _id: { $in: [...subjectIds] } })
    : [];

  const permOps = expandOpsForPermissionChecks(ops, baseSlots, fallbackClassId);
  const workspaceDeptId = opts.workspaceDeptId || (draftRef.workspace && draftRef.workspace.deptId) || null;

  let denied;
  try {
    const enabledRules = opts.enabledRules || await ttRulebook.getEnabledRulesMap();
    denied = await ttChecks.permissionFindings({
      ops: permOps,
      baseSlots,
      subjects,
      caller: opts.caller,
      workspaceDeptId,
      enabledRules
    });
  } catch (permErr) {
    console.error('[matrixOpsValidator] permission check failed:', permErr && permErr.stack || permErr);
    return {
      ok: false,
      status: 503,
      code: 'PERMISSION_CHECK_FAILED',
      error: 'Permission check unavailable; edit cannot be verified right now.'
    };
  }

  if (Array.isArray(denied) && denied.length > 0) {
    return {
      ok: false,
      status: 400,
      code: denied[0].id || 'PER-12',
      error: denied[0].message || 'Permission denied for pinned or combined session.',
      findings: denied
    };
  }

  return { ok: true };
}

module.exports = {
  VALID_DAYS,
  validateManualOps
};
