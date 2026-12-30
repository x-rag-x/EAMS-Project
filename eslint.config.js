'use strict';

const globals = require('globals');

const frontendGlobals = {
  // EAMS Core APIs & Auth
  api: 'readonly',
  apiCall: 'readonly',
  collegeTime: 'readonly',
  BoardSignal: 'readonly',
  apiDownload: 'readonly',
  getToken: 'readonly',
  TOKEN: 'readonly',
  getUser: 'readonly',
  recordSessionActivity: 'readonly',
  doLogout: 'readonly',
  SESSION: 'readonly',
  currentUser: 'writable',
  Guard: 'readonly',
  DeviceKey: 'readonly',

  // UI Components & Dialogs
  showToast: 'readonly',
  notify: 'readonly',
  dbToast: 'readonly',
  toast: 'readonly',
  dbtoast: 'readonly',
  actionToast: 'readonly',
  flushToastQueue: 'readonly',
  _toastQueue: 'writable',
  openModal: 'readonly',
  closeModal: 'readonly',
  showConfirm: 'readonly',
  showPrompt: 'readonly',
  showPopup: 'readonly',
  openModalBg: 'readonly',
  closeModalBg: 'readonly',
  openModal_: 'readonly',
  openForceChangePwModal: 'readonly',
  showForcePwModal: 'readonly',
  openODDetailModal: 'readonly',
  openRepConfirmModal: 'readonly',
  MusterODView: 'readonly',
  MusterRec: 'readonly',
  MusterStudentDay: 'readonly',
  MusterSubPicker: 'readonly',
  withBtn: 'readonly',
  TTTime: 'readonly',
  ttState: 'writable',
  ALL_BUILDINGS: 'readonly',
  sanitizeReturnUrl: 'readonly',
  updateCardDirtyState: 'readonly',
  markCardDirty: 'readonly',
  SearchableDropdown: 'readonly',
  reIconReplace: 'readonly',

  // Escaping & Sanitization
  escapeHtml: 'readonly',
  esc: 'readonly',
  safeHref: 'readonly',
  FieldRules: 'readonly',

  // Tab Workspace
  TabWorkspace: 'readonly',
  buildTabId: 'readonly',
  resolveFriendlyTabTitle: 'readonly',
  switchTab: 'readonly',
  navigateToTab: 'readonly',
  renderCurrentView: 'readonly',
  CURRENT_TAB: 'writable',

  // Data Stores & Config
  DB: 'readonly',
  YEAR_CONFIG: 'readonly',
  UIStates: 'readonly',
  TIMING_SETS: 'writable',
  STUDENT: 'readonly',
  _masterData: 'writable',
  _teacherData: 'writable',
  _loaderActive: 'writable',
  _activeAlerts: 'writable',
  _lastOverdueCount: 'writable',
  TeacherTimetable: 'readonly',
  WorkloadShared: 'readonly',
  MusterBroadcast: 'readonly',
  EamsTracker: 'readonly',

  // Date & User Helpers
  todayIST: 'readonly',
  formatDateISO: 'readonly',
  isSudoAdmin: 'readonly',
  isAdminUser: 'readonly',
  isHod: 'readonly',
  hasPageRight: 'readonly',
  applyUserRoleBadgeStyling: 'readonly',

  // Domain & Page Actions
  renderDepartments: 'readonly',
  syncFromAPI: 'readonly',
  syncUserStateToDb: 'readonly',
  switchEnv: 'readonly',
  switchExecutiveTab: 'readonly',
  loadStudents: 'readonly',
  fetchStudentsData: 'readonly',
  rosterInit: 'readonly',
  registryInit: 'readonly',
  nav: 'readonly',
  loadLiveAlertsRail: 'readonly',
  approveUnlockRequest: 'readonly',
  rejectUnlockRequest: 'readonly',
  hodApproveInboxSubAdmin: 'readonly',
  hodDenyInboxSubAdmin: 'readonly',
  markAllRep: 'readonly',
  submitRepConfirmedAttendance: 'readonly',
  validateRepHeadcount: 'readonly',
  loadNotifications: 'readonly',
  versionId: 'writable',
  renderQrToCanvas: 'readonly',
  fetchTodaySessions: 'readonly',
  loadFacultyDepartmentsForFinder: 'readonly',
  getSelectedClassId: 'readonly',
  render: 'readonly',
  updateWorkspaceMode: 'readonly',
  controllerContext: 'writable',

  // Third-party & UMD
  MusterLibs: 'readonly',
  qrcode: 'readonly',
  morphdom: 'readonly',
  define: 'readonly',
  module: 'readonly',
  global: 'readonly',
  require: 'readonly'
};

module.exports = [
  {
    ignores: [
      'node_modules/**',
      'dev/**',
      '.agents/**',
      '.antigravity/**',
      'coverage/**',
      'tests/fixtures/**',
      'tests/snapshots/**',
      'tests/_legacy/**',
      'tests/_artifacts/**',
      'public/js/vendor/**'
    ]
  },
  // a) Node backend & config
  {
    files: [
      'routes/**/*.js',
      'middleware/**/*.js',
      'models/**/*.js',
      'services/**/*.js',
      'utils/**/*.js',
      'jobs/**/*.js',
      'config/**/*.js',
      'scripts/**/*.js',
      'server.js'
    ],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        ...globals.node
      }
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ObjectExpression > SpreadElement[argument.object.name="req"][argument.property.name="body"]',
          message: 'Do not spread req.body directly ({ ...req.body }); pick validated fields explicitly.'
        },
        {
          // N-S6: only services/notify writes the notification collections.
          selector: 'CallExpression[callee.object.object.name="M"][callee.object.property.name=/^(Inbox|NotificationEvent)$/][callee.property.name=/^(create|insertMany|updateOne|updateMany|deleteOne|deleteMany|findOneAndUpdate|findByIdAndUpdate|findByIdAndDelete|bulkWrite)$/]',
          message: 'Write notices through services/notify only.'
        },
        {
          selector: 'CallExpression[callee.object.name="Object"][callee.property.name="assign"] > MemberExpression[object.name="req"][property.name="body"]',
          message: 'Do not pass req.body directly to Object.assign; pick validated fields explicitly.'
        },
        {
          selector: 'CallExpression[callee.property.name="json"] ObjectExpression > Property[key.name="error"] > MemberExpression[object.name=/^(err|error|e)$/][property.name="message"]',
          message: 'Do not return raw err.message in JSON error responses; use next(err) or sendError.'
        }
      ]
    }
  },
  // The notification service and its migration are the writers N-S6 allows.
  {
    files: ['services/notify/**/*.js', 'scripts/migrate-notifications.js'],
    rules: { 'no-restricted-syntax': 'off' }
  },
  // b) Browser frontend
  {
    files: ['public/js/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: {
        ...globals.browser,
        ...frontendGlobals
      }
    },
    rules: {
      'no-undef': 'error',
      'no-func-assign': 'error',
      'no-dupe-keys': 'error',
      'no-dupe-args': 'error',
      'no-duplicate-case': 'error',
      'no-unreachable': 'error',
      'no-self-assign': 'error',
      'no-self-compare': 'error',
      'no-unsafe-negation': 'error',
      'use-isnan': 'error',
      'valid-typeof': 'error',
      'no-debugger': 'error',
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-script-url': 'error',
      'no-shadow-restricted-names': 'error',
      'no-global-assign': 'error',
      'no-obj-calls': 'error',
      'no-unreachable-loop': 'error',
      'no-unsafe-optional-chaining': 'error',
      'for-direction': 'error',
      'getter-return': 'error',
      'no-async-promise-executor': 'error'
    }
  },
  // c) Tests
  {
    files: ['tests/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
        describe: 'readonly',
        it: 'readonly',
        test: 'readonly',
        before: 'readonly',
        after: 'readonly',
        beforeEach: 'readonly',
        afterEach: 'readonly'
      }
    },
    rules: {
      'no-undef': 'error'
    }
  },
  // d) Browser-context test UI & Playwright page.evaluate callbacks
  {
    files: ['tests/_tool/ui-server/public/**/*.js', 'tests/08-browser-e2e/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: {
        ...globals.node,
        ...globals.browser
      }
    },
    rules: {
      'no-undef': 'error'
    }
  }
];
