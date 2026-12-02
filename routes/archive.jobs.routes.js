'use strict';

/** Batches, drafts, dry run, run, receipt and undo. Mounted inside /api/archive, behind its guards. */
const express = require('express');
const { validate } = require('../middleware/validate');
const { registerParamChecks } = require('../middleware/paramChecks');
const S = require('../validation/archive.schema');
const M = require('../models');
const batches = require('../services/archive/batches');
const dryRun = require('../services/archive/dryRun');
const stepUp = require('../services/archive/stepUp');
const service = require('../services/archive/service');
const { UNDOABLE } = require('../services/archive/undo');
const { receiptPdf } = require('../services/archive/receipt');
const { acquireLock, releaseLock, isActive, STEPS } = require('../services/archive/runner');

const { ArchiveError } = batches;

/** Metadata only: never keys, Drive ids or anything about a person. */
const listView = a => ({
  archiveId: a.archiveId, kind: a.kind, batch: a.batch || '', deptCodes: a.deptCodes || [], classes: a.classesCount || 0,
  graduates: a.graduatesCount || 0, arrearsKept: a.arrearsKept || 0, records: a.records || 0, status: a.status,
  bytes: (a.parts || []).reduce((n, p) => n + (p.bytes || 0), 0), createdAt: a.createdAt, createdBy: a.createdBy,
  // What the receipt shows. The name, checksum and time say nothing about a person or a key.
  file: a.parts && a.parts[0] ? { name: a.parts[0].fileName, sha256: a.parts[0].sha256, verifiedAt: a.parts[0].verifiedAt } : null,
  undoUntil: a.undoUntil || null, integrity: a.integrity ? { lastAt: a.integrity.lastAt, ok: a.integrity.ok !== false } : null
});

module.exports = ({ view, edit, moduleOn, handle, userOf }) => {
  const router = express.Router();
  registerParamChecks(router);

  router.get('/batches', view, validate(S['GET /batches']), moduleOn, handle(async (req, res) => {
    res.json({ ok: true, data: await batches.list() });
  }));

  router.get('/', view, validate(S['GET /']), moduleOn, handle(async (req, res) => {
    const rows = await M.Archive.find({ status: { $ne: 'pending' } }).sort({ createdAt: -1 }).limit(200).lean();
    res.json({ ok: true, data: rows.map(listView) });
  }));

  router.post('/jobs', edit, validate(S['POST /jobs']), moduleOn, handle(async (req, res) => {
    const job = await batches.createJob(req.body, userOf(req));
    res.status(201).json({ ok: true, data: { id: String(job._id), batch: job.batch, status: job.status } });
  }));

  router.get('/jobs/:id', view, validate(S['GET /jobs/:id']), moduleOn, handle(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, data: await batches.view(req.params.id) });
  }));

  router.patch('/jobs/:id/students', edit, validate(S['PATCH /jobs/:id/students']), moduleOn, handle(async (req, res) => {
    res.json({ ok: true, data: await batches.setOutcomes(req.params.id, req.body.set, userOf(req)) });
  }));

  router.post('/jobs/:id/arrear-import', edit, validate(S['POST /jobs/:id/arrear-import']), moduleOn, handle(async (req, res) => {
    res.json({ ok: true, data: await batches.importArrears(req.params.id, req.body.registerNos, userOf(req)) });
  }));

  router.post('/jobs/:id/review', edit, validate(S['POST /jobs/:id/review']), moduleOn, handle(async (req, res) => {
    res.json({ ok: true, data: await dryRun.run(req.params.id) });
  }));

  router.post('/jobs/:id/run', edit, validate(S['POST /jobs/:id/run']), moduleOn, handle(async (req, res) => {
    const { stepUpId, typedBatch, attest } = req.body;
    const job = await batches.loadJob(req.params.id);
    if (typedBatch !== job.batch) throw new ArchiveError(400, 'WRONG_BATCH', 'The batch name does not match');
    if (attest !== true) throw new ArchiveError(400, 'NOT_ATTESTED', 'Confirm that the department has cleared this batch');
    if (!['ready', 'failed', 'running'].includes(job.status)) throw new ArchiveError(409, 'NOT_READY', 'Review the batch before archiving it');
    // Refuse early if another run holds the server lock, before the step-up is spent.
    await acquireLock(job._id, new Date());
    await releaseLock(job._id);
    await stepUp.consume(userOf(req), stepUpId, 'run');

    const { runner, background } = service.get();
    const running = runner.run(job._id, userOf(req));
    if (background) running.catch(err => console.warn('[archive] run stopped', err.code || err.name));
    else await running;
    res.status(202).json({ ok: true, data: { id: String(job._id) } });
  }));

  router.get('/jobs/:id/progress', view, validate(S['GET /jobs/:id/progress']), moduleOn, handle(async (req, res) => {
    const job = await batches.loadJob(req.params.id);
    const steps = job.steps && job.steps.length ? job.steps : STEPS.map(key => ({ key, state: 'todo' }));
    res.json({ ok: true, data: {
      status: job.status,
      // 'running' with nothing working on it: the server stopped part way, and the run can be resumed.
      stalled: job.status === 'running' && !isActive(job._id),
      batch: job.batch,
      startedBy: job.attestedBy || '',
      startedAt: job.attestedAt || null,
      archiveId: job.archiveId || null,
      steps: steps.map(s => ({ key: s.key, state: s.state, startedAt: s.startedAt, endedAt: s.endedAt, counts: s.counts, errorCode: s.errorCode || '' }))
    } });
  }));

  async function loadArchive(archiveId) {
    const archive = await M.Archive.findOne({ archiveId }).lean();
    if (!archive) throw new ArchiveError(404, 'NOT_FOUND', 'No such archive');
    return archive;
  }

  router.get('/:trackId/receipt.pdf', view, validate(S['GET /:trackId/receipt.pdf']), moduleOn, handle(async (req, res) => {
    const archive = await loadArchive(req.params.trackId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${archive.archiveId}-receipt.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    res.end(await receiptPdf(archive));
  }));

  router.post('/:trackId/undo', edit, validate(S['POST /:trackId/undo']), moduleOn, handle(async (req, res) => {
    const archive = await loadArchive(req.params.trackId);
    if (!UNDOABLE.includes(archive.status) || !archive.undoUntil || new Date(archive.undoUntil) < new Date()) {
      throw new ArchiveError(409, 'NOT_UNDOABLE', 'This archive can no longer be undone');
    }
    await stepUp.consume(userOf(req), req.body.stepUpId, 'undo');
    res.json({ ok: true, data: await service.get().undo.undo(archive.archiveId, userOf(req)) });
  }));

  return router;
};
