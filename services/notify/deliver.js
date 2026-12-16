'use strict';

/**
 * Copies outside Muster. An email carries the title and an invitation to open Muster, never the
 * body (N-S7). Email is off unless the person turned it on, except for locked security notices.
 * During quiet hours no copy is sent (the in-app notice is unaffected).
 */
const M = require('../../models');
const mailer = require('../../utils/mailer');
const { getInstitutionTimezone } = require('../../utils/institutionTime');

function inQuietHours(quiet, now = new Date(), timeZone = 'Asia/Kolkata') {
  if (!quiet || !quiet.on) return false;
  let tz = timeZone || 'Asia/Kolkata';
  let hhmm;
  try {
    hhmm = now.toLocaleTimeString('en-GB', { hour12: false, hour: '2-digit', minute: '2-digit', timeZone: tz });
  } catch (_) {
    hhmm = now.toLocaleTimeString('en-GB', { hour12: false, hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  }
  const { from = '22:00', to = '07:00' } = quiet;
  return from <= to ? (hhmm >= from && hhmm < to) : (hhmm >= from || hhmm < to);
}

function wantsEmail(def, pref, now, timeZone) {
  if (def.locked) return true;
  const channel = pref && pref.channels && pref.channels[def.category];
  if (!channel || channel.email !== true) return false;
  return !inQuietHours(pref.quietHours, now, timeZone);
}

async function deliver(def, title, recipients) {
  let sent = 0;
  let mailCfg = null;
  try {
    mailCfg = typeof mailer.getMailerConfig === 'function' ? await mailer.getMailerConfig() : null;
  } catch (_) {}
  if (mailCfg && !def.locked) {
    if (!mailCfg.enabled || mailCfg.provider === 'none') return 0;
    if (def.category === 'leave' && !mailCfg.notifyOnLeaveStatus) return 0;
    if (def.category === 'att' && !mailCfg.notifyOnAbsence) return 0;
  }
  let instTz = 'Asia/Kolkata';
  try { instTz = await getInstitutionTimezone(); } catch (_) {}
  for (const person of recipients) {
    try {
      const pref = await M.NotificationPref.findOne({ userId: person.id, userModel: person.model }).lean();
      if (!wantsEmail(def, pref, new Date(), instTz)) continue;
      const doc = await M[person.model].findById(person.id).select('email').lean();
      if (!doc || !doc.email) continue;
      await mailer.sendGenericMail({
        to: doc.email,
        subject: `Muster: ${title}`,
        text: `${title}\n\nOpen Muster to read it.`,
        force: Boolean(def.locked)
      });
      sent++;
    } catch (err) {
      console.warn('[notify] email failed', def.category, err.name);
    }
  }
  return sent;
}

module.exports = { deliver, wantsEmail, inQuietHours };
