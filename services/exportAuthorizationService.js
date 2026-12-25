'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const M = require('../models');
const { isSudoAdmin, isAdminUser, isPrincipalUser, isHodUser } = require('../utils/access');
const { checkAdvisorAccess } = require('../utils/classRecordAccess');
const { logAction } = require('../utils/logAction');
const { sendGenericMail } = require('../utils/mailer');
const { todayInInstitutionTz } = require('../utils/institutionTime');
const { isV38ReportType, buildExportArtifact } = require('./export');
const { isOtherPageReportType, materializeOtherPageExport } = require('./export/otherPages.materializer');
const { renderWorkbook } = require('./export/renderers/xlsx.renderer');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const EXPORT_CACHE_DIR = path.resolve(__dirname, '../tmp/exports');

function ensureCacheDir() {
  if (!fs.existsSync(EXPORT_CACHE_DIR)) {
    fs.mkdirSync(EXPORT_CACHE_DIR, { recursive: true });
  }
}

function generate8CharCode() {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

function hashAccessCode(code) {
  return crypto.createHash('sha256').update(String(code || '').trim().toUpperCase()).digest('hex');
}

function timingSafeHexEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'hex');
  const bufB = Buffer.from(String(b || ''), 'hex');
  if (!bufA.length || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function nextUnifiedExportTrackId() {
  const counter = await M.Counter.findByIdAndUpdate(
    'exportId',
    { $inc: { seq: 1 } },
    { returnDocument: 'after', upsert: true }
  );
  return `TR-EXP-${String(counter.seq).padStart(6, '0')}`;
}

function isStudentUser(user) {
  return !user || user.role === 'student' || user.kind === 'student';
}

function collectUserPageRights(req, user) {
  const grants = [];
  const pushList = (src) => {
    if (!src) return;
    const arr = Array.isArray(src) ? src : (Array.isArray(src.grants) ? src.grants : []);
    for (const entry of arr) {
      if (!entry || typeof entry !== 'object' || entry.enabled === false) continue;
      const page = String(entry.page || '').trim().toLowerCase();
      if (!page) continue;
      const acts = Array.isArray(entry.actions) ? entry.actions.map(a => String(a).trim().toLowerCase()) : [];
      grants.push({
        page,
        actions: acts,
        scope: String(entry.scope || 'institution').trim().toLowerCase(),
        deptId: entry.deptId || null
      });
    }
  };
  pushList(user && user.rawPageRights);
  pushList(user && user.pageRights);

  // Also include pre-resolved req.access.pages if present
  const accessPages = req && req.access && req.access.pages && typeof req.access.pages === 'object'
    ? req.access.pages
    : null;
  if (accessPages) {
    for (const [k, v] of Object.entries(accessPages)) {
      if (!v || v.enabled === false) continue;
      const page = String(k || '').trim().toLowerCase();
      if (!page) continue;
      const acts = Array.isArray(v.actions) ? v.actions.map(a => String(a).trim().toLowerCase()) : [];
      grants.push({
        page,
        actions: acts,
        scope: String(v.scope || 'institution').trim().toLowerCase(),
        deptId: v.deptId || null
      });
    }
  }
  return grants;
}

function grantAllowsAction(grant, allowedActions) {
  if (!grant) return false;
  if (!grant.actions || grant.actions.length === 0) return true;
  if (grant.actions.includes('*')) return true;
  return allowedActions.some(a => grant.actions.includes(a));
}

function hasTeacherPortalExportRight(grants) {
  return grants.some(g => g.page === 'teacher' && grantAllowsAction(g, ['export', 'download']));
}

/**
 * Teacher Portal default: every staff member holds the "teacher" page with the "export" action
 * (config/pageRegistry.js), and that alone covers the portal's own exports. Those files hold only the
 * rows the page already showed. sourcePortal comes from the browser, so reports the server builds from
 * the database are never covered here and keep their own page rights.
 */
function isTeacherPortalExport(grants, reportType, sourcePortal) {
  if (sourcePortal !== 'teacher') return false;
  if (isV38ReportType(reportType) || isOtherPageReportType(reportType)) return false;
  return hasTeacherPortalExportRight(grants);
}

function isSameDeptFilter(user, filters, grantDeptId) {
  const allowedDept = grantDeptId || (user && (user.deptId || user.departmentId || user.ttDeptId));
  const reqDept = filters && (filters.departmentId || filters.deptId);
  if (!allowedDept) return false;
  if (!reqDept || reqDept === '__all__' || reqDept === 'all') return false;
  return String(reqDept) === String(allowedDept);
}

/**
 * Strict pageRights-only Export Access Control (v3.8.2):
 * - Students are always blocked.
 * - ALL staff users (including admins) must hold explicit pageRights:
 *     (a) Wildcard pageRights "*" (with export/download/* action), OR
 *     (b) BOTH pageRights "export" (with export/download/* action) AND
 *         pageRights "{page}" (matching sourcePortal, e.g. "admin", "control",
 *         "controller", "logs", "rooms", "teacher", "timetable").
 *         For exports initiated inside the Export Center itself (sourcePortal === "export"),
 *         pageRights "export" (or "*") is required.
 * - Teacher Portal exports are open to every teacher by default (isTeacherPortalExport).
 */
function hasExportDownloadAccess(req, { reportType = '', sourcePortal = 'export', filters = {}, options = {} } = {}) {
  const user = req && req.user;
  if (isStudentUser(user)) {
    return { allowed: false, reason: 'Students do not have export or download access.' };
  }

  const sp = String(sourcePortal || 'export').trim().toLowerCase() || 'export';
  const rt = String(reportType || '').trim().toLowerCase();

  // 0. Self-service exception: any authenticated staff member may export their OWN weekly schedule
  //    from the Teacher Portal without requiring institution-wide "export" pageRights.
  if (rt === 'teacher-schedule' && sp === 'teacher') {
    const requestedTeacherId = String(
      (filters && filters.teacherId) ||
      (options && options.teacherId) ||
      ''
    ).trim();
    const ownIds = new Set([
      user && user._id ? String(user._id) : '',
      user && user.trackId ? String(user.trackId) : ''
    ].filter(Boolean));
    if (!requestedTeacherId || ownIds.has(requestedTeacherId)) {
      return { allowed: true, scope: 'own', via: 'self-teacher-schedule', selfService: true };
    }
    // Foreign teacherId falls through to the standard pageRights check below.
  }

  const grants = collectUserPageRights(req, user);

  // 0b. Teacher Portal exports (student list, register, attendance, defaulters, workload, insights)
  if (rt !== 'teacher-schedule' && isTeacherPortalExport(grants, rt, sp)) {
    return { allowed: true, scope: 'own', via: 'teacher-portal', selfService: true };
  }

  // 1. Wildcard "*" grant (any staff user with pageRights "*")
  const wildcardGrants = grants.filter(g => (g.page === '*' || g.page === 'all') && grantAllowsAction(g, ['export', 'download']));
  if (wildcardGrants.length > 0) {
    const instGrant = wildcardGrants.find(g => g.scope === 'institution');
    if (instGrant) {
      return { allowed: true, scope: 'institution', via: '*' };
    }
    const deptGrant = wildcardGrants.find(g => g.scope === 'department');
    if (deptGrant) {
      if (!isSameDeptFilter(user, filters, deptGrant.deptId)) {
        return { allowed: false, reason: 'Requested department is outside your granted export scope.' };
      }
      return { allowed: true, scope: 'department', deptId: deptGrant.deptId || user.deptId || null, via: '*' };
    }
    return { allowed: true, scope: wildcardGrants[0].scope || 'granted', via: '*' };
  }

  // 2. Must have "export" pageRight with export/download/* action
  const exportGrants = grants.filter(g => g.page === 'export' && grantAllowsAction(g, ['export', 'download']));
  if (exportGrants.length === 0) {
    return {
      allowed: false,
      reason: 'Export access denied: your pageRights must include "export" (or "*").'
    };
  }

  // 3. If exporting from another page (sp !== 'export'), must ALSO have pageRight for "{page}"
  let pageGrants = exportGrants;
  if (sp !== 'export') {
    pageGrants = grants.filter(g => g.page === sp && grantAllowsAction(g, ['export', 'download', 'view']));
    if (pageGrants.length === 0) {
      return {
        allowed: false,
        reason: `Export access denied: your pageRights must include both "export" and "${sp}" (or "*").`
      };
    }
  }

  // 4. Enforce scope from matching pageRights (department-scoped grants cannot cross departments)
  const combined = [...exportGrants, ...pageGrants];
  const hasInst = combined.some(g => g.scope === 'institution');
  if (!hasInst) {
    const deptGrant = combined.find(g => g.scope === 'department');
    if (deptGrant) {
      if (!isSameDeptFilter(user, filters, deptGrant.deptId)) {
        return { allowed: false, reason: 'Requested department is outside your granted pageRights scope.' };
      }
      return { allowed: true, scope: 'department', deptId: deptGrant.deptId || user.deptId || null, via: sp === 'export' ? 'export' : `export+${sp}` };
    }
  }

  return {
    allowed: true,
    scope: hasInst ? 'institution' : (exportGrants[0].scope || 'granted'),
    via: sp === 'export' ? 'export' : `export+${sp}`
  };
}

/**
 * hasExportDownloadAccess plus the one Teacher Portal export the server builds itself: the attendance
 * registry, open to the people who can already view that class's registry (its advisors).
 */
async function checkExportAccess(req, descriptor = {}) {
  const access = hasExportDownloadAccess(req, descriptor);
  if (access.allowed || isStudentUser(req && req.user)) return access;

  const reportType = String(descriptor.reportType || '').trim().toLowerCase();
  const sourcePortal = String(descriptor.sourcePortal || '').trim().toLowerCase();
  if (reportType !== 'registry-export' || sourcePortal !== 'teacher') return access;
  if (!hasTeacherPortalExportRight(collectUserPageRights(req, req.user))) return access;

  const classId = String(descriptor.filters?.classId || '').trim();
  if (!classId) return access;
  const queries = [{ trackId: classId }, { name: classId }];
  if (mongoose.isValidObjectId(classId)) queries.unshift({ _id: new mongoose.Types.ObjectId(classId) });
  const cls = await M.Class.findOne({ $or: queries }).lean();
  if (!cls || !(await checkAdvisorAccess(req.user, cls, req))) {
    return { allowed: false, reason: 'Only the advisor of this class can export its attendance registry.' };
  }
  return { allowed: true, scope: 'own', via: 'teacher-portal', selfService: true };
}

/** Records a refused export in the audit log. A refusal never restricts the account or ends the session. */
async function logDeniedExport(req, reason, meta = {}) {
  const user = req && req.user;
  if (!user) return;
  await logAction(
    user._id || 'system',
    user.fullName || user.name || user.username || 'User',
    user.role || 'teacher',
    'Export Access Denied',
    { reason, ...meta },
    'security',
    'warning',
    req.ip,
    user.sessionId || null,
    { module: 'export', subType: 'access-denied', trackId: user.trackId || '', reason, ...meta }
  ).catch(() => {});
}

function isTimetableReportType(reportType, sourcePortal) {
  const rt = String(reportType || '').trim().toLowerCase();
  const sp = String(sourcePortal || '').trim().toLowerCase();
  return rt.startsWith('timetable') || rt.startsWith('tt-') || sp === 'timetable';
}

function resolveTimetableKind(reportType, kindOpt) {
  const k = String(kindOpt || reportType || '').toLowerCase();
  if (k.includes('faculty')) return 'faculty';
  if (k.includes('room')) return 'room';
  if (k.includes('batch')) return 'batch';
  if (k.includes('dept') || k.includes('department') || k.includes('matrix')) return 'department';
  return 'class';
}

async function createExportDraft(req, body = {}) {
  const user = req.user;
  if (isStudentUser(user)) {
    throw Object.assign(new Error('Students are not permitted to request exports.'), { status: 403 });
  }

  const reportType = String(body.reportType || 'report').trim();
  const rawFmt = String(body.format || 'xlsx').toLowerCase();
  const format = (rawFmt === 'csv' || rawFmt === 'excel') ? 'xlsx' : rawFmt;
  const sourcePortal = String(body.sourcePortal || 'export').trim();
  const sourcePage = String(body.sourcePage || '').trim();
  const filters = (body.filters && typeof body.filters === 'object') ? body.filters : {};
  const dateRange = (body.dateRange && typeof body.dateRange === 'object') ? body.dateRange : {};

  const trackId = await nextUnifiedExportTrackId();
  const code = generate8CharCode();
  const codeHash = hashAccessCode(code);
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

  const userName = String(user.fullName || user.name || user.username || 'User').trim().slice(0, 120);
  const normRole = user.role === 'admin' ? 'admin' : 'teacher';
  const ttExporterRole = isSudoAdmin(user)
    ? 'sudo'
    : (isPrincipalUser(user) || user.isController
      ? (user.isController ? 'controller' : 'principal')
      : (isHodUser(user) || user.isHod || user.isSecondaryHod
        ? 'hod'
        : (user.isTimeTableCoordinator || user.isSecondaryTimeTableCoordinator
          ? 'coordinator'
          : (isAdminUser(user) ? 'admin' : String(user.role || 'teacher')))));
  const safeFilters = {
    departmentId: String(filters.departmentId || '').trim().slice(0, 120),
    deptId: String(filters.deptId || '').trim().slice(0, 120),
    classId: String(filters.classId || '').trim().slice(0, 120),
    subjectId: String(filters.subjectId || '').trim().slice(0, 120),
    studentId: String(filters.studentId || body.studentId || '').trim().slice(0, 120),
    teacherId: String(filters.teacherId || body.teacherId || '').trim().slice(0, 120),
    year: String(filters.year || '').trim().slice(0, 32),
    section: String(filters.section || '').trim().slice(0, 180),
    semester: String(filters.semester || '').trim().slice(0, 32),
    batch: String(filters.batch || '').trim().slice(0, 120),
    academicYear: String(filters.academicYear || '').trim().slice(0, 32),
    date: String(filters.date || '').trim().slice(0, 32),
    month: String(filters.month || '').trim().slice(0, 16),
    module: String(filters.module || '').trim().slice(0, 64),
    subType: String(filters.subType || '').trim().slice(0, 64),
    severity: String(filters.severity || '').trim().slice(0, 32),
    search: String(filters.search || '').trim().slice(0, 180),
    deptCode: String(filters.deptCode || '').trim().slice(0, 64),
    type: String(filters.type || '').trim().slice(0, 64)
  };
  const bodyOpts = (body.options && typeof body.options === 'object') ? body.options : {};

  await M.ExportHistory.create({
    exportTrackId: trackId,
    userId: user._id,
    userModel: 'Teacher',
    userName,
    role: normRole,
    reportType: reportType.slice(0, 64),
    sourcePortal: sourcePortal.slice(0, 64),
    sourcePage: sourcePage.slice(0, 120),
    config: {
      filters: safeFilters,
      dateRange: {
        from: String(dateRange.start || dateRange.from || '').trim().slice(0, 64),
        to: String(dateRange.end || dateRange.to || '').trim().slice(0, 64),
        start: String(dateRange.start || dateRange.from || '').trim().slice(0, 64),
        end: String(dateRange.end || dateRange.to || '').trim().slice(0, 64)
      },
      options: {
        ...bodyOpts,
        studentId: String(bodyOpts.studentId || body.studentId || filters.studentId || '').trim().slice(0, 120),
        teacherId: String(bodyOpts.teacherId || body.teacherId || filters.teacherId || '').trim().slice(0, 120),
        threshold: Number(bodyOpts.threshold ?? body.threshold ?? 75) || 75,
        copy: String(body.copy || 'sharable').slice(0, 32),
        env: String(body.env || 'production').slice(0, 32),
        kind: String(body.kind || '').slice(0, 64),
        title: String(body.title || '').slice(0, 180)
      }
    },
    payloadSnapshot: body.payloadSnapshot || null,
    accessGrant: {
      codeHash,
      expiresAt,
      usedAt: null,
      emailedAt: null,
      deniedReason: ''
    },
    format,
    status: 'draft',
    recordCount: Array.isArray(body.payloadSnapshot?.rows) ? body.payloadSnapshot.rows.length : 0,
    fileSize: 0,
    generatedAt: null,
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
  });

  // Mirror draft into TimetableExport with the SAME unique Track ID if timetable-related
  if (isTimetableReportType(reportType, sourcePortal) && M.TimetableExport) {
    await M.TimetableExport.create({
      trackId,
      kind: resolveTimetableKind(reportType, body.kind),
      classId: filters.classId || null,
      section: String(filters.section || body.title || ''),
      title: String(body.title || reportType),
      copy: body.copy === 'executive' ? 'executive' : 'sharable',
      format: format === 'pdf' ? 'pdf' : 'xlsx',
      status: String(body.env || '').toLowerCase() === 'development' ? 'draft' : 'published',
      slotCount: Number(body.payloadSnapshot?.slotCount || 0),
      exportedBy: {
        id: String(user._id || ''),
        trackId: String(user.trackId || ''),
        name: userName,
        role: ttExporterRole
      }
    }).catch(() => {});
  }

  return {
    trackId,
    code,
    redirectUrl: `/export/authorize?trackId=${encodeURIComponent(trackId)}&code=${encodeURIComponent(code)}`
  };
}

async function buildArtifactBuffer(draft, req = null) {
  const snap = draft.payloadSnapshot;
  const rawFmt = String(draft.format || 'xlsx').toLowerCase();
  const format = rawFmt === 'csv' ? 'xlsx' : rawFmt;
  const baseTitle = String(draft.config?.options?.title || draft.reportType || 'Muster_Export').replace(/[^A-Za-z0-9._-]+/g, '_');

  // 1. Pre-rendered base64 artifact from client (e.g. Shareable/Executive Timetable PDF/XLSX)
  if (snap && typeof snap.base64 === 'string' && snap.base64.length > 0) {
    const cleanB64 = snap.base64.replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(cleanB64, 'base64');
    const ext = format === 'pdf' ? 'pdf' : (format === 'xlsx' || format === 'excel' ? 'xlsx' : format);
    const mimeMap = {
      pdf: 'application/pdf',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      csv: 'text/csv; charset=utf-8',
      json: 'application/json; charset=utf-8',
      zip: 'application/zip'
    };
    return {
      buffer,
      fileName: snap.fileName || `${baseTitle}_${draft.exportTrackId}.${ext}`,
      mimeType: mimeMap[ext] || 'application/octet-stream',
      recordCount: Number(snap.recordCount || draft.recordCount || 1)
    };
  }

  // 1.5. v3.8 Export Center Builders (all 24 non-Timetable cards with Track ID + Muster logo)
  if (isV38ReportType(draft.reportType)) {
    const v38Artifact = await buildExportArtifact(draft, req);
    if (v38Artifact) return v38Artifact;
  }

  // 1.6. Centralized Other-Page Server Materializer (registry, archive, logs, grievances, controller, system)
  if (isOtherPageReportType(draft.reportType)) {
    const otherArtifact = await materializeOtherPageExport(draft, req);
    if (otherArtifact) return otherArtifact;
  }

  // 2. Structured rows snapshot (tables, registers, logs, rooms, workload)
  const headers = Array.isArray(snap?.headers) ? snap.headers : ['Track ID', 'Report Type', 'Generated By', 'Role', 'Status', 'Timestamp'];
  const rows = Array.isArray(snap?.rows) && snap.rows.length
    ? snap.rows
    : [[draft.exportTrackId, draft.reportType, draft.userName, draft.role, 'Authorized', new Date().toISOString()]];

  if (format === 'json') {
    const buffer = Buffer.from(JSON.stringify({ trackId: draft.exportTrackId, reportType: draft.reportType, headers, rows }, null, 2), 'utf8');
    return { buffer, fileName: `${baseTitle}_${draft.exportTrackId}.json`, mimeType: 'application/json; charset=utf-8', recordCount: rows.length };
  }

  if (format === 'xlsx' || format === 'excel') {
    const cols = headers.map((h, idx) => ({ key: `c${idx}`, header: String(h || `Col ${idx + 1}`), width: 20 }));
    const rowObjs = rows.map(r => {
      const vals = Array.isArray(r) ? r : Object.values(r || {});
      const o = {};
      cols.forEach((c, idx) => { o[c.key] = vals[idx] !== undefined && vals[idx] !== null ? vals[idx] : ''; });
      return o;
    });
    const rendered = await renderWorkbook({
      tier: 2,
      title: String(draft.config?.options?.title || draft.reportType || 'Muster Export'),
      subtitle: `Source: ${draft.sourcePortal || 'export'}`,
      trackId: draft.exportTrackId,
      generatedBy: draft.userName || 'Staff',
      sheets: [{ name: 'Export', columns: cols, rows: rowObjs }]
    });
    return {
      buffer: rendered.buffer,
      fileName: `${baseTitle}_${draft.exportTrackId}.xlsx`,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      recordCount: rows.length
    };
  }

  if (format === 'pdf') {
    const PDFDocument = require('pdfkit');
    const buffer = await new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 28, size: 'A4', layout: 'portrait' });
      const contentWidth = 595.28 - 56;
      const bodyFontSize = headers.length > 8 ? 6.5 : (headers.length > 6 ? 7.2 : 8.2);
      const chunks = [];
      doc.on('data', c => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
      doc.fontSize(13).text(`Muster Export · ${draft.reportType}`, { align: 'left', width: contentWidth });
      doc.fontSize(8.5).fillColor('#555').text(`Track ID: ${draft.exportTrackId}  |  Generated By: ${draft.userName}  |  Date: ${new Date().toISOString().slice(0, 10)}`, { width: contentWidth });
      doc.moveDown(0.7);
      doc.fontSize(bodyFontSize + 0.5).fillColor('#111').text(headers.join('  |  '), { width: contentWidth });
      doc.moveTo(28, doc.y + 2).lineTo(28 + contentWidth, doc.y + 2).stroke();
      doc.moveDown(0.35);
      rows.slice(0, 250).forEach(r => {
        const line = (Array.isArray(r) ? r : Object.values(r)).map(v => String(v ?? '')).join('  |  ');
        doc.fontSize(bodyFontSize).text(line, { width: contentWidth });
      });
      doc.end();
    });
    return { buffer, fileName: `${baseTitle}_${draft.exportTrackId}.pdf`, mimeType: 'application/pdf', recordCount: rows.length };
  }

  // Default: Excel (.xlsx) — CSV format removed in v3.8
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Report');
  ws.addRow([`Muster Institutional Export · ${draft.exportTrackId}`]);
  ws.addRow(headers);
  rows.forEach(r => ws.addRow(Array.isArray(r) ? r : Object.values(r)));
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return {
    buffer,
    fileName: `${baseTitle}_${draft.exportTrackId}.xlsx`,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    recordCount: rows.length
  };
}

async function authorizeAndPrepareExport(req, { trackId, code }) {
  if (isStudentUser(req.user)) {
    await logDeniedExport(req, 'Student attempted export authorization', { exportTrackId: trackId });
    return { allowed: false, reason: 'Students are not permitted to export data.' };
  }

  const draft = await M.ExportHistory.findOne({ exportTrackId: String(trackId || '').trim() });
  if (!draft) {
    await logDeniedExport(req, 'Invalid export Track ID presented', { exportTrackId: trackId });
    return { allowed: false, reason: 'Invalid export request. Please click Export again.' };
  }

  const ownerMatch = String(draft.userId) === String(req.user._id);
  const grant = draft.accessGrant || {};
  const providedHash = hashAccessCode(code);
  const codeMatch = Boolean(grant.codeHash && timingSafeHexEqual(providedHash, grant.codeHash));

  // The page to go back to is told only to the person who asked for the export
  const returnTo = ownerMatch ? (draft.sourcePage || '') : '';

  if (!ownerMatch || !codeMatch || grant.usedAt) {
    // Only the owner's unused draft is marked: a retry, or someone else, must not relabel a finished export
    if (ownerMatch && !grant.usedAt) {
      await M.ExportHistory.updateOne(
        { _id: draft._id },
        { $set: { status: 'denied', 'accessGrant.deniedReason': 'Invalid or mismatched one-time access code' } }
      );
    }
    await logDeniedExport(req, 'Invalid or reused export access code', { exportTrackId: draft.exportTrackId });
    return { allowed: false, returnTo, reason: 'This export code is invalid or already used. Please click Export again.' };
  }

  if (grant.expiresAt && new Date(grant.expiresAt) < new Date()) {
    await M.ExportHistory.updateOne(
      { _id: draft._id },
      { $set: { status: 'failed', 'accessGrant.deniedReason': 'One-time access code expired' } }
    );
    return { allowed: false, expired: true, returnTo, reason: 'One-time access code expired. Please click Export again.' };
  }

  // Consume one-time code atomically (strict single-use: fails if already consumed concurrently)
  const consumed = await M.ExportHistory.findOneAndUpdate(
    { _id: draft._id, 'accessGrant.usedAt': null },
    { $set: { 'accessGrant.usedAt': new Date(), status: 'processing' } },
    { new: true }
  );
  if (!consumed) {
    await logDeniedExport(req, 'Concurrent or reused export access code', { exportTrackId: draft.exportTrackId });
    return { allowed: false, returnTo, reason: 'This export code has already been used. Please click Export again.' };
  }

  // Check role + pageRights + scope access
  const accessCheck = await checkExportAccess(req, {
    reportType: draft.reportType,
    sourcePortal: draft.sourcePortal,
    filters: draft.config?.filters || {},
    options: draft.config?.options || {}
  });

  if (!accessCheck.allowed) {
    await M.ExportHistory.updateOne(
      { _id: draft._id },
      { $set: { status: 'denied', 'accessGrant.deniedReason': accessCheck.reason } }
    );
    await logDeniedExport(req, accessCheck.reason, { exportTrackId: draft.exportTrackId, reportType: draft.reportType });
    return { allowed: false, returnTo, reason: accessCheck.reason };
  }

  // Client-rendered timetable exports: return authorized payload so /export/authorize
  // builds the Excel/PDF directly with the real unique TR-EXP-xxxxxx Track ID.
  if (draft.payloadSnapshot && (draft.payloadSnapshot.clientRender === 'timetable' || draft.payloadSnapshot.clientRender === 'timetable-bulk')) {
    const ext = draft.format === 'pdf' ? 'pdf' : 'xlsx';
    const rawBase = String(draft.payloadSnapshot.filename || draft.reportType || 'Timetable').replace(/[^A-Za-z0-9._-]+/g, '_');
    const suggestedName = rawBase.includes(draft.exportTrackId) ? `${rawBase}.${ext}` : `${rawBase}_${draft.exportTrackId}.${ext}`;
    return {
      allowed: true,
      returnTo,
      clientRender: draft.payloadSnapshot.clientRender,
      trackId: draft.exportTrackId,
      format: draft.format,
      reportType: draft.reportType,
      fileName: suggestedName,
      renderPayload: draft.payloadSnapshot,
      downloadUrl: `/api/export/download/${encodeURIComponent(draft.exportTrackId)}`
    };
  }

  // Prepare artifact
  const artifact = await buildArtifactBuffer(draft, req);
  ensureCacheDir();
  const safeFile = `${draft.exportTrackId}_${artifact.fileName.replace(/[^A-Za-z0-9._-]+/g, '_')}`;
  const cachePath = path.join(EXPORT_CACHE_DIR, safeFile);
  fs.writeFileSync(cachePath, artifact.buffer);

  // Email prepared file to user's account email
  let emailed = false;
  const recipientEmail = String(req.user.email || '').trim();
  if (recipientEmail && recipientEmail.includes('@')) {
    const today = await todayInInstitutionTz().catch(() => new Date().toISOString().slice(0, 10));
    const mailRes = await sendGenericMail({
      to: recipientEmail,
      ...require('./mail/formats').exportReady({ trackId: draft.exportTrackId, report: draft.reportType, format: draft.format, date: today }),
      attachments: [{
        filename: artifact.fileName,
        content: artifact.buffer,
        mimeType: artifact.mimeType
      }]
    }).catch(() => ({ sent: false }));
    emailed = Boolean(mailRes && mailRes.sent && !mailRes.disabled && !mailRes.simulated);
  }

  await M.ExportHistory.updateOne(
    { _id: draft._id },
    {
      $set: {
        status: 'completed',
        fileName: artifact.fileName,
        mimeType: artifact.mimeType,
        fileSize: artifact.buffer.length,
        recordCount: artifact.recordCount,
        generatedAt: new Date(),
        ...(emailed ? { 'accessGrant.emailedAt': new Date() } : {})
      }
    }
  );

  await logAction(
    req.user._id,
    req.user.fullName || req.user.name || 'User',
    req.user.role || 'teacher',
    'Authorized Export Download & Email',
    { trackId: draft.exportTrackId, reportType: draft.reportType, format: draft.format, emailed },
    'export',
    'info',
    req.ip,
    req.user.sessionId || null,
    { module: 'export', subType: 'authorized_export', trackId: draft.exportTrackId }
  ).catch(() => {});

  return {
    allowed: true,
    returnTo,
    trackId: draft.exportTrackId,
    fileName: artifact.fileName,
    mimeType: artifact.mimeType,
    format: draft.format,
    emailed,
    downloadUrl: `/api/export/download/${encodeURIComponent(draft.exportTrackId)}`
  };
}

async function cacheClientRenderedExport(req, { trackId, base64, fileName, mimeType, recordCount }) {
  const cleanTrackId = String(trackId || '').trim();
  const draft = await M.ExportHistory.findOne({ exportTrackId: cleanTrackId });
  if (!draft) {
    return { ok: false, status: 404, error: 'Export record not found.' };
  }
  if (String(draft.userId) !== String(req.user._id)) {
    return { ok: false, status: 403, error: 'You are not authorized to finalize this export.' };
  }
  if (!draft.accessGrant || !draft.accessGrant.usedAt) {
    return { ok: false, status: 403, error: 'Export access grant has not been authorized.' };
  }
  if (draft.status === 'completed') {
    return { ok: false, status: 409, error: 'Export artifact has already been finalized.' };
  }

  const maxBytes = 12 * 1024 * 1024;
  const buffer = Buffer.from(String(base64 || ''), 'base64');
  if (!buffer.length) {
    return { ok: false, status: 400, error: 'Empty export payload.' };
  }
  if (buffer.length > maxBytes) {
    return { ok: false, status: 413, error: 'Export payload exceeds maximum allowed size.' };
  }

  const ext = draft.format === 'pdf' ? 'pdf' : 'xlsx';
  const expectedMime = ext === 'pdf'
    ? 'application/pdf'
    : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const allowedMimes = new Set([expectedMime, 'application/octet-stream']);
  const requestedMime = String(mimeType || expectedMime).split(';')[0].trim().toLowerCase();
  const finalMime = allowedMimes.has(requestedMime) ? expectedMime : expectedMime;
  const rawBaseName = String(fileName || `${draft.exportTrackId}.${ext}`).replace(/[\/\\:*?"<>|\r\n]+/g, '_').replace(/\.[^.]+$/, '').slice(0, 160) || draft.exportTrackId;
  const finalName = `${rawBaseName}.${ext}`;

  ensureCacheDir();
  const safeFile = `${draft.exportTrackId}_${finalName.replace(/[^A-Za-z0-9._-]+/g, '_')}`;
  const cachePath = path.join(EXPORT_CACHE_DIR, safeFile);
  fs.writeFileSync(cachePath, buffer);

  let emailed = false;
  const recipientEmail = String(req.user.email || '').trim();
  if (recipientEmail && recipientEmail.includes('@')) {
    const today = await todayInInstitutionTz().catch(() => new Date().toISOString().slice(0, 10));
    const mailRes = await sendGenericMail({
      to: recipientEmail,
      ...require('./mail/formats').exportReady({ trackId: draft.exportTrackId, report: draft.reportType, format: draft.format, date: today }),
      attachments: [{
        filename: finalName,
        content: buffer,
        mimeType: finalMime
      }]
    }).catch(() => ({ sent: false }));
    emailed = Boolean(mailRes && mailRes.sent && !mailRes.disabled && !mailRes.simulated);
  }

  await M.ExportHistory.updateOne(
    { _id: draft._id },
    {
      $set: {
        status: 'completed',
        fileName: finalName,
        mimeType: finalMime,
        fileSize: buffer.length,
        recordCount: Number(recordCount) || draft.recordCount || 0,
        generatedAt: new Date(),
        ...(emailed ? { 'accessGrant.emailedAt': new Date() } : {})
      }
    }
  );

  await logAction(
    req.user._id,
    req.user.fullName || req.user.name || 'User',
    req.user.role || 'teacher',
    'Authorized Export Download & Email',
    { trackId: draft.exportTrackId, reportType: draft.reportType, format: draft.format, emailed, clientRendered: true },
    'export',
    'info',
    req.ip,
    req.user.sessionId || null,
    { module: 'export', subType: 'authorized_export', trackId: draft.exportTrackId }
  ).catch(() => {});

  return {
    ok: true,
    trackId: draft.exportTrackId,
    fileName: finalName,
    mimeType: finalMime,
    format: draft.format,
    emailed,
    downloadUrl: `/api/export/download/${encodeURIComponent(draft.exportTrackId)}`
  };
}

function getCachedArtifactPath(historyDoc) {
  if (!historyDoc || !historyDoc.exportTrackId || !historyDoc.fileName) return null;
  const safeFile = `${historyDoc.exportTrackId}_${historyDoc.fileName.replace(/[^A-Za-z0-9._-]+/g, '_')}`;
  const full = path.join(EXPORT_CACHE_DIR, safeFile);
  return fs.existsSync(full) ? full : null;
}

module.exports = {
  nextUnifiedExportTrackId,
  generate8CharCode,
  hasExportDownloadAccess,
  checkExportAccess,
  createExportDraft,
  authorizeAndPrepareExport,
  cacheClientRenderedExport,
  getCachedArtifactPath
};
