'use strict';

/**
 * tests/_infra/factories/index.js
 * Deterministic Mongoose document factories for real-DB Ring 2–9 tests.
 */

const M = require('../../../models');

let counter = 1;
function uid(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${counter++}`;
}

async function createDepartment(overrides = {}) {
  const code = (overrides.code || `D${counter++}`).toUpperCase();
  return M.Department.create({
    name: overrides.name || `Department ${code}`,
    code,
    trackId: overrides.trackId || uid('TR-DEPT'),
    active: true,
    ...overrides,
  });
}

async function createClass(dept, overrides = {}) {
  const n = counter++;
  const deptCode = (overrides.deptCode || (dept && dept.code) || 'CSE').toUpperCase();
  const deptName = overrides.deptName || (dept && dept.name) || 'Computer Science';
  return M.Class.create({
    name: overrides.name || `II-${deptCode}-${String.fromCharCode(65 + (n % 26))}`,
    section: overrides.section || 'A',
    year: overrides.year || 2,
    sem: overrides.sem || 3,
    semester: overrides.semester || 3,
    batch: overrides.batch || '2024-2028',
    department: overrides.department || deptCode,
    deptCode,
    deptName,
    deptId: overrides.deptId || (dept && dept._id) || undefined,
    trackId: overrides.trackId || uid('TR-CLS'),
    active: true,
    ...overrides,
  });
}

async function createSubject(dept, overrides = {}) {
  const n = counter++;
  const deptCode = (overrides.deptCode || (dept && dept.code) || 'CSE').toUpperCase();
  return M.Subject.create({
    name: overrides.name || `Data Structures ${n}`,
    code: overrides.code || `CS${300 + n}`,
    courseCode: overrides.courseCode || overrides.code || `CS${300 + n}`,
    shortForm: overrides.shortForm || `DS${n}`,
    department: overrides.department || deptCode,
    deptCode,
    deptId: overrides.deptId || (dept && dept._id) || undefined,
    credits: overrides.credits ?? 3,
    hoursPerWeek: overrides.hoursPerWeek ?? 4,
    trackId: overrides.trackId || uid('TR-SUB'),
    ...overrides,
  });
}

async function createRoom(overrides = {}) {
  const n = counter++;
  const RoomModel = M.Room || M.Facility;
  if (!RoomModel) return null;
  return RoomModel.create({
    name: overrides.name || `Hall-${100 + n}`,
    code: overrides.code || `H${100 + n}`,
    building: overrides.building || 'Main Block',
    floor: overrides.floor ?? 1,
    capacity: overrides.capacity ?? 60,
    type: overrides.type || 'classroom',
    trackId: overrides.trackId || uid('TR-RM'),
    ...overrides,
  });
}

module.exports = {
  uid,
  createDepartment,
  createClass,
  createSubject,
  createRoom,
};
