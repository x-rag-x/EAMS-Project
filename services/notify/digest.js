'use strict';

/**
 * The daily summary email for people who turned it on. It lists titles only (N-S7), goes out once a day
 * after DIGEST_AT, waits for quiet hours to end, and is skipped on a day with nothing new.
 */
const M = require('../../models');
const mailer = require('../../utils/mailer');
const { digest } = require('../mail/formats');
const audience = require('./audience');
const { inQuietHours } = require('./deliver');
const { nowParts, getInstitutionTimezone } = require('../../utils/institutionTime');

const DIGEST_AT = '18:00';
const TITLES = 8;
const DAY_MS = 24 * 60 * 60 * 1000;

async function sendOne(pref, now) {
  const mine = { recipientId: pref.userId, recipientModel: pref.userModel };
  const fresh = Object.assign({ state: 'unread', createdAt: { $gte: new Date(now.getTime() - DAY_MS) } }, mine);
  const unread = await M.Inbox.countDocuments(fresh);
  if (!unread) return false;
  const [rows, needsYou, reachable] = await Promise.all([
    M.Inbox.find(fresh).sort({ createdAt: -1 }).limit(TITLES).select('title').lean(),
    M.Inbox.countDocuments(Object.assign({ needsAction: true, 'actionDone.at': null, state: { $ne: 'archived' } }, mine)),
    audience.finalize(pref.userModel === 'Student' ? await audience.student(pref.userId) : await audience.user(pref.userId))
  ]);
  if (!reachable.length) return false;
  const person = await M[pref.userModel].findById(pref.userId).select('email').lean();
  if (!person || !person.email) return false;
  const res = await mailer.sendGenericMail(Object.assign({ to: person.email }, digest({ titles: rows.map(r => r.title), unread, needsYou })));
  return Boolean(res && res.sent);
}

/** Returns how many emails went out. */
async function runDigest(now = new Date()) {
  const { dateStr, hhmm } = await nowParts(now);
  if (hhmm.replace(/^24/, '00') < DIGEST_AT) return 0;
  const mailCfg = await mailer.getMailerConfig();
  if (!mailCfg.enabled || mailCfg.provider === 'none') return 0;
  const tz = await getInstitutionTimezone();
  const due = await M.NotificationPref.find({ digest: 'daily', lastDigestKey: { $ne: dateStr } }).limit(1000).lean();
  let sent = 0;
  for (const pref of due) {
    if (inQuietHours(pref.quietHours, now, tz)) continue; // a later run today picks it up
    // Claimed before sending, so two servers cannot both email the same person.
    const claim = await M.NotificationPref.updateOne({ _id: pref._id, lastDigestKey: { $ne: dateStr } }, { $set: { lastDigestKey: dateStr } });
    if (!claim.modifiedCount) continue;
    try {
      if (await sendOne(pref, now)) sent++;
    } catch (err) {
      console.warn('[notify] digest failed', err.name);
    }
  }
  return sent;
}

module.exports = { runDigest, compose: digest, DIGEST_AT };
