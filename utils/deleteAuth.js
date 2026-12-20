/**
 * utils/deleteAuth.js
 * Constant-time delete password verification, single-use re-authentication token issuance,
 * and destructive action verification for institution-wide purge routes.
 */

const crypto = require('crypto');
const { getSetting } = require('./settingsCache');
const bcrypt = require('@node-rs/bcrypt');
const cfg = require('../config');
const M = require('../models');

const DELETE_TOKEN_TTL_MS = 2 * 60 * 1000; // 2 minutes, single-use
const deleteTokenStore = new Map();

// Periodic cleanup for expired delete tokens
setInterval(() => {
  const now = Date.now();
  for (const [tok, entry] of deleteTokenStore.entries()) {
    if (!entry || entry.expiresAt <= now) {
      deleteTokenStore.delete(tok);
    }
  }
}, 5 * 60 * 1000).unref();

/**
 * Constant-time string comparison using SHA-256 digests so lengths never leak.
 */
function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const hA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hA, hB);
}

/**
 * Issues a short-lived, single-use token bound to the caller's user identity.
 */
function issueDeleteToken(user) {
  const token = crypto.randomBytes(24).toString('hex');
  const ownerId = String(user?.trackId || user?._id || '');
  deleteTokenStore.set(token, {
    ownerId,
    expiresAt: Date.now() + DELETE_TOKEN_TTL_MS
  });
  return token;
}

/**
 * Consumes a single-use delete token if valid and owned by the caller.
 */
function consumeDeleteToken(token, user) {
  if (!token || typeof token !== 'string') return false;
  const entry = deleteTokenStore.get(token.trim());
  if (!entry) return false;
  deleteTokenStore.delete(token.trim()); // Single-use: consume immediately
  if (entry.expiresAt <= Date.now()) return false;
  const callerId = String(user?.trackId || user?._id || '');
  return Boolean(callerId && entry.ownerId === callerId);
}

/**
 * Verifies a password against DELETE_DATA_PASSWORD (timing-safe) or the caller's own password.
 */
async function verifyDeleteOrAdminPassword(user, password, { requireSettingForAdminPass = false } = {}) {
  if (typeof password !== 'string' || !password) return false;

  if (cfg.DELETE_DATA_PASSWORD && timingSafeEqualStr(password, String(cfg.DELETE_DATA_PASSWORD))) {
    return true;
  }

  let allowAdminPass = !requireSettingForAdminPass;
  if (requireSettingForAdminPass) {
    const modelsCfg = (await getSetting('models')) || {};
    const legacySettingsCfg = (await getSetting('settings')) || {};
    const useAdminPass = modelsCfg.moduleDelUseAdminPass ?? legacySettingsCfg.moduleDelUseAdminPass;
    allowAdminPass = Boolean(useAdminPass);
  }

  if (allowAdminPass && user) {
    const trackId = user.trackId;
    if (trackId && M.Password) {
      const pwDoc = await M.Password.findOne({ trackId }).select('+hash').lean();
      if (pwDoc && pwDoc.hash) {
        if (await bcrypt.compare(password, pwDoc.hash)) return true;
      }
    }
    const roleModel = user.role === 'student' ? M.Student : M.Teacher;
    const roleDoc = await roleModel.findOne({
      $or: [
        ...(trackId ? [{ trackId }] : []),
        ...(user.username ? [{ username: user.username }] : []),
        ...(user.roleDocId || user._id ? [{ _id: user.roleDocId || user._id }] : [])
      ]
    }).select('+password').lean();
    if (roleDoc && roleDoc.password) {
      if (await bcrypt.compare(password, roleDoc.password)) return true;
    }
  }

  return false;
}

/**
 * Verifies re-authentication in the same request via single-use deleteToken or password.
 */
async function verifyDestructiveAuth(req) {
  const deleteToken = req.body?.deleteToken || req.headers['x-delete-token'];
  if (deleteToken) {
    if (consumeDeleteToken(String(deleteToken), req.user)) {
      return { ok: true };
    }
    return { ok: false, error: 'Invalid or expired delete re-authentication token' };
  }

  const password = req.body?.password || req.headers['x-delete-password'];
  if (password) {
    const valid = await verifyDeleteOrAdminPassword(req.user, String(password), { requireSettingForAdminPass: true });
    if (valid) return { ok: true };
    return { ok: false, error: 'Incorrect re-authentication password' };
  }

  return { ok: false, error: 'Re-authentication password or single-use deleteToken is required for this destructive action' };
}

module.exports = {
  timingSafeEqualStr,
  issueDeleteToken,
  consumeDeleteToken,
  verifyDeleteOrAdminPassword,
  verifyDestructiveAuth
};
