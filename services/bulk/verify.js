/**
 * services/bulk/verify.js
 * Approving rows (verify-entry, verify-entries): field edits with edit records, login mail
 * (sent, or queued while mail is off), and the automatic move to final approval.
 */
const crypto = require('crypto');
const M = require('../../models');
const { sanitizeFullName, splitFirstLastName } = require('../../utils/nameFormat');
const { transition } = require('./stateMachine');
const { postMessage, postEvent } = require('./messages');
const { onRowApproved, portalUrlFrom, isMailEnabled } = require('./mail');
const { isSudoCaller, isOwner } = require('./access');
const { notifySudos } = require('./notifications');

const LOCKED_FIELDS = ['department', 'deptId', 'class', 'classId', 'academicYear', 'batch', 'trackId'];
const NO_EDIT_RECORD = new Set(['password', 'firstName', 'lastName']);

function badRequest(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  err.statusCode = status;
  err.expose = true;
  return err;
}

function generateTempPassword(type) {
  const rand = crypto.randomBytes(4).toString('hex');
  return `${type === 'teacher' ? 'Teach' : 'Stud'}#${rand}!`;
}

/** Cleans and checks the editor's changes. Throws a 400/409 error with a readable message. */
async function cleanUpdates(batch, entry, updatedData) {
  if (!updatedData || typeof updatedData !== 'object') return {};
  const u = { ...updatedData };
  const locked = batch.uploadedBy && batch.uploadedBy.scope && batch.uploadedBy.scope.locked;
  if (locked) for (const k of LOCKED_FIELDS) delete u[k];

  if (u.email !== undefined && u.email !== null) {
    const e = String(u.email).trim().toLowerCase();
    if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw badRequest(`Invalid email address: "${u.email}"`);
    u.email = e;
  }
  if (u.username !== undefined && u.username !== null) {
    const name = String(u.username).trim().toLowerCase();
    if (name.length < 3 || !/^[a-z0-9_.-]+$/.test(name)) {
      throw badRequest(`Invalid username "${name}". Use at least 3 lowercase letters, numbers, hyphens, periods or underscores.`);
    }
    const existing = await M.User.findOne({ username: name }).lean();
    const currentTrackId = entry.data.trackId || entry.data.registerNo || entry.data.employeeNo;
    if (existing && existing.trackId && existing.trackId !== currentTrackId && existing.username !== entry.data.username) {
      throw badRequest(`Username "${name}" is already in use by an existing ${existing.role}.`, 409);
    }
    u.username = name;
  }
  if (batch.type === 'student' && u.registerNo !== undefined) {
    if (!String(u.registerNo).trim()) throw badRequest('Register number cannot be empty.');
    u.registerNo = String(u.registerNo).trim().toUpperCase();
  }
  if (batch.type === 'teacher' && u.employeeNo !== undefined) {
    if (!String(u.employeeNo).trim()) throw badRequest('Employee number cannot be empty.');
    u.employeeNo = String(u.employeeNo).trim();
  }
  if (!u.password || !String(u.password).trim()) delete u.password;
  if (u.name && !u.fullName) {
    u.fullName = u.name;
    delete u.name;
  }
  if (u.rollNo !== undefined) u.rollNo = String(u.rollNo || '').trim().toUpperCase();
  if (u.fullName) {
    u.fullName = sanitizeFullName(u.fullName);
    const split = splitFirstLastName(u.fullName);
    u.firstName = u.firstName ? sanitizeFullName(u.firstName) : split.firstName;
    u.lastName = (u.lastName !== undefined && u.lastName !== null && u.lastName !== '') ? sanitizeFullName(u.lastName) : (split.lastName || null);
  }
  return u;
}

/** Applies changes to a row and writes one edit record per changed field. Returns the number of edits. */
function applyEdits(entry, updates, user, stage = 'verify') {
  let count = 0;
  entry.edits = entry.edits || [];
  for (const [field, to] of Object.entries(updates)) {
    if (NO_EDIT_RECORD.has(field)) continue;
    const from = entry.data[field];
    if (String(from === undefined || from === null ? '' : from) === String(to === undefined || to === null ? '' : to)) continue;
    entry.edits.push({
      field,
      from: String(from === undefined || from === null ? '' : from).slice(0, 500),
      to: String(to === undefined || to === null ? '' : to).slice(0, 500),
      byId: user._id || null,
      byName: user.name || user.username || '',
      stage,
      at: new Date()
    });
    count++;
  }
  entry.data = Object.assign({}, entry.data, updates);
  return count;
}

/**
 * Approves one row in memory (caller saves). Edits, password, mail, audit.
 * @returns {Promise<{mail:string, edits:number}>}
 */
async function approveRow(batch, entry, req, { updatedData, resend = false, deferMail = false } = {}) {
  const updates = await cleanUpdates(batch, entry, updatedData);
  const edits = applyEdits(entry, updates, req.user, 'verify');

  if (!entry.data.password || !String(entry.data.password).trim()) {
    entry.data.password = generateTempPassword(batch.type);
  }

  const mailRes = await onRowApproved(batch, entry, { portalUrl: portalUrlFrom(req), resend, defer: deferMail });

  entry.isVerified = true;
  entry.verifiedAt = new Date();
  entry.verifiedBy = req.user.name || req.user.username || 'Staff';
  entry.verifiedById = req.user._id || null;

  if (!Array.isArray(batch.verificationAudit)) batch.verificationAudit = [];
  batch.verificationAudit.push({
    rowNumber: entry.rowNumber,
    entityName: entry.data.fullName || entry.data.name || '',
    identifier: entry.data.registerNo || entry.data.employeeNo || entry.data.username || '',
    email: entry.data.email || '',
    verifiedBy: entry.verifiedBy,
    verifiedAt: new Date(),
    ip: req.ip || '',
    userAgent: (req.headers && req.headers['user-agent']) || ''
  });

  return { mail: mailRes.mail, mailError: mailRes.error || '', edits };
}

function activeRows(batch) {
  return (batch.eligibleRows || []).filter(r => r && !r.returned);
}

/**
 * After approvals are saved: counts, status moves, the mail-off notice, and — when the last row
 * is approved — the move to final approval (advisor imports) with a notice to Sudo Admins.
 * @returns {Promise<{verifiedCount:number, total:number, movedToFinal:boolean}>}
 */
async function afterApprovals(batch, req, { queuedNow = 0 } = {}) {
  const rows = activeRows(batch);
  const total = rows.length;
  const verifiedCount = rows.filter(r => r.isVerified).length;
  await M.BulkImportBatch.updateOne({ _id: batch._id }, { $set: { verifiedCount } });
  batch.verifiedCount = verifiedCount;

  if (queuedNow > 0 && !(batch.mail && batch.mail.queuedNotifiedAt)) {
    const isSudoDirect = isSudoCaller(req.user) && (batch.flow === 'direct' || isOwner(req.user, batch));
    if (!isSudoDirect) {
      const scope = batch.uploadedBy && batch.uploadedBy.scope;
      const where = (scope && scope.className) || batch.title || 'a bulk import';
      const queued = rows.filter(r => r.isVerified && r.mailStatus === 'queued').length;
      await M.BulkImportBatch.updateOne({ _id: batch._id }, { $set: { 'mail.queuedNotifiedAt': new Date() } });
      notifySudos(
        `Mail is off: ${queued} login${queued === 1 ? '' : 's'} from ${where} ${queued === 1 ? 'is' : 'are'} waiting. Send them from Bulk imports › Login emails waiting.`,
        req.user.name || 'Muster',
        { actor: req.user, batch }
      ).catch(() => {});
    }
  }

  let movedToFinal = false;
  if (total > 0 && verifiedCount >= total) {
    await transition(batch._id, 'verified_all', { from: ['sudo_initial_approved', 'verifying'], user: req.user });
    // Imports that went through Sudo Admin approval move straight on to final approval.
    // A Sudo Admin's own import (auto-approved, no sudoInitialApproval) keeps today's flow.
    const viaApproval = Boolean(batch.sudoInitialApproval && batch.sudoInitialApproval.approved);
    if (viaApproval && ['student', 'teacher'].includes(batch.type)) {
      await transition(batch._id, 'pending_final_approval', { from: ['verified_all'], user: req.user, details: { auto: true } });
      movedToFinal = true;
      await postEvent(batch._id, null, `All ${total} ${batch.type === 'student' ? 'students' : 'rows'} approved · sent for final approval`, { ev: 'complete' });
      notifySudos(`${batch.title || 'A bulk import'} is ready to finalize: all ${total} rows approved.`, req.user.name || 'Muster', { actor: req.user, batch }).catch(() => {});
    } else {
      const existingFinal = await M.BulkChatMessage.findOne({ batchId: batch._id, kind: 'card', card: 'final' }).lean();
      if (!existingFinal) {
        await postMessage(batch._id, { kind: 'card', card: 'final', author: 'system', actor: req.user, payload: { eligibleCount: total, type: batch.type } });
      }
    }
  } else if (batch.status === 'sudo_initial_approved') {
    await transition(batch._id, 'verifying', { from: ['sudo_initial_approved'], user: req.user }).catch(() => {});
  }
  return { verifiedCount, total, movedToFinal };
}

module.exports = { approveRow, afterApprovals, cleanUpdates, applyEdits, activeRows, generateTempPassword, isMailEnabled, LOCKED_FIELDS };
