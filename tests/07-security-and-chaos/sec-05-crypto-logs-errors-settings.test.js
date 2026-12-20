'use strict';

/**
 * Ring 7 · Security Suite 05 · Crypto Integrity, Error Information-Leak Guards, Settings Cache & Mail Kill-Switch
 * Ports legacy IV1-T4 (errorHandler + err.message leak scan), mail-drive-gates, and settings-schema enforcement.
 */

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const express = require('express');
const supertest = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');
const { createSettingsCacheSpy } = require('../_infra/spies');
const { encryptLog, decryptLog } = require('../../utils/logCrypto');
const { encryptQrPayload, decryptQrPayload } = require('../../utils/qrCrypto');
const bulkSecret = require('../../services/bulk/secret');
const errorHandler = require('../../middleware/errorHandler');
const { getSetting, getSettingsVersion, invalidateSettingsCache } = require('../../utils/settingsCache');
const mailer = require('../../utils/mailer');
const googleMailer = require('../../utils/googleMailer');
const bulkMail = require('../../services/bulk/mail');
const notifyDeliver = require('../../services/notify/deliver');
const M = require('../../models');

const ROOT = path.resolve(__dirname, '../..');

describe('Ring 7 · SEC-05 · Crypto, Error Leaks, Settings Enforcement & Mail Kill-Switch', () => {
  let app;
  let sudo;

  before(async () => {
    await startMongo({ replicaSet: true });
    await clearDatabase();
    app = getApp();
    sudo = await mintAuthSession('sudo');
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('AES-256-GCM crypto primitives (logCrypto, qrCrypto, bulk/secret) reject bit-flip tampering', () => {
    const logEnc = encryptLog({ action: 'SEC_TEST', trackId: 'TR-1' });
    assert.deepEqual(decryptLog(logEnc), { action: 'SEC_TEST', trackId: 'TR-1' });
    const badLog = logEnc.slice(0, -1) + (logEnc.endsWith('0') ? '1' : '0');
    let logFailed = false;
    try {
      const out = decryptLog(badLog);
      if (!out || out === badLog || (typeof out === 'object' && out.action !== 'SEC_TEST')) logFailed = true;
    } catch { logFailed = true; }
    assert.equal(logFailed, true, 'Tampered log ciphertext must fail auth tag and never return plaintext');

    const qrEnc = encryptQrPayload('sess:win:123');
    assert.equal(decryptQrPayload(qrEnc), 'sess:win:123');
    assert.equal(decryptQrPayload(qrEnc.slice(0, -1) + (qrEnc.endsWith('0') ? '1' : '0')), '');

    const b1 = bulkSecret.seal('Temp#Pass123!');
    const b2 = bulkSecret.seal('Temp#Pass123!');
    assert.notEqual(b1, b2, 'bulk/secret must use fresh random IV');
    assert.equal(bulkSecret.open(b1), 'Temp#Pass123!');
    assert.throws(() => bulkSecret.open(b1.slice(0, -2) + 'ZZ'));
  });

  it('IV1-T4: production errorHandler hides Mongoose CastError details and stack traces', async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const mini = express();
      mini.get('/bad/:id', (_req, _res, next) => {
        const err = new Error('Cast to ObjectId failed for value "bad" at path "_id" for model "Student"');
        err.name = 'CastError';
        err.path = '_id';
        next(err);
      });
      mini.use(errorHandler);

      const res = await supertest(mini).get('/bad/bad');
      assert.equal(res.status, 400);
      assert.equal(res.body.error, 'Invalid identifier format for _id');
      assert.equal(res.body.details, undefined);
      assert.equal(res.body.stack, undefined);
      assert.equal(JSON.stringify(res.body).includes('Cast to ObjectId failed'), false);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it('IV1-T4: static scan confirms zero raw err.message responses in routes/', () => {
    const routesDir = path.join(ROOT, 'routes');
    const offenders = [];
    function walk(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.js')) {
          const lines = fs.readFileSync(p, 'utf8').split('\n');
          lines.forEach((ln, idx) => {
            if (/err\??\.message/.test(ln) && /json\(|send\(/.test(ln) && !/err\.expose\s*===\s*true/.test(ln)) {
              offenders.push(`${path.relative(routesDir, p).split(path.sep).join('/')}:${idx + 1}`);
            }
          });
        }
      }
    }
    walk(routesDir);
    assert.deepStrictEqual(offenders, [], `Routes leaking raw err.message:\n${offenders.join('\n')}`);
  });

  it('mailer.enabled=false blocks ALL mailers including force:true, googleMailer, bulk & locked notices', async () => {
    await M.Settings.updateOne(
      { key: 'mailer' },
      { $set: { key: 'mailer', card: 'Mailer', value: { enabled: false, provider: 'gmail_api', notifyWelcomeCredentials: true, notifySudoOnBackup: true } } },
      { upsert: true }
    );
    await M.Settings.updateOne(
      { key: 'models' },
      { $set: { key: 'models', card: 'Models', value: { bulkMailCredentials: true } } },
      { upsert: true }
    );
    invalidateSettingsCache();

    const r1 = await mailer.sendGenericMail({ to: 'a@b.test', subject: 'Hi', text: 'Test', force: true });
    assert.equal(r1.sent, false);
    assert.equal(r1.disabled, true);

    const r2 = await mailer.sendWelcomeCredentialsMail({ to: 'a@b.test', fullName: 'A', username: 'a', password: 'p', force: true });
    assert.equal(r2.sent, false);
    assert.equal(r2.disabled, true);

    const r3 = await googleMailer.sendBackupNotificationMail({
      to: 'a@b.test', recipientName: 'Admin', backupId: 'BK1', createdAt: new Date().toISOString(),
      totalDocs: 1, collectionsSummary: {}, driveUrl: '', requesterInfo: {}, deviceInfo: {},
    });
    assert.equal(r3.sent, false);
    assert.equal(r3.disabled, true);

    const r4 = await notifyDeliver.deliver({ locked: true, category: 'sec' }, 'Alert', [{ id: '1', model: 'Teacher' }]);
    assert.equal(r4, 0);

    const r5 = await bulkMail.sendRowsAsync('000000000000000000000001', [1]);
    assert.equal(r5.sent, 0);
    assert.equal(r5.disabled, true);
  });

  it('PUT /api/settings/:key refuses bad types, out-of-range, unknown fields/domains & triggers invalidateSettingsCache', async () => {
    assert.equal((await supertest(app).put('/api/settings/security').set(sudo.authHeader).send({ maxLoginAttempts: 'abc' })).status, 400);
    assert.equal((await supertest(app).put('/api/settings/security').set(sudo.authHeader).send({ maxLoginAttempts: 999 })).status, 400);
    assert.equal((await supertest(app).put('/api/settings/security').set(sudo.authHeader).send({ bogusInjectedField: true })).status, 400);
    assert.equal((await supertest(app).put('/api/settings/notARealDomain').set(sudo.authHeader).send({ foo: 'bar' })).status, 400);

    const versionBefore = getSettingsVersion();
    const ok = await supertest(app).put('/api/settings/security').set(sudo.authHeader).send({ maxLoginAttempts: 6, sessionTimeoutMins: 30 });
    assert.equal(ok.status, 200);
    const versionAfter = getSettingsVersion();
    assert.ok(versionAfter > versionBefore, `Expected settingsCache version to increment (${versionBefore} -> ${versionAfter})`);
    const fresh = await getSetting('security');
    assert.equal(fresh.maxLoginAttempts, 6, 'Live getSetting("security") must reflect new value immediately after PUT');
  });
});
