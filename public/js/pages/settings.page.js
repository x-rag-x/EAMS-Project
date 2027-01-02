// SETTINGS & SECURITY HUB CLIENT LOGIC
var TOKEN = getToken();
var currentUser = null;
var currentTab = 'institution';
var currentHistoryPage = 1;
var historySearchDebounce = null;
var dirtyState = false;

var SETTINGS_STATE = {
  institution: {},
  attendance: {},
  teachers: {},
  models: {},
  academic: {},
  security: {},
  driveSync: {},
  mailer: {},
  device: {},
  trust: {},
  broadcast: {},
  advanced: {},
};
window.SETTINGS_STATE = SETTINGS_STATE;

// ── Settings Live Sync Status Controller ──
function setSettingStatus(status, customText) {
  var badge = document.getElementById('setting-status');
  if (!badge) return;
  var textEl = document.getElementById('setting-status-text');
  badge.className = 'setting-sync-badge status-' + status;
  var label = customText;
  if (!label) {
    if (status === 'saved') label = 'Saved';
    else if (status === 'saving') label = 'Saving';
    else if (status === 'loading') label = 'Loading';
    else if (status === 'error') label = 'Error';
    else label = status;
  }
  if (textEl) textEl.textContent = label;
  if (status === 'saved') badge.title = 'All settings saved to database';
  else if (status === 'saving') badge.title = 'Saving settings to database…';
  else if (status === 'loading') badge.title = 'Loading settings configuration…';
  else if (status === 'error') badge.title = 'Settings sync error occurred';
}
window.setSettingStatus = setSettingStatus;

(function initSettings() {
  currentUser = getUser();
  if (!currentUser) return;

  hydrateUser();
  updateClock();
  setInterval(updateClock, 1000);

  // Check URL params for active tab
  var urlParams = window.MusterRoute.legacyParams();
  var tabParam = urlParams.get('tab') || 'institution';
  if (window.PageRoutes) window.PageRoutes.start(); // URL plan 7e: /settings/security
  else nav(tabParam);

  loadAllSettings().then(function () {
    trackDirtyInputs();
  });
})();

function hydrateUser() {
  var nameEl = document.getElementById('sb-name');
  var roleEl = document.getElementById('sb-role');
  var avEl = document.getElementById('sb-av');

  if (currentUser) {
    var name = currentUser.name || currentUser.fullName || currentUser.username || 'Admin';
    if (nameEl) nameEl.textContent = name;
    if (avEl) avEl.textContent = name.charAt(0).toUpperCase();

    if (roleEl) roleEl.textContent = currentUser.role === 'teacher' ? 'Faculty' : 'Admin';
  }
}

function updateClock() {
  var now = new Date();
  var clockEl = document.getElementById('top-time');
  if (clockEl) {
    clockEl.textContent = now.toLocaleTimeString('en-IN', {
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
  }
}

function goBackHub() {
  if (window.MusterSidebar) window.MusterSidebar.goHome();
}

// ─── SIDEBAR TOGGLE (Matching admin.html / admin.page.js) ─
function toggleAdminSidebar() {
  if (window.MusterSidebar) window.MusterSidebar.toggle();
}
window.toggleAdminSidebar = toggleAdminSidebar;
window.toggleSidebar = toggleAdminSidebar;

// Tab Navigation
function nav(tabName) {
  if (tabName === 'years') {
    window.location.href = '/manage/years';
    return;
  }
  if (tabName === 'pages') {
    window.location.href = '/control/pages';
    return;
  }
  var validTabs = ['institution', 'attendance', 'teachers', 'models', 'workflows', 'operations', 'security', 'trust', 'academic', 'broadcast', 'driveSync', 'mailer', 'history', 'advanced'];
  if (validTabs.indexOf(tabName) === -1) tabName = 'institution';
  currentTab = tabName;

  if (window.history && window.history.replaceState) {
    var url = window.MusterRoute.legacyUrl();
    url.searchParams.set('tab', tabName);
    window.MusterRouter.legacy(url); // URL plan 7e-7f: a tab change is a new history entry
  }

  document.querySelectorAll('.pg').forEach(function (el) { el.classList.remove('act'); });
  var targetPg = document.getElementById('pg-' + tabName);
  if (targetPg) targetPg.classList.add('act');

  document.querySelectorAll('.sb-item').forEach(function (btn) {
    btn.classList.remove('act');
    if (btn.getAttribute('onclick') && btn.getAttribute('onclick').indexOf("'" + tabName + "'") !== -1) {
      btn.classList.add('act');
    }
  });

  if (window.innerWidth <= 768 && window.MusterSidebar) window.MusterSidebar.closeDrawer();

  if (tabName === 'history') {
    loadHistory(1);
  }
  checkDirtyState();
}

// Baseline Snapshot Store for Accurate Dirty Tracking
var BASELINE_SNAPSHOT = window.BASELINE_SNAPSHOT || {};
window.BASELINE_SNAPSHOT = BASELINE_SNAPSHOT;
var ALL_SETTING_CARDS = ['institution', 'attendance', 'teachers', 'models', 'security', 'device', 'trust', 'academic', 'broadcast', 'advanced', 'driveSync', 'mailer', 'controller', 'studentLeave', 'od', 'approvals', 'substitution', 'facultyLeave', 'evidence', 'hostel', 'grievances', 'college_ips'];

function parseIntSafe(id, fallback) {
  var el = document.getElementById(id);
  if (!el || el.value === '' || el.value === null || el.value === undefined) return fallback;
  var parsed = parseInt(el.value, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function getCardValues(cardKey) {
  if (cardKey === 'institution') {
    return {
      institutionName: (document.getElementById('inst-name')?.value || '').trim(),
      institutionShort: (document.getElementById('inst-short')?.value || '').trim(),
      institutionTagline: (document.getElementById('inst-tagline')?.value || '').trim(),
      institutionAddress: (document.getElementById('inst-addr')?.value || '').trim(),
      institutionEmail: (document.getElementById('inst-email')?.value || '').trim(),
      institutionPhone: (document.getElementById('inst-phone')?.value || '').trim(),
      institutionWebsite: (document.getElementById('inst-web')?.value || '').trim(),
      institutionLogoUrl: (document.getElementById('inst-logo-url')?.value || '').trim(),
      institutionLogoUrl2: (document.getElementById('inst-logo-url-2')?.value || '').trim(),
      institutionLogoUrl3: (document.getElementById('inst-logo-url-3')?.value || '').trim(),
      collegeHeaderLogo: (document.getElementById('inst-college-header-logo')?.value || '').trim(),
      principalName: (document.getElementById('inst-principal-name')?.value || '').trim(),
      timezone: (document.getElementById('inst-timezone')?.value || 'Asia/Kolkata').trim() || 'Asia/Kolkata',
    };
  } else if (cardKey === 'attendance') {
    var rotSec = parseIntSafe('att-rotation-time', 60);
    var qrEl = document.getElementById('att-qr-interval');
    var qrSec = qrEl ? parseIntSafe('att-qr-interval', rotSec) : rotSec;
    return {
      markAttendance: document.getElementById('att-mark') ? document.getElementById('att-mark').checked : true,
      liveSessions: document.getElementById('att-live') ? document.getElementById('att-live').checked : true,
      quickPass: document.getElementById('att-quick-pass') ? document.getElementById('att-quick-pass').checked : true,
      rotationCount: parseIntSafe('att-rotation-count', 2),
      rotationTimeSec: rotSec,
      qrIntervalSec: qrSec,
      forwardToRep: document.getElementById('att-rep') ? document.getElementById('att-rep').checked : true,
      allowAttendanceEdit: document.getElementById('att-edit') ? document.getElementById('att-edit').checked : true,
      forceTimetableSlots: document.getElementById('att-force-timetable') ? document.getElementById('att-force-timetable').checked : false,
      timetableMatch: document.getElementById('att-timetable-match') ? document.getElementById('att-timetable-match').value : 'warn',
      requirePeriodRemark: document.getElementById('att-remark') ? document.getElementById('att-remark').checked : false,
      maxAttendanceBackdateDays: parseIntSafe('att-backdate', 0),
      autoLockAttendanceHours: parseIntSafe('att-autolock', 24),
      defaultAttendanceStatus: document.getElementById('att-default-status')?.value || 'Present',
      enforceAttendanceGeofence: document.getElementById('att-geofence') ? document.getElementById('att-geofence').checked : true,
      attendanceMaxRadiusM: parseIntSafe('att-max-radius', 200),
      attendanceMaxAccuracyM: parseIntSafe('att-max-accuracy', 100),
      lateMarks: document.getElementById('att-late-marks') ? document.getElementById('att-late-marks').checked : false,
      lateMarkMinutes: parseIntSafe('att-late-minutes', 15),
    };
  } else if (cardKey === 'teachers') {
    return {
      annualLeaveQuota: parseIntSafe('tch-leave-quota', 15),
      casualLeaveAllowance: parseIntSafe('tch-cl-quota', 12),
      medicalLeaveAllowance: parseIntSafe('tch-ml-quota', 10),
      earnedLeaveAllowance: parseIntSafe('tch-el-quota', 15),
      maxConsecutiveLeaveDays: parseIntSafe('tch-max-consecutive', 3),
      medicalDocThresholdDays: parseIntSafe('tch-med-threshold', 3),
      requireSubstitution: document.getElementById('tch-req-sub') ? document.getElementById('tch-req-sub').checked : true,
      allowPeriodLeave: document.getElementById('tch-allow-period') ? document.getElementById('tch-allow-period').checked : true,
      allowSwaps: document.getElementById('tch-allow-swaps') ? document.getElementById('tch-allow-swaps').checked : true,
      carryForward: document.getElementById('tch-carry-forward') ? document.getElementById('tch-carry-forward').checked : true,
      autoEscalatePrincipal: document.getElementById('tch-auto-escalate') ? document.getElementById('tch-auto-escalate').checked : false,
    };
  } else if (cardKey === 'models') {
    return {
      modelLeave: document.getElementById('mod-leave') ? document.getElementById('mod-leave').checked : true,
      modelGrievances: document.getElementById('mod-griev') ? document.getElementById('mod-griev').checked : true,
      modelArchive: document.getElementById('mod-archive') ? document.getElementById('mod-archive').checked : false,
      modelExams: document.getElementById('mod-exams') ? document.getElementById('mod-exams').checked : true,
      modelNotifications: document.getElementById('mod-notif') ? document.getElementById('mod-notif').checked : true,
      modelBackup: document.getElementById('mod-backup') ? document.getElementById('mod-backup').checked : true,
      modelUndo: document.getElementById('mod-undo') ? document.getElementById('mod-undo').checked : true,
      modelAddStudent: document.getElementById('mod-addstud') ? document.getElementById('mod-addstud').checked : true,
      modelExportSheet: document.getElementById('mod-export') ? document.getElementById('mod-export').checked : true,
      modelPersonalIcsExport: document.getElementById('mod-personal-ics') ? document.getElementById('mod-personal-ics').checked : false,
      moduleDelUseAdminPass: document.getElementById('mod-delpass') ? document.getElementById('mod-delpass').checked : true,
      requireHodApproval: document.getElementById('mod-hodapproval') ? document.getElementById('mod-hodapproval').checked : true,
      modelSmartBoards: document.getElementById('mod-smartboards') ? document.getElementById('mod-smartboards').checked : true,
      smartBoard: {
        displayStartTime: (document.getElementById('sb-display-start') && document.getElementById('sb-display-start').value) || '08:00',
        displayEndTime: (document.getElementById('sb-display-end') && document.getElementById('sb-display-end').value) || '17:00',
        burnInIntervalMin: Math.max(5, Math.min(60, Number(document.getElementById('sb-burnin-min') && document.getElementById('sb-burnin-min').value) || 15)),
        chimeEnabled: document.getElementById('sb-chime-enabled') ? document.getElementById('sb-chime-enabled').checked : true,
        showLiveAttendanceList: document.getElementById('sb-live-att-list') ? document.getElementById('sb-live-att-list').checked : true
      },
      modelBlendSubjects: document.getElementById('mod-blend-subjects') ? document.getElementById('mod-blend-subjects').checked : false,
      modelStudentLeave: document.getElementById('mod-student-leave') ? document.getElementById('mod-student-leave').checked : true,
      modelStaffLeave: document.getElementById('mod-staff-leave') ? document.getElementById('mod-staff-leave').checked : true,
      bulkMailCredentials: document.getElementById('mod-bulk-mail') ? document.getElementById('mod-bulk-mail').checked : true,
      timetable: {
        workspaceV2: document.getElementById('mod-tt-workspace') ? document.getElementById('mod-tt-workspace').checked : true,
        sharingLinks: document.getElementById('mod-tt-sharing') ? document.getElementById('mod-tt-sharing').checked : true,
        visualPublishDiff: document.getElementById('mod-tt-diff') ? document.getElementById('mod-tt-diff').checked : true,
        boardWsSync: document.getElementById('mod-tt-boardws') ? document.getElementById('mod-tt-boardws').checked : true,
        offlineDrafts: document.getElementById('mod-tt-offline') ? document.getElementById('mod-tt-offline').checked : true,
        conflictMatrix: document.getElementById('mod-tt-conflict') ? document.getElementById('mod-tt-conflict').checked : true,
        undoRedo: document.getElementById('mod-tt-undo') ? document.getElementById('mod-tt-undo').checked : true,
        smartFill: document.getElementById('mod-tt-smartfill') ? document.getElementById('mod-tt-smartfill').checked : true,
        attendanceLink: document.getElementById('mod-tt-attlink') ? document.getElementById('mod-tt-attlink').checked : true,
        productionReadOnly: document.getElementById('mod-tt-prodro') ? document.getElementById('mod-tt-prodro').checked : true,
      },
    };
  } else if (cardKey === 'security') {
    return {
      allowSignIn: document.getElementById('sec-allow-signin') ? document.getElementById('sec-allow-signin').checked : true,
      forcePasswordChange: document.getElementById('sec-forcepw') ? document.getElementById('sec-forcepw').checked : true,
      requireStrongPassword: document.getElementById('sec-strongpw') ? document.getElementById('sec-strongpw').checked : true,
      sessionTimeout: document.getElementById('sec-timeout') ? document.getElementById('sec-timeout').checked : true,
      maxActiveSessionsPerUser: (function () {
        var sel = document.querySelector('input[name="sec-max-active-sessions"]:checked');
        return sel && (sel.value === '1' || sel.value === '2') ? sel.value : 'off';
      })(),
      allowSubAdminLogs: document.getElementById('sec-subadmin-logs') ? document.getElementById('sec-subadmin-logs').checked : false,
      sessionTimeoutMins: parseIntSafe('sec-timeout-mins', 10),
      teacherInactivityMins: parseIntSafe('sec-teacher-inactivity', 10),
      maxSessionLifetimeHours: parseIntSafe('sec-max-session-hours', 24),
      studentDeviceSessionLifetimeDays: parseIntSafe('sec-student-device-days', 15),
      maxLoginAttempts: parseIntSafe('sec-maxlogin', 3),
      lockoutDurationMins: parseIntSafe('sec-lockout-mins', 15),
      quickLoginMax: parseIntSafe('sec-quick-max', 5),
      quickLoginWindowMins: parseIntSafe('sec-quick-window', 5),
      quickLoginBlockMins: parseIntSafe('sec-quick-block', 15),
      logRetentionDays: parseIntSafe('sec-log-retention', 0),
      loginLocationRequired: document.getElementById('sec-loc-required') ? document.getElementById('sec-loc-required').checked : true,
      loginLocationAccuracyCheck: document.getElementById('sec-loc-acc-check') ? document.getElementById('sec-loc-acc-check').checked : true,
      loginLocationMaxAccuracyM: parseIntSafe('sec-loc-max-acc', 2000),
      loginLocationMaxAgeSec: parseIntSafe('sec-loc-max-age', 300),
      sudoMfaRequired: document.getElementById('sec-sudo-mfa') ? document.getElementById('sec-sudo-mfa').checked : false,
      sudoNotifyOnLogin: document.getElementById('sec-sudo-notify') ? document.getElementById('sec-sudo-notify').checked : true,
      sudoAllowedIps: (document.getElementById('sec-sudo-ips')?.value || '').trim(),
      sudoSessionTimeoutMins: parseIntSafe('sec-sudo-timeout', 15),
      sudoMaxSessionLifetimeHours: parseIntSafe('sec-sudo-lifetime', 8),
      sudoForcePasswordChangeDays: parseIntSafe('sec-sudo-pw-days', 90)
    };
  } else if (cardKey === 'device') {
    return {
      requireRegisteredDevice: document.getElementById('dev-req-bound') ? document.getElementById('dev-req-bound').checked : true,
      studentSessionDays: parseIntSafe('dev-session-days', 15),
      credentialTtlMin: parseIntSafe('dev-cred-ttl', 10),
      credentialMaxAttempts: parseIntSafe('dev-cred-attempts', 5),
      verifyCodeTtlMin: parseIntSafe('dev-code-ttl', 5),
      verifyCodeMaxAttempts: parseIntSafe('dev-code-attempts', 3),
      replacementRequestsPerDay: parseIntSafe('dev-rep-limit', 3)
    };
  } else if (cardKey === 'trust') {
    return {
      enabled: document.getElementById('trust-enabled') ? document.getElementById('trust-enabled').checked : true,
      startScore: parseIntSafe('trust-start-score', 100),
      bands: {
        normal: parseIntSafe('trust-band-normal', 80),
        monitor: parseIntSafe('trust-band-monitor', 60),
        verify: parseIntSafe('trust-band-verify', 40)
      },
      uninformedAbsencePenalty: parseIntSafe('trust-uninformed-pen', 2),
      frequentAbsenceThreshold: parseIntSafe('trust-freq-thresh', 6),
      frequentAbsencePenalty: parseIntSafe('trust-freq-pen', 2),
      countApprovedLeaveInFrequency: document.getElementById('trust-leave-freq') ? document.getElementById('trust-leave-freq').checked : false,
      teacherDeniedPenalty: parseIntSafe('trust-denied-pen', 40),
      teacherDeniedLockDays: parseIntSafe('trust-denied-lock', 2),
      deviceShareAbsentDays: parseIntSafe('trust-share-absent', 7),
      deviceShareLockDays: parseIntSafe('trust-share-lock', 15),
      deviceShareAttendancePenaltyPct: parseIntSafe('trust-share-pct', 5),
      disputeWindowDays: parseIntSafe('trust-dispute-days', 7),
      disputeBonusPct: parseIntSafe('trust-dispute-bonus', 2),
      deviceWeights: {
        key: parseIntSafe('trust-wt-key', 25),
        match: parseIntSafe('trust-wt-match', 10),
        location: parseIntSafe('trust-wt-loc', 10),
        campusIp: parseIntSafe('trust-wt-ip', 5),
        spoofPenalty: parseIntSafe('trust-wt-spoof', 10)
      }
    };
  } else if (cardKey === 'academic') {
    var regMinMap = {};
    document.querySelectorAll('.reg-minatt-input').forEach(function(inp) {
      var code = inp.getAttribute('data-reg-code');
      if (code) {
        var parsedReg = parseInt(inp.value, 10);
        regMinMap[code] = (inp.value !== '' && !Number.isNaN(parsedReg)) ? parsedReg : 75;
      }
    });

    return {
      academicYear: (document.getElementById('acad-year')?.value || '').trim(),
      currentSemesterType: document.getElementById('acad-semtype')?.value || 'Odd',
      minAttendance: parseIntSafe('acad-minatt', 75),
      lowAttendanceThreshold: parseIntSafe('acad-lowatt', 65),
      workingDays: parseIntSafe('acad-workdays', 6),
      periodsPerDay: parseIntSafe('acad-periods', 9),
      academicYearStart: (document.getElementById('acad-year-start')?.value || '06-01').trim(),
      fnPeriods: parseIntSafe('acad-fn-periods', 4),
      saturdayMode: document.getElementById('acad-saturday-mode')?.value || 'Mode 1',
      saturdaySubMode: document.getElementById('acad-saturday-submode')?.value || 'rotation',
      regulationMinAttendance: regMinMap,
    };
  } else if (cardKey === 'broadcast') {
    return {
      defaultPopupDurationSec: parseIntSafe('bcast-duration', 10),
      autoExpireHours: parseIntSafe('bcast-expire', 24),
      allowTeacherBroadcasts: document.getElementById('bcast-teacher-allow') ? document.getElementById('bcast-teacher-allow').checked : false,
    };
  } else if (cardKey === 'advanced') {
    return {
      debugMode: document.getElementById('adv-debug') ? document.getElementById('adv-debug').checked : false,
      multiAdminSession: document.getElementById('adv-multisess') ? document.getElementById('adv-multisess').checked : true,
      errorsCount: parseIntSafe('adv-errors-count', 20),
    };
  } else if (cardKey === 'driveSync') {
    return {
      enabled: document.getElementById('drive-enabled') ? document.getElementById('drive-enabled').checked : false,
      backupFolderId: (document.getElementById('drive-folder-id')?.value || '').trim(),
      evidenceFolderId: (document.getElementById('drive-evidence-folder-id')?.value || '').trim(),
      syncAttendanceReports: document.getElementById('drive-sync-att') ? document.getElementById('drive-sync-att').checked : true,
      syncSystemBackups: document.getElementById('drive-sync-backups') ? document.getElementById('drive-sync-backups').checked : true,
      serviceAccountEmail: (document.getElementById('drive-sa-email')?.value || '').trim(),
    };
  } else if (cardKey === 'mailer') {
    return {
      enabled: document.getElementById('mail-enabled') ? document.getElementById('mail-enabled').checked : false,
      provider: document.getElementById('mail-provider')?.value || 'smtp',
      fromName: (document.getElementById('mail-from-name')?.value || '').trim(),
      fromEmail: (document.getElementById('mail-from-email')?.value || '').trim(),
      smtpHost: (document.getElementById('mail-smtp-host')?.value || '').trim(),
      smtpPort: parseIntSafe('mail-smtp-port', 587),
      smtpSecure: document.getElementById('mail-smtp-secure') ? document.getElementById('mail-smtp-secure').checked : false,
      smtpUser: (document.getElementById('mail-smtp-user')?.value || '').trim(),
      smtpPass: (document.getElementById('mail-smtp-pass')?.value || '').trim(),
      notifyOnAbsence: document.getElementById('mail-notify-absence') ? document.getElementById('mail-notify-absence').checked : true,
      notifyOnLeaveStatus: document.getElementById('mail-notify-leave') ? document.getElementById('mail-notify-leave').checked : true,
      notifyOnSudoLogin: document.getElementById('mail-notify-sudo') ? document.getElementById('mail-notify-sudo').checked : true,
      notifySudoOnBackup: document.getElementById('mail-notify-backup') ? document.getElementById('mail-notify-backup').checked : true,
      notifyWelcomeCredentials: document.getElementById('mail-notify-welcome') ? document.getElementById('mail-notify-welcome').checked : true,
    };
  } else if (cardKey === 'controller') {
    return {
      attendanceDeadlineMin: parseIntSafe('ctrl-deadline', 10),
      hardReminderEveryMin: parseIntSafe('ctrl-hard-rem', 5),
      baselineDropPts: parseIntSafe('ctrl-baseline-drop', 5),
      defaulterPct: parseIntSafe('ctrl-defaulter-pct', 75),
      condonationBandPct: [parseIntSafe('ctrl-cond-min', 65), parseIntSafe('ctrl-cond-max', 75)],
    };
  } else if (cardKey === 'studentLeave') {
    return {
      maxDaysByStudent: parseIntSafe('stulv-max-days', 3),
      backdateDays: parseIntSafe('stulv-backdate', 3),
      certificateDueDays: parseIntSafe('stulv-cert-due', 3),
    };
  } else if (cardKey === 'evidence') {
    var rawTypes = (document.getElementById('evicfg-types')?.value || 'pdf, jpg, png')
      .split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean);
    return {
      maxMB: parseIntSafe('evicfg-max-mb', 5),
      types: rawTypes.length ? rawTypes : ['pdf', 'jpg', 'png'],
    };
  } else if (cardKey === 'od') {
    return {
      outcomeDueDays: parseIntSafe('odcfg-outcome-due', 7),
      outcomeReminderDay: parseIntSafe('odcfg-outcome-rem', 5),
      scoreWeights: {
        record: parseIntSafe('odcfg-wt-record', 40),
        request: parseIntSafe('odcfg-wt-request', 60),
      },
    };
  } else if (cardKey === 'approvals') {
    return {
      remindAfterHours: parseIntSafe('appr-remind-hrs', 24),
      escalateAfterHours: parseIntSafe('appr-esc-hrs', 48),
    };
  } else if (cardKey === 'facultyLeave') {
    var rawTimes = (document.getElementById('faclv-rem-times')?.value || '16:00, 08:00')
      .split(',').map(function (s) { return s.trim(); }).filter(function (s) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(s); });
    return {
      principalReminderTimes: rawTimes.length ? rawTimes : ['16:00', '08:00'],
      emergencyReminderEveryMin: parseIntSafe('faclv-emerg-rem', 30),
    };
  } else if (cardKey === 'substitution') {
    return {
      expireBeforePeriodMin: parseIntSafe('subcfg-expire-min', 120),
      requireAcceptBeforeSubmit: document.getElementById('subcfg-req-accept') ? document.getElementById('subcfg-req-accept').checked : false,
    };
  } else if (cardKey === 'hostel') {
    return {
      qrRotateSec: parseIntSafe('hst-qr-rotate', 15),
      selfCheckIn: {
        enabled: document.getElementById('hst-self-checkin') ? document.getElementById('hst-self-checkin').checked : true,
        spotCheckCount: parseIntSafe('hst-spot-check', 5),
      },
      outing: {
        enabled: document.getElementById('hst-outing') ? document.getElementById('hst-outing').checked : true,
      },
      homeLeave: {
        enabled: document.getElementById('hst-home-leave') ? document.getElementById('hst-home-leave').checked : true,
      },
    };
  } else if (cardKey === 'grievances') {
    return {
      slaDays: {
        Normal: parseIntSafe('grv-sla-normal', 7),
        High: parseIntSafe('grv-sla-high', 3),
      },
      slaUrgentHours: parseIntSafe('grv-sla-urgent', 24),
      autoCloseDays: parseIntSafe('grv-autoclose', 7),
      dueSoonHours: parseIntSafe('grv-duesoon', 24),
    };
  } else if (cardKey === 'college_ips') {
    return (document.getElementById('cip-list')?.value || '')
      .split(/[\n,]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  }
  return {};
}

function recordBaselineSnapshot(cardKey) {
  if (typeof BASELINE_SNAPSHOT !== 'object' || BASELINE_SNAPSHOT === null) {
    BASELINE_SNAPSHOT = {};
    window.BASELINE_SNAPSHOT = BASELINE_SNAPSHOT;
  }
  try {
    if (cardKey) {
      BASELINE_SNAPSHOT[cardKey] = JSON.stringify(getCardValues(cardKey));
    } else {
      ALL_SETTING_CARDS.forEach(function (c) {
        BASELINE_SNAPSHOT[c] = JSON.stringify(getCardValues(c));
      });
    }
  } catch (err) {
    console.warn('[recordBaselineSnapshot Warning]:', err);
  }
}

function getDirtyCards() {
  if (typeof BASELINE_SNAPSHOT !== 'object' || BASELINE_SNAPSHOT === null) {
    BASELINE_SNAPSHOT = {};
    window.BASELINE_SNAPSHOT = BASELINE_SNAPSHOT;
    return [];
  }
  var dirty = [];
  ALL_SETTING_CARDS.forEach(function (card) {
    if (!BASELINE_SNAPSHOT[card]) return;
    try {
      var current = JSON.stringify(getCardValues(card));
      if (current !== BASELINE_SNAPSHOT[card]) {
        dirty.push(card);
      }
    } catch (e) {
      console.warn('[getDirtyCards Warning on ' + card + ']:', e);
    }
  });
  return dirty;
}

function checkDirtyState() {
  var dirtyCards = getDirtyCards();
  dirtyState = dirtyCards.length > 0;
  var bar = document.getElementById('save-bar');
  if (bar) {
    if (dirtyState && currentTab !== 'history') {
      bar.classList.add('show');
    } else {
      bar.classList.remove('show');
    }
  }
}

function markDirty(dirty) {
  dirtyState = !!dirty;
  var bar = document.getElementById('save-bar');
  if (bar) {
    if (dirtyState && currentTab !== 'history') bar.classList.add('show');
    else bar.classList.remove('show');
  }
  if (!dirty) {
    recordBaselineSnapshot();
  }
  checkDirtyState();
}

// Load All Settings from MongoDB
function loadAllSettings() {
  setSettingStatus('loading', 'Loading');
  return apiCall('GET', '/settings')
    .then(function (data) {
      if (!data || data.error) {
        setSettingStatus('error', 'Error');
        if (typeof dbToast === 'function') dbToast('Loading your settings didn’t work. Check your connection and try again.', 'error');
        return;
      }

      // Institution
      var inst = data.institution || {};
      setVal('inst-name', inst.institutionName || '');
      setVal('inst-short', inst.institutionShort || '');
      setVal('inst-tagline', inst.institutionTagline || '');
      setVal('inst-addr', inst.institutionAddress || '');
      setVal('inst-email', inst.institutionEmail || '');
      setVal('inst-phone', inst.institutionPhone || '');
      setVal('inst-web', inst.institutionWebsite || '');
      setVal('inst-logo-url', inst.institutionLogoUrl || inst.logoUrl || '');
      setVal('inst-logo-url-2', inst.institutionLogoUrl2 || inst.logo2 || '');
      setVal('inst-logo-url-3', inst.institutionLogoUrl3 || inst.logo3 || '');
      if (typeof _syncCollegeHeaderLogoUI === 'function') _syncCollegeHeaderLogoUI(inst.collegeHeaderLogo || '');
      else setVal('inst-college-header-logo', inst.collegeHeaderLogo || '');
      setVal('inst-principal-name', inst.principalName || '');
      setVal('inst-timezone', inst.timezone || 'Asia/Kolkata');

      // Attendance
      var att = data.attendance || {};
      setChk('att-mark', att.markAttendance !== false);
      setChk('att-live', att.liveSessions !== false);
      setChk('att-quick-pass', att.quickPass !== false);
      setChk('att-rep', att.forwardToRep !== false);
      setChk('att-edit', att.allowAttendanceEdit !== false);
      setChk('att-force-timetable', !!att.forceTimetableSlots);
      setVal('att-timetable-match', att.timetableMatch || 'warn');
      setChk('att-remark', !!att.requirePeriodRemark);
      setVal('att-backdate', att.maxAttendanceBackdateDays !== undefined ? att.maxAttendanceBackdateDays : 3);
      setVal('att-autolock', att.autoLockAttendanceHours !== undefined ? att.autoLockAttendanceHours : 24);
      setVal('att-rotation-count', att.rotationCount !== undefined ? att.rotationCount : 2);
      var rotTime = att.rotationTimeSec !== undefined ? att.rotationTimeSec : (att.qrIntervalSec !== undefined ? att.qrIntervalSec : 60);
      setVal('att-rotation-time', rotTime);
      setVal('att-qr-interval', att.qrIntervalSec !== undefined ? att.qrIntervalSec : rotTime);
      setVal('att-default-status', att.defaultAttendanceStatus || 'Present');
      setChk('att-geofence', att.enforceAttendanceGeofence !== false);
      setVal('att-max-radius', att.attendanceMaxRadiusM !== undefined ? att.attendanceMaxRadiusM : 200);
      setVal('att-max-accuracy', att.attendanceMaxAccuracyM !== undefined ? att.attendanceMaxAccuracyM : 100);
      setChk('att-late-marks', att.lateMarks === true);
      setVal('att-late-minutes', att.lateMarkMinutes !== undefined ? att.lateMarkMinutes : 15);

      // Teachers Management
      var tch = data.teachers || {};
      setVal('tch-leave-quota', tch.annualLeaveQuota !== undefined ? tch.annualLeaveQuota : 15);
      setVal('tch-cl-quota', tch.casualLeaveAllowance !== undefined ? tch.casualLeaveAllowance : 12);
      setVal('tch-ml-quota', tch.medicalLeaveAllowance !== undefined ? tch.medicalLeaveAllowance : 10);
      setVal('tch-el-quota', tch.earnedLeaveAllowance !== undefined ? tch.earnedLeaveAllowance : 15);
      setVal('tch-max-consecutive', tch.maxConsecutiveLeaveDays !== undefined ? tch.maxConsecutiveLeaveDays : 3);
      setVal('tch-med-threshold', tch.medicalDocThresholdDays !== undefined ? tch.medicalDocThresholdDays : 3);
      setChk('tch-req-sub', tch.requireSubstitution !== false);
      setChk('tch-allow-period', tch.allowPeriodLeave !== false);
      setChk('tch-allow-swaps', tch.allowSwaps !== false);
      setChk('tch-carry-forward', tch.carryForward !== false);
      setChk('tch-auto-escalate', !!tch.autoEscalatePrincipal);

      // Models
      var mod = data.models || {};
      setChk('mod-leave', mod.modelLeave !== false);
      setChk('mod-griev', mod.modelGrievances !== false);
      setChk('mod-archive', mod.modelArchive === true);
      setChk('mod-exams', mod.modelExams !== false);
      setChk('mod-notif', mod.modelNotifications !== false);
      setChk('mod-backup', mod.modelBackup !== false);
      setChk('mod-undo', mod.modelUndo !== false);
      setChk('mod-addstud', mod.modelAddStudent !== false);
      setChk('mod-export', mod.modelExportSheet !== false);
  setChk('mod-personal-ics', mod.modelPersonalIcsExport === true);
      setChk('mod-delpass', mod.moduleDelUseAdminPass !== false);
      setChk('mod-hodapproval', mod.requireHodApproval !== false);
      setChk('mod-smartboards', mod.modelSmartBoards !== false);
      var msb = mod.smartBoard || {};
      if (document.getElementById('sb-display-start')) document.getElementById('sb-display-start').value = msb.displayStartTime || '08:00';
      if (document.getElementById('sb-display-end')) document.getElementById('sb-display-end').value = msb.displayEndTime || '17:00';
      if (document.getElementById('sb-burnin-min')) document.getElementById('sb-burnin-min').value = String(msb.burnInIntervalMin || 15);
      setChk('sb-chime-enabled', msb.chimeEnabled !== false);
      setChk('sb-live-att-list', msb.showLiveAttendanceList !== false);
      setChk('mod-blend-subjects', mod.modelBlendSubjects === true);
      setChk('mod-student-leave', mod.modelStudentLeave !== false);
      setChk('mod-staff-leave', mod.modelStaffLeave !== false);
      setChk('mod-bulk-mail', mod.bulkMailCredentials !== false);
      var mtt = mod.timetable || {};
      setChk('mod-tt-workspace', mtt.workspaceV2 !== false);
      setChk('mod-tt-sharing', mtt.sharingLinks !== false);
      setChk('mod-tt-diff', mtt.visualPublishDiff !== false);
      setChk('mod-tt-boardws', mtt.boardWsSync !== false);
      setChk('mod-tt-offline', mtt.offlineDrafts !== false);
      setChk('mod-tt-conflict', mtt.conflictMatrix !== false);
      setChk('mod-tt-undo', mtt.undoRedo !== false);
      setChk('mod-tt-smartfill', mtt.smartFill !== false);
      setChk('mod-tt-attlink', mtt.attendanceLink !== false);
      setChk('mod-tt-prodro', mtt.productionReadOnly !== false);

      // Security
      var sec = data.security || {};
      setChk('sec-allow-signin', sec.allowSignIn !== false);
      setChk('sec-forcepw', sec.forcePasswordChange !== false);
      setChk('sec-strongpw', sec.requireStrongPassword !== false);
      setChk('sec-timeout', sec.sessionTimeout !== false);
      (function () {
        var val = (sec.maxActiveSessionsPerUser === '1' || sec.maxActiveSessionsPerUser === '2') ? sec.maxActiveSessionsPerUser : 'off';
        var radio = document.querySelector('input[name="sec-max-active-sessions"][value="' + val + '"]');
        if (radio) radio.checked = true;
      })();
      setChk('sec-subadmin-logs', !!sec.allowSubAdminLogs);
      setVal('sec-timeout-mins', sec.sessionTimeoutMins !== undefined ? sec.sessionTimeoutMins : 10);
      setVal('sec-teacher-inactivity', sec.teacherInactivityMins !== undefined ? sec.teacherInactivityMins : 10);
      setVal('sec-max-session-hours', sec.maxSessionLifetimeHours !== undefined ? sec.maxSessionLifetimeHours : 24);
      setVal('sec-student-device-days', sec.studentDeviceSessionLifetimeDays !== undefined ? sec.studentDeviceSessionLifetimeDays : 15);
      setVal('sec-maxlogin', sec.maxLoginAttempts !== undefined ? sec.maxLoginAttempts : 3);
      setVal('sec-lockout-mins', sec.lockoutDurationMins !== undefined ? sec.lockoutDurationMins : 15);
      setVal('sec-quick-max', sec.quickLoginMax !== undefined ? sec.quickLoginMax : 5);
      setVal('sec-quick-window', sec.quickLoginWindowMins !== undefined ? sec.quickLoginWindowMins : 5);
      setVal('sec-quick-block', sec.quickLoginBlockMins !== undefined ? sec.quickLoginBlockMins : 15);
      setVal('sec-log-retention', sec.logRetentionDays !== undefined ? sec.logRetentionDays : 0);
      setChk('sec-loc-required', sec.loginLocationRequired !== false);
      setChk('sec-loc-acc-check', sec.loginLocationAccuracyCheck !== false);
      setVal('sec-loc-max-acc', sec.loginLocationMaxAccuracyM !== undefined ? sec.loginLocationMaxAccuracyM : 2000);
      setVal('sec-loc-max-age', sec.loginLocationMaxAgeSec !== undefined ? sec.loginLocationMaxAgeSec : 300);
      setChk('sec-sudo-mfa', !!sec.sudoMfaRequired);
      setChk('sec-sudo-notify', sec.sudoNotifyOnLogin !== false);
      setVal('sec-sudo-ips', sec.sudoAllowedIps || '');
      setVal('sec-sudo-timeout', sec.sudoSessionTimeoutMins !== undefined ? sec.sudoSessionTimeoutMins : 15);
      setVal('sec-sudo-lifetime', sec.sudoMaxSessionLifetimeHours !== undefined ? sec.sudoMaxSessionLifetimeHours : 8);
      setVal('sec-sudo-pw-days', sec.sudoForcePasswordChangeDays !== undefined ? sec.sudoForcePasswordChangeDays : 90);

      // Device Registration & Sessions
      var dev = data.device || {};
      setChk('dev-req-bound', dev.requireRegisteredDevice !== false);
      setVal('dev-session-days', dev.studentSessionDays !== undefined ? dev.studentSessionDays : 15);
      setVal('dev-cred-ttl', dev.credentialTtlMin !== undefined ? dev.credentialTtlMin : 10);
      setVal('dev-cred-attempts', dev.credentialMaxAttempts !== undefined ? dev.credentialMaxAttempts : 5);
      setVal('dev-code-ttl', dev.verifyCodeTtlMin !== undefined ? dev.verifyCodeTtlMin : 5);
      setVal('dev-code-attempts', dev.verifyCodeMaxAttempts !== undefined ? dev.verifyCodeMaxAttempts : 3);
      setVal('dev-rep-limit', dev.replacementRequestsPerDay !== undefined ? dev.replacementRequestsPerDay : 3);

      // Trust Score Engine
      var tr = data.trust || {};
      setChk('trust-enabled', tr.enabled !== false);
      setVal('trust-start-score', tr.startScore !== undefined ? tr.startScore : 100);
      setVal('trust-band-normal', tr.bands?.normal !== undefined ? tr.bands.normal : 80);
      setVal('trust-band-monitor', tr.bands?.monitor !== undefined ? tr.bands.monitor : 60);
      setVal('trust-band-verify', tr.bands?.verify !== undefined ? tr.bands.verify : 40);
      setVal('trust-uninformed-pen', tr.uninformedAbsencePenalty !== undefined ? tr.uninformedAbsencePenalty : 2);
      setVal('trust-freq-thresh', tr.frequentAbsenceThreshold !== undefined ? tr.frequentAbsenceThreshold : 6);
      setVal('trust-freq-pen', tr.frequentAbsencePenalty !== undefined ? tr.frequentAbsencePenalty : 2);
      setChk('trust-leave-freq', !!tr.countApprovedLeaveInFrequency);
      setVal('trust-denied-pen', tr.teacherDeniedPenalty !== undefined ? tr.teacherDeniedPenalty : 40);
      setVal('trust-denied-lock', tr.teacherDeniedLockDays !== undefined ? tr.teacherDeniedLockDays : 2);
      setVal('trust-share-absent', tr.deviceShareAbsentDays !== undefined ? tr.deviceShareAbsentDays : 7);
      setVal('trust-share-lock', tr.deviceShareLockDays !== undefined ? tr.deviceShareLockDays : 15);
      setVal('trust-share-pct', tr.deviceShareAttendancePenaltyPct !== undefined ? tr.deviceShareAttendancePenaltyPct : 5);
      setVal('trust-dispute-days', tr.disputeWindowDays !== undefined ? tr.disputeWindowDays : 7);
      setVal('trust-dispute-bonus', tr.disputeBonusPct !== undefined ? tr.disputeBonusPct : 2);
      setVal('trust-wt-key', tr.deviceWeights?.key !== undefined ? tr.deviceWeights.key : 25);
      setVal('trust-wt-match', tr.deviceWeights?.match !== undefined ? tr.deviceWeights.match : 10);
      setVal('trust-wt-loc', tr.deviceWeights?.location !== undefined ? tr.deviceWeights.location : 10);
      setVal('trust-wt-ip', tr.deviceWeights?.campusIp !== undefined ? tr.deviceWeights.campusIp : 5);
      setVal('trust-wt-spoof', tr.deviceWeights?.spoofPenalty !== undefined ? tr.deviceWeights.spoofPenalty : 10);

      // Academic
      var acad = data.academic || {};
      setVal('acad-year', acad.academicYear || '');
      setVal('acad-semtype', acad.currentSemesterType || 'Odd');
      var globalMin = acad.minAttendance !== undefined ? acad.minAttendance : 75;
      setVal('acad-minatt', globalMin);
      setVal('acad-lowatt', acad.lowAttendanceThreshold !== undefined ? acad.lowAttendanceThreshold : 65);
      setVal('acad-workdays', acad.workingDays !== undefined ? acad.workingDays : 6);
      setVal('acad-periods', acad.periodsPerDay !== undefined ? acad.periodsPerDay : 9);
      setVal('acad-year-start', acad.academicYearStart || '06-01');
      setVal('acad-fn-periods', acad.fnPeriods !== undefined ? acad.fnPeriods : 4);
      var satModeSel = document.getElementById('acad-saturday-mode');
      var storedSatMode = acad.saturdayMode || 'Mode 1';
      if (satModeSel && storedSatMode && !Array.from(satModeSel.options).some(function (o) { return o.value === storedSatMode; })) {
        var extraOpt = document.createElement('option');
        extraOpt.value = storedSatMode;
        extraOpt.textContent = storedSatMode;
        satModeSel.appendChild(extraOpt);
      }
      setVal('acad-saturday-mode', storedSatMode);
      setVal('acad-saturday-submode', acad.saturdaySubMode || 'rotation');

      var badge = document.getElementById('acad-global-min-badge');
      if (badge) badge.textContent = globalMin + '%';

      renderRegulationMinAttInputs(acad.regulationsList || [], acad.regulationMinAttendance || {});

      // Broadcast Settings
      var bcast = data.broadcast || {};
      setVal('bcast-duration', bcast.defaultPopupDurationSec !== undefined ? bcast.defaultPopupDurationSec : 10);
      setVal('bcast-expire', bcast.autoExpireHours !== undefined ? bcast.autoExpireHours : 24);
      setChk('bcast-teacher-allow', !!bcast.allowTeacherBroadcasts);

      // Advanced
      var adv = data.advanced || {};
      setChk('adv-debug', !!adv.debugMode);
      setChk('adv-multisess', adv.multiAdminSession !== false);
      setVal('adv-errors-count', adv.errorsCount !== undefined ? adv.errorsCount : 20);

      // Google Drive Sync
      var drive = data.driveSync || {};
      setChk('drive-enabled', !!drive.enabled);
      setVal('drive-folder-id', drive.backupFolderId || '');
      setVal('drive-evidence-folder-id', drive.evidenceFolderId || '');
      setChk('drive-sync-att', drive.syncAttendanceReports !== false);
      setChk('drive-sync-backups', drive.syncSystemBackups !== undefined ? drive.syncSystemBackups !== false : drive.autoBackupSync !== false);
      setVal('drive-sa-email', drive.serviceAccountEmail || '');
      showBackupPlan(data.backup || {});

      // Mail Notifications
      var mail = data.mailer || {};
      setChk('mail-enabled', !!mail.enabled);
      setVal('mail-provider', mail.provider || 'gmail_api');
      setVal('mail-from-name', mail.fromName !== undefined ? mail.fromName : (mail.senderName || ''));
      setVal('mail-from-email', mail.fromEmail !== undefined ? mail.fromEmail : (mail.senderEmail || ''));
      setVal('mail-smtp-host', mail.smtpHost || '');
      setVal('mail-smtp-port', mail.smtpPort !== undefined ? mail.smtpPort : 587);
      setChk('mail-smtp-secure', !!mail.smtpSecure);
      setVal('mail-smtp-user', mail.smtpUser || '');
      setVal('mail-smtp-pass', mail.smtpPass || '');
      setChk('mail-notify-absence', mail.notifyOnAbsence !== undefined ? !!mail.notifyOnAbsence : (mail.notifyDefaulterAlerts !== false));
      setChk('mail-notify-leave', mail.notifyOnLeaveStatus !== undefined ? !!mail.notifyOnLeaveStatus : (mail.notifyLeaveStatus !== false));
      setChk('mail-notify-sudo', mail.notifyOnSudoLogin !== undefined ? !!mail.notifyOnSudoLogin : (mail.notifySecurityAlerts !== false));
      setChk('mail-notify-backup', mail.notifySudoOnBackup !== false);
      setChk('mail-notify-welcome', mail.notifyWelcomeCredentials !== false);

      // Workflows & Operations Domains
      var stulv = data.studentLeave || {};
      setVal('stulv-max-days', stulv.maxDaysByStudent !== undefined ? stulv.maxDaysByStudent : 3);
      setVal('stulv-backdate', stulv.backdateDays !== undefined ? stulv.backdateDays : 3);
      setVal('stulv-cert-due', stulv.certificateDueDays !== undefined ? stulv.certificateDueDays : 3);

      var evicfg = data.evidence || {};
      setVal('evicfg-max-mb', evicfg.maxMB !== undefined ? evicfg.maxMB : 5);
      setVal('evicfg-types', Array.isArray(evicfg.types) ? evicfg.types.join(', ') : 'pdf, jpg, png');

      var odcfg = data.od || {};
      setVal('odcfg-outcome-due', odcfg.outcomeDueDays !== undefined ? odcfg.outcomeDueDays : 7);
      setVal('odcfg-outcome-rem', odcfg.outcomeReminderDay !== undefined ? odcfg.outcomeReminderDay : 5);
      setVal('odcfg-wt-record', odcfg.scoreWeights?.record !== undefined ? odcfg.scoreWeights.record : 40);
      setVal('odcfg-wt-request', odcfg.scoreWeights?.request !== undefined ? odcfg.scoreWeights.request : 60);

      var appr = data.approvals || {};
      setVal('appr-remind-hrs', appr.remindAfterHours !== undefined ? appr.remindAfterHours : 24);
      setVal('appr-esc-hrs', appr.escalateAfterHours !== undefined ? appr.escalateAfterHours : 48);

      var faclv = data.facultyLeave || {};
      setVal('faclv-rem-times', Array.isArray(faclv.principalReminderTimes) ? faclv.principalReminderTimes.join(', ') : '16:00, 08:00');
      setVal('faclv-emerg-rem', faclv.emergencyReminderEveryMin !== undefined ? faclv.emergencyReminderEveryMin : 30);

      var subcfg = data.substitution || {};
      setVal('subcfg-expire-min', subcfg.expireBeforePeriodMin !== undefined ? subcfg.expireBeforePeriodMin : 120);
      setChk('subcfg-req-accept', !!subcfg.requireAcceptBeforeSubmit);

      var grv = data.grievances || {};
      setVal('grv-sla-normal', grv.slaDays?.Normal !== undefined ? grv.slaDays.Normal : 7);
      setVal('grv-sla-high', grv.slaDays?.High !== undefined ? grv.slaDays.High : 3);
      setVal('grv-sla-urgent', grv.slaUrgentHours !== undefined ? grv.slaUrgentHours : 24);
      setVal('grv-autoclose', grv.autoCloseDays !== undefined ? grv.autoCloseDays : 7);
      setVal('grv-duesoon', grv.dueSoonHours !== undefined ? grv.dueSoonHours : 24);

      var ctrl = data.controller || {};
      setVal('ctrl-deadline', ctrl.attendanceDeadlineMin !== undefined ? ctrl.attendanceDeadlineMin : 10);
      setVal('ctrl-hard-rem', ctrl.hardReminderEveryMin !== undefined ? ctrl.hardReminderEveryMin : 5);
      setVal('ctrl-baseline-drop', ctrl.baselineDropPts !== undefined ? ctrl.baselineDropPts : 5);
      showControllerMinimum();
      var cBand = Array.isArray(ctrl.condonationBandPct) ? ctrl.condonationBandPct : [65, 75];
      setVal('ctrl-cond-min', cBand[0] !== undefined ? cBand[0] : 65);

      var hst = data.hostel || {};
      setVal('hst-qr-rotate', hst.qrRotateSec !== undefined ? hst.qrRotateSec : 15);
      var hstSpot = hst.selfCheckIn && hst.selfCheckIn.spotCheckCount !== undefined ? hst.selfCheckIn.spotCheckCount : hst.spotCheckCount;
      setVal('hst-spot-check', hstSpot !== undefined ? hstSpot : 5);
      setChk('hst-self-checkin', hst.selfCheckIn !== false && (!hst.selfCheckIn || hst.selfCheckIn.enabled !== false));
      setChk('hst-outing', hst.outing !== false && (!hst.outing || hst.outing.enabled !== false));
      setChk('hst-home-leave', hst.homeLeave !== false && (!hst.homeLeave || hst.homeLeave.enabled !== false));

      setVal('cip-list', Array.isArray(data.college_ips) ? data.college_ips.join('\n') : '');

      recordBaselineSnapshot();
      setSettingStatus('saved', 'Saved');
      checkDirtyState();
      if (data.pages) syncPublishedPagesState(data.pages);
    })
    .catch(function (_dbErr) {
      setSettingStatus('error', 'Error');
      if (typeof dbToast === 'function') dbToast('We couldn’t load your settings just now', 'error', _dbErr);
    });
}

/** The Controller card shows the one minimum of the Academic card; it is changed there. */
function showControllerMinimum() {
  var minimum = document.getElementById('acad-minatt');
  setVal('ctrl-defaulter-pct', minimum ? minimum.value : '');
  setVal('ctrl-cond-max', minimum ? minimum.value : '');
}

function setVal(id, v) {
  var el = document.getElementById(id);
  if (el && v !== undefined && v !== null) {
    el.value = v;
    if (String(v).trim() !== '') el.removeAttribute('placeholder');
  }
}

function setChk(id, v) {
  var el = document.getElementById(id);
  if (el && v !== undefined) {
    el.checked = !!v;
    el.removeAttribute('placeholder');
  }
}

// ── Card Element Mapper & Restoration ──
/** The backup plan is set in Control; this page only shows it. */
function showBackupPlan(plan) {
  showBackupPlan.last = plan = plan || showBackupPlan.last || {};
  var stored = ['drive-enabled', 'drive-sync-backups'].every(function (id) { var el = document.getElementById(id); return !el || el.checked; });
  var set = function (id, text) { var el = document.getElementById(id); if (el) el.textContent = text; };
  set('drive-plan-when', plan.scheduleEnabled === false ? 'Off' : 'Every day at ' + (plan.time || '02:00'));
  set('drive-plan-keep', stored ? 'The last ' + (plan.keepLast || 14) + ' backups' : 'Nothing, because storing is off');
  set('drive-plan-mail', plan.emailReport === false ? 'Off' : 'On');
}

function getCardKeyForElement(el) {
  if (!el) return null;
  var id = el.id || '';
  if (id.startsWith('dev-')) return 'device';
  if (id.startsWith('trust-')) return 'trust';
  if (id.startsWith('inst-')) return 'institution';
  if (id.startsWith('att-')) return 'attendance';
  if (id.startsWith('tch-')) return 'teachers';
  if (id.startsWith('mod-')) return 'models';
  if (id.startsWith('sec-')) return 'security';
  if (id.startsWith('acad-') || el.classList.contains('reg-minatt-input')) return 'academic';
  if (id.startsWith('bcast-')) return 'broadcast';
  if (id.startsWith('drive-')) return 'driveSync';
  if (id.startsWith('mail-')) return 'mailer';
  if (id.startsWith('adv-')) return 'advanced';
  if (id.startsWith('ctrl-')) return 'controller';
  if (id.startsWith('stulv-')) return 'studentLeave';
  if (id.startsWith('odcfg-')) return 'od';
  if (id.startsWith('appr-')) return 'approvals';
  if (id.startsWith('subcfg-')) return 'substitution';
  if (id.startsWith('faclv-')) return 'facultyLeave';
  if (id.startsWith('evicfg-')) return 'evidence';
  if (id.startsWith('hst-')) return 'hostel';
  if (id.startsWith('grv-')) return 'grievances';
  if (id.startsWith('cip-')) return 'college_ips';

  var pg = el.closest('.pg');
  if (pg && pg.id) {
    var raw = pg.id.replace('pg-', '');
    if (raw === 'trust') {
      return id.startsWith('dev-') ? 'device' : 'trust';
    }
    return raw;
  }
  return null;
}
window.getCardKeyForElement = getCardKeyForElement;

function restoreCardValues(cardKey, snapshot) {
  if (!snapshot) return;
  var d;
  try {
    d = typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot;
  } catch (err) {
    console.warn('[restoreCardValues Parse Error]:', err);
    return;
  }
  if (!d) return;

  if (cardKey === 'institution') {
    setVal('inst-name', d.institutionName || '');
    setVal('inst-short', d.institutionShort || '');
    setVal('inst-tagline', d.institutionTagline || '');
    setVal('inst-addr', d.institutionAddress || '');
    setVal('inst-email', d.institutionEmail || '');
    setVal('inst-phone', d.institutionPhone || '');
    setVal('inst-web', d.institutionWebsite || '');
    setVal('inst-logo-url', d.institutionLogoUrl || d.logoUrl || '');
    setVal('inst-logo-url-2', d.institutionLogoUrl2 || d.logo2 || '');
    setVal('inst-logo-url-3', d.institutionLogoUrl3 || d.logo3 || '');
    if (typeof _syncCollegeHeaderLogoUI === 'function') _syncCollegeHeaderLogoUI(d.collegeHeaderLogo || '');
    else setVal('inst-college-header-logo', d.collegeHeaderLogo || '');
    setVal('inst-principal-name', d.principalName || '');
    setVal('inst-timezone', d.timezone || 'Asia/Kolkata');
  } else if (cardKey === 'attendance') {
    setChk('att-mark', d.markAttendance !== false);
    setChk('att-live', d.liveSessions !== false);
    setChk('att-quick-pass', d.quickPass !== false);
    setChk('att-rep', d.forwardToRep !== false);
    setChk('att-edit', d.allowAttendanceEdit !== false);
    setChk('att-force-timetable', !!d.forceTimetableSlots);
    setVal('att-timetable-match', d.timetableMatch || 'warn');
    setChk('att-remark', !!d.requirePeriodRemark);
    setVal('att-backdate', d.maxAttendanceBackdateDays !== undefined ? d.maxAttendanceBackdateDays : 3);
    setVal('att-autolock', d.autoLockAttendanceHours !== undefined ? d.autoLockAttendanceHours : 24);
    setVal('att-rotation-count', d.rotationCount !== undefined ? d.rotationCount : 2);
    setChk('att-geofence', d.enforceAttendanceGeofence !== false);
    setVal('att-max-radius', d.attendanceMaxRadiusM !== undefined ? d.attendanceMaxRadiusM : 200);
    setVal('att-max-accuracy', d.attendanceMaxAccuracyM !== undefined ? d.attendanceMaxAccuracyM : 100);
    setChk('att-late-marks', d.lateMarks === true);
    setVal('att-late-minutes', d.lateMarkMinutes !== undefined ? d.lateMarkMinutes : 15);
    var rot = d.rotationTimeSec !== undefined ? d.rotationTimeSec : (d.qrIntervalSec !== undefined ? d.qrIntervalSec : 60);
    setVal('att-rotation-time', rot);
    setVal('att-qr-interval', rot);
    setVal('att-default-status', d.defaultAttendanceStatus || 'Present');
  } else if (cardKey === 'teachers') {
    setVal('tch-leave-quota', d.annualLeaveQuota !== undefined ? d.annualLeaveQuota : 15);
    setVal('tch-cl-quota', d.casualLeaveAllowance !== undefined ? d.casualLeaveAllowance : 12);
    setVal('tch-ml-quota', d.medicalLeaveAllowance !== undefined ? d.medicalLeaveAllowance : 10);
    setVal('tch-el-quota', d.earnedLeaveAllowance !== undefined ? d.earnedLeaveAllowance : 15);
    setVal('tch-max-consecutive', d.maxConsecutiveLeaveDays !== undefined ? d.maxConsecutiveLeaveDays : 3);
    setVal('tch-med-threshold', d.medicalDocThresholdDays !== undefined ? d.medicalDocThresholdDays : 3);
    setChk('tch-req-sub', d.requireSubstitution !== false);
    setChk('tch-allow-period', d.allowPeriodLeave !== false);
    setChk('tch-allow-swaps', d.allowSwaps !== false);
    setChk('tch-carry-forward', d.carryForward !== false);
    setChk('tch-auto-escalate', !!d.autoEscalatePrincipal);
  } else if (cardKey === 'models') {
    setChk('mod-leave', d.modelLeave !== false);
    setChk('mod-griev', d.modelGrievances !== false);
    setChk('mod-archive', d.modelArchive === true);
    setChk('mod-exams', d.modelExams !== false);
    setChk('mod-notif', d.modelNotifications !== false);
    setChk('mod-backup', d.modelBackup !== false);
    setChk('mod-undo', d.modelUndo !== false);
    setChk('mod-addstud', d.modelAddStudent !== false);
    setChk('mod-export', d.modelExportSheet !== false);
  setChk('mod-personal-ics', d.modelPersonalIcsExport === true);
    setChk('mod-delpass', d.moduleDelUseAdminPass !== false);
    setChk('mod-hodapproval', d.requireHodApproval !== false);
    setChk('mod-smartboards', d.modelSmartBoards !== false);
    var dsb = d.smartBoard || {};
    if (document.getElementById('sb-display-start')) document.getElementById('sb-display-start').value = dsb.displayStartTime || '08:00';
    if (document.getElementById('sb-display-end')) document.getElementById('sb-display-end').value = dsb.displayEndTime || '17:00';
    if (document.getElementById('sb-burnin-min')) document.getElementById('sb-burnin-min').value = String(dsb.burnInIntervalMin || 15);
    setChk('sb-chime-enabled', dsb.chimeEnabled !== false);
    setChk('sb-live-att-list', dsb.showLiveAttendanceList !== false);
    setChk('mod-blend-subjects', d.modelBlendSubjects === true);
    setChk('mod-student-leave', d.modelStudentLeave !== false);
    setChk('mod-staff-leave', d.modelStaffLeave !== false);
    setChk('mod-bulk-mail', d.bulkMailCredentials !== false);
    if (d.timetable) {
      setChk('mod-tt-workspace-v2', d.timetable.workspaceV2 !== false);
      setChk('mod-tt-sharing', d.timetable.sharingLinks !== false);
      setChk('mod-tt-view-links', d.timetable.viewLinks !== false);
      setChk('mod-tt-live-editor', d.timetable.liveEditor !== false);
      setChk('mod-tt-autogen', d.timetable.autoGen !== false);
    }
  } else if (cardKey === 'security') {
    setChk('sec-allow-signin', d.allowSignIn !== false);
    setChk('sec-forcepw', d.forcePasswordChange !== false);
    setChk('sec-strongpw', d.requireStrongPassword !== false);
    setChk('sec-timeout', d.sessionTimeout !== false);
    (function () {
      var val = (d.maxActiveSessionsPerUser === '1' || d.maxActiveSessionsPerUser === '2') ? d.maxActiveSessionsPerUser : 'off';
      var radio = document.querySelector('input[name="sec-max-active-sessions"][value="' + val + '"]');
      if (radio) radio.checked = true;
    })();
    setChk('sec-subadmin-logs', !!d.allowSubAdminLogs);
    setVal('sec-timeout-mins', d.sessionTimeoutMins !== undefined ? d.sessionTimeoutMins : 10);
    setVal('sec-teacher-inactivity', d.teacherInactivityMins !== undefined ? d.teacherInactivityMins : 10);
    setVal('sec-max-session-hours', d.maxSessionLifetimeHours !== undefined ? d.maxSessionLifetimeHours : 24);
    setVal('sec-student-device-days', d.studentDeviceSessionLifetimeDays !== undefined ? d.studentDeviceSessionLifetimeDays : 15);
    setVal('sec-maxlogin', d.maxLoginAttempts !== undefined ? d.maxLoginAttempts : 3);
    setVal('sec-lockout-mins', d.lockoutDurationMins !== undefined ? d.lockoutDurationMins : 15);
    setVal('sec-quick-max', d.quickLoginMax !== undefined ? d.quickLoginMax : 5);
    setVal('sec-quick-window', d.quickLoginWindowMins !== undefined ? d.quickLoginWindowMins : 5);
    setVal('sec-quick-block', d.quickLoginBlockMins !== undefined ? d.quickLoginBlockMins : 15);
    setVal('sec-log-retention', d.logRetentionDays !== undefined ? d.logRetentionDays : 0);
    setChk('sec-loc-required', d.loginLocationRequired !== false);
    setChk('sec-loc-acc-check', d.loginLocationAccuracyCheck !== false);
    setVal('sec-loc-max-acc', d.loginLocationMaxAccuracyM !== undefined ? d.loginLocationMaxAccuracyM : 2000);
    setVal('sec-loc-max-age', d.loginLocationMaxAgeSec !== undefined ? d.loginLocationMaxAgeSec : 300);
    setChk('sec-sudo-mfa', !!d.sudoMfaRequired);
    setChk('sec-sudo-notify', d.sudoNotifyOnLogin !== false);
    setVal('sec-sudo-ips', d.sudoAllowedIps || '');
    setVal('sec-sudo-timeout', d.sudoSessionTimeoutMins !== undefined ? d.sudoSessionTimeoutMins : 30);
    setVal('sec-sudo-lifetime', d.sudoMaxSessionLifetimeHours !== undefined ? d.sudoMaxSessionLifetimeHours : 24);
    setVal('sec-sudo-pw-days', d.sudoForcePasswordChangeDays !== undefined ? d.sudoForcePasswordChangeDays : 90);
  } else if (cardKey === 'device') {
    setChk('dev-req-bound', d.requireRegisteredDevice !== false);
    setVal('dev-session-days', d.studentSessionDays !== undefined ? d.studentSessionDays : 15);
    setVal('dev-cred-ttl', d.credentialTtlMin !== undefined ? d.credentialTtlMin : 10);
    setVal('dev-cred-attempts', d.credentialMaxAttempts !== undefined ? d.credentialMaxAttempts : 5);
    setVal('dev-code-ttl', d.verifyCodeTtlMin !== undefined ? d.verifyCodeTtlMin : 5);
    setVal('dev-code-attempts', d.verifyCodeMaxAttempts !== undefined ? d.verifyCodeMaxAttempts : 3);
    setVal('dev-rep-limit', d.replacementRequestsPerDay !== undefined ? d.replacementRequestsPerDay : 3);
  } else if (cardKey === 'trust') {
    setChk('trust-enabled', d.enabled !== false);
    setVal('trust-start-score', d.startScore !== undefined ? d.startScore : 100);
    if (d.bands) {
      setVal('trust-band-normal', d.bands.normal !== undefined ? d.bands.normal : 80);
      setVal('trust-band-monitor', d.bands.monitor !== undefined ? d.bands.monitor : 60);
      setVal('trust-band-verify', d.bands.verify !== undefined ? d.bands.verify : 40);
    }
    setVal('trust-uninformed-pen', d.uninformedAbsencePenalty !== undefined ? d.uninformedAbsencePenalty : 2);
    setVal('trust-freq-thresh', d.frequentAbsenceThreshold !== undefined ? d.frequentAbsenceThreshold : 6);
    setVal('trust-freq-pen', d.frequentAbsencePenalty !== undefined ? d.frequentAbsencePenalty : 2);
    setChk('trust-leave-freq', !!d.countApprovedLeaveInFrequency);
    setVal('trust-denied-pen', d.teacherDeniedPenalty !== undefined ? d.teacherDeniedPenalty : 40);
    setVal('trust-denied-lock', d.teacherDeniedLockDays !== undefined ? d.teacherDeniedLockDays : 2);
    setVal('trust-share-absent', d.deviceShareAbsentDays !== undefined ? d.deviceShareAbsentDays : 7);
    setVal('trust-share-lock', d.deviceShareLockDays !== undefined ? d.deviceShareLockDays : 15);
    setVal('trust-share-pct', d.deviceShareAttendancePenaltyPct !== undefined ? d.deviceShareAttendancePenaltyPct : 5);
    setVal('trust-dispute-days', d.disputeWindowDays !== undefined ? d.disputeWindowDays : 7);
    setVal('trust-dispute-bonus', d.disputeBonusPct !== undefined ? d.disputeBonusPct : 2);
    if (d.deviceWeights) {
      setVal('trust-wt-key', d.deviceWeights.key !== undefined ? d.deviceWeights.key : 25);
      setVal('trust-wt-match', d.deviceWeights.match !== undefined ? d.deviceWeights.match : 10);
      setVal('trust-wt-loc', d.deviceWeights.location !== undefined ? d.deviceWeights.location : 10);
      setVal('trust-wt-ip', d.deviceWeights.campusIp !== undefined ? d.deviceWeights.campusIp : 5);
      setVal('trust-wt-spoof', d.deviceWeights.spoofPenalty !== undefined ? d.deviceWeights.spoofPenalty : 10);
    }
  } else if (cardKey === 'academic') {
    setVal('acad-year', d.academicYear || '');
    setVal('acad-year-start', d.academicYearStart || '');
    setVal('acad-semtype', d.currentSemesterType || 'Odd');
    setVal('acad-minatt', d.minAttendance !== undefined ? d.minAttendance : 75);
    setVal('acad-lowatt', d.lowAttendanceThreshold !== undefined ? d.lowAttendanceThreshold : 65);
    setVal('acad-workdays', d.workingDays !== undefined ? d.workingDays : 6);
    setVal('acad-periods', d.periodsPerDay !== undefined ? d.periodsPerDay : 9);
    setVal('acad-fn-periods', d.fnPeriods !== undefined ? d.fnPeriods : 4);
    setVal('acad-sat-mode', d.saturdayMode || 'Mode 1');
    setVal('acad-sat-submode', d.saturdaySubMode || 'alternate');
    if (d.regulationMinAttendance) {
      document.querySelectorAll('.reg-minatt-input').forEach(function (inp) {
        var code = inp.getAttribute('data-reg-code');
        if (code && d.regulationMinAttendance[code] !== undefined) {
          inp.value = d.regulationMinAttendance[code];
        }
      });
    }
  } else if (cardKey === 'broadcast') {
    setVal('bcast-duration', d.defaultPopupDurationSec !== undefined ? d.defaultPopupDurationSec : 10);
    setVal('bcast-expire', d.autoExpireHours !== undefined ? d.autoExpireHours : 24);
    setChk('bcast-teacher-allow', !!d.allowTeacherBroadcasts);
  } else if (cardKey === 'advanced') {
    setChk('adv-debug', !!d.debugMode);
    setChk('adv-multisess', d.multiAdminSession !== false);
    setVal('adv-errors-count', d.errorsCount !== undefined ? d.errorsCount : 20);
  } else if (cardKey === 'driveSync') {
    setChk('drive-enabled', !!d.enabled);
    setVal('drive-folder-id', d.backupFolderId || '');
    setVal('drive-evidence-folder-id', d.evidenceFolderId || '');
    setChk('drive-sync-att', d.syncAttendanceReports !== false);
    setChk('drive-sync-backups', d.syncSystemBackups !== undefined ? d.syncSystemBackups !== false : d.autoBackupSync !== false);
    setVal('drive-sa-email', d.serviceAccountEmail || '');
    showBackupPlan();
  } else if (cardKey === 'mailer') {
    setChk('mail-enabled', !!d.enabled);
    setVal('mail-provider', d.provider || 'gmail_api');
    setVal('mail-from-name', d.fromName !== undefined ? d.fromName : (d.senderName || ''));
    setVal('mail-from-email', d.fromEmail !== undefined ? d.fromEmail : (d.senderEmail || ''));
    setVal('mail-smtp-host', d.smtpHost || '');
    setVal('mail-smtp-port', d.smtpPort !== undefined ? d.smtpPort : 587);
    setChk('mail-smtp-secure', !!d.smtpSecure);
    setVal('mail-smtp-user', d.smtpUser || '');
    setVal('mail-smtp-pass', d.smtpPass || '');
    setChk('mail-notify-absence', d.notifyOnAbsence !== undefined ? !!d.notifyOnAbsence : (d.notifyDefaulterAlerts !== false));
    setChk('mail-notify-leave', d.notifyOnLeaveStatus !== undefined ? !!d.notifyOnLeaveStatus : (d.notifyLeaveStatus !== false));
    setChk('mail-notify-sudo', d.notifyOnSudoLogin !== undefined ? !!d.notifyOnSudoLogin : (d.notifySecurityAlerts !== false));
    setChk('mail-notify-backup', d.notifySudoOnBackup !== false);
    setChk('mail-notify-welcome', d.notifyWelcomeCredentials !== false);
  } else if (cardKey === 'controller') {
    setVal('ctrl-deadline', d.attendanceDeadlineMin !== undefined ? d.attendanceDeadlineMin : 10);
    setVal('ctrl-hard-rem', d.hardReminderEveryMin !== undefined ? d.hardReminderEveryMin : 5);
    setVal('ctrl-baseline-drop', d.baselineDropPts !== undefined ? d.baselineDropPts : 5);
    showControllerMinimum();
    if (Array.isArray(d.condonationBandPct)) {
      setVal('ctrl-cond-min', d.condonationBandPct[0] !== undefined ? d.condonationBandPct[0] : 65);
    }
  } else if (cardKey === 'studentLeave') {
    setVal('stulv-max-days', d.maxDaysByStudent !== undefined ? d.maxDaysByStudent : 3);
    setVal('stulv-backdate', d.backdateDays !== undefined ? d.backdateDays : 3);
    setVal('stulv-cert-due', d.certificateDueDays !== undefined ? d.certificateDueDays : 3);
  } else if (cardKey === 'evidence') {
    setVal('evicfg-max-mb', d.maxMB !== undefined ? d.maxMB : 5);
    setVal('evicfg-types', Array.isArray(d.types) ? d.types.join(', ') : 'pdf, jpg, png');
  } else if (cardKey === 'od') {
    setVal('odcfg-outcome-due', d.outcomeDueDays !== undefined ? d.outcomeDueDays : 7);
    setVal('odcfg-outcome-rem', d.outcomeReminderDay !== undefined ? d.outcomeReminderDay : 5);
    if (d.scoreWeights) {
      setVal('odcfg-wt-record', d.scoreWeights.record !== undefined ? d.scoreWeights.record : 40);
      setVal('odcfg-wt-request', d.scoreWeights.request !== undefined ? d.scoreWeights.request : 60);
    }
  } else if (cardKey === 'approvals') {
    setVal('appr-remind-hrs', d.remindAfterHours !== undefined ? d.remindAfterHours : 24);
    setVal('appr-esc-hrs', d.escalateAfterHours !== undefined ? d.escalateAfterHours : 48);
  } else if (cardKey === 'facultyLeave') {
    setVal('faclv-rem-times', Array.isArray(d.principalReminderTimes) ? d.principalReminderTimes.join(', ') : '16:00, 08:00');
    setVal('faclv-emerg-rem', d.emergencyReminderEveryMin !== undefined ? d.emergencyReminderEveryMin : 30);
  } else if (cardKey === 'substitution') {
    setVal('subcfg-expire-min', d.expireBeforePeriodMin !== undefined ? d.expireBeforePeriodMin : 120);
    setChk('subcfg-req-accept', !!d.requireAcceptBeforeSubmit);
  } else if (cardKey === 'hostel') {
    setVal('hst-qr-rotate', d.qrRotateSec !== undefined ? d.qrRotateSec : 15);
    var dHstSpot = d.selfCheckIn && d.selfCheckIn.spotCheckCount !== undefined ? d.selfCheckIn.spotCheckCount : d.spotCheckCount;
    setVal('hst-spot-check', dHstSpot !== undefined ? dHstSpot : 5);
    setChk('hst-self-checkin', d.selfCheckIn !== false && (!d.selfCheckIn || d.selfCheckIn.enabled !== false));
    setChk('hst-outing', d.outing !== false && (!d.outing || d.outing.enabled !== false));
    setChk('hst-home-leave', d.homeLeave !== false && (!d.homeLeave || d.homeLeave.enabled !== false));
  } else if (cardKey === 'grievances') {
    if (d.slaDays) {
      setVal('grv-sla-normal', d.slaDays.Normal !== undefined ? d.slaDays.Normal : 7);
      setVal('grv-sla-high', d.slaDays.High !== undefined ? d.slaDays.High : 3);
    }
    setVal('grv-sla-urgent', d.slaUrgentHours !== undefined ? d.slaUrgentHours : 24);
    setVal('grv-autoclose', d.autoCloseDays !== undefined ? d.autoCloseDays : 7);
    setVal('grv-duesoon', d.dueSoonHours !== undefined ? d.dueSoonHours : 24);
  } else if (cardKey === 'college_ips') {
    setVal('cip-list', Array.isArray(d) ? d.join('\n') : '');
  }
}
window.restoreCardValues = restoreCardValues;

// ── Auto-Save Coordinator with 5-Second ActionToast Undo ──
var pendingAutoSaveCards = new Set();
var autoSaveBaselineBeforeChange = {};
var autoSaveInputDebounceTimer = null;
var isAutoSaving = false;

function triggerAutoSaveForCard(cardKey, fieldName) {
  if (!cardKey) return;

  var currentValStr = JSON.stringify(getCardValues(cardKey));
  var baseValStr = BASELINE_SNAPSHOT[cardKey];
  if (baseValStr && currentValStr === baseValStr && !pendingAutoSaveCards.has(cardKey)) {
    return;
  }

  // Freeze baseline snapshot before uncommitted change
  if (!pendingAutoSaveCards.has(cardKey)) {
    autoSaveBaselineBeforeChange[cardKey] = baseValStr || currentValStr;
    pendingAutoSaveCards.add(cardKey);
  }

  // Update status immediately to Saving
  setSettingStatus('saving', 'Saving');

  var cardTitle = cardKey.charAt(0).toUpperCase() + cardKey.slice(1);
  var msg = fieldName
    ? (fieldName + ' changed. Auto-saving in 5s...')
    : (cardTitle + ' settings changed. Auto-saving in 5s...');

  if (typeof actionToast === 'function') {
    actionToast({
      title: 'Saving Settings',
      message: msg,
      duration: 5,
      confirmText: 'Undo',
      onConfirm: function () {
        commitAutoSave();
      },
      onCancel: function () {
        revertAutoSave();
      }
    });
  } else {
    setTimeout(commitAutoSave, 5000);
  }
}
window.triggerAutoSaveForCard = triggerAutoSaveForCard;

function syncPublishedPagesState(pagesPayload) {
  if (!pagesPayload) return;
  window._pubSettings = Object.assign({}, window._pubSettings || {}, {
    pages: Object.assign({}, (window._pubSettings && window._pubSettings.pages) || {}, pagesPayload)
  });
  if (window.Guard && typeof window.Guard.applyHiddenPagePolicies === 'function') {
    window.Guard.applyHiddenPagePolicies(window._pubSettings);
  }
}

function syncAfterSettingMutation(cardKey, payload) {
  if (cardKey === 'security' && payload) {
    try {
      sessionStorage.setItem('eams_session_timeout', payload.sessionTimeout !== false ? 'true' : 'false');
      sessionStorage.setItem('eams_session_timeout_mins', String(payload.sessionTimeoutMins !== undefined ? payload.sessionTimeoutMins : 10));
    } catch (e) {}
  }
  try {
    if (typeof BroadcastChannel === 'function') {
      var bc = new BroadcastChannel('muster_settings');
      bc.postMessage({ type: 'settings.changed', key: cardKey || 'all', ts: Date.now() });
      bc.close();
    }
  } catch (e) {}
  if (window.Guard && typeof window.Guard.refreshSettings === 'function') {
    window.Guard.refreshSettings({ source: 'settings', key: cardKey || 'all' });
  }
}

function getChangedCardFields(cardKey, payload) {
  if (!payload || typeof payload !== 'object') return payload;
  var baseStr = BASELINE_SNAPSHOT && BASELINE_SNAPSHOT[cardKey];
  if (!baseStr) return payload;
  var base;
  try { base = JSON.parse(baseStr); } catch (_) { return payload; }
  if (!base || typeof base !== 'object') return payload;
  var diff = {};
  Object.keys(payload).forEach(function (k) {
    if (JSON.stringify(payload[k]) !== JSON.stringify(base[k])) {
      diff[k] = payload[k];
    }
  });
  return diff;
}

function getFieldLabel(target) {
  if (!target) return '';
  var formGroup = target.closest('.form-group') || target.closest('.toggle-row');
  if (formGroup) {
    var labelEl = formGroup.querySelector('.form-label') || formGroup.querySelector('.toggle-label');
    if (labelEl) {
      var clone = labelEl.cloneNode(true);
      clone.querySelectorAll('.key-label').forEach(function (k) { k.remove(); });
      var txt = clone.textContent.replace(/\s+/g, ' ').trim();
      if (txt) return txt;
    }
  }
  return target.id || '';
}

/** The input of a card that carries this settings key; the key stands in the label. */
function settingInput(cardKey, key) {
  return Array.from(document.querySelectorAll('.key-label')).filter(function (k) { return k.textContent.trim() === key; }).map(function (k) {
    var group = k.closest('.form-group') || k.closest('.toggle-row');
    return group && group.querySelector('input, select, textarea');
  }).find(function (el) { return el && getCardKeyForElement(el) === cardKey; });
}

function clearSettingErrors(cardKey) {
  document.querySelectorAll('[aria-invalid="true"]').forEach(function (el) {
    if (getCardKeyForElement(el) === cardKey) window.FieldRules.clearFieldErrors(el.parentNode);
  });
}

/** Writes each reason under its field and returns the sentence for the message on top. */
function _formatSettingsError(res, cardKey) {
  var problems = (res && (res.fields || res.details)) || [];
  if (!Array.isArray(problems) || !problems.length) return (res && res.error) || 'Failed to save settings';
  return problems.map(function (f) {
    var path = String(f.path || '').replace(/^body\.(?:value\.)?/, '');
    var input = settingInput(cardKey, path) || settingInput(cardKey, path.split('.').pop());
    if (!input) return f.message || 'This value is not valid here';
    window.FieldRules.renderFieldErrors(input.parentNode, [{ path: input.id, message: f.message }]);
    return getFieldLabel(input) + ': ' + f.message;
  }).join(' · ');
}

/** Saves one card. A refusal comes back as a thrown error; its reasons are written under the fields. */
function putSetting(cardKey, value) {
  clearSettingErrors(cardKey);
  return apiCall('PUT', '/settings/' + cardKey, { value: value }).then(function (res) {
    if (res && res.error) throw Object.assign(new Error(res.error), { data: res });
    return res;
  }).catch(function (err) {
    if (err && err.data && (err.data.fields || err.data.details)) err.message = _formatSettingsError(err.data, cardKey);
    throw err;
  });
}

function commitAutoSave() {
  if (pendingAutoSaveCards.size === 0) {
    setSettingStatus('saved', 'Saved');
    return;
  }
  isAutoSaving = true;
  setSettingStatus('saving', 'Saving');
  var cardsToSave = Array.from(pendingAutoSaveCards);
  pendingAutoSaveCards.clear();
  autoSaveBaselineBeforeChange = {};

  var promises = cardsToSave.map(function (c) {
    var fullPayload = getCardValues(c);
    var changedPayload = getChangedCardFields(c, fullPayload);
    if (!changedPayload || Object.keys(changedPayload).length === 0) {
      return Promise.resolve(true);
    }
    return putSetting(c, changedPayload)
      .then(function () {
        recordBaselineSnapshot(c);
        return true;
      });
  });

  Promise.all(promises)
    .then(function () {
      isAutoSaving = false;
      setSettingStatus('saved', 'Saved');
      checkDirtyState();
      syncAfterSettingMutation(cardsToSave.length === 1 ? cardsToSave[0] : 'all', cardsToSave.length === 1 ? getCardValues(cardsToSave[0]) : null);
    })
    .catch(function (err) {
      isAutoSaving = false;
      console.error('[commitAutoSave Error]:', err);
      setSettingStatus('error', 'Error');
      if (typeof dbToast === 'function') {
        dbToast((err && err.message) || 'Something went wrong while saving your settings. Try again, or reload the page if it keeps happening.', 'error');
      }
    });
}
window.commitAutoSave = commitAutoSave;

function revertAutoSave() {
  var cardsToRevert = Array.from(pendingAutoSaveCards);
  pendingAutoSaveCards.clear();

  cardsToRevert.forEach(function (c) {
    var snap = autoSaveBaselineBeforeChange[c] || BASELINE_SNAPSHOT[c];
    if (snap) {
      restoreCardValues(c, snap);
    }
  });
  autoSaveBaselineBeforeChange = {};
  setSettingStatus('saved', 'Saved');
  if (typeof dbToast === 'function') {
    dbToast('Changes undone');
  }
  checkDirtyState();
}
window.revertAutoSave = revertAutoSave;

// Save Card Payload (kept for programmatic compatibility)
function saveCard(cardKey, opts) {
  if (!cardKey) return Promise.resolve(false);
  var isSilent = opts && opts.silent;
  var payload;
  try {
    payload = getCardValues(cardKey);
  } catch (err) {
    if (!isSilent && typeof dbToast === 'function') dbToast('Something went wrong while saving your settings', 'error', err);
    return Promise.resolve(false);
  }
  var cardTitle = cardKey.charAt(0).toUpperCase() + cardKey.slice(1);

  setSettingStatus('saving', 'Saving');

  var btn = (!isSilent && typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : null;
  var changedPayload = getChangedCardFields(cardKey, payload);
  var bodyPayload = (changedPayload && Object.keys(changedPayload).length > 0) ? changedPayload : payload;
  var task = function() {
    return putSetting(cardKey, bodyPayload)
      .then(function () {
        setSettingStatus('saved', 'Saved');
        syncAfterSettingMutation(cardKey, payload);
        try {
          recordBaselineSnapshot(cardKey);
          checkDirtyState();
        } catch (snapErr) {
          console.warn('[Snapshot Warning]:', snapErr);
        }
        return true;
      });
  };

  return (btn ? withBtn(btn, { busy: 'Saving…', done: 'Saved' }, task) : task())
    .catch(function (_dbErr) {
      setSettingStatus('error', 'Error');
      if (!isSilent && typeof dbToast === 'function') dbToast((_dbErr && _dbErr.message) || 'Something went wrong while saving your settings', 'error', _dbErr);
      return false;
    });
}

function saveCurrentTab() {
  var dirty = getDirtyCards();
  var btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.getElementById('btn-save-settings');
  var onTabSaveError = function () {
    setSettingStatus('error', 'Error');
    if (typeof dbToast === 'function') dbToast('Something went wrong while saving your settings. Try again, or reload the page if it keeps happening.', 'error');
  };
  if (dirty.length === 0) {
    if (currentTab === 'trust') {
      saveCard('device');
      saveCard('trust');
    } else if (currentTab === 'workflows') {
      withBtn(btn, { busy: 'Saving…', done: 'Saved' }, function() {
        return Promise.all(
          ['studentLeave', 'evidence', 'od', 'approvals', 'facultyLeave', 'substitution', 'grievances']
            .map(function (c) { return saveCard(c, { silent: true }); })
        ).then(function (results) {
          if (!results.every(Boolean)) {
            throw new Error('save_failed');
          }
          setSettingStatus('saved', 'Saved');
          return results;
        });
      }).catch(onTabSaveError);
    } else if (currentTab === 'operations') {
      withBtn(btn, { busy: 'Saving…', done: 'Saved' }, function() {
        return Promise.all(
          ['controller', 'hostel', 'college_ips']
            .map(function (c) { return saveCard(c, { silent: true }); })
        ).then(function (results) {
          if (!results.every(Boolean)) {
            throw new Error('save_failed');
          }
          setSettingStatus('saved', 'Saved');
          return results;
        });
      }).catch(onTabSaveError);
    } else if (currentTab !== 'history') {
      saveCard(currentTab);
    }
    return;
  }
  setSettingStatus('saving', 'Saving');
  withBtn(btn, { busy: 'Saving…', done: 'Saved' }, function() {
    var promises = dirty.map(function (c) { return saveCard(c, { silent: true }); });
    return Promise.all(promises).then(function (results) {
      var allSuccess = results.every(function (r) { return r === true; });
      if (!allSuccess) {
        checkDirtyState();
        throw new Error('save_failed');
      }
      setSettingStatus('saved', 'Saved');
      checkDirtyState();
      return results;
    });
  }).catch(onTabSaveError);
}

function discardChanges() {
  loadAllSettings();
}

// Dirty Form Tracker & Auto-Save Listener
function trackDirtyInputs() {
  function isIgnored(id) {
    return id === 'hist-search' || id === 'hist-card-filter' ||
      id === 'pw-cur' || id === 'pw-new' || id === 'pw-conf' ||
      id === 'reset-admin-pw';
  }

  // Handle immediate changes (toggles, selects, and text blur)
  document.addEventListener('change', function (e) {
    if (!e || !e.target) return;
    if (isIgnored(e.target.id)) return;
    if (!e.target.closest('.mc')) return;

    var card = getCardKeyForElement(e.target);
    if (card === 'driveSync') showBackupPlan();
    if (card) {
      triggerAutoSaveForCard(card, getFieldLabel(e.target));
    }
    checkDirtyState();
  });

  // Handle debounced typing for text and number inputs
  document.addEventListener('input', function (e) {
    if (!e || !e.target) return;
    if (isIgnored(e.target.id)) return;
    if (!e.target.closest('.mc')) return;
    if (e.target.type === 'checkbox' || e.target.type === 'radio' || e.target.tagName === 'SELECT') return;

    var card = getCardKeyForElement(e.target);
    if (!card) return;

    clearTimeout(autoSaveInputDebounceTimer);
    autoSaveInputDebounceTimer = setTimeout(function () {
      triggerAutoSaveForCard(card, getFieldLabel(e.target));
    }, 500);
    checkDirtyState();
  });
}

// Flush uncommitted saves if user navigates away
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('beforeunload', function (e) {
    if (pendingAutoSaveCards && pendingAutoSaveCards.size > 0) {
      if (typeof window._activeActionToastDismiss === 'function') {
        window._activeActionToastDismiss(true);
      }
    }
    if (dirtyState || (pendingAutoSaveCards && pendingAutoSaveCards.size > 0)) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}


// Change History & Audit Logs
function debounceHistorySearch() {
  clearTimeout(historySearchDebounce);
  historySearchDebounce = setTimeout(function () {
    loadHistory(1);
  }, 350);
}

function resetHistoryFilters() {
  var cardFilter = document.getElementById('hist-card-filter');
  var dateFilter = document.getElementById('hist-date-filter');
  var search = document.getElementById('hist-search');
  if (cardFilter) cardFilter.value = 'all';
  if (dateFilter) dateFilter.value = '';
  if (search) search.value = '';
  loadHistory(1);
}

function formatHistoryDateHeader(dateObj) {
  var now = new Date();
  var todayKey = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  var yesterdayKey = todayKey - 86400000;
  var targetKey = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate()).getTime();

  var dateFormatted = dateObj.toLocaleDateString('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  });

  if (targetKey === todayKey) {
    return {
      primary: 'Today',
      secondary: '· ' + dateFormatted
    };
  } else if (targetKey === yesterdayKey) {
    return {
      primary: 'Yesterday',
      secondary: '· ' + dateFormatted
    };
  } else {
    return {
      primary: dateFormatted,
      secondary: ''
    };
  }
}

function groupHistoryByDate(logs) {
  var groupsMap = new Map();
  logs.forEach(function (item) {
    var d = new Date(item.timestamp);
    if (isNaN(d.getTime())) d = new Date();
    var key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    if (!groupsMap.has(key)) {
      groupsMap.set(key, {
        date: d,
        items: []
      });
    }
    groupsMap.get(key).items.push(item);
  });
  return Array.from(groupsMap.values());
}

function loadHistory(page) {
  currentHistoryPage = page || 1;
  var container = document.getElementById('history-list-container');
  var cardFilterEl = document.getElementById('hist-card-filter');
  var dateFilterEl = document.getElementById('hist-date-filter');
  var searchEl = document.getElementById('hist-search');
  var resetBtn = document.getElementById('hist-reset-filters-btn');

  var cardFilter = cardFilterEl ? cardFilterEl.value : 'all';
  var dateFilter = dateFilterEl ? dateFilterEl.value.trim() : '';
  var search = searchEl ? searchEl.value.trim() : '';

  var hasFilter = (cardFilter && cardFilter !== 'all') || Boolean(dateFilter) || Boolean(search);
  if (resetBtn) resetBtn.style.display = hasFilter ? 'inline-flex' : 'none';

  if (container) {
    container.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.list(5) : '<div style="text-align:center;padding:30px;color:var(--tmu);">Loading audit records…</div>';
  }

  var qs = '?page=' + currentHistoryPage + '&limit=50';
  if (cardFilter && cardFilter !== 'all') qs += '&card=' + encodeURIComponent(cardFilter);
  if (dateFilter) qs += '&date=' + encodeURIComponent(dateFilter);
  if (search) qs += '&search=' + encodeURIComponent(search);

  apiCall('GET', '/settings/history' + qs)
    .then(function (data) {
      if (!data || !data.logs || data.logs.length === 0) {
        if (container) {
          container.innerHTML = '<div style="text-align:center;padding:40px;color:var(--tdi);font-size:13px;"><re-icon icon="inbox"></re-icon> No setting change records found matching your filter.</div>';
        }
        updatePagination(0, 1);
        return;
      }

      var dateGroups = groupHistoryByDate(data.logs);
      var html = dateGroups.map(function (grp) {
        var headerInfo = formatHistoryDateHeader(grp.date);
        var countLabel = grp.items.length + (grp.items.length === 1 ? ' change' : ' changes');

        var itemsHtml = grp.items.map(function (item) {
          var prevStr = formatDiffVal(item.previousValue);
          var nextStr = formatDiffVal(item.newValue);
          var timeStr = new Date(item.timestamp).toLocaleTimeString('en-IN', {
            hour: '2-digit', minute: '2-digit', second: '2-digit'
          });
          var authorName = item.updatedBy?.name || item.updatedBy?.username || 'Admin';
          var authorRole = (item.updatedBy?.role || 'admin').toUpperCase();

          return '<div class="history-card-item">' +
            '<div style="flex:1;">' +
            '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">' +
            '<span class="key-label" style="background:#eef2ff;color:#3730a3;">' + escapeHtml(item.card) + '</span>' +
            '<strong style="font-size:13.5px;color:var(--td);">' + escapeHtml(item.field) + '</strong>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:8px;font-size:12px;">' +
            '<span class="diff-tag diff-prev">' + escapeHtml(prevStr) + '</span>' +
            '<span style="color:var(--tdi);font-weight:700;"><re-icon icon="arrow-right"></re-icon></span>' +
            '<span class="diff-tag diff-next">' + escapeHtml(nextStr) + '</span>' +
            '</div>' +
            '</div>' +
            '<div style="text-align:right;">' +
            '<div style="font-size:12px;font-weight:600;color:var(--td);display:flex;align-items:center;gap:6px;justify-content:flex-end;">' +
            '<span>' + escapeHtml(authorName) + '</span>' +
            '<span class="sb-urole" style="font-size:9px;">' + escapeHtml(authorRole) + '</span>' +
            '</div>' +
            '<div style="font-size:11px;color:var(--tmu);margin-top:3px;font-family:\'JetBrains Mono\',monospace;display:flex;align-items:center;gap:4px;justify-content:flex-end;">' +
            '<re-icon icon="timer" size="12"></re-icon> ' + escapeHtml(timeStr) +
            '</div>' +
            '</div>' +
            '</div>';
        }).join('');

        return '<div class="history-date-group">' +
          '<div class="history-date-header">' +
          '<div class="history-date-left">' +
          '<span class="history-date-icon"><re-icon icon="calendar" size="16"></re-icon></span>' +
          '<span class="history-date-primary">' + escapeHtml(headerInfo.primary) + '</span>' +
          (headerInfo.secondary ? '<span class="history-date-secondary">' + escapeHtml(headerInfo.secondary) + '</span>' : '') +
          '</div>' +
          '<span class="history-date-badge">' + escapeHtml(countLabel) + '</span>' +
          '</div>' +
          '<div class="history-date-items">' +
          itemsHtml +
          '</div>' +
          '</div>';
      }).join('');

      if (container) container.innerHTML = html;
      updatePagination(data.total, data.pages);
    })
    .catch(function () {
      if (typeof dbToast === 'function') {
        dbToast('Something went wrong while loading the change history. Try again, or reload the page if it keeps happening.', 'error');
      }
      if (container) {
        container.innerHTML = '<div style="text-align:center;padding:30px;color:#dc2626;"><re-icon icon="x-circle"></re-icon> Could not load change history.</div>';
      }
    });
}

function formatDiffVal(val) {
  if (val === null || val === undefined) return 'None';
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function updatePagination(total, totalPages) {
  var infoEl = document.getElementById('hist-page-info');
  var prevBtn = document.getElementById('hist-prev-btn');
  var nextBtn = document.getElementById('hist-next-btn');

  if (infoEl) infoEl.textContent = 'Showing page ' + currentHistoryPage + ' of ' + Math.max(1, totalPages) + ' (' + total + ' changes total)';
  if (prevBtn) prevBtn.disabled = currentHistoryPage <= 1;
  if (nextBtn) nextBtn.disabled = currentHistoryPage >= totalPages;
}

function histChangePage(delta) {
  loadHistory(currentHistoryPage + delta);
}

// Admin Password Reset
function changeAdminPassword(btnEl) {
  var cur = document.getElementById('pw-cur').value.trim();
  var nw = document.getElementById('pw-new').value.trim();
  var conf = document.getElementById('pw-conf').value.trim();

  if (!cur || !nw || !conf) {
    dbToast('Please fill all password fields', 'warn');
    return;
  }
  if (nw.length < 8) {
    dbToast('New password must be at least 8 characters', 'warn');
    return;
  }
  if (nw !== conf) {
    dbToast('New passwords do not match', 'warn');
    return;
  }

  var btn = btnEl || document.querySelector('[onclick*="changeAdminPassword"]');
  withBtn(btn, {
    busy: 'Updating Password…',
    done: 'Password Updated'
  }, function() {
    return apiCall('POST', '/auth/change-password', { currentPassword: cur, newPassword: nw })
      .then(function (res) {
        if (res && res.error) {
          throw new Error(res.error);
        }
        document.getElementById('pw-cur').value = '';
        document.getElementById('pw-new').value = '';
        document.getElementById('pw-conf').value = '';
        return res;
      });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Changing the password didn’t work. Check your current password and try again.', 'error', _dbErr);
  });
}

// Factory Reset
function openResetModal() {
  var pw = document.getElementById('reset-admin-pw');
  if (pw) pw.value = '';
  if (typeof openModal === 'function') openModal('reset-modal');
  else document.getElementById('reset-modal').classList.add('open');
}

function closeResetModal() {
  if (typeof closeModal === 'function') closeModal('reset-modal');
  else document.getElementById('reset-modal').classList.remove('open');
}

function executeResetSettings() {
  var pw = document.getElementById('reset-admin-pw').value.trim();
  if (!pw) {
    dbToast('Admin password required');
    return;
  }

  var btn = document.getElementById('reset-confirm');
  withBtn(btn, {
    busy: 'Restoring Defaults…',
    done: 'Factory Reset Complete'
  }, function() {
    return apiCall('POST', '/settings/reset', { password: pw })
      .then(function (res) {
        if (res && res.error) {
          throw new Error(res.error);
        }
        closeResetModal();
        syncAfterSettingMutation('all', null);
        setTimeout(function () {
          loadAllSettings();
        }, 500);
        return res;
      });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Couldn’t restore the default settings', 'error', _dbErr);
  });
}

// Uses global escapeHtml from core/escape.js (loaded before this page script)

function renderRegulationMinAttInputs(regsList, regMinAttMap) {
  var grid = document.getElementById('acad-regulations-grid');
  if (!grid) return;

  function doRender(regs) {
    if (!regs || !regs.length) {
      grid.innerHTML = '<div style="color:var(--tmu);font-size:12px;padding:8px 0;">No curriculum regulations configured yet. Manage them in <a href="/manage/years" style="color:var(--gD);font-weight:600;text-decoration:underline;">Years tab (manage.html)</a>.</div>';
      return;
    }
    var globalFallback = parseInt(document.getElementById('acad-minatt')?.value, 10) || 75;
    var html = '';
    regs.forEach(function (r) {
      var code = r.code || r.year || '';
      var name = r.name || ('Regulation ' + code);
      var currentVal = (regMinAttMap && regMinAttMap[code] !== undefined)
        ? regMinAttMap[code]
        : (r.minAttendance !== undefined ? r.minAttendance : globalFallback);

      html += '<div class="card" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:14px;box-shadow:none;">';
      html += '  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;flex-wrap:wrap;">';
      html += '    <div style="font-weight:700;font-size:13px;color:var(--td);display:flex;align-items:center;gap:6px;">';
      html += '      <re-icon icon="scroll" size="14"></re-icon> ' + escapeHtml(name);
      html += '    </div>';
      if (r.isDefault) {
        html += '  <span style="background:#f0fdf4;border:1px solid #86efac;color:var(--gK);font-size:10px;font-weight:700;padding:2px 8px;border-radius:9px;white-space:nowrap;">● Default Regulation</span>';
      }
      html += '    <span class="key-label">' + escapeHtml(code) + '</span>';
      html += '  </div>';
      html += '  <div class="form-group" style="margin-top:6px;">';
      html += '    <label class="form-label" style="font-size:11.5px;">Min. Attendance Requirement (%) <span class="key-label">reg.' + escapeHtml(code) + '</span></label>';
      html += '    <input type="number" class="form-input reg-minatt-input" data-reg-code="' + escapeHtml(code) + '" min="0" max="100" value="' + escapeHtml(String(currentVal)) + '" placeholder="75" oninput="checkDirtyState()">';
      html += '    <span class="field-hint">Required for students and batches enrolled under ' + escapeHtml(name) + '.</span>';
      html += '  </div>';
      html += '</div>';
    });
    grid.innerHTML = html;
  }

  if (regsList && regsList.length) {
    doRender(regsList);
  } else {
    apiCall('GET', '/year/regulations').then(function (data) {
      doRender(Array.isArray(data) ? data : []);
    }).catch(function () {
      doRender([
        { code: '2021', name: 'Regulation 2021', year: '2021', isDefault: false, minAttendance: 75 },
        { code: '2025', name: 'Regulation 2025', year: '2025', isDefault: true, minAttendance: 75 }
      ]);
    });
  }
}


// Key-label hover explanations & popover engine moved to /js/shared/keyLabels.shared.js


// ─── COLLEGE HEADER LOGO BANNER UPLOAD (EXECUTIVE TIMETABLE EXPORTS) ──────────
function _syncCollegeHeaderLogoUI(dataUrl) {
  var val = (dataUrl || '').trim();
  var hid = document.getElementById('inst-college-header-logo');
  var wrap = document.getElementById('inst-header-logo-preview-wrap');
  var img = document.getElementById('inst-header-logo-preview');
  var clearBtn = document.getElementById('inst-header-logo-clear');
  var statusEl = document.getElementById('inst-header-logo-status');
  if (hid) hid.value = val;
  if (val) {
    if (img) img.src = val;
    if (wrap) wrap.style.display = 'block';
    if (clearBtn) clearBtn.style.display = 'inline-flex';
    if (statusEl) statusEl.textContent = 'College header banner ready. Click Save Changes to persist.';
  } else {
    if (img) img.src = '';
    if (wrap) wrap.style.display = 'none';
    if (clearBtn) clearBtn.style.display = 'none';
    if (statusEl) statusEl.textContent = 'No college header banner uploaded yet.';
  }
}

function onCollegeHeaderLogoSelected(inputEl) {
  var file = inputEl && inputEl.files && inputEl.files[0];
  if (!file) return;
  if (!/^image\/(png|jpe?g|webp)$/i.test(file.type || '')) {
    if (typeof dbToast === 'function') dbToast('Please select a PNG, JPG, or WebP image.', 'warn');
    inputEl.value = '';
    return;
  }
  var reader = new FileReader();
  reader.onload = function (ev) {
    var rawUrl = ev.target && ev.target.result;
    if (!rawUrl) return;
    var im = new Image();
    im.onload = function () {
      try {
        var maxW = 1800;
        var scale = Math.min(1, maxW / (im.naturalWidth || maxW));
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round((im.naturalWidth || 1200) * scale));
        c.height = Math.max(1, Math.round((im.naturalHeight || 220) * scale));
        var ctx = c.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(im, 0, 0, c.width, c.height);
        // Prefer PNG for crisp text; fall back to high-quality JPEG if payload > 650 KB
        var outUrl = c.toDataURL('image/png');
        if (outUrl.length > 650000) outUrl = c.toDataURL('image/jpeg', 0.9);
        _syncCollegeHeaderLogoUI(outUrl);
        if (typeof updateCardDirtyState === 'function') updateCardDirtyState('institution');
        else if (typeof markCardDirty === 'function') markCardDirty('institution');
      } catch (err) {
        _syncCollegeHeaderLogoUI(rawUrl);
        if (typeof updateCardDirtyState === 'function') updateCardDirtyState('institution');
      }
      inputEl.value = '';
    };
    im.onerror = function () {
      if (typeof dbToast === 'function') dbToast('Could not read the selected image file.', 'error');
      inputEl.value = '';
    };
    im.src = rawUrl;
  };
  reader.readAsDataURL(file);
}

function clearCollegeHeaderLogo() {
  _syncCollegeHeaderLogoUI('');
  if (typeof updateCardDirtyState === 'function') updateCardDirtyState('institution');
  else if (typeof markCardDirty === 'function') markCardDirty('institution');
}

window._syncCollegeHeaderLogoUI = _syncCollegeHeaderLogoUI;
window.onCollegeHeaderLogoSelected = onCollegeHeaderLogoSelected;
window.clearCollegeHeaderLogo = clearCollegeHeaderLogo;


// Global settings search filter & discard helper
function filterSettingsGlobalSearch(rawQuery) {
  var q = String(rawQuery || '').trim().toLowerCase();
  var cards = document.querySelectorAll('.pg.act .card');
  cards.forEach(function (card) {
    if (!q) {
      card.style.display = '';
      card.querySelectorAll('.toggle-row, .form-group').forEach(function (r) { r.style.display = ''; });
      return;
    }
    var cardText = (card.textContent || '').toLowerCase();
    var matchedCard = cardText.indexOf(q) !== -1;
    card.style.display = matchedCard ? '' : 'none';
  });
}

function discardSettingsChanges() {
  if (typeof loadAllSettings === 'function') {
    loadAllSettings();
  } else {
    window.location.reload();
  }
  if (typeof markDirty === 'function') markDirty(false);
}
