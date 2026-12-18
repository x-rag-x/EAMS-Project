'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const M = require('../models');
const {
  isSudoAdmin,
  isSuperAdmin,
  isAdminUser,
  isPrincipalUser,
  isHodUser,
  hasPageRight
} = require('../utils/access');
const { assertInScope } = require('../middleware/pageAccess');
const { invalidateUserStatusCache } = require('../middleware/auth');
const { terminateUserSessions } = require('../utils/passwordService');
const { logAction, getNextLogTrackId } = require('../utils/logAction');
const { sendGenericMail } = require('../utils/mailer');
const { todayInInstitutionTz } = require('../utils/institutionTime');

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

function hasExplicitExportOrDownloadRight(user, portal) {
  if (!user) return false;
  const targets = ['export'];
  if (portal && !targets.includes(portal)) targets.push(portal);
  for (const page of targets) {
    if (hasPageRight(user, page, 'export') || hasPageRight(user, page, 'download')) {
      return true;
    }
  }
  const rawList = Array.isArray(user.pageRights)
    ? user.pageRights
    : (user.pageRights && Array.isArray(user.pageRights.grants) ? user.pageRights.grants : []);
  return rawList.some(entry => {
    if (!entry || entry.enabled === false) return false;
    const p = String(entry.page || '').trim().toLowerCase();
    if (p !== '*' && !targets.includes(p)) return false;
    const acts = Array.isArray(entry.actions) ? entry.actions : [];
    return acts.includes('*') || acts.includes('export') || acts.includes('download');
  });
}

function isTimetableReportType(reportType, sourcePortal) {
  const rt = String(reportType || '').toLowerCase();
  const sp = String(sourcePortal || '').toLowerCase();
  return sp === 'timetable' ||
    rt.startsWith('tt-') ||
    rt.includes('timetable') ||
    rt.includes('workload') ||
    rt.includes('room') ||
    rt.includes('schedule');
}

function isTtcUser(user, req) {
  if (!user) return false;
  if (user.isTimeTableCoordinator || user.isSecondaryTimeTableCoordinator) return true;
  if (req && req.access && req.access.flags && req.access.flags.isTimeTableCoordinator) return true;
  const specials = Array.isArray(user.specials) ? user.specials : [];
  return specials.some(s => s && (s.option === 'isTimeTableCoordinator' || s.option === 'isSecondaryTimeTableCoordinator') && s.value !== false && s.value !== 'false');
}

function isControllerOrPrincipal(user, req) {
  if (!user) return false;
  if (isPrincipalUser(user) || user.isPrincipal || user.role === 'principal') return true;
  if (user.isController || user.role === 'controller' || user.isCoE) return true;
  if (req && req.access && req.access.flags && (req.access.flags.isPrincipal || req.access.flags.isController)) return true;
  return false;
}

function isSameDeptFilter(user, filters) {
  const reqDept = filters && (filters.departmentId || filters.deptId);
  if (!reqDept || reqDept === '__all__' || reqDept === 'all') return true;
  const userDept = user && (user.deptId || user.departmentId || user.ttDeptId);
  if (!userDept) return true;
  return String(reqDept) === String(userDept);
}

function hasExportDownloadAccess(req, { reportType = '', sourcePortal = 'export', filters = {} } = {}) {
  const user = req && req.user;
  if (isStudentUser(user)) {
    return { allowed: false, reason: 'Students do not have export or download access.' };
  }

  const isSudo = isSudoAdmin(user);
  const isController = isControllerOrPrincipal(user, req);
  const isSuper = isSuperAdmin(user) || Boolean(user.isSuperAdmin) || Boolean(req && req.access && req.access.isSuperAdmin);
  const isAdmin = isAdminUser(user);
  const isHod = isHodUser(user) || Boolean(user.isHod || user.isSecondaryHod);
  const isTtc = isTtcUser(user, req);
  const isAdvisor = Boolean(user.isClassAdvisor || user.isSecondaryClassAdvisor || (Array.isArray(user.classesAdvising) && user.classesAdvising.length));
  const hasGrant = hasExplicitExportOrDownloadRight(user, sourcePortal);

  const rt = String(reportType || '').toLowerCase();
  const sp = String(sourcePortal || '').toLowerCase();

  // 1. Sudo & Controller: ALL exports (institution-wide, all portals, all actions)
  if (isSudo || isController) {
    return { allowed: true, scope: 'institution' };
  }

  // 2. Super Admin / Admin: department-level all actions of admin page (or institution-wide if no dept restriction)
  if (isSuper || isAdmin) {
    if (sp === 'control' && rt.includes('system') && !hasGrant) {
      return { allowed: false, reason: 'System export requires Sudo Admin or explicit export/download permission.' };
    }
    if (isSuper && !isSameDeptFilter(user, filters)) {
      return { allowed: false, reason: 'Super Admin export access is restricted to your department.' };
    }
    return { allowed: true, scope: isSuper && user.deptId ? 'department' : 'institution' };
  }

  // 3. Timetable Coordinator (TTC): ALL department-level exports
  if (isTtc) {
    if (!isSameDeptFilter(user, filters)) {
      return { allowed: false, reason: 'Timetable Coordinator export access is restricted to your department.' };
    }
    return { allowed: true, scope: 'department' };
  }

  // 4. Explicit pageRights grant for export/download
  if (hasGrant) {
    const reqDept = filters?.departmentId || filters?.deptId;
    if (reqDept && !assertInScope(req, reqDept, 'export')) {
      return { allowed: false, reason: 'Requested department is outside your granted export scope.' };
    }
    return { allowed: true, scope: 'granted' };
  }

  // 5. HOD: department-scoped exports
  if (isHod) {
    if (!isSameDeptFilter(user, filters)) {
      return { allowed: false, reason: 'HOD export access is restricted to your own department.' };
    }
    return { allowed: true, scope: 'department' };
  }

  // Class Advisor: own classes + own schedule
  if (isAdvisor) {
    const isOwnSchedule = rt === 'my-schedule' || rt === 'teacher-schedule' || rt === 'workload';
    const reqClass = filters?.classId ? String(filters.classId) : '';
    const advising = (user.classesAdvising || []).map(String);
    if (isOwnSchedule || (reqClass && advising.includes(reqClass)) || (!reqClass && rt.includes('class'))) {
      return { allowed: true, scope: 'own-classes' };
    }
    return { allowed: false, reason: 'Class Advisor exports are restricted to your own advised classes.' };
  }

  // Plain faculty without pageRights: only own schedule/workload
  if (user.role === 'teacher') {
    if (rt === 'my-schedule' || rt === 'teacher-schedule' || rt === 'workload') {
      return { allowed: true, scope: 'own' };
    }
  }

  return { allowed: false, reason: 'Insufficient export/download permissions (missing pageRights export/download grant).' };
}

async function restrictAndSignOutUser(req, reason, meta = {}) {
  const user = req && req.user;
  if (!user) return;
  const now = new Date();
  const trackId = String(user.trackId || '').trim();

  try {
    if (trackId) {
      await M.User.updateOne({ trackId }, { $set: { status: 'restricted' } });
      if (typeof invalidateUserStatusCache === 'function') {
        invalidateUserStatusCache(trackId);
      }
    }
    if (trackId) {
      await terminateUserSessions(trackId, 'forced', { userId: user._id }).catch(() => {});
    } else if (user.username) {
      await M.LoginSession.updateMany(
        { username: String(user.username).trim().toLowerCase(), active: true },
        { $set: { active: false, logoutAt: now, logoutMethod: 'forced' } }
      ).catch(() => {});
      if (user._id && M.ActiveSession) {
        await M.ActiveSession.deleteMany({ userId: user._id }).catch(() => {});
      }
    }
    if (user._id && M.DeviceSession) {
      await M.DeviceSession.updateMany(
        { userId: user._id, active: true },
        { $set: { active: false, revokedAt: now } }
      ).catch(() => {});
    }
  } catch (err) {
    console.error('[ExportAuth] Failed to restrict/signout user:', err);
  }

  try {
    const logTrackId = await getNextLogTrackId();
    await logAction(
      user._id || 'system',
      user.fullName || user.name || user.username || 'User',
      user.role || 'teacher',
      'EXPORT_ACCESS_DENIED_RESTRICTED',
      { reason, logTrackId, ...meta },
      'security',
      'critical',
      req.ip,
      user.sessionId || null,
      {
        module: 'export',
        subType: 'security_restrict',
        logTrackId,
        targetTrackId: trackId,
        targetUsername: user.username || '',
        targetName: user.fullName || user.name || user.username || 'User',
        targetRole: user.role || 'teacher',
        previousStatus: 'active',
        newStatus: 'restricted',
        reason,
        ...meta
      }
    );
  } catch (_) {}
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
    const err = new Error('Students are not permitted to request exports.');
    err.status = 403;
    throw err;
  }

  const reportType = String(body.reportType || 'report').trim();
  const format = String(body.format || 'csv').toLowerCase();
  const sourcePortal = String(body.sourcePortal || 'export').trim();
  const sourcePage = String(body.sourcePage || '').trim();
  const filters = (body.filters && typeof body.filters === 'object') ? body.filters : {};
  const dateRange = (body.dateRange && typeof body.dateRange === 'object') ? body.dateRange : {};

  const trackId = await nextUnifiedExportTrackId();
  const code = generate8CharCode();
  const codeHash = hashAccessCode(code);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

  const userName = String(user.fullName || user.name || user.username || 'User').trim().slice(0, 120);
  const normRole = user.role === 'admin' ? 'admin' : 'teacher';
  const ttExporterRole = isSudoAdmin(user)
    ? 'sudo'
    : (isControllerOrPrincipal(user, req)
      ? (user.role === 'controller' || user.isController ? 'controller' : 'principal')
      : (isHodUser(user) || user.isHod || user.isSecondaryHod
        ? 'hod'
        : (isTtcUser(user, req)
          ? 'coordinator'
          : (isAdminUser(user) ? 'admin' : String(user.role || 'teacher')))));
  const safeFilters = {
    departmentId: String(filters.departmentId || '').trim().slice(0, 120),
    deptId: String(filters.deptId || '').trim().slice(0, 120),
    classId: String(filters.classId || '').trim().slice(0, 120),
    subjectId: String(filters.subjectId || '').trim().slice(0, 120),
    year: String(filters.year || '').trim().slice(0, 32),
    section: String(filters.section || '').trim().slice(0, 180),
    semester: String(filters.semester || '').trim().slice(0, 32),
    batch: String(filters.batch || '').trim().slice(0, 120)
  };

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
        to: String(dateRange.end || dateRange.to || '').trim().slice(0, 64)
      },
      options: {
        threshold: body.threshold || 75,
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

function escapeCsvCell(val) {
  if (val === null || val === undefined) return '""';
  let str = String(val).replace(/"/g, '""');
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  return `"${str}"`;
}

async function buildArtifactBuffer(draft) {
  const snap = draft.payloadSnapshot;
  const format = String(draft.format || 'csv').toLowerCase();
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

  // Default: CSV
  const csvLines = [headers.map(escapeCsvCell).join(',')].concat(
    rows.map(r => (Array.isArray(r) ? r : Object.values(r)).map(escapeCsvCell).join(','))
  );
  const buffer = Buffer.from(csvLines.join('\r\n'), 'utf8');
  return { buffer, fileName: `${baseTitle}_${draft.exportTrackId}.csv`, mimeType: 'text/csv; charset=utf-8', recordCount: rows.length };
}

async function authorizeAndPrepareExport(req, { trackId, code }) {
  if (isStudentUser(req.user)) {
    await restrictAndSignOutUser(req, 'Student attempted export authorization', { trackId });
    return { allowed: false, restricted: true, forceLogout: true, reason: 'Students are not permitted to export data.' };
  }

  const draft = await M.ExportHistory.findOne({ exportTrackId: String(trackId || '').trim() });
  if (!draft) {
    await restrictAndSignOutUser(req, 'Invalid export Track ID presented', { trackId });
    return { allowed: false, restricted: true, forceLogout: true, reason: 'Invalid export request.' };
  }

  const ownerMatch = String(draft.userId) === String(req.user._id);
  const grant = draft.accessGrant || {};
  const providedHash = hashAccessCode(code);
  const codeMatch = Boolean(grant.codeHash && timingSafeHexEqual(providedHash, grant.codeHash));

  if (!ownerMatch || !codeMatch || grant.usedAt) {
    await M.ExportHistory.updateOne(
      { _id: draft._id },
      { $set: { status: 'denied', 'accessGrant.deniedReason': 'Invalid, reused, or mismatched one-time access code' } }
    );
    await restrictAndSignOutUser(req, 'Tampered or reused export access code', { trackId });
    return { allowed: false, restricted: true, forceLogout: true, reason: 'Invalid or already-used export access code.' };
  }

  if (grant.expiresAt && new Date(grant.expiresAt) < new Date()) {
    await M.ExportHistory.updateOne(
      { _id: draft._id },
      { $set: { status: 'failed', 'accessGrant.deniedReason': 'One-time access code expired' } }
    );
    return { allowed: false, restricted: false, forceLogout: false, expired: true, reason: 'One-time access code expired. Please click Export again.' };
  }

  // Consume one-time code atomically
  await M.ExportHistory.updateOne(
    { _id: draft._id },
    { $set: { 'accessGrant.usedAt': new Date(), status: 'processing' } }
  );

  // Check role + pageRights + scope access
  const accessCheck = hasExportDownloadAccess(req, {
    reportType: draft.reportType,
    sourcePortal: draft.sourcePortal,
    filters: draft.config?.filters || {}
  });

  if (!accessCheck.allowed) {
    await M.ExportHistory.updateOne(
      { _id: draft._id },
      { $set: { status: 'denied', 'accessGrant.deniedReason': accessCheck.reason } }
    );
    await restrictAndSignOutUser(req, accessCheck.reason, { trackId, reportType: draft.reportType });
    return { allowed: false, restricted: true, forceLogout: true, reason: accessCheck.reason };
  }

  // Client-rendered timetable exports: return authorized payload so /export/authorize
  // builds the Excel/PDF directly with the real unique TR-EXP-xxxxxx Track ID.
  if (draft.payloadSnapshot && (draft.payloadSnapshot.clientRender === 'timetable' || draft.payloadSnapshot.clientRender === 'timetable-bulk')) {
    const ext = draft.format === 'pdf' ? 'pdf' : 'xlsx';
    const rawBase = String(draft.payloadSnapshot.filename || draft.reportType || 'Timetable').replace(/[^A-Za-z0-9._-]+/g, '_');
    const suggestedName = rawBase.includes(draft.exportTrackId) ? `${rawBase}.${ext}` : `${rawBase}_${draft.exportTrackId}.${ext}`;
    return {
      allowed: true,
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
  const artifact = await buildArtifactBuffer(draft);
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
      subject: `Muster Export Ready (${draft.exportTrackId}) · ${draft.reportType}`,
      text: `Your authorized export (${draft.exportTrackId}) is attached.\nReport: ${draft.reportType}\nDate: ${today}`,
      html: `<p>Your authorized Muster export is attached.</p><ul><li><b>Track ID:</b> ${draft.exportTrackId}</li><li><b>Report:</b> ${draft.reportType}</li><li><b>Format:</b> ${String(draft.format).toUpperCase()}</li></ul>`,
      force: true,
      attachments: [{
        filename: artifact.fileName,
        content: artifact.buffer,
        mimeType: artifact.mimeType
      }]
    }).catch(() => ({ sent: false }));
    emailed = Boolean(mailRes && mailRes.sent);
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

  const buffer = Buffer.from(String(base64 || ''), 'base64');
  if (!buffer.length) {
    return { ok: false, status: 400, error: 'Empty export payload.' };
  }

  const ext = draft.format === 'pdf' ? 'pdf' : 'xlsx';
  const finalName = String(fileName || `${draft.exportTrackId}.${ext}`).replace(/[\/\\:*?"<>|\r\n]+/g, '_').slice(0, 180);
  const finalMime = String(mimeType || (ext === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));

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
      subject: `Muster Export Ready (${draft.exportTrackId}) · ${draft.reportType}`,
      text: `Your authorized export (${draft.exportTrackId}) is attached.
Report: ${draft.reportType}
Date: ${today}`,
      html: `<p>Your authorized Muster export is attached.</p><ul><li><b>Track ID:</b> ${draft.exportTrackId}</li><li><b>Report:</b> ${draft.reportType}</li><li><b>Format:</b> ${String(draft.format).toUpperCase()}</li></ul>`,
      force: true,
      attachments: [{
        filename: finalName,
        content: buffer,
        mimeType: finalMime
      }]
    }).catch(() => ({ sent: false }));
    emailed = Boolean(mailRes && mailRes.sent);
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
  generate8CharCode,
  hasExportDownloadAccess,
  restrictAndSignOutUser,
  createExportDraft,
  authorizeAndPrepareExport,
  cacheClientRenderedExport,
  getCachedArtifactPath
};
