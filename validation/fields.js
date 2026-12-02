'use strict';

/**
 * validation/fields.js (EAMS Input Validation Plan, IV1-T2)
 *
 * Shared Zod field primitives used across API route schemas and bulk import schemas.
 */

const { z } = require('zod');
const { sanitizeFullName } = require('../utils/nameFormat');
const { isValidYearRange } = require('../utils/yearFormat');

const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;
const TRACK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
const DATE_YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_HM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DEPT_CODE_RE = /^[A-Z0-9_-]{2,16}$/;
const REG_NO_RE = /^[A-Za-z0-9_-]{2,32}$/;
const INDIAN_PHONE_RE = /^[6-9]\d{9}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Disallow ASCII control chars except tab (\x09), LF (\x0a), CR (\x0d)
const DISALLOWED_CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function isRealYmdDate(val) {
  if (typeof val !== 'string' || !DATE_YMD_RE.test(val)) return false;
  const [y, m, d] = val.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_FULL = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAY_MAP_SHORT = {
  mon: 'Mon', monday: 'Mon',
  tue: 'Tue', tuesday: 'Tue',
  wed: 'Wed', wednesday: 'Wed',
  thu: 'Thu', thursday: 'Thu',
  fri: 'Fri', friday: 'Fri',
  sat: 'Sat', saturday: 'Sat'
};
const WEEKDAY_MAP_FULL = {
  mon: 'Monday', monday: 'Monday',
  tue: 'Tuesday', tuesday: 'Tuesday',
  wed: 'Wednesday', wednesday: 'Wednesday',
  thu: 'Thursday', thursday: 'Thursday',
  fri: 'Friday', friday: 'Friday',
  sat: 'Saturday', saturday: 'Saturday'
};

const objectId = z.string().regex(OBJECT_ID_RE, 'Must be a valid 24-character ObjectId');

const trackId = z.string().regex(TRACK_ID_RE, 'Must be a valid trackId (3-64 alphanumeric, _ or - characters)');

const ref = z.string().refine(
  v => OBJECT_ID_RE.test(v) || TRACK_ID_RE.test(v),
  { message: 'Must be a valid ObjectId or trackId' }
);

const name = z.string()
  .refine(v => !DISALLOWED_CTRL_RE.test(v), { message: 'Name contains disallowed control characters' })
  .transform(v => sanitizeFullName(v))
  .refine(v => v.length >= 1 && v.length <= 100, { message: 'Name must be 1 to 100 characters' });

const email = z.string()
  .refine(v => !DISALLOWED_CTRL_RE.test(v), { message: 'Email contains disallowed control characters' })
  .trim()
  .toLowerCase()
  .max(254, 'Email must be at most 254 characters')
  .refine(v => EMAIL_RE.test(v), { message: 'Must be a valid email address' });

const phone = z.string()
  .refine(v => !DISALLOWED_CTRL_RE.test(v), { message: 'Phone contains disallowed control characters' })
  .trim()
  .transform(v => v.replace(/^(?:\+91|91|0)/, '').replace(/[\s-]/g, ''))
  .refine(v => INDIAN_PHONE_RE.test(v), { message: 'Must be a valid 10-digit Indian mobile number' });

const regNo = z.string()
  .trim()
  .regex(REG_NO_RE, 'Must be a valid register number (2-32 alphanumeric, _ or - characters)');

const deptCode = z.string()
  .trim()
  .toUpperCase()
  .regex(DEPT_CODE_RE, 'Must be a valid department code (2-16 uppercase characters)');

function code(maxLen = 32) {
  const re = new RegExp(`^[A-Z0-9_/-]{1,${Math.max(1, maxLen)}}$`);
  return z.string()
    .trim()
    .regex(re, `Must be an uppercase code (1-${maxLen} chars: A-Z, 0-9, -, _, /)`);
}

const dateYmd = z.string()
  .trim()
  .refine(isRealYmdDate, { message: 'Must be a valid YYYY-MM-DD calendar date' });

const timeHm = z.string()
  .trim()
  .regex(TIME_HM_RE, 'Must be a valid HH:MM time (00:00 to 23:59)');

const academicYear = z.string()
  .trim()
  .refine(v => {
    if (!isValidYearRange(v)) return false;
    const [y1, y2] = v.split('-').map(Number);
    return y2 === y1 + 1;
  }, {
    message: 'Must be consecutive academic years in YYYY-YYYY format'
  });

const batch = z.string()
  .trim()
  .refine(v => {
    if (!isValidYearRange(v)) return false;
    const [y1, y2] = v.split('-').map(Number);
    return y2 > y1 && (y2 - y1) <= 6;
  }, {
    message: 'Must be a valid graduation batch range in YYYY-YYYY format'
  });

const semester = z.coerce.number()
  .int('Semester must be an integer')
  .min(1, 'Semester must be between 1 and 8')
  .max(8, 'Semester must be between 1 and 8');

const period = z.coerce.number()
  .int('Period must be an integer')
  .min(1, 'Period must be between 1 and 9')
  .max(9, 'Period must be between 1 and 9');

function weekday(form = 'short') {
  const map = form === 'full' ? WEEKDAY_MAP_FULL : WEEKDAY_MAP_SHORT;
  return z.string()
    .trim()
    .transform((v, ctx) => {
      const mapped = map[v.toLowerCase()];
      if (!mapped) {
        ctx.addIssue({ code: 'custom', message: 'Must be a weekday (Mon-Sat or Monday-Saturday)' });
        return z.NEVER;
      }
      return mapped;
    });
}

function boundedText(maxLen, label) {
  return z.string()
    .trim()
    .max(maxLen, `${label} must be at most ${maxLen} characters`)
    .refine(v => !DISALLOWED_CTRL_RE.test(v), { message: `${label} contains disallowed control characters` });
}

const note = boundedText(2000, 'Note');
const reason = boundedText(500, 'Reason');

const search = z.string()
  .trim()
  .min(2, 'Search term must be at least 2 characters')
  .max(64, 'Search term must be at most 64 characters')
  .refine(v => !DISALLOWED_CTRL_RE.test(v), { message: 'Search term contains control characters' });

const page = z.coerce.number()
  .int('Page must be an integer')
  .min(1, 'Page must be at least 1')
  .max(10000, 'Page must be at most 10000')
  .default(1);

const limit = z.preprocess(
  (v) => (v === undefined || v === '' ? 50 : v),
  z.coerce.number()
    .int('Limit must be an integer')
    .min(1, 'Limit must be at least 1')
    .max(200, 'Limit must be at most 200')
);

const boolFromQuery = z.preprocess(
  (v) => {
    if (typeof v === 'boolean') return v;
    if (v === 'true' || v === '1') return true;
    if (v === 'false' || v === '0') return false;
    return v;
  },
  z.boolean({ message: 'Must be true, false, 1, or 0' })
);

const password = z.string()
  .refine(v => !DISALLOWED_CTRL_RE.test(v), { message: 'Password contains disallowed control characters' })
  .refine(v => Buffer.byteLength(v, 'utf8') >= 8, { message: 'Password must be at least 8 bytes' })
  .refine(v => Buffer.byteLength(v, 'utf8') <= 72, { message: 'Password must be at most 72 bytes' });

const idList = z.array(ref)
  .min(1, 'List must contain at least 1 id')
  .max(500, 'List must contain at most 500 ids')
  .refine(arr => new Set(arr).size === arr.length, { message: 'List must not contain duplicate ids' });

const geo = z.object({
  lat: z.coerce.number().min(-90, 'Latitude must be >= -90').max(90, 'Latitude must be <= 90'),
  lng: z.coerce.number().min(-180, 'Longitude must be >= -180').max(180, 'Longitude must be <= 180'),
  accuracy: z.coerce.number().min(0, 'Accuracy must be >= 0').max(10000, 'Accuracy must be <= 10000').optional()
}).strict();

function enumOf(Model, schemaPath) {
  const p = Model && Model.schema && Model.schema.path(schemaPath);
  const values = p && Array.isArray(p.enumValues) ? p.enumValues : [];
  if (!values.length) {
    throw new Error(`Model ${Model?.modelName || 'Unknown'} path "${schemaPath}" has no enumValues`);
  }
  return z.enum(values);
}

module.exports = {
  objectId,
  trackId,
  ref,
  name,
  email,
  phone,
  regNo,
  deptCode,
  code,
  dateYmd,
  timeHm,
  academicYear,
  batch,
  semester,
  period,
  weekday,
  note,
  reason,
  search,
  page,
  limit,
  boolFromQuery,
  password,
  idList,
  geo,
  enumOf,
  WEEKDAY_SHORT,
  WEEKDAY_FULL,
  isRealYmdDate
};
