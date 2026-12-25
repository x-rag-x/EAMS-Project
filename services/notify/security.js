'use strict';

/**
 * Security notices (N-S9): always on, and always emailed unless the module already sent its own email.
 * They inform only. None of them blocks a sign-in, and none is awaited by the sign-in reply.
 */
const { sendNotice } = require('./legacy');
const audience = require('./audience');
const { nowParts } = require('../../utils/institutionTime');

const NOT_YOU = 'If this was not you, change your password and tell an administrator.';

const who = person => (person.role === 'student'
  ? audience.studentByTrackId(person.trackId, 'security')
  : audience.teacherByTrackId(person.trackId, 'security'));

async function when() {
  const { dateStr, hhmm } = await nowParts();
  const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${dateStr}T00:00:00Z`));
  return { text: `on ${day} at ${hhmm.replace(/^24/, '00')}`, dateStr };
}

async function raise(type, person, message, { dedupeKey, email } = {}) {
  if (!person || !person.trackId) return null;
  return sendNotice(type, { from: 'Muster', fromRole: 'system', message, dedupeKey }, { to: [who(person)], once: Boolean(dedupeKey), email });
}

/** First sign-in from this browser or phone. The same one is reported once. */
async function newSignin(person, { device, installId } = {}) {
  const at = await when();
  return raise('sec.new_signin', person, `${device || 'A new device'} ${at.text}. ${NOT_YOU}`,
    { dedupeKey: `signin:${person.trackId}:${String(installId || at.dateStr).slice(0, 80)}` });
}

async function passwordChanged(person, { byAdmin = false, emailed = false } = {}) {
  const at = await when();
  return raise('sec.password_changed', person,
    byAdmin ? `An administrator reset it ${at.text}. You will be asked to choose a new one when you sign in.` : `Changed ${at.text}. ${NOT_YOU}`,
    { email: emailed ? false : undefined });
}

/** Too many wrong passwords. At most one notice a day, so an attacker cannot flood the mailbox. */
async function failedSignins(person, { attempts, pausedMins } = {}) {
  const at = await when();
  return raise('sec.failed_signins', person,
    `${attempts} wrong passwords were entered ${at.text}.${pausedMins ? ` Sign-in is paused for ${pausedMins} minutes.` : ''} ${NOT_YOU}`,
    { dedupeKey: `failed:${person.trackId}:${at.dateStr}` });
}

/** change: added or removed. */
async function deviceChanged(studentTrackId, { change, device, by } = {}) {
  const at = await when();
  const verb = change === 'removed' ? 'removed from' : 'added to';
  return raise('sec.device_changed', { trackId: studentTrackId, role: 'student' },
    `${device || 'A phone'} was ${verb} your account ${at.text}${by ? ` by ${by}` : ''}. If you did not ask for this, tell your class advisor.`);
}

module.exports = { newSignin, passwordChanged, failedSignins, deviceChanged };
