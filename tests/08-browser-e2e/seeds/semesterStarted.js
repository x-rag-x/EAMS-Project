'use strict';

/** The same class a few days after its switch: Sem IV is running, with registers of its first two days; Sem III can be corrected. */

const bcrypt = require('@node-rs/bcrypt');
const M = require('../../../models');
const { getApp } = require('../../_infra/app');
const { freezeIST } = require('../../_infra/clock');
const { semesterCollege, expectOk, BATCH } = require('../../_infra/semesterCollege');
const { todayIST } = require('../../../utils/institutionTime');
const backups = require('../../../services/backupRestoreService');
const { addDays } = require('../../../services/terms/dates');
const { personOf } = require('./semesterSwitch');

module.exports = async function seedSemesterStarted() {
  // The Monday before today, at least three days ago
  let start = addDays(todayIST(), -3);
  while (new Date(`${start}T00:00:00Z`).getUTCDay() !== 1) start = addDays(start, -1);
  const at = (day, time) => `${day}T${time}:00+05:30`;
  const clock = freezeIST(at(addDays(start, -20), '10:00'));
  const { createFullBackup } = backups;
  let c;
  try {
    c = await semesterCollege(getApp(), { start, registerDays: [addDays(start, -21), addDays(start, -20)] });
    await c.pushFour();
    expectOk(await c.as(c.sudo, 'post', '/rollovers', { batches: [BATCH], startDate: start, windowStart: at(addDays(start, -1), '20:00'), minutes: 120 }));
    clock.setTime(at(addDays(start, -1), '20:01'));
    backups.createFullBackup = async () => ({ status: 'completed', backupId: 'BKP-TEST' });
    await require('../../../jobs/systemMaintenance').tick(new Date());
    await require('../../../jobs/termRollover').run();
    const done = await M.TermRollover.findOne().lean();
    if (done.status !== 'done') throw new Error(`The switch did not run: ${done.error}`);
    const four = await M.Term.findOne({ trackId: c.four.trackId }).lean();
    await c.register(start, ['P', 'AB', 'P'], four, 'IV');
    await c.register(addDays(start, 1), ['P', 'AB', 'P'], four, 'IV');
  } finally {
    backups.createFullBackup = createFullBackup;
    clock.restore();
  }
  const password = 'Sudha@Muster1';
  await M.Teacher.updateOne({ _id: c.sudo.user._id }, { $set: { password: await bcrypt.hash(password, 4) } });
  // The sessions belong to the frozen weeks: they begin again now
  const people = {};
  for (const [key, who, extra] of [['sudo', c.sudo, { isAdmin: true, isSudoAdmin: true }], ['hod', c.hod, { isHod: true }], ['teacher', c.teachers[1], {}], ['student', c.students[1], { role: 'student' }]]) people[key] = personOf({ ...who, token: await c.freshToken(who) }, extra);
  return { start, second: addDays(start, 1), third: addDays(start, 2), until: addDays(start, 14), className: c.cls.name, password, ...people };
};
