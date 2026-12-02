/**
 * tests/grievances/g2.test.js
 * Grievances G2: filing, scope, the thread, actions, bulk, reports, attachments, notices and the
 * auto-close job. No database: models are in-memory, notices and Drive are captured.
 */
'use strict';

process.env.NODE_ENV = 'test';
process.env.DISABLE_RATE_LIMIT_IN_TEST = 'true';

const assert = require('assert');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { suite } = require('../helpers/harness');
const { fakeModel } = require('../helpers/fakeModel');

const logUtil = require('../../utils/logAction');
const logs = [];
logUtil.logAction = async (...args) => { logs.push(args); };

const M = require('../../models');
const notices = require('../../services/notify');
const audience = require('../../services/notify/audience');
const drive = require('../../utils/googleDrive');
const mailer = require('../../utils/mailer');
const { resolveAccess } = require('../../utils/resolveAccess');

const t = suite('Grievances API (G2)');
const oid = () => new mongoose.Types.ObjectId();
const CSE = oid(), ECE = oid();

const adminDoc = (tabs, deptId) => ({
  specials: [{ option: 'isAdmin', value: true }],
  pageRights: [{ page: 'admin', enabled: true, accessRole: 'staff', scope: 'department', deptId: String(deptId), module: tabs, actions: ['view', 'edit'] }]
});
const person = (name, deptId, extra) => Object.assign({ _id: oid(), trackId: 'T-' + name, fullName: name, deptId, designation: 'AP', email: name.toLowerCase() + '@college.edu', specials: [], role: 'teacher' }, extra);
const PEOPLE = {
  divya: person('Divya', CSE),
  meena: person('Meena', ECE),
  cseAdmin: person('CseAdmin', CSE, adminDoc('grievance', CSE)),
  cseNoTab: person('CseNoTab', CSE, adminDoc('students', CSE)),
  eceAdmin: person('EceAdmin', ECE, adminDoc('grievance', ECE)),
  sudo: person('Janani', CSE, { specials: [{ option: 'isAdmin', value: true }], pageRights: [{ page: '*', enabled: true, accessRole: 'sudoAdmin', scope: 'institution' }] })
};
const idOf = who => String(PEOPLE[who]._id);

fakeModel(M.Department, [{ _id: CSE, name: 'Computer Science', code: 'CSE' }, { _id: ECE, name: 'Electronics', code: 'ECE' }]);
fakeModel(M.Teacher, Object.values(PEOPLE));
fakeModel(M.Settings);
fakeModel(M.Counter);
fakeModel(M.Notification);
const grievances = fakeModel(M.Grievance);
const messages = fakeModel(M.GrievanceMessage);
const SESSION = oid(), OTHER_SESSION = oid();
fakeModel(M.ClassSession, [
  { _id: SESSION, date: '2026-11-12', className: 'II CSE-B', periodNumber: 1, subjectName: 'Data Structures', scheduledTeacher: { trackId: 'T-Divya' }, actualTeacher: {} },
  { _id: OTHER_SESSION, date: '2026-11-12', className: 'III ECE-A', periodNumber: 2, subjectName: 'Signals', scheduledTeacher: { trackId: 'T-Meena' }, actualTeacher: {} }
]);
fakeModel(M.TeacherLeaveRequest);

let sent = [];
notices.notify = async (type, opts) => {
  const to = (await Promise.all([].concat(opts.to || []))).flat().map(e => e.id);
  sent.push({ type, to: to.filter(id => !(opts.actor && opts.actor.id && String(opts.actor.id) === id)), opts });
};
const uploads = [];
drive.ensureDriveFolderPath = async () => 'folder';
drive.uploadBufferToDrive = async (buffer, name) => { uploads.push({ buffer, name }); return { fileId: 'drivefile' + String(uploads.length).padStart(6, '0') }; };
drive.downloadDriveFile = async () => Buffer.from('%PDF-1.4 test');
const mails = [];
mailer.sendGenericMail = async m => { mails.push(m); return { sent: true }; };

const app = express();
app.set('query parser', 'simple');
app.use(express.json());
app.use((req, res, next) => {
  const doc = PEOPLE[req.headers['x-who']];
  const access = resolveAccess('teacher', doc);
  req.user = {
    _id: String(doc._id), trackId: doc.trackId, role: 'teacher', name: doc.fullName, email: doc.email, deptId: String(doc.deptId),
    dept: String(doc.deptId) === String(CSE) ? 'CSE' : 'ECE',
    isSudoAdmin: Boolean(access.isSudoAdmin), isPrincipal: Boolean(access.isPrincipal)
  };
  req.access = access;
  next();
});
app.use('/api/grievances', require('../../routes/grievances.routes'));
app.use((err, req, res, _next) => res.status(err.status || 500).json({ error: err.message }));

const as = who => ({
  get: url => request(app).get('/api/grievances' + url).set('x-who', who),
  post: (url, body) => request(app).post('/api/grievances' + url).set('x-who', who).send(body || {}),
  patch: (url, body) => request(app).patch('/api/grievances' + url).set('x-who', who).send(body || {})
});

function reset() {
  grievances.length = 0;
  messages.length = 0;
  sent = [];
  logs.length = 0;
  mails.length = 0;
  uploads.length = 0;
}

async function file(who = 'divya', extra) {
  const res = await as(who).post('/', Object.assign({ subject: 'Three students marked absent', detail: 'Please correct the record.', category: 'attendance', priority: 'High' }, extra)).expect(201);
  return res.body.data;
}
const row = id => grievances.find(g => String(g._id) === id);
const subjects = res => res.body.data.map(g => g.subject).sort();

t.test('G2 filing sets number, department and due times, and tells only the handlers in scope', async () => {
  reset();
  const made = await file();
  assert.match(made.ticketNo, /^GRV-\d{4}$/);
  assert.strictEqual(made.status, 'new');
  assert.ok(made.due.replyBy && made.due.resolveBy);
  assert.ok(!('assignee' in made), 'the filer gets the filer view');
  assert.strictEqual(String(row(made.id).deptId), String(CSE));
  const filed = sent.find(n => n.type === 'grv.filed');
  assert.deepStrictEqual([...new Set(filed.to)].sort(), [idOf('cseAdmin'), idOf('sudo')].sort());
  assert.ok(!JSON.stringify(filed.opts.params).includes('Please correct'), 'no complaint text in notices');
  assert.ok(!JSON.stringify(logs).includes('Please correct'), 'no complaint text in logs');
});

t.test('G2 filing checks input', async () => {
  reset();
  const bad = body => as('divya').post('/', Object.assign({ subject: 'Valid subject', detail: 'd', category: 'other' }, body)).expect(400);
  await bad({ subject: 'abc' });
  await bad({ detail: '' });
  await bad({ category: 'nonsense' });
  await bad({ detail: 'x'.repeat(4001) });
  await bad({ status: 'resolved' });
});

t.test('G2 a linked record must be one the filer taught', async () => {
  reset();
  const options = (await as('divya').get('/link-options').expect(200)).body.data;
  assert.deepStrictEqual(options.map(o => o.id), [String(SESSION)]);
  const made = await file('divya', { linkKind: 'class_session', linkId: String(SESSION) });
  assert.strictEqual(made.link.kind, 'class_session');
  assert.ok(made.link.label.includes('II CSE-B'));
  await as('divya').post('/', { subject: 'Someone else class', detail: 'd', linkKind: 'class_session', linkId: String(OTHER_SESSION) }).expect(400);
});

t.test('G2 out of scope is 404, own ticket cannot be PATCHed, view-only teachers see their own', async () => {
  reset();
  const mine = await file();
  for (const who of ['eceAdmin', 'meena', 'cseNoTab']) await as(who).get('/' + mine.id).expect(404);
  await as('eceAdmin').patch('/' + mine.id, { priority: 'Low' }).expect(404);
  await as('divya').patch('/' + mine.id, { priority: 'Low' }).expect(403);
  await as('eceAdmin').post(`/${mine.id}/messages`, { kind: 'reply', body: 'hi' }).expect(404);
  await as('eceAdmin').post(`/${mine.id}/resolve`, { summary: 'done' }).expect(404);
  assert.deepStrictEqual(subjects(await as('meena').get('/').expect(200)), []);
  assert.deepStrictEqual(subjects(await as('eceAdmin').get('/').expect(200)), []);
  assert.strictEqual((await as('cseAdmin').get('/' + mine.id).expect(200)).body.data.filer.name, 'Divya');
});

t.test('G2 a note never reaches the filer, a notice or an email', async () => {
  reset();
  const mine = await file();
  sent = [];
  await as('cseAdmin').post(`/${mine.id}/messages`, { kind: 'note', body: 'SECRET NOTE' }).expect(201);
  const seen = (await as('divya').get('/' + mine.id).expect(200)).body.data;
  assert.ok(!JSON.stringify(seen).includes('SECRET NOTE'));
  assert.strictEqual(sent.length, 0);
  assert.strictEqual(mails.length, 0);
  assert.ok((await as('cseAdmin').get('/' + mine.id).expect(200)).body.data.messages.some(m => m.body === 'SECRET NOTE'));
  await as('divya').post(`/${mine.id}/messages`, { kind: 'note', body: 'x' }).expect(403);
});

t.test('G2 replies move the status: staff reply starts progress or waits, the filer reply returns it', async () => {
  reset();
  const mine = await file();
  sent = [];
  await as('cseAdmin').post(`/${mine.id}/messages`, { kind: 'reply', body: 'Looking at it' }).expect(201);
  assert.strictEqual(row(mine.id).status, 'progress');
  assert.ok(row(mine.id).firstReplyAt);
  assert.deepStrictEqual(sent.find(n => n.type === 'grv.reply').to, [idOf('divya')]);
  await as('cseAdmin').post(`/${mine.id}/messages`, { kind: 'reply', body: 'Which period?', status: 'waiting' }).expect(201);
  assert.strictEqual(row(mine.id).status, 'waiting');
  assert.ok(row(mine.id).due.pausedAt);
  sent = [];
  await as('divya').post(`/${mine.id}/messages`, { kind: 'reply', body: 'Period 1' }).expect(201);
  assert.strictEqual(row(mine.id).status, 'progress');
  assert.strictEqual(row(mine.id).due.pausedAt, null);
  assert.ok(sent.find(n => n.type === 'grv.filer_reply').to.includes(idOf('cseAdmin')));
});

t.test('G2 assign, priority and category by an admin; the assignee must be in scope', async () => {
  reset();
  const mine = await file();
  sent = [];
  await as('cseAdmin').patch('/' + mine.id, { assigneeId: idOf('eceAdmin') }).expect(400);
  await as('cseAdmin').patch('/' + mine.id, { assigneeId: idOf('meena') }).expect(400);
  const done = (await as('sudo').patch('/' + mine.id, { assigneeId: idOf('cseAdmin'), priority: 'Urgent', category: 'od' }).expect(200)).body.data;
  assert.strictEqual(done.assignee.name, 'CseAdmin');
  assert.strictEqual(done.priority, 'Urgent');
  assert.strictEqual(done.category, 'od');
  assert.deepStrictEqual(sent.find(n => n.type === 'grv.assigned').to, [idOf('cseAdmin')]);
  assert.ok(messages.some(m => m.kind === 'event' && m.event.type === 'assignee'));
  assert.ok(messages.some(m => m.kind === 'event' && m.event.type === 'priority' && m.event.to === 'Urgent'));
  await as('cseAdmin').patch('/' + mine.id, { status: 'resolved' }).expect(400);
  const options = (await as('cseAdmin').get(`/${mine.id}/assignees`).expect(200)).body.data.map(a => a.name).sort();
  assert.deepStrictEqual(options, ['CseAdmin', 'Janani']);
});

t.test('G2 resolve asks the filer, who can confirm or reopen', async () => {
  reset();
  const mine = await file();
  sent = [];
  await as('cseAdmin').post(`/${mine.id}/resolve`, {}).expect(400);
  await as('cseAdmin').post(`/${mine.id}/resolve`, { summary: 'Corrected P1', askConfirm: true, notify: ['muster', 'email'] }).expect(200);
  assert.strictEqual(row(mine.id).status, 'resolved');
  assert.deepStrictEqual(sent.find(n => n.type === 'grv.confirm_request').to, [idOf('divya')]);
  assert.strictEqual(mails.length, 1);
  assert.strictEqual(mails[0].to, 'divya@college.edu');
  const view = (await as('divya').get('/' + mine.id).expect(200)).body.data;
  assert.strictEqual(view.outcome.message, 'Corrected P1');
  assert.strictEqual(view.confirmAsked, true);
  await as('meena').post(`/${mine.id}/confirm`).expect(404);
  await as('cseAdmin').post(`/${mine.id}/confirm`).expect(404);
  await as('divya').post(`/${mine.id}/reopen`, {}).expect(400);
  await as('divya').post(`/${mine.id}/reopen`, { message: 'Still wrong' }).expect(200);
  assert.strictEqual(row(mine.id).status, 'progress');
  assert.strictEqual(row(mine.id).reopenCount, 1);
  await as('cseAdmin').post(`/${mine.id}/resolve`, { summary: 'Done now' }).expect(200);
  await as('divya').post(`/${mine.id}/confirm`).expect(200);
  assert.strictEqual(row(mine.id).status, 'closed');
  await as('divya').post(`/${mine.id}/confirm`).expect(409);
  row(mine.id).resolvedAt = new Date(Date.now() - 15 * 86400000);
  await as('divya').post(`/${mine.id}/reopen`, { message: 'late' }).expect(409);
});

t.test('G2 decline needs a reason and a message, and stays declined', async () => {
  reset();
  const mine = await file();
  sent = [];
  await as('cseAdmin').post(`/${mine.id}/decline`, { reason: 'dup' }).expect(400);
  await as('cseAdmin').post(`/${mine.id}/decline`, { reason: 'because', message: 'm' }).expect(400);
  await as('cseAdmin').post(`/${mine.id}/decline`, { reason: 'dup', message: 'Already filed' }).expect(200);
  assert.strictEqual(row(mine.id).status, 'declined');
  assert.strictEqual(sent.find(n => n.type === 'grv.status').opts.params.status, 'declined');
  await as('divya').post(`/${mine.id}/messages`, { kind: 'reply', body: 'but' }).expect(409);
  await as('cseAdmin').post(`/${mine.id}/resolve`, { summary: 's' }).expect(409);
  assert.strictEqual((await as('divya').get('/' + mine.id).expect(200)).body.data.outcome.reason, 'Duplicate');
});

t.test('G2 bulk skips ids out of scope and counts them', async () => {
  reset();
  const a = await file();
  const b = await file('divya', { subject: 'Second ticket here' });
  const other = await file('meena', { subject: 'ECE ticket here' });
  const res = await as('cseAdmin').post('/bulk', { ids: [a.id, b.id, other.id], op: 'assign_me' }).expect(200);
  assert.deepStrictEqual(res.body.data, { changed: 2, skipped: 1 });
  assert.strictEqual(String(row(a.id).assigneeId), idOf('cseAdmin'));
  assert.strictEqual(row(other.id).assigneeId || null, null);
  assert.strictEqual((await as('cseAdmin').post('/bulk', { ids: [a.id], op: 'progress' }).expect(200)).body.data.changed, 1);
  assert.strictEqual((await as('cseAdmin').post('/bulk', { ids: [a.id], op: 'progress' }).expect(200)).body.data.skipped, 1);
  await as('divya').post('/bulk', { ids: [a.id], op: 'progress' }).expect(403);
  await as('cseAdmin').post('/bulk', { ids: Array(101).fill(a.id), op: 'progress' }).expect(400);
});

t.test('G2 list views, filters, literal search, paging and scope meta', async () => {
  reset();
  const a = await file();
  await file('meena', { subject: 'ECE lab fan broken', category: 'facilities' });
  await as('cseAdmin').patch('/' + a.id, { assigneeId: idOf('cseAdmin') }).expect(200);
  const all = await as('sudo').get('/').expect(200);
  assert.strictEqual(all.body.meta.total, 2);
  assert.deepStrictEqual(all.body.meta.scope, { all: true, label: 'All departments' });
  assert.strictEqual(all.body.meta.counts.unassigned, 1);
  assert.strictEqual((await as('cseAdmin').get('/').expect(200)).body.meta.scope.label, 'CSE only');
  assert.deepStrictEqual(subjects(await as('cseAdmin').get('/?view=mine').expect(200)), ['Three students marked absent']);
  assert.deepStrictEqual(subjects(await as('sudo').get('/?view=unassigned').expect(200)), ['ECE lab fan broken']);
  assert.deepStrictEqual(subjects(await as('sudo').get('/?category=facilities').expect(200)), ['ECE lab fan broken']);
  assert.deepStrictEqual(subjects(await as('sudo').get('/?q=' + encodeURIComponent('(a+)+$')).expect(200)), []);
  assert.strictEqual((await as('sudo').get('/?limit=1&page=2').expect(200)).body.data.length, 1);
  await as('cseAdmin').get(`/?dept=${ECE}`).expect(403);
  assert.deepStrictEqual(subjects(await as('divya').get('/?view=filed').expect(200)), ['Three students marked absent']);
  assert.deepStrictEqual(subjects(await as('sudo').get('/?view=overdue').expect(200)), []);
});

t.test('G2 summary, insights and export stay inside scope and leave notes out', async () => {
  reset();
  const a = await file();
  await file('meena', { subject: '=HYPERLINK("x") ECE' });
  await as('cseAdmin').post(`/${a.id}/messages`, { kind: 'note', body: 'SECRET NOTE' }).expect(201);
  await as('cseAdmin').post(`/${a.id}/messages`, { kind: 'reply', body: 'reply' }).expect(201);
  const sum = (await as('cseAdmin').get('/summary').expect(200)).body.data;
  assert.strictEqual(sum.open, 1);
  assert.strictEqual(sum.unassigned, 1);
  assert.ok(sum.medianFirstReplyMs >= 0);
  const ins = (await as('sudo').get('/insights').expect(200)).body.data;
  assert.strictEqual(ins.byCategory.find(c => c.key === 'attendance').count, 2);
  assert.strictEqual(ins.openByDept.length, 2);
  assert.ok(Array.isArray(ins.weekly) && Array.isArray(ins.repeats));
  assert.strictEqual(ins.tiles.withinTargetPct, null, 'nothing resolved yet');
  await as('cseAdmin').post(`/${a.id}/resolve`, { summary: 's' }).expect(200);
  assert.strictEqual((await as('sudo').get('/insights').expect(200)).body.data.tiles.withinTargetPct, 100);
  await as('divya').get('/summary').expect(403);
  await as('cseAdmin').get('/export').expect(403); // no export action in the grant
  const csv = (await as('sudo').get('/export').expect(200)).text;
  assert.ok(csv.startsWith('Ticket,'));
  assert.ok(csv.includes('\'=HYPERLINK'), 'formulas are neutralised');
  assert.ok(!csv.includes('SECRET NOTE'));
});

t.test('G2 repeats: the same teacher, category and linked record three times', async () => {
  reset();
  for (let i = 0; i < 3; i++) await file('divya', { subject: 'Repeat ticket ' + i, linkKind: 'class_session', linkId: String(SESSION) });
  const ins = (await as('sudo').get('/insights').expect(200)).body.data;
  assert.strictEqual(ins.repeats.length, 1);
  assert.strictEqual(ins.repeats[0].count, 3);
});

t.test('G2 attachments: checked, private to the thread, note files hidden from the filer', async () => {
  reset();
  const pdf = Buffer.from('%PDF-1.4 hello');
  const made = (await request(app).post('/api/grievances').set('x-who', 'divya')
    .field('subject', 'With a roll sheet').field('detail', 'attached').attach('files', pdf, 'roll.pdf').expect(201)).body.data;
  const mine = (await as('divya').get('/' + made.id).expect(200)).body.data;
  const att = mine.messages[0].attachments[0];
  assert.strictEqual(att.name, 'roll.pdf');
  await as('divya').get(`/${made.id}/attachments/${att.id}`).expect(200).expect('Content-Disposition', /attachment/);
  await as('meena').get(`/${made.id}/attachments/${att.id}`).expect(404);

  await request(app).post(`/api/grievances/${made.id}/messages`).set('x-who', 'cseAdmin')
    .field('kind', 'note').field('body', 'n').attach('files', pdf, 'secret.pdf').expect(201);
  const noteFile = messages.find(m => m.kind === 'note').attachments[0].fileId;
  await as('divya').get(`/${made.id}/attachments/${noteFile}`).expect(404);
  await as('cseAdmin').get(`/${made.id}/attachments/${noteFile}`).expect(200);

  await request(app).post(`/api/grievances/${made.id}/messages`).set('x-who', 'divya')
    .field('kind', 'reply').field('body', 'x').attach('files', Buffer.from('<script>'), 'bad.pdf').expect(400);
  const before = grievances.length;
  await request(app).post('/api/grievances').set('x-who', 'divya')
    .field('subject', 'Bad file here').field('detail', 'd').attach('files', Buffer.from('MZ'), 'a.exe').expect(400);
  assert.strictEqual(grievances.length, before, 'a refused file files nothing');
});

t.test('G2 the Confirm and Reopen buttons on a notice run these routes', async () => {
  reset();
  const mine = await file();
  await as('cseAdmin').post(`/${mine.id}/resolve`, { summary: 's' }).expect(200);
  const { dispatch } = require('../../services/notify/dispatch');
  const { TARGETS } = require('../../services/notify/actions');
  const router = require('../../routes/grievances.routes');
  const doc = PEOPLE.divya;
  const from = { user: { _id: String(doc._id), trackId: doc.trackId, role: 'teacher', name: doc.fullName }, access: resolveAccess('teacher', doc) };
  const press = (action, note) => {
    const call = TARGETS.grievance[action](mine.id, note);
    return dispatch(router, Object.assign({ from }, call));
  };
  assert.strictEqual((await press('reopen', 'Still wrong')).status, 200);
  assert.strictEqual(row(mine.id).status, 'progress');
  await as('cseAdmin').post(`/${mine.id}/resolve`, { summary: 's' }).expect(200);
  assert.strictEqual((await press('confirm')).status, 200);
  assert.strictEqual(row(mine.id).status, 'closed');
});

t.test('G2 the auto-close job closes what has waited long enough, and only that', async () => {
  reset();
  const a = await file();
  const b = await file('divya', { subject: 'Another resolved one' });
  for (const g of [a, b]) await as('cseAdmin').post(`/${g.id}/resolve`, { summary: 's' }).expect(200);
  row(a.id).confirm.autoCloseAt = new Date(Date.now() - 1000);
  const { run } = require('../../jobs/grievanceAutoClose');
  assert.strictEqual(await run(), 1);
  assert.strictEqual(row(a.id).status, 'closed');
  assert.strictEqual(row(b.id).status, 'resolved');
});

t.run().then(() => process.exit(process.exitCode || 0));
