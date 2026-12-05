const express = require('express');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const bcrypt = require('@node-rs/bcrypt');
const M = require('../models');
const { authMiddleware, getRoleModel, requirePage, requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/settings.schema');
const { logAction } = require('../utils/logAction');
const { sendError } = require('../utils/sendError');
const cfg = require('../config');
const { deleteAuthLimiter, publicSettingsLimiter } = require('../utils/rateLimiters');

const { DEFAULT_SETTINGS_MAP } = require('../config/defaultSettings');
const { validateSettingDomain, VALID_SETTING_KEYS } = require('../config/settingsSchema');
const { getSetting, getSettings, invalidateSettingsCache } = require('../utils/settingsCache');
const { getStartOfInstitutionDaySync, getEndOfInstitutionDaySync, nowParts } = require('../utils/institutionTime');

// GET /api/settings/public — Public endpoint for pre-auth status & portal availability
router.get('/public', publicSettingsLimiter, validate(S['GET /public']), async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    const settingsMap = await getSettings(['pages', 'maintenance', 'institution', 'broadcast', 'security', 'models']);
    const sec = settingsMap.security || DEFAULT_SETTINGS_MAP.security?.value || {};
    const inst = settingsMap.institution || DEFAULT_SETTINGS_MAP.institution?.value || {};
    const mods = settingsMap.models || DEFAULT_SETTINGS_MAP.models?.value || {};
    const isDev = cfg.NODE_ENV === 'development' || process.env.NODE_ENV === 'development';

    let timetableMaintenance = { active: false };
    try {
      const maintenanceWindowService = require('../services/maintenanceWindow.service');
      const activeTtWin = await maintenanceWindowService.getCachedActiveMaintenanceWindow();
      if (activeTtWin) {
        timetableMaintenance = {
          active: true,
          message: 'Timetable push deployment is in progress. System will reopen shortly.',
          startedAt: activeTtWin.startTime,
          endTime: activeTtWin.endTime,
          windowTrackId: activeTtWin.trackId
        };
      }
    } catch (_) {}

    res.json({
      pages: settingsMap.pages || DEFAULT_SETTINGS_MAP.pages.value,
      maintenance: settingsMap.maintenance || DEFAULT_SETTINGS_MAP.maintenance.value,
      timetableMaintenance,
      broadcast: settingsMap.broadcast || DEFAULT_SETTINGS_MAP.broadcast.value,
      models: {
        modelExams: mods.modelExams !== false,
        modelBlendSubjects: mods.modelBlendSubjects === true,
      },
      institution: {
        institutionName: inst.institutionName || 'Muster',
        institutionShort: inst.institutionShort || '',
        logoUrl: inst.logoUrl || '',
      },
      isDev: isDev,
      security: {
        forcePasswordChange: sec.forcePasswordChange !== false,
        sessionTimeout: sec.sessionTimeout !== false,
        sessionTimeoutMins: sec.sessionTimeoutMins !== undefined ? Number(sec.sessionTimeoutMins) : 10,
        teacherInactivityMins: sec.teacherInactivityMins !== undefined ? Number(sec.teacherInactivityMins) : (sec.sessionTimeoutMins !== undefined ? Number(sec.sessionTimeoutMins) : 10),
        loginLocationRequired: isDev ? false : (sec.loginLocationRequired !== false),
        loginLocationAccuracyCheck: isDev ? false : (sec.loginLocationAccuracyCheck !== false),
        loginLocationMaxAccuracyM: sec.loginLocationMaxAccuracyM !== undefined ? Number(sec.loginLocationMaxAccuracyM) : 2000,
        loginLocationMaxAgeSec: sec.loginLocationMaxAgeSec !== undefined ? Number(sec.loginLocationMaxAgeSec) : 300,
        isDev: isDev,
      },
    });
  } catch (err) {
    sendError(res, err, 500);
  }
});

// GET /api/settings/teacher-portal — Authenticated endpoint returning effective teacher portal policies
router.get('/teacher-portal', authMiddleware, validate(S['GET /teacher-portal']), requireRole('teacher', 'admin', 'hod', 'principal'), async (req, res) => {
  try {
    const settingsMap = await getSettings(['attendance', 'academic', 'models', 'controller', 'institution', 'teachers', 'security', 'pages']);
    const sec = settingsMap.security || DEFAULT_SETTINGS_MAP.security?.value || {};
    const att = settingsMap.attendance || DEFAULT_SETTINGS_MAP.attendance?.value || {};
    const acad = settingsMap.academic || DEFAULT_SETTINGS_MAP.academic?.value || {};
    const mods = settingsMap.models || DEFAULT_SETTINGS_MAP.models?.value || {};
    const ctrl = settingsMap.controller || DEFAULT_SETTINGS_MAP.controller?.value || {};
    const inst = settingsMap.institution || DEFAULT_SETTINGS_MAP.institution?.value || {};
    const tea = settingsMap.teachers || DEFAULT_SETTINGS_MAP.teachers?.value || {};
    const pages = settingsMap.pages || DEFAULT_SETTINGS_MAP.pages?.value || {};

    const minAttendance = Number(ctrl.defaulterPct ?? acad.minAttendance ?? 75);
    const lowAttendance = Array.isArray(ctrl.condonationBandPct) ? Number(ctrl.condonationBandPct[0]) : Number(acad.lowAttendanceThreshold ?? 65);
    const condonationBand = Array.isArray(ctrl.condonationBandPct) ? ctrl.condonationBandPct : [lowAttendance, minAttendance];

    // Server clock in the institution timezone: the page uses it for 'now', 'overdue' and 'opens at' (never the browser clock)
    const clock = await nowParts();
    const clockMin = (parseInt(clock.hhmm.slice(0, 2), 10) || 0) * 60 + (parseInt(clock.hhmm.slice(3, 5), 10) || 0);

    return res.json({
      ok: true,
      server: { today: clock.dateStr, dayName: clock.day, hhmm: clock.hhmm, nowMin: clockMin, iso: clock.iso },
      security: {
        forcePasswordChange: sec.forcePasswordChange !== false
      },
      attendance: {
        canMark: att.markAttendance !== false,
        methods: {
          quickPass: att.quickPass !== false && att.liveSessions !== false,
          scanLive: att.liveSessions !== false,
          repShare: att.forwardToRep !== false
        },
        editAllowed: att.allowAttendanceEdit !== false,
        backdateDays: att.maxAttendanceBackdateDays !== undefined ? Number(att.maxAttendanceBackdateDays) : 3,
        lockHours: att.autoLockAttendanceHours !== undefined ? Number(att.autoLockAttendanceHours) : 24,
        remarkRequired: !!att.requirePeriodRemark,
        forceTimetableSlots: !!att.forceTimetableSlots,
        timetableMatch: att.timetableMatch || 'warn',
        defaultStatus: att.defaultAttendanceStatus || 'Present',
        rotationTimeSec: Number(att.rotationTimeSec) || 15,
        qrIntervalSec: Number(att.qrIntervalSec) || 20,
        rotationCount: Number(att.rotationCount) || 10,
        markAttendance: att.markAttendance !== false,
        quickPass: att.quickPass !== false && att.liveSessions !== false,
        liveSessions: att.liveSessions !== false,
        forwardToRep: att.forwardToRep !== false,
        requirePeriodRemark: !!att.requirePeriodRemark
      },
      thresholds: {
        minAttendance: minAttendance,
        low: lowAttendance,
        condonationBand: condonationBand
      },
      pages: pages,
      academic: {
        minAttendance: minAttendance,
        lowAttendanceThreshold: lowAttendance
      },
      features: {
        leave: (mods.modelStaffLeave !== undefined ? mods.modelStaffLeave : mods.modelLeave) !== false,
        modelStaffLeave: (mods.modelStaffLeave !== undefined ? mods.modelStaffLeave : mods.modelLeave) !== false,
        grievances: mods.modelGrievances !== false,
        exportSheet: mods.modelExportSheet !== false
      },
      models: {
        modelLeave: mods.modelLeave !== false,
        modelGrievances: mods.modelGrievances !== false,
        modelExportSheet: mods.modelExportSheet !== false,
        modelBlendSubjects: mods.modelBlendSubjects === true
      },
      teachers: {
        annualLeaveQuota: Number(tea.annualLeaveQuota ?? 15),
        maxConsecutiveLeaveDays: Number(tea.maxConsecutiveLeaveDays ?? 3),
        medicalDocThresholdDays: Number(tea.medicalDocThresholdDays ?? 3),
        casualLeaveAllowance: Number(tea.casualLeaveAllowance ?? 12),
        medicalLeaveAllowance: Number(tea.medicalLeaveAllowance ?? 10),
        earnedLeaveAllowance: Number(tea.earnedLeaveAllowance ?? 15)
      },
      teachersPolicy: {
        maxConsecutiveLeaveDays: Number(tea.maxConsecutiveLeaveDays ?? 3),
        medicalDocThresholdDays: Number(tea.medicalDocThresholdDays ?? 3),
        annualLeaveQuota: Number(tea.annualLeaveQuota ?? 15),
        casualLeaveAllowance: Number(tea.casualLeaveAllowance ?? 12),
        medicalLeaveAllowance: Number(tea.medicalLeaveAllowance ?? 10),
        earnedLeaveAllowance: Number(tea.earnedLeaveAllowance ?? 15),
        allowPeriodLeave: tea.allowPeriodLeave !== false
      },
      controller: {
        attendanceDeadlineMin: Number(ctrl.attendanceDeadlineMin ?? 10),
        hardReminderEveryMin: Number(ctrl.hardReminderEveryMin ?? 5),
        defaulterPct: minAttendance,
        condonationBandPct: condonationBand
      },
      institution: {
        institutionName: inst.institutionName || 'Muster',
        institutionShort: inst.institutionShort || ''
      }
    });
  } catch (err) {
    sendError(res, err, 500);
  }
});


// GET /api/settings/student-portal — Policy & limits driving the student portal
router.get('/student-portal', authMiddleware, validate(S['GET /student-portal']), async (req, res) => {
  try {
    const settingsMap = await getSettings([
      'attendance',
      'academic',
      'security',
      'studentLeave',
      'evidence',
      'od',
      'device',
      'models',
      'trust'
    ]);
    const sec = settingsMap.security || DEFAULT_SETTINGS_MAP.security?.value || {};
    const att = settingsMap.attendance || DEFAULT_SETTINGS_MAP.attendance?.value || {};
    const acad = settingsMap.academic || DEFAULT_SETTINGS_MAP.academic?.value || {};
    const leave = settingsMap.studentLeave || DEFAULT_SETTINGS_MAP.studentLeave?.value || {};
    const evi = settingsMap.evidence || DEFAULT_SETTINGS_MAP.evidence?.value || {};
    const od = settingsMap.od || DEFAULT_SETTINGS_MAP.od?.value || {};
    const dev = settingsMap.device || DEFAULT_SETTINGS_MAP.device?.value || {};
    const mods = settingsMap.models || DEFAULT_SETTINGS_MAP.models?.value || {};
    const tr = settingsMap.trust || DEFAULT_SETTINGS_MAP.trust?.value || {};

    const minAttendance = Number(acad.minAttendance ?? 75);
    const lowAttendance = Number(acad.lowAttendanceThreshold ?? 65);
    const condonationBand = Array.isArray(acad.condonationBandPct) ? acad.condonationBandPct : [65, 75];

    return res.json({
      ok: true,
      security: {
        forcePasswordChange: sec.forcePasswordChange !== false
      },
      attendance: {
        canMark: att.markAttendance !== false,
        methods: {
          liveSession: att.liveSessions !== false,
          quickPass: att.quickPass !== false && att.liveSessions !== false,
          qr: att.markAttendance !== false
        }
      },
      academic: {
        minAttendance,
        lowAttendanceThreshold: lowAttendance,
        condonationBand
      },
      leave: {
        maxDays: Number(leave.maxDaysByStudent ?? 3),
        backdateDays: Number(leave.backdateDays ?? 3),
        certificateDueDays: Number(leave.certificateDueDays ?? 3)
      },
      evidence: {
        maxMB: Number(evi.maxMB ?? 5),
        types: Array.isArray(evi.types) ? evi.types : ['pdf', 'jpg', 'png']
      },
      od: {
        outcomeDueDays: Number(od.outcomeDueDays ?? 7),
        outcomeReminderDay: Number(od.outcomeReminderDay ?? 5)
      },
      device: {
        requireRegisteredDevice: dev.requireRegisteredDevice !== false,
        replacementRequestsPerDay: Number(dev.replacementRequestsPerDay ?? 3),
        sessionDays: Number(dev.studentSessionDays ?? 15)
      },
      features: {
        leave: (mods.modelStudentLeave !== undefined ? mods.modelStudentLeave : mods.modelLeave) !== false,
        modelStudentLeave: (mods.modelStudentLeave !== undefined ? mods.modelStudentLeave : mods.modelLeave) !== false,
        notifications: mods.modelNotifications !== false,
        exportSheet: mods.modelExportSheet !== false
      },
      trust: {
        bands: tr.bands || { normal: 80, monitor: 60, verify: 40 },
        disputeWindowDays: Number(tr.disputeWindowDays ?? 7)
      }
    });
  } catch (err) {
    sendError(res, err, 500, 'Failed to retrieve student portal settings');
  }
});

// GET /api/settings/history — Change history audit log
router.get('/history', authMiddleware, validate(S['GET /history']), requirePage('settings', 'view'), async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '50', 10) || 50));
    const card = typeof req.query.card === 'string' ? req.query.card.trim() : '';
    const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const rawSearch = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const search = rawSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const query = {};
    if (card && card !== 'all') query.card = card;
    if (dateParam) {
      const d = new Date(dateParam);
      if (!isNaN(d.getTime())) {
        const startOfDay = getStartOfInstitutionDaySync(dateParam);
        const endOfDay = getEndOfInstitutionDaySync(dateParam);
        // normalized to institution bounds
        // across full IST calendar day
        query.timestamp = { $gte: startOfDay, $lte: endOfDay };
      }
    }
    if (search) {
      query.$or = [
        { field: { $regex: search, $options: 'i' } },
        { 'updatedBy.name': { $regex: search, $options: 'i' } },
        { 'updatedBy.username': { $regex: search, $options: 'i' } },
      ];
    }

    const [logs, total] = await Promise.all([
      M.SettingHistory.find(query)
        .sort({ timestamp: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      M.SettingHistory.countDocuments(query),
    ]);

    res.json({ logs, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    sendError(res, err, 500);
  }
});

// GET /api/settings — Load all domain settings
router.get('/', authMiddleware, validate(S['GET /']), requirePage('settings', 'view'), async (req, res) => {
  try {
    const rows = await M.Settings.find({ key: { $ne: 'special_delete_password' } }).lean();
    const grouped = {};
    const CARD_KEYS = [
      'institution', 'pages', 'attendance', 'teachers', 'models', 'academic', 
      'security', 'device', 'trust', 'broadcast', 'advanced', 'maintenance', 'settings',
      'controller', 'studentLeave', 'od', 'approvals', 'substitution', 'facultyLeave', 'evidence', 'hostel',
      'driveSync', 'mailer'
    ];
    
    // Seed standard defaults first
    for (const key of CARD_KEYS) {
      if (DEFAULT_SETTINGS_MAP[key]) {
        grouped[key] = { ...DEFAULT_SETTINGS_MAP[key].value };
      }
    }

    rows.forEach(s => {
      if (CARD_KEYS.includes(s.key)) {
        grouped[s.key] = { ...(grouped[s.key] || {}), ...(s.value || {}) };
      }
    });

    // Auto-link Academic Settings with manage.html (Year collection)
    try {
      const currentYearDoc = await M.Year.findOne({ isCurrent: true }).lean();
      const anyYearWithRegs = await M.Year.findOne({ 'regulations.0': { $exists: true } }).lean();
      if (!grouped.academic) grouped.academic = {};

      if (currentYearDoc && currentYearDoc.academicYear) {
        grouped.academic.academicYear = currentYearDoc.academicYear;
      }

      const rawRegs = (currentYearDoc && Array.isArray(currentYearDoc.regulations) && currentYearDoc.regulations.length > 0)
        ? currentYearDoc.regulations
        : (anyYearWithRegs?.regulations || [
            { code: '2021', name: 'Regulation 2021', year: '2021', isDefault: false, minAttendance: 75 },
            { code: '2025', name: 'Regulation 2025', year: '2025', isDefault: true, minAttendance: 75 }
          ]);

      const globalMin = Number(grouped.academic.minAttendance) || 75;
      const regMinMap = grouped.academic.regulationMinAttendance || {};

      grouped.academic.regulationsList = rawRegs.map(r => ({
        code: r.code,
        name: r.name || `Regulation ${r.code}`,
        year: r.year || r.code,
        isDefault: !!r.isDefault,
        minAttendance: regMinMap[r.code] !== undefined ? Number(regMinMap[r.code]) : (r.minAttendance !== undefined ? Number(r.minAttendance) : globalMin)
      }));
    } catch (e) {
      console.warn('[Settings Auto-link Warning]:', e.message);
    }
    
    // Ensure fallbacks for any uninitialized legacy card groups
    if (grouped.settings && !rows.some(r => r.key === 'pages')) {
      const leg = grouped.settings;
      const toTri = (val) => (typeof val === 'string' ? val : (val === false ? 'disabled' : 'enabled'));
      grouped.pages = {
        pageStudents:   toTri(leg.pageStudents),
        pageTeachers:   toTri(leg.pageTeachers),
        pageController: toTri(leg.pageController || 'enabled'),
        pageRooms:      toTri(leg.pageRooms || 'enabled'),
        pageManage:     toTri(leg.pageManage),
        pageBulk:       toTri(leg.pageBulk),
        pageTimeTable:  toTri(leg.pageTimeTable || 'enabled'),
        pageSelector:   toTri(leg.pageSelector || 'enabled'),
        pageHostel:     toTri(leg.pageHostel || 'enabled'),
        pageTrust:      toTri(leg.pageTrust || 'enabled'),
        pageExport:     toTri(leg.pageExport || 'enabled'),
        pageControl:    toTri(leg.pageControl || 'enabled'),
        pageLogs:       toTri(leg.pageLogs || 'enabled'),
      };
    }
    
    res.json(grouped);
  } catch (err) { 
    sendError(res, err, 500); 
  }
});

// POST /api/settings/verify-delete-password
router.post('/verify-delete-password', authMiddleware, validate(S['POST /verify-delete-password']), requirePage('settings', 'edit'), deleteAuthLimiter, async (req, res) => {
  try {
    const { password } = req.body;
    if (!password) return res.status(400).json({ error: 'Password required' });

    const { issueDeleteToken, verifyDeleteOrAdminPassword } = require('../utils/deleteAuth');
    const isValid = await verifyDeleteOrAdminPassword(req.user, String(password), { requireSettingForAdminPass: true });
    if (isValid) {
      const deleteToken = issueDeleteToken(req.user);
      return res.json({ valid: true, deleteToken });
    }
    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Delete Auth Failed',
      'Wrong delete password attempt',
      'security',
      'warning',
      req.ip,
      req.user.sessionId,
      { module: 'settings', subType: 'security', trackId: req.user.trackId }
    );
    res.status(403).json({ valid: false, error: 'Incorrect password' });
  } catch (err) {
    sendError(res, err, 500);
  }
});

// POST /api/settings/reset — Factory Reset All Settings
router.post('/reset', authMiddleware, validate(S['POST /reset']), requirePage('settings', 'edit'), async (req, res) => {
  try {
    const { password } = req.body;
    if (!password) return res.status(400).json({ error: 'Admin password required to reset settings' });

    const model = getRoleModel(req.user.role) || M.Teacher;
    const adminUser = await model.findOne({ $or: [{ trackId: req.user.trackId }, { username: req.user.username }, { _id: req.user.roleDocId || req.user._id }] }).select('+password');
    if (!adminUser || !adminUser.password) return res.status(404).json({ error: 'Admin user not found' });
    const match = await bcrypt.compare(password, adminUser.password);
    if (!match) return res.status(403).json({ error: 'Incorrect admin password' });

    for (const [key, d] of Object.entries(DEFAULT_SETTINGS_MAP)) {
      await M.Settings.findOneAndUpdate(
        { key },
        { $set: { card: d.card, value: d.value, updatedBy: req.user.name || 'Admin' } },
        { upsert: true }
      );
    }

    await M.SettingHistory.create({
      card: 'System Utilities',
      key: 'all',
      field: 'Factory Reset',
      previousValue: 'custom',
      newValue: 'default',
      updatedBy: {
        role: req.user.role,
        username: req.user.username,
        name: req.user.name || 'Admin',
        trackId: req.user.trackId || '',
        ip: req.ip || '',
      },
      timestamp: new Date()
    });

    await logAction(
      req.user._id,
      req.user.name,
      req.user.role,
      'Settings Reset',
      'All settings restored to factory defaults',
      'settings',
      'warning',
      req.ip,
      req.user.sessionId,
      { module: 'settings', subType: 'danger', trackId: req.user.trackId }
    );
    invalidateSettingsCache();
    res.json({ success: true, message: 'All settings restored to factory defaults.' });
  } catch (err) {
    sendError(res, err, 500);
  }
});

// GET /api/settings/:key
router.get('/:key', authMiddleware, validate(S['GET /:key']), requirePage('settings', 'view'), async (req, res) => {
  try {
    if (req.params.key === 'special_delete_password') return res.status(403).json({ error: 'Forbidden' });
    const key = req.params.key;
    if (DEFAULT_SETTINGS_MAP[key]) {
      const val = await getSetting(key);
      return res.json(val);
    }
    const s = await M.Settings.findOne({ key }).lean();
    if (!s) return res.status(404).json({ error: 'Setting not found' });
    res.json(s.value);
  } catch (err) {
    sendError(res, err, 500);
  }
});

async function updateSettingDomain(key, incomingValue, user, ip, sessionId) {
  if (!key || key === 'special_delete_password' || !VALID_SETTING_KEYS.has(key)) {
    const err = new Error('Unknown or restricted setting domain');
    err.status = 400;
    err.details = [{ path: 'key', code: 'invalid_key', message: 'Unknown or restricted setting domain' }];
    throw err;
  }

  const checked = validateSettingDomain(key, incomingValue);
  if (!checked.ok) {
    const err = new Error(checked.error || 'Validation failed');
    err.status = 400;
    err.details = checked.details;
    throw err;
  }
  const newValue = checked.value;

  const existing = await M.Settings.findOne({ key }).lean();
  const prevValue = existing?.value ?? (Array.isArray(newValue) ? [] : {});
  const defaultVal = DEFAULT_SETTINGS_MAP[key]?.value;

  // Preserve arrays verbatim; merge plain object domains safely (no {...array} spreading)
  const mergedValue = Array.isArray(newValue)
    ? newValue
    : {
        ...(defaultVal && typeof defaultVal === 'object' && !Array.isArray(defaultVal) ? defaultVal : {}),
        ...(prevValue && typeof prevValue === 'object' && !Array.isArray(prevValue) ? prevValue : {}),
        ...newValue
      };

  // Audit field diffs
  const historyEntries = [];
  if (Array.isArray(mergedValue)) {
    if (JSON.stringify(prevValue) !== JSON.stringify(mergedValue)) {
      historyEntries.push({
        card: existing?.card || DEFAULT_SETTINGS_MAP[key]?.card || key,
        key,
        field: key,
        previousValue: prevValue,
        newValue: mergedValue,
        updatedBy: {
          role: user?.role || 'admin',
          username: user?.username || 'admin',
          name: user?.name || 'Admin',
          trackId: user?.trackId || '',
          ip: ip || '',
        },
        timestamp: new Date()
      });
    }
  } else {
    const prevObj = prevValue && typeof prevValue === 'object' ? prevValue : {};
    const allFields = Array.from(new Set([...Object.keys(prevObj), ...Object.keys(mergedValue)]));
    for (const field of allFields) {
      const pVal = prevObj[field];
      const nVal = mergedValue[field];
      if (JSON.stringify(pVal) !== JSON.stringify(nVal)) {
        historyEntries.push({
          card: existing?.card || DEFAULT_SETTINGS_MAP[key]?.card || key,
          key,
          field,
          previousValue: pVal !== undefined ? pVal : null,
          newValue: nVal !== undefined ? nVal : null,
          updatedBy: {
            role: user?.role || 'admin',
            username: user?.username || 'admin',
            name: user?.name || 'Admin',
            trackId: user?.trackId || '',
            ip: ip || '',
          },
          timestamp: new Date()
        });
      }
    }
  }

  if (historyEntries.length > 0) {
    await M.SettingHistory.insertMany(historyEntries).catch(err => {
      console.error('[SettingHistory Save Error]:', err.message);
    });
  }

  const cardName = existing?.card || DEFAULT_SETTINGS_MAP[key]?.card || key;
  const s = await M.Settings.findOneAndUpdate(
    { key },
    { $set: { value: mergedValue, card: cardName, updatedBy: user?.name || 'Admin' } },
    { returnDocument: 'after', upsert: true }
  );

  invalidateSettingsCache(key);

  // Sync regulationMinAttendance into Year model when academic settings update
  if (key === 'academic' && mergedValue.regulationMinAttendance && typeof mergedValue.regulationMinAttendance === 'object') {
    try {
      const yearsWithRegs = await M.Year.find({ 'regulations.0': { $exists: true } });
      for (const y of yearsWithRegs) {
        let yChanged = false;
        if (Array.isArray(y.regulations)) {
          y.regulations.forEach(r => {
            if (mergedValue.regulationMinAttendance[r.code] !== undefined) {
              const num = Number(mergedValue.regulationMinAttendance[r.code]) || 75;
              if (r.minAttendance !== num) {
                r.minAttendance = num;
                yChanged = true;
              }
            }
          });
        }
        if (yChanged) await y.save();
      }
    } catch (err) {
      console.warn('[Sync Regulation MinAtt to Year Model Error]:', err.message);
    }
  }

  // Special detailed logging for maintenance changes
  if (key === 'maintenance') {
    const v = mergedValue;
    const action = v.active ? 'Maintenance Mode Enabled' : 'Maintenance Mode Disabled';
    const affected = (v.affectedRoles || []).join(', ') || 'none';
    const endInfo = v.endTime ? ` | End: ${new Date(v.endTime).toLocaleString('en-IN')}` : '';
    const details = `Roles blocked: ${affected}${endInfo} | Msg: "${(v.message || '').slice(0, 60)}"`;
    await logAction(
      user?._id,
      user?.name || 'Admin',
      user?.role || 'admin',
      action,
      details,
      'settings',
      v.active ? 'warning' : 'info',
      ip,
      sessionId,
      {
        module: 'settings',
        subType: 'action',
        trackId: user?.trackId,
        changes: { before: prevValue, after: mergedValue }
      }
    );
  } else {
    await logAction(
      user?._id,
      user?.name || 'Admin',
      user?.role || 'admin',
      'Settings Updated',
      `Setting domain: ${key}`,
      'settings',
      'info',
      ip,
      sessionId,
      {
        module: 'settings',
        subType: 'field-edit',
        trackId: user?.trackId,
        changes: { before: prevValue, after: mergedValue }
      }
    );
  }

  return s && s.value ? s.value : mergedValue;
}

// PUT /api/settings — Batch or Keyed Setting Update
router.put('/', authMiddleware, validate(S['PUT /']), requirePage('settings', 'edit'), async (req, res) => {
  try {
    const targetKey = req.body.key || req.body.card;
    if (targetKey) {
      const val = req.body.value !== undefined ? req.body.value : req.body;
      const updated = await updateSettingDomain(targetKey, val, req.user, req.ip, req.user.sessionId);
      return res.json({ ok: true, message: `Setting ${targetKey} updated`, data: updated });
    }

    const sourceObj = req.body.settings || req.body.value || req.body;
    const rawKeys = Object.keys(sourceObj || {});
    if (rawKeys.length === 0) {
      return res.status(400).json({ error: 'No valid setting key or card provided in request' });
    }
    const invalidKeys = rawKeys.filter(k => !VALID_SETTING_KEYS.has(k));
    if (invalidKeys.length > 0) {
      return res.status(400).json({ error: `Unknown setting domain: ${invalidKeys[0]}` });
    }

    const results = {};
    for (const k of rawKeys) {
      results[k] = await updateSettingDomain(k, sourceObj[k], req.user, req.ip, req.user.sessionId);
    }
    return res.json({ ok: true, message: `${rawKeys.length} settings domain(s) updated`, data: results });
  } catch (err) {
    if (err.status === 400) {
      return res.status(400).json({ error: 'Invalid settings payload', details: err.details });
    }
    sendError(res, err, 500);
  }
});

// PUT /api/settings/:key — Save & Audit Specific Setting Domain
router.put('/:key', authMiddleware, validate(S['PUT /:key']), requirePage('settings', 'edit'), async (req, res) => {
  try {
    if (req.params.key === 'special_delete_password') return res.status(403).json({ error: 'Forbidden' });

    const key = req.params.key;
    if (!VALID_SETTING_KEYS.has(key)) {
      return res.status(400).json({ error: 'Unknown setting domain' });
    }
    const incoming = req.body.value !== undefined ? req.body.value : req.body;
    const updated = await updateSettingDomain(key, incoming, req.user, req.ip, req.user.sessionId);

    res.json(updated);
  } catch (err) {
    if (err.status === 400) {
      return res.status(400).json({ error: 'Invalid settings payload', details: err.details });
    }
    sendError(res, err, 500);
  }
});

module.exports = router;