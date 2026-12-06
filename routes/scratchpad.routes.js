/**
 * routes/scratchpad.routes.js
 * Mounted at /api/timetable/user-scratchpad via routes/timetable.routes.js.
 * Implements SCR-1..4, SCR-8 (AES-256-GCM + offline item merge), SCR-9 (tab/note sharing).
 */
'use strict';

const express = require('express');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/scratchpad.schema');
const { scratchpadLimiter, scratchpadShareLimiter } = require('../utils/rateLimiters');
const { logAction } = require('../utils/logAction');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { ScratchpadCryptoError } = require('../utils/scratchpadCrypto');
const scratchpadService = require('../services/scratchpadService');

function sendError(res, err, fallbackMsg) {
  if (err instanceof ScratchpadCryptoError || err instanceof scratchpadService.ScratchpadHttpError) {
    const errorText = err.message;
    return res.status(err.statusCode).json({
      error: errorText,
      code: err.code,
      ...(err.details ? { details: err.details } : {})
    });
  }
  console.error('[Scratchpad Error]:', err);
  return res.status(500).json({ error: fallbackMsg });
}

async function requireScratchpadAccess(req, res, next) {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthorized user.' });
    }
    if (req.user.role === 'student' || req.user.kind === 'student') {
      logAction(
        String(req.user.trackId || req.user._id || 'STUDENT'),
        String(req.user.name || req.user.username || 'Student'),
        'student',
        'SCRATCHPAD_ACCESS_DENIED',
        'Refused student access to Workspace Scratchpad (Rule VIEW-2, SCR-1)',
        'security',
        'warning',
        req.ip,
        req.user.sessionId || '',
        { module: 'timetable', subType: 'scratchpad-denied' }
      ).catch(() => {});
      return res.status(403).json({
        error: 'Students do not have Workspace Scratchpad access (Rule VIEW-2, SCR-1).',
        code: 'SCR-1'
      });
    }

    const allowed = await scratchpadService.hasStandingTimetableAccess(req.user);
    if (!allowed) {
      logAction(
        String(req.user.trackId || req.user._id || 'STAFF'),
        String(req.user.name || req.user.username || 'Staff'),
        String(req.user.role || 'teacher'),
        'SCRATCHPAD_ACCESS_DENIED',
        'Refused scratchpad access: user lacks standing timetable page access (Rule SCR-1)',
        'security',
        'warning',
        req.ip,
        req.user.sessionId || '',
        { module: 'timetable', subType: 'scratchpad-denied' }
      ).catch(() => {});
      return res.status(403).json({
        error: 'Timetable page access is required for Workspace Scratchpad (Rule SCR-1).',
        code: 'SCR-1'
      });
    }
    return next();
  } catch (err) {
    return sendError(res, err, 'Failed to verify scratchpad access');
  }
}

router.get('/', authMiddleware, validate(S['GET /']), scratchpadLimiter, requireScratchpadAccess, async (req, res) => {
  try {
    const data = await scratchpadService.getPersonalScratchpad(req.user);
    res.json({ ok: true, data });
  } catch (err) {
    sendError(res, err, 'Failed to fetch user scratchpad');
  }
});

router.put('/', authMiddleware, validate(S['PUT /']), scratchpadLimiter, requireScratchpadAccess, async (req, res) => {
  try {
    const data = await scratchpadService.syncPersonalScratchpad(req.user, req.body);
    logAction(
      String(req.user.trackId || req.user._id || ''),
      String(req.user.name || req.user.username || 'Staff'),
      String(req.user.role || 'teacher'),
      'SCRATCHPAD_SYNCED',
      `Synced scratchpad (${data.notes.length} notes, ${data.savedSlots.length} saved slots, ${data.clipboardHistory.length} clipboard)`,
      'data',
      'info',
      req.ip,
      req.user.sessionId || '',
      { module: 'timetable', subType: 'scratchpad-sync' }
    ).catch(() => {});
    res.json({ ok: true, message: 'Scratchpad synced successfully.', data });
  } catch (err) {
    sendError(res, err, 'Failed to update user scratchpad');
  }
});

router.get('/share-candidates', authMiddleware, validate(S['GET /share-candidates']), scratchpadLimiter, requireScratchpadAccess, async (req, res) => {
  try {
    const q = sanitizeToString(req.query.q || '').trim();
    const candidates = await scratchpadService.listShareCandidates(req.user, q);
    res.json({ ok: true, data: { candidates } });
  } catch (err) {
    sendError(res, err, 'Failed to load scratchpad share candidates');
  }
});

router.get('/shares', authMiddleware, validate(S['GET /shares']), scratchpadLimiter, requireScratchpadAccess, async (req, res) => {
  try {
    const data = await scratchpadService.listUserShares(req.user);
    res.json({ ok: true, data });
  } catch (err) {
    sendError(res, err, 'Failed to fetch scratchpad shares');
  }
});

router.post('/shares', authMiddleware, validate(S['POST /shares']), scratchpadShareLimiter, requireScratchpadAccess, async (req, res) => {
  try {
    const { share, created } = await scratchpadService.createOrUpdateShare(req.user, req.body);
    logAction(
      String(req.user.trackId || req.user._id || ''),
      String(req.user.name || req.user.username || 'Staff'),
      String(req.user.role || 'teacher'),
      created ? 'SCRATCHPAD_SHARE_CREATED' : 'SCRATCHPAD_SHARE_UPDATED',
      `Shared scratchpad (${share.scopeType}, level=${share.level}) with ${share.recipientName}`,
      'security',
      'info',
      req.ip,
      req.user.sessionId || '',
      { module: 'timetable', subType: 'scratchpad-share', targetId: String(share.recipientId) }
    ).catch(() => {});
    res.status(created ? 201 : 200).json({
      ok: true,
      message: created ? 'Scratchpad shared (no email sent).' : 'Scratchpad share updated.',
      data: { share }
    });
  } catch (err) {
    sendError(res, err, 'Failed to share scratchpad');
  }
});

router.patch('/shares/:shareId', authMiddleware, validate(S['PATCH /shares/:shareId']), scratchpadShareLimiter, requireScratchpadAccess, async (req, res) => {
  try {
    const share = await scratchpadService.updateShare(req.user, req.params.shareId, req.body);
    logAction(
      String(req.user.trackId || req.user._id || ''),
      String(req.user.name || req.user.username || 'Staff'),
      String(req.user.role || 'teacher'),
      'SCRATCHPAD_SHARE_UPDATED',
      `Updated scratchpad share ${String(share._id)} (level=${share.level})`,
      'security',
      'info',
      req.ip,
      req.user.sessionId || '',
      { module: 'timetable', subType: 'scratchpad-share' }
    ).catch(() => {});
    res.json({ ok: true, message: 'Scratchpad share updated.', data: { share } });
  } catch (err) {
    sendError(res, err, 'Failed to update scratchpad share');
  }
});

router.delete('/shares/:shareId', authMiddleware, validate(S['DELETE /shares/:shareId']), scratchpadShareLimiter, requireScratchpadAccess, async (req, res) => {
  try {
    const share = await scratchpadService.revokeShare(req.user, req.params.shareId);
    logAction(
      String(req.user.trackId || req.user._id || ''),
      String(req.user.name || req.user.username || 'Staff'),
      String(req.user.role || 'teacher'),
      'SCRATCHPAD_SHARE_REVOKED',
      `Revoked scratchpad share ${String(share._id)}`,
      'security',
      'info',
      req.ip,
      req.user.sessionId || '',
      { module: 'timetable', subType: 'scratchpad-share-revoke' }
    ).catch(() => {});
    res.json({ ok: true, message: 'Scratchpad share removed.', data: { share } });
  } catch (err) {
    sendError(res, err, 'Failed to remove scratchpad share');
  }
});

router.get('/shared/:shareId', authMiddleware, validate(S['GET /shared/:shareId']), scratchpadLimiter, requireScratchpadAccess, async (req, res) => {
  try {
    const data = await scratchpadService.getSharedScratchpad(req.user, req.params.shareId);
    res.json({ ok: true, data });
  } catch (err) {
    sendError(res, err, 'Failed to load shared scratchpad');
  }
});

router.put('/shared/:shareId', authMiddleware, validate(S['PUT /shared/:shareId']), scratchpadLimiter, requireScratchpadAccess, async (req, res) => {
  try {
    const data = await scratchpadService.updateSharedScratchpad(req.user, req.params.shareId, req.body);
    logAction(
      String(req.user.trackId || req.user._id || ''),
      String(req.user.name || req.user.username || 'Staff'),
      String(req.user.role || 'teacher'),
      'SCRATCHPAD_SHARED_UPDATED',
      `Edited shared scratchpad ${String(req.params.shareId)}`,
      'data',
      'info',
      req.ip,
      req.user.sessionId || '',
      { module: 'timetable', subType: 'scratchpad-shared-edit' }
    ).catch(() => {});
    res.json({ ok: true, message: 'Shared scratchpad updated.', data });
  } catch (err) {
    sendError(res, err, 'Failed to update shared scratchpad');
  }
});

module.exports = router;
