'use strict';

/**
 * The vault (Archive §7, card A2). Open for 15 minutes after a step-up, for that sign-in only
 * (A-S6). Every read is logged; no route ever returns the file or a key.
 */
const express = require('express');
const { validate } = require('../middleware/validate');
const { registerParamChecks } = require('../middleware/paramChecks');
const S = require('../validation/archive.schema');
const M = require('../models');
const { logAction } = require('../utils/logAction');
const stepUp = require('../services/archive/stepUp');
const service = require('../services/archive/service');
const vault = require('../services/archive/vault');
const { recordPdf } = require('../services/archive/recordPdf');
const { ArchiveError } = require('../services/archive/batches');
const countService = require('../services/countService');

const UNLOCK_MS = 15 * 60 * 1000;

module.exports = ({ view, edit, moduleOn, handle, userOf }) => {
  const router = express.Router();
  registerParamChecks(router);
  const drive = () => service.get().drive;

  router.use('/vault', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const sessionOf = req => ({ userId: String(req.user._id), sessionId: String(req.user.sessionId || '') });

  const unlocked = handle(async (req, res, next) => {
    const open = await M.VaultSession.findOne(Object.assign({ expiresAt: { $gt: new Date() } }, sessionOf(req))).lean();
    if (!open) throw new ArchiveError(423, 'VAULT_LOCKED', 'The vault is locked');
    next();
  });

  const noted = (req, action, archiveId = '', ref = '', resultCount = 0) => M.ArchiveAccess.create({
    userId: String(req.user._id), userName: req.user.name, sessionId: String(req.user.sessionId || ''), ip: req.ip,
    action, archiveId, ref, resultCount, at: new Date()
  });

  router.get('/vault/status', view, validate(S['GET /vault/status']), moduleOn, handle(async (req, res) => {
    const open = await M.VaultSession.findOne(Object.assign({ expiresAt: { $gt: new Date() } }, sessionOf(req))).lean();
    res.json({ ok: true, data: { unlocked: Boolean(open), expiresAt: open ? open.expiresAt : null } });
  }));

  router.post('/vault/unlock', view, validate(S['POST /vault/unlock']), moduleOn, handle(async (req, res) => {
    await stepUp.consume(userOf(req), req.body.stepUpId, 'unlock');
    await M.VaultSession.deleteMany(sessionOf(req));
    const expiresAt = new Date(Date.now() + UNLOCK_MS);
    await M.VaultSession.create(Object.assign({ expiresAt }, sessionOf(req)));
    await noted(req, 'unlock');
    await logAction(req.user.trackId || req.user._id, req.user.name, req.user.role, 'Vault Unlocked', '15 minutes', 'security', 'warn', req.ip, req.user.sessionId, { module: 'control', subType: 'action' });
    res.json({ ok: true, data: { expiresAt } });
  }));

  router.post('/vault/lock', view, validate(S['POST /vault/lock']), handle(async (req, res) => {
    await M.VaultSession.deleteMany(sessionOf(req));
    await noted(req, 'lock');
    res.json({ ok: true, data: { unlocked: false } });
  }));

  router.get('/vault/search', view, validate(S['GET /vault/search']), moduleOn, unlocked, handle(async (req, res) => {
    const data = await vault.search(drive(), req.query.q);
    await noted(req, 'search', '', '', data.length);
    res.json({ ok: true, data });
  }));

  router.get('/vault/:trackId/students', view, validate(S['GET /vault/:trackId/students']), moduleOn, unlocked, handle(async (req, res) => {
    const { data, archive } = await vault.roster(drive(), req.params.trackId);
    const page = req.query.page || 1;
    const all = data.students || data.grievances || [];
    await noted(req, 'list', archive.archiveId, '', all.length);
    res.json({ ok: true, data: all.slice((page - 1) * 100, page * 100), meta: { page, total: all.length, kind: archive.kind } });
  }));

  router.get('/vault/:trackId/classes', view, validate(S['GET /vault/:trackId/classes']), moduleOn, unlocked, handle(async (req, res) => {
    const { data, archive } = await vault.roster(drive(), req.params.trackId);
    await noted(req, 'list', archive.archiveId, 'classes', (data.classes || []).length);
    res.json({ ok: true, data: data.classes || [] });
  }));

  router.get('/vault/:trackId/students/:docId', view, validate(S['GET /vault/:trackId/students/:docId']), moduleOn, unlocked, handle(async (req, res) => {
    const archive = await vault.loadArchive(req.params.trackId);
    if (archive.kind === 'grievance') {
      const record = await vault.grievanceRecord(drive(), archive.archiveId, req.params.docId);
      await noted(req, 'open_student', archive.archiveId, req.params.docId);
      return res.json({ ok: true, data: record });
    }
    const { person, records } = await vault.studentRecord(drive(), archive.archiveId, req.params.docId);
    await noted(req, 'open_student', archive.archiveId, req.params.docId);
    res.json({ ok: true, data: { student: person, records, archiveId: archive.archiveId, archivedAt: archive.createdAt } });
  }));

  router.get('/vault/:trackId/classes/:docId', view, validate(S['GET /vault/:trackId/classes/:docId']), moduleOn, unlocked, handle(async (req, res) => {
    const data = await vault.classRecord(drive(), req.params.trackId, req.params.docId);
    await noted(req, 'open_class', req.params.trackId, req.params.docId);
    res.json({ ok: true, data });
  }));

  router.get('/vault/:trackId/students/:docId/export.pdf', view, validate(S['GET /vault/:trackId/students/:docId/export.pdf']), moduleOn, unlocked, handle(async (req, res) => {
    const { person, records, archive } = await vault.studentRecord(drive(), req.params.trackId, req.params.docId);
    await noted(req, 'export_pdf', archive.archiveId, req.params.docId);
    await logAction(req.user.trackId || req.user._id, req.user.name, req.user.role, 'Vault Record Exported', archive.archiveId, 'security', 'warn', req.ip, req.user.sessionId, { module: 'control', subType: 'export' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${archive.archiveId}-record.pdf"`);
    res.end(await recordPdf({ person, records, viewer: req.user.name }));
  }));

  router.post('/vault/:trackId/students/:docId/restore', edit, validate(S['POST /vault/:trackId/students/:docId/restore']), moduleOn, unlocked, handle(async (req, res) => {
    await stepUp.consume(userOf(req), req.body.stepUpId, 'restore');
    const { store } = service.get();
    const out = await vault.restoreStudent(drive(), req.params.trackId, req.params.docId, store ? { store } : {});
    await noted(req, 'restore', req.params.trackId, req.params.docId);
    await Promise.resolve(countService.modifyCount && countService.modifyCount('students', 1)).catch(() => {});
    await logAction(req.user.trackId || req.user._id, req.user.name, req.user.role, 'Student Restored From Vault', `${req.params.trackId}: ${out.trackId}`, 'security', 'warn', req.ip, req.user.sessionId, { module: 'control', subType: 'action' });
    res.json({ ok: true, data: { id: out.id } });
  }));

  router.get('/vault/:trackId/access-log', view, validate(S['GET /vault/:trackId/access-log']), moduleOn, unlocked, handle(async (req, res) => {
    const page = req.query.page || 1;
    const rows = await M.ArchiveAccess.find({ archiveId: req.params.trackId }).sort({ at: -1 }).skip((page - 1) * 50).limit(50).lean();
    res.json({ ok: true, data: rows.map(r => ({ at: r.at, who: r.userName, action: r.action, ref: r.ref, ip: r.ip, results: r.resultCount })), meta: { page } });
  }));

  return router;
};
