'use strict';

/**
 * "Unknown login" (v3.11 plan 4): the person says a sign-in on their account was not theirs. A grievance goes to
 * the sudo admins, every session ends, and the next sign-in asks for a new password.
 */
const M = require('../../models');
const { getRoleModel, invalidateUserStatusCache } = require('../../middleware/auth');
const { nextTicketNo } = require('../grievances/ticketNo');
const { computeDue } = require('../grievances/due');
const desk = require('../grievances/desk');
const audience = require('../notify/audience');
const events = require('./events');

const RECENT = 5;
const placeOf = l => (l && (l.address || (Number.isFinite(l.latitude) ? `${l.latitude}, ${l.longitude}` : ''))) || '';
const deviceOf = h => h.deviceName || [h.browser, h.os].filter(Boolean).join(' on ') || 'Unknown device';

/** The last sign-ins, newest first: only what the profile shows. */
async function recent(trackId, currentSession, limit = RECENT) {
  const doc = await M.LoginHistory.findOne({ trackId }).select({ history: { $slice: -limit } }).lean();
  const rows = ((doc && doc.history) || []).slice().reverse();
  const reported = rows.length
    ? new Set((await M.SecurityEvent.find({ trackId, sessionId: { $in: rows.map(h => h.sessionId) }, reportedAt: { $ne: null } }).select('sessionId').lean()).map(e => e.sessionId))
    : new Set();
  return rows.map(h => ({
    sessionId: h.sessionId, device: deviceOf(h), type: h.deviceType || 'Unknown', location: placeOf(h.location), ip: h.ip || '',
    at: h.loginTime || h.time || h.createdAt, current: h.sessionId === currentSession, active: Boolean(h.active && h.current === 'Logged In'),
    reported: reported.has(h.sessionId)
  }));
}

function detailText(row) {
  const when = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(row.loginTime || row.time || row.createdAt));
  return [
    'This sign-in was reported as unknown by the account holder.',
    `Signed in: ${when}`, `Device: ${deviceOf(row)}`, `IP address: ${row.ip || 'not known'}`, `Location: ${placeOf(row.location) || 'not known'}`,
    'All sessions were ended and a new password is needed at the next sign-in. Open Logs, Sign-in security, to see who else used this device or address.'
  ].join('\n');
}

/** Returns { status, error } when refused, otherwise { ticketNo }. */
async function report({ user, sessionId, client = {}, actor }) {
  const history = await M.LoginHistory.findOne({ trackId: user.trackId, 'history.sessionId': sessionId }).select('history').lean();
  const row = history && history.history.find(h => h.sessionId === sessionId);
  if (!row) return { status: 404, error: 'That sign-in is not in your list any more.' };

  const now = new Date();
  // Marked first, and only once: a double click must not file two grievances.
  const event = await M.SecurityEvent.findOneAndUpdate(
    { trackId: user.trackId, sessionId, kind: 'login' },
    { $setOnInsert: {
      username: user.username, name: user.name, role: user.role, at: row.loginTime || row.time || now, ip: row.ip || '', userAgent: row.userAgent || '',
      device: { installId: row.deviceInstallId || '', id: row.deviceId || '', name: row.deviceName || '', type: row.deviceType || '', browser: row.browser || '', os: row.os || '' },
      location: row.location, expireAt: new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000)
    } },
    { upsert: true, returnDocument: 'after' }
  );
  const marked = await M.SecurityEvent.updateOne({ _id: event._id, reportedAt: null }, { $set: { reportedAt: now } });
  if (!marked.modifiedCount) return { status: 409, error: 'You already reported this sign-in.' };

  const model = getRoleModel(user.role);
  const person = await model.findOne({ username: user.username });
  const { cfg, tz } = await desk.config();
  const student = user.role === 'student';
  const ticket = await M.Grievance.create({
    ticketNo: await nextTicketNo(), kind: 'unknown_login', category: 'security', priority: 'Urgent', status: 'new',
    subject: `Unknown sign-in on @${user.username}`.slice(0, 140), detail: detailText(row),
    ...(student ? { studentId: person && person._id, studentName: user.name, studentTrackId: user.trackId } : { teacherId: user._id, teacherName: user.name }),
    due: computeDue('Urgent', now, cfg, tz)
  });
  await events.record('unknown_reported', {
    user, sessionId, client, reason: 'reported_by_owner', report: { of: event._id, grievance: ticket._id, ticketNo: ticket.ticketNo }
  });

  if (person) {
    person.mustChangePassword = true;
    await person.save();
  }
  const ended = { active: false, logoutAt: now, logoutMethod: 'unknown_report' };
  await Promise.all([
    M.Password.updateOne({ trackId: user.trackId }, { $set: { mustChangePassword: true, status: 'reset-required' } }),
    M.LoginSession.updateMany({ trackId: user.trackId, active: true }, { $set: ended }),
    M.LoginHistory.updateOne({ trackId: user.trackId },
      { $set: { 'history.$[s].active': false, 'history.$[s].current': 'Logged Out', 'history.$[s].logoutMethod': 'unknown_report', 'history.$[s].logoutTime': now } },
      { arrayFilters: [{ 's.active': true }] }),
    M.User.updateOne({ trackId: user.trackId }, { $set: { online: false } })
  ]);
  invalidateUserStatusCache(user.trackId);
  await desk.tell('grv.filed', ticket, { actor, to: [audience.sudoAdmins()], priority: 'Urgent' });
  return { ticketNo: ticket.ticketNo };
}

module.exports = { recent, report };
