'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const M = require('../../models');
const { onAttendanceSaved } = require('../../utils/sessionHooks');
const { backups } = require('../../services/restoreSession');
const { windowSections, countUnassignedSections } = require('../../routes/bulk/window.routes');

let replSet;

test.before(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replSet.getUri());
});

test.after(async () => {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

test.beforeEach(async () => {
  const collections = mongoose.connection.collections;
  for (const k of Object.keys(collections)) {
    await collections[k].deleteMany({});
  }
});

test('BUG-062: correcting an already-saved register preserves original savedAt and onTime status', async () => {
  const firstAt = new Date('2026-12-27T00:05:00.000Z');
  const session = await M.ClassSession.create({
    date: '2026-12-27',
    classId: 'cls-bug062',
    className: '25-29 CSE-A',
    deptCode: 'CSE',
    periodNumber: 1,
    start: '00:00',
    end: '00:50',
    scheduledTeacher: { trackId: 'T-001', name: 'Dr. Alice' },
    attendance: {
      savedAt: firstAt,
      savedBy: 'Dr. Alice',
      minutesAfterStart: 5,
      onTime: true,
      present: 20,
      absent: 2,
      total: 22
    }
  });

  // Correction run long after the 10-minute deadline -> must stay onTime: true and keep first savedAt
  await onAttendanceSaved({
    sessionId: session._id,
    classId: 'cls-bug062',
    date: '2026-12-27',
    periodNumber: 1,
    savedBy: 'Dr. Bob',
    counts: { present: 21, absent: 1, total: 22 }
  });

  const fresh = await M.ClassSession.findById(session._id).lean();
  assert.equal(fresh.attendance.onTime, true);
  assert.equal(fresh.attendance.minutesAfterStart, 5);
  assert.equal(new Date(fresh.attendance.savedAt).toISOString(), firstAt.toISOString());
  assert.equal(fresh.attendance.savedBy, 'Dr. Alice');
  assert.ok(fresh.attendance.lastEditedAt instanceof Date);
  assert.equal(fresh.attendance.lastEditedBy, 'Dr. Bob');
  assert.equal(fresh.attendance.present, 21);
  assert.equal(fresh.attendance.absent, 1);
});

test('BUG-023: restoreSession.backups() omits failed and no-file backups', async () => {
  await M.BackupRecord.create([
    {
      backupId: 'BK_GOOD',
      createdAt: new Date('2026-12-15T02:00:00Z'),
      by: 'System',
      kind: 'Scheduled',
      type: 'scheduled',
      status: 'completed',
      sizeMB: 21.4,
      driveFileId: 'drive-file-123',
      collectionsCount: 10
    },
    {
      backupId: 'BK_FAILED',
      createdAt: new Date('2026-12-26T02:00:00Z'),
      by: 'System',
      kind: 'Scheduled',
      type: 'scheduled',
      status: 'failed',
      sizeMB: 0,
      driveFileId: '',
      error: 'The server stopped before this backup finished'
    },
    {
      backupId: 'BK_NOFILE',
      createdAt: new Date('2026-12-25T02:00:00Z'),
      by: 'System',
      kind: 'Scheduled',
      type: 'scheduled',
      status: 'completed',
      sizeMB: 0,
      driveFileId: ''
    }
  ]);

  const list = await backups();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'BK_GOOD');
});

test('BUG-021: windowSections and countUnassignedSections account for all classes without overlap', async () => {
  const dept = await M.Department.create({ name: 'Computer Science', code: 'CSE', trackId: 'DEPT-CSE' });
  const advisorId = new mongoose.Types.ObjectId();

  await M.Class.create([
    {
      name: '25-29 CSE-A',
      trackId: 'CLS-CSE-A',
      batch: '2025-2029',
      year: '1',
      sem: '1',
      deptId: dept._id,
      deptName: 'Computer Science',
      deptCode: 'CSE',
      advisorTeacherId: advisorId,
      advisorTeacherName: 'Dr. Alice'
    },
    {
      name: '25-29 CSE-B',
      trackId: 'CLS-CSE-B',
      batch: '2025-2029',
      year: '1',
      sem: '1',
      deptId: dept._id,
      deptName: 'Computer Science',
      deptCode: 'CSE',
      advisorTeacherId: null,
      secondaryAdvisorTeacherId: null
    },
    {
      name: '25-29 CSE-C',
      trackId: 'CLS-CSE-C',
      batch: '2025-2029',
      year: '1',
      sem: '1',
      deptId: dept._id,
      deptName: 'Computer Science',
      deptCode: 'CSE',
      advisorTeacherId: null,
      secondaryAdvisorTeacherId: null
    }
  ]);

  const info = { deptIds: [String(dept._id)], opensAt: new Date('2026-01-01T00:00:00Z') };
  const [sections, unassigned] = await Promise.all([windowSections(info), countUnassignedSections(info)]);
  assert.equal(sections.length, 1);
  assert.equal(unassigned, 2);
  assert.equal(sections.length + unassigned, 3);
});

test('BUG-088: pending_approval query excludes withdrawn, rejected, and approved commits', async () => {
  const deptId = new mongoose.Types.ObjectId();
  const base = {
    type: 'workspace',
    message: 'Test commit',
    approvals: [{ deptId, deptName: 'CSE', status: 'pending' }]
  };
  await M.TimetableCommit.create([
    { ...base, trackId: 'TT-2026-000101', seq: 101, status: 'pending_approval' },
    { ...base, trackId: 'TT-2026-000102', seq: 102, status: 'withdrawn' },
    { ...base, trackId: 'TT-2026-000103', seq: 103, status: 'rejected' },
    { ...base, trackId: 'TT-2026-000104', seq: 104, status: 'approved' }
  ]);

  const found = await M.TimetableCommit.find({
    status: 'pending_approval',
    approvals: { $elemMatch: { status: 'pending', deptId } }
  }).lean();

  assert.equal(found.length, 1);
  assert.equal(found[0].trackId, 'TT-2026-000101');
});
