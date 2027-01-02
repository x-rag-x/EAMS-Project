const M = require('../models');

const ID_CODE_RE = /^[A-Z][A-Z0-9]{1,5}$/;

// Canonical mapping from legacy prefixes to unified CODE-YY-NNNNNN codes.
const PREFIX_TO_CODE = {
  FL: 'FLV',
  FLV: 'FLV',
  LV: 'SLV',
  LEAVE: 'SLV',
  'TR-LEV': 'SLV',
  SLV: 'SLV',
  OD: 'ODR',
  'TR-OD': 'ODR',
  ODR: 'ODR',
  GOD: 'GOD',
  'TR-GOD': 'GOD',
  EVT: 'EVT',
  LOG: 'PLG',
  PLG: 'PLG',
  TT: 'TTC',
  TTC: 'TTC',
  MW: 'MWT',
  MWT: 'MWT',
  SMW: 'SMW',
  WS: 'WSP',
  'TR-WS': 'WSP',
  WKSP: 'WSP',
  'TR-WKSP': 'WSP',
  WSP: 'WSP',
  DDTT: 'DDR',
  'TR-DDTT': 'DDR',
  DDR: 'DDR',
  PTT: 'PTT',
  'TR-PTT': 'PTT',
  SBST: 'SBS',
  'TR-SBST': 'SBS',
  SBS: 'SBS',
  TTAG: 'AGR',
  'TR-TTAG': 'AGR',
  AGR: 'AGR',
  AGOP: 'AGO',
  'TR-AGOP': 'AGO',
  AGO: 'AGO',
  AGSN: 'AGS',
  'TR-AGSN': 'AGS',
  AGS: 'AGS',
  BOD: 'SBD',
  'TR-BOD': 'SBD',
  SBD: 'SBD',
  AUD: 'AUD',
  HSH: 'HSH',
  EXP: 'EXP',
  TTX: 'TTX',
  GRV: 'GRV',
  ARB: 'ARB',
  ARG: 'ARG',
  BIM: 'BIM',
  ARQ: 'ARQ',
  RET: 'RET',
  EXM: 'EXM',
  RBK: 'RBK',
  WLR: 'WLR',
  MXM: 'MXM',
  MXD: 'MXD',
  MXO: 'MXO',
  MXV: 'MXV',
  MAT: 'MAT',
  DRT: 'DRT',
  DVC: 'DVC',
  DRR: 'DRR',
  DRW: 'DRW',
  DSC: 'DSC',
  TEV: 'TEV',
  DSP: 'DSP',
  ADJ: 'ADJ',
  SWP: 'SWP',
  TRM: 'TRM',
  ROL: 'ROL',
  CEV: 'CEV'
};

function resolveCanonicalCode(rawPrefix) {
  const norm = String(rawPrefix || '').trim().toUpperCase();
  if (PREFIX_TO_CODE[norm]) return PREFIX_TO_CODE[norm];
  const stripped = norm.replace(/^TR-/, '');
  if (PREFIX_TO_CODE[stripped]) return PREFIX_TO_CODE[stripped];
  if (ID_CODE_RE.test(stripped)) return stripped;
  return 'TR';
}

/**
 * Current 2-digit calendar year in IST (Asia/Kolkata).
 * @param {Date|string} [date]
 * @returns {string} e.g. '26'
 */
function istYearYY(date = new Date()) {
  return new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Kolkata',
    year: '2-digit'
  }).format(new Date(date));
}

/**
 * Canonical atomic ID generator for all Muster business records.
 * Format: <CODE>-<YY>-<6-DIGIT-SEQ>  (e.g. ODR-26-000042, FLV-26-000009)
 * Counter key: <CODE>-<YY> (resets each IST calendar year).
 * @param {string} code
 * @param {{ date?: Date|string, yy?: string, counter?: object }} [opts]
 * @returns {Promise<string>}
 */
async function nextTrackId(code, opts = {}) {
  const norm = String(code || '').trim().toUpperCase();
  if (!ID_CODE_RE.test(norm)) {
    throw new Error(`nextTrackId: invalid code "${code}"`);
  }
  const yy = opts.yy || istYearYY(opts.date || new Date());
  const counter = opts.counter || M.Counter;
  const key = `${norm}-${yy}`;
  const doc = await counter.findByIdAndUpdate(
    key,
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' }
  );
  return `${key}-${String(doc.seq).padStart(6, '0')}`;
}

/**
 * Reserve several consecutive canonical IDs in one atomic counter increment.
 * @param {string} code
 * @param {number} count
 * @param {{ date?: Date|string, yy?: string, counter?: object }} [opts]
 * @returns {Promise<string[]>}
 */
async function nextTrackIds(code, count, opts = {}) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (!n) return [];
  const norm = String(code || '').trim().toUpperCase();
  if (!ID_CODE_RE.test(norm)) {
    throw new Error(`nextTrackIds: invalid code "${code}"`);
  }
  const yy = opts.yy || istYearYY(opts.date || new Date());
  const counter = opts.counter || M.Counter;
  const key = `${norm}-${yy}`;
  const doc = await counter.findByIdAndUpdate(
    key,
    { $inc: { seq: n } },
    { upsert: true, returnDocument: 'after' }
  );
  const first = doc.seq - n + 1;
  return Array.from({ length: n }, (_, i) => `${key}-${String(first + i).padStart(6, '0')}`);
}

/**
 * Generate sequential, human-readable atomic request IDs in unified CODE-YY-NNNNNN format.
 * Legacy prefixes ('FL', 'LV', 'OD', 'GOD', 'EVT', 'LOG', 'TT', 'MW', 'WS') map to canonical codes.
 * @param {string} prefix
 * @param {Date|string} [date]
 * @returns {Promise<string>}
 */
async function getNextRequestId(prefix, date = new Date()) {
  const code = resolveCanonicalCode(prefix);
  return nextTrackId(code, { date });
}

/**
 * Atomic Track ID Generator for Timetable & domain entities.
 * Emits unified CODE-YY-NNNNNN format via nextTrackId().
 * @param {string} prefix e.g. 'TR-WKSP', 'TR-DDTT', 'TR-PTT', 'WSP', 'DDR', 'SBS'
 * @returns {Promise<string>}
 */
async function getNextTrackId(prefix) {
  const code = resolveCanonicalCode(prefix);
  return nextTrackId(code);
}

/**
 * Several consecutive track ids in one counter step, e.g. DDR-26-000007, DDR-26-000008.
 * @param {string} prefix e.g. 'TR-DDTT' or 'DDR'
 * @param {number} count
 * @returns {Promise<string[]>}
 */
async function getNextTrackIds(prefix, count) {
  const code = resolveCanonicalCode(prefix);
  return nextTrackIds(code, count);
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
 * Student Leave / OD request ids in unified format: SLV-YY-NNNNNN and ODR-YY-NNNNNN.
 * @param {'LEAVE'|'OD'} type
 * @param {{ academicYear?: string, counter?: object, date?: Date|string }} [deps]
 * @returns {Promise<string>}
 */
async function getNextAcademicRequestId(type, deps = {}) {
  const t = String(type || '').toUpperCase();
  if (t !== 'LEAVE' && t !== 'OD') throw new Error('getNextAcademicRequestId: type must be LEAVE or OD');

  // If caller passes an explicit academicYear label (e.g. unit tests), validate it.
  if (deps.academicYear !== undefined && !academicYearYY(deps.academicYear)) {
    throw new Error('Academic year is not configured correctly (expected a value like 2026-2027)');
  }
  const code = t === 'LEAVE' ? 'SLV' : 'ODR';
  const yy = deps.academicYear !== undefined ? academicYearYY(deps.academicYear) : istYearYY(deps.date || new Date());
  return nextTrackId(code, { yy, counter: deps.counter });
}

require('./modelHooks').nextTrackId = nextTrackId;

module.exports = {
  nextTrackId,
  nextTrackIds,
  istYearYY,
  resolveCanonicalCode,
  PREFIX_TO_CODE,
  getNextAcademicRequestId,
  academicYearYY,
  getNextRequestId,
  getNextTrackId,
  getNextTrackIds
};
