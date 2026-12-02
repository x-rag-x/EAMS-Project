const { sanitizeFullName } = require('../../../utils/nameFormat');
const { normalizeYearRange } = require('../../../utils/yearFormat');
const f = require('../../../validation/fields');

const validCourses = ['UG', 'PG', 'None'];
const validBranches = ['B.E', 'B.TECH', 'M.E', 'M.TECH', 'None'];

const columns = [
  {
    key: 'fullName',
    label: 'FullName',
    required: true,
    aliases: ['fullname', 'name', 'studentname', 'studentnameasincertificate', 'nameofstudent', 'candidatename'],
    example: 'Alex Mercer',
    help: 'Full legal name of the student',
    normalize: v => sanitizeFullName(v),
    validate: (v) => {
      if (!v) return 'FullName missing';
      if (!f.name.safeParse(v).success) return 'FullName invalid or exceeds 100 characters';
      return null;
    }
  },
  {
    key: 'registerNo',
    label: 'RegisterNo',
    required: false,
    aliases: ['registerno', 'regno', 'studentregisterno', 'studentregno'],
    example: '7376222CS101',
    help: 'Unique university register number (either RegisterNo or RollNo is required)',
    normalize: v => String(v || '').trim(),
    validate: (v) => {
      if (v && !f.regNo.safeParse(v).success) return `RegisterNo "${v}" invalid`;
      return null;
    }
  },
  {
    key: 'rollNo',
    label: 'RollNo',
    required: false,
    aliases: ['rollno', 'rollnumber', 'classrollno'],
    example: '25CS001',
    help: 'Class roll number (either RegisterNo or RollNo is required)',
    normalize: v => String(v || '').trim().toUpperCase(),
    validate: (v) => {
      if (v && v.length > 32) return 'RollNo exceeds 32 characters';
      return null;
    }
  },
  {
    key: 'gender',
    label: 'Gender',
    required: true,
    aliases: ['gender', 'sex'],
    example: 'Male',
    help: 'Male, Female, or Other',
    normalize: v => {
      const s = String(v || '').trim();
      return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : '';
    },
    validate: (v) => {
      if (!v) return 'Gender missing';
      if (!['Male', 'Female', 'Other'].includes(v)) {
        return 'Gender must be Male, Female, or Other';
      }
      return null;
    }
  },
  {
    key: 'academicYear',
    label: 'AcademicYear',
    required: true,
    aliases: ['academicyear', 'ay', 'yearofadmission', 'yearofadmissiontothisprogrammeyyyyyyyy'],
    example: '2025-2026',
    help: 'Admission/current academic year range (YYYY-YYYY format)',
    normalize: v => normalizeYearRange(v),
    validate: (v) => {
      if (!v) return 'AcademicYear missing';
      if (!f.academicYear.safeParse(v).success) {
        return `AcademicYear "${v}" invalid: must follow YYYY-YYYY format (e.g. 2025-2026)`;
      }
      return null;
    }
  },
  {
    key: 'batch',
    label: 'Batch',
    required: true,
    aliases: ['batch', 'batchname'],
    example: '2025-2029',
    help: 'Graduation cohort range (YYYY-YYYY format)',
    normalize: v => normalizeYearRange(v),
    validate: (v) => {
      if (!v) return 'Batch missing';
      if (!f.batch.safeParse(v).success) {
        return `Batch "${v}" invalid: must follow YYYY-YYYY format (e.g. 2025-2029)`;
      }
      return null;
    }
  },
  {
    key: 'courseType',
    label: 'CourseType',
    required: true,
    aliases: ['coursetype', 'course', 'coursetypeugpg'],
    example: 'UG',
    help: 'UG, PG, or None',
    normalize: v => {
      const s = String(v || '').trim().toUpperCase();
      if (s === 'NONE') return 'None';
      return s;
    },
    validate: (v) => {
      if (!v) return 'CourseType missing';
      if (!validCourses.includes(v)) {
        return `CourseType "${v}" invalid: must be UG, PG, or None`;
      }
      return null;
    }
  },
  {
    key: 'branch',
    label: 'Branch',
    required: true,
    aliases: ['branch', 'degreebranch', 'degree', 'branchnameasindoteapproval'],
    example: 'B.E',
    help: 'B.E, B.TECH, M.E, M.TECH, or None',
    normalize: v => {
      const s = String(v || '').trim().toUpperCase();
      if (s === 'NONE') return 'None';
      return s;
    },
    validate: (v) => {
      if (!v) return 'Branch missing';
      if (!validBranches.includes(v)) {
        return `Branch "${v}" invalid: must be B.E, B.TECH, M.E, M.TECH, or None`;
      }
      return null;
    }
  },
  {
    key: 'department',
    label: 'Department',
    required: true,
    aliases: ['department', 'dept', 'deptname', 'deptcode'],
    example: 'CSE',
    help: 'Department code or official name',
    normalize: v => String(v || '').trim(),
    validate: (v) => {
      if (!v) return 'Department missing';
      return null;
    }
  },
  {
    key: 'class',
    label: 'Class',
    required: true,
    aliases: ['class', 'classname', 'section'],
    example: '25-29 CSE',
    help: 'Class section name',
    normalize: v => String(v || '').trim(),
    validate: (v) => {
      if (!v) return 'Class missing';
      return null;
    }
  },
  {
    key: 'email',
    label: 'Email',
    required: true,
    aliases: ['email', 'mail', 'emailaddress', 'emailid', 'mailid', 'studentemail'],
    example: 'alex.m@student.edu',
    help: 'Student contact/login email',
    normalize: v => String(v || '').trim().toLowerCase(),
    validate: (v) => {
      if (!v) return 'Email missing';
      if (!f.email.safeParse(v).success) {
        return 'Invalid email format';
      }
      return null;
    }
  },
  {
    key: 'username',
    label: 'Username',
    required: true,
    aliases: ['username', 'user', 'loginid'],
    example: 'amercer',
    help: 'Unique portal login username (no SB- or TR- prefix)',
    normalize: v => String(v || '').trim().toLowerCase(),
    validate: (v) => {
      if (!v) return 'Username missing';
      if (v.startsWith('sb-') || v.startsWith('tr-')) {
        return "Username prefixes 'SB-' and 'TR-' are reserved";
      }
      return null;
    }
  },
  {
    key: 'residency',
    label: 'Residency',
    required: true,
    aliases: ['residency', 'residencetype', 'residence', 'stay', 'staytype', 'hostelordayscholar', 'dayscholarorhosteller'],
    example: 'dayscholar',
    help: 'dayscholar or hosteller',
    normalize: (v) => {
      const s = String(v || '').toLowerCase().trim();
      if (!s) return '';
      if (s.includes('hostel')) return 'hostel';
      if (s.includes('day') || s.includes('scholar')) return 'dayscholar';
      return s;
    },
    validate: (v, raw) => {
      const s = String(raw || '').toLowerCase().trim();
      if (!s) return 'Residency missing';
      if (!s.includes('hostel') && !s.includes('day') && !s.includes('scholar')) {
        return `Residency "${raw}" invalid: must be Dayscholar or Hosteller`;
      }
      return null;
    }
  },
  {
    key: 'admissionType',
    label: 'AdmissionType',
    required: true,
    aliases: ['admissiontype', 'entrytype', 'admission', 'entry', 'regularorlateral', 'lateralentry'],
    example: 'Regular',
    help: 'Regular or Lateral Entry',
    normalize: (v) => {
      const s = String(v || '').toLowerCase().trim();
      if (!s) return '';
      if (s.includes('lateral')) return 'Lateral Entry';
      if (s.includes('regular')) return 'Regular';
      return String(v || '').trim();
    },
    validate: (v, raw) => {
      const s = String(raw || '').toLowerCase().trim();
      if (!s) return 'AdmissionType missing';
      if (!s.includes('lateral') && !s.includes('regular')) {
        return `AdmissionType "${raw}" invalid: must be Regular or Lateral Entry`;
      }
      return null;
    }
  },
  {
    key: 'password',
    label: 'Password',
    required: false,
    aliases: ['password', 'pass'],
    example: 'Student@123',
    help: 'Initial login password (defaults to Student@123)',
    normalize: v => String(v || 'Student@123').trim() || 'Student@123',
    validate: () => null
  }
];

module.exports = {
  type: 'student',
  label: 'Students',
  columns,
  uniqueKeys: ['registerNo', 'username']
};
