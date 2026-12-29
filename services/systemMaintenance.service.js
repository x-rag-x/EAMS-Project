'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const M = require('../models');
const { getSetting, getSettings, invalidateSettingsCache } = require('../utils/settingsCache');
const { getInFlightCount } = require('../utils/serverState');
const { logAction } = require('../utils/logAction');
const { getMailerConfig } = require('../utils/mailer');
const { sendNotices } = require('./notify/legacy');
const { isSudoAdmin, isSuperAdmin, isSubAdmin } = require('../utils/access');
const { getInstitutionTimezone } = require('../utils/institutionTime');

const PHASE_CACHE_TTL_MS = 5000;
const MAX_SPECIAL_USERS = 5;
let _phaseCache = null;
let _phaseCacheExpiresAt = 0;

function clearScheduledCache() {
  _phaseCache = null;
  _phaseCacheExpiresAt = 0;
}

function normalizePhaseLeads({ headsUpMinutes, freezeMinutes, signOutMinutes } = {}) {
  const headsUp = [15, 30, 60].includes(Number(headsUpMinutes)) ? Number(headsUpMinutes) : 30;
  let freeze = Math.min(30, Math.max(5, Number(freezeMinutes) || 15));
  if (freeze >= headsUp) {
    freeze = Math.max(5, Math.min(10, headsUp - 5));
  }
  let signOut = [2, 5, 10].includes(Number(signOutMinutes)) ? Number(signOutMinutes) : 5;
  if (signOut >= freeze) {
    signOut = Math.max(2, Math.min(2, freeze - 1));
  }
  return { headsUpMinutes: headsUp, freezeMinutes: freeze, signOutMinutes: signOut };
}

function resolveUserTrackId(user) {
  return String(user?.trackId || '').trim();
}

async function getMaintSettingValue() {
  if (M.Settings && M.Settings.db && M.Settings.db.readyState === 1) {
    return getSetting('maintenance').catch(() => ({}));
  }
  if (M.Settings && isDbConnected(M.Settings)) {
    const doc = await M.Settings.findOne({ key: 'maintenance' }).lean();
    return (doc && doc.value) || {};
  }
  return getSetting('maintenance').catch(() => ({}));
}

function isUserSpecialAccess(user, access, state) {
  if (!user) return false;
  if (access?.flags?.isSudo || isSudoAdmin(user) || user.role === 'sudo') return true;
  if (state?.sudoOnly) return false;
  const tid = resolveUserTrackId(user);
  if (!tid) return false;
  const list = Array.isArray(state?.specialUsers) ? state.specialUsers : [];
  return list.some(u => u && String(u.trackId) === tid);
}

function isDbConnected(Model) {
  if (mongoose.connection && mongoose.connection.readyState === 1) return true;
  if (Model && Model.db && Model.db.readyState === 1) return true;
  if (Model && typeof Model.find === 'function' && mongoose.Model && Model.find !== mongoose.Model.find) return true;
  return false;
}

function toIstDateKey(date = new Date(), timeZone = 'Asia/Kolkata') {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZone || 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date(date));
}

function istMidnightUtc(dateKey) {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0) - 330 * 60 * 1000);
}

async function nextWindowTrackId() {
  const yy = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Kolkata', year: '2-digit' }).format(new Date());
  try {
    if (M.Counter && isDbConnected(M.Counter)) {
      const { nextTrackId } = require('../utils/requestIds');
      return await nextTrackId('SMW');
    }
  } catch (_) {}
  return `SMW-${yy}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

async function findOverlappingWindows(startTime, endTime, excludeTrackId = null) {
  const conflicts = [];
  if (M.SystemMaintenanceWindow && isDbConnected(M.SystemMaintenanceWindow)) {
    const q = {
      status: { $in: ['scheduled', 'active'] },
      startTime: { $lt: endTime },
      endTime: { $gt: startTime }
    };
    if (excludeTrackId) q.trackId = { $ne: excludeTrackId };
    const sysConf = await M.SystemMaintenanceWindow.find(q).lean();
    for (const w of sysConf || []) {
      conflicts.push({
        kind: 'maintenance',
        trackId: w.trackId,
        title: 'Scheduled maintenance',
        startTime: w.startTime,
        endTime: w.endTime
      });
    }
  }
  if (M.MaintenanceWindow && isDbConnected(M.MaintenanceWindow)) {
    const ttConf = await M.MaintenanceWindow.find({
      status: { $in: ['scheduled', 'active'] },
      startTime: { $lt: endTime },
      endTime: { $gt: startTime }
    }).lean();
    for (const w of ttConf || []) {
      conflicts.push({
        kind: 'timetable',
        trackId: w.trackId,
        title: (Array.isArray(w.classNames) && w.classNames.length ? `${w.classNames[0]} go-live` : 'Timetable go-live'),
        startTime: w.startTime,
        endTime: w.endTime
      });
    }
  }
  return conflicts;
}

async function getScheduledMaintenancePhase(now = new Date()) {
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (_phaseCache && _phaseCacheExpiresAt > nowMs) {
    return _phaseCache;
  }

  let maintSetting = null;
  try {
    maintSetting = await getMaintSettingValue();
  } catch (_) {}

  const baseSpecialUsers = Array.isArray(maintSetting?.specialUsers) ? maintSetting.specialUsers.slice(0, MAX_SPECIAL_USERS) : [];

  if (maintSetting?.active) {
    const endsAt = maintSetting.endTime ? new Date(maintSetting.endTime) : null;
    const origEnd = maintSetting.originalEndTime ? new Date(maintSetting.originalEndTime) : endsAt;
    const extMin = Number(maintSetting.extendedByMinutes) || 0;
    const isRunningLate = Boolean(
      (endsAt && nowMs > endsAt.getTime()) ||
      (extMin > 0 && origEnd && nowMs > origEnd.getTime())
    );
    const phase = {
      phase: isRunningLate ? 'running-late' : 'active',
      active: true,
      upcoming: null,
      window: null,
      inHeadsUp: true,
      inPreLock: true,
      inSignOutClose: true,
      msUntilStart: 0,
      startsAt: maintSetting.startedAt ? new Date(maintSetting.startedAt) : null,
      endsAt,
      originalEndTime: origEnd,
      extendedByMinutes: extMin,
      extendedAt: maintSetting.extendedAt ? new Date(maintSetting.extendedAt) : null,
      headsUpMinutes: Number(maintSetting.headsUpMinutes) || 30,
      freezeMinutes: Number(maintSetting.freezeMinutes) || 15,
      signOutMinutes: Number(maintSetting.signOutMinutes) || 5,
      headsUpAt: null,
      freezeAt: null,
      signOutAt: null,
      affectedRoles: Array.isArray(maintSetting.affectedRoles) ? maintSetting.affectedRoles : ['teacher', 'student'],
      message: maintSetting.message || 'System is under maintenance.',
      specialUsers: baseSpecialUsers,
      sudoOnly: maintSetting.sudoOnly === true,
      closingSummary: maintSetting.closingSummary || null,
      postBackOnlineUntil: null
    };
    _phaseCache = phase;
    _phaseCacheExpiresAt = nowMs + PHASE_CACHE_TTL_MS;
    return phase;
  }

  let next = null;
  if (M.SystemMaintenanceWindow && isDbConnected(M.SystemMaintenanceWindow)) {
    const horizon = new Date(nowMs + 90 * 60 * 1000);
    next = await M.SystemMaintenanceWindow.findOne({
      status: 'scheduled',
      startTime: { $gt: new Date(nowMs - 60000), $lte: horizon },
      endTime: { $gt: new Date(nowMs) }
    }).sort({ startTime: 1 }).lean();
  }

  const postBackUntil = maintSetting?.postBackOnlineUntil ? new Date(maintSetting.postBackOnlineUntil) : null;
  const inBackOnline = Boolean(postBackUntil && postBackUntil.getTime() > nowMs);

  let phase = {
    phase: inBackOnline ? 'back-online' : 'normal',
    active: false,
    upcoming: null,
    window: null,
    inHeadsUp: false,
    inPreLock: false,
    inSignOutClose: false,
    msUntilStart: null,
    startsAt: null,
    endsAt: null,
    originalEndTime: null,
    extendedByMinutes: 0,
    extendedAt: null,
    headsUpMinutes: Number(maintSetting?.headsUpMinutes) || 30,
    freezeMinutes: Number(maintSetting?.freezeMinutes) || 15,
    signOutMinutes: Number(maintSetting?.signOutMinutes) || 5,
    headsUpAt: null,
    freezeAt: null,
    signOutAt: null,
    affectedRoles: Array.isArray(maintSetting?.affectedRoles) ? maintSetting.affectedRoles : [],
    message: maintSetting?.message || 'System is under scheduled maintenance. Please try again later.',
    specialUsers: baseSpecialUsers,
    closingSummary: maintSetting?.closingSummary || null,
    postBackOnlineUntil: inBackOnline ? postBackUntil : null
  };

  if (next) {
    const leads = normalizePhaseLeads(next);
    const startMs = new Date(next.startTime).getTime();
    const msUntilStart = Math.max(0, startMs - nowMs);
    const headsUpAt = new Date(startMs - leads.headsUpMinutes * 60 * 1000);
    const freezeAt = new Date(startMs - leads.freezeMinutes * 60 * 1000);
    const signOutAt = new Date(startMs - leads.signOutMinutes * 60 * 1000);
    const inHeadsUp = nowMs >= headsUpAt.getTime();
    const inPreLock = nowMs >= freezeAt.getTime();
    const inSignOutClose = nowMs >= signOutAt.getTime();
    const specialList = Array.isArray(next.specialUsers) && next.specialUsers.length
      ? next.specialUsers.slice(0, MAX_SPECIAL_USERS)
      : baseSpecialUsers;

    phase = {
      phase: inSignOutClose ? 'closing' : (inPreLock ? 'freeze' : (inHeadsUp ? 'heads-up' : 'normal')),
      active: false,
      upcoming: next,
      window: next,
      inHeadsUp,
      inPreLock,
      inSignOutClose,
      msUntilStart,
      startsAt: new Date(next.startTime),
      endsAt: new Date(next.endTime),
      originalEndTime: next.originalEndTime ? new Date(next.originalEndTime) : new Date(next.endTime),
      extendedByMinutes: Number(next.extendedByMinutes) || 0,
      extendedAt: next.extendedAt ? new Date(next.extendedAt) : null,
      headsUpMinutes: leads.headsUpMinutes,
      freezeMinutes: leads.freezeMinutes,
      signOutMinutes: leads.signOutMinutes,
      headsUpAt,
      freezeAt,
      signOutAt,
      affectedRoles: Array.isArray(next.affectedRoles) ? next.affectedRoles : ['teacher', 'student'],
      message: next.message || 'System is under scheduled maintenance. Please try again later.',
      specialUsers: specialList,
      // Until everyone is signed out, special access works as it always does
      sudoOnly: inSignOutClose && next.sudoOnly === true,
      closingSummary: next.freezeFlags ? {
        attendanceSavedCount: Number(next.freezeFlags.autoClosedAttendanceCount) || 0,
        jobsStoppedCount: Number(next.freezeFlags.autoClosedJobCount) || 0,
        signOutCount: Number(next.freezeFlags.signOutCount) || 0,
        signedOutAt: next.freezeFlags.signedOutAt || null
      } : null,
      postBackOnlineUntil: null
    };
  }

  _phaseCache = phase;
  _phaseCacheExpiresAt = nowMs + PHASE_CACHE_TTL_MS;
  return phase;
}

async function getMaintenanceRuntimeState(now = new Date()) {
  return getScheduledMaintenancePhase(now);
}

async function isPreMaintenanceAttendanceLocked(now = new Date()) {
  const phase = await getScheduledMaintenancePhase(now);
  if (phase.inPreLock && phase.upcoming) {
    return { locked: true, window: phase.upcoming, msUntilStart: phase.msUntilStart };
  }
  return { locked: false, window: null, msUntilStart: null };
}

async function scheduleWindow({ startTime, endTime, durationMinutes, durationPreset, headsUpMinutes, freezeMinutes, signOutMinutes, affectedRoles, message, sudoOnly = false, actor, req }) {
  const start = new Date(startTime);
  const end = new Date(endTime);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return { ok: false, status: 400, error: 'Valid start and end date/time are required.' };
  }
  if (end.getTime() <= start.getTime()) {
    return { ok: false, status: 400, error: 'End time must be after start time.' };
  }
  if (start.getTime() < Date.now() - 60000) {
    return { ok: false, status: 400, error: 'Scheduled start time cannot be in the past.' };
  }

  const leads = normalizePhaseLeads({ headsUpMinutes, freezeMinutes, signOutMinutes });
  if (leads.freezeMinutes >= leads.headsUpMinutes) {
    return { ok: false, status: 400, error: 'Freeze lead time must be shorter than heads-up lead time.' };
  }

  const conflicts = await findOverlappingWindows(start, end);
  if (conflicts.length > 0) {
    return {
      ok: false,
      status: 409,
      error: `Overlaps with "${conflicts[0].title}". Pick a stretch that is free.`,
      conflicts
    };
  }

  const maintSetting = await getMaintSettingValue();
  const currentSpecials = Array.isArray(maintSetting?.specialUsers) ? maintSetting.specialUsers.slice(0, MAX_SPECIAL_USERS) : [];

  const calcDuration = Math.max(1, Math.round((end.getTime() - start.getTime()) / 60000));
  const trackId = await nextWindowTrackId();
  const doc = await M.SystemMaintenanceWindow.create({
    trackId,
    startTime: start,
    endTime: end,
    originalEndTime: end,
    durationMinutes: Number(durationMinutes) || calcDuration,
    durationPreset: durationPreset || '2h',
    headsUpMinutes: leads.headsUpMinutes,
    freezeMinutes: leads.freezeMinutes,
    signOutMinutes: leads.signOutMinutes,
    specialUsers: currentSpecials,
    affectedRoles: Array.isArray(affectedRoles) && affectedRoles.length ? affectedRoles : ['teacher', 'student'],
    message: (message || '').trim() || 'System is under scheduled maintenance. Please try again later.',
    sudoOnly,
    status: 'scheduled',
    createdBy: {
      userId: actor?._id || null,
      name: actor?.name || actor?.fullName || 'Admin',
      trackId: actor?.trackId || '',
      role: actor?.role || 'admin'
    }
  });
  clearScheduledCache();

  await logAction(
    actor?._id || actor?.trackId,
    actor?.name || 'Admin',
    actor?.role || 'admin',
    'Maintenance Window Scheduled',
    `Window ${trackId} scheduled · roles: ${(doc.affectedRoles || []).join(', ') || 'none'}`,
    'maintenance',
    'info',
    req?.ip || '',
    actor?.sessionId || '',
    { module: 'settings', subType: 'action', trackId: actor?.trackId }
  );

  return { ok: true, window: doc.toObject ? doc.toObject() : doc };
}

async function updateScheduledWindow(trackId, { startTime, endTime, durationMinutes, durationPreset, headsUpMinutes, freezeMinutes, signOutMinutes, affectedRoles, message, actor, req }) {
  const existing = await M.SystemMaintenanceWindow.findOne({ trackId }).lean();
  if (!existing) return { ok: false, status: 404, error: 'Scheduled maintenance window not found.' };
  if (existing.status !== 'scheduled') {
    return { ok: false, status: 409, error: `Cannot edit window with status '${existing.status}'.` };
  }

  const start = new Date(startTime || existing.startTime);
  const end = new Date(endTime || existing.endTime);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
    return { ok: false, status: 400, error: 'Valid start and end times are required.' };
  }

  const conflicts = await findOverlappingWindows(start, end, trackId);
  if (conflicts.length > 0) {
    return {
      ok: false,
      status: 409,
      error: `Overlaps with "${conflicts[0].title}". Pick a stretch that is free.`,
      conflicts
    };
  }

  const leads = normalizePhaseLeads({
    headsUpMinutes: headsUpMinutes !== undefined ? headsUpMinutes : existing.headsUpMinutes,
    freezeMinutes: freezeMinutes !== undefined ? freezeMinutes : existing.freezeMinutes,
    signOutMinutes: signOutMinutes !== undefined ? signOutMinutes : existing.signOutMinutes
  });
  const calcDuration = Math.max(1, Math.round((end.getTime() - start.getTime()) / 60000));
  const patch = {
    startTime: start,
    endTime: end,
    originalEndTime: end,
    durationMinutes: Number(durationMinutes) || calcDuration,
    durationPreset: durationPreset || existing.durationPreset,
    headsUpMinutes: leads.headsUpMinutes,
    freezeMinutes: leads.freezeMinutes,
    signOutMinutes: leads.signOutMinutes,
    affectedRoles: Array.isArray(affectedRoles) ? affectedRoles : existing.affectedRoles,
    message: (typeof message === 'string' && message.trim()) ? message.trim() : existing.message,
    preNoticeSentAt: null,
    freezeTriggeredAt: null,
    signOutTriggeredAt: null
  };
  const updatedDoc = await M.SystemMaintenanceWindow.findOneAndUpdate(
    { trackId, status: 'scheduled' },
    { $set: patch },
    { returnDocument: 'after', lean: true }
  );
  clearScheduledCache();

  await logAction(
    actor?._id || actor?.trackId,
    actor?.name || 'Admin',
    actor?.role || 'admin',
    'Maintenance Window Updated',
    `Window ${trackId} updated`,
    'maintenance',
    'info',
    req?.ip || '',
    actor?.sessionId || '',
    { module: 'settings', subType: 'action', trackId: actor?.trackId }
  );

  const out = updatedDoc ? (updatedDoc.toObject ? updatedDoc.toObject() : updatedDoc) : Object.assign({}, existing, patch);
  return { ok: true, window: out };
}

async function cancelScheduledWindow(trackId, { actor, req }) {
  const existing = await M.SystemMaintenanceWindow.findOne({ trackId }).lean();
  if (!existing) return { ok: false, status: 404, error: 'Scheduled maintenance window not found.' };
  if (existing.status !== 'scheduled') {
    return { ok: false, status: 409, error: `Only scheduled windows can be cancelled (current: '${existing.status}').` };
  }

  const patch = {
    status: 'cancelled',
    cancelledAt: new Date(),
    cancelledBy: {
      userId: actor?._id || null,
      name: actor?.name || actor?.fullName || 'Admin',
      trackId: actor?.trackId || '',
      role: actor?.role || 'admin'
    }
  };
  const updatedDoc = await M.SystemMaintenanceWindow.findOneAndUpdate(
    { trackId, status: 'scheduled' },
    { $set: patch },
    { returnDocument: 'after', lean: true }
  );
  clearScheduledCache();

  await logAction(
    actor?._id || actor?.trackId,
    actor?.name || 'Admin',
    actor?.role || 'admin',
    'Maintenance Window Cancelled',
    `Window ${trackId} cancelled`,
    'maintenance',
    'info',
    req?.ip || '',
    actor?.sessionId || '',
    { module: 'settings', subType: 'action', trackId: actor?.trackId }
  );

  const out = updatedDoc ? (updatedDoc.toObject ? updatedDoc.toObject() : updatedDoc) : Object.assign({}, existing, patch);
  return { ok: true, window: out };
}

async function resolveClassHoursConfig() {
  let startMin = 8 * 60 + 30;
  let endMin = 16 * 60 + 30;
  try {
    if (M.TimingSet && isDbConnected(M.TimingSet)) {
      const ts = await M.TimingSet.findOne({ isDefault: true }).lean() || await M.TimingSet.findOne({}).lean();
      if (ts && Array.isArray(ts.periods) && ts.periods.length > 0) {
        const parseHm = (str) => {
          const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim());
          return m ? Number(m[1]) * 60 + Number(m[2]) : null;
        };
        const starts = ts.periods.map(p => parseHm(p.start)).filter(n => n !== null);
        const ends = ts.periods.map(p => parseHm(p.end)).filter(n => n !== null);
        if (starts.length) startMin = Math.min(...starts);
        if (ends.length) endMin = Math.max(...ends);
      }
    }
  } catch (_) {}
  return {
    startMin,
    endMin,
    daysOfWeek: [1, 2, 3, 4, 5] // Mon–Fri hatched by default
  };
}

async function getScheduleSlots({ weekStart } = {}) {
  const tz = await getInstitutionTimezone().catch(() => 'Asia/Kolkata');
  const now = new Date();
  const baseKey = (weekStart && /^\d{4}-\d{2}-\d{2}$/.test(weekStart)) ? weekStart : toIstDateKey(now, tz);
  const weekStartDate = istMidnightUtc(baseKey);
  const weekEndDate = new Date(weekStartDate.getTime() + 7 * 24 * 60 * 60 * 1000);

  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(weekStartDate.getTime() + i * 24 * 60 * 60 * 1000);
    const key = toIstDateKey(d, tz);
    const weekdayIdx = new Date(d.getTime() + 330 * 60 * 1000).getUTCDay();
    days.push({ dateKey: key, dayStartMs: d.getTime(), weekdayIdx });
  }

  const [maintSetting, sysWindows, ttWindows, depts, classHours] = await Promise.all([
    getMaintSettingValue(),
    (M.SystemMaintenanceWindow && isDbConnected(M.SystemMaintenanceWindow))
      ? M.SystemMaintenanceWindow.find({ status: { $in: ['scheduled', 'active'] }, endTime: { $gt: now } }).sort({ startTime: 1 }).lean()
      : [],
    (M.MaintenanceWindow && isDbConnected(M.MaintenanceWindow))
      ? M.MaintenanceWindow.find({ status: { $in: ['scheduled', 'active'] }, endTime: { $gt: now } }).sort({ startTime: 1 }).lean()
      : [],
    (M.Department && isDbConnected(M.Department))
      ? M.Department.find({}).select('_id code name').lean()
      : [],
    resolveClassHoursConfig()
  ]);

  const deptById = new Map((depts || []).map(d => [String(d._id), d]));

  // Also fetch week-overlapping windows (including completed ones in this week if any)
  const [weekSys, weekTt] = await Promise.all([
    (M.SystemMaintenanceWindow && isDbConnected(M.SystemMaintenanceWindow))
      ? M.SystemMaintenanceWindow.find({
          status: { $in: ['scheduled', 'active'] },
          startTime: { $lt: weekEndDate },
          endTime: { $gt: weekStartDate }
        }).sort({ startTime: 1 }).lean()
      : [],
    (M.MaintenanceWindow && isDbConnected(M.MaintenanceWindow))
      ? M.MaintenanceWindow.find({
          status: { $in: ['scheduled', 'active'] },
          startTime: { $lt: weekEndDate },
          endTime: { $gt: weekStartDate }
        }).sort({ startTime: 1 }).lean()
      : []
  ]);

  const mapTt = (w) => {
    const dept = w.departmentId ? deptById.get(String(w.departmentId)) : null;
    const deptLabel = dept?.code || dept?.name || (Array.isArray(w.classNames) && w.classNames[0] ? w.classNames[0].split(/[- ]/)[0] : 'Timetable');
    const isRunning = w.status === 'active';
    return {
      kind: 'timetable',
      editable: false,
      canStop: isRunning,
      canCancel: w.status === 'scheduled',
      trackId: w.trackId,
      commitTrackId: w.commitTrackId || '',
      title: `${deptLabel} go-live`,
      subtitle: w.coordinatorName ? `Booked by the ${deptLabel} coordinator (${w.coordinatorName})` : `Booked by the ${deptLabel} coordinator`,
      lockNote: isRunning ? 'Active timetable maintenance' : 'Booked in Timetable',
      status: w.status,
      startTime: w.startTime,
      endTime: w.endTime,
      classNames: w.classNames || []
    };
  };

  const mapSys = (w) => ({
    kind: 'maintenance',
    editable: w.status === 'scheduled',
    trackId: w.trackId,
    title: w.status === 'active' ? 'Active now' : 'Scheduled maintenance',
    affectedRoles: w.affectedRoles || [],
    message: w.message || '',
    headsUpMinutes: w.headsUpMinutes || 30,
    freezeMinutes: w.freezeMinutes || 15,
    signOutMinutes: w.signOutMinutes || 5,
    specialUsers: Array.isArray(w.specialUsers) ? w.specialUsers : [],
    durationPreset: w.durationPreset || '2h',
    durationMinutes: w.durationMinutes || 120,
    status: w.status,
    startTime: w.startTime,
    endTime: w.endTime
  });

  const weekSlots = [];
  if (maintSetting?.active && maintSetting?.endTime && !maintSetting?.scheduledWindowTrackId) {
    const st = new Date(maintSetting.startedAt || now);
    const en = new Date(maintSetting.endTime);
    if (en > weekStartDate && st < weekEndDate) {
      weekSlots.push({
        kind: 'maintenance',
        editable: false,
        trackId: 'LIVE_MANUAL',
        title: 'Active now',
        affectedRoles: maintSetting.affectedRoles || [],
        status: 'active',
        startTime: st.toISOString(),
        endTime: en.toISOString()
      });
    }
  }
  (weekSys || []).forEach(w => weekSlots.push(mapSys(w)));
  (weekTt || []).forEach(w => weekSlots.push(mapTt(w)));

  const upcoming = [
    ...(ttWindows || []).map(mapTt),
    ...(sysWindows || []).filter(w => w.status === 'scheduled').map(mapSys)
  ].sort((a, b) => new Date(a.startTime) - new Date(b.startTime));

  return {
    timeZone: tz,
    weekStart: baseKey,
    weekStartTime: weekStartDate.toISOString(),
    weekEndTime: weekEndDate.toISOString(),
    days,
    classHours,
    slots: weekSlots,
    upcoming
  };
}

async function gatherLiveAttendanceSessions() {
  const sessions = [];
  const teacherIds = new Set();
  const teacherTrackIds = new Set();

  const queries = [];
  if (M.QuickPassSession && isDbConnected(M.QuickPassSession)) {
    queries.push(M.QuickPassSession.find({ active: true }).select('teacherId teacherTrackId classId date').lean().then(rows => ({ type: 'Quick Pass', rows })).catch(() => ({ type: 'Quick Pass', rows: [] })));
  }
  if (M.ScanLiveSession && isDbConnected(M.ScanLiveSession)) {
    queries.push(M.ScanLiveSession.find({ active: true }).select('teacherId teacherTrackId classId date').lean().then(rows => ({ type: 'Live QR', rows })).catch(() => ({ type: 'Live QR', rows: [] })));
  }
  if (M.RepShareSession && isDbConnected(M.RepShareSession)) {
    queries.push(M.RepShareSession.find({ status: { $in: ['pending', 'in-progress', 'submitted'] } }).select('teacherId teacherTrackId teacherName className date').lean().then(rows => ({ type: 'Rep Share', rows })).catch(() => ({ type: 'Rep Share', rows: [] })));
  }
  if (M.LiveSession && isDbConnected(M.LiveSession)) {
    queries.push(M.LiveSession.find({ active: true }).select('teacherId teacherTrackId classId date').lean().then(rows => ({ type: 'Live Session', rows })).catch(() => ({ type: 'Live Session', rows: [] })));
  }

  const results = await Promise.all(queries);
  for (const res of results) {
    for (const r of res.rows || []) {
      sessions.push({ type: res.type, teacherId: r.teacherId ? String(r.teacherId) : '', teacherTrackId: r.teacherTrackId || '' });
      if (r.teacherId) teacherIds.add(String(r.teacherId));
      if (r.teacherTrackId) teacherTrackIds.add(r.teacherTrackId);
    }
  }
  return {
    sessionCount: sessions.length,
    teacherCount: Math.max(teacherIds.size, teacherTrackIds.size, sessions.length > 0 ? 1 : 0),
    teacherIds: Array.from(teacherIds),
    teacherTrackIds: Array.from(teacherTrackIds)
  };
}

async function countOpenSessionsBreakdown(affectedRoles = []) {
  if (!M.LoginSession || !isDbConnected(M.LoginSession)) {
    return { total: 0, affectedCount: 0 };
  }
  const now = new Date();
  const sessions = await M.LoginSession.find({ active: true, expiresAt: { $gt: now } })
    .select('trackId role username')
    .lean();
  const total = sessions.length;
  if (!total || !Array.isArray(affectedRoles) || !affectedRoles.length) {
    return { total, affectedCount: 0 };
  }

  // Determine admin tiers for teacher/admin sessions so counts are accurate
  const nonStuTrackIds = [...new Set(sessions.filter(s => s.role !== 'student' && s.trackId).map(s => s.trackId))];
  const teacherMap = new Map();
  if (nonStuTrackIds.length && M.Teacher && isDbConnected(M.Teacher)) {
    const tDocs = await M.Teacher.find({ trackId: { $in: nonStuTrackIds } })
      .select('trackId role adminFlag isAdmin isSudoAdmin isSuperAdmin isSubAdmin specials pageRights')
      .lean();
    for (const t of tDocs || []) {
      if (t.trackId) teacherMap.set(t.trackId, t);
    }
  }

  let affectedCount = 0;
  for (const s of sessions) {
    if (s.role === 'student') {
      if (affectedRoles.includes('student')) affectedCount++;
      continue;
    }
    if (s.role === 'board') continue;
    const tDoc = teacherMap.get(s.trackId) || { role: s.role };
    if (isSudoAdmin(tDoc)) continue;
    if (isSuperAdmin(tDoc)) {
      if (affectedRoles.includes('superadmin') || affectedRoles.includes('admin')) affectedCount++;
      continue;
    }
    if (isSubAdmin(tDoc) || tDoc.adminFlag === 'subadmin') {
      if (affectedRoles.includes('subadmin') || affectedRoles.includes('admin')) affectedCount++;
      continue;
    }
    if (affectedRoles.includes('teacher')) affectedCount++;
  }
  return { total, affectedCount };
}

async function countMailQueueStatus() {
  let failedEmails = 0;
  let queuedEmails = 0;
  let failedBatches = 0;
  if (M.BulkImportBatch && isDbConnected(M.BulkImportBatch)) {
    const batches = await M.BulkImportBatch.find({
      'eligibleRows.mailStatus': { $in: ['failed', 'queued'] }
    }).select('_id eligibleRows.mailStatus eligibleRows.isVerified eligibleRows.returned').lean();
    for (const b of batches || []) {
      let hasFailed = false;
      for (const r of b.eligibleRows || []) {
        if (!r || !r.isVerified || r.returned) continue;
        if (r.mailStatus === 'failed') {
          failedEmails++;
          hasFailed = true;
        } else if (r.mailStatus === 'queued') {
          queuedEmails++;
        }
      }
      if (hasFailed) failedBatches++;
    }
  }
  const mailCfg = await getMailerConfig().catch(() => ({ enabled: false, provider: 'none' }));
  return {
    mailerEnabled: Boolean(mailCfg.enabled && mailCfg.provider !== 'none'),
    failedEmails,
    queuedEmails,
    failedBatches
  };
}

function countQuarterHourRunsInWindow(startMs, endMs) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 0;
  const step = 15 * 60 * 1000;
  const firstTick = Math.ceil(startMs / step) * step;
  if (firstTick > endMs) return 0;
  return Math.floor((endMs - firstTick) / step) + 1;
}

function doesDailyTimeFallInWindow(hour, minute, startMs, endMs) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return false;
  // Walk each day around startMs..endMs in IST (UTC+05:30)
  const istOffset = 330 * 60 * 1000;
  const startDay = new Date(startMs + istOffset);
  startDay.setUTCHours(0, 0, 0, 0);
  for (let d = 0; d <= 7; d++) {
    const candidateIstMs = startDay.getTime() + d * 86400000 + (hour * 60 + minute) * 60000;
    const candidateUtcMs = candidateIstMs - istOffset;
    if (candidateUtcMs >= startMs && candidateUtcMs <= endMs) {
      return candidateUtcMs;
    }
    if (candidateUtcMs > endMs) break;
  }
  return false;
}

async function getDiagnostics({ windowEnd, affectedRoles } = {}) {
  const startedAtMs = Date.now();
  const [settingsMap, liveAtt, openSess, mailStatus, ttUpcoming, sysUpcoming] = await Promise.all([
    getSettings(['maintenance', 'mailer']).catch(() => ({})),
    gatherLiveAttendanceSessions(),
    countOpenSessionsBreakdown(Array.isArray(affectedRoles) ? affectedRoles : ['teacher', 'student']),
    countMailQueueStatus(),
    (M.MaintenanceWindow && isDbConnected(M.MaintenanceWindow))
      ? M.MaintenanceWindow.find({ status: { $in: ['scheduled', 'active'] }, endTime: { $gt: new Date() } }).sort({ startTime: 1 }).limit(3).lean()
      : [],
    (M.SystemMaintenanceWindow && isDbConnected(M.SystemMaintenanceWindow))
      ? M.SystemMaintenanceWindow.find({ status: 'scheduled', startTime: { $gt: new Date() } }).sort({ startTime: 1 }).limit(2).lean()
      : []
  ]);

  const maint = settingsMap.maintenance || {};
  const nowMs = Date.now();
  const winStartMs = maint.active && maint.startedAt ? new Date(maint.startedAt).getTime() : nowMs;
  const parsedEnd = windowEnd ? new Date(windowEnd).getTime() : (maint.endTime ? new Date(maint.endTime).getTime() : NaN);
  const winEndMs = Number.isFinite(parsedEnd) && parsedEnd > winStartMs ? parsedEnd : (winStartMs + 2 * 3600000);

  const dbConnected = mongoose.connection && mongoose.connection.readyState === 1;
  let restoreActive = false;
  try { restoreActive = Boolean(require('./restoreLock').isActive()); } catch (_) {}

  let archivingCount = 0;
  let bulkProcessingCount = 0;
  try {
    if (M.Class && isDbConnected(M.Class)) archivingCount = await M.Class.countDocuments({ archiveLock: { $ne: null } });
    if (M.BulkImportBatch && isDbConnected(M.BulkImportBatch)) bulkProcessingCount = await M.BulkImportBatch.countDocuments({ status: 'processing' });
  } catch (_) {}

  const inFlight = Math.max(0, getInFlightCount() - 1);

  let subJobStatus = { skippedForMaintenance: 0 };
  try { subJobStatus = require('../jobs/substitutionExpiry').getStatus(); } catch (_) {}

  const skippedSubRuns = countQuarterHourRunsInWindow(winStartMs, winEndMs);
  const archiveCheckInWin = doesDailyTimeFallInWindow(2, 0, winStartMs, winEndMs);
  const dayStartInWin = doesDailyTimeFallInWindow(7, 30, winStartMs, winEndMs);
  const nextTt = (ttUpcoming && ttUpcoming[0]) || null;
  const ttInWin = nextTt && new Date(nextTt.startTime).getTime() <= winEndMs && new Date(nextTt.endTime).getTime() >= winStartMs;

  const responseTimeMs = Math.max(1, Date.now() - startedAtMs);

  let safetyWarnings = 0;
  if (inFlight > 0) safetyWarnings++;
  if (liveAtt.sessionCount > 0) safetyWarnings++;
  if (restoreActive || archivingCount > 0 || bulkProcessingCount > 0 || !dbConnected) safetyWarnings++;

  let liveErrors = 0;
  let liveWarnings = 0;
  if (!dbConnected) liveErrors++;
  if (mailStatus.failedEmails > 0) liveErrors++;
  if (maint.active && (subJobStatus.skippedForMaintenance || 0) > 0) liveWarnings++;

  return {
    checkedAt: new Date().toISOString(),
    durationSec: Math.max(1, Math.round((Date.now() - startedAtMs) / 1000)),
    durationMs: responseTimeMs,
    windowStart: new Date(winStartMs).toISOString(),
    windowEnd: new Date(winEndMs).toISOString(),
    safetyTest: {
      warningCount: safetyWarnings,
      ifServerStops: {
        requestsInFlight: {
          count: inFlight,
          status: inFlight > 0 ? 'warn' : 'ok',
          text: inFlight > 0
            ? `${inFlight} request${inFlight === 1 ? '' : 's'} currently running.`
            : '0 running. Nothing gets cut off.'
        },
        liveAttendance: {
          count: liveAtt.sessionCount,
          teacherCount: liveAtt.teacherCount,
          status: liveAtt.sessionCount > 0 ? 'warn' : 'ok',
          text: liveAtt.sessionCount > 0
            ? `${liveAtt.teacherCount} teacher${liveAtt.teacherCount === 1 ? ' is' : 's are'} taking attendance now. Unsaved marks would be lost.`
            : '0 active attendance sessions. Safe to start.'
        },
        openSessions: {
          total: openSess.total,
          affectedCount: openSess.affectedCount,
          status: 'ok',
          text: openSess.total > 0
            ? `${openSess.total} ${openSess.total === 1 ? 'person is' : 'people are'} signed in. ${openSess.affectedCount > 0 ? `${openSess.affectedCount} will see the maintenance page.` : 'None of them are blocked.'}`
            : '0 active sessions right now.'
        },
        databaseWrites: {
          ok: dbConnected && !restoreActive && archivingCount === 0 && bulkProcessingCount === 0,
          status: (!dbConnected || restoreActive || archivingCount > 0 || bulkProcessingCount > 0) ? 'warn' : 'ok',
          text: !dbConnected
            ? 'Database disconnected.'
            : (restoreActive || archivingCount > 0 || bulkProcessingCount > 0)
              ? 'Active background write job in progress.'
              : 'Everything is saved. Safe to stop.'
        }
      },
      schedulesInsideWindow: [
        {
          id: 'sub-expiry',
          title: 'Substitution expiry · every 15 min',
          status: skippedSubRuns > 0 ? 'warn' : 'ok',
          tag: skippedSubRuns > 0 ? 'Skipped' : '',
          text: skippedSubRuns > 0
            ? `Skips ${skippedSubRuns} run${skippedSubRuns === 1 ? '' : 's'} and catches up after.`
            : 'Outside the window.'
        },
        {
          id: 'archive-integrity',
          title: 'Archive integrity · 02:00',
          status: archiveCheckInWin ? 'warn' : 'ok',
          tag: archiveCheckInWin ? 'Delayed' : '',
          text: archiveCheckInWin ? 'Nightly vault check falls inside this window.' : 'Outside the window.'
        },
        {
          id: 'timetable-golive',
          title: nextTt
            ? `Timetable go-live · ${new Date(nextTt.startTime).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}`
            : 'Timetable go-live',
          status: ttInWin ? 'warn' : 'ok',
          tag: ttInWin ? 'Overlap' : '',
          text: nextTt
            ? (ttInWin ? 'Conflicts with this maintenance window.' : 'Outside the window.')
            : 'No upcoming timetable go-live booked.'
        }
      ]
    },
    liveChecks: {
      errorCount: liveErrors,
      warningCount: liveWarnings,
      serverRightNow: [
        {
          id: 'server-responding',
          title: 'Server responding',
          status: 'ok',
          text: `Admin requests answered in ${responseTimeMs} ms.`
        },
        {
          id: 'database',
          title: 'Database',
          status: dbConnected ? 'ok' : 'error',
          text: dbConnected ? 'Connected. Writes are saved.' : 'Disconnected from MongoDB.'
        },
        {
          id: 'mail-worker',
          title: 'Mail worker',
          status: mailStatus.failedEmails > 0 ? 'error' : (!mailStatus.mailerEnabled ? 'warn' : 'ok'),
          failedCount: mailStatus.failedEmails,
          queuedCount: mailStatus.queuedEmails,
          canRetry: mailStatus.failedEmails > 0,
          text: mailStatus.failedEmails > 0
            ? `${mailStatus.failedEmails} login email${mailStatus.failedEmails === 1 ? '' : 's'} failed to send. A retry is queued.`
            : mailStatus.queuedEmails > 0
              ? `${mailStatus.queuedEmails} login email${mailStatus.queuedEmails === 1 ? '' : 's'} queued for scheduled delivery.`
              : (!mailStatus.mailerEnabled ? 'Mailer is turned off in Settings.' : 'Ready. No failed login emails.')
        }
      ],
      schedulesDuringMaintenance: [
        {
          id: 'sub-expiry',
          title: 'Substitution expiry · every 15 min',
          status: (subJobStatus.skippedForMaintenance || 0) > 0 ? 'warn' : (maint.active ? 'warn' : 'ok'),
          tag: maint.active ? 'Paused' : '',
          text: maint.active
            ? `Paused. ${subJobStatus.skippedForMaintenance || 0} run${(subJobStatus.skippedForMaintenance || 0) === 1 ? '' : 's'} skipped so far.`
            : 'Running normally.'
        },
        {
          id: 'day-start',
          title: 'Day start · 07:30',
          status: dayStartInWin ? 'warn' : 'ok',
          text: dayStartInWin ? 'Scheduled inside this window.' : 'Not due until tomorrow.'
        },
        {
          id: 'timetable-golive',
          title: nextTt
            ? `Timetable go-live · ${new Date(nextTt.startTime).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}`
            : 'Timetable go-live',
          status: ttInWin ? 'warn' : 'ok',
          text: nextTt
            ? (ttInWin ? 'Overlaps with current window.' : 'Not due yet.')
            : 'None scheduled.'
        }
      ]
    },
    nextScheduledMaintenance: (sysUpcoming && sysUpcoming[0]) || null
  };
}

async function notifyLiveAttendanceTeachers(actor, req) {
  const liveAtt = await gatherLiveAttendanceSessions();
  if (!liveAtt.sessionCount) {
    return { notifiedCount: 0, message: 'No teachers are taking live attendance right now.' };
  }

  let teachers = [];
  if (M.Teacher && isDbConnected(M.Teacher)) {
    const orList = [];
    if (liveAtt.teacherIds.length) orList.push({ _id: { $in: liveAtt.teacherIds } });
    if (liveAtt.teacherTrackIds.length) orList.push({ trackId: { $in: liveAtt.teacherTrackIds } });
    if (orList.length) {
      teachers = await M.Teacher.find({ $or: orList }).select('_id trackId fullName name').lean();
    }
  }

  const msg = 'System maintenance is about to start. Please save and close your live attendance session to avoid losing marks.';
  const docs = (teachers || []).map(t => ({
    type: 'system-alert',
    from: actor?.name || 'System Administrator',
    fromRole: 'Admin',
    toTeacherId: t._id,
    toTeacherTrackId: t.trackId || '',
    toTeacherName: t.fullName || t.name || '',
    priority: 'Urgent',
    status: 'Delivered',
    dedupeKey: `maint_live_att_${Date.now()}_${t._id}`,
    message: msg
  }));

  if (docs.length > 0) {
    try {
      await sendNotices('sys.alert', docs, { reason: 'chosen', actor });
    } catch (noticeErr) {
      console.warn('[SystemMaintenance] Live attendance notice failed:', noticeErr.message);
    }
  }

  await logAction(
    actor?._id || actor?.trackId,
    actor?.name || 'Admin',
    actor?.role || 'admin',
    'Notified Live Attendance Teachers',
    `Notified ${docs.length} teacher(s) with active attendance sessions before maintenance`,
    'maintenance',
    'info',
    req?.ip || '',
    actor?.sessionId || '',
    { module: 'settings', subType: 'action', trackId: actor?.trackId }
  );

  return {
    notifiedCount: docs.length,
    message: docs.length
      ? `Notified ${docs.length} teacher${docs.length === 1 ? '' : 's'} taking live attendance.`
      : 'No matching teacher records found.'
  };
}

async function retryFailedLoginEmails(req) {
  if (!M.BulkImportBatch || !isDbConnected(M.BulkImportBatch)) {
    return { batchesProcessed: 0, sent: 0, failed: 0, errors: [] };
  }
  const { sendWaiting, portalUrlFrom } = require('./bulk/mail');
  const portalUrl = portalUrlFrom(req);
  const batches = await M.BulkImportBatch.find({ 'eligibleRows.mailStatus': 'failed' }).select('_id').limit(20).lean();
  let sent = 0;
  let failed = 0;
  const errors = [];
  for (const b of batches || []) {
    const r = await sendWaiting(b._id, { portalUrl });
    sent += r.sent || 0;
    failed += r.failed || 0;
    if (Array.isArray(r.errors)) errors.push(...r.errors.slice(0, 3));
  }
  return {
    batchesProcessed: (batches || []).length,
    sent,
    failed,
    errors: errors.slice(0, 5)
  };
}

async function getActivityLog(limit = 30) {
  if (!M.Log || !isDbConnected(M.Log)) return [];
  const actions = [
    'Maintenance Mode Enabled',
    'Maintenance Mode Disabled',
    'Maintenance Mode Extended',
    'Maintenance Configuration Saved',
    'Maintenance Window Scheduled',
    'Maintenance Window Updated',
    'Maintenance Window Cancelled',
    'Notified Live Attendance Teachers',
    'Special Access Granted',
    'Special Access Removed'
  ];
  return await M.Log.find({
    $or: [
      { category: 'maintenance' },
      { action: { $in: actions } }
    ]
  }).sort({ time: -1, createdAt: -1 }).limit(Math.min(50, Math.max(1, Number(limit) || 30))).lean();
}

async function getPublicMaintenanceStatus() {
  const st = await getMaintenanceRuntimeState();
  let timetableWin = null;
  try {
    const ttSvc = require('./maintenanceWindow.service');
    const candidate = await ttSvc.getCachedActiveMaintenanceWindow();
    if (candidate) {
      const nowMs = Date.now();
      const endMs = candidate.endTime ? new Date(candidate.endTime).getTime() : NaN;
      const pastEnd = Number.isFinite(endMs) && endMs <= nowMs;
      if (!pastEnd && !ttSvc.isAfter0815Cutoff(candidate, new Date(nowMs))) {
        timetableWin = candidate;
      }
    }
  } catch (_) {}

  if (!st.active && timetableWin) {
    return {
      phase: 'active',
      active: true,
      timetableActive: true,
      message: 'Timetable push deployment is in progress. System will reopen shortly.',
      startsAt: timetableWin.startTime || null,
      endsAt: timetableWin.endTime || null,
      originalEndTime: timetableWin.endTime || null,
      extendedByMinutes: 0,
      extendedAt: null,
      headsUpAt: null,
      freezeAt: null,
      signOutAt: null,
      closingSummary: null,
      postBackOnlineUntil: null,
      serverTime: new Date().toISOString()
    };
  }

  return {
    phase: st.phase,
    active: st.active,
    timetableActive: false,
    message: st.message,
    startsAt: st.startsAt ? new Date(st.startsAt).toISOString() : null,
    endsAt: st.endsAt ? new Date(st.endsAt).toISOString() : null,
    originalEndTime: st.originalEndTime ? new Date(st.originalEndTime).toISOString() : null,
    extendedByMinutes: Number(st.extendedByMinutes) || 0,
    extendedAt: st.extendedAt ? new Date(st.extendedAt).toISOString() : null,
    headsUpAt: st.headsUpAt ? new Date(st.headsUpAt).toISOString() : null,
    freezeAt: st.freezeAt ? new Date(st.freezeAt).toISOString() : null,
    signOutAt: st.signOutAt ? new Date(st.signOutAt).toISOString() : null,
    headsUpMinutes: st.headsUpMinutes,
    freezeMinutes: st.freezeMinutes,
    signOutMinutes: st.signOutMinutes,
    closingSummary: st.closingSummary || null,
    postBackOnlineUntil: st.postBackOnlineUntil ? new Date(st.postBackOnlineUntil).toISOString() : null,
    serverTime: new Date().toISOString()
  };
}

async function listSpecialUsers() {
  const maint = await getMaintSettingValue();
  const users = Array.isArray(maint?.specialUsers) ? maint.specialUsers.slice(0, MAX_SPECIAL_USERS) : [];
  return { count: users.length, max: MAX_SPECIAL_USERS, users };
}

async function searchStaffForSpecialAccess(queryStr = '') {
  if (!M.Teacher || !isDbConnected(M.Teacher)) return [];
  const q = String(queryStr || '').trim();
  const filter = { status: { $ne: 'Inactive' } };
  if (q) {
    const safeRx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ fullName: safeRx }, { name: safeRx }, { trackId: safeRx }, { department: safeRx }];
  }
  const [teachers, maint] = await Promise.all([
    M.Teacher.find(filter)
      .select('_id trackId fullName name designation department deptCode role adminFlag isAdmin isSudoAdmin specials pageRights')
      .limit(25)
      .lean(),
    getMaintSettingValue()
  ]);
  const existingIds = new Set((maint?.specialUsers || []).map(u => String(u.trackId)));
  const activeTrackIds = new Set();
  if (M.User && isDbConnected(M.User) && teachers.length) {
    const uDocs = await M.User.find({
      trackId: { $in: teachers.map(t => t.trackId).filter(Boolean) },
      status: 'active'
    }).select('trackId').lean();
    for (const u of uDocs || []) activeTrackIds.add(u.trackId);
  }
  return (teachers || [])
    .filter(t => t.trackId && !isSudoAdmin(t) && !existingIds.has(t.trackId) && (activeTrackIds.size === 0 || activeTrackIds.has(t.trackId)))
    .slice(0, 10)
    .map(t => ({
      teacherId: String(t._id),
      trackId: t.trackId,
      name: t.fullName || t.name || t.trackId,
      designation: t.designation || (t.isHod ? 'HOD' : (t.isTimeTableCoordinator ? 'Timetable coordinator' : 'Faculty')),
      deptCode: t.deptCode || t.department || ''
    }));
}

async function syncSpecialUsersAcrossTargets(list, actorName = 'Admin') {
  const current = await getMaintSettingValue();
  const nextVal = Object.assign({}, current || {}, { specialUsers: list });
  await M.Settings.findOneAndUpdate(
    { key: 'maintenance' },
    { $set: { card: 'System Utilities', value: nextVal, updatedBy: actorName } },
    { upsert: true }
  );
  invalidateSettingsCache('maintenance');
  if (M.SystemMaintenanceWindow && isDbConnected(M.SystemMaintenanceWindow)) {
    await M.SystemMaintenanceWindow.updateMany(
      { status: { $in: ['scheduled', 'active'] } },
      { $set: { specialUsers: list } }
    );
  }
  clearScheduledCache();
}

async function addSpecialUser(trackId, actor, req) {
  const cleanTrack = String(trackId || '').trim();
  if (!cleanTrack) return { ok: false, status: 400, error: 'Staff track ID is required.' };
  const current = await getMaintSettingValue();
  const list = Array.isArray(current?.specialUsers) ? current.specialUsers.slice() : [];
  if (list.some(u => u && u.trackId === cleanTrack)) {
    return { ok: false, status: 409, error: 'This user already has special access.' };
  }
  if (list.length >= MAX_SPECIAL_USERS) {
    return { ok: false, status: 400, error: `Maximum ${MAX_SPECIAL_USERS} special-access people allowed. Remove someone first.` };
  }
  const teacher = await M.Teacher.findOne({ trackId: cleanTrack, status: { $ne: 'Inactive' } })
    .select('_id trackId fullName name designation department deptCode role adminFlag isAdmin isSudoAdmin specials pageRights')
    .lean();
  if (!teacher) {
    return { ok: false, status: 404, error: 'Staff member not found or inactive.' };
  }
  if (isSudoAdmin(teacher)) {
    return { ok: false, status: 400, error: 'Sudo Admin is always allowed and not counted.' };
  }
  const userDoc = M.User && isDbConnected(M.User)
    ? await M.User.findOne({ trackId: cleanTrack }).select('_id status').lean()
    : null;
  if (!userDoc || userDoc.status !== 'active') {
    return { ok: false, status: 400, error: 'User account is inactive or missing.' };
  }

  const entry = {
    userId: userDoc._id || null,
    teacherId: teacher._id || null,
    trackId: teacher.trackId,
    name: teacher.fullName || teacher.name || teacher.trackId,
    designation: teacher.designation || (teacher.isHod ? 'HOD' : 'Faculty'),
    deptCode: teacher.deptCode || teacher.department || ''
  };
  list.push(entry);
  await syncSpecialUsersAcrossTargets(list, actor?.name || 'Sudo Admin');

  await logAction(
    actor?._id || actor?.trackId,
    actor?.name || 'Sudo Admin',
    actor?.role || 'admin',
    'Special Access Granted',
    `Granted maintenance exemption to ${entry.trackId} (${list.length}/${MAX_SPECIAL_USERS})`,
    'maintenance',
    'info',
    req?.ip || '',
    actor?.sessionId || '',
    { module: 'settings', subType: 'action', trackId: actor?.trackId }
  );

  return { ok: true, entry, users: list };
}

async function removeSpecialUser(trackId, actor, req) {
  const cleanTrack = String(trackId || '').trim();
  const current = await getMaintSettingValue();
  const list = Array.isArray(current?.specialUsers) ? current.specialUsers.slice() : [];
  const nextList = list.filter(u => u && u.trackId !== cleanTrack);
  if (nextList.length === list.length) {
    return { ok: false, status: 404, error: 'Person not found in special access list.' };
  }
  await syncSpecialUsersAcrossTargets(nextList, actor?.name || 'Sudo Admin');

  await logAction(
    actor?._id || actor?.trackId,
    actor?.name || 'Sudo Admin',
    actor?.role || 'admin',
    'Special Access Removed',
    `Removed maintenance exemption from ${cleanTrack} (${nextList.length}/${MAX_SPECIAL_USERS})`,
    'maintenance',
    'info',
    req?.ip || '',
    actor?.sessionId || '',
    { module: 'settings', subType: 'action', trackId: actor?.trackId }
  );

  return { ok: true, users: nextList };
}

async function forceSaveAndCloseOpenAttendanceAndJobs(winTrackId = '', nowDate = new Date()) {
  let autoClosedAttendanceCount = 0;
  let autoClosedJobCount = 0;
  const teacherNotices = new Map();

  const registerTeacher = (doc, label) => {
    const tid = doc?.teacherTrackId || '';
    const oid = doc?.teacherId ? String(doc.teacherId) : '';
    const key = tid || oid;
    if (!key) return;
    if (!teacherNotices.has(key)) {
      teacherNotices.set(key, { teacherId: doc.teacherId || null, teacherTrackId: tid, types: new Set() });
    }
    teacherNotices.get(key).types.add(label);
  };

  try {
    if (M.QuickPassSession && isDbConnected(M.QuickPassSession)) {
      const openQp = await M.QuickPassSession.find({ active: true }).select('_id teacherId teacherTrackId').lean();
      if (openQp.length) {
        const res = await M.QuickPassSession.updateMany(
          { _id: { $in: openQp.map(d => d._id) }, active: true },
          { $set: { active: false, endedAt: nowDate, isFinalSaved: true, autoClosedByMaintenance: true, maintenanceWindowTrackId: winTrackId } }
        );
        autoClosedAttendanceCount += Number(res?.modifiedCount || 0);
        openQp.forEach(d => registerTeacher(d, 'Quick Pass'));
      }
    }
    if (M.ScanLiveSession && isDbConnected(M.ScanLiveSession)) {
      const openQr = await M.ScanLiveSession.find({ active: true }).select('_id teacherId teacherTrackId').lean();
      if (openQr.length) {
        const res = await M.ScanLiveSession.updateMany(
          { _id: { $in: openQr.map(d => d._id) }, active: true },
          { $set: { active: false, endedAt: nowDate, isFinalSaved: true, autoClosedByMaintenance: true, maintenanceWindowTrackId: winTrackId } }
        );
        autoClosedAttendanceCount += Number(res?.modifiedCount || 0);
        openQr.forEach(d => registerTeacher(d, 'Live QR'));
      }
    }
    if (M.LiveSession && isDbConnected(M.LiveSession)) {
      const openLs = await M.LiveSession.find({ active: true }).select('_id teacherId teacherTrackId').lean();
      if (openLs.length) {
        const res = await M.LiveSession.updateMany(
          { _id: { $in: openLs.map(d => d._id) }, active: true },
          { $set: { active: false, autoClosedByMaintenance: true, maintenanceWindowTrackId: winTrackId } }
        );
        autoClosedAttendanceCount += Number(res?.modifiedCount || 0);
        openLs.forEach(d => registerTeacher(d, 'Live session'));
      }
    }
    if (M.RepShareSession && isDbConnected(M.RepShareSession)) {
      const openRep = await M.RepShareSession.find({ status: { $in: ['pending', 'in-progress'] } }).select('_id teacherId teacherTrackId').lean();
      if (openRep.length) {
        const res = await M.RepShareSession.updateMany(
          { _id: { $in: openRep.map(d => d._id) }, status: { $in: ['pending', 'in-progress'] } },
          { $set: { status: 'submitted', submittedAt: nowDate, isFinalSaved: true, autoClosedByMaintenance: true, maintenanceWindowTrackId: winTrackId } }
        );
        autoClosedAttendanceCount += Number(res?.modifiedCount || 0);
        openRep.forEach(d => registerTeacher(d, 'Rep Share'));
      }
    }
    if (M.BulkImportBatch && isDbConnected(M.BulkImportBatch)) {
      autoClosedJobCount = await M.BulkImportBatch.countDocuments({ status: 'processing' });
    }
  } catch (err) {
    console.warn('[SystemMaintenance] forceSaveAndClose error:', err.message);
  }

  if (teacherNotices.size > 0) {
    const docs = [];
    for (const [k, info] of teacherNotices.entries()) {
      docs.push({
        type: 'system-alert',
        from: 'System Maintenance',
        fromRole: 'System',
        toTeacherId: info.teacherId,
        toTeacherTrackId: info.teacherTrackId,
        priority: 'Normal',
        status: 'Delivered',
        dedupeKey: `smw_autosave_${winTrackId || 'manual'}_${k}`,
        message: `Your open attendance session (${Array.from(info.types).join(', ')}) was saved automatically before maintenance started.`
      });
    }
    try {
      await sendNotices('sys.alert', docs, { reason: 'broadcast' });
    } catch (noticeErr) {
      console.warn('[SystemMaintenance] auto-save teacher notice failed:', noticeErr.message);
    }
  }

  return { autoClosedAttendanceCount, autoClosedJobCount };
}

async function signOutNonSudoSessions(specialUsersList = null) {
  if (!M.LoginSession || !isDbConnected(M.LoginSession)) return 0;
  const now = new Date();
  const sessions = await M.LoginSession.find({ active: true, expiresAt: { $gt: now } })
    .select('_id sessionId trackId role')
    .lean();
  if (!sessions.length) return 0;

  let specials = specialUsersList;
  if (!Array.isArray(specials)) {
    const maint = await getMaintSettingValue();
    specials = Array.isArray(maint?.specialUsers) ? maint.specialUsers : [];
  }
  const specialTrackSet = new Set(specials.map(u => String(u?.trackId || '')).filter(Boolean));

  const teacherTracks = [...new Set(sessions.filter(s => s.role !== 'student' && s.role !== 'board' && s.trackId).map(s => s.trackId))];
  const sudoTracks = new Set();
  if (teacherTracks.length && M.Teacher && isDbConnected(M.Teacher)) {
    const docs = await M.Teacher.find({ trackId: { $in: teacherTracks } })
      .select('trackId role adminFlag isAdmin isSudoAdmin specials pageRights')
      .lean();
    for (const d of docs || []) {
      if (isSudoAdmin(d) && d.trackId) sudoTracks.add(d.trackId);
    }
  }

  const targetSessionIds = sessions
    .filter(s => s.role !== 'board' && s.role !== 'sudo' && !sudoTracks.has(s.trackId) && !specialTrackSet.has(s.trackId))
    .map(s => s.sessionId);

  if (!targetSessionIds.length) return 0;

  const upd = await M.LoginSession.updateMany(
    { sessionId: { $in: targetSessionIds }, active: true },
    { $set: { active: false, logoutAt: now, logoutMethod: 'forced' } }
  );
  return upd?.modifiedCount || 0;
}

function closeMaintenanceSockets(state) {
  const isExempt = (u) => isUserSpecialAccess(u, u?.access, state);
  try { require('./notify/socket').closeBlockedSocketsForMaintenance(state, isExempt); } catch (_) {}
  try { require('./timetable.socket').closeBlockedSocketsForSystemMaintenance(state, isExempt); } catch (_) {}
}

/** Starts a window: saves what is open, signs people out and closes the portal. Steps already taken before are not repeated. */
async function startWindow(win, nowDate = new Date()) {
  if (!win.signOutTriggeredAt) {
    await signOutForWindow(win, nowDate);
    win.freezeTriggeredAt = win.freezeTriggeredAt || nowDate;
  }
  win.status = 'active';
  win.startedAt = nowDate;
  await win.save();
  clearScheduledCache();
  await activateMaintenanceFromWindow(win);
}

/** The sign-out before a window: open attendance is saved, running jobs stop, and nearly everyone is signed out. */
async function signOutForWindow(win, nowDate) {
  const closed = await forceSaveAndCloseOpenAttendanceAndJobs(win.trackId, nowDate);
  const signOutCount = await signOutNonSudoSessions(win.sudoOnly ? [] : win.specialUsers).catch(() => 0);
  win.freezeFlags = {
    autoClosedAttendanceCount: closed.autoClosedAttendanceCount,
    autoClosedJobCount: closed.autoClosedJobCount,
    signOutCount,
    signedOutAt: nowDate
  };
  win.signOutTriggeredAt = nowDate;
}

/** Ends a window and opens the portal again. */
async function endWindow(win, nowDate = new Date()) {
  win.status = 'completed';
  win.completedAt = nowDate;
  await win.save();
  clearScheduledCache();
  await completeMaintenanceFromWindow(win);
}

async function activateMaintenanceFromWindow(win) {
  const current = await getMaintSettingValue();
  const specialUsers = Array.isArray(win.specialUsers) && win.specialUsers.length
    ? win.specialUsers
    : (Array.isArray(current?.specialUsers) ? current.specialUsers : []);
  const leads = normalizePhaseLeads(win);
  const payload = Object.assign({}, current || {}, {
    active: true,
    message: win.message || 'System is under scheduled maintenance. Please try again later.',
    affectedRoles: Array.isArray(win.affectedRoles) && win.affectedRoles.length ? win.affectedRoles : ['teacher', 'student'],
    startedAt: win.startTime || new Date(),
    endTime: win.endTime,
    originalEndTime: win.originalEndTime || win.endTime,
    extendedByMinutes: Number(win.extendedByMinutes) || 0,
    extendedAt: win.extendedAt || null,
    headsUpMinutes: leads.headsUpMinutes,
    freezeMinutes: leads.freezeMinutes,
    signOutMinutes: leads.signOutMinutes,
    specialUsers,
    sudoOnly: win.sudoOnly === true,
    closingSummary: win.freezeFlags ? {
      attendanceSavedCount: Number(win.freezeFlags.autoClosedAttendanceCount) || 0,
      jobsStoppedCount: Number(win.freezeFlags.autoClosedJobCount) || 0,
      signOutCount: Number(win.freezeFlags.signOutCount) || 0,
      signedOutAt: win.freezeFlags.signedOutAt || null
    } : null,
    postBackOnlineUntil: null,
    scheduledWindowTrackId: win.trackId
  });
  await M.Settings.findOneAndUpdate(
    { key: 'maintenance' },
    { $set: { card: 'System Utilities', value: payload, updatedBy: 'Scheduled Maintenance' } },
    { upsert: true }
  );
  invalidateSettingsCache('maintenance');
  clearScheduledCache();
  try { require('../jobs/substitutionExpiry').resetSkipCounter(); } catch (_) {}

  closeMaintenanceSockets({
    phase: 'active',
    message: payload.message,
    endsAt: payload.endTime,
    specialUsers,
    sudoOnly: payload.sudoOnly
  });

  await logAction(
    'SYSTEM',
    'Scheduled Maintenance',
    'system',
    'Maintenance Mode Enabled',
    `Scheduled window ${win.trackId} activated · Roles blocked: ${payload.affectedRoles.join(', ') || 'none'}`,
    'maintenance',
    'warning',
    '',
    '',
    { module: 'settings', subType: 'action' }
  );
}

async function completeMaintenanceFromWindow(win) {
  const current = await getMaintSettingValue().catch(() => null);
  if (current?.active && (!current.scheduledWindowTrackId || current.scheduledWindowTrackId === win.trackId)) {
    const backUntil = new Date(Date.now() + 15 * 60 * 1000);
    const payload = Object.assign({}, current || {}, {
      active: false,
      message: current.message || win.message || 'System under maintenance. Please try again later.',
      affectedRoles: current.affectedRoles || win.affectedRoles || [],
      startedAt: null,
      endTime: null,
      originalEndTime: null,
      extendedByMinutes: 0,
      extendedAt: null,
      postBackOnlineUntil: backUntil,
      closingSummary: null,
      sudoOnly: false,
      scheduledWindowTrackId: null
    });
    await M.Settings.findOneAndUpdate(
      { key: 'maintenance' },
      { $set: { card: 'System Utilities', value: payload, updatedBy: 'Scheduled Maintenance' } },
      { upsert: true }
    );
    invalidateSettingsCache('maintenance');
    clearScheduledCache();
    await logAction(
      'SYSTEM',
      'Scheduled Maintenance',
      'system',
      'Maintenance Mode Disabled',
      `Scheduled window ${win.trackId} completed automatically`,
      'maintenance',
      'info',
      '',
      '',
      { module: 'settings', subType: 'action' }
    );
  }
}

module.exports = {
  startWindow,
  signOutForWindow,
  endWindow,
  clearScheduledCache,
  normalizePhaseLeads,
  isUserSpecialAccess,
  getScheduledMaintenancePhase,
  getMaintenanceRuntimeState,
  getPublicMaintenanceStatus,
  isPreMaintenanceAttendanceLocked,
  findOverlappingWindows,
  scheduleWindow,
  updateScheduledWindow,
  cancelScheduledWindow,
  getScheduleSlots,
  getDiagnostics,
  notifyLiveAttendanceTeachers,
  retryFailedLoginEmails,
  getActivityLog,
  listSpecialUsers,
  searchStaffForSpecialAccess,
  addSpecialUser,
  removeSpecialUser,
  forceSaveAndCloseOpenAttendanceAndJobs,
  signOutNonSudoSessions,
  closeMaintenanceSockets,
  activateMaintenanceFromWindow,
  completeMaintenanceFromWindow
};
