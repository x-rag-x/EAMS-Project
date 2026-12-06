/**
 * tests/grievances/g1.test.js
 * Grievances G1.1 and G1.2: the ticket model, due times (working hours), ticket numbers,
 * the status transition table and the staff and filer views. Pure functions and schema only.
 */
'use strict';

process.env.NODE_ENV = 'test';

const assert = require('assert');
const mongoose = require('mongoose');
const { suite } = require('../helpers/harness');
const M = require('../../models');
const { DEFAULT_SETTINGS_MAP } = require('../../config/defaultSettings');

const t = suite('Grievances model, due times and views (G1.1, G1.2)');
const oid = () => new mongoose.Types.ObjectId();

const CFG = () => DEFAULT_SETTINGS_MAP.grievances.value;
const TZ = 'Asia/Kolkata';
// Wall-clock times in India; 26 Nov 2026 is a Thursday.
const ist = s => new Date(s + ':00+05:30');
const show = d => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 16);

const due = () => require('../../services/grievances/due');
const consts = () => require('../../services/grievances/constants');
const moves = () => require('../../services/grievances/transitions');
const views = () => require('../../services/grievances/serialize');

t.test('G1.1 due targets count working hours, per priority', () => {
  const filed = ist('2026-11-26T10:00');
  const expect = {
    Urgent: ['2026-11-26T11:00', '2026-11-27T10:00'],
    High: ['2026-11-26T14:00', '2026-11-30T10:00'],
    Normal: ['2026-11-27T10:00', '2026-12-02T10:00'],
    Low: ['2026-11-28T10:00', '2026-12-04T10:00']
  };
  for (const [priority, [reply, resolve]] of Object.entries(expect)) {
    const d = due().computeDue(priority, filed, CFG(), TZ);
    assert.strictEqual(show(d.replyBy), reply, `${priority} reply`);
    assert.strictEqual(show(d.resolveBy), resolve, `${priority} resolve`);
    assert.strictEqual(d.pausedAt, null);
    assert.strictEqual(d.pausedTotalMs, 0);
  }
});

t.test('G1.1 filing outside working hours starts the clock at the next working morning', () => {
  const d = due().computeDue('Urgent', ist('2026-11-28T20:00'), CFG(), TZ); // Saturday night
  assert.strictEqual(show(d.replyBy), '2026-11-30T10:00');
});

t.test('G1.1 waiting pauses the clock and the deadlines move by the working time paused', () => {
  const start = due().computeDue('High', ist('2026-11-26T10:00'), CFG(), TZ);
  const paused = due().pauseDue(start, ist('2026-11-26T11:00'));
  assert.strictEqual(show(paused.pausedAt), '2026-11-26T11:00');
  const resumed = due().resumeDue(paused, ist('2026-11-27T11:00'), CFG(), TZ); // 8 working hours later
  assert.strictEqual(show(resumed.replyBy), '2026-11-27T14:00');
  assert.strictEqual(show(resumed.resolveBy), '2026-12-01T10:00');
  assert.strictEqual(resumed.pausedAt, null);
  assert.strictEqual(resumed.pausedTotalMs, 24 * 3600000);
});

t.test('G1.1 ticket numbers are padded and old values map to the new lists', () => {
  const c = consts();
  assert.strictEqual(c.formatTicketNo(1), 'GRV-0001');
  assert.strictEqual(c.formatTicketNo(12345), 'GRV-12345');
  assert.deepStrictEqual(['Pending', 'In Progress', 'Resolved', 'Cancelled', 'waiting'].map(c.normStatus),
    ['new', 'progress', 'resolved', 'declined', 'waiting']);
  assert.deepStrictEqual(['Attendance Correction', 'Attendance', 'Timetable Issue', 'Leave Request Issue', 'OD Approval Issue',
    'Facilities / Infrastructure', 'Student Behaviour', 'Administrative', 'something else', 'od'].map(c.normCategory),
    ['attendance', 'attendance', 'timetable', 'leave_sub', 'od', 'facilities', 'behaviour', 'admin', 'other', 'od']);
});

t.test('G1.1 the ticket and message schemas take the new fields and refuse unknown values', () => {
  const g = new M.Grievance({ subject: 'x'.repeat(140), detail: 'y'.repeat(4000), deptId: oid(), assigneeId: oid(), watchers: [oid()] });
  assert.strictEqual(g.validateSync(), undefined);
  assert.strictEqual(g.status, 'new');
  assert.strictEqual(g.category, 'other');
  assert.strictEqual(g.reopenCount, 0);
  assert.strictEqual(g.ticketNo, undefined, 'no default, so the unique index never collides');
  assert.ok(new M.Grievance({ subject: 'abcde', detail: 'd', status: 'Pending' }).validateSync().errors.status);
  assert.ok(new M.Grievance({ subject: 'abcde', detail: 'd', category: 'nope' }).validateSync().errors.category);

  const m = new M.GrievanceMessage({ grievanceId: g._id, kind: 'note', body: 'n'.repeat(4000), attachments: [{ fileId: 'abc', name: 'a.pdf', size: 3 }] });
  assert.strictEqual(m.validateSync(), undefined);
  assert.ok(new M.GrievanceMessage({ grievanceId: g._id, kind: 'chat' }).validateSync().errors.kind);
});

t.test('G1.2 the transition table allows only the listed moves', () => {
  const { checkMove, STATUSES } = moves();
  const now = ist('2026-11-26T12:00');
  const allowed = {
    admin: ['new>progress', 'new>waiting', 'progress>waiting', 'new>resolved', 'progress>resolved', 'waiting>resolved',
      'new>declined', 'progress>declined', 'waiting>declined'],
    filer: ['waiting>progress', 'resolved>progress', 'closed>progress', 'resolved>closed'],
    system: ['resolved>closed']
  };
  for (const by of Object.keys(allowed)) {
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        const ticket = { status: from, resolvedAt: ist('2026-11-25T12:00') };
        const got = checkMove(ticket, to, { by, now, cfg: CFG() });
        const want = allowed[by].includes(`${from}>${to}`) ? null : 'BAD_TRANSITION';
        assert.strictEqual(got, want, `${by}: ${from} > ${to}`);
      }
    }
  }
});

t.test('G1.2 reopening is refused 14 days after resolving', () => {
  const { checkMove } = moves();
  const ticket = { status: 'closed', resolvedAt: ist('2026-11-01T10:00') };
  assert.strictEqual(checkMove(ticket, 'progress', { by: 'filer', now: ist('2026-11-15T09:59'), cfg: CFG() }), null);
  assert.strictEqual(checkMove(ticket, 'progress', { by: 'filer', now: ist('2026-11-15T10:01'), cfg: CFG() }), 'BAD_TRANSITION');
});

t.test('G1.2 applying a move keeps the timestamps and the clock right', () => {
  const { applyMove } = moves();
  const ticket = { status: 'Pending', reopenCount: 0, due: due().computeDue('High', ist('2026-11-26T10:00'), CFG(), TZ), priority: 'High' };
  const at = (to, by, when) => applyMove(ticket, to, { by, now: ist(when), cfg: CFG(), tz: TZ });

  at('waiting', 'admin', '2026-11-26T11:00');
  assert.strictEqual(show(ticket.due.pausedAt), '2026-11-26T11:00');
  at('progress', 'filer', '2026-11-27T11:00');
  assert.strictEqual(ticket.due.pausedAt, null);
  at('resolved', 'admin', '2026-11-27T12:00');
  assert.strictEqual(show(ticket.resolvedAt), '2026-11-27T12:00');
  assert.strictEqual(show(ticket.confirm.autoCloseAt), '2026-11-30T12:00', '3 days');
  at('progress', 'filer', '2026-11-28T10:00');
  assert.strictEqual(ticket.reopenCount, 1);
  assert.strictEqual(ticket.resolvedAt, null);
  assert.strictEqual(ticket.confirm.autoCloseAt, null);
  assert.strictEqual(show(ticket.due.resolveBy), '2026-12-02T10:00', 'a reopened ticket gets a fresh target');
  at('resolved', 'admin', '2026-11-30T10:00');
  at('closed', 'filer', '2026-11-30T11:00');
  assert.strictEqual(show(ticket.closedAt), '2026-11-30T11:00');
  assert.strictEqual(show(ticket.confirm.confirmedAt), '2026-11-30T11:00');
  assert.throws(() => at('declined', 'admin', '2026-11-30T12:00'), e => e.code === 'BAD_TRANSITION' && e.status === 409);
});

function sample() {
  const filer = String(oid());
  const ticket = {
    _id: oid(), ticketNo: 'GRV-0007', subject: 'Marks wrong', detail: 'detail', category: 'attendance', priority: 'High',
    status: 'progress', teacherId: filer, teacherName: 'Divya S', teacherDept: 'CSE', deptId: oid(), assigneeId: oid(),
    watchers: [oid()], reopenCount: 0, createdAt: ist('2026-11-26T10:00'),
    due: due().computeDue('High', ist('2026-11-26T10:00'), CFG(), TZ)
  };
  const msg = extra => Object.assign({ _id: oid(), grievanceId: ticket._id, authorName: 'Janani R', authorRoleKey: 'sudo', attachments: [], createdAt: ist('2026-11-26T11:00') }, extra);
  const messages = [
    msg({ kind: 'reply', body: 'staff reply', authorId: oid() }),
    msg({ kind: 'note', body: 'SECRET NOTE', authorId: oid(), attachments: [{ fileId: 'SECRETFILE', name: 'secret.pdf', size: 1 }] }),
    msg({ kind: 'event', event: { type: 'assignee', from: '', to: 'SECRET PERSON' } }),
    msg({ kind: 'event', event: { type: 'priority', from: 'Normal', to: 'High' } }),
    msg({ kind: 'event', event: { type: 'status', from: 'new', to: 'progress' } })
  ];
  return { ticket, messages, filer };
}

t.test('G1.2 the filer view has no notes, no assignee and no internal events', () => {
  const { ticket, messages } = sample();
  const view = views().toFilerView(ticket, { messages, assignee: { _id: ticket.assigneeId, name: 'SECRET PERSON' }, now: ist('2026-11-26T12:00'), cfg: CFG() });
  const raw = JSON.stringify(view);
  for (const secret of ['SECRET NOTE', 'SECRETFILE', 'SECRET PERSON', String(ticket.assigneeId), String(ticket.watchers[0])]) {
    assert.ok(!raw.includes(secret), secret + ' leaked');
  }
  assert.ok(!('assignee' in view) && !('watchers' in view) && !('assigneeId' in view));
  assert.deepStrictEqual(view.messages.map(m => m.kind), ['reply', 'event']);
  assert.strictEqual(view.messages[0].author.name, 'Janani R');
  assert.strictEqual(view.messages[0].author.roleKey, 'sudo');
  assert.strictEqual(view.status, 'progress');
  assert.strictEqual(view.ticketNo, 'GRV-0007');
});

t.test('G1.2 the staff view has everything and flags overdue tickets', () => {
  const { ticket, messages } = sample();
  const view = views().toStaffView(ticket, { messages, assignee: { _id: ticket.assigneeId, name: 'Senthil', roleKey: 'adm' }, now: ist('2026-11-26T15:00'), cfg: CFG() });
  assert.strictEqual(view.messages.length, 5);
  assert.strictEqual(view.assignee.name, 'Senthil');
  assert.strictEqual(view.filer.name, 'Divya S');
  assert.strictEqual(view.overdue, true, 'no first reply and the reply time has passed');
  const replied = views().toStaffView(Object.assign({}, ticket, { firstReplyAt: ist('2026-11-26T11:00') }), { now: ist('2026-11-26T15:00'), cfg: CFG() });
  assert.strictEqual(replied.overdue, false);
  const waiting = views().toStaffView(Object.assign({}, ticket, { status: 'waiting' }), { now: ist('2026-12-20T15:00'), cfg: CFG() });
  assert.strictEqual(waiting.overdue, false, 'the clock is paused');
});

t.test('G1.2 unmigrated rows read with the new status and category', () => {
  const view = views().toStaffView({ _id: oid(), subject: 's', detail: 'd', status: 'In Progress', category: 'Timetable Issue', priority: 'Normal', createdAt: new Date() }, { now: new Date(), cfg: CFG() });
  assert.strictEqual(view.status, 'progress');
  assert.strictEqual(view.category, 'timetable');
  assert.strictEqual(view.categoryLabel, 'Timetable');
  assert.strictEqual(view.due, null);
  assert.strictEqual(view.overdue, false);
});

t.run().then(() => process.exit(process.exitCode || 0));
