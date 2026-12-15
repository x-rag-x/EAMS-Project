/**
 * services/scratchpadService.js
 * Validation, sanitization, standing timetable access checks, AES-256-GCM persistence,
 * item-by-item offline merge, and SCR-9 sharing enforcement for Workspace Scratchpad.
 */
'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const { resolveAccess } = require('../utils/resolveAccess');
const { isRealSudoUser } = require('./ttAccess');
const ttRulebook = require('./ttRulebook');
const {
  ScratchpadCryptoError,
  getDerivedKey,
  encryptScratchpadDoc,
  decryptScratchpadDoc
} = require('../utils/scratchpadCrypto');
const { CAPS, mergeScratchpadStates } = require('../public/js/shared/ttScratchpadMerge.shared');

const SAFE_ID_RE = /^[a-zA-Z0-9_.:-]{1,120}$/;
const SAFE_REF_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const VALID_TABS = ['notes', 'stash', 'clipboard'];
const VALID_MARKER_SCOPES = ['notes', 'savedSlots', 'clipboardHistory'];
const STANDING_ROLES = ['ttCoordinator', 'secondaryTtCoordinator', 'hod', 'secondaryHod', 'principal', 'sudoAdmin'];

class ScratchpadHttpError extends Error {
  constructor(statusCode, message, code = 'SCRATCHPAD_ERROR', details = null) {
    super(message);
    this.name = 'ScratchpadHttpError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function isModelQueryable(model, method = 'findOne') {
  if (!model || typeof model[method] !== 'function') return false;
  if (mongoose.connection && mongoose.connection.readyState === 1) return true;
  return Object.prototype.hasOwnProperty.call(model, method) ||
    (mongoose.Model && model[method] !== mongoose.Model[method]);
}

async function waitForMongooseConnection(timeoutMs = 6000) {
  if (!mongoose.connection) return false;
  if (mongoose.connection.readyState === 1) return true;
  if (mongoose.connection.readyState === 2 || mongoose.connection.readyState === 0) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanup();
          resolve(mongoose.connection.readyState === 1);
        }
      }, timeoutMs);
      const onConnected = () => {
        if (!settled) {
          settled = true;
          cleanup();
          resolve(true);
        }
      };
      const onError = () => {
        if (!settled) {
          settled = true;
          cleanup();
          resolve(false);
        }
      };
      const cleanup = () => {
        clearTimeout(timer);
        if (mongoose.connection) {
          mongoose.connection.removeListener('connected', onConnected);
          mongoose.connection.removeListener('error', onError);
        }
      };
      mongoose.connection.once('connected', onConnected);
      mongoose.connection.once('error', onError);
    });
  }
  return false;
}

async function safeExec(q) {
  if (!q) return null;
  let res = q;
  if (typeof res.lean === 'function') res = res.lean();
  if (res && typeof res.exec === 'function') return res.exec();
  return res;
}

async function assertDbReady(model, method = 'findOne') {
  if (isModelQueryable(model, method)) return true;
  if (mongoose.connection && (mongoose.connection.readyState === 2 || mongoose.connection.readyState === 0)) {
    await waitForMongooseConnection(6000);
    if (isModelQueryable(model, method)) return true;
  }
  throw new ScratchpadHttpError(503, 'Scratchpad service unavailable: database not reachable.', 'DB_UNAVAILABLE');
}

function resolveScratchpadUserId(user) {
  if (!user) return null;
  const cand = user._id || user.id || user.userId || user.teacherId;
  if (!cand) return null;
  if (mongoose.isValidObjectId(cand)) {
    return typeof cand === 'string' ? new mongoose.Types.ObjectId(cand) : cand;
  }
  if (typeof cand === 'string' && /^[0-9a-fA-F]{24}$/.test(cand)) {
    return new mongoose.Types.ObjectId(cand);
  }
  return null;
}

function sanitizeText(val, maxLen = 200, { allowNewlines = false } = {}) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    throw new ScratchpadHttpError(400, 'Invalid field type: expected string value.', 'INVALID_INPUT');
  }
  const str = String(val);
  const cleaned = allowNewlines
    ? str.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    : str.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  return cleaned.slice(0, maxLen);
}

function sanitizeId(val, label = 'id') {
  if (typeof val !== 'string' || !SAFE_ID_RE.test(val.trim())) {
    throw new ScratchpadHttpError(400, `Invalid ${label} identifier.`, 'INVALID_ID');
  }
  return val.trim();
}

function sanitizeRefId(val, label = 'reference') {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'object' && !mongoose.isValidObjectId(val)) {
    throw new ScratchpadHttpError(400, `Invalid ${label} identifier.`, 'INVALID_ID');
  }
  const str = String(val).trim();
  if (!str) return null;
  if (!SAFE_REF_ID_RE.test(str)) {
    throw new ScratchpadHttpError(400, `Invalid ${label} identifier.`, 'INVALID_ID');
  }
  return str;
}

function sanitizeIsoDate(val, fallbackMs = Date.now()) {
  if (val === null || val === undefined || val === '') return new Date(fallbackMs).toISOString();
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) {
    throw new ScratchpadHttpError(400, 'Invalid timestamp in scratchpad payload.', 'INVALID_DATE');
  }
  return d.toISOString();
}

function validateAndSanitizeNote(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ScratchpadHttpError(400, 'Each note must be a valid object.', 'INVALID_NOTE');
  }
  const id = sanitizeId(raw.id, 'note');
  const title = sanitizeText(raw.title === undefined ? 'Untitled Note' : raw.title, 200) || 'Untitled Note';
  const content = sanitizeText(raw.content === undefined ? '' : raw.content, 50000, { allowNewlines: true });
  const isOpen = raw.isOpen !== false;
  const createdAt = sanitizeIsoDate(raw.createdAt);
  const updatedAt = sanitizeIsoDate(raw.updatedAt, new Date(createdAt).getTime());
  const closedAt = isOpen ? null : (raw.closedAt ? sanitizeIsoDate(raw.closedAt) : updatedAt);
  return { id, title, content, isOpen, closedAt, createdAt, updatedAt };
}

function validateAndSanitizeSlot(raw, timeField = 'savedAt') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ScratchpadHttpError(400, 'Each scratchpad slot must be a valid object.', 'INVALID_SLOT');
  }
  const id = sanitizeId(raw.id, 'slot');
  const rawDur = raw.duration !== undefined ? raw.duration : raw.span;
  const duration = rawDur === undefined || rawDur === null ? 1 : Number(rawDur);
  if (!Number.isInteger(duration) || duration < 1 || duration > 3) {
    throw new ScratchpadHttpError(400, 'Slot duration must be an integer between 1 and 3.', 'INVALID_DURATION');
  }
  const type = sanitizeText(raw.type || (raw.isLab ? 'Lab' : 'Theory'), 40) || 'Theory';
  const isLab = Boolean(raw.isLab || /lab/i.test(type));
  const kind = sanitizeText(raw.kind || (isLab ? 'lab' : (duration === 2 ? 'double' : 'single')), 30);
  const part = sanitizeText(raw.part || (isLab ? 'lab' : 'single'), 30);
  const ts = sanitizeIsoDate(raw[timeField]);
  const updatedAt = sanitizeIsoDate(raw.updatedAt, new Date(ts).getTime());

  const out = {
    id,
    subject: sanitizeText(raw.subject || raw.subjectName || '', 160),
    subjectCode: sanitizeText(raw.subjectCode || raw.code || '', 60),
    subjectId: sanitizeRefId(raw.subjectId, 'subjectId'),
    teacher: sanitizeText(raw.teacher || raw.teacherName || '', 160),
    teacherId: sanitizeRefId(raw.teacherId, 'teacherId'),
    teacherTrackId: sanitizeText(raw.teacherTrackId || '', 80),
    room: sanitizeText(raw.room || raw.roomName || '', 120),
    roomId: sanitizeRefId(raw.roomId, 'roomId'),
    type,
    kind,
    part,
    duration,
    isLab,
    sourceSection: sanitizeText(raw.sourceSection || raw.section || '', 80),
    sourceDay: sanitizeText(raw.sourceDay || raw.day || '', 30),
    sourcePeriod: sanitizeText(raw.sourcePeriod || (raw.period ? String(raw.period) : ''), 30),
    comment: sanitizeText(raw.comment || '', 500, { allowNewlines: true }),
    updatedAt
  };
  out[timeField] = ts;
  return out;
}

function validateAndSanitizeMarkers(rawMarkers) {
  if (rawMarkers === undefined) return undefined;
  if (!Array.isArray(rawMarkers)) {
    throw new ScratchpadHttpError(400, 'deletedMarkers must be an array.', 'INVALID_INPUT');
  }
  if (rawMarkers.length > 500) {
    throw new ScratchpadHttpError(400, 'Too many deletion markers in request (max 500).', 'LIMIT_EXCEEDED');
  }
  return rawMarkers.map(m => {
    if (!m || typeof m !== 'object' || Array.isArray(m)) {
      throw new ScratchpadHttpError(400, 'Each deletion marker must be an object.', 'INVALID_INPUT');
    }
    const id = sanitizeId(m.id, 'deletedMarker');
    const scope = String(m.scope || '').trim();
    if (!VALID_MARKER_SCOPES.includes(scope)) {
      throw new ScratchpadHttpError(400, 'Invalid deletion marker scope.', 'INVALID_INPUT');
    }
    const deletedAt = sanitizeIsoDate(m.deletedAt);
    return { id, scope, deletedAt };
  });
}

function validateAndSanitizeScratchpadPayload(body, enabledRules = null) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ScratchpadHttpError(400, 'Scratchpad payload must be a JSON object.', 'INVALID_INPUT');
  }
  const scr2 = ttRulebook.isEnabledInMap(enabledRules, 'SCR-2');
  const scr3 = ttRulebook.isEnabledInMap(enabledRules, 'SCR-3');
  const scr4 = ttRulebook.isEnabledInMap(enabledRules, 'SCR-4');

  const out = {};
  if (body.notes !== undefined) {
    if (!Array.isArray(body.notes)) {
      throw new ScratchpadHttpError(400, 'notes must be an array.', 'INVALID_INPUT');
    }
    if (scr2 && body.notes.length > CAPS.notes) {
      throw new ScratchpadHttpError(400, `Maximum ${CAPS.notes} notes allowed (Rule SCR-2). Received ${body.notes.length}.`, 'SCR-2');
    }
    out.notes = body.notes.map(validateAndSanitizeNote);
  }

  if (body.savedSlots !== undefined) {
    if (!Array.isArray(body.savedSlots)) {
      throw new ScratchpadHttpError(400, 'savedSlots must be an array.', 'INVALID_INPUT');
    }
    if (scr3 && body.savedSlots.length > CAPS.savedSlots) {
      throw new ScratchpadHttpError(400, `Maximum ${CAPS.savedSlots} saved slots allowed (Rule SCR-3). Received ${body.savedSlots.length}.`, 'SCR-3');
    }
    out.savedSlots = body.savedSlots.map(s => validateAndSanitizeSlot(s, 'savedAt'));
  }

  if (body.clipboardHistory !== undefined) {
    if (!Array.isArray(body.clipboardHistory)) {
      throw new ScratchpadHttpError(400, 'clipboardHistory must be an array.', 'INVALID_INPUT');
    }
    if (scr4 && body.clipboardHistory.length > CAPS.clipboardHistory) {
      throw new ScratchpadHttpError(400, `Maximum ${CAPS.clipboardHistory} clipboard slots allowed (Rule SCR-4). Received ${body.clipboardHistory.length}.`, 'SCR-4');
    }
    out.clipboardHistory = body.clipboardHistory.map(s => validateAndSanitizeSlot(s, 'copiedAt'));
  }

  if (body.deletedMarkers !== undefined) {
    out.deletedMarkers = validateAndSanitizeMarkers(body.deletedMarkers);
  }

  if (body.activeNoteId !== undefined) {
    out.activeNoteId = body.activeNoteId === '' || body.activeNoteId === null
      ? ''
      : sanitizeId(String(body.activeNoteId), 'activeNoteId');
  }

  return out;
}

function hasResolvedTimetablePage(doc) {
  if (!doc) return false;
  if (isRealSudoUser(doc)) return true;
  if (doc.pages && doc.pages.timetable) {
    const tt = doc.pages.timetable;
    return !Array.isArray(tt.actions) || tt.actions.includes('view') || tt.actions.length > 0;
  }
  try {
    const tt = resolveAccess(doc)?.pages?.timetable;
    if (!tt) return false;
    return !Array.isArray(tt.actions) || tt.actions.includes('view') || tt.actions.length > 0;
  } catch (_) {
    return false;
  }
}

/**
 * Checks standing timetable page access (Rule SCR-1, SCR-9, VIEW-2; matches SHR-10):
 * - Students & boards are always refused (false).
 * - Sudo Admin, Super Admin, Sub-Admin/staff with timetable page right,
 *   Timetable Coordinator (RoleAssignment or resolved access), HOD, Principal -> true.
 * - Fails closed (503) if RoleAssignment DB lookup fails.
 */
async function hasStandingTimetableAccess(entity, linkedUser = null) {
  if (!entity && !linkedUser) return false;
  const primary = entity || linkedUser;
  const role = String(primary.role || linkedUser?.role || '').toLowerCase();
  const kind = String(primary.kind || linkedUser?.kind || '').toLowerCase();
  if (role === 'student' || kind === 'student' || role === 'board' || primary.identityType === 'board') {
    return false;
  }

  for (const cand of [entity, linkedUser].filter(Boolean)) {
    if (hasResolvedTimetablePage(cand)) return true;
  }

  const candidateIds = [
    entity?._id,
    entity?.teacherId,
    linkedUser?._id,
    linkedUser?.teacherId
  ].filter(Boolean).map(String);

  const trackIds = [
    entity?.trackId,
    linkedUser?.trackId
  ].filter(Boolean).map(String);

  if (mongoose.connection && (mongoose.connection.readyState === 2 || mongoose.connection.readyState === 0)) {
    try { await waitForMongooseConnection(4000); } catch (_) {}
  }

  if (isModelQueryable(M.RoleAssignment, 'findOne') && (candidateIds.length || trackIds.length)) {
    const orConds = [];
    const oidCands = candidateIds.filter(id => mongoose.isValidObjectId(id));
    if (oidCands.length) orConds.push({ teacherId: { $in: oidCands } });
    if (trackIds.length) orConds.push({ teacherTrackId: { $in: trackIds } });

    if (orConds.length) {
      let ra = null;
      try {
        ra = await safeExec(M.RoleAssignment.findOne({
          active: true,
          role: { $in: STANDING_ROLES },
          $or: orConds
        }));
      } catch (err) {
        throw new ScratchpadHttpError(503, 'Unable to verify timetable page access (database error).', 'DB_UNAVAILABLE');
      }
      if (ra) return true;
    }
  }

  return false;
}

function getAllUserIdentifiers(user) {
  return [
    user?._id,
    user?.id,
    user?.teacherId,
    user?.userId,
    user?.trackId
  ].filter(Boolean).map(String);
}

function shareMatchesRecipient(share, user) {
  if (!share || !user) return false;
  const mine = new Set(getAllUserIdentifiers(user));
  return [share.recipientId, share.recipientUserId].filter(Boolean).some(id => mine.has(String(id)));
}

function shareMatchesOwner(share, user) {
  if (!share || !user) return false;
  const mine = new Set(getAllUserIdentifiers(user));
  return Boolean(share.ownerId && mine.has(String(share.ownerId)));
}

function buildDefaultEncryptedScratchpad(userId) {
  const nowIso = new Date().toISOString();
  const plain = {
    notes: [
      {
        id: 'note_default_' + Date.now(),
        title: 'General Notes',
        content: '',
        isOpen: true,
        closedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso
      }
    ],
    savedSlots: [],
    clipboardHistory: [],
    deletedMarkers: [],
    activeNoteId: ''
  };
  plain.activeNoteId = plain.notes[0].id;
  const encrypted = encryptScratchpadDoc(plain);
  return { plain, encrypted: { userId, ...encrypted } };
}

async function getPersonalScratchpad(user) {
  getDerivedKey();
  await assertDbReady(M.UserTimetableScratchpad, 'findOne');

  const userId = resolveScratchpadUserId(user);
  if (!userId) {
    throw new ScratchpadHttpError(401, 'Invalid user identity for scratchpad.', 'INVALID_USER');
  }

  let doc;
  try {
    doc = await safeExec(M.UserTimetableScratchpad.findOne({ userId }));
  } catch (err) {
    if (err.name === 'CastError' || err.name === 'ValidationError') {
      throw new ScratchpadHttpError(400, 'Invalid scratchpad query identifier.', 'INVALID_INPUT');
    }
    throw new ScratchpadHttpError(503, 'Database error loading scratchpad.', 'DB_UNAVAILABLE');
  }

  if (!doc) {
    await assertDbReady(M.UserTimetableScratchpad, 'create');
    const def = buildDefaultEncryptedScratchpad(userId);
    try {
      await M.UserTimetableScratchpad.create(def.encrypted);
    } catch (err) {
      if (err instanceof ScratchpadCryptoError) throw err;
      console.error('[scratchpadService] DB error initializing scratchpad:', err.name, err.code || '', err.message);
      if (err && err.code === 11000) {
        doc = await safeExec(M.UserTimetableScratchpad.findOne({ userId }));
        if (doc) return decryptScratchpadDoc(doc, { allowPlainLegacy: true });
      }
      if (err && (err.name === 'ValidationError' || err.name === 'CastError')) {
        throw new ScratchpadHttpError(400, 'Failed to initialize scratchpad: ' + err.message, 'VALIDATION_ERROR');
      }
      if (err && (err.name === 'MongoServerError' && err.code === 121)) {
        throw new ScratchpadHttpError(400, 'Failed to initialize scratchpad: Document schema validation failed.', 'VALIDATION_ERROR');
      }
      throw new ScratchpadHttpError(503, 'Database error initializing scratchpad.', 'DB_UNAVAILABLE');
    }
    return {
      ...def.plain,
      lastSync: def.encrypted.lastSync.toISOString()
    };
  }

  return decryptScratchpadDoc(doc, { allowPlainLegacy: true });
}

async function syncPersonalScratchpad(user, rawBody, opts = {}) {
  getDerivedKey();
  await assertDbReady(M.UserTimetableScratchpad, 'findOne');
  await assertDbReady(M.UserTimetableScratchpad, 'findOneAndUpdate');

  const enabledRules = opts.enabledRules || await ttRulebook.getEnabledRulesMap();
  const sanitized = validateAndSanitizeScratchpadPayload(rawBody, enabledRules);
  const userId = resolveScratchpadUserId(user);
  if (!userId) {
    throw new ScratchpadHttpError(401, 'Invalid user identity for scratchpad sync.', 'INVALID_USER');
  }

  let existingDoc;
  try {
    existingDoc = await safeExec(M.UserTimetableScratchpad.findOne({ userId }));
  } catch (err) {
    if (err.name === 'CastError' || err.name === 'ValidationError') {
      throw new ScratchpadHttpError(400, 'Invalid scratchpad query identifier.', 'INVALID_INPUT');
    }
    throw new ScratchpadHttpError(503, 'Database error loading scratchpad for sync.', 'DB_UNAVAILABLE');
  }

  const existingPlain = existingDoc
    ? decryptScratchpadDoc(existingDoc, { allowPlainLegacy: true })
    : { notes: [], savedSlots: [], clipboardHistory: [], deletedMarkers: [], activeNoteId: '' };

  const incomingForMerge = {
    notes: sanitized.notes !== undefined ? sanitized.notes : [],
    savedSlots: sanitized.savedSlots !== undefined ? sanitized.savedSlots : [],
    clipboardHistory: sanitized.clipboardHistory !== undefined ? sanitized.clipboardHistory : [],
    deletedMarkers: sanitized.deletedMarkers !== undefined ? sanitized.deletedMarkers : [],
    activeNoteId: sanitized.activeNoteId !== undefined ? sanitized.activeNoteId : existingPlain.activeNoteId
  };

  const scr2Enabled = ttRulebook.isEnabledInMap(enabledRules, 'SCR-2');
  const scr3Enabled = ttRulebook.isEnabledInMap(enabledRules, 'SCR-3');
  const scr4Enabled = ttRulebook.isEnabledInMap(enabledRules, 'SCR-4');
  const merged = mergeScratchpadStates(existingPlain, incomingForMerge, {
    ignoreNotesCap: !scr2Enabled,
    ignoreSavedSlotsCap: !scr3Enabled,
    ignoreClipboardCap: !scr4Enabled
  });
  if (!merged.ok) {
    const first = merged.overLimit[0];
    const codeMap = { notes: 'SCR-2', savedSlots: 'SCR-3', clipboardHistory: 'SCR-4' };
    const code = codeMap[first.scope] || 'LIMIT_EXCEEDED';
    if (!code || ttRulebook.isEnabledInMap(enabledRules, code)) {
      throw new ScratchpadHttpError(
        400,
        `Merged scratchpad exceeds ${first.scope} limit (${first.count} of max ${first.limit}). Remove items before syncing.`,
        code,
        { overLimit: merged.overLimit }
      );
    }
  }

  // Enforce SCR-2 when enabled: if notes exist after merge, at least one note must remain open
  if (scr2Enabled && merged.state.notes.length > 0 && !merged.state.notes.some(n => n.isOpen !== false)) {
    throw new ScratchpadHttpError(400, 'Cannot close the last open note (Rule SCR-2).', 'SCR-2');
  }

  const encrypted = encryptScratchpadDoc(merged.state);

  try {
    await M.UserTimetableScratchpad.findOneAndUpdate(
      { userId },
      { $set: encrypted },
      { returnDocument: 'after', upsert: true }
    );
  } catch (err) {
    if (err instanceof ScratchpadCryptoError) throw err;
    console.error('[scratchpadService] DB error in syncPersonalScratchpad:', err.name, err.code || '', err.message);
    if (err && (err.name === 'ValidationError' || err.name === 'CastError')) {
      throw new ScratchpadHttpError(400, 'Failed to save scratchpad: ' + err.message, 'VALIDATION_ERROR');
    }
    if (err && (err.name === 'MongoServerError' && err.code === 121)) {
      throw new ScratchpadHttpError(400, 'Failed to save scratchpad: Document schema validation failed.', 'VALIDATION_ERROR');
    }
    throw new ScratchpadHttpError(503, 'Database error saving scratchpad.', 'DB_UNAVAILABLE');
  }

  return {
    ...merged.state,
    lastSync: encrypted.lastSync.toISOString()
  };
}

async function resolveTargetRecipient(recipientIdRaw) {
  if (!recipientIdRaw || !mongoose.isValidObjectId(String(recipientIdRaw))) {
    throw new ScratchpadHttpError(400, 'Valid recipient user/teacher ID is required.', 'INVALID_ID');
  }
  const targetId = new mongoose.Types.ObjectId(String(recipientIdRaw));

  await assertDbReady(M.Teacher, 'findById');
  let teacher = null;
  let user = null;
  try {
    teacher = await safeExec(M.Teacher.findById(targetId));
    if (!teacher && isModelQueryable(M.User, 'findById')) {
      user = await safeExec(M.User.findById(targetId));
      if (user && user.teacherId) {
        teacher = await safeExec(M.Teacher.findById(user.teacherId));
      }
    } else if (teacher && isModelQueryable(M.User, 'findOne')) {
      user = await safeExec(M.User.findOne({ $or: [{ teacherId: teacher._id }, { trackId: teacher.trackId }] }));
    }
  } catch (err) {
    if (err instanceof ScratchpadHttpError) throw err;
    throw new ScratchpadHttpError(503, 'Unable to verify share recipient.', 'DB_UNAVAILABLE');
  }

  if (!teacher && !user) {
    throw new ScratchpadHttpError(404, 'Recipient staff member not found.', 'NOT_FOUND');
  }

  if ((user && user.role === 'student') || (teacher && teacher.role === 'student')) {
    throw new ScratchpadHttpError(403, 'Students cannot receive scratchpad shares (Rule VIEW-2, SCR-9).', 'SCR-9');
  }

  const allowed = await hasStandingTimetableAccess(teacher, user);
  if (!allowed) {
    throw new ScratchpadHttpError(
      403,
      'Scratchpad can only be shared with staff who have timetable page access (Rule SCR-9).',
      'SCR-9'
    );
  }

  return {
    recipientId: teacher?._id || user?._id,
    recipientUserId: user?._id || null,
    recipientName: teacher?.fullName || teacher?.name || user?.name || user?.username || 'Staff',
    recipientRole: teacher?.designation || resolveAccess(teacher || user).accessRole || 'staff'
  };
}

async function listShareCandidates(user, queryText = '') {
  await assertDbReady(M.Teacher, 'find');
  const q = sanitizeText(queryText || '', 80);
  const filter = { isActive: { $ne: false } };
  if (q) {
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'i');
    filter.$or = [{ fullName: re }, { name: re }, { employeeNo: re }, { email: re }, { username: re }];
  }

  let teachers = [];
  let roleAssignments = [];
  try {
    teachers = (await safeExec(
      M.Teacher.find(filter).select('_id fullName name deptId department deptCode designation email trackId specials pageRights role').limit(60)
    )) || [];
    if (isModelQueryable(M.RoleAssignment, 'find')) {
      roleAssignments = (await safeExec(M.RoleAssignment.find({ active: true, role: { $in: STANDING_ROLES } }))) || [];
    }
  } catch (_) {
    throw new ScratchpadHttpError(503, 'Unable to load staff directory for scratchpad sharing.', 'DB_UNAVAILABLE');
  }

  const roleSet = new Set();
  for (const ra of roleAssignments) {
    if (ra?.teacherId) roleSet.add(String(ra.teacherId));
    if (ra?.teacherTrackId) roleSet.add(String(ra.teacherTrackId));
  }

  const mine = new Set(getAllUserIdentifiers(user));
  const candidates = [];
  for (const t of teachers) {
    if (!t || mine.has(String(t._id)) || (t.trackId && mine.has(String(t.trackId)))) continue;
    let hasAccess = hasResolvedTimetablePage(t);
    if (!hasAccess && (roleSet.has(String(t._id)) || (t.trackId && roleSet.has(String(t.trackId))))) {
      hasAccess = true;
    }
    if (!hasAccess) continue;

    candidates.push({
      recipientId: String(t._id),
      name: t.fullName || t.name || 'Faculty',
      department: t.department || t.deptCode || '',
      designation: t.designation || ''
    });
    if (candidates.length >= 25) break;
  }

  return candidates;
}

async function listUserShares(user) {
  await assertDbReady(M.ScratchpadShare, 'find');
  const mine = getAllUserIdentifiers(user).filter(id => mongoose.isValidObjectId(id));
  if (!mine.length) return { outgoing: [], incoming: [] };

  let outgoing = [];
  let incoming = [];
  try {
    outgoing = (await safeExec(
      M.ScratchpadShare.find({ ownerId: { $in: mine }, status: 'active' }).sort({ createdAt: -1 })
    )) || [];
    incoming = (await safeExec(
      M.ScratchpadShare.find({
        status: 'active',
        $or: [{ recipientId: { $in: mine } }, { recipientUserId: { $in: mine } }]
      }).sort({ createdAt: -1 })
    )) || [];
  } catch (_) {
    throw new ScratchpadHttpError(503, 'Unable to load scratchpad shares.', 'DB_UNAVAILABLE');
  }

  return { outgoing, incoming };
}

async function createOrUpdateShare(user, body, opts = {}) {
  const enabledRules = opts.enabledRules || await ttRulebook.getEnabledRulesMap();
  if (!ttRulebook.isEnabledInMap(enabledRules, 'SCR-9')) {
    throw new ScratchpadHttpError(403, 'Scratchpad sharing is currently turned off in the Timetable Rule Book (Rule SCR-9).', 'SCR-9');
  }
  getDerivedKey();
  await assertDbReady(M.ScratchpadShare, 'findOne');
  await assertDbReady(M.ScratchpadShare, 'create');

  if (!body || typeof body !== 'object') {
    throw new ScratchpadHttpError(400, 'Share payload is required.', 'INVALID_INPUT');
  }
  const ownerId = user?._id || user?.id;
  const recipientIdInput = body.recipientId || body.userId;
  if (!recipientIdInput) {
    throw new ScratchpadHttpError(400, 'recipientId is required.', 'INVALID_INPUT');
  }
  const mine = new Set(getAllUserIdentifiers(user));
  if (mine.has(String(recipientIdInput))) {
    throw new ScratchpadHttpError(400, 'Cannot share your scratchpad with yourself.', 'INVALID_INPUT');
  }

  const level = String(body.level || 'view').toLowerCase().trim();
  if (!['view', 'edit'].includes(level)) {
    throw new ScratchpadHttpError(400, 'Share level must be "view" or "edit" (Rule SCR-9).', 'INVALID_LEVEL');
  }

  const scopeType = String(body.scopeType || '').toLowerCase().trim();
  if (!['tabs', 'note'].includes(scopeType)) {
    throw new ScratchpadHttpError(400, 'scopeType must be "tabs" or "note" (Rule SCR-9).', 'INVALID_SCOPE');
  }

  let tabs = [];
  let noteId = '';
  if (scopeType === 'tabs') {
    if (!Array.isArray(body.tabs) || body.tabs.length === 0) {
      throw new ScratchpadHttpError(400, 'Select at least one tab to share.', 'INVALID_SCOPE');
    }
    const uniqueTabs = [...new Set(body.tabs.map(t => String(t).trim().toLowerCase()))];
    if (uniqueTabs.some(t => !VALID_TABS.includes(t))) {
      throw new ScratchpadHttpError(400, 'Invalid tab name. Allowed: notes, stash, clipboard.', 'INVALID_SCOPE');
    }
    tabs = uniqueTabs;
  } else {
    noteId = sanitizeId(String(body.noteId || ''), 'noteId');
    const ownerPad = await getPersonalScratchpad(user);
    if (!ownerPad.notes.some(n => n.id === noteId)) {
      throw new ScratchpadHttpError(404, 'The selected note does not exist in your scratchpad.', 'NOT_FOUND');
    }
  }

  const recipient = await resolveTargetRecipient(recipientIdInput);

  // Re-verify recipient isn't actually the owner via linked Teacher/User ID
  if (mine.has(String(recipient.recipientId)) || (recipient.recipientUserId && mine.has(String(recipient.recipientUserId)))) {
    throw new ScratchpadHttpError(400, 'Cannot share your scratchpad with yourself.', 'INVALID_INPUT');
  }

  let existing = null;
  try {
    existing = await M.ScratchpadShare.findOne({
      ownerId,
      recipientId: recipient.recipientId,
      scopeType,
      noteId,
      status: 'active'
    });
  } catch (_) {
    throw new ScratchpadHttpError(503, 'Database error checking existing scratchpad shares.', 'DB_UNAVAILABLE');
  }

  const ownerName = sanitizeText(user.fullName || user.name || user.username || 'Staff', 120);
  if (existing) {
    existing.level = level;
    existing.tabs = tabs;
    existing.ownerName = ownerName;
    existing.recipientName = recipient.recipientName;
    existing.recipientRole = recipient.recipientRole;
    existing.recipientUserId = recipient.recipientUserId;
    await existing.save();
    return { share: existing.toObject ? existing.toObject() : existing, created: false };
  }

  const created = await M.ScratchpadShare.create({
    ownerId,
    ownerName,
    recipientId: recipient.recipientId,
    recipientUserId: recipient.recipientUserId,
    recipientName: recipient.recipientName,
    recipientRole: recipient.recipientRole,
    level,
    scopeType,
    tabs,
    noteId,
    status: 'active',
    createdBy: ownerId
  });
  return { share: created.toObject ? created.toObject() : created, created: true };
}

async function updateShare(user, shareIdRaw, body, opts = {}) {
  const enabledRules = opts.enabledRules || await ttRulebook.getEnabledRulesMap();
  if (!ttRulebook.isEnabledInMap(enabledRules, 'SCR-9')) {
    throw new ScratchpadHttpError(403, 'Scratchpad sharing is currently turned off in the Timetable Rule Book (Rule SCR-9).', 'SCR-9');
  }
  await assertDbReady(M.ScratchpadShare, 'findById');
  if (!mongoose.isValidObjectId(String(shareIdRaw || ''))) {
    throw new ScratchpadHttpError(400, 'Invalid shareId.', 'INVALID_ID');
  }
  const share = await M.ScratchpadShare.findById(shareIdRaw);
  if (!share || share.status !== 'active') {
    throw new ScratchpadHttpError(404, 'Active scratchpad share not found.', 'NOT_FOUND');
  }
  if (!shareMatchesOwner(share, user)) {
    throw new ScratchpadHttpError(403, 'Only the scratchpad owner can modify this share (Rule SCR-9).', 'SCR-9');
  }

  await resolveTargetRecipient(share.recipientId);

  if (body && body.level !== undefined) {
    const level = String(body.level).toLowerCase().trim();
    if (!['view', 'edit'].includes(level)) {
      throw new ScratchpadHttpError(400, 'Share level must be "view" or "edit".', 'INVALID_LEVEL');
    }
    share.level = level;
  }

  if (body && body.tabs !== undefined) {
    if (share.scopeType !== 'tabs') {
      throw new ScratchpadHttpError(400, 'Cannot set tabs on a single-note share.', 'INVALID_SCOPE');
    }
    if (!Array.isArray(body.tabs) || body.tabs.length === 0) {
      throw new ScratchpadHttpError(400, 'Select at least one tab to share.', 'INVALID_SCOPE');
    }
    const uniqueTabs = [...new Set(body.tabs.map(t => String(t).trim().toLowerCase()))];
    if (uniqueTabs.some(t => !VALID_TABS.includes(t))) {
      throw new ScratchpadHttpError(400, 'Invalid tab name.', 'INVALID_SCOPE');
    }
    share.tabs = uniqueTabs;
  }

  await share.save();
  return share.toObject ? share.toObject() : share;
}

async function revokeShare(user, shareIdRaw) {
  await assertDbReady(M.ScratchpadShare, 'findById');
  if (!mongoose.isValidObjectId(String(shareIdRaw || ''))) {
    throw new ScratchpadHttpError(400, 'Invalid shareId.', 'INVALID_ID');
  }
  const share = await M.ScratchpadShare.findById(shareIdRaw);
  if (!share || share.status !== 'active') {
    throw new ScratchpadHttpError(404, 'Active scratchpad share not found.', 'NOT_FOUND');
  }
  if (!shareMatchesOwner(share, user)) {
    throw new ScratchpadHttpError(403, 'Only the scratchpad owner can remove this share (Rule SCR-9).', 'SCR-9');
  }

  share.status = 'revoked';
  share.revokedAt = new Date();
  await share.save();
  return share.toObject ? share.toObject() : share;
}

function projectSharedView(share, ownerPlain) {
  const s = typeof share.toObject === 'function' ? share.toObject() : share;
  if (s.scopeType === 'note') {
    const target = (ownerPlain.notes || []).find(n => n.id === s.noteId) || null;
    return {
      share: s,
      ownerName: s.ownerName || 'Owner',
      notes: target ? [target] : [],
      savedSlots: [],
      clipboardHistory: [],
      activeNoteId: target ? target.id : '',
      noteDeleted: !target
    };
  }

  const tabs = new Set(Array.isArray(s.tabs) ? s.tabs : []);
  const notes = tabs.has('notes') ? (ownerPlain.notes || []) : [];
  const openNotes = notes.filter(n => n.isOpen !== false);
  const activeNoteId = notes.some(n => n.id === ownerPlain.activeNoteId)
    ? ownerPlain.activeNoteId
    : (openNotes[0]?.id || notes[0]?.id || '');

  return {
    share: s,
    ownerName: s.ownerName || 'Owner',
    notes,
    savedSlots: tabs.has('stash') ? (ownerPlain.savedSlots || []) : [],
    clipboardHistory: tabs.has('clipboard') ? (ownerPlain.clipboardHistory || []) : [],
    activeNoteId
  };
}

async function loadActiveShareForReader(user, shareIdRaw, requireEdit = false) {
  getDerivedKey();
  await assertDbReady(M.ScratchpadShare, 'findById');
  await assertDbReady(M.UserTimetableScratchpad, 'findOne');

  if (!mongoose.isValidObjectId(String(shareIdRaw || ''))) {
    throw new ScratchpadHttpError(400, 'Invalid shareId.', 'INVALID_ID');
  }
  let share;
  try {
    share = await safeExec(M.ScratchpadShare.findById(shareIdRaw));
  } catch (_) {
    throw new ScratchpadHttpError(503, 'Database error loading share.', 'DB_UNAVAILABLE');
  }
  if (!share || share.status !== 'active') {
    throw new ScratchpadHttpError(404, 'Scratchpad share not found or has been removed.', 'NOT_FOUND');
  }
  if (!shareMatchesRecipient(share, user) && !shareMatchesOwner(share, user)) {
    throw new ScratchpadHttpError(403, 'You do not have access to this shared scratchpad (Rule SCR-9).', 'SCR-9');
  }
  if (requireEdit && !shareMatchesOwner(share, user) && share.level !== 'edit') {
    throw new ScratchpadHttpError(403, 'This scratchpad share is view-only (Rule SCR-9).', 'SCR-9');
  }

  let ownerDoc;
  try {
    ownerDoc = await safeExec(M.UserTimetableScratchpad.findOne({ userId: share.ownerId }));
  } catch (_) {
    throw new ScratchpadHttpError(503, 'Database error loading shared scratchpad.', 'DB_UNAVAILABLE');
  }

  const ownerPlain = ownerDoc
    ? decryptScratchpadDoc(ownerDoc, { allowPlainLegacy: true })
    : { notes: [], savedSlots: [], clipboardHistory: [], deletedMarkers: [], activeNoteId: '' };

  return { share, ownerPlain };
}

async function getSharedScratchpad(user, shareIdRaw) {
  const { share, ownerPlain } = await loadActiveShareForReader(user, shareIdRaw, false);
  return projectSharedView(share, ownerPlain);
}

async function updateSharedScratchpad(user, shareIdRaw, rawBody) {
  const { share, ownerPlain } = await loadActiveShareForReader(user, shareIdRaw, true);
  await assertDbReady(M.UserTimetableScratchpad, 'findOneAndUpdate');

  const isOwner = shareMatchesOwner(share, user);
  const sanitized = validateAndSanitizeScratchpadPayload(rawBody);
  const nextPlain = {
    notes: (ownerPlain.notes || []).map(n => ({ ...n })),
    savedSlots: (ownerPlain.savedSlots || []).map(s => ({ ...s })),
    clipboardHistory: (ownerPlain.clipboardHistory || []).map(s => ({ ...s })),
    deletedMarkers: (ownerPlain.deletedMarkers || []).map(m => ({ ...m })),
    activeNoteId: ownerPlain.activeNoteId || ''
  };

  if (share.scopeType === 'note') {
    if (sanitized.savedSlots !== undefined || sanitized.clipboardHistory !== undefined) {
      throw new ScratchpadHttpError(403, 'Single-note share cannot modify Saved Slots or Clipboard (Rule SCR-9).', 'SCR-9');
    }
    if (sanitized.deletedMarkers && sanitized.deletedMarkers.length > 0 && !isOwner) {
      throw new ScratchpadHttpError(403, 'Only the scratchpad owner may delete notes (Rule SCR-2).', 'SCR-2');
    }
    if (!Array.isArray(sanitized.notes)) {
      throw new ScratchpadHttpError(400, 'notes array is required for single-note update.', 'INVALID_INPUT');
    }
    if (sanitized.notes.length !== 1 || sanitized.notes[0].id !== share.noteId) {
      throw new ScratchpadHttpError(403, 'Single-note share may only edit the shared note (Rule SCR-9).', 'SCR-9');
    }
    const idx = nextPlain.notes.findIndex(n => n.id === share.noteId);
    if (idx < 0) {
      throw new ScratchpadHttpError(404, 'The shared note no longer exists.', 'NOT_FOUND');
    }
    const incoming = sanitized.notes[0];
    if (!isOwner && incoming.isOpen === false && nextPlain.notes[idx].isOpen !== false) {
      throw new ScratchpadHttpError(403, 'Single-note share cannot close or delete the shared note (Rule SCR-9).', 'SCR-9');
    }
    nextPlain.notes[idx] = {
      ...nextPlain.notes[idx],
      title: incoming.title,
      content: incoming.content,
      updatedAt: new Date().toISOString()
    };
  } else {
    const allowedTabs = new Set(Array.isArray(share.tabs) ? share.tabs : []);
    if (sanitized.notes !== undefined && !allowedTabs.has('notes')) {
      throw new ScratchpadHttpError(403, 'Notepad tab is not shared with you (Rule SCR-9).', 'SCR-9');
    }
    if (sanitized.savedSlots !== undefined && !allowedTabs.has('stash')) {
      throw new ScratchpadHttpError(403, 'Saved Slots tab is not shared with you (Rule SCR-9).', 'SCR-9');
    }
    if (sanitized.clipboardHistory !== undefined && !allowedTabs.has('clipboard')) {
      throw new ScratchpadHttpError(403, 'Clipboard tab is not shared with you (Rule SCR-9).', 'SCR-9');
    }

    if (sanitized.notes !== undefined) {
      if (!isOwner) {
        if (sanitized.deletedMarkers && sanitized.deletedMarkers.some(m => m.scope === 'notes')) {
          throw new ScratchpadHttpError(403, 'Only the scratchpad owner may delete notes (Rule SCR-2).', 'SCR-2');
        }
        const incomingIds = new Set(sanitized.notes.map(n => n.id));
        const missingOwnerNote = (ownerPlain.notes || []).some(n => !incomingIds.has(n.id));
        if (missingOwnerNote) {
          throw new ScratchpadHttpError(403, 'Only the scratchpad owner may delete notes (Rule SCR-2).', 'SCR-2');
        }
      }
    }

    const incomingMarkers = (sanitized.deletedMarkers || []).filter(m => {
      if (m.scope === 'notes') return isOwner && allowedTabs.has('notes');
      if (m.scope === 'savedSlots') return allowedTabs.has('stash');
      if (m.scope === 'clipboardHistory') return allowedTabs.has('clipboard');
      return false;
    });

    const mergeClient = {
      notes: allowedTabs.has('notes') && sanitized.notes !== undefined ? sanitized.notes : [],
      savedSlots: allowedTabs.has('stash') && sanitized.savedSlots !== undefined ? sanitized.savedSlots : [],
      clipboardHistory: allowedTabs.has('clipboard') && sanitized.clipboardHistory !== undefined ? sanitized.clipboardHistory : [],
      deletedMarkers: incomingMarkers,
      activeNoteId: ownerPlain.activeNoteId
    };

    const merged = mergeScratchpadStates(nextPlain, mergeClient);
    if (!merged.ok) {
      const first = merged.overLimit[0];
      throw new ScratchpadHttpError(
        400,
        `Shared scratchpad exceeds ${first.scope} limit (${first.count}/${first.limit}).`,
        'LIMIT_EXCEEDED'
      );
    }
    if (merged.state.notes.length > 0 && !merged.state.notes.some(n => n.isOpen !== false)) {
      throw new ScratchpadHttpError(400, 'Cannot close the last open note (Rule SCR-2).', 'SCR-2');
    }

    if (allowedTabs.has('notes') && sanitized.notes !== undefined) nextPlain.notes = merged.state.notes;
    if (allowedTabs.has('stash') && sanitized.savedSlots !== undefined) nextPlain.savedSlots = merged.state.savedSlots;
    if (allowedTabs.has('clipboard') && sanitized.clipboardHistory !== undefined) nextPlain.clipboardHistory = merged.state.clipboardHistory;
    nextPlain.deletedMarkers = merged.state.deletedMarkers;
  }

  const encrypted = encryptScratchpadDoc(nextPlain);
  await M.UserTimetableScratchpad.findOneAndUpdate(
    { userId: share.ownerId },
    { $set: encrypted },
    { returnDocument: 'after', upsert: true }
  );

  return projectSharedView(share, nextPlain);
}

module.exports = {
  ScratchpadHttpError,
  hasStandingTimetableAccess,
  validateAndSanitizeScratchpadPayload,
  getPersonalScratchpad,
  syncPersonalScratchpad,
  listShareCandidates,
  listUserShares,
  createOrUpdateShare,
  updateShare,
  revokeShare,
  getSharedScratchpad,
  updateSharedScratchpad
};
