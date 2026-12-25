'use strict';

/**
 * Changes to one account from Executive Roles & Access (v3.11 plan 6). The route has already checked rightsOn().
 * Each function returns { status, error } when it refuses, or the result.
 */
const M = require('../../models');
const { updateUser } = require('../../utils/manageUser');
const { setPassword, terminateUserSessions } = require('../../utils/passwordService');
const { invalidateUserStatusCache } = require('../../middleware/auth');
const { assertNotLastSudoAdmin, USERNAME_LOCKED } = require('../../utils/adminGuards');
const { assertInScope } = require('../../middleware/pageAccess');
const { sanitizeFullName, splitFirstLastName } = require('../../utils/nameFormat');
const { logAction } = require('../../utils/logAction');
const countService = require('../countService');
const student = require('../students/account');
const { grantsOf } = require('./directory');

const refuse = (status, error, code) => ({ refused: true, status, error, code });
const label = kind => (kind === 'student' ? 'Student' : 'Teacher');

function audit(req, kind, doc, action, details, { severity = 'info', category = 'security', subType = 'field-edit', changes = null } = {}) {
  return logAction({
    req, action, details, category, severity, module: 'admin', subType, changes,
    targetTrackId: doc.trackId || '', targetUsername: doc.username, targetName: doc.fullName || doc.username, targetRole: kind
  });
}

const signInOf = (kind, doc) => M.User.findOne({ role: kind, $or: [{ trackId: doc.trackId }, { username: doc.username }] });

async function usernameTaken(username, doc) {
  const own = { $ne: doc._id };
  const [t, s, u] = await Promise.all([
    M.Teacher.exists({ username, _id: own }), M.Student.exists({ username, _id: own }), M.User.exists({ username, trackId: { $ne: doc.trackId } })
  ]);
  return Boolean(t || s || u);
}

async function edit(req, kind, doc, body, can) {
  const before = doc.toObject();
  const set = {};
  if (body.username !== undefined) {
    const username = body.username.toLowerCase();
    if (username !== doc.username) {
      if (!can.username) return refuse(403, USERNAME_LOCKED, 'USERNAME_LOCKED');
      if (/^(sb|tr)-/.test(username)) return refuse(400, 'Usernames cannot start with SB- or TR-');
      if (await usernameTaken(username, doc)) return refuse(409, 'That username is already taken', 'USERNAME_TAKEN');
      set.username = username;
    }
  }
  if (body.fullName !== undefined) {
    set.fullName = sanitizeFullName(body.fullName);
    Object.assign(set, splitFirstLastName(set.fullName));
  }
  if (body.email !== undefined) set.email = body.email.replace(/\s+/g, '').toLowerCase();
  if (body.gender !== undefined) set.gender = body.gender;

  if (body.deptId !== undefined && String(doc.deptId || '') !== body.deptId) {
    const dept = await M.Department.findById(body.deptId).select('name code').lean();
    if (!dept) return refuse(400, 'That department was not found');
    if (!assertInScope(req, dept._id)) return refuse(403, 'You cannot move an account to another department');
    set.deptId = dept._id;
    set.department = dept.name;
    if (kind === 'teacher') set.deptCode = dept.code || '';
  }
  if (kind === 'teacher') {
    ['displayName', 'employeeNo', 'designation'].forEach(k => { if (body[k] !== undefined) set[k] = body[k]; });
  } else {
    ['registerNo', 'rollNo', 'residency', 'admissionType', 'isRep'].forEach(k => { if (body[k] !== undefined) set[k] = body[k]; });
    if (set.registerNo && set.registerNo !== doc.registerNo && await M.Student.exists({ registerNo: set.registerNo, _id: { $ne: doc._id } })) {
      return refuse(409, 'Another student already has that register number');
    }
    if (body.classId !== undefined || set.deptId) {
      const classId = body.classId || String(doc.classId || '');
      const cls = classId ? await M.Class.findById(classId).select('name deptId').lean() : null;
      if (body.classId !== undefined && !cls) return refuse(400, 'That class was not found');
      if (cls && String(cls.deptId) !== String(set.deptId || doc.deptId)) return refuse(400, 'Choose a class of the chosen department');
      if (cls && String(doc.classId || '') !== classId) { set.classId = cls._id; set.class = cls.name; }
    }
  }

  const { username, ...rest } = set;
  const changed = Object.keys(rest).filter(k => String(before[k] === undefined || before[k] === null ? '' : before[k]) !== String(rest[k] === null ? '' : rest[k]));
  if (!changed.length && !username) return { changed: [] };
  doc.set(rest);
  await doc.save();
  if (username) await updateUser(kind, doc._id, { username });

  const shown = [...changed, ...(username ? ['username'] : [])].filter(k => !['firstName', 'lastName'].includes(k));
  const pick = src => Object.fromEntries(shown.map(k => [k, src[k] === undefined ? '' : src[k]]));
  await audit(req, kind, { ...before, ...set }, `${label(kind)} Updated`, `${set.fullName || before.fullName} (${username || before.username}): ${shown.join(', ')}`,
    { category: 'data', changes: { before: pick(before), after: pick({ ...before, ...set }) } });
  return { changed: shown };
}

/** pause | resume | close | reopen. Data stays; only signing in changes. */
async function setAccess(req, kind, doc, op, reason) {
  const off = op === 'pause' || op === 'close';
  if (off && kind === 'teacher') {
    const check = await assertNotLastSudoAdmin([doc.trackId, String(doc._id)]);
    if (!check.allowed) return refuse(403, check.error, 'LAST_SUDO');
  }
  const user = await signInOf(kind, doc);
  if (!user) return refuse(404, 'This person has no sign-in account yet');
  const before = user.status;
  const after = op === 'pause' ? 'restricted' : op === 'close' ? 'inactive' : 'active';
  if (before === after) return { status: after };

  user.status = after;
  if (after === 'active') { user.failedLogins = 0; user.lockedUntil = null; }
  await user.save();
  if (kind === 'teacher' && (before === 'active') !== (after === 'active')) {
    await Promise.resolve(countService.modifyCount('activeTeachers', after === 'active' ? 1 : -1)).catch(() => {});
  }
  invalidateUserStatusCache(doc.trackId);
  if (off) await terminateUserSessions(doc.trackId, op === 'close' ? 'account_deactivated' : 'forced');
  else await M.LoginHistory.updateOne({ trackId: doc.trackId }, { $set: { failedLogins: 0, lockedUntil: null } }).catch(() => {});

  const verb = { pause: 'Paused', resume: 'Resumed', close: 'Closed', reopen: 'Reopened' }[op];
  await audit(req, kind, doc, `Account ${verb}`, `${doc.fullName} (${doc.username})${reason ? ` · ${reason}` : ''}`,
    { severity: off ? 'warning' : 'info', subType: 'status-change', changes: { before: { status: before }, after: { status: after } } });
  return { status: after };
}

/** Takes away every page given to this teacher. Roles (HOD, Super Admin and so on) are not touched. */
async function removePages(req, doc, reason) {
  const given = grantsOf(doc).filter(g => g && g.page && g.page !== '*');
  if (!given.length) return refuse(400, 'No pages have been given to this person');
  const pr = doc.pageRights;
  const sudo = req.user.isSudoAdmin || Boolean(req.access && req.access.flags && req.access.flags.isSudo);
  if (!sudo && given.some(g => g.source !== 'superAdmin')) return refuse(403, 'Some of these pages were given by a Sudo Admin. Ask them to take those away.', 'GRANT_SOURCE_FORBIDDEN');
  const rest = grantsOf(doc).filter(g => !given.includes(g));
  const accessRole = !rest.some(g => g.enabled !== false) && pr.accessRole === 'subAdmin' ? 'none' : pr.accessRole;
  doc.pageRights = Array.isArray(pr) ? rest : { ...pr, grants: rest, accessRole, version: (pr.version || 0) + 1 };
  doc.markModified('pageRights');
  doc.accessVersion = (doc.accessVersion || 0) + 1;
  await doc.save();
  const names = given.map(g => g.page).join(', ');
  await M.RoleHistory.create({
    deptId: doc.deptId || null, scopeType: 'department', scopeId: doc.deptId || null, scopeName: doc.department || '', actionType: 'revoked', role: 'subAdmin',
    teacherId: doc._id, teacherTrackId: doc.trackId || '', teacherName: doc.fullName || '', summary: `Took away pages from ${doc.fullName}: ${names}`, reason: reason || '',
    actorTrackId: req.user.trackId || String(req.user._id), actorName: req.user.name || req.user.fullName || ''
  }).catch(err => console.warn('[accounts] role history not written:', err.message));
  await audit(req, 'teacher', doc, 'Page Access Removed', `${doc.fullName} (${doc.username}): ${names}${reason ? ` · ${reason}` : ''}`,
    { severity: 'warning', subType: 'role-remove', changes: { before: { pages: names }, after: { pages: '' } } });
  return { removed: given.length };
}

/** A one-time password, shown once to the caller. The person chooses their own at the next sign-in. */
async function resetPassword(req, kind, doc) {
  if (kind === 'student') return { password: await student.resetPassword(req, doc) };
  const password = student.generatePassword();
  await setPassword(doc, password, { mustChangePassword: true, terminateSessions: false, migratedFrom: 'teacher' });
  const user = await signInOf('teacher', doc);
  if (user) { user.failedLogins = 0; user.lockedUntil = null; await user.save(); }
  invalidateUserStatusCache(doc.trackId);
  await terminateUserSessions(doc.trackId, 'admin_reset');
  await audit(req, 'teacher', doc, 'Teacher Password Reset', `${doc.fullName} (${doc.username})`, { severity: 'warning' });
  return { password };
}

async function endSessions(req, kind, doc) {
  const ended = await M.LoginSession.countDocuments({ trackId: doc.trackId, active: true });
  invalidateUserStatusCache(doc.trackId);
  await terminateUserSessions(doc.trackId, 'forced');
  await audit(req, kind, doc, 'Sessions Ended', `${doc.fullName} (${doc.username}): ${ended}`, { severity: 'warning' });
  return { ended };
}

module.exports = { edit, setAccess, removePages, resetPassword, endSessions };
