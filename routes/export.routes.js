const express = require('express');
const fs = require('fs');
const path = require('path');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const mongoose = require('mongoose');
const M = require('../models');
const { authMiddleware, requirePage, assertInScope, scopeFilter } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/export.schema');
const { controllerAuth } = require('../middleware/hodAuth');
const { isSudo, isSudoAdmin } = require('../utils/access');
const { sanitizeToString, sanitizeToObjectId } = require('../utils/sanitizeQuery');
const { getSetting } = require('../utils/settingsCache');
const { criticalDeleteLimiter } = require('../utils/rateLimiters');
const { computeStudentAttendance } = require('../utils/attendanceCalculator');
const { percentageOf } = require('../services/students/attendance');
const { logAction } = require('../utils/logAction');
const { todayInInstitutionTz, getStartOfInstitutionDaySync } = require('../utils/institutionTime');
const { checkModuleGuard, checkExportPortalGuard } = require('../middleware/portalGuard');
const {
  createExportDraft,
  authorizeAndPrepareExport,
  cacheClientRenderedExport,
  getCachedArtifactPath,
  hasExportDownloadAccess
} = require('../services/exportAuthorizationService');
const {
  isV38ReportType,
  buildExportArtifact,
  estimateExportPreview
} = require('../services/export');

router.use(authMiddleware, checkExportPortalGuard, checkModuleGuard('modelExportSheet', 'Export Sheet'));

// Strictly forbid student accounts from exporting or downloading any documents
router.use((req, res, next) => {
  if (req.user && (req.user.role === 'student' || req.user.kind === 'student')) {
    return res.status(403).json({
      error: 'Export access is not permitted for student accounts.',
      details: 'NO_STUDENT_EXPORT'
    });
  }
  return next();
});


// Helper to escape CSV fields and neutralize formula injection (CWE-1236)
function escapeCsv(val) {
  if (val === null || val === undefined) return '""';
  let str = String(val).replace(/"/g, '""');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str}"`;
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Helper to get next export track ID
async function getNextExportTrackId() {
  const counter = await M.Counter.findByIdAndUpdate(
    'exportId',
    { $inc: { seq: 1 } },
    { returnDocument: 'after', upsert: true }
  );
  return `TR-EXP-${String(counter.seq).padStart(6, '0')}`;
}

// Helper to determine user export permissions strictly from pageRights ("export" or "*")
function getExportPermissions(reqOrUser) {
  const req = (reqOrUser && reqOrUser.user) ? reqOrUser : null;
  const user = req ? req.user : reqOrUser;
  const perms = {
    canExportAll: false,
    canExportDepartment: false,
    canExportOwnClasses: false,
    canExportOwnData: false,
    departmentId: null,
    classIds: []
  };

  if (!user || user.role === 'student' || user.kind === 'student') return perms;

  const check = hasExportDownloadAccess(req || { user }, { reportType: 'export', sourcePortal: 'export', filters: {} });
  if (!check || !check.allowed) return perms;

  if (check.scope === 'institution') {
    perms.canExportAll = true;
    return perms;
  }
  if (check.scope === 'department') {
    perms.canExportDepartment = true;
    perms.departmentId = check.deptId || user.deptId || null;
    return perms;
  }
  perms.canExportOwnClasses = true;
  perms.classIds = Array.isArray(user.classesAdvising) ? user.classesAdvising : [];
  return perms;
}

// GET /api/export/dashboard - Dashboard stats and recent exports
router.get('/dashboard', authMiddleware, validate(S['GET /dashboard']), asyncHandler(async (req, res, next) => {
  try {
    const userId = req.user._id;
    const role = req.user.role;

    // Get recent exports
    const recentExports = await M.ExportHistory
      .find({ userId, status: 'completed' })
      .sort({ generatedAt: -1 })
      .limit(10)
      .select('exportTrackId reportType format generatedAt recordCount fileSize')
      .lean();

    // Get stats
    const todayStr = await todayInInstitutionTz();
    const thisMonth = getStartOfInstitutionDaySync(todayStr.slice(0, 7) + '-01');
    // normalized to institution first-of-month
    // exact start of current month in institution timezone

    const statsThisMonth = await M.ExportHistory.countDocuments({
      userId,
      generatedAt: { $gte: thisMonth }
    });

    // Get popular report types
    const popularReports = await M.ExportHistory.aggregate([
      { $match: { userId, status: 'completed' } },
      { $group: { _id: '$reportType', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 5 }
    ]);

    const [templatesCount, totalExports] = await Promise.all([
      M.ExportTemplate.countDocuments({ userId }),
      M.ExportHistory.countDocuments({ userId })
    ]);

    res.json({
      ok: true,
      data: {
        stats: {
          exportsThisMonth: statsThisMonth,
          totalExports,
          templatesCount,
          popularReportType: popularReports[0]?._id || ''
        },
        recentExports,
        popularReports: popularReports.map(r => ({ type: r._id, count: r.count }))
      }
    });
  } catch (err) {
    console.error('Export dashboard error:', err);
    return next(err);
  }
}));

// GET /api/export/templates - List saved templates
router.get('/templates', authMiddleware, validate(S['GET /templates']), asyncHandler(async (req, res, next) => {
  try {
    const templates = await M.ExportTemplate
      .find({ userId: req.user._id })
      .sort({ lastUsed: -1 })
      .lean();

    res.json({ ok: true, data: { templates } });
  } catch (err) {
    console.error('Export templates list error:', err);
    return next(err);
  }
}));

// POST /api/export/templates - Save template
router.post('/templates', authMiddleware, validate(S['POST /templates']), asyncHandler(async (req, res, next) => {
  try {
    const { templateName, reportType, config } = req.body;

    if (!templateName || !reportType || !config) {
      return res.status(400).json({ error: 'Template name, report type, and config are required' });
    }

    const template = await M.ExportTemplate.findOneAndUpdate(
      { userId: req.user._id, templateName: String(templateName).trim() },
      {
        userId: req.user._id,
        userModel: req.user.role === 'student' ? 'Student' : 'Teacher',
        role: req.user.role,
        templateName: String(templateName).trim(),
        reportType: String(reportType).trim(),
        config,
        lastUsed: new Date(),
        $inc: { useCount: 1 }
      },
      { upsert: true, returnDocument: 'after' }
    );

    await logAction(
      req.user._id,
      req.user.userName || req.user.fullName,
      req.user.role,
      'Save Export Template',
      { templateName, reportType },
      'export',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'Export', subType: 'Template' }
    );

    res.json({ ok: true, message: 'Template saved successfully', data: { template } });
  } catch (err) {
    console.error('Export template save error:', err);
    return next(err);
  }
}));

// DELETE /api/export/templates/:id - Delete template
router.delete('/templates/:id', authMiddleware, validate(S['DELETE /templates/:id']), criticalDeleteLimiter, asyncHandler(async (req, res, next) => {
  try {
    const templateId = sanitizeToObjectId(req.params.id);
    if (!templateId) {
      return res.status(400).json({ error: 'Invalid template ID' });
    }

    const template = await M.ExportTemplate.findOneAndDelete({
      _id: templateId,
      userId: req.user._id
    });

    if (!template) {
      return res.status(404).json({ error: 'Template not found' });
    }

    await logAction(
      req.user._id,
      req.user.userName || req.user.fullName,
      req.user.role,
      'Delete Export Template',
      { templateName: template.templateName, reportType: template.reportType },
      'export',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'Export', subType: 'Template' }
    );

    res.json({ ok: true, message: 'Template deleted successfully' });
  } catch (err) {
    console.error('Export template delete error:', err);
    return next(err);
  }
}));

// GET /api/export/history - Export history with pagination
router.get('/history', authMiddleware, validate(S['GET /history']), requirePage('export', 'view', { tab: 'history' }), asyncHandler(async (req, res, next) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));

    const filter = { userId: req.user._id };
    const cleanType = req.query.reportType ? sanitizeToString(req.query.reportType) : '';
    const cleanFmt = req.query.format ? sanitizeToString(req.query.format) : '';
    const cleanStatus = req.query.status ? sanitizeToString(req.query.status) : '';
    if (cleanType && cleanType !== 'all') filter.reportType = cleanType;
    if (cleanFmt && cleanFmt !== 'all') filter.format = cleanFmt;
    if (cleanStatus && cleanStatus !== 'all') filter.status = cleanStatus;

    const total = await M.ExportHistory.countDocuments(filter);
    const history = await M.ExportHistory
      .find(filter)
      .sort({ generatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    res.json({
      ok: true,
      data: {
        history,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      }
    });
  } catch (err) {
    console.error('Export history error:', err);
    return next(err);
  }
}));

// POST /api/export/preview - Preview export counts
router.post('/preview', authMiddleware, validate(S['POST /preview']), asyncHandler(async (req, res, next) => {
  try {
    const { reportType, config } = req.body;

    if (!reportType || !config) {
      return res.status(400).json({ error: 'Report type and config are required' });
    }

    const perms = getExportPermissions(req);
    let preview = {
      reportType,
      estimatedRecords: 0,
      dateRange: config.dateRange || {},
      filters: config.filters || {}
    };

    // Department scope enforcement (unify departmentId and deptId; L10)
    const reqDeptIdPreview = config.filters && (config.filters.departmentId || config.filters.deptId);
    if (reqDeptIdPreview) {
      if (!assertInScope(req, reqDeptIdPreview, 'export')) {
        return res.status(403).json({ error: 'Forbidden: department outside allowed scope' });
      }
      if (!config.filters.departmentId) config.filters.departmentId = reqDeptIdPreview;
    } else if (!perms.canExportAll && perms.departmentId) {
      if (!config.filters) config.filters = {};
      config.filters.departmentId = perms.departmentId;
      config.filters.deptId = perms.departmentId;
    }

    // Estimate record count using real v3.8 models
    const v38Preview = await estimateExportPreview(reportType, config, req);
    preview = { ...preview, ...v38Preview };

    res.json({ ok: true, data: { preview } });
  } catch (err) {
    console.error('Export preview error:', err);
    return next(err);
  }
}));

// POST /api/export/student/complete - Complete student report
router.post('/student/complete', authMiddleware, validate(S['POST /student/complete']), asyncHandler(async (req, res, next) => {
  try {
    const { studentId, dateRange, format } = req.body;

    if (!studentId) {
      return res.status(400).json({ error: 'Student ID is required' });
    }

    const perms = getExportPermissions(req);

    // Permission check
    if (!perms.canExportAll && req.user.role === 'student' && String(req.user._id) !== studentId) {
      return res.status(403).json({ error: 'You can only export your own data' });
    }

    const student = await M.Student.findById(sanitizeToObjectId(studentId)).lean();
    if (!student) {
      return res.status(404).json({ error: 'Student not found' });
    }

    if (!perms.canExportAll && student.deptId && !assertInScope(req, student.deptId, 'export')) {
      return res.status(403).json({ error: 'Forbidden: student outside department scope' });
    }

    // Create export history record
    const exportTrackId = await getNextExportTrackId();
    const historyRecord = await M.ExportHistory.create({
      exportTrackId,
      userId: req.user._id,
      userModel: req.user.role === 'student' ? 'Student' : 'Teacher',
      userName: req.user.userName || req.user.fullName,
      role: req.user.role,
      reportType: 'student-complete',
      config: { studentId, dateRange, format: 'pdf' },
      format: 'pdf',
      status: 'pending',
      generatedAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    });

    // Log the export
    await logAction(
      req.user._id,
      req.user.userName || req.user.fullName,
      req.user.role,
      'Export Student Complete Report',
      { studentId, studentName: student.fullName, format },
      'export',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'export', subType: 'export', reportType: 'Student Report', filters: { studentId }, rowCount: 1 }
    );

    await M.ExportHistory.findByIdAndUpdate(historyRecord._id, {
      status: 'completed',
      recordCount: 1,
      fileSize: 0
    });

    res.json({
      ok: true,
      message: 'Export generated successfully',
      data: {
        exportTrackId,
        downloadUrl: `/api/export/download/${exportTrackId}`,
        format: format || 'pdf'
      }
    });
  } catch (err) {
    console.error('Student complete export error:', err);
    return next(err);
  }
}));

// POST /api/export/class/defaulters - Low attendance report
router.post('/class/defaulters', authMiddleware, validate(S['POST /class/defaulters']), asyncHandler(async (req, res, next) => {
  try {
    let { threshold, filters, format } = req.body;

    const perms = getExportPermissions(req);

    if (!perms.canExportAll && !perms.canExportDepartment && !perms.canExportOwnClasses) {
      return res.status(403).json({ error: 'Insufficient permissions to export class reports' });
    }

    const reqDeptIdDef = filters && (filters.departmentId || filters.deptId);
    if (reqDeptIdDef) {
      if (!assertInScope(req, reqDeptIdDef, 'export')) {
        return res.status(403).json({ error: 'Forbidden: department outside allowed scope' });
      }
      if (!filters.departmentId) filters.departmentId = reqDeptIdDef;
    } else if (!perms.canExportAll) {
      if (perms.departmentId) {
        if (!filters) filters = {};
        filters.departmentId = perms.departmentId;
        filters.deptId = perms.departmentId;
      } else {
        return res.status(403).json({ error: 'Forbidden: department or class scope required for defaulter export' });
      }
    }

    const thresholdValue = threshold || 75;

    // Build filter
    const filter = {};
    if (filters) {
      const fDept = filters.departmentId || filters.deptId;
      if (fDept) filter.deptId = sanitizeToString(fDept);
      if (filters.year) filter.year = parseInt(filters.year, 10);
      if (filters.section) filter.section = sanitizeToString(filters.section);
    }

    // Get students with low attendance (bounded to prevent DoS)
    const students = await M.Student.find(filter)
      .select('fullName registerNo attendancePercentage deptId year section classId trackId')
      .limit(5000)
      .lean();

    // Ensure attendance percentage is accurately populated
    for (const s of students) {
      if (s.attendancePercentage === undefined || s.attendancePercentage === null) {
        const stats = await computeStudentAttendance(s.trackId || String(s._id), s.classId);
        s.attendancePercentage = stats ? stats.overallPercentage : 100;
      }
    }

    const defaulters = students.filter(s => (s.attendancePercentage ?? 100) < thresholdValue);


    // Create export history record
    const exportTrackId = await getNextExportTrackId();
    await M.ExportHistory.create({
      exportTrackId,
      userId: req.user._id,
      userModel: req.user.role === 'student' ? 'Student' : 'Teacher',
      userName: req.user.userName || req.user.fullName,
      role: req.user.role,
      reportType: 'class-defaulters',
      config: { threshold: thresholdValue, filters, format },
      format: format || 'excel',
      status: 'completed',
      recordCount: defaulters.length,
      fileSize: 0,
      generatedAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    });

    await logAction(
      req.user._id,
      req.user.userName || req.user.fullName,
      req.user.role,
      'Export Defaulters Report',
      { threshold: thresholdValue, count: defaulters.length, filters },
      'export',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'export', subType: 'export', reportType: 'Defaulters Report', filters, rowCount: defaulters.length }
    );

    res.json({
      ok: true,
      message: 'Export generated successfully',
      data: {
        exportTrackId,
        downloadUrl: `/api/export/download/${exportTrackId}`,
        recordCount: defaulters.length,
        format: format || 'excel'
      }
    });
  } catch (err) {
    console.error('Defaulters export error:', err);
    return next(err);
  }
}));

// POST /api/export/generate - Universal export generator endpoint
router.post('/generate', authMiddleware, validate(S['POST /generate']), asyncHandler(async (req, res, next) => {
  try {
    let { reportType, format, dateRange, filters, options, studentId, teacherId, threshold } = req.body;
    if (String(format || '').toLowerCase() === 'csv') format = 'xlsx';
    if (!reportType) {
      return res.status(400).json({ error: 'Report type is required' });
    }

    const perms = getExportPermissions(req);
    if (!perms.canExportAll && !perms.canExportDepartment && !perms.canExportOwnClasses && !perms.canExportOwnData) {
      return res.status(403).json({ error: 'Insufficient permissions for export' });
    }

    // Department scope enforcement (unify departmentId and deptId; L10)
    const reqDeptIdGen = filters && (filters.departmentId || filters.deptId);
    if (reqDeptIdGen) {
      if (!assertInScope(req, reqDeptIdGen, 'export')) {
        return res.status(403).json({ error: 'Forbidden: department outside allowed scope' });
      }
      if (!filters.departmentId) filters.departmentId = reqDeptIdGen;
      if (!filters.deptId) filters.deptId = reqDeptIdGen;
    } else if (!perms.canExportAll && perms.departmentId) {
      if (!filters) filters = {};
      filters.departmentId = perms.departmentId;
      filters.deptId = perms.departmentId;
    }

    const reqScope = req.query.scope || req.headers['x-export-scope'] || req.body.scope;
    if (reqScope === 'timetable') {
      const allowedTTTypes = ['timetable', 'schedule', 'class', 'teacher'];
      const isAllowed = allowedTTTypes.some(t => String(reportType).toLowerCase().includes(t));
      if (!isAllowed) {
        return res.status(403).json({ error: 'Access denied: Timetable export scope is restricted to timetable and schedule reports.' });
      }
    }

    // Build query filter
    const query = {};
    if (filters) {
      const fDept = filters.departmentId || filters.deptId;
      if (fDept) query.deptId = sanitizeToString(fDept);
      if (filters.year) query.year = parseInt(filters.year, 10);
      if (filters.section) query.section = sanitizeToString(filters.section);
    }
    if (studentId) query._id = sanitizeToObjectId(studentId);

    let count = 0;
    if (reportType.includes('student')) {
      count = await M.Student.countDocuments(query);
    } else if (reportType.includes('class') || reportType.includes('attendance')) {
      count = await M.ClassAttendance.countDocuments({});
      if (count === 0) count = await M.Student.countDocuments(query);
    } else if (reportType.includes('subject')) {
      count = await M.Subject.countDocuments({});
    } else if (reportType.includes('teacher')) {
      count = await M.Teacher.countDocuments({});
    } else {
      count = await M.Student.countDocuments(query);
    }
    if (count === 0) count = 1;

    const exportTrackId = await getNextExportTrackId();
    await M.ExportHistory.create({
      exportTrackId,
      userId: req.user._id,
      userModel: req.user.role === 'student' ? 'Student' : 'Teacher',
      userName: req.user.userName || req.user.fullName || req.user.name || 'User',
      role: req.user.role,
      reportType,
      config: {
        filters: filters || {},
        dateRange: dateRange || {},
        options: { ...(options || {}), studentId: studentId || options?.studentId || '', teacherId: teacherId || options?.teacherId || '', threshold: Number(threshold ?? options?.threshold ?? 75) || 75 }
      },
      format: format || 'pdf',
      status: 'completed',
      recordCount: count,
      fileSize: Math.max(1024, count * 128),
      generatedAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    });

    await logAction(
      req.user._id,
      req.user.userName || req.user.fullName || req.user.name,
      req.user.role,
      'Generate Export Report',
      { reportType, format: format || 'pdf', exportTrackId, count },
      'export',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'export', subType: 'export', reportType, filters: { reportType, format }, rowCount: count }
    );

    res.json({
      ok: true,
      message: 'Export generated successfully',
      data: {
        exportTrackId,
        downloadUrl: `/api/export/download/${exportTrackId}`,
        format: format || 'pdf',
        recordCount: count
      }
    });
  } catch (err) {
    console.error('Universal export generate error:', err);
    return next(err);
  }
}));

// POST /api/export/request - Create an authorized draft export with unique trackId + 8-char access code
router.post('/request', validate(S['POST /request']), asyncHandler(async (req, res) => {
  const result = await createExportDraft(req, req.body);
  return res.json({
    ok: true,
    message: 'Export request registered',
    data: result
  });
}));

// POST /api/export/authorize-download - Atomically verify 8-char code & access, prepare artifact, email, or restrict
router.post('/authorize-download', validate(S['POST /authorize-download']), asyncHandler(async (req, res) => {
  const result = await authorizeAndPrepareExport(req, req.body);
  if (!result.allowed) {
    if (result.forceLogout) {
      res.clearCookie('eams_refresh', { path: '/api/auth/refresh' });
      res.clearCookie('token');
      res.clearCookie('eams_token');
    }
    return res.status(result.expired ? 410 : 403).json({
      error: result.reason || 'Unauthorized export attempt. Account restricted.',
      details: {
        restricted: !!result.restricted,
        forceLogout: !!result.forceLogout,
        expired: !!result.expired,
        trackId: result.trackId || req.body?.trackId
      }
    });
  }
  return res.json({
    ok: true,
    message: 'Export authorized and prepared',
    data: result
  });
}));

// POST /api/export/cache/:trackId - Finalize & email client-rendered export stamped with real TR-EXP-xxxxxx
router.post('/cache/:trackId', authMiddleware, validate(S['POST /cache/:trackId']), asyncHandler(async (req, res) => {
  const result = await cacheClientRenderedExport(req, {
    trackId: req.params.trackId,
    base64: req.body.base64,
    fileName: req.body.fileName,
    mimeType: req.body.mimeType,
    recordCount: req.body.recordCount
  });
  if (!result.ok) {
    return res.status(result.status || 400).json({ error: result.error || 'Could not cache export.' });
  }
  return res.json({ ok: true, message: 'Export finalized and cached', data: result });
}));

// GET /api/export/all-faculty-matrix - Returns all faculty timetable matrices (single-tab sheet & PDF API)
router.get('/all-faculty-matrix', authMiddleware, validate(S['GET /all-faculty-matrix']), asyncHandler(async (req, res) => {
  const perms = getExportPermissions(req);
  const canViewAllDepts = isSudo(req.user) || isSudoAdmin(req.user) || req.user?.role === 'principal' || req.user?.isPrincipal === true || perms.canExportAll;
  if (!perms.canExportAll && !perms.canExportDepartment && !perms.canExportOwnClasses && !canViewAllDepts) {
    return res.status(403).json({ error: 'Insufficient permissions to view faculty matrix export' });
  }
  const rawDept = String(req.query.deptId || '').trim();
  const env = (req.query.env === 'development' && (canViewAllDepts || req.user?.isTimeTableCoordinator || req.user?.isHod)) ? 'development' : 'production';
  const isAllDepts = !rawDept || rawDept === 'all' || rawDept === '__all__';

  if (!canViewAllDepts) {
    if (!req.user?.deptId) {
      return res.status(403).json({ error: 'Department scope required for faculty matrix export' });
    }
    if (!isAllDepts && mongoose.isValidObjectId(rawDept) && String(rawDept) !== String(req.user.deptId)) {
      return res.status(403).json({ error: 'Forbidden: department outside allowed scope' });
    }
  }

  const deptFilter = {};
  if (!canViewAllDepts) {
    deptFilter._id = req.user.deptId;
  } else if (!isAllDepts) {
    if (mongoose.isValidObjectId(rawDept)) {
      deptFilter._id = sanitizeToObjectId(rawDept);
    } else {
      deptFilter.$or = [{ name: rawDept }, { code: rawDept }, { shortName: rawDept }];
    }
  }
  const departments = await M.Department.find(deptFilter).select('_id name code shortName hodName').lean();
  const deptById = new Map(departments.map(d => [String(d._id), d]));

  const teacherFilter = { isActive: { $ne: false } };
  const scopedDeptIds = departments.map(d => d._id);
  if (!canViewAllDepts || (!isAllDepts && scopedDeptIds.length)) {
    teacherFilter.deptId = { $in: scopedDeptIds };
  }

  const classFilter = (!canViewAllDepts || !isAllDepts) ? { deptId: { $in: scopedDeptIds } } : {};
  const [teachers, classes] = await Promise.all([
    M.Teacher.find(teacherFilter).select('_id fullName name email designation deptId department maxHoursPerWeek').sort({ fullName: 1, name: 1 }).lean(),
    M.Class.find(classFilter).select('_id name deptId year section').lean()
  ]);
  const sectionFilter = (!canViewAllDepts || !isAllDepts) ? { classId: { $in: classes.map(c => c._id) } } : {};
  const sectionDocs = await M.SectionTimetable.find(sectionFilter).select('classId className slots draftSlots').lean();

  const classById = new Map(classes.map(c => [String(c._id), c]));
  const flatSlots = [];
  sectionDocs.forEach(doc => {
    const slotMap = (env === 'development' && doc.draftSlots && Object.keys(doc.draftSlots).length)
      ? doc.draftSlots
      : (doc.slots || {});
    const cls = classById.get(String(doc.classId || ''));
    const secName = doc.className || (cls && cls.name) || '';
    Object.keys(slotMap).forEach(key => {
      const s = slotMap[key];
      if (!s || s.isSpanContinuation || Number(s.spanIndex) > 0) return;
      flatSlots.push({
        day: s.day || key.split('_')[0],
        period: s.period ? `P${s.period}` : (key.split('_')[1] || 'P1'),
        duration: s.span || s.duration || 1,
        subject: s.subject || s.subjectName || '',
        subjectCode: s.subjectCode || s.code || '',
        teacher: s.teacher || s.teacherName || '',
        teacherId: s.teacherId ? String(s.teacherId) : '',
        room: s.room || '',
        section: secName,
        type: (s.isLab || s.kind === 'lab' || s.type === 'Lab') ? 'Lab' : 'Theory'
      });
    });
  });

  const facultyMatrices = teachers.map(t => {
    const tId = String(t._id);
    const fullName = String(t.fullName || t.name || '').trim();
    const lowerName = fullName.toLowerCase();
    const dDoc = deptById.get(String(t.deptId || ''));
    const matched = flatSlots.filter(sl =>
      (sl.teacherId && sl.teacherId === tId) ||
      (sl.teacher && sl.teacher.trim().toLowerCase() === lowerName)
    );
    const totalHours = matched.reduce((acc, sl) => acc + Number(sl.duration || 1), 0);
    const theoryHours = matched.filter(sl => sl.type !== 'Lab').reduce((acc, sl) => acc + Number(sl.duration || 1), 0);
    const labHours = matched.filter(sl => sl.type === 'Lab').reduce((acc, sl) => acc + Number(sl.duration || 1), 0);
    return {
      teacherId: tId,
      name: fullName,
      designation: t.designation || 'Faculty',
      department: (dDoc && dDoc.name) || t.department || '',
      deptCode: (dDoc && (dDoc.code || dDoc.shortName)) || '',
      maxHours: Number(t.maxHoursPerWeek) || 24,
      totalHours,
      theoryHours,
      labHours,
      slots: matched
    };
  });

  return res.json({
    ok: true,
    data: {
      env,
      department: !isAllDepts && departments[0] ? departments[0].name : 'All Departments',
      totalFaculty: facultyMatrices.length,
      generatedAt: new Date().toISOString(),
      facultyMatrices
    }
  });
}));

// GET /api/export/download/:trackId - Download generated export document
router.get('/download/:trackId', authMiddleware, validate(S['GET /download/:trackId']), asyncHandler(async (req, res, next) => {
  try {
    const trackId = req.params.trackId;
    const history = await M.ExportHistory.findOne({
      $or: [
        { exportTrackId: trackId },
        { _id: mongoose.isValidObjectId(trackId) ? trackId : undefined }
      ].filter(Boolean)
    }).lean();

    if (!history) {
      return res.status(404).json({ error: 'Export record not found or expired' });
    }

    const isOwner = history.userId && String(history.userId) === String(req.user._id);
    const isPrivileged = isSudoAdmin(req.user) || req.user.role === 'principal' || req.user.isPrincipal || req.user.role === 'controller' || req.user.isController;
    if (!isOwner && !isPrivileged) {
      return res.status(403).json({ error: 'Access denied: You do not have permission to download this export file' });
    }
    const authCheck = hasExportDownloadAccess(req, {
      reportType: history.reportType,
      sourcePortal: history.sourcePortal || 'export',
      filters: history.config?.filters || {}
    });
    if (!authCheck.allowed) {
      return res.status(403).json({ error: authCheck.reason || 'Access denied: Missing export/download permission' });
    }

    // Update downloaded timestamp
    await M.ExportHistory.findByIdAndUpdate(history._id, { downloadedAt: new Date() });

    const cachedPath = getCachedArtifactPath(history);
    if (cachedPath && fs.existsSync(cachedPath)) {
      const safeName = String(history.fileName || `${history.exportTrackId || 'export'}.${history.format || 'bin'}`).replace(/["\r\n]/g, '_');
      res.setHeader('Content-Type', history.mimeType || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      return res.sendFile(path.resolve(cachedPath));
    }

    const rawFmt = (history.format || 'xlsx').toLowerCase();
    const format = rawFmt === 'csv' ? 'xlsx' : rawFmt;

    // Delegate all 24 v3.8 Export Center reports to the unified v3.8 engine (with Track ID + Muster logo)
    if (isV38ReportType(history.reportType)) {
      const artifact = await buildExportArtifact({ ...history, format }, req);
      if (artifact && artifact.buffer) {
        const safeArtifactName = String(artifact.fileName || `${history.exportTrackId}.${format}`).replace(/["\r\n\\/]/g, '_');
        res.setHeader('Content-Type', artifact.mimeType);
        res.setHeader('Content-Disposition', `attachment; filename="${safeArtifactName}"`);
        return res.send(artifact.buffer);
      }
    }
    const reportType = history.reportType || 'report';
    const timestamp = await todayInInstitutionTz();
    const studentFilter = isPrivileged ? {} : scopeFilter(req);

    const savedConfig = history.config || {};
    const filters = savedConfig.filters || {};
    const dateRange = savedConfig.dateRange || {};
    const threshold = Number(savedConfig.options?.threshold) || 75;

    const effectiveDept = filters.deptId || filters.departmentId;
    if (effectiveDept) studentFilter.deptId = effectiveDept;
    if (filters.classId) studentFilter.classId = filters.classId;
    if (filters.year) studentFilter.year = filters.year;
    if (filters.section) studentFilter.section = filters.section;

    // Resolve institution name dynamically from SystemSettings (never hardcoded)
    let instName = 'Muster Academic Management Portal';
    try {
      const instCfg = await getSetting('institution');
      if (instCfg && instCfg.name) instName = String(instCfg.name).trim();
      else if (instCfg && instCfg.institutionName) instName = String(instCfg.institutionName).trim();
    } catch (_) {}

    // Build unified tabular dataset without the legacy 50-row cap
    let columns = [];
    let rows = [];
    const ROW_LIMIT = 5000;

    if (reportType.includes('defaulter') || reportType.includes('shortage')) {
      columns = ['Register No', 'Student Name', 'Department', 'Year', 'Section', 'Classes Held', 'Attended', 'Attendance %', 'Eligibility'];
      const students = await M.Student.find(studentFilter).limit(ROW_LIMIT).lean();
      const studentTrackIds = students.map(s => s.trackId || String(s._id));
      const attDocs = await M.StudentAttendance.find({ studentTrackId: { $in: studentTrackIds } }).lean();
      const attMap = new Map(attDocs.map(a => [a.studentTrackId, a]));

      students.forEach(s => {
        const track = s.trackId || String(s._id);
        const att = attMap.get(track);
        let totalHeld = 0;
        let totalAttended = 0;
        if (att && Array.isArray(att.records)) {
          totalHeld = att.records.reduce((acc, r) => acc + (r.classesHeld || 0), 0);
          totalAttended = att.records.reduce((acc, r) => acc + (r.classesAttended || 0), 0);
        }
        const pct = att && att.overallPercentage !== undefined
          ? att.overallPercentage
          : (s.attendancePercentage !== undefined ? s.attendancePercentage : (totalHeld > 0 ? Math.round((totalAttended / totalHeld) * 100) : 100));
        if (pct < threshold) {
          rows.push([
            s.registerNo || s.trackId || '',
            s.fullName || '',
            s.deptName || s.department || '',
            s.year || '',
            s.section || '',
            totalHeld,
            totalAttended,
            `${pct}%`,
            'Shortage (Not Eligible)'
          ]);
        }
      });
    } else if (reportType.includes('student')) {
      columns = ['Register No', 'Student Name', 'Department', 'Year', 'Section', 'Classes Held', 'Attended', 'Percentage', 'Status'];
      if (savedConfig.options?.studentId) {
        const sid = savedConfig.options.studentId;
        if (mongoose.isValidObjectId(sid)) studentFilter._id = sid;
        else studentFilter.trackId = sid;
      }
      const students = await M.Student.find(studentFilter).limit(ROW_LIMIT).lean();
      const studentTrackIds = students.map(s => s.trackId || String(s._id));
      const attDocs = await M.StudentAttendance.find({ studentTrackId: { $in: studentTrackIds } }).lean();
      const attMap = new Map(attDocs.map(a => [a.studentTrackId, a]));

      students.forEach(s => {
        const track = s.trackId || String(s._id);
        const att = attMap.get(track);
        let totalHeld = 0;
        let totalAttended = 0;
        if (att && Array.isArray(att.records)) {
          totalHeld = att.records.reduce((acc, r) => acc + (r.classesHeld || 0), 0);
          totalAttended = att.records.reduce((acc, r) => acc + (r.classesAttended || 0), 0);
        }
        const pct = percentageOf(att);
        const status = pct === null ? 'No data' : pct >= threshold ? 'Eligible' : 'Shortage';
        rows.push([
          s.registerNo || s.trackId || '',
          s.fullName || '',
          s.deptName || s.department || '',
          s.year || '',
          s.section || '',
          totalHeld,
          totalAttended,
          pct === null ? '—' : `${pct}%`,
          status
        ]);
      });
    } else {
      columns = ['#', 'Date', 'Class', 'Period', 'Subject', 'Faculty', 'Present', 'Absent', 'Total', 'Attendance %'];
      const attQuery = {};
      if (filters.classId) attQuery.classId = filters.classId;
      else if (studentFilter.deptId) {
        const deptClasses = await M.Class.find({ deptId: studentFilter.deptId }).select('_id trackId classTrackId name').lean();
        const classKeys = [];
        (deptClasses || []).forEach(c => {
          classKeys.push(String(c._id));
          if (c.trackId) classKeys.push(c.trackId);
          if (c.classTrackId) classKeys.push(c.classTrackId);
        });
        attQuery.classId = { $in: classKeys.length ? classKeys : ['__none__'] };
      }
      const startD = dateRange?.startDate || dateRange?.start;
      const endD = dateRange?.endDate || dateRange?.end;
      if (startD && endD) {
        attQuery.date = { $gte: new Date(startD), $lte: new Date(endD) };
      }
      const sessions = await M.ClassAttendance.find(attQuery).sort({ date: -1 }).limit(ROW_LIMIT).lean();
      sessions.forEach((sess, idx) => {
        const dateStr = sess.date ? new Date(sess.date).toISOString().slice(0, 10) : '';
        const p = sess.periods?.[0] || {};
        const total = (sess.records?.length) || (p.records?.length) || 0;
        const pres = (p.records || []).filter(r => r.status === 'P').length;
        const abs = Math.max(0, total - pres);
        const pct = total > 0 ? Math.round((pres / total) * 100) : 0;
        rows.push([
          idx + 1,
          dateStr,
          sess.className || sess.classId || '',
          `P${p.periodNumber || 1}`,
          p.subjectName || '',
          p.markedBy || '',
          pres,
          abs,
          total,
          `${pct}%`
        ]);
      });
    }



    if (format === 'excel' || format === 'xlsx') {
      const ExcelJS = require('exceljs');
      const wb = new ExcelJS.Workbook();
      wb.creator = 'Muster';
      wb.created = new Date();
      const ws = wb.addWorksheet('Report', {
        pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
      });

      const titleRow = ws.addRow([instName]);
      titleRow.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FF14532D' } };
      const metaRow = ws.addRow([`Report: ${String(reportType).toUpperCase()}  |  TrackId: ${history.exportTrackId}  |  Generated: ${timestamp}`]);
      metaRow.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF4B5563' } };
      ws.addRow([]);

      const safeCell = (v) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? ("'" + v) : v);
      const hdrRow = ws.addRow(columns.map(safeCell));
      hdrRow.eachCell(cell => {
        cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14532D' } };
        cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
      });
      hdrRow.height = 22;

      rows.forEach((r, idx) => {
        const row = ws.addRow(Array.isArray(r) ? r.map(safeCell) : r);
        row.hidden = false;
        row.eachCell(cell => {
          cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF111827' } };
          if (idx % 2 === 1) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0FDF4' } };
          }
        });
      });

      ws.columns.forEach((col, i) => {
        col.hidden = false;
        const headerLen = String(columns[i] || '').length;
        const maxData = rows.reduce((m, r) => Math.max(m, String(r[i] == null ? '' : r[i]).length), headerLen);
        col.width = Math.min(34, Math.max(10, maxData + 3));
      });

      const buf = await wb.xlsx.writeBuffer();
      const safeReportSlug = String(reportType || 'report').replace(/[^A-Za-z0-9._-]/g, '_');
      const filename = `Muster_${safeReportSlug}_${history.exportTrackId}_${timestamp}.xlsx`;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(Buffer.from(buf));
    }

    // Real A4 Portrait PDF via PDFKit (fit-to-page)
    const PDFDocument = require('pdfkit');
    const doc = new PDFDocument({ size: 'A4', layout: 'portrait', margin: 36, bufferPages: true });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    const pdfDone = new Promise((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });

    const pageW = doc.page.width - 72;
    doc.fillColor('#14532D').font('Helvetica-Bold').fontSize(14).text(instName, 36, 36, { width: pageW });
    doc.fillColor('#4B5563').font('Helvetica').fontSize(8.5).text(
      `Report: ${String(reportType).toUpperCase()}   •   TrackId: ${history.exportTrackId}   •   Generated: ${timestamp}   •   Records: ${rows.length}`,
      36, 54, { width: pageW }
    );
    doc.moveTo(36, 68).lineTo(36 + pageW, 68).strokeColor('#15803D').lineWidth(1).stroke();

    const colCount = Math.max(1, columns.length);
    const colW = pageW / colCount;
    let y = 78;

    const drawHeader = () => {
      doc.rect(36, y, pageW, 18).fill('#14532D');
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.5);
      columns.forEach((col, i) => {
        doc.text(String(col), 38 + i * colW, y + 5, { width: colW - 4, ellipsis: true, lineBreak: false });
      });
      y += 20;
    };

    drawHeader();
    if (!rows.length) {
      doc.fillColor('#64748B').font('Helvetica').fontSize(9).text('No records found for the selected export filters.', 36, y + 8, { width: pageW, align: 'center' });
    } else {
      rows.forEach((r, idx) => {
        if (y > doc.page.height - 54) {
          doc.addPage({ size: 'A4', layout: 'portrait', margin: 36 });
          y = 36;
          drawHeader();
        }
        if (idx % 2 === 1) {
          doc.rect(36, y - 1, pageW, 16).fill('#F0FDF4');
        }
        doc.fillColor('#111827').font('Helvetica').fontSize(7.5);
        r.forEach((val, i) => {
          doc.text(String(val == null ? '' : val), 38 + i * colW, y + 3, { width: colW - 4, ellipsis: true, lineBreak: false });
        });
        y += 16;
      });
    }

    const range = doc.bufferedPageRange();
    for (let p = 0; p < range.count; p++) {
      doc.switchToPage(p);
      doc.fillColor('#64748B').font('Helvetica').fontSize(7.5).text(
        `Muster Verified Export · TrackId: ${history.exportTrackId} · Page ${p + 1} of ${range.count}`,
        36, doc.page.height - 28, { width: pageW, align: 'center' }
      );
    }
    doc.end();

    const pdfBuf = await pdfDone;
    const safeReportSlug = String(reportType || 'report').replace(/[^A-Za-z0-9._-]/g, '_');
    const filename = `Muster_${safeReportSlug}_${history.exportTrackId}_${timestamp}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(pdfBuf);
  } catch (err) {
    console.error('Download export error:', err);
    return next(err);
  }
}));

// GET /api/export/filter-options - Get live v3.8 cascading filter options for adaptive popups
router.get('/filter-options', authMiddleware, validate(S['GET /filter-options']), asyncHandler(async (req, res, next) => {
  try {
    const perms = getExportPermissions(req);

    if (req.user?.role === 'student' || (!perms.canExportAll && !perms.canExportDepartment && !perms.canExportOwnClasses)) {
      return res.status(403).json({ error: 'Insufficient permissions to view export filter options' });
    }

    let departmentFilter = {};
    let classFilter = { status: { $ne: 'archived' } };
    let subjectFilter = {};
    let teacherFilter = { isActive: { $ne: false } };
    let studentFilter = {};

    if (perms.canExportDepartment) {
      if (!perms.departmentId) {
        return res.status(403).json({ error: 'Department scope required for export filters' });
      }
      departmentFilter = { _id: perms.departmentId };
      classFilter.deptId = perms.departmentId;
      subjectFilter = { deptId: perms.departmentId };
      teacherFilter.deptId = perms.departmentId;
      studentFilter = { deptId: perms.departmentId };
    } else if (!perms.canExportAll && perms.canExportOwnClasses) {
      const classIds = Array.isArray(perms.classIds) ? perms.classIds.filter(Boolean) : [];
      if (!classIds.length) {
        return res.json({
          ok: true,
          data: { departments: [], years: [], batches: [], semesters: [], sections: [], classes: [], teachers: [], subjects: [], students: [] }
        });
      }
      const advisorClasses = await M.Class.find({ _id: { $in: classIds } }).select('deptId').lean();
      const deptIds = [...new Set(advisorClasses.map(c => c.deptId).filter(Boolean))];
      departmentFilter = deptIds.length ? { _id: { $in: deptIds } } : { _id: { $in: [] } };
      classFilter._id = { $in: classIds };
      subjectFilter = deptIds.length ? { deptId: { $in: deptIds } } : { _id: { $in: [] } };
      teacherFilter = deptIds.length ? { deptId: { $in: deptIds }, isActive: { $ne: false } } : { _id: { $in: [] } };
      studentFilter = { classId: { $in: classIds } };
    }

    const [rawDepts, rawClasses, rawSubjects, rawTeachers, rawStudents, rawYears] = await Promise.all([
      M.Department.find(departmentFilter).select('_id name code shortName').sort({ name: 1 }).lean(),
      M.Class.find(classFilter).select('_id trackId name deptId deptCode deptName year sem section batch hallNo advisorTeacherName').sort({ deptCode: 1, year: 1, section: 1, name: 1 }).lean(),
      M.Subject.find(subjectFilter).select('_id trackId name courseCode code shortForm shortName credits component isBlend deptId').sort({ courseCode: 1, name: 1 }).lean(),
      M.Teacher.find(teacherFilter).select('_id trackId employeeNo fullName displayName designation deptId deptCode').sort({ fullName: 1 }).lean(),
      M.Student.find(studentFilter).select('_id trackId fullName registerNo rollNo classId deptId batch').sort({ registerNo: 1, fullName: 1 }).limit(1500).lean(),
      M.Year ? M.Year.find({}).select('academicYear isCurrent batches').sort({ academicYear: -1 }).lean().catch(() => []) : []
    ]);

    const departments = rawDepts.map(d => ({
      _id: String(d._id),
      name: d.name,
      code: d.code || d.shortName || '',
      label: `${d.name}${d.code ? ` (${d.code})` : ''}`
    }));

    const classes = rawClasses.map(c => ({
      _id: String(c._id),
      trackId: c.trackId || '',
      name: c.name,
      deptId: c.deptId ? String(c.deptId) : '',
      deptCode: c.deptCode || '',
      year: c.year ?? '',
      sem: c.sem ?? '',
      section: c.section || '',
      batch: c.batch || '',
      hallNo: c.hallNo || '',
      advisor: c.advisorTeacherName || '',
      label: `${c.name}${c.batch ? ` · ${c.batch}` : ''}`
    }));

    const years = [...new Set(rawClasses.map(c => c.year).filter(y => y !== undefined && y !== null && y !== ''))].sort((a, b) => Number(a) - Number(b));
    const batches = [...new Set(rawClasses.map(c => c.batch).filter(Boolean))].sort().reverse();
    const semesters = [...new Set(rawClasses.map(c => c.sem).filter(s => s !== undefined && s !== null && s !== ''))].sort((a, b) => Number(a) - Number(b));
    const sections = [...new Set(rawClasses.map(c => c.section).filter(Boolean))].sort();
    const academicYears = (rawYears || []).map(y => y.academicYear).filter(Boolean);

    const subjects = rawSubjects.map(s => ({
      _id: String(s._id),
      trackId: s.trackId || '',
      name: s.name,
      code: s.courseCode || s.code || '',
      shortName: s.shortForm || s.shortName || s.courseCode || s.code || '',
      component: s.isBlend ? 'Blend' : (s.component || 'Theory'),
      deptId: s.deptId ? String(s.deptId) : '',
      label: `${s.courseCode || s.code || ''} · ${s.name}`.replace(/^ · /, '')
    }));

    const teachers = rawTeachers.map(t => ({
      _id: String(t._id),
      trackId: t.trackId || '',
      employeeNo: t.employeeNo || '',
      name: t.fullName || t.displayName || '',
      designation: t.designation || 'Faculty',
      deptId: t.deptId ? String(t.deptId) : '',
      label: `${t.fullName || t.displayName || 'Faculty'}${t.employeeNo ? ` (${t.employeeNo})` : ''}`
    }));

    const students = rawStudents.map(st => ({
      _id: String(st._id),
      trackId: st.trackId || '',
      name: st.fullName || '',
      registerNo: st.registerNo || '',
      classId: st.classId ? String(st.classId) : '',
      deptId: st.deptId ? String(st.deptId) : '',
      label: `${st.registerNo || 'Reg'} · ${st.fullName || 'Student'}`
    }));

    res.json({
      ok: true,
      data: {
        departments,
        years: years.length ? years : [1, 2, 3, 4],
        batches,
        semesters: semesters.length ? semesters : [1, 2, 3, 4, 5, 6, 7, 8],
        sections: sections.length ? sections : ['A', 'B', 'C'],
        academicYears,
        classes,
        teachers,
        subjects,
        students
      }
    });
  } catch (err) {
    console.error('Filter options error:', err);
    return next(err);
  }
}));

router.escapeCsv = escapeCsv;
module.exports = router;
