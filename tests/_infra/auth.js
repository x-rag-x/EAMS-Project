'use strict';

/**
 * tests/_infra/auth.js
 * Real JWT + LoginSession + Teacher/Student/User minting per role.
 * Does NOT rely on ALLOW_TEST_USER_HEADER (x-test-user).
 */

require('./bootstrap');
const crypto = require('crypto');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const cfg = require('../../config');
const M = require('../../models');

let seq = 1;
function nextId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${seq++}`;
}

function buildRolePreset(preset, opts = {}) {
  const deptTrackId = opts.deptTrackId || 'DEPT-CSE';
  const specials = Array.isArray(opts.specials) ? [...opts.specials] : [];
  let pageRights = opts.pageRights || { accessRole: 'none', version: 1, grants: [] };

  switch (preset) {
    case 'sudo':
      specials.push({ option: 'isAdmin', value: true });
      pageRights = {
        accessRole: 'sudoAdmin',
        version: 1,
        grants: [{
          page: '*',
          module: '*',
          accessRole: 'sudoAdmin',
          scope: 'institution',
          actions: ['view', 'create', 'edit', 'delete', 'approve', 'export', 'download', 'assign', 'publish'],
          enabled: true,
        }],
      };
      return { role: 'teacher', specials, pageRights, designation: 'Sudo Administrator' };
    case 'admin':
      specials.push({ option: 'isAdmin', value: true });
      pageRights = opts.pageRights || {
        accessRole: 'superAdmin',
        version: 1,
        grants: [{
          page: '*',
          module: '*',
          accessRole: 'superAdmin',
          scope: 'institution',
          actions: ['view', 'create', 'edit', 'delete', 'approve', 'export', 'download', 'assign', 'publish'],
          enabled: true,
        }],
      };
      return { role: 'teacher', specials, pageRights, designation: 'System Admin' };
    case 'principal':
      specials.push({ option: 'isPrincipal', value: true });
      pageRights = opts.pageRights || { accessRole: 'principal', version: 1, grants: ['*'] };
      return { role: 'teacher', specials, pageRights, designation: 'Principal' };
    case 'hod':
      specials.push({ option: 'isHod', value: true }, { option: 'HodDeptTrackId', value: deptTrackId });
      pageRights = opts.pageRights || { accessRole: 'hod', version: 1, grants: ['teacher', 'timetable', 'export', 'attendance'] };
      return { role: 'teacher', specials, pageRights, designation: 'Head of Department' };
    case 'controller':
      specials.push({ option: 'isExamCoordinator', value: true });
      pageRights = opts.pageRights || { accessRole: 'controller', version: 1, grants: ['controller', 'export', 'exams'] };
      return { role: 'teacher', specials, pageRights, designation: 'Controller of Examinations' };
    case 'ttc':
      specials.push({ option: 'isTimeTableCoordinator', value: true }, { option: 'TTDeptTrackId', value: deptTrackId });
      pageRights = opts.pageRights || { accessRole: 'teacher', version: 1, grants: ['teacher', 'timetable', 'export'] };
      return { role: 'teacher', specials, pageRights, designation: 'Timetable Coordinator' };
    case 'warden':
      specials.push({ option: 'isWarden', value: true });
      pageRights = opts.pageRights || { accessRole: 'warden', version: 1, grants: ['hostel'] };
      return { role: 'teacher', specials, pageRights, designation: 'Hostel Warden' };
    case 'teacher':
      return { role: 'teacher', specials, pageRights, designation: 'Assistant Professor' };
    case 'student':
      return { role: 'student', specials: [], pageRights: { accessRole: 'none', version: 1, grants: [] } };
    default:
      throw new Error(`[auth] Unknown role preset: ${preset}`);
  }
}

async function mintAuthSession(preset = 'teacher', opts = {}) {
  const spec = buildRolePreset(preset, opts);
  const trackId = opts.trackId || nextId(spec.role === 'student' ? 'TR-STU' : 'TR-TCH');
  const username = (opts.username || `${preset}_${seq}_${crypto.randomBytes(2).toString('hex')}`).toLowerCase();
  const passwordHash = opts.passwordHash || '$2b$04$abcdefghijklmnopqrstuvABCDEFGHIJKLMNOPQRSTUVWXYZ01234';
  const sessionId = opts.sessionId || `sess-${crypto.randomBytes(8).toString('hex')}`;

  let doc;
  if (spec.role === 'student') {
    const deptId = opts.deptId || new mongoose.Types.ObjectId();
    const classId = opts.classId || new mongoose.Types.ObjectId();
    doc = await M.Student.create({
      fullName: opts.fullName || `Test Student ${seq}`,
      firstName: 'Test',
      lastName: `Student${seq}`,
      trackId,
      username,
      password: passwordHash,
      registerNo: opts.registerNo || `REG${100000 + seq}`,
      rollNo: opts.rollNo || `R${100 + seq}`,
      department: opts.department || 'CSE',
      deptId,
      classId,
      class: opts.className || 'II-CSE-A',
      email: opts.email || `${username}@muster.test`,
      ...(opts.extra || {}),
    });
  } else {
    doc = await M.Teacher.create({
      fullName: opts.fullName || `Test ${preset.toUpperCase()} ${seq}`,
      firstName: 'Test',
      lastName: `${preset}${seq}`,
      trackId,
      username,
      password: passwordHash,
      department: opts.department || 'CSE',
      deptCode: opts.deptCode || 'CSE',
      deptId: opts.deptId || null,
      designation: spec.designation,
      specials: spec.specials,
      pageRights: spec.pageRights,
      email: opts.email || `${username}@muster.test`,
      ...(opts.extra || {}),
    });
  }

  if (M.User) {
    await M.User.updateOne(
      { trackId },
      {
        $setOnInsert: {
          trackId,
          username,
          role: spec.role,
          fullName: doc.fullName,
          status: 'active',
          online: true,
        },
      },
      { upsert: true }
    ).catch(() => {});
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 12 * 60 * 60 * 1000);
  const session = await M.LoginSession.create({
    trackId,
    username,
    sessionId,
    role: spec.role,
    identityType: 'human',
    sessionClass: spec.role === 'student' ? 'student' : 'staff',
    ip: opts.ip || '127.0.0.1',
    ua: 'MusterTestAgent/2.0',
    createdAt: now,
    loginTime: now,
    lastActivity: now,
    expiresAt,
    active: opts.activeSession !== false,
  });

  const payload = {
    role: spec.role,
    trackId,
    roleId: String(doc._id),
    _id: String(doc._id),
    username,
    sessionId,
  };

  const token = jwt.sign(payload, cfg.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: opts.expiresIn || '12h',
  });

  return {
    preset,
    role: spec.role,
    user: doc,
    session,
    sessionId,
    trackId,
    username,
    token,
    authHeader: { Authorization: `Bearer ${token}` },
    async revoke() {
      await M.LoginSession.updateOne(
        { sessionId },
        { $set: { active: false, logoutAt: new Date(), logoutMethod: 'manual' } }
      );
    },
  };
}

function signTamperedToken(payload = { role: 'teacher', trackId: 'TR-FAKE', sessionId: 'fake' }) {
  return jwt.sign(payload, 'wrong-signing-secret-that-must-fail-verification-123456', { algorithm: 'HS256' });
}

function signAlgNoneToken(payload = { role: 'teacher', trackId: 'TR-FAKE', sessionId: 'fake' }) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64(payload)}.`;
}

/** As if this person had just typed their password for role changes (services/passwordCheck.js). */
async function confirmRoleChanges(session) {
  await M.StepUpCode.create({ userId: session.trackId, sessionId: session.sessionId, purpose: 'pw-roles', expiresAt: new Date(Date.now() + 600000), verifiedAt: new Date() });
}

module.exports = {
  confirmRoleChanges,
  mintAuthSession,
  signTamperedToken,
  signAlgNoneToken,
};
