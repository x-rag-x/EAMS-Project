/**
 * tests/archive/a05.test.js
 * Cards A0.4 and A0.5: step-up (password + emailed code) and who may reach /api/archive at all.
 * No database.
 */
'use strict';

process.env.NODE_ENV = 'test';
process.env.DISABLE_RATE_LIMIT_IN_TEST = 'true';

const assert = require('assert');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const bcrypt = require('@node-rs/bcrypt');
const { suite } = require('../helpers/harness');
const { fakeModel } = require('../helpers/fakeModel');
const logUtil = require('../../utils/logAction');
logUtil.logAction = async () => {};
const M = require('../../models');
const mailer = require('../../utils/mailer');
let mails = [];
mailer.sendGenericMail = async m => { mails.push(m); return { sent: true }; };

const t = suite('Archive step-up and access (A0.4, A0.5)');
const oid = () => new mongoose.Types.ObjectId();
const SUDO = oid();
const codeFromMail = () => /\b(\d{6})\b/.exec(mails[mails.length - 1].text)[1];
const me = extra => Object.assign({ id: String(SUDO), sessionId: 'S1', trackId: 'T-S', email: 'sudo@college.edu', name: 'Janani' }, extra);

let codes;
async function reset() {
  mails = [];
  codes = fakeModel(M.StepUpCode);
  fakeModel(M.Password);
  fakeModel(M.Teacher, [{ _id: SUDO, trackId: 'T-S', password: await bcrypt.hash('Correct-Pass1', 4) }]);
  fakeModel(M.Settings);
}
const stepUp = () => require('../../services/archive/stepUp');
const refused = (status, code) => err => err.status === status && err.code === code;

async function verified(user = me(), purpose = 'run') {
  await stepUp().start(user, purpose);
  return (await stepUp().verify(user, purpose, 'Correct-Pass1', codeFromMail())).stepUpId;
}

t.test('A0.4 the code goes by email, is stored only as a hash and works once', async () => {
  await reset();
  const started = await stepUp().start(me(), 'run');
  assert.strictEqual(started.sentTo, 's••••@college.edu');
  const code = codeFromMail();
  assert.ok(!JSON.stringify(codes).includes(code));
  const { stepUpId } = await stepUp().verify(me(), 'run', 'Correct-Pass1', code);
  await stepUp().consume(me(), stepUpId, 'run');
  await assert.rejects(() => stepUp().consume(me(), stepUpId, 'run'), refused(403, 'STEP_UP_REQUIRED'));
  await assert.rejects(() => stepUp().verify(me(), 'run', 'Correct-Pass1', code), refused(400, 'NO_CODE'));
});

t.test('A0.4 another session or purpose cannot use it', async () => {
  await reset();
  const id = await verified();
  await assert.rejects(() => stepUp().consume(me({ sessionId: 'S2' }), id, 'run'), refused(403, 'STEP_UP_REQUIRED'));
  await assert.rejects(() => stepUp().consume(me({ id: String(oid()) }), id, 'run'), refused(403, 'STEP_UP_REQUIRED'));
  await assert.rejects(() => stepUp().consume(me(), id, 'unlock'), refused(403, 'STEP_UP_REQUIRED'));
  await stepUp().consume(me(), id, 'run');
});

t.test('A0.4 wrong password or code counts as an attempt; the 6th is locked', async () => {
  await reset();
  await stepUp().start(me(), 'run');
  const code = codeFromMail();
  await assert.rejects(() => stepUp().verify(me(), 'run', 'wrong', code), refused(403, 'WRONG_DETAILS'));
  for (let i = 0; i < 4; i++) await assert.rejects(() => stepUp().verify(me(), 'run', 'Correct-Pass1', '000000'), refused(403, 'WRONG_DETAILS'));
  await assert.rejects(() => stepUp().verify(me(), 'run', 'Correct-Pass1', code), refused(423, 'LOCKED'));
});

t.test('A0.4 an old code expires, and only three can be asked for in 15 minutes', async () => {
  await reset();
  await stepUp().start(me(), 'run');
  codes[0].expiresAt = new Date(Date.now() - 1000);
  await assert.rejects(() => stepUp().verify(me(), 'run', 'Correct-Pass1', codeFromMail()), refused(400, 'NO_CODE'));
  await stepUp().start(me(), 'run');
  await stepUp().start(me(), 'run');
  await assert.rejects(() => stepUp().start(me(), 'run'), refused(429, 'TOO_MANY'));
});

const app = express();
app.set('query parser', 'simple');
app.use(express.json());
const grant = { page: 'control', module: '*', allowedTabs: ['*'], actions: ['view', 'create', 'edit', 'delete', 'export'] };
app.use((req, res, next) => {
  const who = req.headers['x-who'];
  req.user = { _id: String(SUDO), trackId: 'T-S', role: who === 'student' ? 'student' : 'teacher', name: who, email: 'x@y.z', sessionId: 'S1', isSudoAdmin: who === 'sudo' };
  req.access = who === 'controlAdmin' ? { pages: { control: grant } } : { pages: {} };
  next();
});
app.use('/api/archive', require('../../routes/archive.routes'));
const get = (who, url) => request(app).get('/api/archive' + url).set('x-who', who);

t.test('A-S1 only a Sudo Admin reaches the archive; everyone else sees nothing there', async () => {
  await reset();
  for (const who of ['controlAdmin', 'teacher', 'student']) {
    for (const url of ['/status', '/', '/batches']) await get(who, url).expect(404);
    await request(app).post('/api/archive/step-up/start').set('x-who', who).send({ purpose: 'run' }).expect(404);
  }
  await get('sudo', '/status').expect(200);
});

t.test('A0.5 status names what is missing and says the module is off by default', async () => {
  await reset();
  for (const name of ['ARCHIVE_MASTER_KEY', 'ARCHIVE_INDEX_KEY', 'GDRIVE_ARCHIVE_FOLDER_ID']) delete process.env[name];
  const data = (await get('sudo', '/status').expect(200)).body.data;
  assert.strictEqual(data.ready, false);
  assert.strictEqual(data.moduleOn, false);
  assert.ok(data.missing.includes('ARCHIVE_MASTER_KEY') && data.missing.includes('GDRIVE_ARCHIVE_FOLDER_ID'));
  await get('sudo', '/batches').expect(403);
});

t.run().then(() => process.exit(process.exitCode || 0));
