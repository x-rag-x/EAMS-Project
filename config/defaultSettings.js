// System settings default configurations and seed definitions
const { DEFAULT_RULES_MAP } = require('../public/js/shared/timetableRulebook.shared');
const { defaultAcademicYear } = require('../utils/yearFormat');

const DEFAULT_SETTINGS_MAP = {
  // Institution details configuration
  institution: {
    card: 'Institution Details',
    value: {
      institutionName: '',
      institutionShort: '',
      institutionTagline: '',
      institutionLogoUrl: '',
      institutionLogoUrl2: '',
      institutionLogoUrl3: '',
      collegeHeaderLogo: '',
      principalName: '',
      institutionAddress: '',
      institutionEmail: '',
      institutionPhone: '',
      institutionWebsite: '',
      timezone: 'Asia/Kolkata',
    }
  },

  // Pages and portal access control settings
  pages: {
    card: 'Pages & Portals',
    value: {
      pageStudents: 'enabled',
      pageTeachers: 'enabled',
      pageController: 'enabled',
      pageRooms: 'enabled',
      pageManage: 'enabled',
      pageBulk: 'enabled',
      bulkChatUi: true,
      pageTimeTable: 'enabled',
      pageSelector: 'enabled',
      pageHostel: 'enabled',
      pageTrust: 'enabled',
      pageExport: 'enabled',
      pageControl: 'enabled',
      pageLogs: 'enabled',
      pageEvents: 'enabled',
    }
  },

  // Attendance policy and session rules
  attendance: {
    card: 'Attendance Policy',
    value: {
      markAttendance: true,
      liveSessions: true,
      quickPass: true,
      rotationCount: 2,
      rotationTimeSec: 60,
      qrIntervalSec: 60,
      forwardToRep: true,
      allowAttendanceEdit: true,
      maxAttendanceBackdateDays: 3,
      requirePeriodRemark: false,
      autoLockAttendanceHours: 24,
      defaultAttendanceStatus: 'Present',
      timetableMatch: 'warn',
      forceTimetableSlots: false,
      enforceAttendanceGeofence: true,
      attendanceMaxRadiusM: 200,
      attendanceMaxAccuracyM: 100,
      lateMarks: true,         // marks signed on a phone without network (services/lateMark.js); always wait for the teacher
      lateMarkMinutes: 15,
    }
  },

  // Teachers Management and Faculty Leave Policies
  teachers: {
    card: 'Teachers Management',
    value: {
      annualLeaveQuota: 15,
      casualLeaveAllowance: 12,
      medicalLeaveAllowance: 10,
      earnedLeaveAllowance: 15,
      maxConsecutiveLeaveDays: 3,
      medicalDocThresholdDays: 3,
      requireSubstitution: true,
      allowPeriodLeave: true,
      allowSwaps: true,
      carryForward: true,
      autoEscalatePrincipal: false,
    }
  },

  // Module and feature toggle settings
  models: {
    card: 'Models & Features',
    value: {
      modelLeave: true,
      modelStudentLeave: true,
      modelStaffLeave: true,
      modelGrievances: true,
      modelArchive: false,
      modelExams: true,
      modelNotifications: true,
      modelBackup: true,
      modelUndo: true,
      modelAddStudent: true,
      modelExportSheet: true,
      modelPersonalIcsExport: false,
      moduleDelUseAdminPass: true,
      requireHodApproval: true,
      bulkMailCredentials: true,
      modelSmartBoards: true,
      modelBlendSubjects: false,
      timetable: {
        workspaceV2: true,
        sharingLinks: true,
        visualPublishDiff: true,
        boardWsSync: true,
        offlineDrafts: true,
        conflictMatrix: true,
        undoRedo: true,
        smartFill: true,
        attendanceLink: true,
        hotfixLane: true,
        productionReadOnly: true,
      },
    }
  },

  // Academic calendar and attendance thresholds
  academic: {
    card: 'Academic Settings',
    value: {
      academicYear: defaultAcademicYear(),
      academicYearStart: '06-01', // MM-DD on which the academic year begins (student attendance graph)
      currentSemesterType: 'Odd',
      minAttendance: 75,
      lowAttendanceThreshold: 65,
      workingDays: 6,
      periodsPerDay: 9,
      fnPeriods: 4,
      regulationMinAttendance: {},
      saturdayMode: 'Mode 1',
      saturdaySubMode: 'rotation',
      saturdayPlanner: {},
    }
  },

  // Password policy and security constraints
  security: {
    card: 'Password Policy',
    value: {
      allowSignIn: true,
      forcePasswordChange: true,
      requireStrongPassword: true,
      sessionTimeout: true,
      sessionTimeoutMins: 10,
      maxActiveSessionsPerUser: 'off',
      teacherInactivityMins: 10,
      maxSessionLifetimeHours: 24,
      studentDeviceSessionLifetimeDays: 15,
      maxLoginAttempts: 3,
      lockoutDurationMins: 15,
      quickLoginMax: 5,
      quickLoginWindowMins: 5,
      quickLoginBlockMins: 15,
      allowSubAdminLogs: false,
      logRetentionDays: 0,
      loginLocationRequired: true,
      loginLocationAccuracyCheck: true,
      loginLocationMaxAccuracyM: 2000,
      loginLocationMaxAgeSec: 300,
      sudoMfaRequired: false,
      sudoAllowedIps: '',
      sudoMaxSessionLifetimeHours: 8,
      sudoSessionTimeoutMins: 15,
      sudoNotifyOnLogin: true,
      sudoForcePasswordChangeDays: 90,
    }
  },

  // System broadcast popup configuration
  broadcast: {
    card: 'System Broadcasts',
    value: {
      defaultPopupDurationSec: 10,
      autoExpireHours: 24,
      allowTeacherBroadcasts: false,
      systemBannerActive: false,
      systemBannerMessage: '',
      systemBannerCategory: '',
      systemBannerLevel: 'info',
      systemBannerEmergency: false,
      systemBannerStatus: 'normal',
      systemBannerEndsAt: null,
      systemBannerExpiresAt: null,
      targetRoles: ['all'],
      isForcedAll: false,
      updatedAt: null,
    }
  },

  // Advanced system utilities and debugging flags
  advanced: {
    card: 'System Utilities',
    value: {
      debugMode: false,
      multiAdminSession: true,
      errorsCount: 20,
    }
  },

  // Operational maintenance mode configuration
  maintenance: {
    card: 'System Utilities',
    value: {
      active: false,
      message: 'System under maintenance. Please try again later.',
      affectedRoles: [],
      endTime: null,
      startedAt: null,
      scheduledWindowTrackId: null,
      headsUpMinutes: 30,
      freezeMinutes: 15,
      signOutMinutes: 5,
      specialUsers: [],
      originalEndTime: null,
      extendedByMinutes: 0,
      extendedAt: null,
      postBackOnlineUntil: null,
      closingSummary: null
    }
  },

  // EAMS Controller (Command Centre) configuration
  controller: {
    card: 'Controller Settings',
    value: {
      attendanceDeadlineMin: 10,
      hardReminderEveryMin: 5,
      campusGeofence: { lat: null, lng: null, radiusM: 400 },
      lowPresencePct: 50,
      baselineDropPts: 20,
      defaulterPct: 75,
      condonationBandPct: [65, 75],
      digestEveryMin: 30,
      dailyReportAt: '17:30',
      letterheadImage: null
    }
  },

  // Rights of the Principal, HOD and Acting HOD. Holds only what differs from services/controllerRights.js
  controllerRights: {
    card: 'Controller Rights',
    value: { principal: {}, hod: {}, actingHod: {} }
  },

  // Student Leave policy settings
  studentLeave: {
    card: 'Student Leave Policy',
    value: {
      maxDaysByStudent: 3,
      backdateDays: 3,
      certificateDueDays: 3
    }
  },

  // Student On-Duty (OD) settings
  od: {
    card: 'On-Duty (OD) Settings',
    value: {
      outcomeDueDays: 7,
      outcomeReminderDay: 5,
      scoreWeights: { record: 40, request: 60 }
    }
  },

  // Unified Approval Workflow engine timeouts
  approvals: {
    card: 'Approval Engine Settings',
    value: {
      remindAfterHours: 24,
      escalateAfterHours: 48
    }
  },

  // Faculty substitution rules
  substitution: {
    card: 'Faculty Substitution Settings',
    value: {
      expireBeforePeriodMin: 120,
      requireAcceptBeforeSubmit: false
    }
  },

  // Faculty leave reminders and emergency rules
  facultyLeave: {
    card: 'Faculty Leave Settings',
    value: {
      principalReminderTimes: ['16:00', '08:00'],
      emergencyReminderEveryMin: 30
    }
  },

  // Evidence files storage & Google Drive configuration
  evidence: {
    card: 'Evidence & Drive Storage',
    value: {
      maxMB: 5,
      types: ['pdf', 'jpg', 'png'],
      driveSharedDriveId: ''
    }
  },

  // Hostel attendance & roll-call configuration
  hostel: {
    card: 'Hostel Settings',
    value: {
      rollCall: { reminderAt: '20:45', open: '21:00', close: '21:45', verifyBy: '22:15' },
      qrRotateSec: 15,
      selfCheckIn: { enabled: true, requireBoundDevice: true, requireGeofence: true, spotCheckCount: 5 },
      outing: { enabled: true, autoApprove: true, sameDayOnly: true, maxPerWeek: 3, notDuringClassHours: true },
      homeLeave: { enabled: true, daysPerMonth: 6, blackoutDates: [] },
      overdueGraceMin: 120,
      returnReminderBeforeMin: 180,
      retentionDays: 730
    }
  },

  // Student device trust & registration settings
  device: {
    card: 'Trust & Devices',
    value: {
      requireRegisteredDevice: true,
      studentSessionDays: 15,
      credentialTtlMin: 10,
      credentialMaxAttempts: 5,
      verifyCodeTtlMin: 5,
      verifyCodeMaxAttempts: 3,
      replacementRequestsPerDay: 3,
    }
  },

  // Student trust score engine & rules
  trust: {
    card: 'Trust & Devices',
    value: {
      enabled: true,
      startScore: 100,
      bands: { normal: 80, monitor: 60, verify: 40 },
      uninformedAbsencePenalty: 2,
      frequentAbsenceThreshold: 6,
      frequentAbsencePenalty: 2,
      countApprovedLeaveInFrequency: false,
      teacherDeniedPenalty: 40,
      teacherDeniedLockDays: 2,
      deviceShareAbsentDays: 7,
      deviceShareLockDays: 15,
      deviceShareAttendancePenaltyPct: 5,
      disputeWindowDays: 7,
      disputeBonusPct: 2,
      deviceWeights: { key: 25, match: 10, location: 10, campusIp: 5, spoofPenalty: 10 },
    }
  },

  // Google Drive Cloud Synchronization & Backup
  driveSync: {
    card: 'Google Drive Sync',
    value: {
      enabled: true,
      autoBackupSync: true,
      backupSchedule: 'daily',
      backupFolderId: '10b4EV1DJ-ASRugnLjdIhjjuxeoZkPaUJ',
      bulkFolderId: '',
      archiveFolderId: '',
      evidenceFolderId: '1A05LHiBo_Nj0iglj0kY9iNEcq_FR3UOL',
      syncAttendanceReports: false,
      syncSystemBackups: false,
      syncFrequencyHours: 24,
      retainCloudDays: 30,
    }
  },

  // Outgoing Email & Notification Services
  mailer: {
    card: 'Mail Notifications',
    value: {
      enabled: true,
      provider: 'gmail_api',
      senderName: 'Muster Notifications',
      senderEmail: 'no-reply@institution.edu',
      smtpHost: '',
      smtpPort: 587,
      smtpSecure: false,
      smtpUser: '',
      smtpPass: '',
      notifyWelcomeCredentials: true,
      notifyDefaulterAlerts: true,
      notifyLeaveStatus: true,
      notifySecurityAlerts: true,
      notifySudoOnBackup: true,
    }
  },

  // Grievance desk: due targets count working hours between dayStart and dayEnd on workingDays (0 = Sunday)
  grievances: {
    card: 'Grievances',
    value: {
      dayStart: '09:00',
      dayEnd: '17:00',
      workingDays: [1, 2, 3, 4, 5, 6],
      reopenDays: 14,
      autoCloseDays: 3,
      sla: {
        Urgent: { replyHours: 1, resolveHours: 8 },
        High: { replyHours: 4, resolveHours: 24 },
        Normal: { replyHours: 8, resolveHours: 40 },
        Low: { replyHours: 16, resolveHours: 56 }
      }
    }
  },

  // Data & Safety backup schedule and pre-delete safety rules
  backup: {
    card: 'Data & Safety',
    value: {
      scheduleEnabled: true,
      time: '02:00',
      keepLast: 14,
      backupBeforeDelete: true,
      emailReport: true,
    }
  },

  // Timetable Rule Book rule enablement flags (149 canonical rules)
  timetableRulebook: {
    card: 'Timetable Rule Book',
    value: {
      rules: { ...DEFAULT_RULES_MAP },
      updatedNote: ''
    }
  },

  // Institutional Bell Timing Sets snapshot mirror (authoritative data in M.TimingSet)
  timetableTimingSets: {
    card: 'Timetable Rule Book',
    value: {
      sets: []
    }
  },

  // Campus Events settings
  events: {
    card: 'Events',
    value: {
      enabled: true,
      maxSpanDays: 120,
      maxPastDays: 60,
      maxMembers: 2000,
      checkinFixDays: 1
    }
  }
};

const DEFAULT_SETTINGS_LIST = Object.entries(DEFAULT_SETTINGS_MAP).map(([key, item]) => ({
  key,
  card: item.card,
  value: item.value,
}));

module.exports = {
  DEFAULT_SETTINGS_MAP,
  DEFAULT_SETTINGS_LIST,
};
