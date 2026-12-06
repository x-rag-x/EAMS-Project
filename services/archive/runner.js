'use strict';

/**
 * The archive run (muster-features Archive §5, cards A1.3 and A1.4).
 * Nothing is removed until the uploaded copy has been downloaded again, its checksum matched and
 * every chunk decrypted and counted (A-S4). Each stage is remembered on the job, so a stopped run
 * resumes where it was (A-S10).
 */
const M = require('../../models');
const notices = require('../notify');
const audience = require('../notify/audience');
const { logAction } = require('../../utils/logAction');
const C = require('./crypto');
const content = require('./content');
const snapshot = require('./snapshot');
const { buildContext, modelByName } = require('./context');
const { mongoStore } = require('./store');
const { ArchiveError, loadJob } = require('./batches');
const countService = require('../countService');

const STEPS = ['lock', 'export', 'snapshot', 'encrypt', 'upload', 'verify', 'remove', 'index', 'finish'];
const RUNNABLE = ['ready', 'failed', 'running'];
const REMOVING = ['verified', 'removed', 'indexed'];
const LOCK_MS = 2 * 60 * 60 * 1000;
const UNDO_DAYS = 7;
const BATCH = 500;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function retry(times, backoffMs, fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= times) throw err;
      await sleep(backoffMs * attempt);
    }
  }
}

// Jobs this server is working on right now. A stored lock for the same job alone means a stopped
// run that may be resumed; this tells the two apart.
const active = new Set();
const busy = () => new ArchiveError(409, 'BUSY', 'Another archive is running');

/** One run at a time across the server (A-S9). */
async function acquireLock(jobId, now) {
  const key = String(jobId);
  if (active.has(key)) throw busy();
  active.add(key);
  try {
    await storeLock(key, now);
  } catch (err) {
    active.delete(key);
    throw err;
  }
}

async function storeLock(jobId, now) {
  const held = await M.ArchiveLock.findById('run').lean();
  if (held && held.jobId !== jobId && new Date(held.expiresAt) > now) throw busy();
  const expiresAt = new Date(now.getTime() + LOCK_MS);
  if (held) {
    const taken = await M.ArchiveLock.updateOne({ _id: 'run', jobId: held.jobId }, { $set: { jobId, expiresAt } });
    if (!taken.matchedCount) throw busy();
    return;
  }
  try {
    await M.ArchiveLock.create({ _id: 'run', jobId, expiresAt });
  } catch (err) {
    if (err.code === 11000) throw busy();
    throw err;
  }
}
async function releaseLock(jobId) {
  try {
    await M.ArchiveLock.deleteOne({ _id: 'run', jobId: String(jobId) });
  } finally {
    active.delete(String(jobId));
  }
}

async function nextArchiveId(prefix = 'MSTR-ARC') {
  const counter = await M.Counter.findByIdAndUpdate('archiveNo', { $inc: { seq: 1 } }, { returnDocument: 'after', upsert: true });
  return `${prefix}-${String(counter.seq).padStart(4, '0')}`;
}

function createRunner({ drive, store = mongoStore, now = () => new Date(), backoffMs = 2000 } = {}) {
  const save = (job, set) => {
    Object.assign(job, set);
    return M.ArchiveJob.updateOne({ _id: job._id }, { $set: set });
  };

  async function step(job, key, fn) {
    const steps = job.steps && job.steps.length ? job.steps.map(s => Object.assign({}, s)) : STEPS.map(k => ({ key: k, state: 'todo' }));
    const mine = steps.find(s => s.key === key);
    Object.assign(mine, { state: 'running', startedAt: now(), endedAt: null, errorCode: '' });
    await save(job, { steps });
    try {
      const counts = await fn();
      Object.assign(mine, { state: 'done', endedAt: now(), counts: counts || null });
      await save(job, { steps });
    } catch (err) {
      Object.assign(mine, { state: 'failed', endedAt: now(), errorCode: String(err.code || 'FAILED').slice(0, 64) });
      await save(job, { steps });
      throw err;
    }
  }

  /** Uploads, makes private and reads back one file. `check(buffer)` must throw if it is wrong. */
  async function putAndCheck(job, buffer, name, appProperties, check) {
    const { fileId } = await retry(3, backoffMs, () => drive.upload(buffer, name, appProperties));
    const uploaded = [...((job.state && job.state.uploaded) || []), fileId];
    await save(job, { state: Object.assign({}, job.state, { uploaded }) });
    await drive.assertPrivate(fileId);
    const back = await drive.download(fileId);
    if (C.sha256(back) !== C.sha256(buffer)) throw new ArchiveError(502, 'CHECKSUM', 'The uploaded copy does not match');
    await check(back);
    return fileId;
  }

  /** Stages up to 'verified': everything is read, copied and checked, and nothing is changed. */
  async function copy(job, by, keys) {
    let ctx;
    await step(job, 'lock', async () => {
      ctx = await buildContext(job);
      if (!ctx.graduates.length || ctx.graduates.length + ctx.arrears.length !== ctx.students.length) {
        throw new ArchiveError(409, 'NOT_READY', 'Every student needs an outcome before archiving');
      }
      await M.Class.updateMany({ _id: { $in: ctx.classIds } }, { $set: { archiveLock: String(job._id) } });
    });

    const archiveId = job.archiveId || await nextArchiveId();
    await save(job, { archiveId });

    let docs;
    let original;
    await step(job, 'export', async () => {
      docs = await content.collect(ctx);
      original = {
        classes: await M.Class.find({ _id: { $in: ctx.classIds } }).lean(),
        arrears: await M.Student.find({ _id: { $in: ctx.arrearIds } }).lean(),
        arrearTotals: await M.StudentAttendance.find({ studentTrackId: { $in: ctx.arrearTrackIds } }).lean()
      };
      return Object.fromEntries(Object.entries(docs).map(([model, list]) => [model, list.length]));
    });

    const { chunks, refs, expected } = content.buildChunks(ctx, docs);

    await step(job, 'snapshot', async () => {
      const buffer = snapshot.seal({
        batch: ctx.batch, classIds: ctx.classIds, arrearIds: ctx.arrearIds, arrearTrackIds: ctx.arrearTrackIds,
        graduateIds: ctx.graduateIds, graduateTrackIds: ctx.graduateTrackIds,
        docs, original, index: content.indexEntries(ctx, refs, keys)
      });
      const fileId = await putAndCheck(job, buffer, `${archiveId}.snapshot`, { musterArchive: archiveId, part: 'snapshot' }, back => { snapshot.open(back); });
      await save(job, { snapshotRef: { fileId } });
    });

    let vault;
    await step(job, 'encrypt', async () => { vault = C.buildVault({ archiveId, partNo: 1, chunks }, keys); });

    const fileName = `${archiveId}.p1.mvault`;
    let fileId;
    await step(job, 'upload', async () => {
      fileId = (await retry(3, backoffMs, () => drive.upload(vault.buffer, fileName, { musterArchive: archiveId, part: '1' }))).fileId;
      await save(job, { state: Object.assign({}, job.state, { uploaded: [...((job.state && job.state.uploaded) || []), fileId] }) });
      await drive.assertPrivate(fileId);
    });

    await step(job, 'verify', async () => {
      const meta = await drive.metadata(fileId);
      const back = await drive.download(fileId);
      if (meta.size !== vault.buffer.length || C.sha256(back) !== vault.sha256) throw new ArchiveError(502, 'CHECKSUM', 'The uploaded copy does not match');
      const found = content.countVault(C.openVault(back, vault.wrappedKey, keys));
      for (const model of new Set([...Object.keys(expected), ...Object.keys(found)])) {
        if (expected[model] !== found[model]) throw new ArchiveError(502, 'COUNT_MISMATCH', 'The archive does not hold every record');
      }
      // Nothing may have appeared or gone since the export.
      for (const entry of content.moving()) {
        const live = await modelByName(entry.model).countDocuments(entry.select(ctx));
        if (live !== docs[entry.model].length) throw new ArchiveError(409, 'CHANGED', 'Records changed while archiving. Run it again');
      }
      const depts = [...new Set(ctx.classes.map(c => c.deptCode || c.deptName).filter(Boolean))];
      await M.Archive.findOneAndUpdate({ archiveId }, { $set: {
        archiveId, kind: 'batch', batch: ctx.batch, deptCodes: depts, status: 'pending', createdBy: by.name,
        classesCount: ctx.classes.length, graduatesCount: ctx.graduates.length, arrearsKept: ctx.arrears.length,
        records: Object.values(found).reduce((a, b) => a + b, 0),
        parts: [{
          partNo: 1, driveFileId: fileId, fileName, bytes: vault.buffer.length, sha256: vault.sha256, md5: meta.md5Checksum,
          keyId: keys.keyId, wrappedKey: vault.wrappedKey, headerHmac: vault.headerHmac, chunks: vault.chunks,
          uploadedAt: now(), verifiedAt: now()
        }]
      } }, { upsert: true });
      await save(job, { state: Object.assign({}, job.state, { stage: 'verified' }) });
      return found;
    });
  }

  /** Removal works only from the snapshot's ids, never from a broad query. */
  async function remove(job, snap) {
    const removed = {};
    for (const entry of content.moving()) {
      const model = modelByName(entry.model);
      const list = snap.docs[entry.model] || [];
      if (entry.action === 'pull') {
        for (const doc of list) {
          const matches = item => entry.matches(item, snap);
          await store.replace(model, Object.assign({}, doc, { [entry.array]: (doc[entry.array] || []).filter(item => !matches(item)) }));
        }
      } else {
        const ids = list.map(d => d._id);
        for (let i = 0; i < ids.length; i += BATCH) await store.remove(model, ids.slice(i, i + BATCH));
      }
      removed[entry.model] = list.length;
    }
    await M.Student.updateMany({ _id: { $in: snap.arrearIds } }, { $set: { arrearOf: snap.batch }, $unset: { trust: 1 } });
    await M.StudentAttendance.updateMany({ studentTrackId: { $in: snap.arrearTrackIds } }, { $set: { frozenAt: now() } });
    await M.Class.updateMany({ _id: { $in: snap.classIds } }, { $set: { status: 'archived', archiveId: job.archiveId, archivedAt: now(), archiveLock: null } });
    return removed;
  }

  async function execute(job, by, keys) {
    if (!REMOVING.includes(job.state && job.state.stage)) await copy(job, by, keys);

    const snap = snapshot.open(await drive.download(job.snapshotRef.fileId));

    if (job.state.stage === 'verified') {
      await step(job, 'remove', async () => {
        const removed = await remove(job, snap);
        const ledger = removed.TrustEvent || 0;
        await logAction(by.id, by.name, 'teacher', 'Trust Ledger Entries Archived', `${job.archiveId}: ${ledger} ledger lines moved to the vault`, 'security', 'warn', by.ip || '', by.sessionId || '', { module: 'control', subType: 'action' });
        await save(job, { state: Object.assign({}, job.state, { stage: 'removed' }) });
        return removed;
      });
    }
    if (job.state.stage === 'removed') {
      await step(job, 'index', async () => {
        await M.ArchiveIndex.deleteMany({ archiveId: job.archiveId });
        await M.ArchiveIndex.insertMany(snap.index.map(e => Object.assign({ archiveId: job.archiveId, partNo: 1 }, e)));
        await save(job, { state: Object.assign({}, job.state, { stage: 'indexed' }) });
        return { entries: snap.index.length };
      });
    }
    await step(job, 'finish', async () => {
      const undoUntil = new Date(now().getTime() + UNDO_DAYS * 86400000);
      await M.Archive.updateOne({ archiveId: job.archiveId }, { $set: { status: 'active', undoUntil } });
      await save(job, { status: 'done' });
    });
    if (countService.recountAll) {
      await Promise.resolve(countService.recountAll(by?.id || by?.name || 'archive')).catch(() => {});
    }
    if (countService.invalidateCountCache) countService.invalidateCountCache();
    await M.ArchiveAccess.create({ userId: by.id, userName: by.name, sessionId: by.sessionId, ip: by.ip, action: 'run', archiveId: job.archiveId, at: now() });
    await logAction(by.id, by.name, 'teacher', 'Batch Archived', `${job.archiveId} batch ${job.batch}`, 'security', 'warn', by.ip || '', by.sessionId || '', { module: 'control', subType: 'action' });
    try {
      await notices.notify('sys.archive_done', {
        actor: { model: 'System', name: 'Muster', roleKey: 'sys' },
        to: [audience.sudoAdmins(), audience.userRef(by.id)],
        subject: { kind: 'archive', id: job.archiveId, label: `${job.archiveId} ${job.batch}` },
        params: { label: `${job.archiveId} ${job.batch}` }
      });
    } catch (err) {
      console.warn('[archive] notice failed', err.name);
    }
  }

  /** Runs or resumes a job to the end. Throws if it stops; the job then says where. */
  async function run(jobId, by) {
    const job = await loadJob(jobId);
    if (job.status === 'done') return job;
    if (!RUNNABLE.includes(job.status)) throw new ArchiveError(409, 'NOT_READY', 'Review the batch before archiving it');
    const keys = C.loadKeys();
    snapshot.requireKey();
    await acquireLock(job._id, now());
    try {
      const resuming = REMOVING.includes(job.state && job.state.stage);
      await save(job, { status: 'running', attestedBy: by.name, attestedAt: now(), ...(resuming ? {} : { steps: [], state: { uploaded: [] } }) });
      await execute(job, by, keys);
      await releaseLock(job._id);
      return job;
    } catch (err) {
      const removing = REMOVING.includes(job.state && job.state.stage);
      if (!removing) {
        // Nothing was removed: tidy up the Drive copies and free the classes.
        for (const fileId of (job.state && job.state.uploaded) || []) await drive.trash(fileId).catch(() => {});
        await M.Class.updateMany({ _id: { $in: job.classIds }, archiveLock: String(job._id) }, { $set: { archiveLock: null } });
      }
      await save(job, { status: 'failed' });
      await releaseLock(job._id);
      await logAction(by.id, by.name, 'teacher', 'Archive Run Stopped', `${job.archiveId || job.batch}: ${String(err.code || 'FAILED')}`, 'security', 'error', by.ip || '', by.sessionId || '', { module: 'control', subType: 'action' });
      throw err;
    }
  }

  return { run };
}

const isActive = jobId => active.has(String(jobId));

module.exports = { createRunner, isActive, acquireLock, releaseLock, nextArchiveId, retry, STEPS, UNDO_DAYS };
