const { normalizeYearRange } = require('../../../utils/yearFormat');
const f = require('../../../validation/fields');

const ROMAN_SEMS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
const YEAR_NUM_MAP = { '1': 'I Year', '2': 'II Year', '3': 'III Year', '4': 'IV Year', '5': 'V Year', '6': 'VI Year' };
const VALID_YEARS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'I Year', 'II Year', 'III Year', 'IV Year', 'V Year', 'VI Year'];

function normalizeClassYear(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  if (YEAR_NUM_MAP[s]) return YEAR_NUM_MAP[s];
  const upper = s.toUpperCase();
  if (['I', 'II', 'III', 'IV', 'V', 'VI'].includes(upper)) return `${upper} Year`;
  const match = VALID_YEARS.find(y => y.toLowerCase() === s.toLowerCase());
  return match || s;
}

function normalizeSem(v) {
  const s = String(v || '').trim().toUpperCase();
  const num = Number(s);
  if (Number.isInteger(num) && num >= 1 && num <= 8) return ROMAN_SEMS[num - 1];
  return s;
}

const columns = [
  {
    key: 'department',
    label: 'Department',
    required: true,
    aliases: ['department', 'dept', 'deptname', 'deptcode'],
    example: 'CSE',
    help: 'Department code or official department name',
    normalize: v => String(v || '').trim(),
    validate: (v) => {
      if (!v) return 'Department missing';
      return null;
    }
  },
  {
    key: 'hallNo',
    label: 'HallNo',
    required: true,
    aliases: ['hallno', 'hall', 'room', 'roomno'],
    example: 'LH-301',
    help: 'Default lecture room or hall number',
    normalize: v => String(v || '').trim(),
    validate: (v) => {
      if (!v) return 'HallNo missing';
      return null;
    }
  },
  {
    key: 'sem',
    label: 'Semester',
    required: true,
    aliases: ['semester', 'sem'],
    example: 'III',
    help: 'Semester identifier (I–VIII or 1–8)',
    normalize: v => normalizeSem(v),
    validate: (v) => {
      if (!v) return 'Semester missing';
      if (!ROMAN_SEMS.includes(v)) return `Semester "${v}" invalid: use I–VIII or 1–8`;
      return null;
    }
  },
  {
    key: 'batch',
    label: 'Batch',
    required: true,
    aliases: ['batch', 'batchname', 'graduationbatch'],
    example: '2025-2029',
    help: 'Graduation cohort range (YYYY-YYYY format)',
    normalize: v => normalizeYearRange(v),
    validate: (v) => {
      if (!v) return 'Batch missing';
      if (!f.batch.safeParse(v).success) return `Batch "${v}" invalid: must follow YYYY-YYYY format (e.g. 2025-2029)`;
      return null;
    }
  },
  {
    key: 'year',
    label: 'Year',
    required: true,
    aliases: ['year', 'classyear'],
    example: 'II Year',
    help: 'Cohort year label (I Year – VI Year)',
    normalize: v => normalizeClassYear(v),
    validate: (v) => {
      if (!v) return 'Year missing';
      if (!VALID_YEARS.includes(v)) return `Year "${v}" invalid: use I Year – VI Year`;
      return null;
    }
  },
  {
    key: 'name',
    label: 'ClassName',
    required: false,
    aliases: ['classname', 'name'],
    example: '25-29 CSE',
    help: 'Explicit class name (defaults to short-batch + dept code)',
    normalize: v => String(v || '').trim(),
    validate: () => null
  }
];

module.exports = {
  type: 'class',
  label: 'Classes',
  columns,
  uniqueKeys: ['name']
};
