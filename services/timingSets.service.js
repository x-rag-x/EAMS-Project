/**
 * services/timingSets.service.js
 * Authoritative loader, validator, cache sync, and persistence service for Muster's
 * editable institutional Bell Timing Sets (Rule TIM-1, TIM-2, PER-4, PER-7, STF-14).
 *
 * Syncs M.TimingSet <-> TTTime.shared <-> M.Settings('timetableTimingSets') <-> M.SettingHistory.
 */
'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const TTTime = require('../public/js/shared/ttTime.shared');
const { invalidateSettingsCache } = require('../utils/settingsCache');
const { logAction, getNextLogTrackId } = require('../utils/logAction');

const TIMING_SETTING_KEY = 'timetableTimingSets';
const TIMING_SETTING_CARD = 'Timetable Rule Book';
const CACHE_TTL_MS = 60 * 1000;

let _cachedSets = null;
let _cachedAt = 0;
let _testTimingOverride = null;

function isDbConnected() {
  return Boolean(mongoose && mongoose.connection && mongoose.connection.readyState === 1);
}

function isModelOverridden(model, method) {
  return Boolean(model && typeof model[method] === 'function' && (!mongoose.Model || model[method] !== mongoose.Model[method]));
}

async function execQuery(q) {
  if (!q) return null;
  if (typeof q.lean === 'function') q = q.lean();
  if (q && typeof q.exec === 'function') return q.exec();
  return q;
}

function setTestTimingSetsOverride(setsOrNull) {
  _testTimingOverride = Array.isArray(setsOrNull) && setsOrNull.length
    ? TTTime.applyTimingSets(setsOrNull)
    : null;
  if (!_testTimingOverride) {
    TTTime.resetDefaultTimingSets();
  }
  _cachedSets = null;
  _cachedAt = 0;
}

function invalidateTimingSetsCache() {
  _cachedSets = null;
  _cachedAt = 0;
  try {
    invalidateSettingsCache(TIMING_SETTING_KEY);
  } catch { /* non-fatal */ }
  try {
    const teacherSched = require('../utils/teacherSchedule');
    if (teacherSched && typeof teacherSched.invalidateProductionCache === 'function') {
      teacherSched.invalidateProductionCache();
    }
  } catch { /* non-fatal */ }
  try {
    const ttEff = require('./timetableEffective');
    if (ttEff && typeof ttEff.invalidateEffectiveCache === 'function') {
      ttEff.invalidateEffectiveCache();
    }
  } catch { /* non-fatal */ }
}

/**
 * Validates and normalizes incoming editable Timing Sets before persistence.
 * Throws a 400 Error with details if periods overlap or have invalid HH:MM ranges.
 */
function validateAndNormalizeTimingSets(rawSets) {
  if (!Array.isArray(rawSets) || rawSets.length === 0) {
    const err = new Error('At least one Timing Set is required.');
    err.status = 400;
    throw err;
  }
  if (rawSets.length > 8) {
    const err = new Error('At most 8 institutional Timing Sets are supported.');
    err.status = 400;
    throw err;
  }

  const hhmmRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  const seenCodes = new Set();
  const normalizedList = [];

  rawSets.forEach((raw, idx) => {
    if (!raw || typeof raw !== 'object') {
      const err = new Error(`Timing Set #${idx + 1} must be an object.`);
      err.status = 400;
      throw err;
    }
    const rawPeriods = Array.isArray(raw.periods) ? raw.periods : [];
    if (rawPeriods.length === 0) {
      const err = new Error(`Timing Set "${raw.name || raw.code || idx + 1}" must define at least one period.`);
      err.status = 400;
      throw err;
    }

    for (let rIdx = 0; rIdx < rawPeriods.length; rIdx++) {
      const r = rawPeriods[rIdx];
      const sStr = String((r && r.start) || '').trim();
      const eStr = String((r && r.end) || '').trim();
      if (!hhmmRe.test(sStr) || !hhmmRe.test(eStr)) {
        const err = new Error(`Invalid time format in set "${raw.code || idx + 1}" row #${rIdx + 1}; expected HH:MM (24h).`);
        err.status = 400;
        throw err;
      }
      if (TTTime.toMinutes(eStr) <= TTTime.toMinutes(sStr)) {
        const err = new Error(`End time (${eStr}) must be after start time (${sStr}) in "${raw.name || raw.code || idx + 1}".`);
        err.status = 400;
        throw err;
      }
    }

    const derived = TTTime.deriveSetMetadata(raw, idx);
    if (seenCodes.has(derived.code)) {
      const err = new Error(`Duplicate Timing Set code "${derived.code}".`);
      err.status = 400;
      throw err;
    }
    seenCodes.add(derived.code);

    const teachingRows = derived.periods.filter((p) => !p.isBreak);
    if (teachingRows.length === 0) {
      const err = new Error(`Timing Set "${derived.code}" must contain at least one teaching period.`);
      err.status = 400;
      throw err;
    }

    // Check monotonic non-overlapping schedule across periods and breaks
    for (let i = 1; i < derived.periods.length; i++) {
      const prev = derived.periods[i - 1];
      const cur = derived.periods[i];
      if (cur.startMin < prev.endMin) {
        const err = new Error(
          `Timing overlap in "${derived.name}": ${prev.label} (${prev.start}–${prev.end}) overlaps ${cur.label} (${cur.start}–${cur.end}).`
        );
        err.status = 400;
        throw err;
      }
    }

    normalizedList.push(derived);
  });

  // Guarantee exactly one isDefault when unset
  if (!normalizedList.some((s) => s.isDefault)) {
    normalizedList[0].isDefault = true;
  }

  return normalizedList;
}

/**
 * Loads active Timing Sets from M.TimingSet (seeding factory defaults ONLY when collection is empty),
 * hydrates TTTime in-place, and returns the derived array.
 */
async function getTimingSets({ bypassCache = false } = {}) {
  if (_testTimingOverride) {
    return _testTimingOverride.map((s) => TTTime.deriveSetMetadata(s));
  }

  if (!bypassCache && _cachedSets && Date.now() - _cachedAt < CACHE_TTL_MS) {
    return TTTime.applyTimingSets(_cachedSets);
  }

  let docs = null;
  if (isDbConnected() || isModelOverridden(M.TimingSet, 'find')) {
    try {
      const q = M.TimingSet.find({});
      docs = await execQuery(q && typeof q.sort === 'function' ? q.sort({ code: 1 }) : q);
      if ((!docs || !docs.length) && isDbConnected() && typeof M.TimingSet.insertMany === 'function') {
        try {
          await M.TimingSet.insertMany(TTTime.DEFAULT_TIMING_SETS);
          const q2 = M.TimingSet.find({});
          docs = await execQuery(q2 && typeof q2.sort === 'function' ? q2.sort({ code: 1 }) : q2);
        } catch { /* non-fatal seed retry */ }
      }
    } catch {
      docs = null;
    }
  }

  const raw = Array.isArray(docs) && docs.length ? docs : TTTime.DEFAULT_TIMING_SETS;
  const applied = TTTime.applyTimingSets(raw);
  _cachedSets = applied;
  _cachedAt = Date.now();
  return applied;
}

/**
 * Saves edited institutional Bell Timing Sets across M.TimingSet, Settings snapshot, SettingHistory,
 * TTTime live registry, and AES-256-GCM audit log.
 */
async function saveTimingSets({ sets, actor = {} }) {
  const before = await getTimingSets({ bypassCache: true });
  const normalized = validateAndNormalizeTimingSets(sets);

  const actorUsername = String(actor.username || actor.trackId || actor.name || 'system').trim().toLowerCase().slice(0, 64) || 'system';
  const actorName = String(actor.name || actor.fullName || actorUsername || 'User').trim().slice(0, 120);
  const actorRole = String(actor.role || 'ttc').trim().slice(0, 64);
  const actorTrackId = String(actor.trackId || '').trim().slice(0, 64);
  const actorIp = String(actor.ip || '').trim().slice(0, 64);

  if (isDbConnected() || isModelOverridden(M.TimingSet, 'findOneAndUpdate')) {
    const activeCodes = normalized.map((s) => s.code);
    for (const s of normalized) {
      await execQuery(M.TimingSet.findOneAndUpdate(
        { code: s.code },
        {
          $set: {
            code: s.code,
            name: s.name,
            applicableYears: s.applicableYears,
            morningBreakAfter: s.morningBreakAfter,
            lunchAfter: s.lunchAfter,
            teaBreakAfter: s.teaBreakAfter,
            isDefault: Boolean(s.isDefault),
            periods: s.periods.map((p) => ({
              periodNumber: p.periodNumber,
              number: p.number,
              start: p.start,
              end: p.end,
              label: p.label,
              isBreak: Boolean(p.isBreak),
              breakType: p.breakType || (p.isBreak ? 'Interval' : 'None')
            }))
          }
        },
        { upsert: true, returnDocument: 'after' }
      ));
    }

    if (typeof M.TimingSet.deleteMany === 'function') {
      await execQuery(M.TimingSet.deleteMany({ code: { $nin: activeCodes } })).catch(() => null);
    }

    if (M.Settings && (isDbConnected() || isModelOverridden(M.Settings, 'findOneAndUpdate'))) {
      await execQuery(M.Settings.findOneAndUpdate(
        { key: TIMING_SETTING_KEY },
        {
          $set: {
            card: TIMING_SETTING_CARD,
            key: TIMING_SETTING_KEY,
            value: { sets: normalized },
            updatedBy: actorUsername
          }
        },
        { upsert: true, returnDocument: 'after' }
      )).catch(() => null);
    }

    if (M.SettingHistory && (isDbConnected() || isModelOverridden(M.SettingHistory, 'create'))) {
      await M.SettingHistory.create({
        card: TIMING_SETTING_CARD,
        key: TIMING_SETTING_KEY,
        field: 'TIM-1 Bell Timing Sets',
        previousValue: before.map((s) => ({ code: s.code, name: s.name, applicableYears: s.applicableYears, periods: s.periods })),
        newValue: normalized.map((s) => ({ code: s.code, name: s.name, applicableYears: s.applicableYears, periods: s.periods })),
        updatedBy: {
          role: actorRole,
          username: actorUsername,
          name: actorName,
          trackId: actorTrackId,
          ip: actorIp
        },
        timestamp: new Date()
      }).catch(() => null);
    }

    try {
      const trackId = await getNextLogTrackId();
      const desc = normalized.map((s) => `${s.code}(${s.derived.dayStart}-${s.derived.dayEnd}, ${s.derived.totalTeachingPeriods}p, lunch@${s.derived.lunchBreak ? s.derived.lunchBreak.start : 'none'})`).join('; ');
      await logAction(
        actorTrackId || actor.userId || actorUsername,
        actorName,
        actorRole,
        'TIMING_SETS_UPDATED',
        `Updated Bell Timing Sets: ${desc}`,
        'settings',
        'info',
        actorIp,
        actor.sessionId || '',
        { trackId, codes: normalized.map((s) => s.code) }
      );
    } catch { /* non-fatal log error */ }
  } else if (_testTimingOverride) {
    _testTimingOverride = normalized;
  }

  const applied = TTTime.applyTimingSets(normalized);
  _cachedSets = applied;
  _cachedAt = Date.now();
  invalidateTimingSetsCache();
  // Re-cache latest value immediately so next read doesn't refetch unnecessarily
  _cachedSets = applied;
  _cachedAt = Date.now();

  return {
    timingSets: applied,
    updatedAt: new Date(),
    updatedBy: actorUsername
  };
}

async function resetTimingSets({ actor = {} } = {}) {
  return saveTimingSets({
    sets: TTTime.DEFAULT_TIMING_SETS,
    actor
  });
}

module.exports = {
  TIMING_SETTING_KEY,
  TIMING_SETTING_CARD,
  validateAndNormalizeTimingSets,
  setTestTimingSetsOverride,
  invalidateTimingSetsCache,
  getTimingSets,
  saveTimingSets,
  resetTimingSets
};
