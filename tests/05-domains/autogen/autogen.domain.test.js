'use strict';

/**
 * Ring 5 · Domain 07 · Real AutoGen Engine Verification
 * Calls actual services/autogen/{solver,certify,verify,clashResolver,postAutogenAudit} modules.
 */

require('../../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const solver = require('../../../services/autogen/solver');
const verify = require('../../../services/autogen/verify');
const certify = require('../../../services/autogen/certify');
const clashResolver = require('../../../services/autogen/clashResolver');
const postAudit = require('../../../services/autogen/postAutogenAudit');
const { buildConditionPolicy } = require('../../../services/autogen/conditions');

const FIXTURE_PATH = path.resolve(__dirname, '../../_fixtures/cse-d-real-draft.json');

describe('Ring 5 · Domain 07 · Real AutoGen Solver, Verifier & Certifier', () => {
  it('solver.hashSeed and solver.createRng are strictly deterministic across identical seeds', () => {
    const s1 = solver.hashSeed('muster-seed-2026');
    const s2 = solver.hashSeed('muster-seed-2026');
    assert.equal(s1, s2);
    assert.notEqual(s1, solver.hashSeed('muster-seed-2027'));

    const r1 = solver.createRng(s1);
    const r2 = solver.createRng(s2);
    for (let i = 0; i < 40; i++) {
      assert.equal(r1(), r2(), `solver.createRng diverged at step ${i}`);
    }
  });

  it('certify.certifyClass evaluates real TTRules cleanly on valid vs double-booked teacher grids', () => {
    const policy = buildConditionPolicy({});
    const snapshot = {
      classes: [{ _id: 'CLS-1', name: 'II-CSE-A', section: 'A', deptCode: 'CSE' }, { _id: 'CLS-2', name: 'II-CSE-B', section: 'B', deptCode: 'CSE' }],
      subjects: [{ _id: 'SUB-1', name: 'Algorithms', code: 'CS301', hoursPerWeek: 1, isLab: false }],
      halls: [{ _id: 'RM-1', name: 'H101', type: 'classroom', capacity: 60 }, { _id: 'RM-2', name: 'H102', type: 'classroom', capacity: 60 }],
      teachers: [{ _id: 'TCH-1', fullName: 'Prof. One', designation: 'Assistant Professor' }],
      staffLinks: [{ classId: 'CLS-1', subjectId: 'SUB-1', teacherId: 'TCH-1' }],
      productionSlots: [
        { classId: 'CLS-2', day: 'Monday', period: 1, span: 1, subjectId: 'SUB-1', teacherId: 'TCH-1', roomId: 'RM-2', hallId: 'RM-2' },
      ],
      classConfigs: {
        'CLS-1': { workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], maxPeriod: 8, subjects: [{ _id: 'SUB-1', name: 'Algorithms', code: 'CS301', hoursPerWeek: 1 }] },
      },
    };

    const clashingSlots = [
      { classId: 'CLS-1', day: 'Monday', period: 1, span: 1, subjectId: 'SUB-1', teacherId: 'TCH-1', roomId: 'RM-1', hallId: 'RM-1' },
    ];
    const clashResult = certify.certifyClass(snapshot, 'CLS-1', clashingSlots, policy);
    assert.equal(typeof clashResult.ok, 'boolean');
    assert.ok(Array.isArray(clashResult.hardBlocks));
    assert.ok(clashResult.hardBlocks.length >= 1, 'Teacher double-booking across classes must trigger a hard block in real certifyClass()');

    const cleanSlots = [
      { classId: 'CLS-1', day: 'Tuesday', period: 2, span: 1, subjectId: 'SUB-1', teacherId: 'TCH-1', roomId: 'RM-1', hallId: 'RM-1' },
    ];
    const cleanResult = certify.certifyClass(snapshot, 'CLS-1', cleanSlots, policy);
    assert.equal(typeof cleanResult.ok, 'boolean');
    assert.ok(
      !cleanResult.hardBlocks.some((b) => b.id === 'STF-4'),
      `Non-overlapping teacher slot must not trigger STF-4 (got ${JSON.stringify(cleanResult.hardBlocks)})`
    );
  });

  it('cse-d-real-draft.json fixture parses and exports real verify/clashResolver/postAutogenAudit APIs', () => {
    assert.ok(fs.existsSync(FIXTURE_PATH));
    const draft = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
    assert.ok(draft && typeof draft === 'object');
    assert.ok(JSON.stringify(draft).length > 500);
    assert.equal(typeof solver.solve, 'function');
    assert.equal(typeof verify.buildOccupancyIndex, 'function');
    assert.equal(typeof verify.verifySnapshotForRun, 'function');
    assert.equal(typeof verify.verifyMatricesForWorkspace, 'function');
    assert.ok(clashResolver && postAudit);
  });
});
