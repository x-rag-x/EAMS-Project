'use strict';

// A backup counts only when its file is kept and can be opened again. Launch fix 2 (2026-12-24).

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { freezeIST } = require('../../_infra/clock');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { installFakeGoogle } = require('../../_infra/fakes/fakeGoogle');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const factories = require('../../_infra/factories');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const M = require('../../../models');
const bcrypt = require('@node-rs/bcrypt');

const OWN_PASSWORD = 'Synthetic-Own-1';

const KEY = 'synthetic-recovery-key-for-tests-0123456789abcdef';
const at = time => `2026-12-24T${time}:00+05:30`;
const setting = async (key, value) => {
  await M.Settings.collection.updateOne({ key }, { $set: { key, value } }, { upsert: true });
  invalidateSettingsCache();
};

describe('Backups that really restore', () => {
  let google, clock, service, job, opsAlert, opsNotice, sudo;
  before(async () => {
    clock = freezeIST(at('10:00'));
    await startMongo({ replicaSet: true });
    google = installFakeGoogle();
    service = require('../../../services/backupRestoreService');
    job = require('../../../jobs/systemBackup');
    opsAlert = require('../../../services/opsAlert');
    ({ opsNotice } = require('../../../services/notify/opsNotice'));
  });
  after(async () => {
    opsAlert.setSender(null);
    delete process.env.BACKUP_RECOVERY_KEY;
    google.restore();
    clock.restore();
    await stopMongo({ drop: true });
  });
  beforeEach(async () => {
    clock.setTime(at('10:00'));
    await clearDatabase();
    process.env.BACKUP_RECOVERY_KEY = KEY;
    google.drive = true; google.mail = true; google.uploads = 0; google.mails.length = 0; google.files.clear();
    opsAlert.setSender(opsNotice);
    job.reset();
    await setting('driveSync', { enabled: true, syncSystemBackups: true });
    sudo = await mintAuthSession('sudo', { passwordHash: await bcrypt.hash(OWN_PASSWORD, 4), extra: { email: 'sudo@college.test', mustChangePassword: false } });
    await factories.createDepartment({ code: 'CSE' });
  });
  const backup = (type = 'manual') => service.createFullBackup({ user: { name: 'Sudo' }, ip: '127.0.0.1', type, kind: type === 'safety' ? 'Safety' : 'Manual' });
  const onlyRecord = async () => { const r = await M.BackupRecord.find().lean(); assert.equal(r.length, 1); return r[0]; };

  it('Drive refuses the file: failed, with the reason', async () => {
    google.drive = false;
    const r = await backup();
    assert.equal(r.status, 'failed');
    const rec = await onlyRecord();
    assert.equal(rec.status, 'failed');
    assert.match(rec.error, /Drive/);
    assert.equal(google.mails.length, 0, 'no email may say the backup was uploaded');
  });

  it('email is down: completed, and it opens without the emailed password', async () => {
    google.mail = false;
    const r = await backup();
    assert.equal(r.status, 'completed');
    const rec = await onlyRecord();
    assert.equal(rec.recoverable, true);
    const tested = await service.runRestoreTest({ backupId: r.backupId, user: { name: 'Sudo' } });
    assert.equal(tested.ok, true);
    const opened = await require('../../../services/restoreSession')._openArchive(google.files.get(rec.driveFileId), '');
    assert.ok(opened);
    assert.doesNotMatch(google.files.get(rec.driveFileId).toString('latin1'), new RegExp(r.backupPassword));
  });

  it('email is down and there is no recovery key: failed, because nobody has the password', async () => {
    delete process.env.BACKUP_RECOVERY_KEY;
    google.mail = false;
    assert.equal((await backup()).status, 'failed');
    assert.match((await onlyRecord()).error, /password/i);
    google.mail = true;
    clock.advance(1000);
    assert.equal((await backup()).status, 'completed');
  });

  it('a different recovery key, or a wrong typed password, does not open it', async () => {
    const r = await backup();
    await assert.rejects(service.runRestoreTest({ backupId: r.backupId, backupPassword: 'WRONG', user: {} }), { needsKey: true });
    assert.equal((await service.runRestoreTest({ backupId: r.backupId, backupPassword: r.backupPassword, user: {} })).ok, true);
    process.env.BACKUP_RECOVERY_KEY = `${KEY}-other`;
    await assert.rejects(service.runRestoreTest({ backupId: r.backupId, user: {} }), { needsKey: true });
  });

  it('the night backup still runs when the server was down at 02:00, once a day', async () => {
    clock.setTime(at('01:59'));
    await job.tick();
    assert.equal(await M.BackupRecord.countDocuments(), 0);
    clock.setTime(at('02:37'));
    await job.tick();
    assert.equal((await onlyRecord()).status, 'completed');
    job.reset(); // a restart
    clock.setTime(at('03:30'));
    await job.tick();
    await onlyRecord();
  });

  it('a failed night backup is tried 3 more times, 15 minutes apart, then the Sudo Admin is told once', async () => {
    google.drive = false;
    clock.setTime(at('02:00'));
    for (let m = 0; m < 120; m += 5) {
      if (m === 20) job.reset(); // a restart does not start the count again
      await job.tick();
      clock.advance(5 * 60 * 1000);
    }
    const tries = await M.BackupRecord.find().sort({ createdAt: 1 }).lean();
    assert.deepEqual(tries.map(t => t.status), ['failed', 'failed', 'failed', 'failed']);
    assert.deepEqual(tries.slice(1).map((t, i) => (t.createdAt - tries[i].createdAt) / 60000), [15, 15, 15]);
    const alerts = await M.Inbox.find({ body: /backup/i }).lean();
    assert.equal(alerts.length, 1);
    assert.equal(String(alerts[0].recipientId), String(sudo.user._id));
  });

  it('with backups to Drive switched off, it tells the Sudo Admin instead of retrying', async () => {
    await setting('driveSync', { enabled: true, syncSystemBackups: false });
    clock.setTime(at('02:00'));
    for (let m = 0; m < 60; m += 5) { await job.tick(); clock.advance(5 * 60 * 1000); }
    assert.equal((await onlyRecord()).status, 'failed');
    assert.equal(await M.Inbox.countDocuments({ body: /backup/i }), 1);
  });

  it('a night backup that dies half way leaves a failed try behind', async (t) => {
    const registry = require('../../../services/backupRegistry');
    let during;
    t.mock.method(registry, 'backedUp', () => { throw new Error('out of memory'); });
    clock.setTime(at('02:00'));
    const create = M.BackupRecord.create.bind(M.BackupRecord);
    t.mock.method(M.BackupRecord, 'create', async doc => { during = doc.status; return create(doc); });
    await job.tick();
    assert.equal(during, 'failed', 'written before the work starts, so a crash is counted');
    assert.match((await onlyRecord()).error, /out of memory/);
  });

  describe('permanent delete', () => {
    const remove = (body, url = '/api/system/delete-adder') => request(getApp()).post(url).set(sudo.authHeader).send(body);
    const deleteDepartments = () => remove({ collections: ['departments'], password: OWN_PASSWORD });
    beforeEach(() => {
      require('../../../config').DELETE_DATA_PASSWORD = 'Synthetic-Delete-1';
      process.env.DISABLE_RATE_LIMIT_IN_TEST = 'true';
    });
    after(() => { delete process.env.DISABLE_RATE_LIMIT_IN_TEST; });

    it('refuses the shared delete password: it takes the own password now', async () => {
      const password = 'Synthetic-Delete-1';
      assert.equal((await remove({ collections: ['departments'], password })).status, 403);
      assert.equal((await remove({ action: 'clearall', typedPhrase: 'CLEAR DATABASE', password }, '/api/system/cleanup/execute')).status, 403);
      assert.equal(await M.Department.countDocuments(), 1);
    });

    it('deletes nothing when its safety backup fails', async () => {
      google.drive = false;
      const res = await deleteDepartments();
      assert.equal(res.status, 409, JSON.stringify(res.body));
      assert.match(res.body.error, /nothing was deleted/i);
      assert.equal(await M.Department.countDocuments(), 1);
      assert.equal(await M.UndoLog.countDocuments(), 0);
    });

    it('goes ahead after a stored backup', async () => {
      const res = await deleteDepartments();
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(await M.Department.countDocuments(), 0);
      assert.equal((await onlyRecord()).type, 'safety');
    });

    it('clearing the database does not trust a "verified" record without a file', async () => {
      await M.BackupRecord.create({ backupId: 'EAMS_BK_OLD', status: 'completed', verifiedAt: new Date(), type: 'safety', kind: 'Safety' });
      const body = { action: 'clearall', password: OWN_PASSWORD, typedPhrase: 'CLEAR DATABASE' };
      const refused = await remove(body, '/api/system/cleanup/execute');
      assert.equal(refused.status, 409, JSON.stringify(refused.body));
      assert.equal(await M.Department.countDocuments(), 1);

      google.drive = false;
      const failedSafety = await remove({}, '/api/system/cleanup/safety-backup');
      assert.equal(failedSafety.status, 502, JSON.stringify(failedSafety.body));
      google.drive = true;
      clock.advance(1000);
      assert.equal((await remove({}, '/api/system/cleanup/safety-backup')).status, 200);
      assert.equal((await remove(body, '/api/system/cleanup/execute')).status, 200);
      assert.equal(await M.Department.countDocuments(), 0);
    });

    it('a failed backup reaches the screen, and old records without a file are shown as failed', async () => {
      google.drive = false;
      await M.BackupRecord.create({ backupId: 'EAMS_BK_OLD', status: 'completed', verifiedAt: new Date(), type: 'scheduled', kind: 'Scheduled' });
      const { body } = await remove({ type: 'manual' }, '/api/system/backup/run');
      let progress;
      for (let i = 0; i < 100; i++) {
        progress = (await request(getApp()).get(`/api/system/backup/progress/${body.jobId}`).set(sudo.authHeader)).body;
        if (progress.status !== 'running') break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.equal(progress.status, 'failed');
      assert.equal(progress.error, undefined, 'the screen treats an "error" field as a failed request and would wait for ever');
      assert.match(progress.data.error, /Drive/);
      const list = (await request(getApp()).get('/api/system/backups/records').set(sudo.authHeader)).body.data.records;
      assert.deepEqual(list.map(r => r.status), ['failed', 'failed']);
    });
  });
});
