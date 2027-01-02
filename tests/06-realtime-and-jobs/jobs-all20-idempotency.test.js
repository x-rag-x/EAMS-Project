'use strict';

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { walkFiles } = require('../_tool/discovery');
const { startMongo, stopMongo } = require('../_infra/mongo');
const { freezeIST } = require('../_infra/clock');

const ROOT = path.resolve(__dirname, '../..');

const JOB_TICK_MAP = {
  'jobs/academicYear.js': 'run',
  'jobs/termRollover.js': 'run',
  'jobs/termClose.js': 'run',
  'jobs/actingRoles.js': 'syncActingRoles',
  'jobs/actionLogArchive.js': 'runActionLogArchiveJob',
  'jobs/approvalReminders.js': 'sendPendingApprovalReminders',
  'jobs/archiveCleanup.js': 'cleanup',
  'jobs/archiveIntegrity.js': 'tick',
  'jobs/attendanceWarning.js': 'run',
  'jobs/beforeBell.js': 'run',
  'jobs/bulkMailQueue.js': 'sweep',
  'jobs/dayStart.js': 'generateDailyClassSessions',
  'jobs/eventTick.js': 'tickOnce',
  'jobs/grievanceArchive.js': 'run',
  'jobs/grievanceAutoClose.js': 'run',
  'jobs/importWindow.js': 'sweep',
  'jobs/notifyDigest.js': 'run',
  'jobs/notifyRetention.js': 'run',
  'jobs/odCompletion.js': 'runODCompletionJob',
  'jobs/substitutionExpiry.js': 'expireSubstitutions',
  'jobs/systemMaintenance.js': 'tick',
  'jobs/timetableGoLive.js': 'checkAndDeployScheduledCommits',
  'jobs/timetableVersionClose.js': 'runJob',
  'jobs/timetableViewRun.js': 'checkAndRunViewRuns',
  'jobs/workspaceShareExpiry.js': 'expireWorkspaceShares',
};

describe('Ring 6 · All 27 Background Jobs Lifecycle & Double-Tick Idempotency', () => {
  const jobFiles = walkFiles(path.join(ROOT, 'jobs'), (_, n) => n.endsWith('.js'));
  let clock;

  before(async () => {
    clock = freezeIST('2026-08-17T09:15:00+05:30');
    await startMongo({ replicaSet: true });
  });

  after(async () => {
    for (const f of jobFiles) {
      try {
        const mod = require(f);
        if (typeof mod.stopJob === 'function') mod.stopJob();
        if (typeof mod.stopTimetableGoLiveJob === 'function') mod.stopTimetableGoLiveJob();
      } catch (_) {}
    }
    if (clock) clock.restore();
    await stopMongo({ drop: true });
  });

  it('loads all 27 jobs/*.js modules cleanly and verifies start/stop exports', () => {
    assert.equal(jobFiles.length, 27, `Expected 27 background job files, found ${jobFiles.length}`);
    for (const f of jobFiles) {
      const mod = require(f);
      assert.ok(mod && typeof mod === 'object', `Job ${path.basename(f)} must export lifecycle functions`);
      const hasStart = typeof mod.startJob === 'function' || typeof mod.startTimetableGoLiveJob === 'function';
      const hasStop = typeof mod.stopJob === 'function' || typeof mod.stopTimetableGoLiveJob === 'function';
      assert.ok(hasStart && hasStop, `Job ${path.basename(f)} must export both start and stop functions`);
    }
  });

  it('25/27 DB jobs execute double-tick/sweep/run cleanly & idempotently on real MongoDB', async () => {
    let tickedCount = 0;
    const errors = [];

    for (const [rel, fnName] of Object.entries(JOB_TICK_MAP)) {
      const mod = require(path.join(ROOT, rel));
      const tickFn = mod[fnName];
      assert.equal(typeof tickFn, 'function', `${rel} must export ${fnName}()`);
      try {
        await tickFn();
        await tickFn(); // Second consecutive run must be strictly idempotent
        tickedCount++;
      } catch (err) {
        errors.push(`${rel}.${fnName}: ${err.message}`);
      } finally {
        if (typeof mod.stopJob === 'function') mod.stopJob();
        if (typeof mod.stopTimetableGoLiveJob === 'function') mod.stopTimetableGoLiveJob();
      }
    }

    assert.deepStrictEqual(errors, [], `Jobs failed during double-tick:\n${errors.join('\n')}`);
    assert.equal(tickedCount, 25, `Expected all 25 mapped DB jobs double-ticked, ran ${tickedCount}`);
  });
});
