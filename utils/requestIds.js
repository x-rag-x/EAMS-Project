const M = require('../models');

/**
 * Generate sequential, human-readable atomic request IDs.
 * Format: <PREFIX>-<YEAR>-<6-DIGIT-SEQUENCE>
 * Example: LV-2026-000124, TR-OD-00001, EVT-2026-000087, FL-2026-000073, SUB-2026-000318
 * @param {'LV'|'OD'|'EVT'|'FL'|'SUB'|'HL'|'GOD'} prefix
 * @param {Date|string} [date]
 * @returns {Promise<string>}
 */
async function getNextRequestId(prefix, date = new Date()) {
  const normPrefix = String(prefix || '').toUpperCase();

  // Special trackId format for On-Duty (OD): TR-OD-00000 (kept unique - same trackid used everywhere)
  if (normPrefix === 'OD' || normPrefix === 'TR-OD') {
    const counterKey = 'TR-OD';
    const counter = await M.Counter.findByIdAndUpdate(
      counterKey,
      { $inc: { seq: 1 } },
      { returnDocument: 'after', upsert: true }
    );
    const seqStr = String(counter.seq).padStart(5, '0');
    return `TR-OD-${seqStr}`;
  }

  // Special trackId format for Group OD Invites: TR-GOD-00000
  if (normPrefix === 'GOD' || normPrefix === 'TR-GOD') {
    const counterKey = 'TR-GOD';
    const counter = await M.Counter.findByIdAndUpdate(
      counterKey,
      { $inc: { seq: 1 } },
      { returnDocument: 'after', upsert: true }
    );
    const seqStr = String(counter.seq).padStart(5, '0');
    return `TR-GOD-${seqStr}`;
  }

  // Special trackId format for Timetable Workspaces: TR-WKSP-0000
  if (normPrefix === 'WS' || normPrefix === 'TR-WS' || normPrefix === 'WKSP' || normPrefix === 'TR-WKSP') {
    return getNextTrackId('TR-WKSP');
  }

  const d = new Date(date);
  // Get IST calendar year
  const istFormatter = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric'
  });
  const year = istFormatter.format(d);
  const counterKey = `${normPrefix}-${year}`;

  const counter = await M.Counter.findByIdAndUpdate(
    counterKey,
    { $inc: { seq: 1 } },
    { returnDocument: 'after', upsert: true }
  );

  const seqStr = String(counter.seq).padStart(6, '0');
  return `${counterKey}-${seqStr}`;
}

/**
 * Atomic Track ID Generator for Timetable entities (Workspaces, Drafts, Templates).
 * Format: <PREFIX>-<4+ digits>
 * Example: TR-WKSP-0001, TR-DR-0001, TR-TT-0001
 * Uses non-yearly M.Counter key.
 * @param {string} prefix e.g. 'TR-WKSP', 'TR-DR', 'TR-TT' or 'WKSP', 'DR', 'TT'
 * @returns {Promise<string>}
 */
async function getNextTrackId(prefix) {
  let norm = String(prefix || 'TR').trim().toUpperCase();
  if (!norm.startsWith('TR-') && norm !== 'TR') {
    norm = `TR-${norm}`;
  }
  const counterKey = norm;
  const counter = await M.Counter.findByIdAndUpdate(
    counterKey,
    { $inc: { seq: 1 } },
    { returnDocument: 'after', upsert: true }
  );
  const seqStr = String(counter.seq).padStart(4, '0');
  return `${counterKey}-${seqStr}`;
}

/**
 * Several consecutive track ids in one counter step, e.g. TR-DDTT-0007, TR-DDTT-0008.
 * @param {string} prefix e.g. 'TR-DDTT'
 * @param {number} count
 * @returns {Promise<string[]>}
 */
async function getNextTrackIds(prefix, count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (!n) return [];
  const raw = String(prefix || 'TR').trim().toUpperCase();
  const key = raw.startsWith('TR-') ? raw : `TR-${raw}`;
  const counter = await M.Counter.findByIdAndUpdate(
    key,
    { $inc: { seq: n } },
    { returnDocument: 'after', upsert: true }
  );
  const first = counter.seq - n + 1;
  return Array.from({ length: n }, (_, i) => `${key}-${String(first + i).padStart(4, '0')}`);
}

/**
 * Two-digit year code of an academic-year label: the END year.
 * '2025-2026' -> '26', '2025-26' -> '26', '2026-2027' -> '27'.
 * @param {string} label  value of settings.academic.academicYear
 * @returns {string|null} 'YY', or null when the label cannot be read
 */
function academicYearYY(label) {
  const m = String(label == null ? '' : label).trim().match(/^(\d{4})\s*[-–/]\s*(\d{2}|\d{4})$/);
  if (!m) return null;
  const start = Number(m[1]);
  const end = m[2].length === 2 ? Math.floor(start / 100) * 100 + Number(m[2]) : Number(m[2]);
  if (end !== start + 1) return null;
  return String(end % 100).padStart(2, '0');
}

/**
 * Student Leave / OD request ids: TR-LEAVE{YY}-{NNNNNN} and TR-OD{YY}-{NNNNNN}.
 * YY comes from the academic-year setting. The sequence is kept per type and per
 * academic year (one Counter document each) and is incremented atomically.
 * @param {'LEAVE'|'OD'} type
 * @param {{ academicYear?: string, counter?: object }} [deps]  injectable for tests
 * @returns {Promise<string>}
 */
async function getNextAcademicRequestId(type, deps = {}) {
  const t = String(type || '').toUpperCase();
  if (t !== 'LEAVE' && t !== 'OD') throw new Error('getNextAcademicRequestId: type must be LEAVE or OD');

  let label = deps.academicYear;
  if (label === undefined) {
    const { getSettings } = require('./settingsCache');
    const s = await getSettings(['academic']);
    label = s && s.academic && s.academic.academicYear;
  }
  const yy = academicYearYY(label);
  if (!yy) throw new Error('Academic year is not configured correctly (expected a value like 2026-2027)');

  const prefix = t === 'LEAVE' ? 'TR-LEV' : 'TR-' + t + yy;
  const key = t === 'LEAVE' ? 'TR-LEV' + yy : prefix;
  const counter = deps.counter || M.Counter;
  const doc = await counter.findByIdAndUpdate(key, { $inc: { seq: 1 } }, { returnDocument: 'after', upsert: true });
  return prefix + '-' + String(doc.seq).padStart(6, '0');
}

module.exports = {
  getNextAcademicRequestId,
  academicYearYY,
  getNextRequestId,
  getNextTrackId,
  getNextTrackIds
};
