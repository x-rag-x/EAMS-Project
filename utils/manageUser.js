
const bcrypt = require('@node-rs/bcrypt');
const M = require('../models');
const cfg = require('../config');
const { normalizeYearRange, toBatchTrackId } = require('./yearFormat');
const { setPassword, syncPasswordUsername, terminateUserSessions } = require('./passwordService');
const { invalidateUserStatusCache } = require('../middleware/auth');

const ROLE_MODELS = {
  teacher: () => M.Teacher,
  student: () => M.Student,
};

function modelFor(role) {
  const getModel = ROLE_MODELS[role];
  if (!getModel) throw new Error('Unknown role: ' + role);
  return getModel();
}

async function createUser(role, fields) {
  const Model = modelFor(role);

  if (!fields.fullName || !fields.username || !fields.password) {
    throw new Error('fullName, username, password are required');
  }

  const username = String(fields.username).toLowerCase().trim();
  if (username.startsWith('sb-') || username.startsWith('tr-')) {
    throw new Error("Username prefixes 'SB-' and 'TR-' are reserved for smart board device IDs");
  }
  const trackId  = fields.trackId;
  const hash     = await bcrypt.hash(fields.password, cfg.BCRYPT_ROUNDS);

  if (fields.admissionYear) fields.admissionYear = normalizeYearRange(fields.admissionYear);
  if (fields.batch) {
    fields.batch = normalizeYearRange(fields.batch);
    if (!fields.batchTrackId) fields.batchTrackId = toBatchTrackId(fields.batch);
  }

  const roleDoc = await Model.create(Object.assign({}, fields, {
    username,
    password: hash,
    trackId,
    mustChangePassword: fields.mustChangePassword !== false,
  }));

  await M.User.create({ username, role, trackId, status: 'active' });

  return roleDoc;
}

async function updateUser(role, id, fields) {
  const Model = modelFor(role);

  let newUsername = null;
  if (fields.username) {
    newUsername = String(fields.username).toLowerCase().trim();
    if (newUsername.startsWith('sb-') || newUsername.startsWith('tr-')) {
      throw new Error("Username prefixes 'SB-' and 'TR-' are reserved for smart board device IDs");
    }
  }

  if (fields.admissionYear) fields.admissionYear = normalizeYearRange(fields.admissionYear);
  if (fields.batch) {
    fields.batch = normalizeYearRange(fields.batch);
    if (!fields.batchTrackId) fields.batchTrackId = toBatchTrackId(fields.batch);
  }

  const roleDoc = await Model.findById(id);
  if (!roleDoc) return null;

  const oldUsername = roleDoc.username;

  const ALLOWED_FIELDS = [
    'fullName', 'firstName', 'lastName', 'email', 'phone', 'employeeNo',
    'department', 'deptId', 'deptCode', 'designation',
    'registerNo', 'class', 'classId', 'section', 'courseType', 'branch',
    'admissionYear', 'batch', 'batchTrackId', 'gender', 'residency',
    'hostelId', 'blockId', 'preferences', 'mustChangePassword'
  ];

  ALLOWED_FIELDS.forEach((key) => {
    if (fields[key] !== undefined) roleDoc[key] = fields[key];
  });
  if (newUsername) {
    roleDoc.username = newUsername;
  }
  let passwordUpdated = false;
  if (fields.password) {
    await setPassword(roleDoc, fields.password, {
      mustChangePassword: fields.mustChangePassword !== undefined ? Boolean(fields.mustChangePassword) : Boolean(roleDoc.mustChangePassword),
      saveRoleDoc: false,
      terminateSessions: false,
      migratedFrom: role
    });
    passwordUpdated = true;
  }

  await roleDoc.save();

  if (newUsername && newUsername !== oldUsername && roleDoc.trackId) {
    await syncPasswordUsername(roleDoc.trackId, newUsername);
  }

  let effectiveStatus = null;
  const shadowUser = await M.User.findOne({ username: oldUsername, role });
  if (shadowUser) {
    if (fields.username) shadowUser.username = roleDoc.username;
    if (fields.status) shadowUser.status = fields.status;
    if (fields.active !== undefined) shadowUser.status = fields.active ? 'active' : 'inactive';
    effectiveStatus = shadowUser.status;
    await shadowUser.save();
  } else if (fields.status) {
    effectiveStatus = fields.status;
  } else if (fields.active !== undefined) {
    effectiveStatus = fields.active ? 'active' : 'inactive';
  }

  if (roleDoc.trackId && (passwordUpdated || (effectiveStatus && effectiveStatus !== 'active'))) {
    invalidateUserStatusCache(roleDoc.trackId);
    await terminateUserSessions(roleDoc.trackId, effectiveStatus && effectiveStatus !== 'active' ? 'account_deactivated' : 'admin_reset');
  }

  return roleDoc;
}


async function deleteUser(role, id, deletedByName) {
  const Model = modelFor(role);

  const roleDoc = await Model.findById(id);
  if (!roleDoc) return null;

  await M.UndoLog.create({
    collectionName: role + 's',
    label: `${role.charAt(0).toUpperCase()}${role.slice(1)}: ${roleDoc.fullName} (@${roleDoc.username})`,
    snapshot: roleDoc.toObject(),
    deletedBy: deletedByName || 'admin',
    expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
  });

  await Model.findByIdAndDelete(id);
  await M.User.deleteOne({ username: roleDoc.username, role });

  if (role === 'teacher') {
    await M.Assignment.deleteMany({ teacherId: String(id) });
  }

  return roleDoc;
}

module.exports = { createUser, updateUser, deleteUser };