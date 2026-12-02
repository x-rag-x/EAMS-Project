/**
 * tests/grievances/g13.test.js
 * Card G1.3: the grievance migration. No database.
 */
'use strict';

process.env.NODE_ENV = 'test';

const assert = require('assert');
const mongoose = require('mongoose');
const { suite } = require('../helpers/harness');
const { fakeModel } = require('../helpers/fakeModel');
const M = require('../../models');

const t = suite('Grievance migration (G1.3)');
const oid = () => new mongoose.Types.ObjectId();
const CSE = oid(), ECE = oid(), FILER = oid();
const day = s => new Date(s + 'T10:00:00+05:30');
const NOW = day('2026-12-01');

fakeModel(M.Department, [{ _id: CSE, name: 'Computer Science', code: 'CSE' }, { _id: ECE, name: 'Electronics', code: 'ECE' }]);
fakeModel(M.Teacher, [{ _id: FILER, deptId: ECE }]);
fakeModel(M.Counter);
fakeModel(M.Settings);
const messages = fakeModel(M.GrievanceMessage);
const row = (n, extra) => Object.assign({ _id: new mongoose.Types.ObjectId(String(n).padStart(24, '0')), subject: 'Subject ' + n, detail: 'd', priority: 'Normal', category: 'Other', teacherDept: '', resolutionNote: '' }, extra);
const grievances = fakeModel(M.Grievance, [
  row(3, { createdAt: day('2026-11-28'), status: 'Pending', teacherDept: 'CSE', category: 'Timetable Issue' }),
  row(1, { createdAt: day('2026-11-01'), status: 'Resolved', teacherId: FILER, resolutionNote: 'Fixed it', resolvedBy: 'Janani', resolvedAt: day('2026-11-02') }),
  row(2, { createdAt: day('2026-11-10'), status: 'Cancelled', teacherDept: 'Electronics', cancelledAt: day('2026-11-11') }),
  row(4, { createdAt: day('2026-11-30'), status: 'Resolved', resolvedAt: day('2026-11-30'), teacherDept: 'nowhere' }),
  row(5, { createdAt: day('2026-11-30'), status: 'In Progress' })
]);
const bySubject = n => grievances.find(g => g.subject === 'Subject ' + n);
const { migrate } = require('../../scripts/migrate-grievances');

t.test('G1.3 a dry run counts and writes nothing', async () => {
  const before = JSON.stringify(grievances);
  const counts = await migrate({ now: NOW });
  assert.strictEqual(counts.seen, 5);
  assert.strictEqual(counts.toMigrate, 5);
  assert.strictEqual(JSON.stringify(grievances), before);
  assert.strictEqual(messages.length, 0);
});

t.test('G1.3 apply maps statuses, numbers by filing date, sets the department and moves the note to a reply', async () => {
  const counts = await migrate({ apply: true, now: NOW });
  assert.strictEqual(counts.migrated, 5);
  assert.deepStrictEqual([1, 2, 3, 4, 5].map(n => bySubject(n).ticketNo), ['GRV-0001', 'GRV-0002', 'GRV-0003', 'GRV-0004', 'GRV-0005']);
  assert.deepStrictEqual([1, 2, 3, 4, 5].map(n => bySubject(n).status), ['closed', 'declined', 'new', 'resolved', 'progress']);
  assert.strictEqual(bySubject(2).decline.reason, 'other');
  assert.strictEqual(bySubject(3).category, 'timetable');
  assert.strictEqual(String(bySubject(3).deptId), String(CSE));
  assert.strictEqual(String(bySubject(2).deptId), String(ECE));
  assert.strictEqual(String(bySubject(1).deptId), String(ECE), 'falls back to the filer’s department');
  assert.strictEqual(bySubject(4).deptId, undefined);
  assert.ok(bySubject(3).due.resolveBy, 'open tickets get due times from when they were filed');
  assert.ok(bySubject(4).confirm.autoCloseAt, 'a recent resolve still closes by itself');
  assert.strictEqual(messages.length, 1);
  assert.strictEqual(messages[0].kind, 'reply');
  assert.strictEqual(messages[0].body, 'Fixed it');
  assert.strictEqual(messages[0].authorName, 'Janani');
});

t.test('G1.3 a second run changes nothing', async () => {
  const before = JSON.stringify(grievances);
  const counts = await migrate({ apply: true, now: NOW });
  assert.strictEqual(counts.migrated, 0);
  assert.strictEqual(counts.alreadyDone, 5);
  assert.strictEqual(JSON.stringify(grievances), before);
  assert.strictEqual(messages.length, 1);
});

t.run().then(() => process.exit(process.exitCode || 0));
