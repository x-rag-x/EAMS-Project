'use strict';

/** Controller, Management screen (v3.11 plan 9): rows, tools, people and rights. Mounted at /api/controller before controller.routes.js. */
const express = require('express');
const M = require('../models');
const asyncHandler = require('../utils/asyncHandler');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { scopeMiddleware, getTodayIST } = require('../middleware/scope');
const { controllerAuth } = require('../middleware/hodAuth');
const { requireCan } = require('../middleware/controllerCapabilities');
const { controllerNoticeLimiter, studentAccessLimiter, studentResetLimiter } = require('../utils/rateLimiters');
const { getSettings, getSetting, invalidateSettingsCache } = require('../utils/settingsCache');
const { isSudoAdmin, actorRole } = require('../utils/access');
const { assignRole, endRole } = require('../utils/roleAssign');
const { logAction } = require('../utils/logAction');
const { assignClassReps } = require('../services/classReps');
const rights = require('../services/controllerRights');
const desk = require('../services/controllerDesk');
const account = require('../services/accounts/change');
const { getAcademicConfig } = require('../services/students/standing');
const S = require('../validation/controllerManage.schema');

const router = express.Router();
const open = key => [authMiddleware, validate(S[key]), scopeMiddleware, controllerAuth];
const codesOf = req => req.scope.deptCodes.map(c => String(c).toUpperCase());
const wholeCollege = req => req.controllerContext.role === 'principal' && !req.scope.deptFiltered;
const me = req => String(req.user._id);

router.get('/management', ...open('GET /management'), asyncHandler(async (req, res) => {
  const { minAttendance } = await getAcademicConfig();
  const data = await desk.board({ codes: codesOf(req), today: getTodayIST(), minimum: minAttendance });
  res.json({ ok: true, data: { ...data, view: wholeCollege(req) ? 'departments' : 'classes' } });
}));

router.get('/management/tools', ...open('GET /management/tools'), asyncHandler(async (req, res) => {
  const pages = Object.keys((req.access && req.access.pages) || {});
  res.json({ ok: true, data: { numbers: await desk.toolNumbers({ codes: codesOf(req), wholeCollege: wholeCollege(req), today: getTodayIST(), me: req.user._id }), pages, allPages: isSudoAdmin(req.user) || pages.includes('*') } });
}));

// ── Class roles ──
const loadClass = asyncHandler(async (req, res, next) => {
  req.classDoc = await M.Class.findById(req.params.classId);
  const dept = req.classDoc && await M.Department.findById(req.classDoc.deptId).select('_id code').lean();
  if (!dept || !codesOf(req).includes(String(dept.code).toUpperCase())) return res.status(404).json({ error: 'This class is not in your department' });
  next();
});

router.get('/management/classes/:classId/choices', ...open('GET /management/classes/:classId/choices'), requireCan('assignClassRoles'), loadClass, asyncHandler(async (req, res) => {
  const cls = req.classDoc;
  if (req.query.role === 'reps') {
    const list = await M.Student.find({ classId: cls._id }).select('fullName registerNo isRep').sort({ registerNo: 1, fullName: 1 }).lean();
    const chosen = (cls.classRepresentatives || []).map(r => String(r.studentId));
    return res.json({ ok: true, data: { chosen, choices: list.map(s => ({ id: String(s._id), name: s.fullName, note: s.registerNo || '' })) } });
  }
  const [teachers, busy] = await Promise.all([
    M.Teacher.find({ deptId: cls.deptId }).select('fullName designation').sort({ fullName: 1 }).limit(400).lean(),
    M.Class.find({ deptId: cls.deptId, advisorTeacherId: { $ne: null } }).select('name advisorTeacherId').lean()
  ]);
  const of = new Map();
  busy.forEach(c => of.set(String(c.advisorTeacherId), [...(of.get(String(c.advisorTeacherId)) || []), c.name]));
  const now = req.query.role === 'second' ? cls.secondaryAdvisorTeacherId : cls.advisorTeacherId;
  res.json({ ok: true, data: { chosen: now ? [String(now)] : [], choices: teachers.map(t => ({ id: String(t._id), name: t.fullName, note: of.has(String(t._id)) ? `Advisor of ${of.get(String(t._id)).join(', ')}` : (t.designation || '') })) } });
}));

router.put('/management/classes/:classId/advisor', ...open('PUT /management/classes/:classId/advisor'), requireCan('assignClassRoles'), loadClass, asyncHandler(async (req, res) => {
  const { which, teacherId, expectedId, reason } = req.body;
  const role = which === 'second' ? 'secondaryClassAdvisor' : 'classAdvisor';
  const actor = { _id: req.user._id, trackId: req.user.trackId || '', name: req.user.fullName || req.user.name || 'Controller', role: req.user.role, ip: req.ip, sessionId: req.user.sessionId };
  if (!teacherId) {
    await endRole({ role, scopeId: req.classDoc._id, actor, reason: reason || 'Removed on the Controller page' });
    return res.json({ ok: true, message: `${which === 'second' ? 'Second advisor' : 'Advisor'} of ${req.classDoc.name} removed` });
  }
  const teacher = await M.Teacher.findOne({ _id: teacherId, deptId: req.classDoc.deptId }).select('fullName').lean();
  if (!teacher) return res.status(400).json({ error: 'Choose a teacher of this department' });
  await assignRole({ role, scopeId: req.classDoc._id, teacherId, expectedCurrentTeacherId: expectedId, actor, reason: reason || '' });
  res.json({ ok: true, message: `${teacher.fullName} is now ${which === 'second' ? 'second advisor' : 'advisor'} of ${req.classDoc.name}` });
}));

router.put('/management/classes/:classId/reps', ...open('PUT /management/classes/:classId/reps'), requireCan('assignClassRoles'), loadClass, asyncHandler(async (req, res) => {
  const done = await assignClassReps(req.classDoc, req.body.studentIds);
  if (done.error) return res.status(done.status).json({ error: done.error });
  await logAction({
    req, action: 'Class Representatives Assigned', details: `Assigned ${done.after} as Class Representatives for ${req.classDoc.name}`, category: 'data', severity: 'info',
    module: 'controller', subType: 'field-edit', changes: { before: { representatives: done.before }, after: { representatives: done.after } }
  });
  res.json({ ok: true, message: `Class reps of ${req.classDoc.name} saved` });
}));

// ── People: help with signing in ──
router.get('/management/people', ...open('GET /management/people'), asyncHandler(async (req, res) => {
  if (!req.controllerRights.helpSignIn && !req.controllerRights.pauseAccounts) return res.status(403).json({ error: 'Your role cannot change accounts here. The Sudo Admin decides that under Rights.' });
  res.json({ ok: true, data: await desk.people({ codes: codesOf(req), q: req.query.q, me: me(req) }) });
}));

const loadPerson = asyncHandler(async (req, res, next) => {
  const found = await desk.person({ codes: codesOf(req), kind: req.params.kind, personId: req.params.id, me: me(req) });
  if (found.error) return res.status(found.status).json({ error: found.error });
  req.person = found.doc;
  next();
});
const send = (res, done, message) => (done && done.refused ? res.status(done.status).json({ error: done.error }) : res.json({ ok: true, message, data: done }));

router.post('/management/people/:kind/:id/password', ...open('POST /management/people/:kind/:id/password'), requireCan('helpSignIn'), studentResetLimiter, loadPerson, asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  send(res, await account.resetPassword(req, req.params.kind, req.person), 'One-time password made');
}));
router.post('/management/people/:kind/:id/end-sessions', ...open('POST /management/people/:kind/:id/end-sessions'), requireCan('helpSignIn'), studentAccessLimiter, loadPerson, asyncHandler(async (req, res) => {
  send(res, await account.endSessions(req, req.params.kind, req.person), `${req.person.fullName} is signed out everywhere`);
}));
router.post('/management/people/:kind/:id/access', ...open('POST /management/people/:kind/:id/access'), requireCan('pauseAccounts'), studentAccessLimiter, loadPerson, asyncHandler(async (req, res) => {
  const { op, reason } = req.body;
  if (op === 'resume') { // an account the admin closed is not "paused": only the admin opens it again
    const user = await M.User.findOne({ trackId: req.person.trackId }).select('status').lean();
    if (user && user.status === 'inactive') return res.status(403).json({ error: 'This account was closed by an administrator. Ask them to open it again.' });
  }
  send(res, await account.setAccess(req, req.params.kind, req.person, op, reason || ''), `${req.person.fullName}: ${op === 'pause' ? 'paused' : 'can sign in again'}`);
}));

// ── Rights ──
router.get('/rights', ...open('GET /rights'), asyncHandler(async (req, res) => {
  const stored = await getSetting('controllerRights');
  const sudo = isSudoAdmin(req.user);
  res.json({
    ok: true,
    data: { roles: rights.ROLES, mine: sudo ? null : rights.roleOf(req.controllerContext), canEdit: sudo, rights: rights.RIGHTS.map(({ key, group, label, roles }) => ({ key, group, label, never: Object.keys(roles).filter(r => roles[r] === null) })), values: Object.fromEntries(rights.ROLES.map(r => [r.key, rights.resolve(r.key, stored)])) }
  });
}));

router.put('/rights', ...open('PUT /rights'), controllerNoticeLimiter, asyncHandler(async (req, res) => {
  if (!isSudoAdmin(req.user)) return res.status(403).json({ error: 'Only a Sudo Admin can change these rights' });
  const { role, key, on } = req.body;
  const item = rights.BY_KEY.get(key);
  if (item.roles[role] === null) return res.status(400).json({ error: 'This role can never have that right' });
  const before = rights.resolve(role, await getSetting('controllerRights'))[key];
  if (before !== on) {
    await M.Settings.updateOne({ key: 'controllerRights' }, { $set: { [`value.${role}.${key}`]: on, card: 'Controller Rights', updatedBy: req.user.fullName || req.user.name || 'Admin' } }, { upsert: true });
    invalidateSettingsCache('controllerRights');
    const roleName = rights.ROLES.find(r => r.key === role).label;
    await M.SettingHistory.create({
      card: 'Controller Rights', key: 'controllerRights', field: `${roleName}: ${item.label}`, previousValue: before, newValue: on,
      updatedBy: { role: actorRole(req.user), username: req.user.username, name: req.user.fullName || req.user.name || 'Admin', trackId: req.user.trackId || '', ip: req.ip || '' }, timestamp: new Date()
    });
    await logAction({ req, action: 'Controller Right Changed', details: `${roleName}: ${item.label} turned ${on ? 'on' : 'off'}`, category: 'security', severity: 'warning', module: 'controller', subType: 'role-permission', changes: { before: { [key]: before }, after: { [key]: on } } });
  }
  res.json({ ok: true, message: `${on ? 'Turned on' : 'Turned off'}: ${item.label}` });
}));

module.exports = router;
