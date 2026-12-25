'use strict';

// The college's day and time stay right on a server whose own clock runs in UTC, as most hosts do.
// Launch audit 2026-12-24, L3. The kit runs in India time, which hid this: here the process is moved to UTC.

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const mongoose = require('mongoose');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { TODAY, NOW, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const { formatVersionLabel } = require('../../../services/draftOps');
const archiveIntegrity = require('../../../jobs/archiveIntegrity');
const M = require('../../../models');

describe('India time on a server in UTC', () => {
  const zone = process.env.TZ;
  let clock, app, w;

  before(async () => {
    process.env.TZ = 'UTC';
    clock = freezeIST(NOW);
    await startMongo({ replicaSet: true });
    // MongoDB would remove the sessions of this frozen day by the real clock
    await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });
    app = getApp();
    w = await seedScheduleWeek();
  });
  after(async () => {
    if (clock) clock.restore();
    await stopMongo({ drop: true });
    process.env.TZ = zone;
  });
  beforeEach(() => clock.setTime(NOW));

  it('really runs in UTC here', () => {
    assert.equal(new Date('2026-12-22T11:00:00+05:30').getHours(), 5);
  });

  it('the dashboard shows the period that is running at 11:00', async () => {
    const res = await request(app).get('/api/controller/day-dashboard').set(w.hod.authHeader);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.currentPeriod?.number, 3, JSON.stringify(res.body.data.currentPeriod));
  });

  describe('a hostel outing', () => {
    const ask = async (student, from, to) => {
      invalidateSettingsCache();
      const res = await request(app).post('/api/hostel/leaves').set(student.authHeader)
        .send({ type: 'outing', from: `${from}:00+05:30`, to: `${to}:00+05:30`, destination: 'Town', reason: 'Shopping for books' });
      return res;
    };
    const statusOf = (res) => {
      assert.ok(res.status < 300, JSON.stringify(res.body));
      return res.body.data.status;
    };
    before(async () => {
      await M.Settings.updateOne({ key: 'hostel' }, { $set: { card: 'hostel', value: { enabled: true, outing: { enabled: true, autoApprove: true, sameDayOnly: true, maxPerWeek: 3, notDuringClassHours: true } } } }, { upsert: true });
    });

    it('is approved by itself when the return is by 21:00', async () => {
      assert.equal(statusOf(await ask(w.students[0], `${TODAY}T18:00`, `${TODAY}T21:00`)), 'approved');
    });
    it('goes to the warden when the return is later', async () => {
      assert.equal(statusOf(await ask(w.students[1], `${TODAY}T18:00`, `${TODAY}T22:30`)), 'pending_warden');
    });
    it('is one day from early morning to noon, though UTC changes its date in between', async () => {
      const res = await ask(w.students[2], '2026-12-27T05:00', '2026-12-27T12:00'); // a Sunday
      assert.notEqual(res.body.error, 'Outing passes must start and end on the same day.');
    });
  });

  it('a draft version carries the college\'s time and day', () => {
    clock.setTime('2026-12-22T04:00:00+05:30');
    assert.match(formatVersionLabel(new Date('2026-12-22T02:15:00+05:30')), /^2:15 am version$/i);
    assert.match(formatVersionLabel(new Date('2026-12-21T16:15:00+05:30')), /^Yesterday · 4:15 pm$/i);
  });

  it('the archive check works at 02:00 in the college', async () => {
    const original = M.ArchiveAccess.find;
    let reads = 0; // the weekly digest, sent on Mondays, reads who opened the vault
    M.ArchiveAccess.find = function (...args) { reads++; return original.apply(this, args); };
    await M.Settings.updateOne({ key: 'models' }, { $set: { card: 'models', 'value.modelArchive': true } }, { upsert: true });
    invalidateSettingsCache();
    try {
      await archiveIntegrity.tick(new Date('2026-12-21T07:30:00+05:30')); // 02:00 in UTC
      assert.equal(reads, 0);
      await archiveIntegrity.tick(new Date('2026-12-21T02:05:00+05:30')); // Monday
      assert.equal(reads, 1);
    } finally { M.ArchiveAccess.find = original; }
  });

  it('the server sets India time before it loads anything that reads the clock', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../../server.js'), 'utf8');
    const zoneAt = source.indexOf("process.env.TZ = process.env.TZ || 'Asia/Kolkata'");
    assert.ok(zoneAt > 0 && zoneAt < source.indexOf("require('./app')"));
  });
});
