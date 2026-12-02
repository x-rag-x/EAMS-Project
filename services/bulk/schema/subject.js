const f = require('../../../validation/fields');

const columns = [
  {
    key: 'name',
    label: 'SubjectName',
    required: true,
    aliases: ['subjectname', 'name', 'title', 'subjecttitle'],
    example: 'Data Structures Algorithm',
    help: 'Official curricular subject course title',
    normalize: v => String(v || '').trim(),
    validate: (v) => {
      if (!v) return 'SubjectName missing';
      return null;
    }
  },
  {
    key: 'code',
    label: 'CourseCode',
    required: true,
    aliases: ['code', 'coursecode', 'subjectcode'],
    example: '25CSS301',
    help: 'Official course code (e.g. 25CSS301)',
    normalize: v => String(v || '').trim().toUpperCase(),
    validate: (v) => {
      if (!v) return 'CourseCode missing';
      if (!f.code(32).safeParse(v).success) return `CourseCode "${v}" invalid`;
      return null;
    }
  },
  {
    key: 'shortForm',
    label: 'ShortForm',
    required: true,
    aliases: ['shortform', 'shortname', 'abbr', 'subjectshortform'],
    example: 'DSA',
    help: 'Short abbreviation e.g. DSA',
    normalize: v => String(v || '').trim().toUpperCase(),
    validate: (v) => {
      if (!v) return 'ShortForm missing';
      if (!f.code(32).safeParse(v).success) return `ShortForm "${v}" invalid`;
      return null;
    }
  },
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
    key: 'regulation',
    label: 'Regulation',
    required: true,
    aliases: ['regulation', 'reg'],
    example: '2025',
    help: 'Curriculum regulation year (e.g. 2025, 2021)',
    normalize: v => String(v || '').trim(),
    validate: (v) => {
      if (!v) return 'Regulation missing';
      return null;
    }
  },
  {
    key: 'credits',
    label: 'Credits',
    required: true,
    aliases: ['credits', 'credit'],
    example: '3',
    help: 'Academic credit weighting (0–20)',
    normalize: v => {
      if (v === '' || v === undefined || v === null) return undefined;
      const n = Number(v);
      return Number.isFinite(n) ? n : NaN;
    },
    validate: (v) => {
      if (v === undefined) return 'Credits missing';
      if (Number.isNaN(v) || v < 0 || v > 20) return `Credits "${v}" invalid: must be between 0 and 20`;
      return null;
    }
  },
  {
    key: 'type',
    label: 'Type',
    required: true,
    aliases: ['type', 'subjecttype'],
    example: 'Theory',
    help: 'Theory, Lab, or Project',
    normalize: v => {
      const s = String(v || '').trim().toLowerCase();
      if (!s) return '';
      if (s === 'lab' || s === 'practical') return 'Lab';
      if (s === 'project') return 'Project';
      if (s === 'theory') return 'Theory';
      return String(v || '').trim();
    },
    validate: (v, raw) => {
      const s = String(raw || '').trim().toLowerCase();
      if (!s) return 'Type missing';
      if (!['theory', 'lab', 'practical', 'project'].includes(s)) {
        return `Type "${raw}" invalid: must be Theory, Lab, or Project`;
      }
      return null;
    }
  }
];

module.exports = {
  type: 'subject',
  label: 'Subjects',
  columns,
  uniqueKeys: ['code']
};
