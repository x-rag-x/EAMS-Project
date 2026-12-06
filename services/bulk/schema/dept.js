const f = require('../../../validation/fields');

const columns = [
  {
    key: 'name',
    label: 'Name',
    required: true,
    aliases: ['name', 'deptname', 'departmentname', 'department'],
    example: 'Computer Science & Engineering',
    help: 'Full official name of the academic department',
    normalize: v => String(v || '').trim(),
    validate: (v) => {
      if (!v) return 'DeptName missing';
      return null;
    }
  },
  {
    key: 'code',
    label: 'Code',
    required: true,
    aliases: ['code', 'deptcode', 'threelettercode', '3lettercode', 'threelettercharacter'],
    example: 'CSE',
    help: 'Unique uppercase 3-letter department code',
    normalize: v => String(v || '').trim().toUpperCase(),
    validate: (v) => {
      if (!v) return 'Code missing';
      if (!f.deptCode.safeParse(v).success) return `Code "${v}" invalid`;
      return null;
    }
  },
  {
    key: 'twoLetterCode',
    label: 'TwoLetterCode',
    required: false,
    aliases: ['twolettercode', '2lettercode', '2letter', 'shortcode', 'twolettercharacter'],
    example: 'cs',
    help: '2-letter lowercase department code (required for Programme, optional for Service)',
    normalize: v => String(v || '').trim().toLowerCase(),
    validate: (v) => {
      if (v && !/^[a-z0-9]{1,4}$/.test(v)) return `TwoLetterCode "${v}" invalid: use 1–4 letters/digits`;
      return null;
    }
  },
  {
    key: 'number',
    label: 'Number',
    required: false,
    aliases: ['number', 'deptnumber', 'no', 'departmentcode'],
    example: '104',
    help: 'Administrative index / 3-digit department code (required for Programme, optional for Service)',
    normalize: v => String(v || '').trim(),
    validate: () => null
  },
  {
    key: 'category',
    label: 'Category',
    required: true,
    aliases: ['category', 'deptcategory', 'classification', 'departmentcategory'],
    example: 'Programme',
    help: 'Programme or Service',
    normalize: v => {
      const s = String(v || '').toLowerCase().trim();
      if (!s) return '';
      if (s.includes('serv') || s.includes('supp')) return 'supporting';
      if (s.includes('prog')) return 'programme';
      return s;
    },
    validate: (v, raw) => {
      const s = String(raw || '').toLowerCase().trim();
      if (!s) return 'Category missing';
      if (!s.includes('serv') && !s.includes('supp') && !s.includes('prog')) {
        return `Category "${raw}" invalid: must be Programme or Service`;
      }
      return null;
    }
  }
];

module.exports = {
  type: 'dept',
  label: 'Departments',
  columns,
  uniqueKeys: ['code', 'name']
};
