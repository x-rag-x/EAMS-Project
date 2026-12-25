'use strict';

const M = require('../models');
const audience = require('./notify/audience');
const { getCoordinator } = require('../utils/departmentCoordinator');
const { todayIST } = require('../utils/institutionTime');

/** Who runs a department today, for a notice: the HOD, an Acting HOD and, when asked for, the timetable coordinator. */
async function departmentDesk(deptId, { coordinator = false } = {}) {
  const dept = deptId ? await M.Department.findById(deptId).select('name code').lean() : null;
  if (!dept) return [];
  const today = todayIST();
  const [hods, acting, coord] = await Promise.all([
    audience.hodOf(dept._id),
    M.ActingRole.find({ role: 'hod', key: String(dept.code).toUpperCase(), status: { $in: ['active', 'pending'] }, from: { $lte: today }, to: { $gte: today } }).select('holderTrackId').lean(),
    coordinator ? getCoordinator(dept._id) : null
  ]);
  const more = await Promise.all(acting.map(a => audience.teacherByTrackId(a.holderTrackId, 'hod_of', { dept: dept.name })));
  return [...hods, ...more.flat(), ...(coord ? await audience.user(coord.teacherId, 'coordinator_of', { dept: dept.name }) : [])];
}

module.exports = { departmentDesk };
