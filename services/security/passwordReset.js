'use strict';

/**
 * Forgot password: username and email, a 6-digit code by email, then a new password (v3.11 plan 3).
 * Every answer to an outsider is the same whether or not the account exists.
 */
const crypto = require('crypto');
const bcrypt = require('@node-rs/bcrypt');
const cfg = require('../../config');
const M = require('../../models');
const mailer = require('../../utils/mailer');
const formats = require('../mail/formats');
const { getSettings } = require('../../utils/settingsCache');
const { validatePassword } = require('../../utils/passwordValidator');
const { setPassword } = require('../../utils/passwordService');
const { getRoleModel, isShadowStatusAdminBlocked, invalidateUserStatusCache } = require('../../middleware/auth');
const securityNotices = require('../notify/security');
const { logAction } = require('../../utils/logAction');
const events = require('./events');

const CODE_MINS = 10;
const MAX_TRIES = 5;
const RESEND_MS = 60 * 1000;
const MAX_PER_HOUR = 5;

const keyed = (label, value) => crypto.createHmac('sha256', cfg.JWT_SECRET).update(`pw-reset:${label}:${value}`).digest('hex');
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const refuse = (status, error, code) => ({ ok: false, status, error, code });
const DEAD = () => refuse(400, 'This code is no longer valid. Ask for a new one.', 'RESET_EXPIRED');

async function findAccount(username) {
  const shadow = await M.User.findOne({ username }).select('username role trackId status lockedUntil').lean();
  if (!shadow || !['teacher', 'student'].includes(shadow.role)) return null;
  const doc = await getRoleModel(shadow.role).findOne({ username }).select('+password +passwordHistory');
  if (!doc || doc.active === false || isShadowStatusAdminBlocked(shadow)) return null;
  return { shadow, doc };
}

/** Always resolves to an id; a mail only goes out when username and email belong together. */
async function start({ username, email, client = {} }) {
  const resetId = crypto.randomBytes(24).toString('hex');
  const name = String(username || '').trim().toLowerCase();
  const wanted = String(email || '').trim().toLowerCase();
  const found = await findAccount(name);
  const user = found ? { trackId: found.shadow.trackId, username: name, name: found.doc.fullName, role: found.shadow.role } : { username: name };
  const matches = Boolean(found && found.doc.email && String(found.doc.email).trim().toLowerCase() === wanted);

  if (!matches) {
    events.record('reset_requested', { user, client, reason: found ? 'email_mismatch' : 'no_account' });
    return { resetId };
  }

  const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const recent = await M.PasswordReset.find({ trackId: user.trackId, createdAt: { $gte: hourAgo } }).sort({ createdAt: -1 }).select('createdAt').lean();
  if (recent.length >= MAX_PER_HOUR || (recent[0] && Date.now() - new Date(recent[0].createdAt).getTime() < RESEND_MS)) {
    events.record('reset_requested', { user, client, reason: 'too_many' });
    return { resetId };
  }

  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await M.PasswordReset.updateMany({ trackId: user.trackId, stage: { $in: ['sent', 'verified'] } }, { $set: { stage: 'dead' } });
  await M.PasswordReset.create({
    resetId, trackId: user.trackId, username: name, role: user.role, codeHash: keyed(resetId, code), ip: client.ip || '',
    codeUntil: new Date(Date.now() + CODE_MINS * 60 * 1000), expireAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
  });
  const { institution } = await getSettings(['institution']);
  const mail = formats.passwordCode({ name: found.doc.fullName || name, code, minutes: CODE_MINS, institution: institution && institution.institutionName });
  // Not waited for, so the reply takes as long as for an unknown name. The record tells the Sudo Admin if it failed.
  mailer.sendGenericMail({ to: found.doc.email, ...mail, force: true }).catch(err => ({ error: err.message })).then(out => {
    const sent = Boolean(out && out.sent && !out.simulated);
    if (!sent) console.error('[security] password code not mailed:', (out && out.error) || 'no mail service answered');
    return events.record('reset_requested', { user, client, reason: sent ? 'code_sent' : 'mail_failed' });
  });
  return { resetId };
}

async function verify({ resetId, code, client = {} }) {
  // The try is counted before the code is compared, so parallel guesses cannot share one try.
  const row = await M.PasswordReset.findOneAndUpdate(
    { resetId, stage: 'sent', codeUntil: { $gt: new Date() }, tries: { $lt: MAX_TRIES } },
    { $inc: { tries: 1 } }, { returnDocument: 'after' }
  ).select('+codeHash').lean();
  if (!row) return refuse(400, 'That code is wrong or has expired.', 'RESET_CODE');
  if (!same(row.codeHash, keyed(resetId, String(code)))) {
    const left = MAX_TRIES - row.tries;
    if (left <= 0) {
      await M.PasswordReset.updateOne({ resetId }, { $set: { stage: 'dead' } });
      events.record('login_failed', { user: row, client, reason: 'reset_code_tries' });
    }
    return refuse(400, 'That code is wrong or has expired.', 'RESET_CODE');
  }
  const token = crypto.randomBytes(32).toString('hex');
  await M.PasswordReset.updateOne({ resetId }, { $set: { stage: 'verified', tokenHash: keyed(resetId, token), codeUntil: new Date(Date.now() + CODE_MINS * 60 * 1000) } });
  return { ok: true, token };
}

async function finish({ resetId, token, newPassword, client = {} }) {
  const row = await M.PasswordReset.findOne({ resetId, stage: 'verified', codeUntil: { $gt: new Date() } }).select('+tokenHash').lean();
  if (!row || !same(row.tokenHash, keyed(resetId, String(token)))) return DEAD();
  const found = await findAccount(row.username);
  if (!found) return DEAD();
  const { doc, shadow } = found;

  const { security } = await getSettings(['security']);
  const policy = validatePassword(newPassword, !security || security.requireStrongPassword !== false, doc.username);
  if (!policy.isValid) return refuse(400, policy.error, 'PASSWORD_POLICY');
  const stored = await M.Password.findOne({ trackId: row.trackId }).lean();
  const history = (stored && stored.passwordHistory && stored.passwordHistory.length ? stored.passwordHistory : doc.passwordHistory) || [];
  const used = [stored && stored.hash, doc.password, ...history.slice(-5).map(h => h.hash)].filter(Boolean);
  for (const hash of new Set(used)) {
    if (await bcrypt.compare(newPassword, hash)) return refuse(400, 'You cannot reuse any of your recent 5 passwords.', 'PASSWORD_REUSED');
  }

  // Claimed once: a second request with the same token finds nothing.
  const claimed = await M.PasswordReset.updateOne({ resetId, stage: 'verified' }, { $set: { stage: 'used' } });
  if (!claimed.modifiedCount) return DEAD();
  await setPassword(doc, newPassword, { mustChangePassword: false, logoutMethod: 'password_change', userId: shadow._id });
  if (shadow.lockedUntil) {
    await M.User.updateOne({ _id: shadow._id }, { $set: { status: 'active', failedLogins: 0, lockedUntil: null } });
  }
  invalidateUserStatusCache(row.trackId);

  const user = { trackId: row.trackId, username: row.username, name: doc.fullName, role: row.role };
  events.record('reset_done', { user, client });
  securityNotices.passwordChanged(user).catch(() => {});
  await logAction(row.trackId, doc.fullName || row.username, row.role, 'Password Reset by Email Code',
    'Password changed with a one-time code sent by email', 'security', 'warning', client.ip || '', '',
    { module: 'system', subType: 'security', trackId: row.trackId }).catch(() => {});
  return { ok: true };
}

module.exports = { start, verify, finish, MAX_TRIES, CODE_MINS };
