'use strict';

/**
 * config/settingsSchema.js (IV3-T4)
 *
 * Strict Zod schemas for every domain in DEFAULT_SETTINGS_MAP (22 domains) plus college_ips.
 * Unknown domain keys and unknown fields are refused (400).
 * Numbers carry bounded ranges; college_ips rules are validated with compileIpRules.
 */

const { z } = require('zod');
const net = require('net');
const { DEFAULT_SETTINGS_MAP } = require('./defaultSettings');
const { ALL_RULE_IDS } = require('../public/js/shared/timetableRulebook.shared');

const ruleBookFlagsShape = Object.fromEntries(ALL_RULE_IDS.map((id) => [id, z.boolean()]));
const { compileIpRules, normalizeIp } = require('../utils/network');

const noCtrl = (max = 500) =>
  z.string().max(max).refine(s => !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s), 'Control characters not allowed');

const triState = z.enum(['enabled', 'disabled', 'readonly', 'hidden', 'maintenance']);
const optEmail = z.union([z.string().trim().email().max(254), z.literal('')]);
const optUrl = z.union([z.string().trim().max(2048).refine(u => /^(https?:\/\/|\/)/i.test(u), 'Invalid URL'), z.literal('')]);
const optLogoUrl = z.union([
  z.string().trim().max(2048).refine(u => /^(https?:\/\/|\/)/i.test(u), 'Invalid URL'),
  z.string().trim().max(900000).refine(u => /^data:image\/(?:png|jpe?g|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/i.test(u), 'Invalid image data URL'),
  z.literal('')
]);
const hmTime = z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:mm time');
const optNullableDate = z.union([z.string().trim().max(64).refine(v => !isNaN(Date.parse(v)), 'Invalid date'), z.date(), z.null()]);
const idStr = z.string().trim().regex(/^[A-Za-z0-9._-]{0,128}$/, 'Invalid identifier');
const ianaTz = z.string().trim().min(1).max(64).refine(tz => {
  try { Intl.DateTimeFormat(undefined, { timeZone: tz }); return true; } catch (_) { return false; }
}, 'Invalid IANA timezone');

function validateIpRuleEntry(raw) {
  if (typeof raw !== 'string') return false;
  const s = normalizeIp(raw);
  if (!s || s.length > 64) return false;
  if (s === 'localhost' || net.isIP(s)) return true;
  if (s.includes('/')) {
    const compiled = compileIpRules([s]);
    return compiled.ruleCount === 1;
  }
  if (/^\d{1,3}(\.\d{1,3}){0,2}\.$/.test(s)) return true;
  return false;
}

const SETTINGS_SCHEMAS = {
  institution: z.object({
    institutionName: noCtrl(120),
    institutionShort: noCtrl(32),
    institutionTagline: noCtrl(200),
    institutionLogoUrl: optLogoUrl,
    institutionLogoUrl2: optLogoUrl,
    institutionLogoUrl3: optLogoUrl,
    collegeHeaderLogo: optLogoUrl,
    principalName: noCtrl(120),
    institutionAddress: noCtrl(500),
    institutionEmail: optEmail,
    institutionPhone: noCtrl(32),
    institutionWebsite: optUrl,
    timezone: ianaTz
  }).strict().partial(),

  pages: z.object({
    pageStudents: triState,
    pageTeachers: triState,
    pageController: triState,
    pageRooms: triState,
    pageManage: triState,
    pageBulk: triState,
    bulkChatUi: z.boolean(),
    pageTimeTable: triState,
    pageSelector: triState,
    pageHostel: triState,
    pageTrust: triState,
    pageExport: triState,
    pageControl: triState,
    pageLogs: triState,
    pageEvents: triState
  }).strict().partial(),

  attendance: z.object({
    markAttendance: z.boolean(),
    liveSessions: z.boolean(),
    quickPass: z.boolean(),
    rotationCount: z.number().int().min(1).max(10),
    rotationTimeSec: z.number().int().min(5).max(600),
    qrIntervalSec: z.number().int().min(5).max(600),
    forwardToRep: z.boolean(),
    allowAttendanceEdit: z.boolean(),
    maxAttendanceBackdateDays: z.number().int().min(0).max(365),
    requirePeriodRemark: z.boolean(),
    autoLockAttendanceHours: z.number().int().min(0).max(720),
    defaultAttendanceStatus: z.enum(['Present', 'Absent', 'Late', 'Excused', 'Unmarked']),
    timetableMatch: z.enum(['off', 'warn', 'strict', 'allow', 'block']),
    forceTimetableSlots: z.boolean(),
    enforceAttendanceGeofence: z.boolean(),
    attendanceMaxRadiusM: z.number().min(10).max(50000),
    attendanceMaxAccuracyM: z.number().min(5).max(10000),
    lateMarks: z.boolean(),
    lateMarkMinutes: z.number().int().min(1).max(60)
  }).strict().partial(),

  teachers: z.object({
    annualLeaveQuota: z.number().int().min(0).max(120),
    casualLeaveAllowance: z.number().int().min(0).max(60),
    medicalLeaveAllowance: z.number().int().min(0).max(90),
    earnedLeaveAllowance: z.number().int().min(0).max(90),
    maxConsecutiveLeaveDays: z.number().int().min(1).max(90),
    medicalDocThresholdDays: z.number().int().min(1).max(30),
    requireSubstitution: z.boolean(),
    allowPeriodLeave: z.boolean(),
    allowSwaps: z.boolean(),
    carryForward: z.boolean(),
    autoEscalatePrincipal: z.boolean()
  }).strict().partial(),

  models: z.object({
    modelLeave: z.boolean(),
    modelStudentLeave: z.boolean(),
    modelStaffLeave: z.boolean(),
    modelGrievances: z.boolean(),
    modelArchive: z.boolean(),
    modelExams: z.boolean(),
    modelNotifications: z.boolean(),
    modelBackup: z.boolean(),
    modelUndo: z.boolean(),
    modelAddStudent: z.boolean(),
    modelExportSheet: z.boolean(),
    modelPersonalIcsExport: z.boolean(),
    moduleDelUseAdminPass: z.boolean(),
    requireHodApproval: z.boolean(),
    bulkMailCredentials: z.boolean(),
    modelSmartBoards: z.boolean(),
    modelBlendSubjects: z.boolean(),
    timetable: z.object({
      workspaceV2: z.boolean(),
      sharingLinks: z.boolean(),
      visualPublishDiff: z.boolean(),
      boardWsSync: z.boolean(),
      offlineDrafts: z.boolean(),
      conflictMatrix: z.boolean(),
      undoRedo: z.boolean(),
      smartFill: z.boolean(),
      attendanceLink: z.boolean(),
      hotfixLane: z.boolean(),
      productionReadOnly: z.boolean()
    }).strict().partial()
  }).strict().partial(),

  academic: z.object({
    academicYear: z.string().trim().regex(/^\d{4}-\d{4}$/, 'Expected YYYY-YYYY'),
    academicYearStart: z.string().trim().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Expected MM-DD'),
    currentSemesterType: z.enum(['Odd', 'Even', 'Summer', 'Special']),
    minAttendance: z.number().min(0).max(100),
    lowAttendanceThreshold: z.number().min(0).max(100),
    workingDays: z.number().int().min(1).max(7),
    periodsPerDay: z.number().int().min(1).max(20),
    fnPeriods: z.number().int().min(1).max(12),
    regulationMinAttendance: z.record(z.string().trim().regex(/^[A-Za-z0-9_-]{1,16}$/), z.number().min(0).max(100)),
    saturdayMode: z.enum(['Mode 1', 'Mode 2', 'separate', 'copy_weekday']),
    saturdaySubMode: z.string().trim().max(32),
    saturdayPlanner: z.record(z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/), z.string().trim().max(32))
  }).strict().partial(),

  security: z.object({
    allowSignIn: z.boolean(),
    forcePasswordChange: z.boolean(),
    requireStrongPassword: z.boolean(),
    sessionTimeout: z.boolean(),
    sessionTimeoutMins: z.number().int().min(5).max(1440),
    maxActiveSessionsPerUser: z.enum(['off', '1', '2']),
    teacherInactivityMins: z.number().int().min(1).max(1440),
    maxSessionLifetimeHours: z.number().int().min(1).max(720),
    studentDeviceSessionLifetimeDays: z.number().int().min(1).max(365),
    maxLoginAttempts: z.number().int().min(3).max(20),
    lockoutDurationMins: z.number().int().min(1).max(1440),
    quickLoginMax: z.number().int().min(3).max(50),
    quickLoginWindowMins: z.number().int().min(1).max(60),
    quickLoginBlockMins: z.number().int().min(1).max(1440),
    allowSubAdminLogs: z.boolean(),
    logRetentionDays: z.number().int().min(0).max(3650),
    loginLocationRequired: z.boolean(),
    loginLocationAccuracyCheck: z.boolean(),
    loginLocationMaxAccuracyM: z.number().min(10).max(50000),
    loginLocationMaxAgeSec: z.number().int().min(10).max(3600),
    sudoMfaRequired: z.boolean(),
    sudoAllowedIps: noCtrl(1000),
    sudoMaxSessionLifetimeHours: z.number().int().min(1).max(168),
    sudoSessionTimeoutMins: z.number().int().min(1).max(1440),
    sudoNotifyOnLogin: z.boolean(),
    sudoForcePasswordChangeDays: z.number().int().min(0).max(3650)
  }).strict().partial(),

  broadcast: z.object({
    defaultPopupDurationSec: z.number().int().min(1).max(300),
    autoExpireHours: z.number().int().min(1).max(720),
    allowTeacherBroadcasts: z.boolean(),
    systemBannerActive: z.boolean(),
    systemBannerMessage: noCtrl(2000),
    systemBannerCategory: z.string().trim().max(32),
    systemBannerLevel: z.string().trim().max(32),
    systemBannerEmergency: z.boolean(),
    systemBannerStatus: z.enum(['imp', 'normal', 'new']),
    systemBannerEndsAt: optNullableDate,
    systemBannerExpiresAt: optNullableDate,
    targetRoles: z.array(z.string().trim().max(32)).max(16),
    isForcedAll: z.boolean(),
    updatedAt: optNullableDate
  }).strict().partial(),

  advanced: z.object({
    debugMode: z.boolean(),
    multiAdminSession: z.boolean(),
    errorsCount: z.number().int().min(0).max(10000)
  }).strict().partial(),

  maintenance: z.object({
    active: z.boolean(),
    message: noCtrl(500),
    affectedRoles: z.array(z.enum(['student', 'teacher', 'admin', 'subadmin', 'superadmin', 'hod', 'advisor', 'warden'])).max(16),
    endTime: optNullableDate,
    startedAt: optNullableDate,
    scheduledWindowTrackId: noCtrl(64).nullable().optional(),
    headsUpMinutes: z.number().int().refine(v => [15, 30, 60].includes(v)),
    freezeMinutes: z.number().int().min(5).max(30),
    signOutMinutes: z.number().int().refine(v => [2, 5, 10].includes(v)),
    specialUsers: z.array(z.object({
      trackId: noCtrl(64),
      name: noCtrl(120).optional(),
      designation: noCtrl(120).optional(),
      deptCode: noCtrl(40).optional(),
      userId: noCtrl(64).nullable().optional(),
      teacherId: noCtrl(64).nullable().optional()
    }).strict()).max(5),
    originalEndTime: optNullableDate,
    extendedByMinutes: z.number().int().min(0).max(10080).nullable().optional(),
    extendedAt: optNullableDate,
    postBackOnlineUntil: optNullableDate,
    closingSummary: z.object({
      attendanceSavedCount: z.number().int().min(0).max(10000).optional(),
      jobsStoppedCount: z.number().int().min(0).max(10000).optional(),
      signOutCount: z.number().int().min(0).max(100000).optional(),
      signedOutAt: optNullableDate.optional()
    }).strict().nullable().optional()
  }).strict().partial(),

  controller: z.object({
    attendanceDeadlineMin: z.number().int().min(1).max(120),
    hardReminderEveryMin: z.number().int().min(1).max(120),
    campusGeofence: z.object({
      lat: z.number().min(-90).max(90).nullable(),
      lng: z.number().min(-180).max(180).nullable(),
      radiusM: z.number().min(10).max(50000)
    }).strict().partial(),
    lowPresencePct: z.number().min(0).max(100),
    baselineDropPts: z.number().min(0).max(100),
    defaulterPct: z.number().min(0).max(100),
    condonationBandPct: z.tuple([z.number().min(0).max(100), z.number().min(0).max(100)]),
    digestEveryMin: z.number().int().min(1).max(1440),
    dailyReportAt: hmTime,
    letterheadImage: optUrl.nullable()
  }).strict().partial(),

  controllerRights: z.object({
    principal: z.record(z.string().max(64), z.boolean()), hod: z.record(z.string().max(64), z.boolean()), actingHod: z.record(z.string().max(64), z.boolean())
  }).strict().partial(),

  studentLeave: z.object({
    maxDaysByStudent: z.number().int().min(1).max(90),
    backdateDays: z.number().int().min(0).max(90),
    certificateDueDays: z.number().int().min(1).max(90)
  }).strict().partial(),

  od: z.object({
    outcomeDueDays: z.number().int().min(1).max(90),
    outcomeReminderDay: z.number().int().min(1).max(90),
    scoreWeights: z.object({
      record: z.number().min(0).max(100),
      request: z.number().min(0).max(100)
    }).strict().partial()
  }).strict().partial(),

  events: z.object({
    enabled: z.boolean(),
    maxSpanDays: z.number().int().min(1).max(365),
    maxPastDays: z.number().int().min(0).max(365),
    maxMembers: z.number().int().min(1).max(10000),
    checkinFixDays: z.number().int().min(0).max(30)
  }).strict().partial(),

  approvals: z.object({
    remindAfterHours: z.number().int().min(1).max(720),
    escalateAfterHours: z.number().int().min(1).max(720)
  }).strict().partial(),

  substitution: z.object({
    expireBeforePeriodMin: z.number().int().min(0).max(1440),
    requireAcceptBeforeSubmit: z.boolean()
  }).strict().partial(),

  facultyLeave: z.object({
    principalReminderTimes: z.array(hmTime).max(12),
    emergencyReminderEveryMin: z.number().int().min(1).max(720)
  }).strict().partial(),

  evidence: z.object({
    maxMB: z.number().min(1).max(50),
    types: z.array(z.enum(['pdf', 'jpg', 'jpeg', 'png'])).min(1).max(10),
    driveSharedDriveId: idStr
  }).strict().partial(),

  hostel: z.object({
    rollCall: z.object({
      reminderAt: hmTime,
      open: hmTime,
      close: hmTime,
      verifyBy: hmTime
    }).strict().partial(),
    qrRotateSec: z.number().int().min(5).max(300),
    selfCheckIn: z.object({
      enabled: z.boolean(),
      requireBoundDevice: z.boolean(),
      requireGeofence: z.boolean(),
      spotCheckCount: z.number().int().min(0).max(100)
    }).strict().partial(),
    outing: z.object({
      enabled: z.boolean(),
      autoApprove: z.boolean(),
      sameDayOnly: z.boolean(),
      maxPerWeek: z.number().int().min(0).max(50),
      notDuringClassHours: z.boolean()
    }).strict().partial(),
    homeLeave: z.object({
      enabled: z.boolean(),
      daysPerMonth: z.number().int().min(0).max(31),
      blackoutDates: z.array(z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/)).max(100)
    }).strict().partial(),
    overdueGraceMin: z.number().int().min(0).max(1440),
    returnReminderBeforeMin: z.number().int().min(0).max(1440),
    retentionDays: z.number().int().min(1).max(3650)
  }).strict().partial(),

  device: z.object({
    requireRegisteredDevice: z.boolean(),
    studentSessionDays: z.number().int().min(1).max(365),
    credentialTtlMin: z.number().int().min(1).max(1440),
    credentialMaxAttempts: z.number().int().min(1).max(20),
    verifyCodeTtlMin: z.number().int().min(1).max(1440),
    verifyCodeMaxAttempts: z.number().int().min(1).max(20),
    replacementRequestsPerDay: z.number().int().min(1).max(20)
  }).strict().partial(),

  trust: z.object({
    enabled: z.boolean(),
    startScore: z.number().min(0).max(200),
    bands: z.object({
      normal: z.number().min(0).max(200),
      monitor: z.number().min(0).max(200),
      verify: z.number().min(0).max(200)
    }).strict().partial(),
    uninformedAbsencePenalty: z.number().min(0).max(100),
    frequentAbsenceThreshold: z.number().int().min(1).max(100),
    frequentAbsencePenalty: z.number().min(0).max(100),
    countApprovedLeaveInFrequency: z.boolean(),
    teacherDeniedPenalty: z.number().min(0).max(100),
    teacherDeniedLockDays: z.number().int().min(0).max(365),
    deviceShareAbsentDays: z.number().int().min(0).max(365),
    deviceShareLockDays: z.number().int().min(0).max(365),
    deviceShareAttendancePenaltyPct: z.number().min(0).max(100),
    disputeWindowDays: z.number().int().min(1).max(90),
    disputeBonusPct: z.number().min(0).max(100),
    deviceWeights: z.object({
      key: z.number().min(0).max(100),
      match: z.number().min(0).max(100),
      location: z.number().min(0).max(100),
      campusIp: z.number().min(0).max(100),
      spoofPenalty: z.number().min(0).max(100)
    }).strict().partial()
  }).strict().partial(),

  driveSync: z.object({
    enabled: z.boolean(),
    autoBackupSync: z.boolean(),
    backupSchedule: z.enum(['disabled', 'daily', 'weekly', 'monthly']),
    backupFolderId: idStr,
    bulkFolderId: idStr,
    archiveFolderId: idStr,
    evidenceFolderId: idStr,
    syncAttendanceReports: z.boolean(),
    syncSystemBackups: z.boolean(),
    syncFrequencyHours: z.number().int().min(1).max(720),
    retainCloudDays: z.number().int().min(1).max(3650),
    retentionDays: z.number().int().min(1).max(3650),
    serviceAccountEmail: optEmail
  }).strict().partial(),

  mailer: z.object({
    enabled: z.boolean(),
    provider: z.enum(['gmail_api', 'smtp', 'gmail', 'sendgrid', 'ses', 'none']),
    senderName: noCtrl(120),
    senderEmail: optEmail,
    fromName: noCtrl(120),
    fromEmail: optEmail,
    smtpHost: noCtrl(255),
    smtpPort: z.number().int().min(1).max(65535),
    smtpSecure: z.boolean(),
    smtpUser: noCtrl(254),
    smtpPass: noCtrl(512),
    notifyWelcomeCredentials: z.boolean(),
    notifyDefaulterAlerts: z.boolean(),
    notifyLeaveStatus: z.boolean(),
    notifySecurityAlerts: z.boolean(),
    notifySudoOnBackup: z.boolean(),
    notifyOnAbsence: z.boolean(),
    notifyOnLeaveStatus: z.boolean(),
    notifyOnSudoLogin: z.boolean()
  }).strict().partial(),

  grievances: z.object({
    dayStart: hmTime,
    dayEnd: hmTime,
    workingDays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    reopenDays: z.number().int().min(1).max(90),
    autoCloseDays: z.number().int().min(1).max(30),
    sla: z.object(Object.fromEntries(['Urgent', 'High', 'Normal', 'Low'].map(p => [p, z.object({
      replyHours: z.number().min(0.25).max(1000),
      resolveHours: z.number().min(0.25).max(2000)
    }).strict()]))).strict().partial()
  }).strict().partial(),

  backup: z.object({
    scheduleEnabled: z.boolean(),
    time: hmTime,
    keepLast: z.number().int().min(1).max(90),
    backupBeforeDelete: z.boolean(),
    emailReport: z.boolean()
  }).strict().partial(),

  timetableRulebook: z.object({
    rules: z.object(ruleBookFlagsShape).strict().partial(),
    updatedNote: noCtrl(400)
  }).strict().partial(),

  timetableTimingSets: z.object({
    sets: z.array(z.unknown()).max(8)
  }).strict().partial(),

  college_ips: z.union([
    z.array(z.string().trim().min(1).max(64).refine(validateIpRuleEntry, 'Invalid IP or CIDR rule')).max(100),
    z.object({
      ips: z.array(z.string().trim().min(1).max(64).refine(validateIpRuleEntry, 'Invalid IP or CIDR rule')).max(100)
    }).strict()
  ])
};

const VALID_SETTING_KEYS = new Set([
  ...Object.keys(DEFAULT_SETTINGS_MAP),
  'college_ips'
]);

function normalizeSettingInput(key, incomingValue) {
  if (incomingValue === null || incomingValue === undefined) {
    return incomingValue;
  }

  // Array-valued setting (e.g. college_ips): never spread into { ...arr }
  if (Array.isArray(incomingValue)) {
    return [...incomingValue];
  }

  let val = { ...incomingValue };

  // Unwrap accidental double-wrapping (e.g. { value: ... } or { [key]: ... })
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    if (val.value !== undefined && Object.keys(val).length === 1 && typeof val.value === 'object') {
      val = Array.isArray(val.value) ? [...val.value] : { ...val.value };
    }
    if (val[key] !== undefined && Object.keys(val).length === 1) {
      val = Array.isArray(val[key]) ? [...val[key]] : { ...val[key] };
    }
    delete val.key;
    delete val.card;
  }

  if (key === 'mailer' && val && typeof val === 'object') {
    if (val.smtpPass === '********' || val.smtpPass === '__MASKED__' || val.smtpPass === '[REDACTED]') {
      delete val.smtpPass;
    }
  }

  if (key === 'institution' && val && typeof val === 'object') {
    if (val.name !== undefined && val.institutionName === undefined) val.institutionName = val.name;
    if (val.collegeName !== undefined && val.institutionName === undefined) val.institutionName = val.collegeName;
    if (val.short !== undefined && val.institutionShort === undefined) val.institutionShort = val.short;
    if (val.tagline !== undefined && val.institutionTagline === undefined) val.institutionTagline = val.tagline;
    if (val.logoUrl !== undefined && val.institutionLogoUrl === undefined) val.institutionLogoUrl = val.logoUrl;
    if (val.logo1 !== undefined && val.institutionLogoUrl === undefined) val.institutionLogoUrl = val.logo1;
    if (val.logoUrl1 !== undefined && val.institutionLogoUrl === undefined) val.institutionLogoUrl = val.logoUrl1;
    if (val.logo2 !== undefined && val.institutionLogoUrl2 === undefined) val.institutionLogoUrl2 = val.logo2;
    if (val.logoUrl2 !== undefined && val.institutionLogoUrl2 === undefined) val.institutionLogoUrl2 = val.logoUrl2;
    if (val.logo3 !== undefined && val.institutionLogoUrl3 === undefined) val.institutionLogoUrl3 = val.logo3;
    if (val.logoUrl3 !== undefined && val.institutionLogoUrl3 === undefined) val.institutionLogoUrl3 = val.logoUrl3;
    if (val.principal !== undefined && val.principalName === undefined) val.principalName = val.principal;
    if (val.addr !== undefined && val.institutionAddress === undefined) val.institutionAddress = val.addr;
    if (val.email !== undefined && val.institutionEmail === undefined) val.institutionEmail = val.email;
    if (val.phone !== undefined && val.institutionPhone === undefined) val.institutionPhone = val.phone;
    if (val.web !== undefined && val.institutionWebsite === undefined) val.institutionWebsite = val.web;
    for (const k of ['name', 'collegeName', 'short', 'tagline', 'logoUrl', 'logo1', 'logoUrl1', 'logo2', 'logoUrl2', 'logo3', 'logoUrl3', 'principal', 'addr', 'email', 'phone', 'web']) delete val[k];
  } else if (key === 'academic' && val && typeof val === 'object') {
    if (val.year !== undefined && val.academicYear === undefined) val.academicYear = val.year;
    if (val.sem !== undefined && val.currentSemesterType === undefined) val.currentSemesterType = val.sem;
    if (val.minAtt !== undefined && val.minAttendance === undefined) val.minAttendance = Number(val.minAtt);
    if (val.wdays !== undefined && val.workingDays === undefined) val.workingDays = Number(val.wdays);
    for (const k of ['year', 'sem', 'minAtt', 'wdays']) delete val[k];
  } else if (key === 'security' && val && typeof val === 'object') {
    if (val.forcePw !== undefined && val.forcePasswordChange === undefined) val.forcePasswordChange = val.forcePw;
    if (val.strongPw !== undefined && val.requireStrongPassword === undefined) val.requireStrongPassword = val.strongPw;
    if (val.timeout !== undefined && val.sessionTimeout === undefined) val.sessionTimeout = val.timeout;
    if (val.timeoutMin !== undefined && val.sessionTimeoutMins === undefined) val.sessionTimeoutMins = Number(val.timeoutMin);
    if (val.maxLogin !== undefined && val.maxLoginAttempts === undefined) val.maxLoginAttempts = Number(val.maxLogin);
    for (const k of ['forcePw', 'strongPw', 'timeout', 'timeoutMin', 'maxLogin']) delete val[k];
  }

  return val;
}

const FORMAT_MESSAGES = {
  'Expected HH:mm time': 'Enter a time such as 09:30',
  'Invalid URL': 'Enter a web address that starts with https://',
  'Invalid date': 'Enter a date',
  'Invalid identifier': 'Use letters, numbers, dots and dashes only',
  'Invalid IANA timezone': 'Enter a time zone such as Asia/Kolkata',
  'Control characters not allowed': 'Remove the special characters that cannot be shown'
};

/** The rule that was broken, in words for the person at the form. */
function plainRule(issue) {
  if (issue.code === 'too_big' || issue.code === 'too_small') {
    const limit = issue.code === 'too_big' ? issue.maximum : issue.minimum;
    const word = issue.code === 'too_big' ? 'more' : 'less';
    if (issue.origin === 'string') return issue.code === 'too_small' && limit <= 1 ? 'This cannot be empty' : `Use no ${word === 'more' ? 'more' : 'fewer'} than ${limit} characters`;
    if (issue.origin === 'array') return `Use no ${word === 'more' ? 'more' : 'fewer'} than ${limit} entries`;
    return `This cannot be ${word} than ${limit}`;
  }
  if (issue.code === 'invalid_type') {
    if (issue.expected === 'int') return 'Enter a whole number';
    if (issue.expected === 'number') return 'Enter a number';
    return 'This value is not valid here';
  }
  if (issue.code === 'invalid_format' && issue.format === 'email') return 'Enter a valid email address';
  if (issue.code === 'invalid_value') return 'Choose one of the listed options';
  if (issue.code === 'invalid_union') {
    const first = (issue.errors || []).flat().find(e => e.code !== 'invalid_value');
    return first ? plainRule(first) : 'This value is not valid here';
  }
  if (issue.code === 'unrecognized_keys') return 'This setting is not known';
  return FORMAT_MESSAGES[issue.message] || issue.message;
}

function validateSettingDomain(key, incomingValue) {
  if (!VALID_SETTING_KEYS.has(key)) {
    return {
      ok: false,
      status: 400,
      error: 'Unknown setting domain',
      details: [{ path: 'key', code: 'invalid_key', message: 'Setting key is not recognized' }]
    };
  }
  const normalized = normalizeSettingInput(key, incomingValue);
  const schema = SETTINGS_SCHEMAS[key];
  const parsed = schema.safeParse(normalized);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: 'Validation failed',
      details: parsed.error.issues.map(i => ({
        path: i.path.join('.') || key,
        code: i.code,
        message: plainRule(i)
      }))
    };
  }
  return { ok: true, value: parsed.data };
}

module.exports = {
  SETTINGS_SCHEMAS,
  VALID_SETTING_KEYS,
  normalizeSettingInput,
  validateSettingDomain
};
