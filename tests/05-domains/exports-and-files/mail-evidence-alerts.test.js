'use strict';

// Email that did not leave, evidence files that were not kept, alerts for Sudo Admins, and links in emails.
// Launch fixes 4 and 6 (2026-12-24).

require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { installFakeGoogle } = require('../../_infra/fakes/fakeGoogle');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const { invalidateSettingsCache } = require('../../../utils/settingsCache');
const M = require('../../../models');

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
const TO = 'person@college.test';
const setting = async (key, value) => {
  await M.Settings.collection.updateOne({ key }, { $set: { key, value } }, { upsert: true });
  invalidateSettingsCache();
};

describe('Mail, evidence and alerts', () => {
  let google, mailer;
  before(async () => {
    await startMongo({ replicaSet: true });
    google = installFakeGoogle();
    mailer = require('../../../utils/mailer');
  });
  after(async () => { google.restore(); await stopMongo({ drop: true }); });
  beforeEach(async () => {
    await clearDatabase();
    invalidateSettingsCache();
    google.drive = true; google.mail = true; google.mails.length = 0; google.files.clear();
  });

  it('says "not sent" when no email left the server', async () => {
    google.mail = false;
    const plain = await mailer.sendGenericMail({ to: TO, subject: 'Hello', text: 'Hi' });
    const welcome = await mailer.sendWelcomeCredentialsMail({ to: TO, fullName: 'A', username: 'a', password: 'x' });
    const exportKey = await require('../../../utils/googleMailer').sendExportPasswordMail({ to: TO, dataset: 'students', format: 'csv', rowCount: 1, exportPassword: 'x' });
    for (const r of [plain, welcome, exportKey]) {
      assert.equal(r.sent, false);
      assert.ok(r.error);
    }
  });

  it('an archive code that was not emailed is reported, not shown as sent', async () => {
    google.mail = false;
    const { start } = require('../../../services/archive/stepUp');
    const sudo = await mintAuthSession('sudo');
    await assert.rejects(start({ id: sudo.user._id, email: TO, sessionId: 's1' }, 'run'), { code: 'MAIL_FAILED' });
  });

  it('a backup email goes out by SMTP when Gmail refuses', async (t) => {
    google.mail = false;
    const sent = [];
    t.mock.method(nodemailer, 'createTransport', () => ({ sendMail: async m => { sent.push(m); return { messageId: 'smtp-1' }; } }));
    await setting('mailer', { enabled: true, provider: 'gmail_api', smtpHost: 'smtp.college.test', smtpUser: 'u', smtpPass: 'synthetic' });
    const r = await require('../../../utils/googleMailer').sendBackupNotificationMail({ to: TO, backupId: 'EAMS_BK_1', createdAt: '', totalDocs: 1, collectionsSummary: {}, driveUrl: 'https://drive.google.com/x', backupPassword: 'ONE-TIME', requesterInfo: {}, deviceInfo: {} });
    assert.equal(r.sent, true);
    assert.equal(r.provider, 'smtp');
    assert.equal(sent.length, 1);
    assert.match(sent[0].html, /ONE-TIME/);
  });

  it('evidence that Drive refuses is not recorded, and the person is told', async () => {
    const student = await mintAuthSession('student', { extra: { mustChangePassword: false, isDefaultPassword: false } });
    const send = () => request(getApp()).post('/api/files').set(student.authHeader).attach('file', PDF, { filename: 'proof.pdf', contentType: 'application/pdf' });
    google.drive = false;
    const refused = await send();
    assert.equal(refused.status, 503, JSON.stringify(refused.body));
    assert.match(refused.body.error, /not saved/i);
    assert.equal(await M.ActivityEvidence.countDocuments(), 0);

    await setting('driveSync', { enabled: false });
    const off = await send();
    assert.equal(off.status, 403);
    assert.equal(off.body.code, 'DRIVE_SYNC_DISABLED');
    assert.equal(await M.ActivityEvidence.countDocuments(), 0);
  });

  it('evidence kept in Drive can be opened again', async () => {
    const student = await mintAuthSession('student', { extra: { mustChangePassword: false, isDefaultPassword: false } });
    const up = await request(getApp()).post('/api/files').set(student.authHeader).attach('file', PDF, { filename: 'proof.pdf', contentType: 'application/pdf' });
    assert.equal(up.status, 201, JSON.stringify(up.body));
    const { stream } = await require('../../../utils/driveStore').getFileStream(up.body.file.driveFileId);
    const parts = [];
    for await (const chunk of stream) parts.push(chunk);
    assert.ok(Buffer.concat(parts).equals(PDF));
  });

  it('on-duty evidence that Drive refuses is not left in a server folder', async () => {
    google.drive = false;
    const { uploadODEvidence } = require('../../../utils/googleDrive');
    const r = await uploadODEvidence({ buffer: PDF, originalName: 'a.pdf', mimeType: 'application/pdf', dept: 'ZZTEST', className: 'C', studentTrackId: 'S', odTrackId: 'O' });
    assert.equal(r.success, false);
    assert.equal(r.status, 503);
    assert.equal(fs.existsSync(path.resolve(__dirname, '../../../storage/od-evidence/ZZTEST')), false);
  });

  it('Sudo Admins get one alert a day for a problem', async () => {
    const opsAlert = require('../../../services/opsAlert');
    const { opsNotice } = require('../../../services/notify/opsNotice');
    opsAlert.setSender(opsNotice);
    try {
      const sudo = await mintAuthSession('sudo');
      await mintAuthSession('teacher');
      await opsAlert.raise('email', 'Muster could not send email.');
      opsAlert.setSender(opsNotice); // forgets the last try, as a restart does
      await opsAlert.raise('email', 'Muster could not send email.');
      await opsAlert.raise('drive', 'Google Drive refused a file.');
      const rows = await M.Inbox.find({}).lean();
      assert.equal(rows.length, 2);
      assert.deepEqual([...new Set(rows.map(r => String(r.recipientId)))], [String(sudo.user._id)]);
    } finally { opsAlert.setSender(null); }
  });
});

describe('Links in emails', () => {
  const KEYS = ['NODE_ENV', 'PRODUCTION_DOMAIN', 'CORS_ORIGIN', 'RAILWAY_PUBLIC_DOMAIN'];
  let saved;
  beforeEach(() => { saved = KEYS.map(k => process.env[k]); KEYS.slice(1).forEach(k => delete process.env[k]); });
  afterEach(() => KEYS.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; }));

  it('use the live address, and never localhost in production', () => {
    const { link } = require('../../../services/mail/formats');
    process.env.NODE_ENV = 'production';
    assert.doesNotMatch(link('/signin'), /localhost/);
    process.env.CORS_ORIGIN = 'http://localhost:5500,https://muster.college.test/';
    assert.equal(link('/signin'), 'https://muster.college.test/signin');
    process.env.RAILWAY_PUBLIC_DOMAIN = 'muster.up.railway.app';
    process.env.CORS_ORIGIN = '';
    assert.equal(link('/signin'), 'https://muster.up.railway.app/signin');
    process.env.PRODUCTION_DOMAIN = 'eams.college.test';
    assert.equal(link('/signin'), 'https://eams.college.test/signin');
  });
});
