/**
 * services/autogen/runner.js
 * Manages AutoGen worker pool, per-workspace active-run locks, FIFO queue, SharedArrayBuffer stop +
 * worker.terminate() escalation, fenced DB writes (bootId), boot recovery, and graceful shutdown.
 */
'use strict';

const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const mongoose = require('mongoose');
const config = require('../../config');
const M = require('../../models');
const ttAccess = require('../ttAccess');
const optionWorkspacesSvc = require('./optionWorkspaces');
const { getNextTrackId } = require('../../utils/requestIds');

async function generateRunTrackId() {
  try {
    if (ttAccess.isModelQueryable(M.Counter, 'findByIdAndUpdate')) {
      return await getNextTrackId('TR-TTAG');
    }
  } catch (_) {}
  const num = String(Math.floor(1000 + (crypto.randomBytes(2).readUInt16BE(0) % 9000)));
  return `TR-TTAG-${num}`;
}

const DEFAULT_WORKER_PATH = path.join(__dirname, 'worker.js');
const MAX_QUEUED = 10;

function makeError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function resolveMaxRestarts(runDoc, budgetMs) {
  const explicit = Number(runDoc && runDoc._maxRestarts);
  if (explicit > 0) return explicit;
  const ms = Number(budgetMs || 0);
  if (ms >= 240000) return 200;
  if (ms >= 120000) return 120;
  if (ms >= 45000) return 45;
  return Math.max(4, Math.min(20, Math.round(ms / 500)));
}

function createRunner(options = {}) {
  const RunModel = options.RunModel || M.AutoGenRun;
  const nodeId = options.nodeId || config.AUTOGEN_NODE_ID;
  const bootId = options.bootId || crypto.randomUUID();
  const multiInstance = options.multiInstance ?? config.AUTOGEN_MULTI_INSTANCE;
  const maxConcurrent = Math.max(1, Number(options.maxConcurrent ?? config.AUTOGEN_MAX_CONCURRENT ?? 2));
  const maxQueued = Math.max(1, Number(options.maxQueued ?? MAX_QUEUED));
  const maxRunMs = Math.max(50, Number(options.maxRunMs ?? config.AUTOGEN_MAX_RUN_MS ?? 300000));
  const minDiversityPct = Number(options.minDiversityPct ?? config.AUTOGEN_MIN_DIVERSITY_PCT ?? 20);
  const stopGraceMs = Math.max(50, Number(options.stopGraceMs ?? 2000));
  const workerScriptPath = options.workerScriptPath || DEFAULT_WORKER_PATH;
  const heartbeatIntervalMs = Math.max(100, Number(options.heartbeatIntervalMs ?? 2500));
  const staleLeaseMs = Math.max(1000, Number(options.staleLeaseMs ?? 30000));

  const activeWorkers = new Map(); // runIdStr -> entry
  const snapshotCache = new Map(); // runIdStr -> snapshot
  const maxRestartsCache = new Map(); // runIdStr -> maxRestarts override
  let onRunFinished = typeof options.onRunFinished === 'function' ? options.onRunFinished : null;
  let shuttingDown = false;
  let pumping = false;

  function setOnRunFinished(fn) {
    onRunFinished = typeof fn === 'function' ? fn : null;
  }

  /**
   * Conditional fenced write: old bootId or terminal docs match 0 documents and cannot overwrite state.
   */
  async function fencedUpdate(runId, expectedBootId, update, extraFilter = {}) {
    if (!RunModel || typeof RunModel.updateOne !== 'function') return { matchedCount: 0, modifiedCount: 0 };
    if (RunModel === M.AutoGenRun && !ttAccess.isModelQueryable(RunModel, 'updateOne')) {
      return { matchedCount: 0, modifiedCount: 0 };
    }
    const filter = {
      _id: runId,
      bootId: expectedBootId,
      status: { $in: ['queued', 'running'] },
      ...extraFilter
    };
    const finalUpdate = { ...update };
    finalUpdate.$inc = { ...(update.$inc || {}), seq: 1 };
    return RunModel.updateOne(filter, finalUpdate);
  }

  function nextFreeSlot() {
    const used = new Set();
    for (const entry of activeWorkers.values()) {
      used.add(entry.slot);
    }
    for (let s = 0; s < maxConcurrent; s++) {
      if (!used.has(s)) return s;
    }
    return null;
  }

  async function finalizeRun(runIdStr, entry, finalStatus, extraSet = {}, eventMsg = '') {
    if (entry.finalized) return;
    entry.finalized = true;

    clearTimeout(entry.ceilingTimer);
    clearTimeout(entry.stopTimer);
    clearInterval(entry.heartbeatTimer);
    clearInterval(entry.stopPollTimer);
    if (entry.worker) {
      try { entry.worker.unref(); } catch (_) {}
      try { entry.worker.terminate().catch(() => {}); } catch (_) {}
    }
    activeWorkers.delete(runIdStr);
    snapshotCache.delete(runIdStr);
    maxRestartsCache.delete(runIdStr);

    const terminalPhase = finalStatus === 'stopped' ? 'stopped' : (finalStatus === 'failed' ? 'failed' : 'done');
    const setFields = {
      status: finalStatus,
      activeKey: null,
      runnerSlot: null,
      completedAt: new Date(),
      'telemetry.phase': terminalPhase,
      ...extraSet
    };
    const update = { $set: setFields };
    if (eventMsg) {
      update.$push = {
        'telemetry.recentEvents': {
          $each: [{ seq: entry.nextEventSeq++, phase: terminalPhase, msg: String(eventMsg).slice(0, 290) }],
          $slice: -25
        }
      };
    }

    try {
      await fencedUpdate(runIdStr, bootId, update);
    } catch (err) {
      console.warn('[AutoGen Runner] finalizeRun write failed:', err && err.message ? err.message : err);
    }

    if (onRunFinished) {
      Promise.resolve(onRunFinished(runIdStr, finalStatus)).catch(() => {});
    }

    if (!shuttingDown) {
      setImmediate(() => {
        pumpQueue().catch((err) => {
          console.warn('[AutoGen Runner] pumpQueue after finalize failed:', err && err.message ? err.message : err);
        });
      });
    }
  }

  function triggerStopInternal(runIdStr, reason = 'user', stoppedBy = '') {
    const entry = activeWorkers.get(runIdStr);
    if (!entry || entry.finalized) return false;
    if (!entry.stopReason) entry.stopReason = reason;
    if (stoppedBy && !entry.stoppedBy) entry.stoppedBy = stoppedBy;

    if (entry.stopView) {
      Atomics.store(entry.stopView, 0, 1);
    }
    try {
      entry.worker.postMessage({ type: 'stop', reason });
    } catch (_) {}

    if (!entry.stopTimer) {
      entry.stopTimer = setTimeout(async () => {
        if (entry.finalized) return;
        try {
          await entry.worker.terminate();
        } catch (_) {}
        const status = entry.stopReason === 'ceiling' ? 'partial' : 'stopped';
        const msg = entry.stopReason === 'ceiling'
          ? 'Time budget ceiling reached; worker stopped with best partial output.'
          : 'Worker terminated after stop grace timeout.';
        await finalizeRun(runIdStr, entry, status, {
          stoppedBy: entry.stoppedBy || '',
          'telemetry.message': msg
        }, msg);
      }, stopGraceMs);
      if (entry.stopTimer.unref) entry.stopTimer.unref();
    }
    return true;
  }

  async function spawnWorkerForRun(runDoc, slot) {
    const runIdStr = String(runDoc._id);
    const snapshot = snapshotCache.get(runIdStr) || runDoc._snapshot;
    if (!snapshot) {
      snapshotCache.delete(runIdStr);
      maxRestartsCache.delete(runIdStr);
      try {
        await fencedUpdate(runIdStr, bootId, {
          $set: { status: 'failed', activeKey: null, runnerSlot: null, 'telemetry.phase': 'failed', 'telemetry.message': 'Missing workspace snapshot' }
        });
      } catch (err) {
        console.warn('[AutoGen Runner] Missing snapshot cleanup failed:', err && err.message ? err.message : err);
      }
      return;
    }

    const stopSab = new SharedArrayBuffer(4);
    const stopView = new Int32Array(stopSab);

    const budgetMs = Number(runDoc.timeBudgetMs) > 0
      ? Math.min(Number(runDoc.timeBudgetMs), maxRunMs)
      : maxRunMs;
    const resolvedMaxRestarts = resolveMaxRestarts(runDoc, budgetMs);

    const worker = new Worker(workerScriptPath, {
      workerData: {
        runId: runIdStr,
        bootId,
        snapshot,
        strategy: runDoc.strategy || 'overwrite',
        staffingMode: runDoc.staffingMode || 'keep',
        conditions: runDoc.conditions || [],
        seed: runDoc.seed || runDoc.trackId || runIdStr,
        maxRestarts: resolvedMaxRestarts,
        timeBudgetMs: budgetMs,
        minDiversityPct,
        stopSab
      }
    });

    const entry = {
      worker,
      slot,
      stopView,
      stopReason: null,
      stoppedBy: '',
      finalized: false,
      progressInFlight: false,
      nextEventSeq: 1,
      ceilingTimer: null,
      stopTimer: null,
      heartbeatTimer: null,
      stopPollTimer: null
    };
    activeWorkers.set(runIdStr, entry);

    entry.heartbeatTimer = setInterval(() => {
      if (entry.finalized) return;
      fencedUpdate(runIdStr, bootId, { $set: { heartbeatAt: new Date() } }).catch((err) => {
        console.warn('[AutoGen Runner] heartbeat write failed:', err && err.message ? err.message : err);
      });
    }, heartbeatIntervalMs);
    if (entry.heartbeatTimer.unref) entry.heartbeatTimer.unref();

    entry.stopPollTimer = setInterval(async () => {
      if (entry.finalized || entry.stopReason) return;
      try {
        const cur = await RunModel.findById(runIdStr).lean();
        if (!cur) return;
        if (cur.stopRequested) {
          triggerStopInternal(runIdStr, 'user', cur.stoppedBy || '');
        } else if (cur.bootId && cur.bootId !== bootId) {
          // Superseded by another coordinator/boot
          entry.stopReason = 'superseded';
          try { await worker.terminate(); } catch (_) {}
          entry.finalized = true;
          clearTimeout(entry.ceilingTimer);
          clearTimeout(entry.stopTimer);
          clearInterval(entry.heartbeatTimer);
          clearInterval(entry.stopPollTimer);
          activeWorkers.delete(runIdStr);
          snapshotCache.delete(runIdStr);
        }
      } catch (_) {}
    }, 500);
    if (entry.stopPollTimer.unref) entry.stopPollTimer.unref();

    entry.ceilingTimer = setTimeout(() => {
      if (entry.finalized) return;
      triggerStopInternal(runIdStr, 'ceiling', 'TimeBudget');
    }, budgetMs);
    if (entry.ceilingTimer.unref) entry.ceilingTimer.unref();

    worker.on('message', async (msg) => {
      if (!msg || entry.finalized) return;
      if (msg.type === 'progress') {
        if (entry.progressInFlight) return;
        entry.progressInFlight = true;
        try {
          const progressSet = {
            heartbeatAt: new Date(),
            attempts: Number(msg.iteration || 0),
            bestScore: Number(msg.prefScore || 0),
            'telemetry.phase': msg.phase || 'placing',
            'telemetry.iteration': Number(msg.iteration || 0),
            'telemetry.maxAttempts': Number(msg.maxAttempts || resolvedMaxRestarts),
            'telemetry.bestIteration': Number(msg.bestIteration || msg.iteration || 0),
            'telemetry.bestUnplacedPeriods': Number(msg.bestUnplacedPeriods ?? 0),
            'telemetry.totalPlaced': Number(msg.totalPlaced || 0),
            'telemetry.hardViolations': Number(msg.hardViolations || 0),
            'telemetry.prefScore': Number(msg.prefScore || 0),
            'telemetry.elapsedMs': Number(msg.elapsedMs || 0),
            'telemetry.message': String(msg.message || '').slice(0, 290)
          };
          if (msg.totalTarget != null) {
            progressSet['telemetry.totalTarget'] = Number(msg.totalTarget || 0);
          }
          await fencedUpdate(runIdStr, bootId, {
            $set: progressSet,
            $push: {
              'telemetry.recentEvents': {
                $each: [{ seq: entry.nextEventSeq++, phase: msg.phase || 'placing', msg: String(msg.message || '').slice(0, 290) }],
                $slice: -25
              }
            }
          });
        } catch (err) {
          console.warn('[AutoGen Runner] progress update failed:', err && err.message ? err.message : err);
        } finally {
          entry.progressInFlight = false;
        }
        return;
      }

      if (msg.type === 'done') {
        const res = msg.result || {};
        const classResults = Array.isArray(res.classResults) ? res.classResults : [];
        let finalStatus = 'completed';
        if (entry.stopReason === 'ceiling') finalStatus = 'partial';
        else if (entry.stopReason === 'user' || entry.stopReason === 'shutdown') finalStatus = 'stopped';
        else if (res.stoppedEarly) finalStatus = 'stopped';
        else if (Number(res.hardViolationCount || 0) > 0 || Number(res.unplacedCount || 0) > 0) finalStatus = 'partial';

        const summaryMsg = finalStatus === 'completed'
          ? `Generated 2 options per class (${classResults.length} class(es)) in ${res.attempts || 1} pass(es).`
          : `Finished (${finalStatus}) with ${res.attempts || 0} attempt(s).`;

        const donePlaced = Number(res.totalPlaced ?? 0);
        const doneTarget = Number(res.totalTarget ?? donePlaced);
        const bestUnplacedCount = Number(res.bestUnplacedPeriods ?? 0);
        await finalizeRun(runIdStr, entry, finalStatus, {
          attempts: Number(res.attempts || 0),
          bestScore: Number(res.bestScore ?? 0),
          classResults,
          'telemetry.iteration': Number(res.attempts || 0),
          'telemetry.maxAttempts': Number(res.maxAttempts || resolvedMaxRestarts),
          'telemetry.bestIteration': Number(res.bestIteration || res.attempts || 0),
          'telemetry.bestUnplacedPeriods': bestUnplacedCount,
          'telemetry.totalPlaced': donePlaced,
          'telemetry.totalTarget': doneTarget,
          'telemetry.hardViolations': Number(res.hardViolationCount || 0),
          'telemetry.prefScore': Number(res.bestScore ?? 0),
          'telemetry.elapsedMs': Number(res.elapsedMs || 0),
          'telemetry.message': summaryMsg
        }, summaryMsg);
        return;
      }

      if (msg.type === 'error') {
        const errMsg = String(msg.error || 'Worker solver error').slice(0, 290);
        await finalizeRun(runIdStr, entry, 'failed', { 'telemetry.message': errMsg }, errMsg);
      }
    });

    worker.on('error', async (err) => {
      const errMsg = String(err?.message || 'Worker thread crashed').slice(0, 290);
      await finalizeRun(runIdStr, entry, 'failed', { 'telemetry.message': errMsg }, errMsg);
    });

    worker.on('exit', async (code) => {
      if (entry.finalized) return;
      const finalStatus = entry.stopReason === 'ceiling'
        ? 'partial'
        : ((entry.stopReason === 'user' || entry.stopReason === 'shutdown') ? 'stopped' : (code === 0 ? 'completed' : 'failed'));
      const msg = finalStatus === 'failed' ? `Worker exited with code ${code}` : 'Worker stopped.';
      await finalizeRun(runIdStr, entry, finalStatus, { 'telemetry.message': msg }, msg);
    });
  }

  async function pumpQueue() {
    if (pumping || shuttingDown) return;
    pumping = true;
    const seenIds = new Set();
    try {
      while (!shuttingDown) {
        const slot = nextFreeSlot();
        if (slot === null) break;

        // Only claim queued runs present in our local snapshot cache (owned by this process)
        const nextDoc = await RunModel.findOne({ status: 'queued', nodeId, bootId }).sort({ queuedAt: 1, createdAt: 1 }).lean();
        if (!nextDoc) break;

        const runIdStr = String(nextDoc._id);
        if (activeWorkers.has(runIdStr) || seenIds.has(runIdStr)) break;
        seenIds.add(runIdStr);

        let claimed = null;
        try {
          claimed = await RunModel.findOneAndUpdate(
            { _id: nextDoc._id, status: 'queued', bootId },
            {
              $set: {
                status: 'running',
                runnerSlot: slot,
                startedAt: new Date(),
                heartbeatAt: new Date(),
                'telemetry.phase': 'placing',
                'telemetry.message': 'Solver started in background worker thread.'
              },
              $inc: { seq: 1 }
            },
            { returnDocument: 'after' }
          );
        } catch (err) {
          if (err && err.code === 11000) break;
          throw err;
        }
        if (!claimed || claimed.status !== 'running') break;

        // Convert Mongoose Document via .toObject() because `{ ...mongooseDoc }` strips prototype getter `_id`
        const plainClaimed = (claimed && typeof claimed.toObject === 'function') ? claimed.toObject() : claimed;
        const mergedDoc = {
          ...plainClaimed,
          _id: (plainClaimed && plainClaimed._id) || (claimed && claimed._id) || nextDoc._id,
          _snapshot: snapshotCache.get(runIdStr) || nextDoc._snapshot,
          _maxRestarts: maxRestartsCache.get(runIdStr) || nextDoc._maxRestarts
        };
        await spawnWorkerForRun(mergedDoc, slot);
      }
    } finally {
      pumping = false;
    }
  }

  /**
   * Enqueues a new AutoGen run atomically with workspace mutex (409) & queue capacity (429).
   */
  async function enqueueRun(runInput, snapshot) {
    if (shuttingDown) throw makeError(503, 'AUTOGEN_SHUTTING_DOWN', 'AutoGen runner is shutting down.');

    const wsKey = String(runInput.workspaceId);
    const existingActive = await RunModel.findOne({
      activeKey: wsKey,
      status: { $in: ['pending', 'queued', 'running'] }
    }).lean();
    if (existingActive) {
      throw makeError(409, 'AUTOGEN_ACTIVE_RUN', 'An AutoGen run is already active for this workspace.');
    }

    const queuedCount = await RunModel.countDocuments({ status: 'queued' });
    if (queuedCount >= maxQueued) {
      throw makeError(429, 'AUTOGEN_BUSY', 'AutoGen queue is currently full (10 queued). Please retry shortly.');
    }

    const budgetMap = M.TIME_BUDGET_MS_MAP || { auto: 0, '1m': 60000, '3m': 180000, '5m': 300000 };
    const requestedMs = Number(runInput.overrideBudgetMs) > 0
      ? Number(runInput.overrideBudgetMs)
      : (budgetMap[runInput.timeBudget || 'auto'] || maxRunMs);
    const timeBudgetMs = Math.min(requestedMs, maxRunMs);

    const payload = {
      trackId: runInput.trackId || (await generateRunTrackId()),
      workspaceId: runInput.workspaceId,
      deptId: runInput.deptId || (mongoose.Types.ObjectId.isValid(String(snapshot?.deptId)) ? snapshot.deptId : undefined),
      batch: runInput.batch || snapshot?.batch || '',
      scope: runInput.scope || snapshot?.scope || 'batch',
      targetClassId: runInput.targetClassId || null,
      targetClassIds: (snapshot?.targetClassIds || []).filter(id => mongoose.Types.ObjectId.isValid(String(id))),
      referenceClassIds: (snapshot?.referenceClassIds || []).filter(id => mongoose.Types.ObjectId.isValid(String(id))),
      strategy: runInput.strategy || 'overwrite',
      staffingMode: runInput.staffingMode || 'keep',
      saturdayMode: runInput.saturdayMode || 'Mode 1',
      timeBudget: runInput.timeBudget || 'auto',
      timeBudgetMs,
      conditions: runInput.conditions || [],
      subjectSetConfirmed: Boolean(runInput.subjectSetConfirmed),
      seed: String(runInput.seed || crypto.randomBytes(4).toString('hex')),
      status: 'queued',
      activeKey: wsKey,
      runnerSlot: null,
      nodeId,
      bootId,
      seq: 0,
      queuedAt: new Date(),
      queuePosition: queuedCount + 1,
      startedBy: runInput.startedBy || 'Coordinator',
      startedByUserId: runInput.startedByUserId || null,
      startedByEmail: runInput.startedByEmail || '',
      baseVersions: snapshot?.baseVersions || [],
      preflightSummary: runInput.preflightSummary || null,
      telemetry: {
        phase: 'queued',
        iteration: 0,
        maxAttempts: resolveMaxRestarts({ _maxRestarts: runInput.maxRestarts }, timeBudgetMs),
        totalPlaced: 0,
        totalTarget: 0,
        hardViolations: 0,
        prefScore: 0,
        elapsedMs: 0,
        message: 'Queued for background solver worker.',
        recentEvents: [{ seq: 0, phase: 'queued', msg: 'Run queued.' }]
      },
      classResults: [],
      applyState: { status: 'idle', lockToken: '' },
      notifications: { claimedAt: null, claimToken: '', inApp: { status: 'pending' }, email: { status: 'pending' } }
    };

    let created;
    try {
      created = await RunModel.create(payload);
    } catch (err) {
      if (err && err.code === 11000) {
        throw makeError(409, 'AUTOGEN_ACTIVE_RUN', 'An AutoGen run is already active for this workspace.');
      }
      throw err;
    }

    const runIdStr = String(created._id);
    if (!options.skipOptionWorkspaces) {
      try {
        const wsProv = await optionWorkspacesSvc.ensureOptionWorkspacesForRun(created, snapshot);
        if (wsProv && wsProv.ok && wsProv.optionWorkspaces) {
          created.optionWorkspaces = wsProv.optionWorkspaces;
        }
      } catch (err) {
        console.warn('[AutoGen Runner] Option workspace pre-provisioning skipped:', err && err.message ? err.message : err);
      }
    }
    snapshotCache.set(runIdStr, snapshot);
    if (runInput.maxRestarts) maxRestartsCache.set(runIdStr, runInput.maxRestarts);

    setImmediate(() => {
      pumpQueue().catch((err) => {
        console.warn('[AutoGen Runner] pumpQueue after enqueue failed:', err && err.message ? err.message : err);
      });
    });
    return created;
  }

  /**
   * Signals cooperative stop and escalates to worker.terminate() if unresponsive.
   */
  async function requestStop(runId, stoppedBy = 'Coordinator') {
    const runIdStr = String(runId);
    const cur = await RunModel.findById(runIdStr).lean();
    if (!cur) return null;

    if (!['pending', 'queued', 'running'].includes(cur.status)) {
      return cur;
    }

    if (cur.status === 'queued' && !activeWorkers.has(runIdStr)) {
      const updated = await RunModel.findOneAndUpdate(
        { _id: runIdStr, status: 'queued' },
        {
          $set: {
            status: 'stopped',
            activeKey: null,
            runnerSlot: null,
            stopRequested: true,
            stopRequestedAt: new Date(),
            stoppedBy,
            completedAt: new Date(),
            'telemetry.phase': 'stopped',
            'telemetry.message': 'Cancelled while queued.'
          },
          $inc: { seq: 1 }
        },
        { returnDocument: 'after' }
      );
      snapshotCache.delete(runIdStr);
      maxRestartsCache.delete(runIdStr);
      if (updated && onRunFinished) {
        Promise.resolve(onRunFinished(runIdStr, 'stopped')).catch(() => {});
      }
      return updated || cur;
    }

    await RunModel.updateOne(
      { _id: runIdStr, status: { $in: ['queued', 'running'] } },
      { $set: { stopRequested: true, stopRequestedAt: new Date(), stoppedBy }, $inc: { seq: 1 } }
    );
    triggerStopInternal(runIdStr, 'user', stoppedBy);
    return RunModel.findById(runIdStr).lean();
  }

  /**
   * Reclaims interrupted runs on server boot.
   * Single-instance mode (!multiInstance): fails ALL active runs owned by this nodeId immediately (even 1s-old heartbeat)
   * while leaving other nodes' runs untouched. Multi-instance mode only reclaims stale leases.
   */
  async function recoverOnBoot() {
    if (!RunModel || typeof RunModel.updateMany !== 'function') return { recovered: 0 };
    if (RunModel === M.AutoGenRun && !ttAccess.isModelQueryable(RunModel, 'updateMany')) return { recovered: 0 };

    const recoveryUpdate = {
      $set: {
        status: 'failed',
        activeKey: null,
        runnerSlot: null,
        bootId,
        completedAt: new Date(),
        'telemetry.phase': 'failed',
        'telemetry.message': 'Interrupted by server restart; please start a new run.'
      },
      $inc: { seq: 1 }
    };

    if (!multiInstance) {
      const hostEscaped = os.hostname().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const nodeFilter = !options.nodeId && nodeId === os.hostname()
        ? { $or: [{ nodeId }, { nodeId: new RegExp(`^${hostEscaped}-\\d+$`) }] }
        : { nodeId };
      const res = await RunModel.updateMany(
        { ...nodeFilter, status: { $in: ['pending', 'queued', 'running'] } },
        recoveryUpdate
      );
      const recovered = Number(res.modifiedCount || 0);
      if (recovered > 0) console.log(`[AutoGen Runner] Recovered ${recovered} interrupted run(s) on boot.`);
      return { recovered };
    }

    const staleBefore = new Date(Date.now() - staleLeaseMs);
    const res = await RunModel.updateMany(
      {
        status: { $in: ['pending', 'queued', 'running'] },
        $or: [
          { nodeId, bootId: { $ne: bootId } },
          { heartbeatAt: { $lt: staleBefore } },
          { heartbeatAt: null, queuedAt: { $lt: staleBefore } }
        ]
      },
      recoveryUpdate
    );
    const recovered = Number(res.modifiedCount || 0);
    if (recovered > 0) console.log(`[AutoGen Runner] Recovered ${recovered} stale run(s) on boot.`);
    return { recovered };
  }

  async function gracefulShutdown(timeoutMs = 2500) {
    shuttingDown = true;
    const entries = [...activeWorkers.entries()];
    for (const [runIdStr] of entries) {
      triggerStopInternal(runIdStr, 'shutdown', 'ServerShutdown');
    }
    if (!entries.length) return;
    await Promise.race([
      Promise.all(entries.map(([, e]) => new Promise(resolve => {
        if (e.finalized) return resolve();
        e.worker.once('exit', resolve);
      }))),
      new Promise(resolve => setTimeout(resolve, timeoutMs))
    ]);
    for (const [, e] of [...activeWorkers.entries()]) {
      try { await e.worker.terminate(); } catch (_) {}
      activeWorkers.clear();
    }
  }

  return {
    nodeId,
    bootId,
    enqueueRun,
    requestStop,
    fencedUpdate,
    recoverOnBoot,
    gracefulShutdown,
    setOnRunFinished,
    activeCount: () => activeWorkers.size
  };
}

const defaultRunner = createRunner();

module.exports = {
  createRunner,
  resolveMaxRestarts,
  ...defaultRunner
};
