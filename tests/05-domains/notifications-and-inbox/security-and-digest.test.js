'use strict';

/** Security notices are raised and never change the sign-in reply; the digest goes out once a day. */
require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('@node-rs/bcrypt');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');

const PASSWORD = 'Correct@Horse9';

describe('Ring 5 · Notifications · security notices and digest', () => {
  let M, app, mailer, hash, sent;
  const real = {};

  before(async () => {
    await startMongo({ replicaSet: true });
    M = require('../../../models');
    app = getApp();
    mailer = require('../../../utils/mailer');
    hash = await bcrypt.hash(PASSWORD, 4);
  });
  after(() => stopMongo({ drop: true }));
  beforeEach(async () => {
    await clearDatabase();
    sent = [];
    Object.assign(real, { send: mailer.sendGenericMail, cfg: mailer.getMailerConfig });
    mailer.sendGenericMail = async mail => { sent.push(mail); return { sent: true }; };
    mailer.getMailerConfig = async () => ({ enabled: true, provider: 'gmail' });
  });
  afterEach(() => { mailer.sendGenericMail = real.send; mailer.getMailerConfig = real.cfg; });

  const rowsOf = who => M.Inbox.find({ recipientId: who.user._id }).sort({ createdAt: -1 }).lean();
  const eventually = async (read, ok) => {
    for (let i = 0; i < 60; i++) {
      const value = await read();
      if (ok(value)) return value;
      await new Promise(r => setTimeout(r, 50));
    }
    return read();
  };
  const person = async () => {
    const who = await mintAuthSession('teacher', { passwordHash: hash, extra: { mustChangePassword: false } });
    await M.Password.create({ trackId: who.trackId, username: who.username, role: 'teacher', hash, mustChangePassword: false, passwordHistory: [] });
    return who;
  };
  const login = (who, password, installId) => request(app).post('/api/auth/login')
    .send({ identifier: who.username, password, device: { installId, deviceName: 'Chrome on Windows' }, location: { latitude: 11.04, longitude: 77.07, accuracy: 20, source: 'gps' } });

  it('warns the owner after too many wrong passwords, once, and the reply gives nothing away', async () => {
    const who = await person();
    const replies = [];
    for (let i = 0; i < 4; i++) replies.push(await login(who, 'Wrong@Pass1', 'a'));
    assert.ok(replies.slice(0, 3).every(r => r.status === 401 && r.body.error === 'Invalid credentials'), JSON.stringify(replies.map(r => r.body)));
    const rows = await eventually(() => rowsOf(who), r => r.length > 0);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].title, 'Failed sign-in attempts on your account');
    assert.match(rows[0].body, /3 wrong passwords/);
  });

  it('reports a sign-in from a new browser once, and not the first ever sign-in', async () => {
    const who = await person();
    const first = await login(who, PASSWORD, 'browser-a');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    await eventually(() => M.LoginHistory.findOne({ trackId: who.trackId }).lean(), d => (d && d.history || []).length > 0);
    assert.equal((await rowsOf(who)).length, 0);
    assert.equal((await login(who, PASSWORD, 'browser-b')).status, 200);
    const rows = await eventually(() => rowsOf(who), r => r.length > 0);
    assert.equal(rows[0].title, 'New sign-in to your account');
    assert.match(rows[0].body, /Chrome on Windows/);
    const mails = await eventually(async () => sent, s => s.length > 0);
    assert.equal(mails[0].subject, 'Muster: New sign-in to your account');
    assert.doesNotMatch(mails[0].text, /Chrome/, 'the email never carries the body');
  });

  it('a password reset by an administrator tells the owner', async () => {
    const who = await person();
    const { passwordChanged } = require('../../../services/notify/security');
    await passwordChanged({ trackId: who.trackId, role: 'teacher' }, { byAdmin: true });
    assert.match((await rowsOf(who))[0].body, /An administrator reset it/);
    await eventually(async () => sent, s => s.length > 0);
    sent.length = 0;
    await passwordChanged({ trackId: who.trackId, role: 'teacher' }, { emailed: true });
    await new Promise(r => setTimeout(r, 100));
    assert.equal(sent.length, 0, 'no second email when the module sent its own');
  });

  describe('daily digest', () => {
    const { runDigest } = require('../../../services/notify/digest');
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const at = hhmm => new Date(`${today}T${hhmm}:00+05:30`);
    const add = (who, title, extra) => M.Inbox.collection.insertOne({
      eventId: new (require('mongoose').Types.ObjectId)(), recipientId: who.user._id, recipientModel: 'Teacher', category: 'leave',
      title, body: 'private detail', state: 'unread', needsAction: false, actionDone: { action: '', at: null, result: '' }, createdAt: at('12:00'), ...extra
    });
    const want = (who, extra) => M.NotificationPref.create({ userId: who.user._id, userModel: 'Teacher', digest: 'daily', ...extra });

    it('sends one email a day, with titles and never the text', async () => {
      const who = await person();
      await want(who);
      await add(who, 'Sara requested leave', { needsAction: true });
      assert.equal(await runDigest(at('17:30')), 0, 'too early');
      assert.equal(await runDigest(at('18:05')), 1);
      assert.equal(await runDigest(at('18:20')), 0, 'already sent today');
      assert.equal(sent.length, 1);
      assert.equal(sent[0].subject, 'Muster: 1 new notice today');
      assert.match(sent[0].text, /Sara requested leave/);
      assert.match(sent[0].text, /1 is waiting for your answer/);
      assert.doesNotMatch(sent[0].text, /private detail/);
    });

    it('sends nothing when nothing is new, when it is off, or at midnight', async () => {
      const [quietDay, off, night] = [await person(), await person(), await person()];
      await want(quietDay);
      await add(quietDay, 'Old', { createdAt: new Date(at('12:00').getTime() - 3 * 86400000) });
      await want(off, { digest: 'off' });
      await add(off, 'New');
      assert.equal(await runDigest(at('18:05')), 0);
      await want(night);
      await add(night, 'New', { createdAt: new Date(at('00:05').getTime() - 3600000) });
      assert.equal(await runDigest(at('00:05')), 0);
      assert.equal(sent.length, 0);
    });

    it('waits for quiet hours to end', async () => {
      const who = await person();
      await want(who, { quietHours: { on: true, from: '17:00', to: '20:00' } });
      await add(who, 'New');
      assert.equal(await runDigest(at('18:05')), 0);
      assert.equal(await runDigest(at('20:05')), 1);
    });
  });
});
