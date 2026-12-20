'use strict';

/**
 * Step-up before a sensitive archive action (A-S2): the password again plus a 6-digit code sent by
 * email. The code lasts 5 minutes, allows 5 tries, works once and only for the sign-in session and
 * purpose it was asked for.
 */
const crypto = require('crypto');
const bcrypt = require('@node-rs/bcrypt');
const M = require('../../models');
const mailer = require('../../utils/mailer');
const { logAction } = require('../../utils/logAction');

const PURPOSES = ['run', 'undo', 'unlock', 'restore'];
const LIFETIME = 5 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const MAX_STARTS = 3;
const START_WINDOW = 15 * 60 * 1000;

class StepUpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
    this.publicMessage = message;
  }
}

const hashCode = (code, userId, sessionId) => crypto.createHash('sha256').update(`${userId}|${sessionId}|${code}`).digest('hex');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const mask = email => {
  const [name, domain] = String(email).split('@');
  return `${name.slice(0, 1)}••••@${domain || ''}`;
};

async function passwordMatches(user, password) {
  const stored = user.trackId ? await M.Password.findOne({ trackId: user.trackId }).lean() : null;
  let hash = stored && stored.hash;
  if (!hash) {
    const teacher = await M.Teacher.findById(user.id).select('+password').lean();
    hash = teacher && teacher.password;
  }
  return Boolean(hash) && bcrypt.compare(String(password), hash);
}

async function start(user, purpose) {
  if (!PURPOSES.includes(purpose)) throw new StepUpError(400, 'BAD_PURPOSE', 'Unknown action');
  if (!user.email) throw new StepUpError(409, 'NO_EMAIL', 'Your account has no email address to send the code to');
  const recent = await M.StepUpCode.countDocuments({ userId: user.id, createdAt: { $gte: new Date(Date.now() - START_WINDOW) } });
  if (recent >= MAX_STARTS) throw new StepUpError(429, 'TOO_MANY', 'Too many codes asked for. Try again in 15 minutes');

  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await M.StepUpCode.create({
    userId: user.id, sessionId: user.sessionId, purpose,
    codeHash: hashCode(code, user.id, user.sessionId), expiresAt: new Date(Date.now() + LIFETIME), createdAt: new Date()
  });
  const sent = await mailer.sendGenericMail({
    to: user.email,
    subject: 'Your Muster confirmation code',
    text: `Your code is ${code}. It works for 5 minutes, once. If you did not ask for it, change your password.`
  });
  if (sent && sent.disabled) throw new StepUpError(403, 'MAIL_DISABLED', 'Mail notifications are turned off in Settings › Mail Notifications. Turn Mail on to receive a confirmation code.');
  if (!sent || !sent.sent) throw new StepUpError(503, 'MAIL_FAILED', 'The code could not be emailed');
  return { sentTo: mask(user.email), expiresInSeconds: LIFETIME / 1000 };
}

async function verify(user, purpose, password, code) {
  const rows = await M.StepUpCode.find({ userId: user.id, sessionId: user.sessionId, purpose, verifiedAt: null, usedAt: null })
    .sort({ createdAt: -1 }).limit(1).lean();
  const row = rows[0];
  if (!row || new Date(row.expiresAt) < new Date()) throw new StepUpError(400, 'NO_CODE', 'Ask for a new code');
  if (row.attempts >= MAX_ATTEMPTS) throw new StepUpError(423, 'LOCKED', 'Too many tries. Ask for a new code');

  const locked = await M.StepUpCode.findOneAndUpdate(
    { _id: row._id, attempts: { $lt: MAX_ATTEMPTS }, verifiedAt: null, usedAt: null },
    { $inc: { attempts: 1 } },
    { returnDocument: 'after' }
  ).lean();
  if (!locked) throw new StepUpError(423, 'LOCKED', 'Too many tries. Ask for a new code');

  const codeOk = same(row.codeHash, hashCode(String(code), user.id, user.sessionId));
  const passwordOk = await passwordMatches(user, password);
  if (!codeOk || !passwordOk) {
    await logAction(user.trackId || user.id, user.name, 'teacher', 'Archive Step-up Failed', purpose, 'security', 'warn', '', user.sessionId, { module: 'control', subType: 'action' });
    throw new StepUpError(403, 'WRONG_DETAILS', 'The password or the code is wrong');
  }
  await M.StepUpCode.updateOne({ _id: row._id }, { $set: { verifiedAt: new Date() } });
  return { stepUpId: String(row._id) };
}

/** Uses a verified step-up, once. Anything else is refused with STEP_UP_REQUIRED. */
async function consume(user, stepUpId, purpose) {
  const refuse = () => new StepUpError(403, 'STEP_UP_REQUIRED', 'Confirm it is you first');
  if (!/^[a-f0-9]{24}$/.test(String(stepUpId || ''))) throw refuse();
  const res = await M.StepUpCode.updateOne(
    { _id: stepUpId, userId: user.id, sessionId: user.sessionId, purpose, usedAt: null, verifiedAt: { $gte: new Date(Date.now() - LIFETIME) } },
    { $set: { usedAt: new Date() } }
  );
  if (!res.modifiedCount) throw refuse();
}

module.exports = { start, verify, consume, StepUpError, PURPOSES };
