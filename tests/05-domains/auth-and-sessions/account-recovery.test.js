'use strict';

/** v3.11 plans 3 and 4: forgot password, quick sign-in block, recent sign-ins, unknown login, sign-in security tab. */
require('../../_infra/bootstrap');
process.env.DISABLE_RATE_LIMIT_IN_TEST = 'true';
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('@node-rs/bcrypt');
const { startMongo, stopMongo } = require('../../_infra/mongo');
const mailer = require('../../../utils/mailer');

const mails = [];
mailer.sendGenericMail = async mail => { mails.push(mail); return { sent: true }; };

const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const M = require('../../../models');
const pace = require('../../../services/security/loginPace');

const OLD = 'Old#Pass2026';
const NEW = 'Fresh#Pass2026';
const place = { latitude: 9.45, longitude: 77.8, accuracy: 20, ageMs: 10 };

describe('v3.11 account recovery and sign-in security', () => {
  let app, hash;
  const post = (url, body) => request(app).post(`/api/auth/${url}`).send(body);
  const person = async (preset = 'teacher', opts = {}) => {
    const s = await mintAuthSession(preset, { passwordHash: hash, extra: { mustChangePassword: false }, ...opts });
    await M.Password.updateOne({ trackId: s.trackId }, { $setOnInsert: { trackId: s.trackId, username: s.user.username, role: s.user.role || 'teacher', hash } }, { upsert: true }).catch(() => {});
    await M.LoginSession.deleteMany({ trackId: s.trackId, sessionId: { $ne: s.sessionId } });
    return s;
  };
  const codeFrom = mail => mail.text.match(/\b(\d{6})\b/)[1];
  const ask = async s => {
    mails.length = 0;
    const res = await post('forgot/start', { username: s.user.username, email: s.user.email });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const mine = mails.find(m => String(m.to).includes(s.user.email)); // a late mail to someone else is not this code
    return { resetId: res.body.data.resetId, code: mine ? codeFrom(mine) : null };
  };
  const signIn = (s, password, installId = 'dev-aaaaaaaa1') => post('login', {
    username: s.user.username, password, location: place, device: { installId, deviceId: installId, deviceName: 'Chrome on Windows (Desktop)', browser: 'Chrome', os: 'Windows' }
  });
  const settle = () => new Promise(r => setTimeout(r, 250));

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    hash = await bcrypt.hash(OLD, 4);
  });
  after(async () => { await stopMongo({ drop: true }); });
  beforeEach(() => { mails.length = 0; });

  it('changes the password with the emailed code, ends sessions and lets the person sign in', async () => {
    const s = await person();
    const { resetId, code } = await ask(s);
    assert.equal(mails[0].to, s.user.email);
    const ok = await post('forgot/verify', { resetId, code });
    assert.equal(ok.status, 200);
    const done = await post('forgot/finish', { resetId, token: ok.body.data.token, newPassword: NEW });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal((await request(app).get('/api/auth/recent-logins').set(s.authHeader)).status, 401, 'old session must be over');
    const old = await signIn(s, OLD);
    assert.equal(old.status, 401);
    const fresh = await signIn(s, NEW);
    assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  });

  it('answers the same for unknown names and wrong emails, and sends nothing', async () => {
    const s = await person();
    const a = await post('forgot/start', { username: 'nobody_here', email: 'x@muster.test' });
    const b = await post('forgot/start', { username: s.user.username, email: 'wrong@muster.test' });
    const c = await post('forgot/start', { username: s.user.username, email: s.user.email });
    assert.deepEqual([a.status, b.status, c.status], [200, 200, 200]);
    assert.equal(a.body.message, c.body.message);
    assert.deepEqual(Object.keys(a.body.data).sort(), Object.keys(c.body.data).sort());
    assert.equal(a.body.data.resetId.length, c.body.data.resetId.length);
    assert.equal(mails.length, 1);
  });

  it('never stores the code and never returns it', async () => {
    const s = await person();
    const { resetId, code } = await ask(s);
    const row = await M.PasswordReset.findOne({ resetId }).select('+codeHash').lean();
    assert.ok(!JSON.stringify(row).includes(`"${code}"`));
    assert.notEqual(row.codeHash, code);
  });

  it('stops after 5 wrong codes, even with the right one afterwards', async () => {
    const s = await person();
    const { resetId, code } = await ask(s);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) assert.equal((await post('forgot/verify', { resetId, code: wrong })).status, 400);
    assert.equal((await post('forgot/verify', { resetId, code })).status, 400);
  });

  it('refuses an old code, a used token and a made-up token', async () => {
    const s = await person();
    const { resetId, code } = await ask(s);
    await M.PasswordReset.updateOne({ resetId }, { $set: { codeUntil: new Date(Date.now() - 1000) } });
    assert.equal((await post('forgot/verify', { resetId, code })).status, 400);

    const t = await person();
    const second = await ask(t);
    const { token } = (await post('forgot/verify', second)).body.data;
    assert.equal((await post('forgot/finish', { resetId: second.resetId, token: 'a'.repeat(64), newPassword: NEW })).status, 400);
    assert.equal((await post('forgot/finish', { resetId: second.resetId, token, newPassword: NEW })).status, 200);
    assert.equal((await post('forgot/finish', { resetId: second.resetId, token, newPassword: 'Other#Pass2026' })).status, 400);
  });

  it('keeps the password policy and refuses a recent password', async () => {
    const s = await person();
    const asked = await ask(s);
    const { token } = (await post('forgot/verify', asked)).body.data;
    assert.equal((await post('forgot/finish', { resetId: asked.resetId, token, newPassword: 'weak' })).status, 400);
    const reused = await post('forgot/finish', { resetId: asked.resetId, token, newPassword: OLD });
    assert.equal(reused.body.code, 'PASSWORD_REUSED');
    assert.equal((await post('forgot/finish', { resetId: asked.resetId, token, newPassword: NEW })).status, 200, 'a refused password must not use up the code');
  });

  it('sends one code a minute', async () => {
    const s = await person();
    await ask(s);
    await post('forgot/start', { username: s.user.username, email: s.user.email });
    assert.equal(mails.length, 1);
  });

  it('lifts a wrong-password lock but not one set by an administrator', async () => {
    const s = await person();
    const asked = await ask(s);
    const { token } = (await post('forgot/verify', asked)).body.data;
    await M.User.updateOne({ trackId: s.trackId }, { $set: { status: 'locked', lockedUntil: new Date(Date.now() + 9e5), failedLogins: 3 } });
    assert.equal((await post('forgot/finish', { resetId: asked.resetId, token, newPassword: NEW })).status, 200);
    assert.equal((await M.User.findOne({ trackId: s.trackId }).lean()).status, 'active');

    const locked = await person();
    await M.User.updateOne({ trackId: locked.trackId }, { $set: { status: 'locked' }, $unset: { lockedUntil: 1 } });
    assert.equal((await ask(locked)).code, null, 'an account locked by an administrator gets no code');
    assert.equal((await M.User.findOne({ trackId: locked.trackId }).lean()).status, 'locked');
  });

  it('refuses extra fields and objects in place of text', async () => {
    assert.equal((await post('forgot/start', { username: { $gt: '' }, email: 'a@b.co' })).status, 400);
    assert.equal((await post('forgot/start', { username: 'a', email: 'a@b.co', role: 'admin' })).status, 400);
  });

  it('blocks the sixth sign-in within 5 minutes for 15 minutes, and only that account', async () => {
    const s = await person();
    await M.LoginSession.deleteMany({ trackId: s.trackId });
    for (let i = 0; i < 5; i++) assert.equal((await signIn(s, OLD)).status, 200, `sign-in ${i + 1}`);
    const sixth = await signIn(s, OLD);
    assert.equal(sixth.status, 429);
    assert.equal(sixth.body.code, 'QUICK_LOGIN_BLOCKED');
    const block = await M.SecurityBlock.findOne({ identifier: s.user.username, reason: pace.REASON }).lean();
    const mins = (new Date(block.expiresAt) - new Date(block.blockedAt)) / 60000;
    assert.equal(mins, 15);
    const again = await signIn(s, OLD);
    assert.equal(again.status, 429);
    assert.match(again.body.error, /signed in and out too many times/i);
    const other = await person();
    assert.equal((await signIn(other, OLD, 'dev-bbbbbbbb2')).status, 200);
  });

  it('does not count sign-ins older than 5 minutes', async () => {
    const s = await person();
    await M.LoginSession.deleteMany({ trackId: s.trackId });
    for (let i = 0; i < 5; i++) await signIn(s, OLD);
    await M.LoginSession.collection.updateMany({ trackId: s.trackId }, { $set: { createdAt: new Date(Date.now() - 6 * 60000) } });
    assert.equal((await signIn(s, OLD)).status, 200);
  });

  it('shows at most 5 recent sign-ins, newest first', async () => {
    const s = await person('student');
    await M.LoginSession.deleteMany({ trackId: s.trackId });
    let last;
    for (let i = 0; i < 5; i++) last = await signIn(s, OLD);
    assert.equal(last.status, 200, JSON.stringify(last.body));
    const res = await request(app).get('/api/auth/recent-logins').set({ Authorization: `Bearer ${last.body.token}` });
    assert.equal(res.status, 200);
    assert.ok(res.body.data.length <= 5 && res.body.data.length > 0);
    assert.equal(res.body.data[0].current, true);
    assert.equal(res.body.data[0].device, 'Chrome on Windows (Desktop)');
  });

  it('unknown login: grievance, sessions ended, new password needed, only once', async () => {
    const s = await person();
    const mine = await signIn(s, OLD);
    const auth = { Authorization: `Bearer ${mine.body.token}` };
    await settle();
    const res = await request(app).post('/api/auth/report-unknown').set(auth).send({ sessionId: mine.body.sessionId });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const ticket = await M.Grievance.findOne({ ticketNo: res.body.data.ticketNo }).lean();
    assert.equal(ticket.category, 'security');
    assert.equal(ticket.priority, 'Urgent');
    assert.equal((await M.Teacher.findOne({ trackId: s.trackId }).lean()).mustChangePassword, true);
    assert.equal(await M.LoginSession.countDocuments({ trackId: s.trackId, active: true }), 0);
    assert.equal((await request(app).get('/api/auth/recent-logins').set(auth)).status, 401);
    const next = await signIn(s, OLD);
    assert.ok(next.body.code === 'PASSWORD_CHANGE_REQUIRED' || next.body.mustChangePassword === true, JSON.stringify(next.body).slice(0, 200));
  });

  it('refuses to report a sign-in of someone else', async () => {
    const a = await person();
    const b = await person();
    const other = await signIn(b, OLD);
    const mine = await signIn(a, OLD);
    const res = await request(app).post('/api/auth/report-unknown').set({ Authorization: `Bearer ${mine.body.token}` }).send({ sessionId: other.body.sessionId });
    assert.equal(res.status, 404);
    assert.equal(await M.LoginSession.countDocuments({ trackId: b.trackId, sessionId: other.body.sessionId, active: true }), 1);
  });

  it('the security tab is for the Sudo Admin only and finds who shares a device', async () => {
    const one = await person('teacher', { fullName: 'First Owner' });
    const two = await person('student', { fullName: 'Second Person' });
    await signIn(one, OLD, 'shared-device-77');
    await signIn(two, OLD, 'shared-device-77');
    await signIn(one, 'Wrong#Pass1', 'shared-device-77');
    await settle();

    for (const preset of ['teacher', 'student', 'hod', 'principal', 'admin']) {
      const other = await person(preset);
      assert.equal((await request(app).get('/api/logs/security').set(other.authHeader)).status, 403, preset);
    }
    assert.equal((await request(app).get('/api/logs/security')).status, 401);

    const sudo = await person('sudo');
    const list = await request(app).get(`/api/logs/security?q=${two.user.username}`).set(sudo.authHeader);
    assert.equal(list.status, 200, JSON.stringify(list.body));
    const hit = list.body.data.rows.find(r => r.kind === 'login');
    assert.ok(hit);
    assert.equal(hit.userAgent, undefined, 'the list stays short');
    const detail = await request(app).get(`/api/logs/security/${hit.id}`).set(sudo.authHeader);
    assert.equal(detail.status, 200);
    assert.ok(detail.body.data.sameDevice.some(p => p.trackId === one.trackId));
    assert.equal(detail.body.data.verdict.tone, 'bad');
    const failed = await request(app).get('/api/logs/security?kind=login_failed').set(sudo.authHeader);
    assert.ok(failed.body.data.rows.some(r => r.reason === 'wrong_password' && r.trackId === one.trackId));
    assert.ok(!JSON.stringify(failed.body).includes('Wrong#Pass1'));
    assert.equal((await request(app).get('/api/logs/security?q[$gt]=').set(sudo.authHeader)).status, 400);
  });
});
