'use strict';

/**
 * Sign-in actions on a student account (muster-features Students, ST-S3 and ST-S4), shared by the
 * single and bulk routes. Callers check scope first.
 */
const crypto = require('crypto');
const bcrypt = require('@node-rs/bcrypt');
const M = require('../../models');
const cfg = require('../../config');
const mailer = require('../../utils/mailer');
const { logAction } = require('../../utils/logAction');
const countService = require('../countService');
const { setPassword, terminateUserSessions } = require('../../utils/passwordService');
const { invalidateUserStatusCache } = require('../../middleware/auth');

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnpqrstuvwxyz';
const DIGITS = '23456789';
const SYMBOLS = '@#$%*?';

/** A random one-time password with no look-alike characters. */
function generatePassword(length = 12) {
  const pick = set => set[crypto.randomInt(set.length)];
  const all = UPPER + LOWER + DIGITS + SYMBOLS;
  const chars = [pick(UPPER), pick(LOWER), pick(DIGITS), pick(SYMBOLS)];
  while (chars.length < length) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

const signInOf = stu => {
  const ids = [{ username: stu.username }, { trackId: stu.trackId }, { registerNo: stu.registerNo }].filter(c => Object.values(c)[0]);
  return M.User.findOne({ role: 'student', $or: ids });
};

async function endSessions(trackId) {
  if (!trackId) return;
  invalidateUserStatusCache(trackId);
  await terminateUserSessions(trackId, 'forced');
}

function audit(req, action, details, severity, changes, extra = {}) {
  return logAction(
    req.user.trackId || req.user._id, req.user.name, req.user.role, action, details,
    'security', severity, req.ip, req.user.sessionId,
    { module: 'admin', subType: 'field-edit', trackId: req.user.trackId, actingWithAdminRights: req.user.actingWithAdminRights, changes, ...extra }
  );
}

/** Restrict or allow sign-in. Returns false when the student has no sign-in record. */
async function setSignInStatus(req, stu, status, reason = '') {
  const shadow = await signInOf(stu);
  if (!shadow) return false;
  const before = shadow.status;
  const targetTrackId = shadow.trackId || stu.trackId;
  shadow.status = status;
  if (status === 'active') {
    shadow.failedLogins = 0;
    shadow.lockedUntil = null;
  }
  await shadow.save();
  if (status !== 'active') {
    await endSessions(targetTrackId);
  } else if (targetTrackId) {
    invalidateUserStatusCache(targetTrackId);
    await M.LoginHistory.updateOne(
      { trackId: targetTrackId },
      { $set: { failedLogins: 0, lockedUntil: null } }
    ).catch(() => {});
  }
  const action = status === 'active' ? 'Student Sign-in Allowed' : 'Student Sign-in Restricted';
  await audit(
    req,
    action,
    `${stu.registerNo || stu.trackId}${reason ? ' · ' + reason : ''}`,
    'warn',
    { before: { status: before }, after: { status } },
    {
      targetTrackId: shadow.trackId || stu.trackId || '',
      targetUsername: stu.username || shadow.username || '',
      targetName: stu.fullName || stu.username || '',
      targetRole: 'student',
      reason: reason || (status === 'active' ? 'Sign-in access restored by administrator' : 'Restricted by administrator')
    }
  );
  return true;
}

/** Mails a sign-in password to the student's own email on record. Never logs it. */
async function mailPassword(stu, password) {
  if (!stu.email) return false;
  try {
    const out = await mailer.sendGenericMail({
      to: stu.email,
      subject: 'Your Muster sign-in',
      text: `Hello ${stu.fullName},\n\nUsername: ${stu.username}\nOne-time password: ${password}\n\nYou will be asked to choose your own password when you sign in.`
    });
    return Boolean(out && out.sent && !out.disabled && !out.simulated);
  } catch (err) {
    console.warn('[students] password email failed', err.name);
    return false;
  }
}

/** Replaces the password with a one-time one, ends the sessions and returns it for showing once. */
async function resetPassword(req, stu) {
  const password = generatePassword();
  await setPassword(stu, password, {
    mustChangePassword: true,
    terminateSessions: false,
    migratedFrom: 'student'
  });

  const shadow = await signInOf(stu);
  if (shadow) {
    // A lock from wrong guesses is lifted; an admin restriction stays.
    shadow.failedLogins = 0;
    shadow.lockedUntil = null;
    await shadow.save();
  }
  await endSessions((shadow && shadow.trackId) || stu.trackId);
  await audit(req, 'Student Password Reset', stu.registerNo || stu.trackId, 'warn');
  return password;
}

/** Deletes a student into the 10-day recycle bin. */
async function deleteStudent(req, stu) {
  const snapshot = stu.toObject();
  delete snapshot.password;
  delete snapshot.passwordHistory;

  await M.UndoLog.create({
    collectionName: 'students', label: `Student: ${stu.fullName} (${stu.registerNo})`,
    snapshot, deletedBy: req.user.name, expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
  });
  const deletedStu = await M.Student.findByIdAndDelete(stu._id);
  if (deletedStu !== null) {
    await Promise.resolve(countService.modifyCount && countService.modifyCount('students', -1)).catch(() => {});
  }
  await M.User.deleteOne({ username: stu.username, role: 'student' });
  await endSessions(stu.trackId);

  await logAction(
    req.user.trackId || req.user._id, req.user.name, req.user.role, 'Student Deleted', stu.fullName,
    'data', 'warning', req.ip, req.user.sessionId,
    { module: 'admin', subType: 'entry-delete', trackId: req.user.trackId, actingWithAdminRights: req.user.actingWithAdminRights, changes: { before: snapshot, after: null } }
  );
}

module.exports = { generatePassword, endSessions, setSignInStatus, mailPassword, resetPassword, deleteStudent };
