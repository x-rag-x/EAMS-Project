/**
 * tests/notify/n1.test.js
 * Notification core (cards N1.1-N1.4, N1.6, N1.7). No database: models are in-memory stand-ins.
 */
'use strict';

process.env.NODE_ENV = 'test';

const assert = require('assert');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { suite } = require('../helpers/harness');
const { fakeModel } = require('../helpers/fakeModel');

const logUtil = require('../../utils/logAction');
logUtil.logAction = async () => {};
const mailer = require('../../utils/mailer');
const mails = [];
mailer.sendGenericMail = async m => { mails.push(m); };

const M = require('../../models');
const notifySvc = require('../../services/notify');
const audience = require('../../services/notify/audience');
const { render } = require('../../services/notify/render');
const { TYPES } = require('../../services/notify/types');
const socket = require('../../services/notify/socket');

const t = suite('Notification core (N1)');
const oid = () => new mongoose.Types.ObjectId();
const CSE = oid(), ECE = oid(), CLASS = oid();
const DIVYA = oid(), RAJESH = oid(), MEENA = oid(), KANN = oid(), ADM_G = oid(), ADM_N = oid(), JANANI = oid(), GONE = oid();
const ABI = oid(), KARTHIK = oid();

const grant = (tabs) => ({ specials: [{ option: 'isAdmin', value: true }], pageRights: [{ page: 'admin', enabled: true, accessRole: 'staff', scope: 'department', deptId: String(CSE), module: tabs, actions: ['view', 'edit'] }] });
const teacher = (id, name, deptId, extra) => Object.assign({ _id: id, trackId: 'T-' + name, fullName: name, deptId, email: name.toLowerCase() + '@college.edu', specials: [], role: 'teacher' }, extra);

fakeModel(M.Department, [{ _id: CSE, name: 'CSE', code: 'CSE' }, { _id: ECE, name: 'ECE', code: 'ECE' }]);
fakeModel(M.Class, [{ _id: CLASS, name: 'II CSE-B', classTrackId: 'CL-1', deptId: CSE, advisorTeacherId: DIVYA }]);
fakeModel(M.Assignment, [{ classId: String(CLASS), teacherId: String(RAJESH) }]);
fakeModel(M.Teacher, [
  teacher(DIVYA, 'Divya', CSE), teacher(RAJESH, 'Rajesh', CSE), teacher(MEENA, 'Meena', ECE),
  teacher(KANN, 'Kannammal', CSE, { specials: [{ option: 'isHod', value: true }] }),
  teacher(ADM_G, 'AdminGrv', CSE, grant('grievance')), teacher(ADM_N, 'AdminOther', CSE, grant('students')),
  teacher(JANANI, 'Janani', CSE, { specials: [{ option: 'isAdmin', value: true }], pageRights: [{ page: '*', enabled: true, accessRole: 'sudoAdmin', scope: 'institution' }] }),
  teacher(GONE, 'Gone', CSE)
]);
fakeModel(M.Student, [
  { _id: ABI, trackId: 'S-ABI', classId: CLASS, email: 'abi@college.edu' },
  { _id: KARTHIK, trackId: 'S-KAR', classId: CLASS }
]);
fakeModel(M.User, [{ trackId: 'T-Gone', status: 'inactive' }]);
const events = fakeModel(M.NotificationEvent);
const inbox = fakeModel(M.Inbox);
const prefs = fakeModel(M.NotificationPref);
if (M.Settings) fakeModel(M.Settings);

const ids = list => list.map(e => e.id).sort();
const str = (...a) => a.map(String).sort();
const settle = () => new Promise(r => setTimeout(r, 30));
function wipe() { events.length = 0; inbox.length = 0; prefs.length = 0; mails.length = 0; }

// ── N1.1 ──
t.test('N1.1 every template renders capped plain text for long and odd input', () => {
  const odd = '"quoted" <script>alert(1)</script> 😀 '.repeat(200) + 'x'.repeat(5000);
  for (const name of Object.keys(TYPES)) {
    const out = render(name, { name: odd, label: odd, dates: odd, status: odd, className: odd, title: odd, message: odd });
    assert.ok(out.title.length > 0 && out.title.length <= 140, name + ' title');
    assert.ok(out.body.length <= 600, name + ' body');
    assert.ok(!/[<>]/.test(out.title + out.body), name + ' markup');
    assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(out.title + out.body), name + ' split emoji');
  }
  assert.throws(() => render('nope', {}), /Unknown/);
});

// ── N1.2 ──
t.test('N1.2 each selector returns exactly its people', async () => {
  assert.deepStrictEqual(ids(await audience.classAdvisor(CLASS)), str(DIVYA));
  assert.deepStrictEqual(ids(await audience.hodOf(CSE)), str(KANN));
  assert.deepStrictEqual(ids(await audience.hodOf(ECE)), []);
  assert.deepStrictEqual(ids(await audience.adminsWithTab('grievance', CSE)), str(ADM_G));
  assert.deepStrictEqual(ids(await audience.adminsWithTab('grievance', ECE)), []);
  assert.deepStrictEqual(ids(await audience.sudoAdmins()), str(JANANI));
  assert.deepStrictEqual(ids(await audience.teachersOfClass(CLASS)), str(RAJESH));
  assert.deepStrictEqual(ids(await audience.studentsOfClass(CLASS)), str(ABI, KARTHIK));
  assert.deepStrictEqual(ids(await audience.staffOfDept(ECE)), str(MEENA));
});

t.test('N1.2 inactive and unknown accounts are dropped, duplicates merged', async () => {
  const picked = [...await audience.user(GONE), ...await audience.user(DIVYA), ...await audience.user(DIVYA), ...await audience.user(oid())];
  assert.deepStrictEqual(ids(await audience.finalize(picked)), str(DIVYA));
});

// ── N1.3 ──
const divyaActor = { id: String(DIVYA), model: 'Teacher', name: 'Divya', roleKey: 'fac' };

t.test('N1.3 the same dedupeKey makes one event; the actor and inactive people get nothing', async () => {
  wipe();
  const send = () => notifySvc.notify('grv.filed', {
    actor: divyaActor, params: { name: 'Divya', label: 'GRV-0001' }, dedupeKey: 'grv:1',
    to: [audience.adminsWithTab('grievance', CSE, 'grievance_handler'), audience.sudoAdmins(), audience.user(DIVYA), audience.user(GONE)]
  });
  assert.strictEqual((await send()).recipients, 2);
  assert.strictEqual((await send()).recipients, 0);
  assert.strictEqual(events.length, 1);
  assert.deepStrictEqual(ids(inbox.map(r => ({ id: String(r.recipientId) }))), str(ADM_G, JANANI));
});

t.test('N1.3 a hand-made recipient is refused, and a student cannot send a staff notice', async () => {
  wipe();
  await assert.rejects(notifySvc.notify('grv.reply', { to: [[{ id: String(MEENA), model: 'Teacher' }]] }), /audience selector/);
  await assert.rejects(notifySvc.notify('ann.broadcast', { actor: { id: String(ABI), model: 'Student' }, to: [audience.user(DIVYA)] }), /student cannot/i);
  assert.strictEqual(inbox.length, 0);
});

t.test('N1.3 email copies carry no body, only for people who asked, and always for security', async () => {
  wipe();
  await notifySvc.notify('grv.reply', { params: { label: 'SECRET-REPLY' }, to: [audience.user(DIVYA)] });
  await settle();
  assert.strictEqual(mails.length, 0, 'email is off by default');
  prefs.add({ userId: String(DIVYA), userModel: 'Teacher', channels: { grv: { email: true } }, quietHours: { on: false } });
  await notifySvc.notify('grv.reply', { params: { label: 'SECRET-REPLY' }, to: [audience.user(DIVYA)] });
  await settle();
  assert.strictEqual(mails.length, 1);
  assert.ok(!(mails[0].text + mails[0].subject).includes('SECRET-REPLY'));
  await notifySvc.notify('sec.new_signin', { params: {}, to: [audience.student(ABI, 'security')] });
  await settle();
  assert.strictEqual(mails.length, 2);
});

// ── N1.4 ──
const app = express();
app.set('query parser', 'simple');
app.use(express.json());
app.use((req, res, next) => {
  const who = { divya: [DIVYA, 'teacher'], rajesh: [RAJESH, 'teacher'], abi: [ABI, 'student'], board: [oid(), 'board'] }[req.headers['x-who']];
  req.user = { _id: who[0], role: who[1], name: req.headers['x-who'] };
  next();
});
app.use('/api/inbox', require('../../routes/inbox.routes'));
const as = (who, method, url) => request(app)[method]('/api/inbox' + url).set('x-who', who);

async function seedDivya() {
  wipe();
  await notifySvc.notify('leave.requested', { params: { name: 'Abinaya' }, subject: { kind: 'studentLeave', id: String(oid()) }, to: [audience.classAdvisor(CLASS)] });
  return String(inbox[0]._id);
}

t.test('N1.4 the list and summary are the signed-in user\'s own rows', async () => {
  await seedDivya();
  const mineRes = await as('divya', 'get', '/').expect(200);
  assert.strictEqual(mineRes.body.ok, true);
  assert.strictEqual(mineRes.body.data.length, 1);
  assert.strictEqual(mineRes.body.data[0].reason.code, 'class_advisor');
  assert.deepStrictEqual(mineRes.body.meta, { page: 1, limit: 50, total: 1, pages: 1 });
  assert.strictEqual((await as('rajesh', 'get', '/').expect(200)).body.data.length, 0);
  assert.deepStrictEqual((await as('divya', 'get', '/summary').expect(200)).body.data, { unread: 1, needsYou: 1, week: 1, byCategory: { leave: 1 } });
});

t.test('N1.4 another person\'s row answers 404 and stays unread', async () => {
  const id = await seedDivya();
  for (const who of ['rajesh', 'abi']) {
    await as(who, 'post', `/${id}/archive`).send({}).expect(404);
    await as(who, 'post', `/${id}/unread`).send({}).expect(404);
    assert.strictEqual((await as(who, 'post', '/read').send({ ids: [id] }).expect(200)).body.data.changed, 0);
  }
  assert.strictEqual(inbox[0].state, 'unread');
});

t.test('N1.4 recipient values from the request are refused, as are operators and unknown roles', async () => {
  await seedDivya();
  await as('rajesh', 'get', `/?recipientId=${DIVYA}`).expect(400);
  await as('rajesh', 'post', '/read').send({ recipientId: String(DIVYA) }).expect(400);
  await as('rajesh', 'post', '/read').send({ ids: { $ne: null } }).expect(400);
  await as('board', 'get', '/').expect(403);
});

t.test('N1.4 read, archive, restore and search work on my rows', async () => {
  const id = await seedDivya();
  await as('divya', 'post', '/read').send({}).expect(200);
  assert.strictEqual(inbox[0].state, 'read');
  await as('divya', 'post', `/${id}/archive`).send({}).expect(200);
  assert.strictEqual((await as('divya', 'get', '/').expect(200)).body.data.length, 0);
  await as('divya', 'post', `/${id}/restore`).send({}).expect(200);
  assert.strictEqual((await as('divya', 'get', '/?q=abinaya').expect(200)).body.data.length, 1);
  assert.strictEqual((await as('divya', 'get', '/?q=' + encodeURIComponent('(a+)+$')).expect(200)).body.data.length, 0);
});

t.test('N1.4 security email cannot be turned off', async () => {
  wipe();
  const res = await as('divya', 'put', '/prefs').send({ channels: { sec: { email: false } } }).expect(400);
  assert.strictEqual(res.body.code, 'LOCKED_CATEGORY');
  const ok = await as('divya', 'put', '/prefs').send({ channels: { leave: { email: true } } }).expect(200);
  assert.strictEqual(ok.body.data.channels.leave.email, true);
  assert.strictEqual(ok.body.data.channels.sec.email, true);
});

// ── N1.6 ──
t.test('N1.6 a socket gets only its own counts, and closes when its session ends', async () => {
  const http = require('http');
  const jwt = require('jsonwebtoken');
  const WebSocket = require('ws');
  const cfg = require('../../config');
  let alive = true;
  socket._setSessionCheck(async d => ({ ok: alive || String(d.roleId) !== String(DIVYA) }));
  const server = http.createServer();
  server.on('upgrade', (req, s, head) => socket.handleNotifyUpgrade(req, s, head));
  await new Promise(r => server.listen(0, r));
  const open = (id) => new Promise((resolve, reject) => {
    const token = jwt.sign({ role: 'teacher', roleId: String(id) }, cfg.JWT_SECRET);
    const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws/notify`, ['muster', token]);
    ws.messages = [];
    ws.on('message', m => ws.messages.push(JSON.parse(m)));
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
  const divya = await open(DIVYA);
  const rajesh = await open(RAJESH);
  wipe();
  await notifySvc.notify('grv.reply', { params: {}, to: [audience.user(DIVYA)] });
  await new Promise(r => setTimeout(r, 150));
  assert.deepStrictEqual(Object.keys(divya.messages[0]).sort(), ['count', 'kind', 'latestId']);
  assert.strictEqual(divya.messages[0].count, 1);
  assert.strictEqual(rajesh.messages.length, 0);
  alive = false;
  const closed = new Promise(r => divya.on('close', code => r(code)));
  await socket.sweep();
  assert.strictEqual(await closed, 4401);
  rajesh.close();
  server.close();
});

// ── N1.7 ──
t.test('N1.7 the lint rule blocks direct notice writes outside services/notify', async () => {
  const { ESLint } = require('eslint');
  const eslint = new ESLint({ cwd: require('path').join(__dirname, '..', '..') });
  const code = "'use strict';\nconst M = require('../models');\nM.Inbox.create({});\n";
  const bad = await eslint.lintText(code, { filePath: 'routes/_probe.js' });
  assert.ok(bad[0].messages.some(m => /services\/notify/.test(m.message)), JSON.stringify(bad[0].messages));
  const ok = await eslint.lintText(code.replace('../models', '../../models'), { filePath: 'services/notify/_probe.js' });
  assert.ok(!ok[0].messages.some(m => /services\/notify only/.test(m.message)), 'services/notify itself must be allowed');
});

t.run().then(() => process.exit(process.exitCode || 0));
