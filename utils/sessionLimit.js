'use strict';

/**
 * Normalizes the security.maxActiveSessionsPerUser setting value.
 * Allowed values: 'off' | '1' | '2'
 */
function normalizeSessionLimit(raw) {
  const val = String(raw ?? 'off').trim().toLowerCase();
  if (val === '1' || val === '2') return val;
  return 'off';
}

/**
 * Classifies a login session into either 'mobile' (phone/tablet/app)
 * or 'desktop' (laptop/system/web browser).
 */
function classifySessionDevice(deviceInfo, userAgent = '') {
  const rawType = String(
    (deviceInfo && deviceInfo.deviceType) || ''
  ).trim().toLowerCase();

  if (
    rawType === 'mobile' ||
    rawType === 'phone' ||
    rawType === 'smartphone' ||
    rawType === 'ios' ||
    rawType === 'android' ||
    rawType === 'tablet' ||
    rawType === 'ipad'
  ) {
    return 'mobile';
  }
  if (
    rawType === 'desktop' ||
    rawType === 'web' ||
    rawType === 'laptop' ||
    rawType === 'system' ||
    rawType === 'pc'
  ) {
    return 'desktop';
  }

  const ua = String(userAgent || '').toLowerCase();
  if (/mobile|android|iphone|ipod|ipad|tablet/.test(ua)) {
    return 'mobile';
  }
  return 'desktop';
}

/**
 * Given existing active sessions and the new login's device category,
 * returns the list of sessionIds that must be auto-logged out.
 *
 * - 'off': never terminates old sessions (multiple sessions allowed).
 * - '1':   terminates ALL other active sessions for this user (shared across mobile & desktop).
 * - '2':   terminates prior active sessions in the SAME device category only
 *          (keeps 1 mobile phone session + 1 website/desktop session alive).
 */
function selectSessionsToTerminate({ limitMode, existingSessions = [], newSessionId, newDeviceCategory }) {
  const mode = normalizeSessionLimit(limitMode);
  if (mode === 'off') return [];

  const others = (existingSessions || []).filter(
    (s) => s && s.sessionId && String(s.sessionId) !== String(newSessionId)
  );

  if (mode === '1') {
    return others.map((s) => String(s.sessionId));
  }

  // mode === '2': 1 mobile + 1 desktop/website
  const targetCat = newDeviceCategory === 'mobile' ? 'mobile' : 'desktop';
  return others
    .filter((s) => classifySessionDevice(s.deviceInfo, s.userAgent || s.ua) === targetCat)
    .map((s) => String(s.sessionId));
}

/**
 * Enforces the active session limit for a single user upon login.
 * Immediately marks evicted sessions inactive in both LoginSession and LoginHistory.
 */
async function enforceActiveSessionLimit({ M, trackId, newSessionId, newDeviceInfo, newUserAgent, limitMode, now = new Date() }) {
  const mode = normalizeSessionLimit(limitMode);
  if (mode === 'off' || !trackId || !M || !M.LoginSession) {
    return { mode, terminatedCount: 0, terminatedSessionIds: [] };
  }

  let sessionIdsToTerminate = [];
  if (mode === '1') {
    await Promise.all([
      M.LoginSession.updateMany(
        { trackId, active: true, sessionId: { $ne: newSessionId } },
        { $set: { active: false, logoutAt: now, logoutMethod: 'forced' } }
      ),
      M.LoginHistory
        ? M.LoginHistory.updateOne(
            { trackId },
            {
              $set: {
                'history.$[h].active': false,
                'history.$[h].current': 'Logged Out',
                'history.$[h].logoutTime': now,
                'history.$[h].logoutMethod': 'forced'
              }
            },
            { arrayFilters: [{ 'h.active': true, 'h.sessionId': { $ne: newSessionId } }] }
          )
        : Promise.resolve()
    ]);
    return { mode, terminatedCount: -1, terminatedSessionIds: [] };
  }

  // mode === '2': load active sessions and evict only those in the same device category
  const newDeviceCategory = classifySessionDevice(newDeviceInfo, newUserAgent);
  const existing = await M.LoginSession.find({
    trackId,
    active: true,
    sessionId: { $ne: newSessionId }
  })
    .select('sessionId deviceInfo userAgent ua')
    .lean();

  sessionIdsToTerminate = selectSessionsToTerminate({
    limitMode: mode,
    existingSessions: existing,
    newSessionId,
    newDeviceCategory
  });

  if (sessionIdsToTerminate.length > 0) {
    await Promise.all([
      M.LoginSession.updateMany(
        { trackId, active: true, sessionId: { $in: sessionIdsToTerminate } },
        { $set: { active: false, logoutAt: now, logoutMethod: 'forced' } }
      ),
      M.LoginHistory
        ? M.LoginHistory.updateOne(
            { trackId },
            {
              $set: {
                'history.$[h].active': false,
                'history.$[h].current': 'Logged Out',
                'history.$[h].logoutTime': now,
                'history.$[h].logoutMethod': 'forced'
              }
            },
            { arrayFilters: [{ 'h.active': true, 'h.sessionId': { $in: sessionIdsToTerminate } }] }
          )
        : Promise.resolve()
    ]);
  }

  return {
    mode,
    deviceCategory: newDeviceCategory,
    terminatedCount: sessionIdsToTerminate.length,
    terminatedSessionIds: sessionIdsToTerminate
  };
}

module.exports = {
  normalizeSessionLimit,
  classifySessionDevice,
  selectSessionsToTerminate,
  enforceActiveSessionLimit
};
