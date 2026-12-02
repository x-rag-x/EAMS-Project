/**
 * utils/passwordService.js
 * Unified credential update, password-store synchronization (Role doc + M.Password),
 * and session invalidation helpers.
 */

const bcrypt = require('@node-rs/bcrypt');
const mongoose = require('mongoose');
const M = require('../models');
const cfg = require('../config');

function isModelUsable(Model, method = 'findOneAndUpdate') {
  if (!Model) return false;
  if (mongoose.connection.readyState === 1) return true;
  return Model[method] !== mongoose.Model[method];
}

/**
 * Terminates active LoginSession, LoginHistory, and ActiveSession rows for a user.
 * @param {string} trackId
 * @param {string} logoutMethod
 * @param {Object} [opts]
 * @param {string|null} [opts.excludeSessionId]
 * @param {*} [opts.userId]
 */
async function terminateUserSessions(trackId, logoutMethod = 'forced', { excludeSessionId = null, userId = null } = {}) {
  const now = new Date();
  if (trackId) {
    const sessionQuery = { trackId, active: true };
    if (excludeSessionId) {
      sessionQuery.sessionId = { $ne: excludeSessionId };
    }
    if (isModelUsable(M.LoginSession, 'updateMany')) {
      await M.LoginSession.updateMany(sessionQuery, {
        $set: { active: false, logoutAt: now, logoutMethod }
      });
    }

    if (isModelUsable(M.LoginHistory, 'updateOne')) {
      const histFilter = excludeSessionId
        ? [{ 'elem.active': true, 'elem.sessionId': { $ne: excludeSessionId } }]
        : [{ 'elem.active': true }];
      await M.LoginHistory.updateOne(
        { trackId },
        {
          $set: {
            'history.$[elem].active': false,
            'history.$[elem].current': 'Logged Out',
            'history.$[elem].logoutTime': now,
            'history.$[elem].logoutMethod': logoutMethod
          }
        },
        { arrayFilters: histFilter }
      ).catch(() => {});
    }

    if (!excludeSessionId && isModelUsable(M.User, 'updateOne')) {
      await M.User.updateOne({ trackId }, { $set: { online: false } }).catch(() => {});
    } else if (excludeSessionId && isModelUsable(M.LoginSession, 'countDocuments') && isModelUsable(M.User, 'updateOne')) {
      const remaining = await M.LoginSession.countDocuments({ trackId, active: true }).catch(() => 0);
      if (remaining === 0) {
        await M.User.updateOne({ trackId }, { $set: { online: false } }).catch(() => {});
      }
    }
  }

  if (!excludeSessionId && userId && isModelUsable(M.ActiveSession, 'deleteMany')) {
    await M.ActiveSession.deleteMany({ userId }).catch(() => {});
  }
}

/**
 * Updates password across both the role document (Teacher/Student) and M.Password,
 * preserves passwordHistory (max 5), sets mustChangePassword, and terminates sessions.
 * Propagates errors instead of swallowing them silently.
 */
async function setPassword(roleDoc, plainPassword, opts = {}) {
  if (!roleDoc) throw new Error('Target user document is required');
  if (!plainPassword || typeof plainPassword !== 'string') {
    throw new Error('New password is required');
  }

  const {
    mustChangePassword = false,
    updateHistory = true,
    saveRoleDoc = true,
    terminateSessions = true,
    excludeSessionId = null,
    logoutMethod = excludeSessionId ? 'password_change' : 'admin_reset',
    userId = null,
    migratedFrom = null
  } = opts;

  const now = new Date();
  const hashed = await bcrypt.hash(plainPassword, cfg.BCRYPT_ROUNDS);

  if (updateHistory) {
    if (!Array.isArray(roleDoc.passwordHistory)) roleDoc.passwordHistory = [];
    if (roleDoc.password) {
      roleDoc.passwordHistory.push({ hash: roleDoc.password, changedAt: now });
      if (roleDoc.passwordHistory.length > 5) {
        roleDoc.passwordHistory = roleDoc.passwordHistory.slice(-5);
      }
    }
  }

  roleDoc.password = hashed;
  roleDoc.mustChangePassword = Boolean(mustChangePassword);

  if (saveRoleDoc && typeof roleDoc.save === 'function') {
    await roleDoc.save();
  }

  if (roleDoc.trackId && isModelUsable(M.Password, 'findOneAndUpdate')) {
    const cleanUsername = roleDoc.username ? String(roleDoc.username).toLowerCase().trim() : undefined;
    const setFields = {
      hash: hashed,
      passwordChangedAt: now,
      mustChangePassword: Boolean(mustChangePassword),
      status: mustChangePassword ? 'reset-required' : 'active'
    };
    if (cleanUsername) setFields.username = cleanUsername;
    if (Array.isArray(roleDoc.passwordHistory)) {
      setFields.passwordHistory = roleDoc.passwordHistory;
    }

    const existingPw = isModelUsable(M.Password, 'findOne')
      ? await M.Password.findOne({ trackId: roleDoc.trackId }).lean()
      : null;

    if (existingPw) {
      await M.Password.updateOne({ trackId: roleDoc.trackId }, { $set: setFields });
    } else if (cleanUsername) {
      await M.Password.findOneAndUpdate(
        { trackId: roleDoc.trackId },
        {
          $set: {
            ...setFields,
            trackId: roleDoc.trackId,
            ...(migratedFrom ? { migratedFrom, migratedAt: now } : {})
          }
        },
        { upsert: true, returnDocument: 'after' }
      );
    }
  }

  if (terminateSessions && roleDoc.trackId) {
    await terminateUserSessions(roleDoc.trackId, logoutMethod, { excludeSessionId, userId });
  }

  return hashed;
}

/**
 * Keeps M.Password.username synchronized when a user is renamed.
 */
async function syncPasswordUsername(trackId, newUsername) {
  if (!trackId || !newUsername) return;
  if (!isModelUsable(M.Password, 'updateOne')) return;
  await M.Password.updateOne(
    { trackId },
    { $set: { username: String(newUsername).toLowerCase().trim() } }
  );
}

module.exports = {
  setPassword,
  syncPasswordUsername,
  terminateUserSessions
};
