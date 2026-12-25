const mongoose = require('mongoose');
const M = require('../models');
const { sendNotice } = require('../services/notify/legacy');
const { logAction } = require('./logAction');

const ROLE_LABELS = {
  principal: 'Principal',
  hod: 'Head of Department',
  secondaryHod: 'Secondary HOD',
  superAdmin: 'Super Administrator',
  ttCoordinator: 'Timetable Coordinator',
  secondaryTtCoordinator: 'Secondary TT Coordinator',
  placementCoordinator: 'Placement Coordinator',
  classAdvisor: 'Class Advisor',
  secondaryClassAdvisor: 'Secondary Class Advisor',
  warden: 'Hostel Warden',
  sudoAdmin: 'Sudo Administrator'
};

async function writeRoleHistory(entry) {
  try {
    if (M.RoleHistory && typeof M.RoleHistory.create === 'function') {
      if (mongoose.connection.readyState !== 1 && M.RoleHistory.create === mongoose.Model.create) return;
      await M.RoleHistory.create(entry);
    }
  } catch (err) {
    console.warn('[roleAssign RoleHistory write warning]:', err.message);
  }
}

/**
 * Super Admin default template grants
 */
function getSuperAdminGrants(deptId, deptName) {
  return [
    {
      page: 'admin',
      module: '-depts,-logs',
      scope: 'department',
      deptId: deptId ? new mongoose.Types.ObjectId(deptId) : null,
      dept: deptName || '',
      actions: ['view', 'create', 'edit', 'delete', 'assign'],
      tabActions: {
        students: ['view', 'create', 'edit', 'delete'],
        teachers: ['view', 'create', 'edit', 'delete'],
        roles: ['view', 'assign'],
        struct: ['view'],
        reports: ['view']
      },
      enabled: true
    },
    {
      page: 'manage',
      module: '-settings',
      scope: 'department',
      deptId: deptId ? new mongoose.Types.ObjectId(deptId) : null,
      dept: deptName || '',
      actions: ['view'],
      enabled: true
    },
    {
      page: 'export',
      module: '-history',
      scope: 'department',
      deptId: deptId ? new mongoose.Types.ObjectId(deptId) : null,
      dept: deptName || '',
      actions: ['view', 'export'],
      enabled: true
    },
    {
      page: 'bulk',
      module: '-dept',
      scope: 'department',
      deptId: deptId ? new mongoose.Types.ObjectId(deptId) : null,
      dept: deptName || '',
      actions: ['view', 'create'],
      enabled: false // disabled by default
    }
  ];
}

/**
 * Derives slotKey and holderKey for unique single-holder enforcement
 */
function getRoleKeys(role, scopeId, teacherId) {
  let slotKey = undefined;
  let holderKey = undefined;

  switch (role) {
    case 'principal':
      slotKey = 'principal:institution';
      holderKey = `principal:${teacherId}`;
      break;
    case 'hod':
      slotKey = `hod:${scopeId}`;
      holderKey = `hod:${teacherId}`;

      break;
    case 'secondaryHod':
      slotKey = `secondaryHod:${scopeId}`;
      holderKey = `secondaryHod:${teacherId}`;

      break;
    case 'superAdmin':
      slotKey = `superAdmin:${scopeId}`;
      holderKey = `superAdmin:${teacherId}`;
      break;
    case 'ttCoordinator':
      slotKey = `ttCoordinator:${scopeId}`;
      break;
    case 'secondaryTtCoordinator':
      slotKey = `secondaryTtCoordinator:${scopeId}`;
      break;
    case 'placementCoordinator':
      slotKey = `placementCoordinator:${scopeId}`;
      break;
    case 'classAdvisor':
      slotKey = `classAdvisor:${scopeId}`;
      break;
    case 'secondaryClassAdvisor':
      slotKey = `secondaryClassAdvisor:${scopeId}`;
      break;
    case 'warden':
      slotKey = `warden:${scopeId}`;
      holderKey = `warden:${teacherId}`;
      break;
    case 'sudoAdmin':
      holderKey = `sudoAdmin:${teacherId}`;
      break;
  }

  return { slotKey, holderKey };
}

/**
 * Reverts projections when a role assignment is ended
 */
async function revertProjections(assignment, session) {
  const { role, scopeId, deptId, teacherId, teacherTrackId } = assignment;
  const tId = teacherId;

  const teacher = await M.Teacher.findById(tId).session(session || null);
  if (!teacher) return;

  const currentSpecials = Array.isArray(teacher.specials) ? teacher.specials : [];
  let updatedSpecials = [...currentSpecials];

  switch (role) {
    case 'principal':
      updatedSpecials = updatedSpecials.filter(s => s.option !== 'isPrincipal');
      break;

    case 'hod': {
      if (deptId || scopeId) {
        await M.Department.updateOne(
          { _id: deptId || scopeId, hodId: tId },
          { $set: { hodId: null, hodName: '' } }
        ).session(session || null);
      }
      const hasOtherHod = await M.RoleAssignment.findOne({
        teacherId: tId,
        role: { $in: ['hod', 'secondaryHod'] },
        active: true,
        _id: { $ne: assignment._id }
      }).session(session || null);
      if (!hasOtherHod) {
        updatedSpecials = updatedSpecials.filter(s => s.option !== 'isHod' && s.option !== 'HodDeptTrackId');
      }
      break;
    }

    case 'secondaryHod': {
      updatedSpecials = updatedSpecials.filter(s => s.option !== 'isSecondaryHod' && s.option !== 'SecondaryHodDeptTrackId');
      if (deptId || scopeId) {
        await M.Department.updateOne(
          { _id: deptId || scopeId, secondaryHodId: tId },
          { $set: { secondaryHodId: null, secondaryHodName: '' } }
        ).session(session || null);
      }
      const hasOtherHod = await M.RoleAssignment.findOne({
        teacherId: tId,
        role: { $in: ['hod', 'secondaryHod'] },
        active: true,
        _id: { $ne: assignment._id }
      }).session(session || null);
      if (!hasOtherHod) {
        updatedSpecials = updatedSpecials.filter(s => s.option !== 'isHod' && s.option !== 'HodDeptTrackId');
      }
      break;
    }

    case 'superAdmin': {
      const isSudo = teacher.pageRights?.accessRole === 'sudoAdmin' ||
                     (teacher.pageRights?.grants || []).some(g => g.scope === 'institution' && g.accessRole === 'sudoAdmin');
      if (!isSudo) {
        updatedSpecials = updatedSpecials.filter(s => s.option !== 'isAdmin');
        teacher.pageRights = {
          accessRole: 'none',
          version: (teacher.pageRights?.version || 0) + 1,
          grants: []
        };
      }
      break;
    }

    case 'ttCoordinator': {
      const hasOtherTtc = await M.RoleAssignment.findOne({
        teacherId: tId,
        role: { $in: ['ttCoordinator', 'secondaryTtCoordinator'] },
        active: true,
        _id: { $ne: assignment._id }
      }).session(session || null);
      if (!hasOtherTtc) {
        updatedSpecials = updatedSpecials.filter(s => s.option !== 'isTimeTableCoordinator' && s.option !== 'TTDeptTrackId');
      }
      break;
    }

    case 'secondaryTtCoordinator': {
      updatedSpecials = updatedSpecials.filter(s => s.option !== 'isSecondaryTimeTableCoordinator' && s.option !== 'SecondaryTTDeptTrackId');
      const hasOtherTtc = await M.RoleAssignment.findOne({
        teacherId: tId,
        role: { $in: ['ttCoordinator', 'secondaryTtCoordinator'] },
        active: true,
        _id: { $ne: assignment._id }
      }).session(session || null);
      if (!hasOtherTtc) {
        updatedSpecials = updatedSpecials.filter(s => s.option !== 'isTimeTableCoordinator' && s.option !== 'TTDeptTrackId');
      }
      break;
    }

    case 'placementCoordinator':
      updatedSpecials = updatedSpecials.filter(s => s.option !== 'isPlacementCoordinator');
      break;

    case 'classAdvisor': {
      if (scopeId) {
        await M.Class.updateOne(
          { _id: scopeId, advisorTeacherId: tId },
          { $set: { advisorTeacherId: null, advisorTeacherName: '', advisorTrackId: '', advisorTeacherTrackId: '' } }
        ).session(session || null);
      }
      const hasOtherAdv = await M.RoleAssignment.findOne({
        teacherId: tId,
        role: { $in: ['classAdvisor', 'secondaryClassAdvisor'] },
        active: true,
        _id: { $ne: assignment._id }
      }).session(session || null);
      if (!hasOtherAdv) {
        updatedSpecials = updatedSpecials.filter(s => s.option !== 'isClassAdvisor' && s.option !== 'ClassAdvisorTrackId');
      }
      break;
    }

    case 'secondaryClassAdvisor': {
      updatedSpecials = updatedSpecials.filter(s => s.option !== 'isSecondaryClassAdvisor' && s.option !== 'SecondaryClassAdvisorTrackId');
      if (scopeId) {
        await M.Class.updateOne(
          { _id: scopeId, secondaryAdvisorTeacherId: tId },
          { $set: { secondaryAdvisorTeacherId: null, secondaryAdvisorTeacherName: '', secondaryAdvisorTeacherTrackId: '' } }
        ).session(session || null);
      }
      const hasOtherAdv = await M.RoleAssignment.findOne({
        teacherId: tId,
        role: { $in: ['classAdvisor', 'secondaryClassAdvisor'] },
        active: true,
        _id: { $ne: assignment._id }
      }).session(session || null);
      if (!hasOtherAdv) {
        updatedSpecials = updatedSpecials.filter(s => s.option !== 'isClassAdvisor' && s.option !== 'ClassAdvisorTrackId');
      }
      break;
    }

    case 'warden':
      updatedSpecials = updatedSpecials.filter(s => s.option !== 'isWarden');
      if (scopeId) {
        await M.Block.updateOne(
          { _id: scopeId, wardenTrackId: teacherTrackId },
          { $set: { wardenTrackId: null } }
        ).session(session || null);
      }
      break;
  }

  teacher.specials = updatedSpecials;
  teacher.accessVersion = (teacher.accessVersion || 0) + 1;
  await teacher.save({ session: session || null });
}

/**
 * Applies projections when a role assignment is created
 */
async function applyProjections(assignment, scopeDoc, session) {
  const { role, scopeId, deptId, teacherId, teacherTrackId } = assignment;
  const teacher = await M.Teacher.findById(teacherId).session(session || null);
  if (!teacher) throw new Error('Target faculty member not found');

  const currentSpecials = Array.isArray(teacher.specials) ? teacher.specials : [];
  let updatedSpecials = [...currentSpecials];

  switch (role) {
    case 'principal':
      if (!updatedSpecials.some(s => s.option === 'isPrincipal')) {
        updatedSpecials.push({ option: 'isPrincipal', value: true, key: '' });
      }
      break;

    case 'hod': {
      const dDoc = scopeDoc || (deptId ? await M.Department.findById(deptId).session(session || null) : null);
      updatedSpecials = updatedSpecials.filter(s => s.option !== 'isHod' && s.option !== 'HodDeptTrackId');
      updatedSpecials.push({ option: 'isHod', value: true, key: '' });
      if (dDoc && dDoc.trackId) {
        updatedSpecials.push({ option: 'HodDeptTrackId', value: dDoc.trackId, key: '' });
      }
      if (dDoc) {
        await M.Department.updateOne(
          { _id: dDoc._id },
          { $set: { hodId: teacher._id, hodName: teacher.fullName } }
        ).session(session || null);
      }
      break;
    }

    case 'secondaryHod': {
      const dDoc = scopeDoc || (deptId ? await M.Department.findById(deptId).session(session || null) : null);
      updatedSpecials = updatedSpecials.filter(s => s.option !== 'isSecondaryHod' && s.option !== 'SecondaryHodDeptTrackId');
      updatedSpecials.push({ option: 'isSecondaryHod', value: true, key: '' });
      if (dDoc && dDoc.trackId) {
        updatedSpecials.push({ option: 'SecondaryHodDeptTrackId', value: dDoc.trackId, key: '' });
      }
      if (!updatedSpecials.some(s => s.option === 'isHod')) {
        updatedSpecials.push({ option: 'isHod', value: true, key: '' });
      }
      if (dDoc && dDoc.trackId && !updatedSpecials.some(s => s.option === 'HodDeptTrackId')) {
        updatedSpecials.push({ option: 'HodDeptTrackId', value: dDoc.trackId, key: '' });
      }
      if (dDoc) {
        await M.Department.updateOne(
          { _id: dDoc._id },
          { $set: { secondaryHodId: teacher._id, secondaryHodName: teacher.fullName } }
        ).session(session || null);
      }
      break;
    }

    case 'superAdmin': {
      const dDoc = scopeDoc || (deptId ? await M.Department.findById(deptId).session(session || null) : null);
      if (!updatedSpecials.some(s => s.option === 'isAdmin')) {
        updatedSpecials.push({ option: 'isAdmin', value: true, key: '' });
      }
      if (teacher.username !== 'admin' && teacher.trackId !== 'TR-ADMIN001') {
        const newGrants = getSuperAdminGrants(dDoc?._id || deptId, dDoc?.name || teacher.department);
        teacher.pageRights = {
          accessRole: 'superAdmin',
          version: (teacher.pageRights?.version || 0) + 1,
          grants: newGrants
        };
      }
      break;
    }

    case 'ttCoordinator': {
      const dDoc = scopeDoc || (deptId ? await M.Department.findById(deptId).session(session || null) : null);
      const dName = dDoc?.name || teacher.department || '';
      updatedSpecials = updatedSpecials.filter(s => s.option !== 'isTimeTableCoordinator');
      updatedSpecials.push({ option: 'isTimeTableCoordinator', value: dName, key: dName });
      break;
    }

    case 'secondaryTtCoordinator': {
      const dDoc = scopeDoc || (deptId ? await M.Department.findById(deptId).session(session || null) : null);
      const dName = dDoc?.name || teacher.department || '';
      updatedSpecials = updatedSpecials.filter(s => s.option !== 'isSecondaryTimeTableCoordinator' && s.option !== 'SecondaryTTDeptTrackId');
      updatedSpecials.push({ option: 'isSecondaryTimeTableCoordinator', value: dName, key: dName });
      if (dDoc && dDoc.trackId) {
        updatedSpecials.push({ option: 'SecondaryTTDeptTrackId', value: dDoc.trackId, key: '' });
      }
      if (!updatedSpecials.some(s => s.option === 'isTimeTableCoordinator')) {
        updatedSpecials.push({ option: 'isTimeTableCoordinator', value: dName, key: dName });
      }
      break;
    }

    case 'placementCoordinator': {
      const dDoc = scopeDoc || (deptId ? await M.Department.findById(deptId).session(session || null) : null);
      const dName = dDoc?.name || teacher.department || '';
      updatedSpecials = updatedSpecials.filter(s => s.option !== 'isPlacementCoordinator');
      updatedSpecials.push({ option: 'isPlacementCoordinator', value: dName, key: dName });
      break;
    }

    case 'classAdvisor': {
      const cDoc = scopeDoc || (scopeId ? await M.Class.findById(scopeId).session(session || null) : null);
      updatedSpecials = updatedSpecials.filter(s => s.option !== 'isClassAdvisor' && s.option !== 'ClassAdvisorTrackId');
      updatedSpecials.push({ option: 'isClassAdvisor', value: true, key: '' });
      if (cDoc && cDoc.trackId) {
        updatedSpecials.push({ option: 'ClassAdvisorTrackId', value: cDoc.trackId, key: '' });
      }
      if (cDoc) {
        await M.Class.updateOne(
          { _id: cDoc._id },
          {
            $set: {
              advisorTeacherId: teacher._id,
              advisorTeacherName: teacher.fullName,
              advisorTrackId: teacher.trackId,
              advisorTeacherTrackId: teacher.trackId
            }
          }
        ).session(session || null);
      }
      break;
    }

    case 'secondaryClassAdvisor': {
      const cDoc = scopeDoc || (scopeId ? await M.Class.findById(scopeId).session(session || null) : null);
      updatedSpecials = updatedSpecials.filter(s => s.option !== 'isSecondaryClassAdvisor' && s.option !== 'SecondaryClassAdvisorTrackId');
      updatedSpecials.push({ option: 'isSecondaryClassAdvisor', value: true, key: '' });
      if (cDoc && cDoc.trackId) {
        updatedSpecials.push({ option: 'SecondaryClassAdvisorTrackId', value: cDoc.trackId, key: '' });
      }
      if (!updatedSpecials.some(s => s.option === 'isClassAdvisor')) {
        updatedSpecials.push({ option: 'isClassAdvisor', value: true, key: '' });
      }
      if (cDoc && cDoc.trackId && !updatedSpecials.some(s => s.option === 'ClassAdvisorTrackId')) {
        updatedSpecials.push({ option: 'ClassAdvisorTrackId', value: cDoc.trackId, key: '' });
      }
      if (cDoc) {
        await M.Class.updateOne(
          { _id: cDoc._id },
          {
            $set: {
              secondaryAdvisorTeacherId: teacher._id,
              secondaryAdvisorTeacherName: teacher.fullName,
              secondaryAdvisorTeacherTrackId: teacher.trackId
            }
          }
        ).session(session || null);
      }
      break;
    }

    case 'warden': {
      const bDoc = scopeDoc || (scopeId ? await M.Block.findById(scopeId).session(session || null) : null);
      updatedSpecials = updatedSpecials.filter(s => s.option !== 'isWarden');
      updatedSpecials.push({ option: 'isWarden', value: bDoc?.code || 'WARDEN', key: bDoc?.code || '' });
      if (bDoc) {
        await M.Block.updateOne(
          { _id: bDoc._id },
          { $set: { wardenTrackId: teacher.trackId } }
        ).session(session || null);
      }
      break;
    }
  }

  teacher.specials = updatedSpecials;
  teacher.accessVersion = (teacher.accessVersion || 0) + 1;
  await teacher.save({ session: session || null });
}

/**
 * Assigns or replaces an executive role
 */
async function assignRoleOnce({
  role,
  scopeId,
  teacherId,
  expectedCurrentTeacherId,
  actor,
  reason = ''
}) {
  const allowedRoles = [
    'principal',
    'hod',
    'secondaryHod',
    'superAdmin',
    'ttCoordinator',
    'secondaryTtCoordinator',
    'placementCoordinator',
    'classAdvisor',
    'secondaryClassAdvisor',
    'warden',
    'sudoAdmin'
  ];

  if (!allowedRoles.includes(role)) {
    throw Object.assign(new Error(`Invalid role "${role}".`), { status: 400, code: 'INVALID_ROLE' });
  }

  // Fetch and validate target teacher
  const teacher = await M.Teacher.findById(teacherId);
  if (!teacher) {
    throw Object.assign(new Error('Target faculty member not found.'), { status: 404, code: 'TEACHER_NOT_FOUND' });
  }

  // Validate scope and cross-department rules
  let resolvedDeptId = null;
  let scopeType = 'institution';
  let scopeDoc = null;

  if (['hod', 'secondaryHod', 'superAdmin', 'ttCoordinator', 'secondaryTtCoordinator', 'placementCoordinator'].includes(role)) {
    scopeType = 'department';
    scopeDoc = await M.Department.findById(scopeId);
    if (!scopeDoc) {
      throw Object.assign(new Error('Target department not found.'), { status: 404, code: 'DEPARTMENT_NOT_FOUND' });
    }
    resolvedDeptId = scopeDoc._id;

    // Cross-department check
    const teacherDeptId = teacher.deptId ? String(teacher.deptId) : null;
    const teacherDeptName = (teacher.department || '').trim().toLowerCase();
    const targetDeptId = String(scopeDoc._id);
    const targetDeptName = (scopeDoc.name || '').trim().toLowerCase();

    if (teacherDeptId && teacherDeptId !== targetDeptId && teacherDeptName !== targetDeptName) {
      throw Object.assign(new Error(`Faculty ${teacher.fullName} does not belong to ${scopeDoc.name}. Cross-department assignments are not permitted.`), { status: 400, code: 'CROSS_DEPT' });
    }

    // Sudo Admins cannot be made Super Admin
    if (role === 'superAdmin') {
      const isSudo = teacher.pageRights?.accessRole === 'sudoAdmin' ||
        (teacher.pageRights?.grants || []).some(g => g.scope === 'institution' && g.accessRole === 'sudoAdmin');
      if (isSudo) {
        throw Object.assign(new Error('Sudo Admins hold institution-wide access and cannot be assigned as Super Admin.'), { status: 400, code: 'SUDO_CANNOT_BE_SUPER' });
      }
    }
  } else if (['classAdvisor', 'secondaryClassAdvisor'].includes(role)) {
    scopeType = 'class';
    scopeDoc = await M.Class.findById(scopeId);
    if (!scopeDoc) {
      throw Object.assign(new Error('Target class not found.'), { status: 404, code: 'CLASS_NOT_FOUND' });
    }
    resolvedDeptId = scopeDoc.deptId;

    const teacherDeptId = teacher.deptId ? String(teacher.deptId) : null;
    const classDeptId = scopeDoc.deptId ? String(scopeDoc.deptId) : null;
    if (teacherDeptId && classDeptId && teacherDeptId !== classDeptId) {
      throw Object.assign(new Error(`Faculty ${teacher.fullName} belongs to a different department than the class.`), { status: 400, code: 'CROSS_DEPT' });
    }
  } else if (role === 'warden') {
    scopeType = 'block';
    scopeDoc = await M.Block.findById(scopeId).populate('hostelId');
    if (!scopeDoc) {
      throw Object.assign(new Error('Target hostel block not found.'), { status: 404, code: 'BLOCK_NOT_FOUND' });
    }

    // Girls block warden gender requirement
    const hostelGender = scopeDoc.hostelId?.gender || '';
    if (hostelGender === 'girls') {
      const teacherGender = (teacher.gender || '').toLowerCase();
      if (teacherGender !== 'female') {
        throw Object.assign(new Error('Girls hostel block wardens must be female faculty members.'), { status: 400, code: 'FEMALE_WARDEN_REQUIRED' });
      }
    }
  }

  // Mutual Exclusivity between Primary and Secondary Roles
  if (role === 'secondaryHod') {
    const activePrimaryHod = await M.RoleAssignment.findOne({ deptId: resolvedDeptId, role: 'hod', active: true });
    if (activePrimaryHod && String(activePrimaryHod.teacherId) === String(teacher._id)) {
      throw Object.assign(new Error(`Faculty ${teacher.fullName} is already the primary HOD of this department.`), { status: 400, code: 'MUTUAL_EXCLUSION_CONFLICT' });
    }
  } else if (role === 'hod') {
    const activeSecHod = await M.RoleAssignment.findOne({ deptId: resolvedDeptId, role: 'secondaryHod', active: true });
    if (activeSecHod && String(activeSecHod.teacherId) === String(teacher._id)) {
      throw Object.assign(new Error(`Faculty ${teacher.fullName} is currently the secondary HOD of this department. Remove or replace their secondary role first.`), { status: 400, code: 'MUTUAL_EXCLUSION_CONFLICT' });
    }
  } else if (role === 'secondaryTtCoordinator') {
    const activePrimaryTtc = await M.RoleAssignment.findOne({ deptId: resolvedDeptId, role: 'ttCoordinator', active: true });
    if (activePrimaryTtc && String(activePrimaryTtc.teacherId) === String(teacher._id)) {
      throw Object.assign(new Error(`Faculty ${teacher.fullName} is already the primary Timetable Coordinator of this department.`), { status: 400, code: 'MUTUAL_EXCLUSION_CONFLICT' });
    }
  } else if (role === 'ttCoordinator') {
    const activeSecTtc = await M.RoleAssignment.findOne({ deptId: resolvedDeptId, role: 'secondaryTtCoordinator', active: true });
    if (activeSecTtc && String(activeSecTtc.teacherId) === String(teacher._id)) {
      throw Object.assign(new Error(`Faculty ${teacher.fullName} is currently the secondary Timetable Coordinator of this department. Remove or replace their secondary role first.`), { status: 400, code: 'MUTUAL_EXCLUSION_CONFLICT' });
    }
  } else if (role === 'secondaryClassAdvisor') {
    const activePrimaryAdv = await M.RoleAssignment.findOne({ scopeId: scopeDoc._id, role: 'classAdvisor', active: true });
    if (activePrimaryAdv && String(activePrimaryAdv.teacherId) === String(teacher._id)) {
      throw Object.assign(new Error(`Faculty ${teacher.fullName} is already the primary advisor of this class.`), { status: 400, code: 'MUTUAL_EXCLUSION_CONFLICT' });
    }
  } else if (role === 'classAdvisor') {
    const activeSecAdv = await M.RoleAssignment.findOne({ scopeId: scopeDoc._id, role: 'secondaryClassAdvisor', active: true });
    if (activeSecAdv && String(activeSecAdv.teacherId) === String(teacher._id)) {
      throw Object.assign(new Error(`Faculty ${teacher.fullName} is currently the secondary advisor of this class. Remove or replace their secondary role first.`), { status: 400, code: 'MUTUAL_EXCLUSION_CONFLICT' });
    }
  }

  // Concurrency / Stale validation
  const { slotKey, holderKey } = getRoleKeys(role, scopeId, teacher._id);
  const currentAssignment = slotKey ? await M.RoleAssignment.findOne({ slotKey, active: true }) : null;

  if (expectedCurrentTeacherId !== undefined) {
    if (currentAssignment) {
      if (String(currentAssignment.teacherId) !== String(expectedCurrentTeacherId)) {
        throw Object.assign(new Error(`Slot was recently updated by ${currentAssignment.assignedBy?.name || 'another administrator'}.`), { status: 409, code: 'STALE', currentAssignment });
      }
    } else {
      if (expectedCurrentTeacherId !== null && expectedCurrentTeacherId !== '') {
        throw Object.assign(new Error('Slot was already cleared by another administrator.'), { status: 409, code: 'STALE' });
      }
    }
  }

  // Execution inside transaction (with standalone fallback)
  let dbSession = null;
  try {
    dbSession = await mongoose.startSession();
    dbSession.startTransaction();
  } catch (sessErr) {
    dbSession = null; // Standalone MongoDB without replica set
  }

  try {
    let replacedHolder = null;

    // End current occupant if exists
    if (currentAssignment) {
      replacedHolder = currentAssignment.teacherName;
      currentAssignment.active = false;
      currentAssignment.to = new Date();
      currentAssignment.endedBy = { trackId: actor.trackId, name: actor.name };
      currentAssignment.endReason = reason || 'Replaced';
      currentAssignment.replacedBy = teacher._id;
      currentAssignment.slotKey = undefined;
      currentAssignment.holderKey = undefined;
      await currentAssignment.save({ session: dbSession || undefined });

      await revertProjections(currentAssignment, dbSession);
    }

    // Also end any active assignment if target teacher is taking a unique holder role elsewhere
    if (holderKey) {
      const existingHolderAssign = await M.RoleAssignment.findOne({ holderKey, active: true }).session(dbSession || null);
      if (existingHolderAssign && String(existingHolderAssign._id) !== String(currentAssignment?._id)) {
        existingHolderAssign.active = false;
        existingHolderAssign.to = new Date();
        existingHolderAssign.endedBy = { trackId: actor.trackId, name: actor.name };
        existingHolderAssign.endReason = `Transferred to new slot`;
        existingHolderAssign.slotKey = undefined;
        existingHolderAssign.holderKey = undefined;
        await existingHolderAssign.save({ session: dbSession || undefined });
        await revertProjections(existingHolderAssign, dbSession);
      }
    }

    // Create new RoleAssignment
    const newAssignment = new M.RoleAssignment({
      role,
      scopeType,
      scopeId: scopeId || null,
      deptId: resolvedDeptId,
      teacherId: teacher._id,
      teacherTrackId: teacher.trackId,
      teacherName: teacher.fullName,
      active: true,
      from: new Date(),
      slotKey,
      holderKey,
      assignedBy: { trackId: actor.trackId, name: actor.name }
    });
    await newAssignment.save({ session: dbSession || undefined });

    // Apply projections
    await applyProjections(newAssignment, scopeDoc, dbSession);

    if (dbSession) {
      await dbSession.commitTransaction();
    }

    // In-app notifications & logging (non-blocking)
    setImmediate(async () => {
      try {
        // Notification for gaining role
        await sendNotice('acc.role_granted', {
          type: 'info',
          from: actor.name || 'System Administrator',
          fromRole: 'Administrator',
          toTeacherId: teacher._id,
          toTeacherTrackId: teacher.trackId,
          toTeacherName: teacher.fullName,
          message: `You have been appointed as ${ROLE_LABELS[role] || role} for ${scopeDoc?.name || 'the institution'}.`,
          priority: 'Normal',
          status: 'Delivered',
          time: new Date()
        }, { reason: 'own_access' });

        // Notification for former holder
        if (currentAssignment && String(currentAssignment.teacherId) !== String(teacher._id)) {
          await sendNotice('acc.role_granted', {
            type: 'info',
            from: actor.name || 'System Administrator',
            fromRole: 'Administrator',
            toTeacherId: currentAssignment.teacherId,
            toTeacherTrackId: currentAssignment.teacherTrackId,
            toTeacherName: currentAssignment.teacherName,
            message: `Your appointment as ${ROLE_LABELS[role] || role} for ${scopeDoc?.name || 'the institution'} has concluded.`,
            priority: 'Normal',
            status: 'Delivered',
            time: new Date()
          }, { reason: 'own_access' });
        }

        // Audit log
        await logAction(
          actor.trackId,
          actor.name,
          actor.role || 'teacher',
          'Role Assigned',
          `Assigned ${role} to ${teacher.fullName} (${teacher.employeeNo || teacher.trackId})` +
            (replacedHolder ? `, replacing ${replacedHolder}` : ''),
          'admin',
          'info',
          actor.ip,
          actor.sessionId,
          {
            module: 'admin',
            subType: 'role-assign',
            role,
            teacherId: teacher._id,
            scopeId,
            reason
          }
        );
      } catch (postErr) {
        console.error('[roleAssign post-assign error]:', postErr);
      }
    });

    const roleLabel = ROLE_LABELS[role] || role;
    const scopeSuffix = (scopeType === 'class' && scopeDoc?.name) ? ` (${scopeDoc.name})` : '';
    await writeRoleHistory({
      deptId: resolvedDeptId || null,
      scopeType,
      scopeId: scopeId || null,
      scopeName: scopeDoc?.name || '',
      actionType: replacedHolder ? 'replaced' : 'assigned',
      role,
      teacherId: teacher._id,
      teacherTrackId: teacher.trackId || '',
      teacherName: teacher.fullName || '',
      previousTeacherName: replacedHolder || '',
      summary: `${roleLabel}${scopeSuffix} assigned to ${teacher.fullName}` + (replacedHolder ? ` (replacing ${replacedHolder})` : ''),
      reason: reason || '',
      actorTrackId: actor?.trackId || '',
      actorName: actor?.name || '',
      assignmentId: newAssignment._id
    });

    return newAssignment;
  } catch (err) {
    if (dbSession) {
      await dbSession.abortTransaction();
    }
    throw err;
  } finally {
    if (dbSession) {
      dbSession.endSession();
    }
  }
}

/**
 * Ends an active executive role
 */
async function endRoleOnce({
  role,
  scopeId,
  teacherId,
  actor,
  reason = 'Concluded'
}) {
  // Last active Sudo Admin cannot be demoted
  if (role === 'sudoAdmin') {
    const sudoCount = await M.RoleAssignment.countDocuments({ role: 'sudoAdmin', active: true });
    if (sudoCount <= 1) {
      throw Object.assign(new Error('The last active Sudo Admin cannot be removed.'), { status: 400, code: 'LAST_SUDO_ADMIN' });
    }
  }

  const query = { role, active: true };
  if (scopeId) query.scopeId = scopeId;
  if (teacherId) query.teacherId = teacherId;

  const assignment = await M.RoleAssignment.findOne(query);
  if (!assignment) {
    throw Object.assign(new Error('No active assignment found for this role and scope.'), { status: 404, code: 'NOT_FOUND' });
  }

  let dbSession = null;
  try {
    dbSession = await mongoose.startSession();
    dbSession.startTransaction();
  } catch (e) {
    dbSession = null;
  }

  try {
    assignment.active = false;
    assignment.to = new Date();
    assignment.endedBy = { trackId: actor.trackId, name: actor.name };
    assignment.endReason = reason;
    assignment.slotKey = undefined;
    assignment.holderKey = undefined;
    await assignment.save({ session: dbSession || undefined });

    await revertProjections(assignment, dbSession);

    if (dbSession) {
      await dbSession.commitTransaction();
    }

    setImmediate(async () => {
      try {
        await sendNotice('acc.role_granted', {
          type: 'info',
          from: actor.name || 'System Administrator',
          fromRole: 'Administrator',
          toTeacherId: assignment.teacherId,
          toTeacherTrackId: assignment.teacherTrackId,
          toTeacherName: assignment.teacherName,
          message: `Your assignment as ${role} has concluded.`,
          priority: 'Normal',
          status: 'Delivered',
          time: new Date()
        }, { reason: 'own_access' });

        await logAction(
          actor.trackId,
          actor.name,
          actor.role || 'teacher',
          'Role Removed',
          `Removed ${role} assignment for ${assignment.teacherName}. Reason: ${reason}`,
          'admin',
          'info',
          actor.ip,
          actor.sessionId,
          {
            module: 'admin',
            subType: 'role-remove',
            role,
            teacherId: assignment.teacherId,
            scopeId,
            reason
          }
        );
      } catch (postErr) {
        console.error('[roleAssign post-end error]:', postErr);
      }
    });

    const roleLabel = ROLE_LABELS[role] || role;
    await writeRoleHistory({
      deptId: assignment.deptId || null,
      scopeType: assignment.scopeType || 'department',
      scopeId: assignment.scopeId || null,
      scopeName: '',
      actionType: 'removed',
      role,
      teacherId: assignment.teacherId,
      teacherTrackId: assignment.teacherTrackId || '',
      teacherName: assignment.teacherName || '',
      previousTeacherName: '',
      summary: `${roleLabel} removed from ${assignment.teacherName}`,
      reason: reason || '',
      actorTrackId: actor?.trackId || '',
      actorName: actor?.name || '',
      assignmentId: assignment._id
    });

    return assignment;
  } catch (err) {
    if (dbSession) {
      await dbSession.abortTransaction();
    }
    throw err;
  } finally {
    if (dbSession) {
      dbSession.endSession();
    }
  }
}

/**
 * MongoDB can answer a transaction with "please retry" when two changes meet. Nothing was saved then, so the whole
 * change (its checks included) runs again. Every other error goes straight to the caller.
 */
async function withRetry(run) {
  for (let turn = 1; ; turn++) {
    try {
      return await run();
    } catch (err) {
      const again = err && typeof err.hasErrorLabel === 'function' && err.hasErrorLabel('TransientTransactionError');
      if (!again || turn === 5) throw err;
      await new Promise(resolve => setTimeout(resolve, 40 * turn));
    }
  }
}
const assignRole = args => withRetry(() => assignRoleOnce(args));
const endRole = args => withRetry(() => endRoleOnce(args));

module.exports = {
  assignRole,
  endRole,
  getSuperAdminGrants,
  getRoleKeys,
  applyProjections,
  revertProjections
};
