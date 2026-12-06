'use strict';

/**
 * routes/links.routes.js
 * Record codes for page addresses (URL plan Task 5, dev/plan/ongoing/url-routing/PLAN.md).
 *
 *   POST /api/links        { kind, ref }  -> { ok, data: { code } }      same kind+ref -> same code
 *   GET  /api/links/:code                 -> { ok, data: { kind, ref } } or 404
 *
 * A code is an address, not a permission: it only names a record. Opening the record still goes through
 * that record's own endpoint and its access checks. Students may only use the kinds the student portal
 * links to; every other kind looks like an unknown code to them.
 */

const express = require('express');
const crypto = require('crypto');
const M = require('../models');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/links.schema');
const { linkCodeLimiter } = require('../utils/rateLimiters');
const MusterRoute = require('../public/js/shared/route.shared');

const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);

const KINDS = new Set(MusterRoute.recordKinds());
// Kinds the student portal's popups need (route.shared.js, portal 'student').
const STUDENT_KINDS = new Set(Object.values(MusterRoute.PORTALS.student.pops).map(p => p.kind).filter(Boolean));
const REF_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const ALPHABET = MusterRoute.CODE_ALPHABET;

function newCode() {
  let out = '';
  for (let i = 0; i < 7; i++) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return out;
}

function isStudent(req) {
  return Boolean(req.user && req.user.role === 'student');
}

function mayUseKind(req, kind) {
  return !isStudent(req) || STUDENT_KINDS.has(kind);
}

router.use(authMiddleware, linkCodeLimiter);

router.post('/', validate(S['POST /']), async (req, res) => {
  try {
    const kind = req.body && req.body.kind;
    const ref = req.body && req.body.ref;
    if (typeof kind !== 'string' || !KINDS.has(kind)) return res.status(400).json({ error: 'Unknown link kind' });
    if (typeof ref !== 'string' || !REF_RE.test(ref)) return res.status(400).json({ error: 'Invalid record reference' });
    if (!mayUseKind(req, kind)) return res.status(403).json({ error: 'Not allowed to link this kind of record' });

    const existing = await M.LinkCode.findOne({ kind, ref }).lean();
    if (existing) return res.json({ ok: true, message: 'Link code', data: { code: existing.code } });

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const row = await M.LinkCode.create({ code: newCode(), kind, ref, createdBy: String(req.user.trackId || '') });
        return res.json({ ok: true, message: 'Link code', data: { code: row.code } });
      } catch (err) {
        if (!err || err.code !== 11000) throw err;
        // Another request made this kind+ref first, or the random code was taken: look again, then retry.
        const again = await M.LinkCode.findOne({ kind, ref }).lean();
        if (again) return res.json({ ok: true, message: 'Link code', data: { code: again.code } });
      }
    }
    return res.status(500).json({ error: 'Could not make a link code' });
  } catch (err) {
    console.error('[links] create failed:', err && err.message);
    return res.status(500).json({ error: 'Could not make a link code' });
  }
});

router.get('/:code', validate(S['GET /:code']), async (req, res) => {
  try {
    const code = req.params.code;
    if (!MusterRoute.isRecordCode(code)) return res.status(400).json({ error: 'Invalid link code' });
    const row = await M.LinkCode.findOne({ code }).lean();
    if (!row || !mayUseKind(req, row.kind)) return res.status(404).json({ error: 'Link not found' });
    return res.json({ ok: true, message: 'Link', data: { kind: row.kind, ref: row.ref } });
  } catch (err) {
    console.error('[links] resolve failed:', err && err.message);
    return res.status(500).json({ error: 'Could not read the link' });
  }
});

module.exports = router;
