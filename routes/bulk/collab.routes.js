/**
 * routes/bulk/collab.routes.js
 * Bulk imports, role-based workspace: sharing, row split, catch-up, review fixes, stop, withdraw,
 * final review with rejections and send back. (PROMPT §7.3–7.7)
 */
const express = require('express');
const asyncHandler = require('../../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../../middleware/paramChecks');
registerParamChecks(router);
const M = require('../../models');
const { authMiddleware } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const S = require('../../validation/bulk.schema');
const { requireBulk, loadBatch, isOwner, myRowRanges, isSudoCaller } = require('../../services/bulk/access');
const { transition } = require('../../services/bulk/stateMachine');
const { postMessage, postEvent } = require('../../services/bulk/messages');
const { bus } = require('../../services/bulk/progress');
const { notifyTeachers, notifyUploaderOnDecision } = require('../../services/bulk/notifications');
const { computeAnalysis } = require('../../services/bulk/analysis');
const { isMailEnabled, portalUrlFrom, mailCounts } = require('../../services/bulk/mail');
const { activeRows } = require('../../services/bulk/verify');
const { logAction } = require('../../utils/logAction');
const { bulkActionLimiter } = require('../../utils/rateLimiters');

const FIELD_LABELS = {
  fullName: 'Full name', registerNo: 'Register number', trackId: 'Track ID', gender: 'Gender',
  residency: 'Residency', admissionType: 'Admission', courseType: 'Course', email: 'Email',
  username: 'Username', batch: 'Batch', academicYear: 'Academic year', branch: 'Branch',
  name: 'Name', employeeNo: 'Employee number', designation: 'Designation', phone: 'Phone'
};
const label = f => FIELD_LABELS[f] || f;

function audit(req, action, batch, details = {}) {
  logAction({
    userId: req.user.trackId || req.user._id,
    userName: req.user.name || req.user.username || '',
    role: req.user.role || '',
    action,
    details: { batchId: batch ? String(batch._id) : undefined, batchTrackId: batch ? batch.batchTrackId : undefined, ...details },
    category: 'data',
    severity: 'info',
    req,
    module: 'admin',
    subType: 'bulk-import'
  }).catch(() => {});
}

function emit(batchId, type, data) {
  bus.emit(`batch:${batchId}`, { type, data });
}

function batchDeptId(b) {
  const sc = b.uploadedBy && b.uploadedBy.scope;
  return (sc && sc.deptId) || (b.uploadedBy && b.uploadedBy.deptId) || null;
}

function sharePayload(b) {
  return {
    owner: { userId: String(b.uploadedBy.userId), name: b.uploadedBy.name || '' },
    shares: (b.shares || []).map(s => ({ userId: String(s.userId), name: s.name, role: s.role, perm: s.perm, addedBy: s.addedBy, addedAt: s.addedAt })),
    assignments: (b.assignments || []).map(a => ({ userId: String(a.userId), fromRow: a.fromRow, toRow: a.toRow }))
  };
}

function rangesText(nums) {
  const sorted = Array.from(new Set(nums)).sort((a, b) => a - b);
  const out = [];
  let start = null;
  let prev = null;
  for (const n of sorted) {
    if (start === null) { start = n; prev = n; continue; }
    if (n === prev + 1) { prev = n; continue; }
    out.push(start === prev ? `${start}` : `${start}–${prev}`);
    start = n; prev = n;
  }
  if (start !== null) out.push(start === prev ? `${start}` : `${start}–${prev}`);
  return out.join(', ');
}

const OPEN_FOR_SHARING = ['draft', 'uploading', 'processing', 'staged', 'skipped_resolved', 'pending_sudo_initial', 'sudo_initial_approved', 'verifying', 'verified_all', 'pending_final_approval'];

// ── SHARE CANDIDATES: staff in the import's department ──
router.get('/batches/:id/share-candidates', authMiddleware, validate(S['GET /batches/:id/share-candidates']), requireBulk('view'), loadBatch('owner'), asyncHandler(async (req, res) => {
  const b = req.batch;
  const deptId = batchDeptId(b);
  if (!deptId) return res.json({ ok: true, data: { candidates: [] }, candidates: [] });
  const exclude = [String(b.uploadedBy.userId), ...(b.shares || []).map(s => String(s.userId))];
  const query = { deptId, _id: { $nin: exclude } };
  const q = String(req.query.q || '').trim();
  if (q) {
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    query.$or = [{ fullName: rx }, { trackId: rx }, { designation: rx }];
  }
  const list = await M.Teacher.find(query).select('fullName designation trackId').sort({ fullName: 1 }).limit(10).lean();
  const candidates = list.map(t => ({ userId: String(t._id), name: t.fullName || '', designation: t.designation || '' }));
  res.json({ ok: true, data: { candidates }, candidates });
}));

// ── ADD A PERSON TO THE CHAT ──
router.post('/batches/:id/shares', authMiddleware, bulkActionLimiter, validate(S['POST /batches/:id/shares']), requireBulk('view'), loadBatch('owner'), asyncHandler(async (req, res) => {
  const b = req.batch;
  if (!OPEN_FOR_SHARING.includes(b.status)) return res.status(409).json({ error: 'This import is finished. People can no longer be added.' });
  const { userId, perm = 'chat' } = req.body;
  if (String(userId) === String(b.uploadedBy.userId)) return res.status(400).json({ error: 'You are already in this chat.' });
  if ((b.shares || []).some(s => String(s.userId) === String(userId))) return res.status(409).json({ error: 'That person is already in this chat.' });
  const t = await M.Teacher.findById(userId).select('fullName designation deptId').lean();
  if (!t) return res.status(404).json({ error: 'Staff member not found' });
  if (String(t.deptId) !== String(batchDeptId(b))) return res.status(403).json({ error: 'You can only add staff from the same department.' });

  const entry = { userId: t._id, name: t.fullName || '', role: t.designation || '', perm, addedBy: req.user.name || '', addedAt: new Date() };
  await M.BulkImportBatch.updateOne({ _id: b._id }, { $push: { shares: entry } });
  b.shares.push(entry);
  await postEvent(b._id, req.user, `${req.user.name || 'The class advisor'} shared this with ${entry.name}${perm === 'verify' ? ' (can verify)' : ''}`, { ev: 'shared' });
  emit(b._id, 'share', sharePayload(b));
  notifyTeachers([t._id], {
    message: `${req.user.name || 'A class advisor'} shared the bulk import "${b.title}" with you${perm === 'verify' ? ' to help verify rows' : ''}.`,
    from: req.user.name || 'Muster',
    actor: req.user,
    batch: b
  }).catch(() => {});
  audit(req, 'BULK_SHARE_ADD', b, { userId: String(t._id), perm });
  res.status(201).json({ ok: true, message: `Added ${entry.name}`, data: sharePayload(b) });
}));

// ── CHANGE A PERSON'S PERMISSION ──
router.patch('/batches/:id/shares/:userId', authMiddleware, bulkActionLimiter, validate(S['PATCH /batches/:id/shares/:userId']), requireBulk('view'), loadBatch('owner'), asyncHandler(async (req, res) => {
  const b = req.batch;
  const share = (b.shares || []).find(s => String(s.userId) === String(req.params.userId));
  if (!share) return res.status(404).json({ error: 'That person is not in this chat.' });
  const perm = req.body.perm;
  const update = { $set: { 'shares.$[s].perm': perm } };
  if (perm === 'chat') update.$pull = { assignments: { userId: share.userId } };
  await M.BulkImportBatch.updateOne({ _id: b._id }, update, { arrayFilters: [{ 's.userId': share.userId }] });
  share.perm = perm;
  if (perm === 'chat') b.assignments = (b.assignments || []).filter(a => String(a.userId) !== String(share.userId));
  await postEvent(b._id, req.user, perm === 'verify' ? `${share.name} can now verify rows` : `${share.name} can now read and chat · their rows went back to ${req.user.name || 'the class advisor'}`, { ev: 'shared' });
  emit(b._id, 'share', sharePayload(b));
  audit(req, 'BULK_SHARE_PERM', b, { userId: String(share.userId), perm });
  res.json({ ok: true, data: sharePayload(b) });
}));

// ── REMOVE A PERSON ──
router.delete('/batches/:id/shares/:userId', authMiddleware, bulkActionLimiter, validate(S['DELETE /batches/:id/shares/:userId']), requireBulk('view'), loadBatch('owner'), asyncHandler(async (req, res) => {
  const b = req.batch;
  const share = (b.shares || []).find(s => String(s.userId) === String(req.params.userId));
  if (!share) return res.status(404).json({ error: 'That person is not in this chat.' });
  await M.BulkImportBatch.updateOne({ _id: b._id }, { $pull: { shares: { userId: share.userId }, assignments: { userId: share.userId } } });
  b.shares = b.shares.filter(s => String(s.userId) !== String(share.userId));
  b.assignments = (b.assignments || []).filter(a => String(a.userId) !== String(share.userId));
  await postEvent(b._id, req.user, `${req.user.name || 'The class advisor'} removed ${share.name} from this chat`, { ev: 'shared' });
  emit(b._id, 'share', sharePayload(b));
  audit(req, 'BULK_SHARE_REMOVE', b, { userId: String(share.userId) });
  res.json({ ok: true, data: sharePayload(b) });
}));

// ── SPLIT ROWS EVENLY BETWEEN THE OWNER AND EVERYONE WHO CAN VERIFY ──
router.post('/batches/:id/assignments/split', authMiddleware, bulkActionLimiter, validate(S['POST /batches/:id/assignments/split']), requireBulk('view'), loadBatch('owner'), asyncHandler(async (req, res) => {
  const b = req.batch;
  const verifiers = (b.shares || []).filter(s => s.perm === 'verify');
  if (!verifiers.length) return res.status(400).json({ error: 'Give someone "Can verify" first, then split the rows.' });
  const rows = activeRows(b).map(r => r.rowNumber).sort((x, y) => x - y);
  if (!rows.length) return res.status(409).json({ error: 'There are no rows to split yet.' });

  const people = [{ userId: b.uploadedBy.userId, name: b.uploadedBy.name, owner: true }, ...verifiers.map(v => ({ userId: v.userId, name: v.name }))];
  const per = Math.ceil(rows.length / people.length);
  const assignments = [];
  const parts = [];
  people.forEach((p, i) => {
    const slice = rows.slice(i * per, (i + 1) * per);
    if (!slice.length) return;
    parts.push(`${p.owner ? (p.name || 'You') : p.name} ${slice[0]}–${slice[slice.length - 1]}`);
    if (!p.owner) assignments.push({ userId: p.userId, fromRow: slice[0], toRow: slice[slice.length - 1] });
  });
  await M.BulkImportBatch.updateOne({ _id: b._id }, { $set: { assignments } });
  b.assignments = assignments;
  await postEvent(b._id, req.user, `Rows: ${parts.join(' · ')}`, { ev: 'split' });
  emit(b._id, 'share', sharePayload(b));
  notifyTeachers(verifiers.map(v => v.userId), {
    message: `${req.user.name || 'The class advisor'} gave you rows to verify in "${b.title}".`,
    from: req.user.name || 'Muster',
    actor: req.user,
    batch: b
  }).catch(() => {});
  audit(req, 'BULK_ROWS_SPLIT', b, { people: people.length, rows: rows.length });
  res.json({ ok: true, data: sharePayload(b) });
}));

// ── PEOPLE IN THIS CHAT (read-only view for everyone) ──
router.get('/batches/:id/people', authMiddleware, validate(S['GET /batches/:id/people']), requireBulk('view'), loadBatch('view'), asyncHandler(async (req, res) => {
  const data = sharePayload(req.batch);
  res.json({ ok: true, data, ...data });
}));

// ── "WHILE YOU WERE AWAY" ──
router.get('/batches/:id/catchup', authMiddleware, validate(S['GET /batches/:id/catchup']), requireBulk('view'), loadBatch('view'), asyncHandler(async (req, res) => {
  const b = req.batch;
  const me = String(req.user._id);
  const seen = (b.seenBy || []).find(s => String(s.userId) === me);
  const empty = { since: null, items: [], mine: null };
  if (!seen || !seen.seq || (b.messageSeq || 0) <= seen.seq) {
    return res.json({ ok: true, data: empty, ...empty });
  }
  const mark = await M.BulkChatMessage.findOne({ batchId: b._id, seq: seen.seq }).select('createdAt').lean();
  const since = mark ? mark.createdAt : new Date(0);
  const after = await M.BulkChatMessage.find({ batchId: b._id, seq: { $gt: seen.seq } }).sort({ seq: 1 }).limit(500).lean();
  const items = [];
  const rows = activeRows(b);

  if (b.status === 'committed') {
    const done = after.find(m => m.card === 'complete');
    const p = (done && done.payload) || {};
    items.push({ kind: 'approval', text: `Finalized: ${p.addedCount || 0} ${b.type === 'student' ? 'students' : 'records'} created`, by: (b.finalApproval && b.finalApproval.approvedBy) || '' });
    if ((p.returnedRows || []).length || p.rejectedEdits) {
      const names = (p.returnedRows || []).map(r => `${r.name} (row ${r.rowNumber})`).join(', ');
      items.push({ kind: 'approval', text: `Rejected and returned: ${[names, p.rejectedEdits ? `${p.rejectedEdits} edit${p.rejectedEdits === 1 ? '' : 's'} (kept as in the sheet)` : ''].filter(Boolean).join(', ')}${p.reason ? ` · “${p.reason}”` : ''}`, by: '' });
    }
  } else {
    // Rows approved by each other person
    const byPerson = new Map();
    for (const r of rows) {
      if (!r.isVerified || !r.verifiedAt || new Date(r.verifiedAt) <= since) continue;
      if (r.verifiedById && String(r.verifiedById) === me) continue;
      const who = r.verifiedBy || 'Someone';
      if (!byPerson.has(who)) byPerson.set(who, []);
      byPerson.get(who).push(r.rowNumber);
    }
    for (const [who, nums] of byPerson) {
      items.push({ kind: 'approved_rows', text: `${who} approved ${nums.length} row${nums.length === 1 ? '' : 's'} (${rangesText(nums)})`, by: who });
    }
    // Field edits by others
    for (const r of rows) {
      for (const e of r.edits || []) {
        if (!e.at || new Date(e.at) <= since || (e.byId && String(e.byId) === me)) continue;
        const name = (r.data && (r.data.fullName || r.data.name)) || '';
        items.push({ kind: 'edit', text: `${e.byName || 'Someone'} changed ${label(e.field)} on row ${r.rowNumber}, ${name}: ${e.from || '(blank)'} → ${e.to || '(blank)'}`, by: e.byName || '' });
      }
    }
  }
  // Approval and send-back events
  for (const m of after) {
    if (m.kind === 'event' && ['approved', 'sentback', 'complete', 'finalized'].includes(m.card) && !(m.actor && String(m.actor.userId) === me)) {
      items.push({ kind: 'approval', text: (m.payload && m.payload.text) || '', by: (m.actor && m.actor.name) || '' });
    }
  }
  // New messages
  const texts = after.filter(m => m.kind === 'text' && !(m.actor && String(m.actor.userId) === me));
  if (texts.length) {
    const names = Array.from(new Set(texts.map(m => (m.actor && m.actor.name) || 'someone')));
    items.push({ kind: 'messages', text: `${texts.length} new message${texts.length === 1 ? '' : 's'} from ${names.join(', ')}`, by: names[0] });
  }
  // Logins waiting while mail is off
  if (b.status !== 'committed' && !(await isMailEnabled())) {
    const c = mailCounts(b);
    if (c.queued) items.push({ kind: 'mail', text: `${c.queued} login${c.queued === 1 ? ' is' : 's are'} waiting to be emailed (mail is off)`, by: '' });
  }

  // My rows: rows I hold (owner: rows not assigned to anyone; verifier: assigned ranges)
  let mine = null;
  const ranges = myRowRanges(req.user, b);
  if (ranges === 'all' || ranges.length) {
    const assigned = b.assignments || [];
    const isMine = n => (ranges === 'all'
      ? !assigned.some(a => n >= a.fromRow && n <= a.toRow)
      : ranges.some(a => n >= a.fromRow && n <= a.toRow));
    const my = rows.filter(r => isMine(r.rowNumber)).sort((x, y) => x.rowNumber - y.rowNumber);
    const next = my.find(r => !r.isVerified);
    mine = {
      done: my.filter(r => r.isVerified).length,
      total: my.length,
      nextRow: next ? { rowNumber: next.rowNumber, name: (next.data && (next.data.fullName || next.data.name)) || '' } : null
    };
  }

  const data = { since, items: items.filter(i => i.text), mine };
  res.json({ ok: true, data, ...data });
}));

// ── STOP CHECKING THE FILE (processing -> draft) ──
router.post('/batches/:id/stop', authMiddleware, bulkActionLimiter, validate(S['POST /batches/:id/stop']), requireBulk('create'), loadBatch('ownerOrSudo'), asyncHandler(async (req, res) => {
  const b = req.batch;
  if (b.status !== 'processing') return res.status(409).json({ error: 'Nothing is being checked right now.' });
  await transition(b, 'draft', {
    from: ['processing'],
    user: req.user,
    extraSet: { 'progress.percent': 0, 'progress.error': '', 'progress.phase': '' },
    details: { stopped: true }
  });
  await postEvent(b._id, req.user, `${req.user.name || 'The uploader'} stopped checking ${b.originalFileName || 'the file'}`, { ev: 'stopped' });
  audit(req, 'BULK_STOP', b);
  res.json({ ok: true, status: 'draft', message: 'Stopped. Attach the file again when you are ready.' });
}));

// ── UPLOAD A CORRECTED FILE (staged / failed checks -> draft; the next upload is checked from the start) ──
router.post('/batches/:id/replace-file', authMiddleware, bulkActionLimiter, validate(S['POST /batches/:id/replace-file']), requireBulk('create'), loadBatch('ownerOrSudo'), asyncHandler(async (req, res) => {
  const b = req.batch;
  const failedChecks = b.status === 'failed' && (!b.progress || b.progress.jobKind !== 'commit');
  if (!['staged', 'skipped_resolved'].includes(b.status) && !failedChecks) {
    return res.status(409).json({ error: 'A corrected file can be uploaded only while fixing problems.' });
  }
  await transition(b, 'draft', {
    from: [b.status],
    user: req.user,
    extraSet: {
      eligibleRows: [], skippedRows: [], eligibleCount: 0, skippedCount: 0, verifiedCount: 0, totalRows: 0,
      security: { checks: [], scannedAt: null }, analysis: null,
      'progress.percent': 0, 'progress.error': '', 'progress.phase': ''
    },
    details: { replaceFile: true, previous: b.originalFileName }
  });
  await postEvent(b._id, req.user, `${req.user.name || 'The class advisor'} is uploading a corrected file`, { ev: 'replace' });
  audit(req, 'BULK_REPLACE_FILE', b);
  res.json({ ok: true, status: 'draft' });
}));

// ── WITHDRAW FROM SUDO ADMIN (pending_sudo_initial -> skipped_resolved) ──
router.post('/batches/:id/withdraw', authMiddleware, bulkActionLimiter, validate(S['POST /batches/:id/withdraw']), requireBulk('view'), loadBatch('owner'), asyncHandler(async (req, res) => {
  const b = req.batch;
  if (b.status !== 'pending_sudo_initial') return res.status(409).json({ error: 'Only an import waiting for Sudo Admin approval can be withdrawn.' });
  await transition(b, 'skipped_resolved', { from: ['pending_sudo_initial'], user: req.user, details: { withdrawn: true } });
  await postEvent(b._id, req.user, `${req.user.name || 'The class advisor'} withdrew it to make changes`, { ev: 'withdrawn' });
  audit(req, 'BULK_WITHDRAW', b);
  res.json({ ok: true, status: 'skipped_resolved', message: 'Withdrawn. Make your changes, then send it again.' });
}));

// ── REVIEW: ACCEPT OR UNDO A SUGGESTED FIX ("Use kavin.p@college.edu") ──
router.post('/batches/:id/review/fix', authMiddleware, bulkActionLimiter, validate(S['POST /batches/:id/review/fix']), requireBulk('create'), loadBatch('ownerOrSudo'), asyncHandler(async (req, res) => {
  const b = req.batch;
  if (!['staged', 'skipped_resolved'].includes(b.status)) return res.status(409).json({ error: 'Problems can be fixed only before the import is sent to Sudo Admin.' });
  const n = Number(req.body.rowNumber);
  if (req.body.undo) {
    const idx = (b.eligibleRows || []).findIndex(r => r.rowNumber === n && r.fromReview);
    if (idx < 0) return res.status(404).json({ error: `Row ${n} has no fix to undo` });
    const orig = b.eligibleRows[idx].fromReview;
    b.eligibleRows.splice(idx, 1);
    b.skippedRows.push({ ...orig, isDone: false, isResolved: false, doneAt: null });
  } else {
    const idx = (b.skippedRows || []).findIndex(r => r.rowNumber === n);
    if (idx < 0) return res.status(404).json({ error: `Row ${n} is not a problem row` });
    const sk = b.skippedRows[idx];
    if (sk.kind !== 'fixable' || !sk.fixedData || !sk.fix || !sk.fix.field) return res.status(400).json({ error: `Row ${n} has no suggested fix. Skip it, or upload a corrected file.` });
    const orig = sk.toObject ? sk.toObject() : { ...sk };
    b.skippedRows.splice(idx, 1);
    b.eligibleRows.push({
      rowNumber: n,
      data: { ...sk.fixedData },
      isVerified: false,
      emailSent: false,
      fromReview: orig,
      edits: [{ field: sk.fix.field, from: sk.fix.from, to: sk.fix.to, byId: req.user._id || null, byName: req.user.name || '', stage: 'review', at: new Date() }]
    });
  }
  b.eligibleRows.sort((x, y) => x.rowNumber - y.rowNumber);
  b.skippedRows.sort((x, y) => x.rowNumber - y.rowNumber);
  b.eligibleCount = b.eligibleRows.length;
  b.skippedCount = b.skippedRows.length;
  b.analysis = computeAnalysis(b);
  b.markModified('eligibleRows');
  b.markModified('skippedRows');
  await b.save();

  const allDone = (b.skippedRows || []).every(r => r.isDone || r.isResolved);
  let status = b.status;
  if (allDone && status === 'staged') status = (await transition(b._id, 'skipped_resolved', { from: ['staged'], user: req.user })).status;
  else if (!allDone && status === 'skipped_resolved') status = (await transition(b._id, 'staged', { from: ['skipped_resolved'], user: req.user })).status;

  emit(b._id, 'row', { rowNumber: n, review: req.body.undo ? 'undo' : 'fixed', eligibleCount: b.eligibleCount, skippedCount: b.skippedCount });
  audit(req, req.body.undo ? 'BULK_REVIEW_FIX_UNDO' : 'BULK_REVIEW_FIX', b, { rowNumber: n });
  res.json({ ok: true, status, allDone, eligibleCount: b.eligibleCount, skippedCount: b.skippedCount });
}));

// ── FINAL REVIEW: WHAT WILL CHANGE ──
router.get('/batches/:id/changes', authMiddleware, validate(S['GET /batches/:id/changes']), requireBulk('view'), loadBatch('view'), asyncHandler(async (req, res) => {
  const b = req.batch;
  const rows = activeRows(b);
  const newRows = rows.filter(r => r.isVerified || ['dept', 'class', 'subject'].includes(b.type)).map(r => {
    const d = r.data || {};
    return {
      rowNumber: r.rowNumber,
      name: d.fullName || d.name || '',
      regNo: d.registerNo || d.employeeNo || d.code || '',
      summary: [d.gender, d.residency, d.admissionType].filter(Boolean).join(' · '),
      verifiedBy: r.verifiedBy || ''
    };
  });
  const edits = [];
  for (const r of rows) {
    for (const e of r.edits || []) {
      edits.push({
        id: String(e._id),
        rowNumber: r.rowNumber,
        name: (r.data && (r.data.fullName || r.data.name)) || '',
        field: e.field,
        label: label(e.field),
        from: e.from,
        to: e.to,
        by: e.byName || '',
        at: e.at,
        stage: e.stage
      });
    }
  }
  const skipped = (b.skippedRows || []).map(r => ({ rowNumber: r.rowNumber, name: r.name || '', reason: (r.issues || [])[0] || 'Skipped', kind: r.kind || '' }));
  const returned = (b.eligibleRows || []).filter(r => r.returned).map(r => ({ rowNumber: r.rowNumber, name: (r.data && (r.data.fullName || r.data.name)) || '', reason: r.returnReason || '' }));
  const data = { newRows, edits, skipped, returned };
  res.json({ ok: true, data, ...data });
}));

// ── FINAL APPROVAL WITH REJECTIONS, THEN COMMIT ──
router.post('/batches/:id/final', authMiddleware, bulkActionLimiter, validate(S['POST /batches/:id/final']), requireBulk('approve'), loadBatch('sudo'), asyncHandler(async (req, res) => {
  const b = req.batch;
  if (b.status !== 'pending_final_approval' && !(b.status === 'verified_all' && isOwner(req.user, b))) {
    return res.status(409).json({ error: 'This import is not waiting for final approval.' });
  }
  const rejectRows = Array.from(new Set(req.body.rejectRows || [])).map(Number);
  const rejectEdits = Array.from(new Set(req.body.rejectEdits || [])).map(String);
  const reason = String(req.body.reason || '').trim();
  if ((rejectRows.length || rejectEdits.length) && reason.length < 3) {
    return res.status(400).json({ error: 'Say why you are rejecting these, so the class advisor can fix them.' });
  }
  const rows = activeRows(b);
  const byRow = new Map(rows.map(r => [r.rowNumber, r]));
  const unknownRow = rejectRows.find(n => !byRow.has(n));
  if (unknownRow !== undefined) return res.status(400).json({ error: `Row ${unknownRow} is not in this import` });

  // Rejected edits go back to the sheet value (the first recorded value of that field).
  const editIndex = new Map();
  for (const r of rows) for (const e of r.edits || []) editIndex.set(String(e._id), { row: r, edit: e });
  const unknownEdit = rejectEdits.find(id => !editIndex.has(id));
  if (unknownEdit) return res.status(400).json({ error: 'One of the edits is no longer in this import. Reload and try again.' });
  for (const id of rejectEdits) {
    const { row, edit } = editIndex.get(id);
    const first = (row.edits || []).find(e => e.field === edit.field);
    row.data = { ...row.data, [edit.field]: first ? first.from : edit.from };
  }
  const returnedNames = [];
  for (const n of rejectRows) {
    const r = byRow.get(n);
    r.returned = true;
    r.returnReason = reason.slice(0, 500);
    r.pendingSecret = '';
    if (r.mailStatus === 'queued' || r.mailStatus === 'failed') r.mailStatus = 'none';
    returnedNames.push(`${(r.data && (r.data.fullName || r.data.name)) || 'Row'} (row ${n})`);
  }
  const toCreate = rows.length - rejectRows.length;
  b.finalApproval = {
    approved: true,
    approvedBy: req.user.name || 'Sudo Admin',
    approvedAt: new Date(),
    notes: '',
    rejectedRows: rejectRows,
    rejectedEdits: rejectEdits,
    reason
  };
  b.markModified('eligibleRows');
  await b.save();

  if (rejectRows.length || rejectEdits.length) {
    const parts = [];
    if (returnedNames.length) parts.push(returnedNames.join(', '));
    if (rejectEdits.length) parts.push(`${rejectEdits.length} edit${rejectEdits.length === 1 ? '' : 's'} (kept as in the sheet)`);
    await postEvent(b._id, req.user, `Rejected and returned to ${b.uploadedBy.name || 'the class advisor'}: ${parts.join(', ')} · “${reason}”`, { ev: 'rejected', tone: 'red', data: { reason } });
  }

  await transition(b, 'committing', { user: req.user, from: ['pending_final_approval', 'verified_all'], details: { toCreate, rejectedRows: rejectRows.length, rejectedEdits: rejectEdits.length } });
  await postEvent(b._id, req.user, `${req.user.name || 'The Sudo Admin'} finalized the import`, { ev: 'finalized' });
  await postMessage(b._id, { kind: 'card', card: 'progress', author: 'system', payload: { jobKind: 'commit' } });
  if (!isOwner(req.user, b) && b.flow !== 'direct') {
    notifyUploaderOnDecision(b, 'finalized', reason ? `Rejected items: ${reason}` : '', req.user);
  }
  audit(req, 'BULK_FINAL_APPROVE', b, { toCreate, rejectedRows: rejectRows.length, rejectedEdits: rejectEdits.length });

  res.status(202).json({ ok: true, status: 'committing', toCreate, message: `Finalizing: ${toCreate} to create.` });

  const { runCommitJob } = require('../../services/bulk/commit');
  setImmediate(() => {
    runCommitJob(b._id, req.user, {
      ip: req.ip,
      sessionId: req.user.sessionId,
      userAgent: req.headers['user-agent'],
      portalUrl: portalUrlFrom(req),
      notes: reason
    }).catch(err => console.error('[Async runCommitJob (final) Uncaught]:', err));
  });
}));

// ── SEND BACK (final -> Verifying, approval -> Fixing problems) ──
router.post('/batches/:id/send-back', authMiddleware, bulkActionLimiter, validate(S['POST /batches/:id/send-back']), requireBulk('approve'), loadBatch('sudo'), asyncHandler(async (req, res) => {
  const b = req.batch;
  const backTo = { pending_sudo_initial: 'staged', pending_final_approval: 'verifying' }[b.status];
  if (!backTo) return res.status(409).json({ error: 'Only an import waiting for your approval can be sent back.' });
  const reason = String(req.body.reason || '').trim();
  const sentBack = { by: req.user.name || 'Sudo Admin', byId: req.user._id || null, at: new Date(), reason, stage: b.status };
  const extraSet = { sentBack };
  if (backTo === 'staged') extraSet.sudoInitialApproval = { approved: false, approvedBy: '', approvedAt: null, notes: '' };
  await transition(b, backTo, { from: [b.status], user: req.user, extraSet, details: sentBack });
  await postEvent(b._id, req.user, `${sentBack.by} sent it back: “${reason}”`, { ev: 'sentback', tone: 'red', data: { reason } });
  notifyUploaderOnDecision(b, 'sent back', reason, req.user);
  audit(req, 'BULK_SEND_BACK', b, { from: b.status, to: backTo });
  res.json({ ok: true, status: backTo, message: backTo === 'staged' ? 'Sent back to the class advisor to fix.' : 'Sent back for verification.' });
}));

module.exports = router;
module.exports.rangesText = rangesText;
module.exports.sharePayload = sharePayload;
