'use strict';

/** A class that is about to move to Sem IV, on the Monday after next. Its timetable is not approved yet. */

const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { semesterCollege } = require('../../_infra/semesterCollege');
const { todayIST } = require('../../../utils/institutionTime');

const DAY = 86400000;
const personOf = (who, extra = {}) => ({ token: who.token, user: { ...who.user.toObject?.(), _id: String(who.user._id), trackId: who.trackId, username: who.username, role: 'teacher', name: who.user.fullName, fullName: who.user.fullName, ...extra } });
/** The first Monday that is at least n days from today. */
const monday = n => { const d = new Date(Date.now() + n * DAY); while (new Date(`${todayIST(d)}T00:00:00Z`).getUTCDay() !== 1) d.setTime(d.getTime() + DAY); return todayIST(d); };

module.exports = async function seedSemesterSwitch() {
  const start = monday(8);
  const c = await semesterCollege(getApp(), { start, registerDays: ['2026-12-10', '2026-12-11'] });
  const viewer = await mintAuthSession('teacher', { deptId: c.dept._id, fullName: 'Vidya Nair', pageRights: { accessRole: 'subAdmin', version: 1, grants: [{ page: 'manage', module: '*', accessRole: 'subAdmin', scope: 'institution', actions: ['view'], enabled: true }] } });
  return {
    start, later: monday(15), className: c.cls.name, newRoom: c.newRoom, reps: c.students.map(s => s.user.fullName),
    sudo: personOf(c.sudo, { isAdmin: true, isSudoAdmin: true }), viewer: personOf(viewer), hod: personOf(c.hod, { isHod: true }), advisor: personOf(c.teachers[0])
  };
};
module.exports.personOf = personOf;
module.exports.monday = monday;
