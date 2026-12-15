/**
 * services/ttRulebook.js
 * Authoritative runtime store, normalization, audit history, and permission checks
 * for Muster's Timetable Rule Book toggles.
 */
'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const { getSetting, invalidateSettingsCache } = require('../utils/settingsCache');
const { logAction, getNextLogTrackId } = require('../utils/logAction');
const TimetableRulebookShared = require('../public/js/shared/timetableRulebook.shared');
const { isSudo, isSudoAdmin } = require('../utils/access');

function getTtAccess() {
  return require('./ttAccess');
}

const RULEBOOK_SETTING_KEY = 'timetableRulebook';
const RULEBOOK_SETTING_CARD = 'Timetable Rule Book';

let _testOverrides = null;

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

/**
 * Sets in-memory rule overrides strictly for isolated test environments without MongoDB.
 */
function setTestRulebookOverrides(mapOrNull) {
  _testOverrides = mapOrNull && typeof mapOrNull === 'object' ? { ...mapOrNull } : null;
}

function clearTestRulebookOverrides() {
  _testOverrides = null;
}

/**
 * Synchronous helper checking whether a specific rule ID is enabled inside a resolved rules map.
 * Locked security/audit invariants always evaluate to true.
 * @param {Object|null|undefined} rulesMap
 * @param {string} ruleId
 * @returns {boolean}
 */
function isEnabledInMap(rulesMap, ruleId) {
  const id = String(ruleId || '').trim().toUpperCase();
  if (!id) return true;
  if (TimetableRulebookShared.isLocked(id)) return true;
  if (rulesMap && typeof rulesMap === 'object' && Object.prototype.hasOwnProperty.call(rulesMap, id)) {
    return Boolean(rulesMap[id]);
  }
  if (_testOverrides && Object.prototype.hasOwnProperty.call(_testOverrides, id)) {
    return Boolean(_testOverrides[id]);
  }
  const meta = TimetableRulebookShared.getRule(id);
  return meta ? Boolean(meta.defaultEnabled) : true;
}

/**
 * Loads the normalized Timetable Rule Book configuration cleanly from cache/MongoDB.
 * Safe when DB is disconnected in isolated unit tests (returns defaults + test overrides).
 * @param {{ bypassCache?: boolean }} [opts]
 */
async function getRulebookSettings(opts = {}) {
  let rawDoc = null;
  let metaUpdatedAt = null;
  let metaUpdatedBy = '';
  let updatedNote = '';

  if (isDbConnected() || isModelOverridden(M.Settings, 'findOne')) {
    try {
      if (opts && opts.bypassCache) {
        const doc = await execQuery(M.Settings.findOne({ key: RULEBOOK_SETTING_KEY }));
        if (doc && doc.value && typeof doc.value === 'object') {
          rawDoc = doc.value;
          metaUpdatedAt = doc.updatedAt || null;
          metaUpdatedBy = doc.updatedBy || '';
        }
      } else {
        const cachedVal = await getSetting(RULEBOOK_SETTING_KEY);
        if (cachedVal && typeof cachedVal === 'object') {
          rawDoc = cachedVal;
        }
        const metaQ = M.Settings.findOne({ key: RULEBOOK_SETTING_KEY });
        const meta = await execQuery(
          metaQ && typeof metaQ.select === 'function' ? metaQ.select('updatedAt updatedBy') : metaQ
        ).catch(() => null);
        if (meta) {
          metaUpdatedAt = meta.updatedAt || null;
          metaUpdatedBy = meta.updatedBy || '';
        }
      }
    } catch {
      rawDoc = null;
    }
  }

  const baseRules = rawDoc && rawDoc.rules && typeof rawDoc.rules === 'object'
    ? rawDoc.rules
    : TimetableRulebookShared.DEFAULT_RULES_MAP;
  updatedNote = rawDoc && typeof rawDoc.updatedNote === 'string' ? rawDoc.updatedNote : '';

  const merged = _testOverrides ? { ...baseRules, ..._testOverrides } : baseRules;
  const normalized = TimetableRulebookShared.normalizeRulesMap(merged);

  return {
    rules: normalized.rules,
    lockedIds: TimetableRulebookShared.LOCKED_RULE_IDS.slice(),
    linkedGroups: TimetableRulebookShared.LINKED_RULE_GROUPS,
    updatedAt: metaUpdatedAt,
    updatedBy: metaUpdatedBy,
    updatedNote,
    catalogVersion: TimetableRulebookShared.VERSION
  };
}

/**
 * Convenience accessor returning the flat `{ [ruleId]: boolean }` map.
 */
async function getEnabledRulesMap(opts = {}) {
  const data = await getRulebookSettings(opts);
  return data.rules;
}

/**
 * Async check for a single rule ID against live Rule Book settings.
 */
async function isRuleEnabled(ruleId, overrideMap = null) {
  if (overrideMap && typeof overrideMap === 'object') {
    return isEnabledInMap(overrideMap, ruleId);
  }
  const map = await getEnabledRulesMap();
  return isEnabledInMap(map, ruleId);
}

/**
 * Checks whether an authenticated user may read the Timetable Rule Book (non-student timetable staff).
 */
async function canUserReadRulebook(user) {
  if (!user || user.role === 'student' || user.kind === 'student') return false;
  return true;
}

/**
 * Authorizes editing of the Timetable Rule Book and Designation Workload Limits:
 * only Timetable Coordinators (TTC), Department HoDs, and Sudo Admins.
 */
async function canUserEditRulebook(user, caller = null) {
  if (!user || user.role === 'student' || user.kind === 'student') return false;
  const ttAccess = getTtAccess();
  if (ttAccess && typeof ttAccess.isRealSudoUser === 'function' ? ttAccess.isRealSudoUser(user) : (isSudo({ user }) || isSudoAdmin(user))) return true;
  if (ttAccess && typeof ttAccess.isHodUserRole === 'function' && ttAccess.isHodUserRole(user, caller)) return true;
  if (ttAccess && typeof ttAccess.isCoordinatorForAnyDept === 'function' && await ttAccess.isCoordinatorForAnyDept(user, caller)) return true;
  return false;
}

/**
 * Resolves a human-friendly edit capability summary for API responses & UI gating.
 */
async function resolveRulebookPermissions(user, caller = null) {
  if (!user || user.role === 'student' || user.kind === 'student') {
    return { canRead: false, canEdit: false, roleReason: 'Students do not have timetable access.' };
  }
  const ttAccess = getTtAccess();
  const isSudoFlag = ttAccess && typeof ttAccess.isRealSudoUser === 'function'
    ? ttAccess.isRealSudoUser(user)
    : Boolean(isSudo({ user }) || isSudoAdmin(user));
  const isHod = Boolean(ttAccess && typeof ttAccess.isHodUserRole === 'function' && ttAccess.isHodUserRole(user, caller));
  const isTtc = Boolean(ttAccess && typeof ttAccess.isCoordinatorForAnyDept === 'function' && await ttAccess.isCoordinatorForAnyDept(user, caller));
  const canEdit = Boolean(isSudoFlag || isHod || isTtc);
  let roleBadge = 'Read-Only Viewer';
  if (isSudoFlag) roleBadge = 'Sudo Admin';
  else if (isHod && isTtc) roleBadge = 'HoD & Timetable Coordinator';
  else if (isTtc) roleBadge = 'Timetable Coordinator';
  else if (isHod) roleBadge = 'Head of Department';
  else if (ttAccess && typeof ttAccess.isPrincipalUser === 'function' && ttAccess.isPrincipalUser(user)) roleBadge = 'Principal (Read-Only)';
  else if (user.role === 'admin') roleBadge = 'Super Admin (Read-Only)';
  else if (user.role === 'teacher') roleBadge = 'Faculty (Read-Only)';

  return {
    canRead: true,
    canEdit,
    isSudo: isSudoFlag,
    isHod,
    isTtc,
    roleBadge
  };
}

/**
 * Persists Rule Book toggle updates with symmetric dependency cascading, Settings cache invalidation,
 * per-rule SettingHistory diff logging, and AES-256-GCM encrypted audit log entry.
 */
async function saveRulebookSettings({ rules: incomingRules = {}, changedId = null, nextValue, updatedNote = '', actor = {} }) {
  const current = await getRulebookSettings({ bypassCache: true });
  const beforeRules = current.rules;

  const mergedInput = { ...beforeRules, ...(incomingRules && typeof incomingRules === 'object' ? incomingRules : {}) };
  const normalized = TimetableRulebookShared.normalizeRulesMap(mergedInput, {
    changedId,
    nextValue
  });
  const afterRules = normalized.rules;
  const diffs = TimetableRulebookShared.diffRules(beforeRules, afterRules);

  const actorUsername = String(actor.username || actor.trackId || actor.name || 'system').trim().toLowerCase().slice(0, 64) || 'system';
  const actorName = String(actor.name || actor.fullName || actorUsername || 'User').trim().slice(0, 120);
  const actorRole = String(actor.role || 'ttc').trim().slice(0, 64);
  const actorTrackId = String(actor.trackId || '').trim().slice(0, 64);
  const actorIp = String(actor.ip || '').trim().slice(0, 64);
  const noteStr = String(updatedNote !== undefined ? updatedNote : (current.updatedNote || '')).trim().slice(0, 400);

  let savedDoc = null;
  if (isDbConnected() || isModelOverridden(M.Settings, 'findOneAndUpdate')) {
    savedDoc = await execQuery(M.Settings.findOneAndUpdate(
      { key: RULEBOOK_SETTING_KEY },
      {
        $set: {
          card: RULEBOOK_SETTING_CARD,
          key: RULEBOOK_SETTING_KEY,
          value: {
            rules: afterRules,
            updatedNote: noteStr
          },
          updatedBy: actorUsername
        }
      },
      { upsert: true, returnDocument: 'after' }
    ));

    if (diffs.length > 0 && M.SettingHistory && typeof M.SettingHistory.insertMany === 'function') {
      const now = new Date();
      const historyDocs = diffs.map((d) => ({
        card: RULEBOOK_SETTING_CARD,
        key: RULEBOOK_SETTING_KEY,
        field: d.id,
        previousValue: d.from,
        newValue: d.to,
        updatedBy: {
          role: actorRole,
          username: actorUsername,
          name: actorName,
          trackId: actorTrackId,
          ip: actorIp
        },
        timestamp: now
      }));
      await M.SettingHistory.insertMany(historyDocs);
    }

    invalidateSettingsCache(RULEBOOK_SETTING_KEY);

    // Clear effective timetable resolver cache gently so banners / schedules reflect toggle updates
    try {
      const ttEff = require('./timetableEffective');
      if (ttEff && typeof ttEff.invalidateEffectiveCache === 'function') {
        ttEff.invalidateEffectiveCache();
      }
    } catch { /* non-fatal cache flush */ }

    if (diffs.length > 0 || noteStr !== (current.updatedNote || '')) {
      try {
        const trackId = await getNextLogTrackId();
        const summary = diffs.length > 0
          ? `Updated ${diffs.length} Timetable Rule Book toggle(s): ${diffs.slice(0, 10).map((d) => `${d.id}:${d.from ? 'ON' : 'OFF'}->${d.to ? 'ON' : 'OFF'}`).join(', ')}${diffs.length > 10 ? ` (+${diffs.length - 10} more)` : ''}`
          : 'Updated Timetable Rule Book policy note';
        await logAction(
          actor.trackId || actor.userId || actorUsername,
          actorName,
          actorRole,
          'TIMETABLE_RULEBOOK_UPDATED',
          summary,
          'settings',
          'info',
          actorIp,
          actor.sessionId || '',
          {
            trackId,
            changedCount: diffs.length,
            cascaded: normalized.cascaded,
            changes: diffs.slice(0, 40)
          }
        );
      } catch { /* non-fatal log error */ }
    }
  } else if (_testOverrides) {
    _testOverrides = { ...afterRules };
  }

  return {
    rules: afterRules,
    changed: diffs,
    cascaded: normalized.cascaded,
    forcedLocked: normalized.forcedLocked,
    updatedNote: noteStr,
    updatedAt: savedDoc ? savedDoc.updatedAt : new Date(),
    updatedBy: actorUsername
  };
}

/**
 * Restores all Timetable Rule Book flags back to factory defaults and records audit history.
 */
async function resetRulebookSettings({ actor = {}, reason = '' } = {}) {
  const result = await saveRulebookSettings({
    rules: { ...TimetableRulebookShared.DEFAULT_RULES_MAP },
    updatedNote: reason ? `Reset to defaults: ${String(reason).trim()}` : '',
    actor
  });
  return result;
}

/**
 * Fetches paginated Rule Book & Workload SettingHistory entries cleanly.
 */
async function getRulebookHistory({ page = 1, limit = 40, key, search } = {}) {
  if ((!isDbConnected() && !isModelOverridden(M.SettingHistory, 'find')) || !M.SettingHistory) {
    return { items: [], total: 0, page, limit };
  }
  const query = { card: RULEBOOK_SETTING_CARD };
  if (key) query.key = key;
  if (search) {
    const escaped = String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query.$or = [
      { field: { $regex: escaped, $options: 'i' } },
      { 'updatedBy.name': { $regex: escaped, $options: 'i' } },
      { 'updatedBy.username': { $regex: escaped, $options: 'i' } }
    ];
  }
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 40));
  const safePage = Math.max(1, Number(page) || 1);
  const skip = (safePage - 1) * safeLimit;

  const findQ = M.SettingHistory.find(query);
  const chained = findQ && typeof findQ.sort === 'function'
    ? findQ.sort({ timestamp: -1, createdAt: -1 }).skip(skip).limit(safeLimit)
    : findQ;
  const [items, total] = await Promise.all([
    execQuery(chained),
    typeof M.SettingHistory.countDocuments === 'function' ? M.SettingHistory.countDocuments(query) : 0
  ]);

  const enriched = items.map((item) => {
    const meta = TimetableRulebookShared.getRule(item.field);
    let ruleTitle = item.field;
    let ruleSection = 'general';
    if (meta) {
      ruleTitle = meta.title;
      ruleSection = meta.section;
    } else if (item.key === 'timetableWorkload') {
      ruleTitle = `Workload Policy (${item.field})`;
      ruleSection = 'stf';
    } else if (item.key === 'timetableTimingSets') {
      ruleTitle = 'TIM-1 Bell Timing Sets';
      ruleSection = 'tim';
    }
    return {
      ...item,
      ruleTitle,
      ruleSection
    };
  });

  return { items: enriched, total, page: safePage, limit: safeLimit };
}

module.exports = {
  RULEBOOK_SETTING_KEY,
  RULEBOOK_SETTING_CARD,
  setTestRulebookOverrides,
  clearTestRulebookOverrides,
  isEnabledInMap,
  getRulebookSettings,
  getEnabledRulesMap,
  isRuleEnabled,
  canUserReadRulebook,
  canUserEditRulebook,
  resolveRulebookPermissions,
  saveRulebookSettings,
  resetRulebookSettings,
  getRulebookHistory
};
