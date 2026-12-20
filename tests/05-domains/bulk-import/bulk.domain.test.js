'use strict';

require('../../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { startMongo, stopMongo, clearDatabase } = require('../../_infra/mongo');
const { getApp } = require('../../_infra/app');
const { mintAuthSession } = require('../../_infra/auth');
const M = require('../../../models');
const bulkSecret = require('../../../services/bulk/secret');
const { TRANSITIONS, transition, StateConflictError } = require('../../../services/bulk/stateMachine');
const { inspectFile, FileSafetyError } = require('../../../services/bulk/fileSafety');
const { csvCell } = require('../../../utils/csv');

const FIXTURE_XLSX = path.resolve(__dirname, '../../_fixtures/bulk/student.xlsx');

describe('Ring 5 · Domain 05 · Bulk Import (Secret, FileSafety, Real StateMachine, Sudo & Window Guards)', () => {
  let app;
  let student;
  let sudo;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    student = await mintAuthSession('student');
    sudo = await mintAuthSession('sudo');
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('bulk/secret AES-256-GCM seals with random IV, never leaks plaintext, and rejects tampered ciphertext', () => {
    const s1 = bulkSecret.seal('Stud#ab12cd34!');
    const s2 = bulkSecret.seal('Stud#ab12cd34!');
    assert.ok(!s1.includes('Stud#'), 'Sealed secret must not contain plaintext password');
    assert.notEqual(s1, s2, 'Each seal must use a fresh random IV');
    assert.equal(bulkSecret.open(s1), 'Stud#ab12cd34!');
    assert.throws(() => bulkSecret.open(s1.slice(0, -2) + 'AA'));
  });

  it('bulk/fileSafety accepts real .xlsx fixture and rejects macro .xlsm and fake zip payloads', async () => {
    assert.ok(fs.existsSync(FIXTURE_XLSX), 'Fixture tests/_fixtures/bulk/student.xlsx must exist');
    const realBuf = fs.readFileSync(FIXTURE_XLSX);
    const res = await inspectFile(realBuf, { fileName: 'student.xlsx', uploaderName: 'Admin' });
    assert.ok(Array.isArray(res.checks) && res.checks.length >= 1);

    await assert.rejects(
      () => inspectFile(realBuf, { fileName: 'evil.xlsm', uploaderName: 'Admin' }),
      (err) => err instanceof FileSafetyError && /macro/i.test(err.message)
    );

    await assert.rejects(
      () => inspectFile(Buffer.from('not-a-real-xlsx'), { fileName: 'spoofed.xlsx', uploaderName: 'Admin' }),
      (err) => err instanceof FileSafetyError
    );
  });

  it('bulk/stateMachine enforces atomic transitions and throws StateConflictError (409) on illegal jumps on real MongoDB', async () => {
    await clearDatabase();
    assert.deepEqual(TRANSITIONS.committed, [], 'committed must be a terminal state');
    assert.deepEqual(TRANSITIONS.cancelled, [], 'cancelled must be a terminal state');

    const batch = await M.BulkImportBatch.create({
      batchTrackId: 'TR-BULK-SM-1',
      status: 'draft',
      type: 'student',
      fileName: 'student.xlsx',
      uploadedBy: { userId: sudo.user._id, name: 'Sudo' },
    });

    const uploading = await transition(batch, 'uploading', { user: { name: 'Sudo' } });
    assert.equal(uploading.status, 'uploading');

    await assert.rejects(
      () => transition(batch._id, 'committed', { user: { name: 'Sudo' } }),
      (err) => err instanceof StateConflictError && err.status === 409
    );
  });

  it('blocks students from bulk sudo/window/batches and neutralizes formula cells', async () => {
    for (const p of ['/api/bulk/sudo', '/api/bulk/window', '/api/bulk/batches']) {
      const res = await request(app).get(p).set(student.authHeader);
      assert.ok([401, 403, 404].includes(res.status), `Student GET ${p} must be denied (got ${res.status})`);
    }
    for (const cell of ['=HYPERLINK("http://evil.test","click")', '+cmd|/C calc!A0', '-2+3', '@SUM(1+1)']) {
      assert.ok(!/^[=+\-@]/.test(String(csvCell(cell)).replace(/^"/, '')));
    }
    const meta = await request(app).get('/api/bulk/meta').set(sudo.authHeader);
    assert.notEqual(meta.status, 500);
  });
});
