'use strict';

/**
 * Centralized Server-Side Materializer for Redirected Other-Page Exports
 * =====================================================================
 * Every export button outside /export only creates a Track ID + 5-min single-use
 * code via POST /api/export/request and redirects to /export/authorize.
 * Only /export/authorize (via POST /api/export/authorize-download) calls this
 * materializer to fetch live data from MongoDB and produce the stamped artifact.
 */

const mongoose = require('mongoose');
const crypto = require('crypto');
const ExcelJS = require('exceljs');
const M = require('../../models');
const { renderWorkbook } = require('./renderers/xlsx.renderer');
const { buildRegistry } = require('../registryBuilder');
const { generateExcel, generatePdf } = require('../registryExportService');
const { decryptLog } = require('../../utils/logCrypto');
const { encryptBackupPayload } = require('../../utils/backupCrypto');
const { sendGenericMail } = require('../../utils/mailer');
const { logAction } = require('../../utils/logAction');
const { isSudo } = require('../../middleware/auth');

const OTHER_PAGE_TYPES = new Set([
  'registry-export',
  'archive-student-pdf',
  'archive-receipt-pdf',
  'control-system-export',
  'audit-logs',
  'grievances-export',
  'controller-defaulters',
  'controller-daily-report',
  'controller-punctuality-report',
  'controller-participation-tracker',
  'controller-daily',
  'controller-punctuality'
]);

function isOtherPageReportType(reportType) {
  return OTHER_PAGE_TYPES.has(String(reportType || '').toLowerCase());
}

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function fmtDate(d) {
  if (!d) return '—';
  const dt = new Date(d);
  return isNaN(dt.getTime()) ? String(d) : dt.toISOString().slice(0, 10);
}

function fmtDateTime(d) {
  if (!d) return '—';
  const dt = new Date(d);
  return isNaN(dt.getTime()) ? String(d) : dt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
}

async function renderCompactXlsx(draft, title, subtitle, columns, rows, sheetName) {
  const result = await renderWorkbook({
    tier: 2,
    title,
    subtitle,
    trackId: draft.exportTrackId,
    generatedBy: draft.userName || 'Staff',
    sheets: [{ name: sheetName || 'Export', columns, rows }]
  });
  const safeTitle = String(title || draft.reportType).replace(/[^A-Za-z0-9._-]+/g, '_');
  return {
    buffer: result.buffer,
    fileName: `Muster_${safeTitle}_${draft.exportTrackId}.xlsx`,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    recordCount: rows.length
  };
}

async function materializeRegistryExport(draft) {
  const filters = draft.config?.filters || {};
  const dr = draft.config?.dateRange || {};
  const classId = String(filters.classId || '').trim();
  const from = String(dr.start || dr.from || '').trim();
  const to = String(dr.end || dr.to || '').trim();
  const format = String(draft.format || 'xlsx').toLowerCase() === 'pdf' ? 'pdf' : 'xlsx';

  if (!classId) throw new Error('Class ID is required for attendance registry export.');
  const queries = [{ trackId: classId }, { name: classId }];
  if (mongoose.isValidObjectId(classId)) queries.unshift({ _id: new mongoose.Types.ObjectId(classId) });
  const cls = await M.Class.findOne({ $or: queries }).lean();
  if (!cls) throw new Error('Class not found for registry export.');

  const matrix = await buildRegistry({ classId: String(cls._id), from, to, view: 'periods' });
  const cleanClassName = String(matrix.class?.name || 'Class').replace(/[^a-zA-Z0-9_-]/g, '_');
  const baseFilename = `Registry_${cleanClassName}_${from}_${to}_${draft.exportTrackId}`;

  if (format === 'pdf') {
    const buffer = await generatePdf(matrix);
    return { buffer, fileName: `${baseFilename}.pdf`, mimeType: 'application/pdf', recordCount: (matrix.students || []).length };
  }
  const buffer = await generateExcel(matrix);
  return {
    buffer,
    fileName: `${baseFilename}.xlsx`,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    recordCount: (matrix.students || []).length
  };
}

async function materializeArchivePdf(draft, req, kind) {
  if (!req || !isSudo(req)) {
    throw Object.assign(new Error('Archive vault exports require Sudo Admin access.'), { status: 403 });
  }
  const opts = draft.config?.options || {};
  const archiveId = String(opts.archiveId || '').trim();
  const docId = String(opts.docId || '').trim();
  if (!archiveId) throw new Error('Archive Track ID is required.');

  const { createDrive } = require('../archive/drive');
  const vault = require('../archive/vault');
  const { recordPdf } = require('../archive/recordPdf');
  const { receiptPdf } = require('../archive/receipt');

  if (kind === 'archive-receipt-pdf') {
    const arch = await M.Archive.findOne({ archiveId }).lean();
    if (!arch) throw new Error('Archive record not found.');
    const buffer = await receiptPdf(arch);
    return { buffer, fileName: `${archiveId}_receipt_${draft.exportTrackId}.pdf`, mimeType: 'application/pdf', recordCount: 1 };
  }

  if (!docId) throw new Error('Student document ID is required for vault PDF export.');
  const { person, records, archive } = await vault.studentRecord(createDrive(), archiveId, docId);
  const buffer = await recordPdf({ person, records, viewer: draft.userName || req.user?.name || 'Sudo Admin' });
  return { buffer, fileName: `${archive.archiveId}_record_${draft.exportTrackId}.pdf`, mimeType: 'application/pdf', recordCount: 1 };
}

const REDACTED_EXPORT_KEYS = new Set(['password', 'passHash', 'passwordHash', 'resetToken', 'sessionToken', 'refreshToken', '__v']);

function sanitizeExportVal(val) {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object') {
    if (val._bsontype === 'ObjectId' || val._bsontype === 'ObjectID') return String(val);
    try { return JSON.stringify(val); } catch (_) { return String(val); }
  }
  return val;
}

function addDocsSheet(wb, rawName, docs) {
  const used = new Set(wb.worksheets.map(ws => ws.name.toLowerCase()));
  let name = String(rawName || 'Data').replace(/[\\/*?:[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Data';
  let idx = 2;
  while (used.has(name.toLowerCase())) {
    const suffix = ` (${idx++})`;
    name = name.slice(0, 31 - suffix.length) + suffix;
  }
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  const rows = Array.isArray(docs) ? docs : [];
  if (!rows.length) {
    ws.addRow(['No records found']);
    ws.getRow(1).font = { italic: true, color: { argb: 'FF607464' } };
    return;
  }
  const preferred = [
    '_id', 'trackId', 'regNo', 'rollNo', 'name', 'fullName', 'username',
    'email', 'phone', 'department', 'deptCode', 'batch', 'year', 'sem',
    'section', 'designation', 'role', 'status', 'date', 'classId',
    'studentTrackId', 'overallPercentage', 'isFinalized', 'createdAt'
  ];
  const keySet = new Set();
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    for (const k of Object.keys(r)) {
      if (!REDACTED_EXPORT_KEYS.has(k)) keySet.add(k);
    }
  }
  const keys = [
    ...preferred.filter(k => keySet.has(k)),
    ...Array.from(keySet).filter(k => !preferred.includes(k)).sort()
  ];
  ws.addRow(keys);
  const hdr = ws.getRow(1);
  hdr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  hdr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B5E20' } };
  hdr.alignment = { vertical: 'middle', horizontal: 'left' };
  hdr.height = 24;

  for (const r of rows) {
    ws.addRow(keys.map(k => sanitizeExportVal(r ? r[k] : '')));
  }
  keys.forEach((k, i) => {
    const col = ws.getColumn(i + 1);
    col.width = Math.min(48, Math.max(14, k.length + 6));
  });
}

async function buildControlExportXlsx({ type, draft, rowCount, studentCount, payloadData }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Muster';
  wb.created = new Date();

  if (type === 'all') {
    const data = payloadData || {};
    addDocsSheet(wb, 'Summary', [
      { field: 'Track ID', value: draft.exportTrackId },
      { field: 'Exported By', value: draft.userName },
      { field: 'Exported At', value: new Date().toISOString() },
      { field: 'Dataset', value: 'Everything (Full Export)' },
      { field: 'Total Students', value: studentCount },
      { field: 'Total Rows', value: rowCount },
      { field: 'Students', value: (data.students || []).length },
      { field: 'Teachers', value: (data.teachers || []).length },
      { field: 'Departments', value: (data.departments || []).length },
      { field: 'Classes', value: (data.classes || []).length },
      { field: 'Subjects', value: (data.subjects || []).length },
      { field: 'Class Attendance', value: (data.classAttendance || []).length },
      { field: 'Student Attendance', value: (data.studentAttendance || []).length },
      { field: 'Assignments', value: (data.assignments || []).length }
    ]);
    addDocsSheet(wb, 'Students', data.students);
    addDocsSheet(wb, 'Teachers', data.teachers);
    addDocsSheet(wb, 'Departments', data.departments);
    addDocsSheet(wb, 'Classes', data.classes);
    addDocsSheet(wb, 'Subjects', data.subjects);
    addDocsSheet(wb, 'Class Attendance', data.classAttendance);
    addDocsSheet(wb, 'Student Attendance', data.studentAttendance);
    addDocsSheet(wb, 'Assignments', data.assignments);
  } else if (type === 'attendance') {
    const data = payloadData || {};
    addDocsSheet(wb, 'Class Attendance', data.classAttendance);
    addDocsSheet(wb, 'Student Attendance', data.studentAttendance);
  } else if (type === 'students') {
    addDocsSheet(wb, 'Students', payloadData);
  } else if (type === 'teachers') {
    addDocsSheet(wb, 'Teachers', payloadData);
  } else {
    addDocsSheet(wb, 'Export', Array.isArray(payloadData) ? payloadData : []);
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function resolveDeptQuery(rawDept) {
  const deptFilter = typeof rawDept === 'string' ? rawDept.trim() : '';
  if (!deptFilter) return null;
  const matchedDept = await M.Department.findOne({
    $or: [{ name: deptFilter }, { code: deptFilter.toUpperCase() }]
  }).select('_id name code').lean();
  if (matchedDept) {
    const ors = [{ deptId: matchedDept._id }, { department: matchedDept.name }];
    if (matchedDept.code) ors.push({ deptCode: String(matchedDept.code).toUpperCase() });
    return { $or: ors };
  }
  return { $or: [{ department: deptFilter }, { deptCode: deptFilter.toUpperCase() }] };
}

async function resolveClassIdFilter(rawClassId) {
  const clean = typeof rawClassId === 'string' ? rawClassId.trim() : '';
  if (!clean) return null;
  const clsDoc = mongoose.isValidObjectId(clean)
    ? await M.Class.findById(clean).select('_id trackId className name').lean()
    : await M.Class.findOne({ $or: [{ trackId: clean }, { className: clean }, { name: clean }] }).select('_id trackId className name').lean();
  if (clsDoc) {
    const keys = [...new Set([String(clsDoc._id), clsDoc.trackId, clsDoc.className, clsDoc.name].filter(Boolean))];
    return { $in: keys };
  }
  return clean;
}

async function materializeControlSystemExport(draft, req) {
  if (!req || !req.user || !isSudo(req)) {
    throw Object.assign(new Error('Forbidden: Control system export requires Sudo Admin'), { status: 403 });
  }
  const opts = draft.config?.options || {};
  const strOrEmpty = (v) => (typeof v === 'string' ? v.trim() : '');
  const type = String(opts.type || 'all').toLowerCase();
  const rawFormat = String(opts.format || draft.format || 'xlsx').toLowerCase();
  const format = rawFormat === 'json' ? 'json' : 'xlsx';
  const studentCount = await M.Student.countDocuments({});
  let rowCount = 0;
  let payload;
  let payloadData = [];

  if (type === 'all') {
    const [students, teachers, departments, classes, subjects, classAttendance, studentAttendance, assignments] = await Promise.all([
      M.Student.find().select('-password').lean(),
      M.Teacher.find().select('-password').lean(),
      M.Department.find().lean(),
      M.Class.find().lean(),
      M.Subject.find().lean(),
      M.ClassAttendance.find().sort({ date: -1 }).lean(),
      M.StudentAttendance.find().lean(),
      M.Assignment.find().lean()
    ]);
    rowCount = students.length + teachers.length + departments.length + classes.length + subjects.length + classAttendance.length + studentAttendance.length + assignments.length;
    payloadData = { students, teachers, departments, classes, subjects, classAttendance, studentAttendance, assignments };
    payload = {
      meta: { exportedAt: new Date().toISOString(), exportedBy: draft.userName, trackId: draft.exportTrackId, type, format, totalStudents: studentCount, rowCount },
      data: payloadData
    };
  } else if (type === 'students') {
    const q = {};
    const deptQ = await resolveDeptQuery(opts.dept);
    if (deptQ) Object.assign(q, deptQ);
    if (strOrEmpty(opts.batch)) q.batch = strOrEmpty(opts.batch);
    const data = await M.Student.find(q).select('-password').lean();
    rowCount = data.length;
    payloadData = data;
    payload = { meta: { exportedAt: new Date().toISOString(), exportedBy: draft.userName, trackId: draft.exportTrackId, type, format, totalStudents: studentCount, rowCount }, data };
  } else if (type === 'teachers') {
    const q = {};
    const deptQ = await resolveDeptQuery(opts.dept);
    if (deptQ) Object.assign(q, deptQ);
    if (strOrEmpty(opts.designation)) q.designation = strOrEmpty(opts.designation);
    const data = await M.Teacher.find(q).select('-password').lean();
    rowCount = data.length;
    payloadData = data;
    payload = { meta: { exportedAt: new Date().toISOString(), exportedBy: draft.userName, trackId: draft.exportTrackId, type, format, totalStudents: studentCount, rowCount }, data };
  } else if (type === 'attendance') {
    const classFilter = await resolveClassIdFilter(opts.classId);
    const qClass = {};
    const qStu = {};
    if (classFilter) {
      qClass.classId = classFilter;
      qStu.classId = classFilter;
    }
    const fromStr = strOrEmpty(opts.from);
    const toStr = strOrEmpty(opts.to);
    if (fromStr || toStr) {
      qClass.date = {};
      if (fromStr) {
        const dFrom = new Date(fromStr.length === 10 ? `${fromStr}T00:00:00.000Z` : fromStr);
        if (!Number.isNaN(dFrom.getTime())) qClass.date.$gte = dFrom;
      }
      if (toStr) {
        const dTo = new Date(toStr.length === 10 ? `${toStr}T23:59:59.999Z` : toStr);
        if (!Number.isNaN(dTo.getTime())) qClass.date.$lte = dTo;
      }
      if (!Object.keys(qClass.date).length) delete qClass.date;
    }
    const [classAttendance, studentAttendance] = await Promise.all([
      M.ClassAttendance.find(qClass).sort({ date: -1 }).lean(),
      M.StudentAttendance.find(qStu).lean()
    ]);
    rowCount = classAttendance.length + studentAttendance.length;
    payloadData = { classAttendance, studentAttendance };
    payload = { meta: { exportedAt: new Date().toISOString(), exportedBy: draft.userName, trackId: draft.exportTrackId, type, format, totalStudents: studentCount, rowCount }, data: payloadData };
  } else {
    payloadData = [];
    payload = { meta: { exportedAt: new Date().toISOString(), exportedBy: draft.userName, trackId: draft.exportTrackId, type, format, totalStudents: studentCount }, data: [] };
  }

  if (format === 'xlsx') {
    const buffer = await buildControlExportXlsx({ type, draft, rowCount, studentCount, payloadData });
    await logAction(
      req?.user?.trackId || req?.user?._id,
      draft.userName,
      draft.role,
      'Data Exported',
      `${type} (${rowCount} rows) · ${draft.exportTrackId}`,
      'security',
      'warn',
      req?.ip || '',
      req?.user?.sessionId,
      { module: 'control', subType: 'export', datasetLabel: `${type.charAt(0).toUpperCase() + type.slice(1)} (XLSX)`, format: 'xlsx', trackId: draft.exportTrackId, dataset: type, rows: rowCount }
    ).catch(() => {});
    return {
      buffer,
      fileName: `Muster_Export_${type}_${draft.exportTrackId}.xlsx`,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      recordCount: rowCount
    };
  }

  const exportPassword = crypto.randomBytes(12).toString('hex').toUpperCase();
  const enc = encryptBackupPayload(payload, exportPassword);
  const encryptedPayload = {
    muster_encrypted_export: true,
    version: '3.8',
    trackId: draft.exportTrackId,
    exportedAt: new Date().toISOString(),
    exportedBy: draft.userName,
    type,
    format: 'json',
    totalStudents: studentCount,
    rowCount,
    ...enc
  };

  let mailSent = false;
  try {
    const sudoAdmins = await M.User.find({ isSudoAdmin: true, status: { $ne: 'deleted' } }).select('email').lean();
    const recipients = [...new Set(sudoAdmins.map(u => u.email).filter(Boolean))];
    if (recipients.length) {
      const mRes = await sendGenericMail({
        to: recipients.join(','),
        ...require('../mail/formats').exportPassword({ type, rows: rowCount, by: draft.userName, trackId: draft.exportTrackId, password: exportPassword })
      }).catch(() => ({ sent: false }));
      mailSent = Boolean(mRes && mRes.sent && !mRes.disabled && !mRes.simulated);
    }
  } catch (_) {}

  await logAction(
    req?.user?.trackId || req?.user?._id,
    draft.userName,
    draft.role,
    'Protected System Export Authorized',
    `${type} (${rowCount} rows) · ${draft.exportTrackId}`,
    'security',
    'warn',
    req?.ip || '',
    req?.user?.sessionId,
    { module: 'control', subType: 'export', datasetLabel: `${type.charAt(0).toUpperCase() + type.slice(1)} (JSON)`, format: 'json', mailSent, trackId: draft.exportTrackId, dataset: type, rows: rowCount }
  ).catch(() => {});

  const buffer = Buffer.from(JSON.stringify(encryptedPayload, null, 2), 'utf8');
  return {
    buffer,
    fileName: `Muster_Protected_Export_${type}_${draft.exportTrackId}.json`,
    mimeType: 'application/json; charset=utf-8',
    recordCount: rowCount
  };
}

async function materializeAuditLogs(draft) {
  const f = draft.config?.filters || {};
  const opts = draft.config?.options || {};
  const dr = draft.config?.dateRange || {};
  const modFilter = opts.module || f.module;
  const subType = opts.subType || f.subType;
  const severity = opts.severity || f.severity;
  const search = opts.search || f.search;
  const from = dr.start || dr.from || opts.from;
  const to = dr.end || dr.to || opts.to;

  const filter = {};
  const strOr = (v) => (typeof v === 'string' ? v.trim() : '');
  const cleanMod = strOr(modFilter);
  const cleanSub = strOr(subType);
  const cleanSev = strOr(severity);
  const cleanSearch = strOr(search);
  if (cleanMod && cleanMod !== 'all' && cleanMod !== 'overview') filter.module = cleanMod;
  if (cleanSub && cleanSub !== 'all') filter.subType = cleanSub;
  if (cleanSev && cleanSev !== 'all') filter.severity = cleanSev;
  if (from || to) {
    filter.time = {};
    if (strOr(from)) filter.time.$gte = new Date(strOr(from) + 'T00:00:00.000Z');
    if (strOr(to)) filter.time.$lte = new Date(strOr(to) + 'T23:59:59.999Z');
  }
  if (cleanSearch) {
    const re = new RegExp(escapeRegex(cleanSearch), 'i');
    filter.$or = [{ logTrackId: re }, { userName: re }, { action: re }, { details: re }, { trackId: re }, { ip: re }];
  }

  const logs = await M.Log.find(filter).sort({ createdAt: -1 }).limit(2000).lean();
  const columns = [
    { key: 'logId', header: 'Log ID', width: 18 },
    { key: 'time', header: 'Timestamp', width: 22 },
    { key: 'user', header: 'User', width: 22 },
    { key: 'role', header: 'Role', width: 14 },
    { key: 'trackId', header: 'Tracking ID', width: 18 },
    { key: 'module', header: 'Module', width: 14 },
    { key: 'subType', header: 'Sub-Type', width: 16 },
    { key: 'action', header: 'Action', width: 28 },
    { key: 'severity', header: 'Severity', width: 12 },
    { key: 'ip', header: 'IP', width: 16 },
    { key: 'details', header: 'Details', width: 42 }
  ];
  const rows = logs.map(l => {
    let det = l.details || '';
    if (l.encryptedPayload) {
      const payload = decryptLog(l.encryptedPayload);
      if (payload?.details) det = payload.details;
    }
    return {
      logId: l.logTrackId || `TR-LOG-${String(l._id).slice(-6).toUpperCase()}`,
      time: fmtDateTime(l.time || l.createdAt),
      user: l.userName || 'System',
      role: l.role || '—',
      trackId: l.trackId || '—',
      module: l.module || '—',
      subType: l.subType || '—',
      action: l.action || '—',
      severity: l.severity || 'info',
      ip: l.ip || '—',
      details: String(det).slice(0, 500)
    };
  });
  return renderCompactXlsx(draft, 'Audit Logs Export', `Module: ${modFilter || 'All'}`, columns, rows, 'Audit Logs');
}

async function materializeGrievances(draft) {
  const opts = draft.config?.options || {};
  const q = {};
  const strOr = (v) => (typeof v === 'string' ? v.trim() : '');
  if (strOr(opts.status) && strOr(opts.status) !== 'all') q.status = strOr(opts.status);
  if (strOr(opts.category) && strOr(opts.category) !== 'all') q.category = strOr(opts.category);
  if (strOr(opts.priority) && strOr(opts.priority) !== 'all') q.priority = strOr(opts.priority);
  if (strOr(opts.dept) && strOr(opts.dept) !== 'all') q.teacherDept = strOr(opts.dept);

  const docs = await M.Grievance.find(q).sort({ createdAt: -1 }).limit(5000).lean();
  const columns = [
    { key: 'ticketNo', header: 'Ticket', width: 16 },
    { key: 'createdAt', header: 'Filed On', width: 16 },
    { key: 'subject', header: 'Subject', width: 32 },
    { key: 'category', header: 'Category', width: 18 },
    { key: 'priority', header: 'Priority', width: 12 },
    { key: 'status', header: 'Status', width: 14 },
    { key: 'dept', header: 'Department', width: 16 },
    { key: 'filedBy', header: 'Filed By', width: 22 },
    { key: 'resolvedAt', header: 'Resolved On', width: 16 }
  ];
  const rows = docs.map(g => ({
    ticketNo: g.ticketNo || '—',
    createdAt: fmtDate(g.createdAt),
    subject: g.subject || '—',
    category: g.category || '—',
    priority: g.priority || '—',
    status: g.status || '—',
    dept: g.teacherDept || '—',
    filedBy: g.teacherName || g.studentName || '—',
    resolvedAt: fmtDate(g.resolvedAt)
  }));
  return renderCompactXlsx(draft, 'Grievances Export', 'Grievance Desk Register', columns, rows, 'Grievances');
}

async function materializeControllerExport(draft, kind) {
  const f = draft.config?.filters || {};
  const opts = draft.config?.options || {};
  const deptCode = String(opts.deptCode || f.deptCode || f.departmentId || '').trim();

  if (kind === 'controller-defaulters') {
    const stuQuery = { status: { $ne: 'deleted' } };
    if (deptCode && deptCode !== 'ALL') stuQuery.department = deptCode;
    const students = await M.Student.find(stuQuery).select('registerNo name department class section attendancePct').lean();
    const threshold = Number(opts.threshold || 75) || 75;
    const defaulters = students.filter(s => typeof s.attendancePct === 'number' ? s.attendancePct < threshold : false);
    const list = defaulters.length ? defaulters : students.slice(0, 500);
    const columns = [
      { key: 'regNo', header: 'Register No', width: 18 },
      { key: 'name', header: 'Student Name', width: 26 },
      { key: 'dept', header: 'Department', width: 16 },
      { key: 'cls', header: 'Class / Section', width: 18 },
      { key: 'pct', header: 'Attendance %', width: 16 }
    ];
    const rows = list.map(s => ({
      regNo: s.registerNo || '—',
      name: s.name || '—',
      dept: s.department || '—',
      cls: [s.class, s.section].filter(Boolean).join(' - ') || '—',
      pct: typeof s.attendancePct === 'number' ? `${s.attendancePct.toFixed(1)}%` : '—'
    }));
    return renderCompactXlsx(draft, 'Controller Defaulters Report', `Threshold < ${threshold}%`, columns, rows, 'Defaulters');
  }

  if (kind === 'controller-daily-report' || kind === 'controller-daily') {
    const today = new Date().toISOString().slice(0, 10);
    const sessions = await M.Attendance.find({ date: f.date || today }).sort({ periodNumber: 1 }).limit(2000).lean();
    const columns = [
      { key: 'date', header: 'Date', width: 14 },
      { key: 'period', header: 'Period', width: 10 },
      { key: 'cls', header: 'Class', width: 18 },
      { key: 'subject', header: 'Subject', width: 24 },
      { key: 'faculty', header: 'Faculty', width: 22 },
      { key: 'present', header: 'Present', width: 12 },
      { key: 'absent', header: 'Absent', width: 12 }
    ];
    const rows = sessions.map(s => ({
      date: s.date || today,
      period: s.periodNumber || 1,
      cls: s.className || String(s.classId || '—'),
      subject: s.subjectName || s.subjectCode || '—',
      faculty: s.teacherName || '—',
      present: Number(s.presentCount || 0),
      absent: Number(s.absentCount || 0)
    }));
    return renderCompactXlsx(draft, 'Controller Daily Attendance Report', `Date: ${f.date || today}`, columns, rows, 'Daily Report');
  }

  if (kind === 'controller-punctuality-report' || kind === 'controller-punctuality') {
    const sessions = await M.Attendance.find({}).sort({ createdAt: -1 }).limit(3000).lean();
    const stats = new Map();
    sessions.forEach(s => {
      const k = s.teacherName || String(s.teacherId || 'Unknown');
      const cur = stats.get(k) || { faculty: k, dept: s.department || '—', total: 0, onTime: 0 };
      cur.total += 1;
      if (!s.isLateSubmission) cur.onTime += 1;
      stats.set(k, cur);
    });
    const columns = [
      { key: 'faculty', header: 'Faculty Name', width: 26 },
      { key: 'dept', header: 'Department', width: 18 },
      { key: 'total', header: 'Sessions Logged', width: 16 },
      { key: 'onTime', header: 'On-Time', width: 14 },
      { key: 'pct', header: 'Punctuality %', width: 16 }
    ];
    const rows = Array.from(stats.values()).map(r => ({
      ...r,
      pct: r.total ? `${((r.onTime / r.total) * 100).toFixed(1)}%` : '0.0%'
    }));
    return renderCompactXlsx(draft, 'Faculty Punctuality Report', 'Controller Analytics', columns, rows, 'Punctuality');
  }

  // controller-participation-tracker
  const q = {};
  if (deptCode && deptCode !== 'ALL') q.deptCode = deptCode;
  const Participation = M.Participation || M.EventParticipation || M.StudentParticipation;
  const docs = Participation ? await Participation.find(q).sort({ createdAt: -1 }).limit(3000).lean() : [];
  const columns = [
    { key: 'student', header: 'Student', width: 24 },
    { key: 'regNo', header: 'Register No', width: 18 },
    { key: 'dept', header: 'Department', width: 14 },
    { key: 'event', header: 'Event / Activity', width: 28 },
    { key: 'category', header: 'Category', width: 16 },
    { key: 'status', header: 'Status', width: 14 },
    { key: 'date', header: 'Date', width: 14 }
  ];
  const rows = docs.map(d => ({
    student: d.studentName || '—',
    regNo: d.registerNo || '—',
    dept: d.deptCode || d.department || '—',
    event: d.eventName || d.title || '—',
    category: d.category || d.type || '—',
    status: d.status || '—',
    date: fmtDate(d.eventDate || d.createdAt)
  }));
  return renderCompactXlsx(draft, 'Participation Tracker Accreditation Export', `Department: ${deptCode || 'All'}`, columns, rows, 'Participation');
}

async function materializeOtherPageExport(draft, req) {
  const rt = String(draft.reportType || '').toLowerCase();
  if (rt === 'registry-export') return materializeRegistryExport(draft);
  if (rt === 'archive-student-pdf' || rt === 'archive-receipt-pdf') return materializeArchivePdf(draft, req, rt);
  if (rt === 'control-system-export') return materializeControlSystemExport(draft, req);
  if (rt === 'audit-logs') return materializeAuditLogs(draft);
  if (rt === 'grievances-export') return materializeGrievances(draft);
  if (rt.startsWith('controller-')) return materializeControllerExport(draft, rt);
  return null;
}

module.exports = {
  isOtherPageReportType,
  materializeOtherPageExport
};
