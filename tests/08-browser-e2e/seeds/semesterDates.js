'use strict';

/** One batch in Sem III with a few registers, its first semester dated, and a person who may only look at Manage. */

const M = require('../../../models');
const { createDepartment, createClass } = require('../../_infra/factories');
const { mintAuthSession } = require('../../_infra/auth');

const personOf = who => ({ token: who.token, user: { _id: String(who.user._id), trackId: who.trackId, username: who.username, role: 'teacher', name: who.user.fullName, fullName: who.user.fullName } });

module.exports = async function seedSemesterDates() {
  const cse = await createDepartment({ code: 'CSE', name: 'Computer Science' });
  await createClass(cse, { name: '25-29 CSE A', year: 'II', sem: 'III', batch: '2025-2029' });
  await M.Year.create({ academicYear: '2026-2027', isCurrent: true, batches: [{ batchTrackId: 'TR-BATCH-2529', batch: '2025-2029', currentYear: 'II', currentSem: 'III', regulation: '2025' }] });
  await M.Term.create({ batch: '2025-2029', semester: 1, startDate: '2025-08-18', plannedEnd: '2025-12-20', status: 'closed' });
  const sudo = await mintAuthSession('sudo', { fullName: 'Sudha Rao' });
  const viewer = await mintAuthSession('teacher', { deptId: cse._id, fullName: 'Vidya Nair', pageRights: {
    accessRole: 'subAdmin', version: 1, grants: [{ page: 'manage', module: '*', accessRole: 'subAdmin', scope: 'institution', actions: ['view'], enabled: true }]
  } });
  return { sudo: { ...personOf(sudo), user: { ...personOf(sudo).user, isAdmin: true, isSudoAdmin: true } }, viewer: personOf(viewer) };
};
