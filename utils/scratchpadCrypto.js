/**
 * utils/scratchpadCrypto.js
 * Per-field AES-256-GCM authenticated encryption for Workspace Scratchpad (Rule SCR-8).
 *
 * Key source: process.env.SCRATCHPAD_KEY (validated via config/index.js and at call time).
 * Fail-closed: if SCRATCHPAD_KEY is missing, invalid, or fails GCM authentication on decrypt,
 * throws ScratchpadCryptoError (statusCode = 503). Never stores plain text on write.
 */
'use strict';

const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const PREFIX = 'enc:v1:';
const ENVELOPE_RE = /^enc:v1:([0-9a-f]{24}):([0-9a-f]{32}):([0-9a-f]*)$/i;
const INSECURE_DEFAULTS = new Set([
  'dev-secret', 'secret', 'changeme', 'password', 'default', '123456', 'admin', 'jwt-secret', 'eams-admin@123'
]);

const ENCRYPTED_SLOT_STRING_FIELDS = [
  'subject', 'subjectCode', 'subjectId',
  'teacher', 'teacherId', 'teacherTrackId',
  'room', 'roomId',
  'type', 'kind', 'part',
  'sourceSection', 'sourceDay', 'sourcePeriod',
  'comment'
];

class ScratchpadCryptoError extends Error {
  constructor(message, code = 'SCRATCHPAD_KEY_ERROR', statusCode = 503) {
    super(message);
    this.name = 'ScratchpadCryptoError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

/**
 * Resolves and validates SCRATCHPAD_KEY at runtime.
 * Returns a 32-byte AES-256 key derived via SHA-256, or throws 503 fail-closed.
 */
function getDerivedKey() {
  let raw = process.env.SCRATCHPAD_KEY;
  if (raw === undefined && typeof require !== 'undefined') {
    try {
      const cfg = require('../config');
      if (typeof cfg?.SCRATCHPAD_KEY === 'string' && cfg.SCRATCHPAD_KEY.trim()) {
        raw = cfg.SCRATCHPAD_KEY;
      }
    } catch (_) {}
    if (raw === undefined) {
      try {
        require('dotenv').config();
        raw = process.env.SCRATCHPAD_KEY;
      } catch (_) {}
    }
  }
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new ScratchpadCryptoError(
      'Scratchpad encryption key is not configured. Please set SCRATCHPAD_KEY.',
      'SCRATCHPAD_KEY_MISSING',
      503
    );
  }
  const trimmed = raw.trim();
  if (INSECURE_DEFAULTS.has(trimmed.toLowerCase()) || trimmed.length < 16) {
    throw new ScratchpadCryptoError(
      'Scratchpad encryption key is invalid. Please set a valid SCRATCHPAD_KEY.',
      'SCRATCHPAD_KEY_INVALID',
      503
    );
  }
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

function isEncryptedValue(val) {
  return typeof val === 'string' && val.startsWith(PREFIX);
}

function encryptField(val) {
  const key = getDerivedKey();
  const str = val === null || val === undefined ? '' : String(val);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  let encrypted = cipher.update(str, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');
  return `${PREFIX}${iv.toString('hex')}:${authTag}:${encrypted}`;
}

function decryptField(val, opts = {}) {
  const allowPlainLegacy = opts.allowPlainLegacy !== false;
  // Validate key first so missing/invalid SCRATCHPAD_KEY always fails closed (503),
  // even before inspecting existing documents.
  const key = getDerivedKey();

  if (val === null || val === undefined) return '';

  if (typeof val !== 'string') {
    if (allowPlainLegacy) return String(val);
    throw new ScratchpadCryptoError(
      'Unexpected unencrypted scratchpad field encountered.',
      'SCRATCHPAD_PLAIN_FORBIDDEN',
      503
    );
  }

  if (!isEncryptedValue(val)) {
    if (allowPlainLegacy) return val;
    throw new ScratchpadCryptoError(
      'Unencrypted scratchpad field cannot be read in strict mode.',
      'SCRATCHPAD_PLAIN_FORBIDDEN',
      503
    );
  }

  const m = val.match(ENVELOPE_RE);
  if (!m) {
    throw new ScratchpadCryptoError(
      'Corrupted scratchpad ciphertext envelope. Verify SCRATCHPAD_KEY.',
      'SCRATCHPAD_DECRYPT_FAILED',
      503
    );
  }

  try {
    const iv = Buffer.from(m[1], 'hex');
    const authTag = Buffer.from(m[2], 'hex');
    const encryptedHex = m[3] || '';
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch (_) {
    throw new ScratchpadCryptoError(
      'Scratchpad decryption failed: SCRATCHPAD_KEY is wrong or data was tampered.',
      'SCRATCHPAD_KEY_MISMATCH',
      503
    );
  }
}

function encryptNote(note) {
  getDerivedKey();
  return {
    id: String(note.id),
    title: encryptField(note.title || 'Untitled Note'),
    content: encryptField(note.content || ''),
    isOpen: note.isOpen !== false,
    closedAt: note.closedAt ? new Date(note.closedAt) : null,
    createdAt: note.createdAt ? new Date(note.createdAt) : new Date(),
    updatedAt: note.updatedAt ? new Date(note.updatedAt) : new Date()
  };
}

function decryptNote(rawNote, opts = {}) {
  const plain = typeof rawNote?.toObject === 'function' ? rawNote.toObject() : (rawNote || {});
  return {
    id: String(plain.id || ''),
    title: decryptField(plain.title, opts) || 'Untitled Note',
    content: decryptField(plain.content, opts),
    isOpen: plain.isOpen !== false,
    closedAt: plain.closedAt ? new Date(plain.closedAt).toISOString() : null,
    createdAt: plain.createdAt ? new Date(plain.createdAt).toISOString() : new Date().toISOString(),
    updatedAt: plain.updatedAt ? new Date(plain.updatedAt).toISOString() : new Date().toISOString()
  };
}

function encryptSlot(slot, timeField = 'savedAt') {
  getDerivedKey();
  const out = {
    id: String(slot.id),
    duration: encryptField(String(Math.max(1, Math.min(3, Number(slot.duration || slot.span || 1) || 1)))),
    isLab: encryptField(Boolean(slot.isLab || (slot.type && /lab/i.test(slot.type))) ? 'true' : 'false'),
    updatedAt: slot.updatedAt ? new Date(slot.updatedAt) : new Date(slot[timeField] || Date.now())
  };
  for (const field of ENCRYPTED_SLOT_STRING_FIELDS) {
    out[field] = encryptField(slot[field] !== null && slot[field] !== undefined ? String(slot[field]) : '');
  }
  if (timeField === 'copiedAt') {
    out.copiedAt = slot.copiedAt ? new Date(slot.copiedAt) : new Date();
  } else {
    out.savedAt = slot.savedAt ? new Date(slot.savedAt) : new Date();
  }
  return out;
}

function decryptSlot(rawSlot, timeField = 'savedAt', opts = {}) {
  const plain = typeof rawSlot?.toObject === 'function' ? rawSlot.toObject() : (rawSlot || {});
  const out = {
    id: String(plain.id || '')
  };

  for (const field of ENCRYPTED_SLOT_STRING_FIELDS) {
    const val = plain[field];
    if (val === null || val === undefined) {
      out[field] = (field === 'subjectId' || field === 'teacherId' || field === 'roomId') ? null : '';
    } else if (typeof val === 'object' && !isEncryptedValue(val) && opts.allowPlainLegacy !== false) {
      // Legacy Mongo ObjectId before migration
      out[field] = String(val);
    } else {
      const dec = decryptField(val, opts);
      if (field === 'subjectId' || field === 'teacherId' || field === 'roomId') {
        out[field] = dec ? dec : null;
      } else {
        out[field] = dec;
      }
    }
  }

  // Decrypt duration
  if (typeof plain.duration === 'number' && opts.allowPlainLegacy !== false) {
    out.duration = Math.max(1, Math.min(3, Math.trunc(plain.duration) || 1));
  } else {
    const durStr = decryptField(plain.duration, opts);
    out.duration = Math.max(1, Math.min(3, parseInt(durStr, 10) || 1));
  }

  // Decrypt isLab
  if (typeof plain.isLab === 'boolean' && opts.allowPlainLegacy !== false) {
    out.isLab = plain.isLab;
  } else {
    const labStr = decryptField(plain.isLab, opts);
    out.isLab = labStr === 'true' || labStr === '1';
  }

  const ts = plain[timeField] || plain.updatedAt || Date.now();
  const upd = plain.updatedAt || ts;
  out[timeField] = new Date(ts).toISOString();
  out.updatedAt = new Date(upd).toISOString();
  return out;
}

function encryptScratchpadDoc(plainState) {
  getDerivedKey();
  return {
    notes: (plainState.notes || []).map(encryptNote),
    savedSlots: (plainState.savedSlots || []).map(s => encryptSlot(s, 'savedAt')),
    clipboardHistory: (plainState.clipboardHistory || []).map(s => encryptSlot(s, 'copiedAt')),
    deletedMarkers: Array.isArray(plainState.deletedMarkers)
      ? plainState.deletedMarkers.map(m => ({
        id: String(m.id),
        scope: String(m.scope),
        deletedAt: new Date(m.deletedAt)
      }))
      : [],
    activeNoteId: String(plainState.activeNoteId || ''),
    lastSync: new Date()
  };
}

function decryptScratchpadDoc(doc, opts = {}) {
  const plain = typeof doc?.toObject === 'function' ? doc.toObject() : (doc || {});
  getDerivedKey();
  return {
    _id: plain._id ? String(plain._id) : undefined,
    userId: plain.userId ? String(plain.userId) : undefined,
    notes: Array.isArray(plain.notes) ? plain.notes.map(n => decryptNote(n, opts)) : [],
    savedSlots: Array.isArray(plain.savedSlots) ? plain.savedSlots.map(s => decryptSlot(s, 'savedAt', opts)) : [],
    clipboardHistory: Array.isArray(plain.clipboardHistory) ? plain.clipboardHistory.map(s => decryptSlot(s, 'copiedAt', opts)) : [],
    deletedMarkers: Array.isArray(plain.deletedMarkers)
      ? plain.deletedMarkers.map(m => ({
        id: String(m.id || ''),
        scope: String(m.scope || ''),
        deletedAt: m.deletedAt ? new Date(m.deletedAt).toISOString() : new Date(0).toISOString()
      }))
      : [],
    activeNoteId: String(plain.activeNoteId || ''),
    lastSync: plain.lastSync ? new Date(plain.lastSync).toISOString() : null
  };
}

/**
 * Checks whether a raw MongoDB scratchpad document contains any unencrypted field.
 * Pure read-only helper for dry-run counting & verification.
 */
function hasPlaintextContent(rawDoc) {
  if (!rawDoc || typeof rawDoc !== 'object') return false;
  const checkStr = v => (v !== null && v !== undefined && v !== '' && !isEncryptedValue(v));

  for (const n of (rawDoc.notes || [])) {
    if (!n) continue;
    if (checkStr(n.title) || (n.content !== undefined && n.content !== null && !isEncryptedValue(n.content))) {
      return true;
    }
  }
  for (const list of [rawDoc.savedSlots || [], rawDoc.clipboardHistory || []]) {
    for (const s of list) {
      if (!s) continue;
      for (const f of ENCRYPTED_SLOT_STRING_FIELDS) {
        if (s[f] !== undefined && s[f] !== null && s[f] !== '' && !isEncryptedValue(s[f])) {
          return true;
        }
      }
      if (typeof s.duration === 'number' || typeof s.isLab === 'boolean') return true;
      if ((s.duration !== undefined && !isEncryptedValue(s.duration)) || (s.isLab !== undefined && !isEncryptedValue(s.isLab))) {
        return true;
      }
    }
  }
  return false;
}

module.exports = {
  ScratchpadCryptoError,
  ENCRYPTED_SLOT_STRING_FIELDS,
  getDerivedKey,
  isEncryptedValue,
  encryptField,
  decryptField,
  encryptNote,
  decryptNote,
  encryptSlot,
  decryptSlot,
  encryptScratchpadDoc,
  decryptScratchpadDoc,
  hasPlaintextContent
};
